/* 本地 AI agent 适配层。
 *
 * Clay 不自带模型,而是调用用户本机已经装好、已经登录的编码 agent CLI
 * (Claude Code、Codex、Gemini、Antigravity、Cursor、Kimi Code 等)。
 * 每个 agent 一个适配器:负责找到可执行文件、拼命令行参数、从输出里取出最终文本。
 * 渲染进程只跟“agent id + 提示词”打交道,输出统一是一个 JSON 补丁对象。
 *
 * 安全边界:
 * - agent 一律在新建的临时空目录里运行,只把提示词通过 stdin / 参数传进去;
 *   支持关闭工具或只读沙盒的 agent 都显式关闭,Clay 不需要它们读写任何文件。
 * - 只在非商店版启用。商店版是沙盒应用,子进程继承沙盒,读不到 CLI 的登录凭据。
 * - 新增 agent 只需在 ADAPTERS 里加一项。 */
const { spawn, execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const RUN_TIMEOUT_MS = 180000;
const MAX_OUTPUT_BYTES = 8 * 1024 * 1024;
const MAX_PROMPT_BYTES = 200 * 1024;

/* 补丁协议。所有字段都必填(可为 null / 空数组),以兼容 OpenAI 结构化输出的严格模式。
 * 一次请求可以带多个选中元素(按 1..N 编号),edits 里每一项改其中一个。 */
const STYLE_LIST_SCHEMA = {
  type: 'array',
  description: 'CSS declarations to apply. Use selector "@self" for this edit\'s element.',
  items: {
    type: 'object',
    additionalProperties: false,
    required: ['selector', 'declarations'],
    properties: {
      selector: { type: 'string' },
      declarations: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['property', 'value'],
          properties: { property: { type: 'string' }, value: { type: 'string' } },
        },
      },
    },
  },
};

const PATCH_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['summary', 'edits'],
  properties: {
    summary: { type: 'string', description: 'One short sentence describing the change, in the user\'s language.' },
    edits: {
      type: 'array',
      description: 'One entry per selected element you change. Leave out elements that need no change.',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['element', 'html', 'styles', 'insertBefore', 'insertAfter'],
        properties: {
          element: { type: 'integer', description: 'Number of the selected element (1-based), as listed in the prompt.' },
          html: { type: ['string', 'null'], description: 'Replacement outerHTML for that element, or null to keep its markup.' },
          styles: STYLE_LIST_SCHEMA,
          insertBefore: { type: ['string', 'null'], description: 'HTML to insert before that element, or null.' },
          insertAfter: { type: ['string', 'null'], description: 'HTML to insert after that element, or null.' },
        },
      },
    },
  },
};

/* ── 输出解析 ─────────────────────────────── */

function tryJson(text) {
  try { return JSON.parse(text); } catch (e) { return undefined; }
}

/* 从 agent 的最终文本里取出 JSON 对象:整段就是 JSON / ```json 代码块 / 第一个 { 到最后一个 }。 */
function extractJsonObject(text) {
  if (text && typeof text === 'object') return text;
  if (typeof text !== 'string') return null;
  const trimmed = text.trim();
  let v = tryJson(trimmed);
  if (v && typeof v === 'object') return v;
  const fences = [...trimmed.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)];
  for (let i = fences.length - 1; i >= 0; i--) {
    v = tryJson(fences[i][1].trim());
    if (v && typeof v === 'object') return v;
  }
  const a = trimmed.indexOf('{');
  const b = trimmed.lastIndexOf('}');
  if (a > -1 && b > a) {
    v = tryJson(trimmed.slice(a, b + 1));
    if (v && typeof v === 'object') return v;
  }
  return null;
}

/* 各家 `--output-format json` 的信封字段不同,这里按常见字段依次找最终回答。 */
function envelopeText(obj) {
  if (!obj || typeof obj !== 'object') return null;
  if (obj.structured_output && typeof obj.structured_output === 'object') return obj.structured_output;
  for (const key of ['result', 'response', 'text', 'output', 'content', 'message']) {
    const v = obj[key];
    if (typeof v === 'string' && v.trim()) return v;
    if (v && typeof v === 'object' && typeof v.content === 'string') return v.content;
  }
  return null;
}

function parseJsonEnvelope(stdout) {
  const obj = tryJson(String(stdout || '').trim());
  if (obj && typeof obj === 'object') {
    if (obj.is_error === true || obj.subtype === 'error' || (obj.error && !envelopeText(obj))) {
      const msg = typeof obj.error === 'string' ? obj.error
        : (obj.error && obj.error.message) || obj.result || 'agent reported an error';
      throw new Error(String(msg));
    }
    const inner = envelopeText(obj);
    if (inner) return extractJsonObject(inner);
  }
  // 没有信封(或信封不是 JSON):退回到直接在 stdout 里找补丁
  return extractJsonObject(String(stdout || ''));
}

/* JSON Lines 流:取最后一条“助手正文”消息。兼容 Kimi 的 stream-json 等格式。 */
function parseJsonLines(stdout) {
  const lines = String(stdout || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  let last = null;
  for (const line of lines) {
    const obj = tryJson(line);
    if (!obj || typeof obj !== 'object') continue;
    const role = obj.role || (obj.message && obj.message.role) || obj.type;
    const hasTools = Array.isArray(obj.tool_calls) && obj.tool_calls.length > 0;
    if ((role === 'assistant' || role === 'result') && !hasTools) {
      const text = textOfContent(obj.content !== undefined ? obj.content : (obj.message && obj.message.content))
        || (typeof obj.result === 'string' ? obj.result : null);
      if (text) last = text;
    }
  }
  return extractJsonObject(last || String(stdout || ''));
}

function textOfContent(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map((part) => (typeof part === 'string' ? part : (part && (part.text || part.think === undefined && part.content)) || ''))
      .filter((s) => typeof s === 'string').join('');
  }
  return null;
}

/* ── 适配器 ─────────────────────────────── */

/* 每个适配器:
 *   id / label        —— 界面显示
 *   bins              —— 依次尝试的可执行文件名
 *   args(ctx)         —— 命令行参数;ctx = { prompt, schemaJson, schemaFile, outFile }
 *   stdin             —— true 时提示词走 stdin(避免超长参数)
 *   env               —— 可选,额外的环境变量
 *   parse(stdout,ctx) —— 返回补丁对象,或抛错 */
const ADAPTERS = [
  {
    id: 'claude',
    label: 'Claude Code',
    bins: ['claude'],
    stdin: true,
    // 关闭全部内置工具、跳过 MCP 与会话落盘:Clay 只要一个结构化回答。
    args: (ctx) => ['-p', '--output-format', 'json', '--json-schema', ctx.schemaJson,
      '--tools', '', '--strict-mcp-config', '--no-session-persistence'],
    parse: (stdout) => parseJsonEnvelope(stdout),
  },
  {
    id: 'codex',
    label: 'Codex',
    bins: ['codex'],
    stdin: true,
    args: (ctx) => ['exec', '--skip-git-repo-check', '--sandbox', 'read-only',
      '--output-schema', ctx.schemaFile, '-o', ctx.outFile, '-'],
    parse: (stdout, ctx) => {
      let text = null;
      try { text = fs.readFileSync(ctx.outFile, 'utf8'); } catch (e) { /* 退回 stdout */ }
      return extractJsonObject(text || stdout);
    },
  },
  {
    id: 'antigravity',
    label: 'Antigravity',
    bins: ['agy'],
    stdin: false,
    args: (ctx) => ['-p', ctx.prompt, '--output-format', 'json', '--json-schema', ctx.schemaJson],
    parse: (stdout) => parseJsonEnvelope(stdout),
  },
  {
    id: 'gemini',
    label: 'Gemini CLI',
    bins: ['gemini'],
    stdin: false,
    args: (ctx) => ['-p', ctx.prompt, '--output-format', 'json'],
    // 新版 Gemini CLI 在“未信任目录”里拒绝无头运行。Clay 每次都在新建的空临时目录里跑,
    // 信任它没有风险;用环境变量而不是 --skip-trust,旧版本不认识也不会报错。
    env: { GEMINI_CLI_TRUST_WORKSPACE: 'true' },
    parse: (stdout) => parseJsonEnvelope(stdout),
  },
  {
    id: 'cursor',
    label: 'Cursor / Grok Build',
    bins: ['cursor-agent', 'grok'],
    stdin: false,
    args: (ctx) => ['-p', ctx.prompt, '--output-format', 'json'],
    parse: (stdout) => parseJsonEnvelope(stdout),
  },
  {
    id: 'kimi',
    label: 'Kimi Code',
    bins: ['kimi'],
    stdin: false,
    args: (ctx) => ['-p', ctx.prompt, '--output-format', 'stream-json'],
    parse: (stdout) => parseJsonLines(stdout),
  },
];

/* ── API 直连 ─────────────────────────────
 * 不经过本地 CLI,直接调任意 OpenAI 兼容接口(Chat Completions)。用户填接口地址、模型和 API Key,
 * 商店版(沙盒)和 Windows 也能用。下面的常用服务只用来一键填地址;“获取 Key / 隐私政策”
 * 只会打开这份名单里的官方页面,不会打开用户填的任意地址。 */
const API_ID = 'api';
const API_PRESETS = [
  { id: 'openai', label: 'OpenAI', baseUrl: 'https://api.openai.com/v1',
    keyUrl: 'https://platform.openai.com/api-keys', privacyUrl: 'https://openai.com/policies/privacy-policy/' },
  { id: 'openrouter', label: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1',
    keyUrl: 'https://openrouter.ai/settings/keys', privacyUrl: 'https://openrouter.ai/privacy' },
  { id: 'deepseek', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash',
    keyUrl: 'https://platform.deepseek.com/api_keys', privacyUrl: 'https://cdn.deepseek.com/policies/en-US/deepseek-privacy-policy.html' },
  { id: 'moonshot', label: 'Kimi (Moonshot)', baseUrl: 'https://api.moonshot.cn/v1',
    keyUrl: 'https://platform.moonshot.cn/console/api-keys' },
  { id: 'qwen', label: 'Qwen (DashScope)', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    keyUrl: 'https://bailian.console.aliyun.com/?apiKey=1' },
  { id: 'zhipu', label: 'GLM (Zhipu)', baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    keyUrl: 'https://open.bigmodel.cn/usercenter/apikeys' },
  { id: 'siliconflow', label: 'SiliconFlow', baseUrl: 'https://api.siliconflow.cn/v1',
    keyUrl: 'https://cloud.siliconflow.cn/account/ak' },
  { id: 'ollama', label: 'Ollama', baseUrl: 'http://127.0.0.1:11434/v1' },
];
const LEGACY_DEEPSEEK = 'deepseek';   // 0.2.0 只支持 DeepSeek,设置和 Key 都存在这个 id 下
const DEEPSEEK_PRESET = API_PRESETS.find((p) => p.id === LEGACY_DEEPSEEK);
const MAX_KEY_LENGTH = 300;
const MAX_URL_LENGTH = 300;
const MODEL_RE = /^[\w.:/@+-]{1,120}$/;
const LOOPBACK_HOSTS = ['localhost', '127.0.0.1', '[::1]'];

/* 接口地址只在主进程里校验:https,或本机回环地址上的 http(Ollama、LM Studio 等);
 * 不许带账号密码、查询串和锚点。去掉末尾的 / 和误贴的 /chat/completions,不自动补 /v1。 */
function normalizeBaseUrl(raw) {
  if (typeof raw !== 'string') return '';
  let text = raw.trim();
  if (!text || text.length > MAX_URL_LENGTH) return '';
  let u;
  try { u = new URL(text); } catch (e) { return ''; }
  const loopback = LOOPBACK_HOSTS.indexOf(u.hostname) > -1;
  if (!(u.protocol === 'https:' || (u.protocol === 'http:' && loopback))) return '';
  if (u.username || u.password || u.search || u.hash || text.indexOf('?') > -1 || text.indexOf('#') > -1) return '';
  let pathname = u.pathname.replace(/\/+$/, '').replace(/\/chat\/completions$/i, '').replace(/\/+$/, '');
  return u.origin + pathname;
}

function originOf(baseUrl) {
  try { return baseUrl ? new URL(baseUrl).origin : ''; } catch (e) { return ''; }
}

function presetFor(baseUrl) {
  const n = normalizeBaseUrl(baseUrl);
  return n ? API_PRESETS.find((p) => normalizeBaseUrl(p.baseUrl) === n) || null : null;
}

function keyHint(key) {
  return key ? '••••' + key.slice(-4) : '';
}

/* ── 可执行文件定位 ─────────────────────────────── */

/* 从 Finder / Dock 启动的应用拿不到用户 shell 里的 PATH(Homebrew、~/.local/bin、
 * nvm、bun 等都不在)。先问一次登录 shell,再补上常见安装目录。 */
function commonBinDirs(home) {
  return [
    path.join(home, '.local', 'bin'),
    path.join(home, '.claude', 'local'),
    path.join(home, '.npm-global', 'bin'),
    path.join(home, '.bun', 'bin'),
    path.join(home, '.volta', 'bin'),
    path.join(home, '.cargo', 'bin'),
    path.join(home, 'bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    '/usr/bin',
    '/bin',
  ];
}

function loginShellPath(env) {
  return new Promise((resolve) => {
    if (process.platform === 'win32') return resolve('');
    const shell = env.SHELL || '/bin/zsh';
    execFile(shell, ['-ilc', 'printf "__CLAY_PATH__%s__CLAY_PATH__" "$PATH"'],
      { timeout: 4000, env, maxBuffer: 1024 * 1024 }, (err, stdout) => {
        const m = String(stdout || '').match(/__CLAY_PATH__(.*?)__CLAY_PATH__/s);
        resolve(m ? m[1] : '');
      });
  });
}

function isExecutable(file) {
  try {
    const st = fs.statSync(file);
    if (!st.isFile()) return false;
    fs.accessSync(file, fs.constants.X_OK);
    return true;
  } catch (e) {
    return false;
  }
}

const DEFAULT_SETTINGS = { preferred: '', timeoutSec: 180, paths: {}, api: { baseUrl: '', model: '', consentOrigin: '' } };
const MIN_TIMEOUT_SEC = 30;
const MAX_TIMEOUT_SEC = 600;
const AUTH_ERROR_RE = /log ?in|sign(ed)? ?in|not logged|auth|unauthori[sz]ed|credential|api[ _-]?key|\b401\b|\b403\b|oauth|token (expired|invalid)/i;

function isAdapterBinary(adapter, file) {
  if (typeof file !== 'string' || !path.isAbsolute(file)) return false;
  const base = path.basename(file).replace(/\.(exe|cmd|bat)$/i, '');
  return adapter.bins.indexOf(base) > -1;
}

/* 设置只接受白名单字段;自定义路径必须是绝对路径、可执行、且文件名就是这个 agent 的命令名,
 * 避免设置项被用来启动任意程序。 */
function sanitizeSettings(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const out = { preferred: '', timeoutSec: DEFAULT_SETTINGS.timeoutSec, paths: {}, api: { baseUrl: '', model: '', consentOrigin: '' } };
  const api = src.api && typeof src.api === 'object' ? src.api : migrateLegacyApi(src);
  out.api.baseUrl = normalizeBaseUrl(api.baseUrl);
  if (out.api.baseUrl && typeof api.model === 'string' && MODEL_RE.test(api.model.trim())) out.api.model = api.model.trim();
  // 把内容发给第三方 AI 前必须经用户明确同意(App Review 5.1.2(i)):同意只对当时的接口地址(origin)有效
  if (out.api.baseUrl && api.consentOrigin === originOf(out.api.baseUrl)) out.api.consentOrigin = api.consentOrigin;
  const preferred = src.preferred === LEGACY_DEEPSEEK ? API_ID : src.preferred;
  if (typeof preferred === 'string' && (ADAPTERS.some((a) => a.id === preferred) || preferred === API_ID)) out.preferred = preferred;
  const t = Number(src.timeoutSec);
  if (Number.isFinite(t)) out.timeoutSec = Math.round(Math.min(MAX_TIMEOUT_SEC, Math.max(MIN_TIMEOUT_SEC, t)));
  if (src.paths && typeof src.paths === 'object') {
    ADAPTERS.forEach((a) => {
      const p = src.paths[a.id];
      if (typeof p === 'string' && p.trim() && isAdapterBinary(a, p.trim())) out.paths[a.id] = p.trim();
    });
  }
  return out;
}

/* 0.2.0 的设置:models.deepseek / consent.deepseek / preferred 'deepseek' → 指向 DeepSeek 的通用接口 */
function migrateLegacyApi(src) {
  const models = src.models && typeof src.models === 'object' ? src.models : {};
  const consent = src.consent && typeof src.consent === 'object' ? src.consent : {};
  if (!(models[LEGACY_DEEPSEEK] || consent[LEGACY_DEEPSEEK] === true || src.preferred === LEGACY_DEEPSEEK)) return {};
  const ds = DEEPSEEK_PRESET;
  return {
    baseUrl: ds.baseUrl,
    model: typeof models[LEGACY_DEEPSEEK] === 'string' ? models[LEGACY_DEEPSEEK] : ds.model,
    consentOrigin: consent[LEGACY_DEEPSEEK] === true ? originOf(ds.baseUrl) : '',
  };
}

function firstLine(text) {
  return String(text || '').trim().split(/\r?\n/)[0].slice(0, 80);
}

function createAiAgents(options) {
  const opts = options || {};
  const env = opts.env || process.env;
  // 本地 CLI 只在直装版 macOS / Linux 上可用;API 直连哪里都能用
  const cliSupported = !opts.isStoreBuild && process.platform !== 'win32';
  const supported = true;
  const memorySecrets = new Map();
  const secrets = opts.secrets || {
    get: (id) => memorySecrets.get(id) || null,
    set: (id, value) => { if (value) memorySecrets.set(id, value); else memorySecrets.delete(id); },
  };
  const fetchImpl = opts.fetch || ((...args) => fetch(...args));
  const tmpRoot = opts.tmpDir || os.tmpdir();
  const running = new Map();   // requestId -> child
  let searchPathPromise = null;
  let settings = loadSettings();

  function loadSettings() {
    if (!opts.settingsFile) return sanitizeSettings(null);
    try { return sanitizeSettings(JSON.parse(fs.readFileSync(opts.settingsFile, 'utf8'))); }
    catch (e) { return sanitizeSettings(null); }
  }

  function getSettings() {
    return JSON.parse(JSON.stringify(settings));
  }

  /* partial 合并进现有设置;paths 里给空字符串表示清除这一项的自定义路径。
   * 返回 { ok, settings, rejected: [agentId] }(路径不合法的项不会保存)。 */
  function setSettings(partial) {
    const src = partial && typeof partial === 'object' ? partial : {};
    const merged = { preferred: settings.preferred, timeoutSec: settings.timeoutSec,
      paths: Object.assign({}, settings.paths), api: Object.assign({}, settings.api) };
    if ('preferred' in src) merged.preferred = src.preferred;
    if ('timeoutSec' in src) merged.timeoutSec = src.timeoutSec;
    const rejected = [];
    let clearKey = false;
    if (src.api && typeof src.api === 'object') {
      const before = originOf(settings.api.baseUrl);
      if ('baseUrl' in src.api) {
        const next = typeof src.api.baseUrl === 'string' && src.api.baseUrl.trim() ? normalizeBaseUrl(src.api.baseUrl) : '';
        if (src.api.baseUrl && !next) rejected.push(API_ID);
        else merged.api.baseUrl = next;
      }
      if ('model' in src.api) merged.api.model = typeof src.api.model === 'string' ? src.api.model.trim() : '';
      // Key 和同意都绑在接口的 origin 上:换了服务器就一起作废,Key 不会被发到新地址
      if (originOf(merged.api.baseUrl) !== before) { merged.api.consentOrigin = ''; clearKey = true; }
      if ('consent' in src.api) merged.api.consentOrigin = src.api.consent === true ? originOf(merged.api.baseUrl) : '';
    }
    if (src.paths && typeof src.paths === 'object') {
      Object.keys(src.paths).forEach((id) => {
        const adapter = ADAPTERS.find((a) => a.id === id);
        if (!adapter) return;
        const p = typeof src.paths[id] === 'string' ? src.paths[id].trim() : '';
        if (!p) { delete merged.paths[id]; return; }
        if (isAdapterBinary(adapter, p) && isExecutable(p)) merged.paths[id] = p;
        else rejected.push(id);
      });
    }
    settings = sanitizeSettings(merged);
    if (clearKey) { try { secrets.set(API_ID, null); } catch (e) { /* 忽略 */ } }
    if (opts.settingsFile) {
      try {
        fs.mkdirSync(path.dirname(opts.settingsFile), { recursive: true });
        const tmp = opts.settingsFile + '.tmp';
        fs.writeFileSync(tmp, JSON.stringify(settings, null, 2));
        fs.renameSync(tmp, opts.settingsFile);
      } catch (e) {
        return { ok: false, settings: getSettings(), rejected, error: String(e && e.message || e) };
      }
    }
    return { ok: true, settings: getSettings(), rejected, api: apiEntry() };
  }

  function searchPath() {
    if (!searchPathPromise) {
      searchPathPromise = (opts.skipLoginShell ? Promise.resolve('') : loginShellPath(env)).then((shellPath) => {
        const dirs = [];
        const add = (d) => { if (d && dirs.indexOf(d) < 0) dirs.push(d); };
        String(shellPath || '').split(path.delimiter).forEach(add);
        String(env.PATH || '').split(path.delimiter).forEach(add);
        commonBinDirs(env.HOME || os.homedir()).forEach(add);
        return dirs;
      });
    }
    return searchPathPromise;
  }

  async function resolveAdapter(adapter) {
    const custom = settings.paths[adapter.id];
    if (custom && isAdapterBinary(adapter, custom) && isExecutable(custom)) return custom;
    const dirs = await searchPath();
    for (const bin of adapter.bins) {
      for (const dir of dirs) {
        const file = path.join(dir, bin);
        if (isExecutable(file)) return file;
      }
    }
    return null;
  }

  function versionOf(file) {
    return new Promise((resolve) => {
      execFile(file, ['--version'], { timeout: 6000, env: Object.assign({}, env, { NO_COLOR: '1' }), maxBuffer: 256 * 1024 },
        (err, stdout, stderr) => resolve(firstLine(stdout) || (err ? '' : firstLine(stderr))));
    });
  }

  /* refresh:重新问一次登录 shell(用户刚装好某个 agent 时用)。
   * versions:false 时只找路径(毫秒级),版本号交给 version() 逐个并行补上,界面先到先显示。 */
  /* 读 Key 时顺带迁移 0.2.0 存在 deepseek 下的 Key(只在第一次读到时搬一次)。 */
  function readKey() {
    let key = null;
    try { key = secrets.get(API_ID); } catch (e) { key = null; }
    if (key) return key;
    let legacy = null;
    try { legacy = secrets.get(LEGACY_DEEPSEEK); } catch (e) { legacy = null; }
    if (!legacy) return null;
    const ds = DEEPSEEK_PRESET;
    if (settings.api.baseUrl && originOf(settings.api.baseUrl) !== originOf(ds.baseUrl)) return null;
    if (!settings.api.baseUrl) setSettings({ api: { baseUrl: ds.baseUrl, model: ds.model } });
    try { secrets.set(API_ID, legacy); secrets.set(LEGACY_DEEPSEEK, null); } catch (e) { /* 下次再搬 */ }
    return legacy;
  }

  function apiEntry() {
    const key = readKey();
    const baseUrl = settings.api.baseUrl;
    const preset = presetFor(baseUrl);
    let host = '';
    try { host = baseUrl ? new URL(baseUrl).host : ''; } catch (e) { host = ''; }
    return {
      id: API_ID,
      label: preset ? preset.label : host || 'API',
      kind: 'api',
      available: !!(key && baseUrl && settings.api.model),
      hasKey: !!key,
      keyHint: keyHint(key || ''),
      baseUrl,
      model: settings.api.model,
      preset: preset ? preset.id : '',
      presets: API_PRESETS.map((p) => ({ id: p.id, label: p.label, baseUrl: p.baseUrl, model: p.model || '' })),
      keyUrl: !!(preset && preset.keyUrl),
      privacyUrl: !!(preset && preset.privacyUrl),
      host,
      consent: !!baseUrl && settings.api.consentOrigin === originOf(baseUrl),
    };
  }

  async function detect(detectOpts) {
    if (detectOpts && detectOpts.refresh) searchPathPromise = null;
    const withVersions = !(detectOpts && detectOpts.versions === false);
    const cli = !cliSupported ? [] : await Promise.all(ADAPTERS.map(async (adapter) => {
      const file = await resolveAdapter(adapter);
      return {
        id: adapter.id,
        label: adapter.label,
        kind: 'cli',
        available: !!file,
        path: file || '',
        custom: !!(file && settings.paths[adapter.id] === file),
        version: file && withVersions ? await versionOf(file) : '',
      };
    }));
    return { supported: true, cliSupported, agents: cli.concat([apiEntry()]), settings: getSettings() };
  }

  /* API Key 只进不出:渲染进程拿到的只有“有没有”和末四位。 */
  function setApiKey(id, key) {
    if (id !== API_ID) return { ok: false, error: 'unknown-agent' };
    const value = typeof key === 'string' ? key.trim() : '';
    if (value.length > MAX_KEY_LENGTH || /\s/.test(value)) return { ok: false, error: 'bad-key' };
    if (value && !settings.api.baseUrl) return { ok: false, error: 'no-endpoint' };
    try { secrets.set(API_ID, value || null); }
    catch (e) { return { ok: false, error: 'store-failed', detail: String(e && e.message || e) }; }
    return Object.assign({ ok: true }, apiEntry());
  }

  /* 准备一次请求:地址、模型、Key、同意都齐了才发。 */
  function apiReady() {
    const key = readKey();
    const baseUrl = settings.api.baseUrl;
    if (!baseUrl) return { error: 'no-endpoint' };
    if (!key) return { error: 'no-key' };
    if (settings.api.consentOrigin !== originOf(baseUrl)) return { error: 'no-consent' };
    return { key, baseUrl };
  }

  function httpError(res, text) {
    let msg = '';
    const body = tryJson(text);
    if (body && body.error) msg = typeof body.error === 'string' ? body.error : (body.error.message || '');
    if (!msg && res.status === 404) msg = 'not found (check the API address, many services end with /v1)';
    return ('HTTP ' + res.status + (msg ? ': ' + msg : '')).slice(0, 600);
  }

  /* 设置里“获取模型列表”:GET {base}/models,只回模型 id。 */
  async function listModels() {
    const ready = apiReady();
    if (ready.error) return { ok: false, error: ready.error };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20000);
    try {
      const res = await fetchImpl(ready.baseUrl + '/models', {
        headers: { Authorization: 'Bearer ' + ready.key }, signal: controller.signal, redirect: 'error',
      });
      const text = await res.text();
      if (!res.ok) return { ok: false, error: res.status === 401 || res.status === 403 ? 'auth' : 'agent-failed', detail: httpError(res, text) };
      const body = tryJson(text);
      const list = body && Array.isArray(body.data) ? body.data : (body && Array.isArray(body.models) ? body.models : []);
      const ids = list.map((m) => (m && (m.id || m.name)) || '').filter((m) => typeof m === 'string' && MODEL_RE.test(m));
      return { ok: true, models: Array.from(new Set(ids)).sort().slice(0, 500) };
    } catch (err) {
      return { ok: false, error: 'agent-failed', detail: String(err && (err.cause && err.cause.message || err.message) || err).slice(0, 600) };
    } finally {
      clearTimeout(timer);
    }
  }

  async function runApi(prompt, requestId, runOpts) {
    const ready = apiReady();
    if (ready.error) return { ok: false, error: ready.error };
    if (!settings.api.model) return { ok: false, error: 'no-model' };
    const key = ready.key;
    const controller = new AbortController();
    const entry = { cancelled: false, cancel: () => controller.abort() };
    if (requestId) running.set(requestId, entry);
    const timeoutMs = (runOpts && runOpts.timeoutMs) || opts.timeoutMs || settings.timeoutSec * 1000 || RUN_TIMEOUT_MS;
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
    const base = {
      model: settings.api.model,
      messages: [
        { role: 'system', content: 'You edit HTML for Clay. Always answer with a single valid json object exactly as the user describes, and nothing else.' },
        { role: 'user', content: prompt },
      ],
      stream: false,
    };
    // 不是每家兼容接口都认 response_format / max_tokens:被 400/422 拒绝时去掉这两项再试一次
    const send = (body) => fetchImpl(ready.baseUrl + '/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
      body: JSON.stringify(body),
      signal: controller.signal,
      redirect: 'error',   // 跳转可能把 Key 带到别的服务器
    });
    try {
      let res = await send(Object.assign({}, base, { response_format: { type: 'json_object' }, max_tokens: 8192 }));
      let text = await res.text();
      if (res.status === 400 || res.status === 422) {
        res = await send(base);
        text = await res.text();
      }
      if (!res.ok) {
        return { ok: false, error: res.status === 401 || res.status === 403 ? 'auth' : 'agent-failed', detail: httpError(res, text) };
      }
      const body = tryJson(text);
      const choice = body && body.choices && body.choices[0];
      const content = choice && choice.message && choice.message.content;
      const patch = extractJsonObject(typeof content === 'string' ? content : '');
      if (patch && typeof patch === 'object' && !Array.isArray(patch)) return { ok: true, patch };
      return { ok: false, error: 'bad-output', detail: String(content || (choice && choice.finish_reason) || '').slice(0, 600) };
    } catch (err) {
      if (entry.cancelled) return { ok: false, error: 'cancelled' };
      if (timedOut) return { ok: false, error: 'timeout' };
      return { ok: false, error: 'agent-failed', detail: String(err && (err.cause && err.cause.message || err.message) || err).slice(0, 600) };
    } finally {
      clearTimeout(timer);
      if (requestId) running.delete(requestId);
    }
  }

  async function version(agentId) {
    if (!cliSupported) return '';
    const adapter = ADAPTERS.find((a) => a.id === agentId);
    if (!adapter) return '';
    const file = await resolveAdapter(adapter);
    return file ? versionOf(file) : '';
  }

  /* 测试连接:真正跑一次极小的请求,区分“已就绪 / 未登录 / 超时 / 其他错误”。 */
  async function test(agentId) {
    const res = await run(agentId,
      'Connectivity check from Clay. Do not use any tools. Reply with exactly this JSON and nothing else: {"summary":"ok","edits":[]}',
      'test-' + agentId + '-' + Date.now().toString(36), { timeoutMs: 60000 });
    if (res.ok) return { status: 'ready' };
    if (res.error === 'not-installed' || res.error === 'no-key' || res.error === 'no-endpoint' || res.error === 'no-model') return { status: 'missing' };
    if (res.error === 'auth') return { status: 'auth', detail: res.detail || '' };
    if (res.error === 'no-consent') return { status: 'consent' };
    if (res.error === 'timeout') return { status: 'timeout' };
    if (res.error === 'cancelled') return { status: 'cancelled' };
    const detail = String(res.detail || '');
    if (AUTH_ERROR_RE.test(detail)) return { status: 'auth', detail };
    return { status: 'error', error: res.error, detail };
  }

  async function run(agentId, prompt, requestId, runOpts) {
    const provider = agentId === API_ID;
    const adapter = ADAPTERS.find((a) => a.id === agentId);
    if (!provider && !adapter) return { ok: false, error: 'unknown-agent' };
    if (!provider && !cliSupported) return { ok: false, error: 'unsupported' };
    if (typeof prompt !== 'string' || !prompt.trim()) return { ok: false, error: 'empty-prompt' };
    if (Buffer.byteLength(prompt, 'utf8') > MAX_PROMPT_BYTES) return { ok: false, error: 'prompt-too-large' };
    if (provider) return runApi(prompt, requestId, runOpts);
    const file = await resolveAdapter(adapter);
    if (!file) return { ok: false, error: 'not-installed' };

    const dirs = await searchPath();
    const workDir = fs.mkdtempSync(path.join(tmpRoot, 'clay-ai-'));
    const ctx = {
      prompt,
      schemaJson: JSON.stringify(PATCH_SCHEMA),
      schemaFile: path.join(workDir, 'schema.json'),
      outFile: path.join(workDir, 'last-message.txt'),
    };
    fs.writeFileSync(ctx.schemaFile, ctx.schemaJson);

    try {
      const out = await new Promise((resolve) => {
        let stdout = '';
        let stderr = '';
        let size = 0;
        let settled = false;
        const child = spawn(file, adapter.args(ctx), {
          cwd: workDir,
          env: Object.assign({}, env, adapter.env || {}, { PATH: dirs.join(path.delimiter), NO_COLOR: '1', CI: '1' }),
          stdio: [adapter.stdin ? 'pipe' : 'ignore', 'pipe', 'pipe'],
          detached: true,   // 独立进程组,取消时连同它派生的子进程一起结束
        });
        const entry = { cancelled: false, cancel: () => killTree(child) };
        child.__clayEntry = entry;
        if (requestId) running.set(requestId, entry);
        const finish = (result) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (requestId) running.delete(requestId);
          resolve(result);
        };
        const timer = setTimeout(() => {
          killTree(child);
          finish({ code: null, stdout, stderr, timedOut: true });
        }, (runOpts && runOpts.timeoutMs) || opts.timeoutMs || settings.timeoutSec * 1000 || RUN_TIMEOUT_MS);
        const collect = (chunk, which) => {
          size += chunk.length;
          if (size > MAX_OUTPUT_BYTES) { killTree(child); return; }
          if (which === 'out') stdout += chunk; else stderr += chunk;
        };
        child.stdout.setEncoding('utf8');
        child.stderr.setEncoding('utf8');
        child.stdout.on('data', (c) => collect(c, 'out'));
        child.stderr.on('data', (c) => collect(c, 'err'));
        child.on('error', (err) => finish({ code: null, stdout, stderr: String(err && err.message || err) }));
        child.on('close', (code, signal) => finish({ code, signal, stdout, stderr, cancelled: entry.cancelled }));
        if (adapter.stdin) {
          child.stdin.on('error', () => { /* agent 提前退出时 stdin 会 EPIPE */ });
          child.stdin.end(prompt);
        }
      });

      if (out.cancelled) return { ok: false, error: 'cancelled' };
      if (out.timedOut) return { ok: false, error: 'timeout' };
      let patch = null;
      let parseError = null;
      try { patch = adapter.parse(out.stdout, ctx); } catch (err) { parseError = String(err && err.message || err); }
      if (patch && typeof patch === 'object' && !Array.isArray(patch)) return { ok: true, patch };
      const detail = (parseError || lastLines(out.stderr) || lastLines(out.stdout) || '').slice(0, 600);
      return { ok: false, error: out.code === 0 ? 'bad-output' : 'agent-failed', detail };
    } finally {
      fs.rm(workDir, { recursive: true, force: true }, () => {});
    }
  }

  function cancel(requestId) {
    const entry = running.get(requestId);
    if (!entry) return false;
    entry.cancelled = true;
    entry.cancel();
    return true;
  }

  function cancelAll() {
    running.forEach((entry) => { entry.cancelled = true; entry.cancel(); });
  }

  return { detect, version, run, test, cancel, cancelAll, getSettings, setSettings, setApiKey, listModels, supported, cliSupported };
}

function killTree(child) {
  if (!child || child.exitCode !== null) return;
  try { process.kill(-child.pid, 'SIGTERM'); } catch (e) {
    try { child.kill('SIGTERM'); } catch (err) { /* 已退出 */ }
  }
}

function lastLines(text) {
  const lines = String(text || '').trim().split(/\r?\n/).filter(Boolean);
  return lines.slice(-4).join('\n');
}

module.exports = {
  createAiAgents,
  API_ID,
  API_PRESETS,
  normalizeBaseUrl,
  sanitizeSettings,
  ADAPTERS,
  PATCH_SCHEMA,
  extractJsonObject,
  parseJsonEnvelope,
  parseJsonLines,
};
