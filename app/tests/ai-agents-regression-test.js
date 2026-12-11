/* 本地 AI agent 适配层回归测试:用假的 CLI 脚本模拟各家 agent 的输出格式,
 * 验证可执行文件探测、参数传递、输出解析、取消与超时。不需要真的安装任何 agent。 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const {
  createAiAgents, sanitizeSettings, normalizeBaseUrl, ADAPTERS, API_ID, extractJsonObject, parseJsonEnvelope, parseJsonLines,
} = require('../ai-agents');

const PATCH = { summary: '标题改大', edits: [{ element: 1, html: null, styles: [{ selector: '@self', declarations: [{ property: 'font-size', value: '40px' }] }], insertBefore: null, insertAfter: null }] };

function writeScript(dir, name, body) {
  const file = path.join(dir, name);
  fs.writeFileSync(file, '#!' + process.execPath + '\n' + body);
  fs.chmodSync(file, 0o755);
  return file;
}

async function main() {
  // ── 纯解析 ──
  assert.deepStrictEqual(extractJsonObject(JSON.stringify(PATCH)), PATCH);
  assert.deepStrictEqual(extractJsonObject('好的,修改如下:\n```json\n' + JSON.stringify(PATCH) + '\n```'), PATCH);
  assert.deepStrictEqual(extractJsonObject('prefix ' + JSON.stringify(PATCH) + ' suffix'), PATCH);
  assert.strictEqual(extractJsonObject('no json here'), null);
  assert.deepStrictEqual(parseJsonEnvelope(JSON.stringify({ type: 'result', structured_output: PATCH, result: '' })), PATCH);
  assert.deepStrictEqual(parseJsonEnvelope(JSON.stringify({ response: JSON.stringify(PATCH) })), PATCH);
  assert.deepStrictEqual(parseJsonEnvelope(JSON.stringify({ result: '```json\n' + JSON.stringify(PATCH) + '\n```' })), PATCH);
  assert.throws(() => parseJsonEnvelope(JSON.stringify({ is_error: true, result: 'Not logged in' })), /Not logged in/);
  const kimiStream = [
    { role: 'assistant', content: '', tool_calls: [{ id: 1 }] },
    { role: 'tool', content: 'x' },
    { role: 'assistant', content: [{ type: 'text', text: JSON.stringify(PATCH) }] },
    { type: 'session.resume_hint', session: 'abc' },
  ].map((x) => JSON.stringify(x)).join('\n');
  assert.deepStrictEqual(parseJsonLines(kimiStream), PATCH);

  // ── 每个适配器都有完整定义,id 唯一 ──
  const ids = new Set();
  ADAPTERS.forEach((a) => {
    assert.ok(a.id && a.label && a.bins.length && typeof a.args === 'function' && typeof a.parse === 'function', a.id);
    assert.ok(!ids.has(a.id), 'duplicate ' + a.id);
    ids.add(a.id);
  });

  if (process.platform === 'win32') {
    const agents = createAiAgents({});
    const d = await agents.detect();
    // Windows:本地 CLI 不可用,只剩 API 直连
    assert.strictEqual(d.supported, true);
    assert.strictEqual(d.cliSupported, false);
    assert.deepStrictEqual(d.agents.map((a) => a.id), API_PROVIDERS.map((p) => p.id));
    assert.strictEqual((await agents.run('claude', 'x')).error, 'unsupported');
    await apiChecks(fs.mkdtempSync(path.join(os.tmpdir(), 'clay-ai-win-')));
    console.log('ai-agents: parsing + API ok (CLI process tests skipped on Windows)');
    return;
  }

  // ── 假 CLI:按各家格式输出 ──
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'clay-ai-bin-'));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clay-ai-tmp-'));
  const patchJson = JSON.stringify(JSON.stringify(PATCH));
  writeScript(bin, 'claude', `
const args = process.argv.slice(2);
let input = '';
process.stdin.on('data', (c) => { input += c; });
process.stdin.on('end', () => {
  if (!args.includes('-p') || !args.includes('--json-schema') || args[args.indexOf('--tools') + 1] !== '') process.exit(3);
  if (!input.includes('USER-REQUEST')) process.exit(4);
  process.stdout.write(JSON.stringify({ type: 'result', is_error: false, result: '', structured_output: JSON.parse(${patchJson}) }));
});`);
  writeScript(bin, 'codex', `
const fs = require('fs');
const args = process.argv.slice(2);
let input = '';
process.stdin.on('data', (c) => { input += c; });
process.stdin.on('end', () => {
  if (args[0] !== 'exec' || args[args.length - 1] !== '-') process.exit(3);
  const schema = JSON.parse(fs.readFileSync(args[args.indexOf('--output-schema') + 1], 'utf8'));
  if (!schema.required.includes('edits') || !schema.properties.edits.items.required.includes('styles')) process.exit(5);
  fs.writeFileSync(args[args.indexOf('-o') + 1], ${patchJson});
  process.stdout.write('{"type":"turn.completed"}\\n');
});`);
  writeScript(bin, 'gemini', `
const args = process.argv.slice(2);
if (process.env.GEMINI_CLI_TRUST_WORKSPACE !== 'true') process.exit(6);
if (!args[args.indexOf('-p') + 1].includes('USER-REQUEST')) process.exit(4);
process.stdout.write(JSON.stringify({ response: '\`\`\`json\\n' + ${patchJson} + '\\n\`\`\`', stats: {} }));`);
  writeScript(bin, 'grok', `process.stdout.write(JSON.stringify({ result: ${patchJson} }));`);
  writeScript(bin, 'kimi', `
process.stdout.write(JSON.stringify({ role: 'assistant', content: ${patchJson} }) + '\\n');
process.stdout.write(JSON.stringify({ type: 'session.resume_hint' }) + '\\n');`);
  writeScript(bin, 'agy', `process.stderr.write('Error: not signed in\\n'); process.exit(1);`);

  const env = { PATH: bin, HOME: path.join(tmp, 'home') };
  const agents = createAiAgents({ env, skipLoginShell: true, tmpDir: tmp, timeoutMs: 5000 });
  const detected = await agents.detect();
  assert.strictEqual(detected.supported, true);
  const avail = Object.fromEntries(detected.agents.map((a) => [a.id, a.available]));
  assert.deepStrictEqual(avail, { claude: true, codex: true, antigravity: true, gemini: true, cursor: true, kimi: true, api: false });

  for (const id of ['claude', 'codex', 'gemini', 'cursor', 'kimi']) {
    const res = await agents.run(id, 'context\nUSER-REQUEST', 'req-' + id);
    assert.deepStrictEqual(res, { ok: true, patch: PATCH }, id + ': ' + JSON.stringify(res));
  }

  const failed = await agents.run('antigravity', 'USER-REQUEST', 'req-agy');
  assert.strictEqual(failed.ok, false);
  assert.strictEqual(failed.error, 'agent-failed');
  assert.match(failed.detail, /not signed in/);

  assert.strictEqual((await agents.run('nope', 'x')).error, 'unknown-agent');
  assert.strictEqual((await agents.run('claude', '   ')).error, 'empty-prompt');
  assert.strictEqual((await agents.run('claude', 'x'.repeat(300 * 1024))).error, 'prompt-too-large');

  // 输出不是 JSON
  writeScript(bin, 'gemini', `process.stdout.write('Sorry, I cannot help with that.');`);
  assert.strictEqual((await agents.run('gemini', 'USER-REQUEST')).error, 'bad-output');

  // 取消:长时间运行的 agent 被结束,返回 cancelled
  writeScript(bin, 'gemini', `setTimeout(() => {}, 60000);`);
  const pending = agents.run('gemini', 'USER-REQUEST', 'req-cancel');
  await new Promise((r) => setTimeout(r, 300));
  assert.strictEqual(agents.cancel('req-cancel'), true);
  assert.strictEqual((await pending).error, 'cancelled');

  // 超时
  const quick = createAiAgents({ env, skipLoginShell: true, tmpDir: tmp, timeoutMs: 400 });
  assert.strictEqual((await quick.run('gemini', 'USER-REQUEST')).error, 'timeout');

  // 临时工作目录都被清理
  await new Promise((r) => setTimeout(r, 200));
  assert.deepStrictEqual(fs.readdirSync(tmp).filter((n) => n.startsWith('clay-ai-')), []);

  // 未安装
  const empty = createAiAgents({ env: { PATH: tmp, HOME: tmp }, skipLoginShell: true, tmpDir: tmp });
  assert.strictEqual((await empty.run('claude', 'x')).error, 'not-installed');

  // 商店版:本地 CLI 不可用,只剩 API 直连
  const store = createAiAgents({ isStoreBuild: true, env });
  const storeDetect = await store.detect();
  assert.strictEqual(storeDetect.supported, true);
  assert.strictEqual(storeDetect.cliSupported, false);
  assert.deepStrictEqual(storeDetect.agents.map((a) => a.id), [API_ID]);
  assert.strictEqual((await store.run('claude', 'x')).error, 'unsupported');
  assert.strictEqual((await store.run('api', 'x')).error, 'no-endpoint');

  // ── 设置:白名单、范围、持久化、自定义路径只接受对应命令名 ──
  assert.deepStrictEqual(sanitizeSettings({ preferred: 'nope', timeoutSec: 5, paths: { claude: 'relative/claude', x: '/a' } }),
    { preferred: '', timeoutSec: 30, paths: {}, api: { baseUrl: '', model: '', consentOrigin: '' } });
  // 接口地址:https,或本机回环上的 http;不带账号、查询串、锚点;去掉末尾 / 和误贴的 /chat/completions
  assert.strictEqual(normalizeBaseUrl('https://api.openai.com/v1/'), 'https://api.openai.com/v1');
  assert.strictEqual(normalizeBaseUrl(' https://api.deepseek.com/chat/completions '), 'https://api.deepseek.com');
  assert.strictEqual(normalizeBaseUrl('http://127.0.0.1:11434/v1'), 'http://127.0.0.1:11434/v1');
  assert.strictEqual(normalizeBaseUrl('http://localhost:1234/v1'), 'http://localhost:1234/v1');
  for (const bad of ['http://api.openai.com/v1', 'https://u:p@x.com/v1', 'https://x.com/v1?k=1', 'https://x.com/v1#a', 'ftp://x.com', 'file:///etc', 'javascript:alert(1)', 'x.com/v1', '', 'https://' + 'a'.repeat(300) + '.com'])
    assert.strictEqual(normalizeBaseUrl(bad), '', bad);
  // 0.2.0 的 DeepSeek 设置迁移成通用接口,同意只对 DeepSeek 的 origin 有效
  assert.deepStrictEqual(sanitizeSettings({ preferred: 'deepseek', models: { deepseek: 'deepseek-v4-pro' }, consent: { deepseek: true } }),
    { preferred: 'api', timeoutSec: 180, paths: {}, api: { baseUrl: 'https://api.deepseek.com', model: 'deepseek-v4-pro', consentOrigin: 'https://api.deepseek.com' } });
  assert.strictEqual(sanitizeSettings({ api: { baseUrl: 'https://a.com/v1', model: 'm', consentOrigin: 'https://b.com' } }).api.consentOrigin, '');
  assert.strictEqual(sanitizeSettings({ api: { baseUrl: 'https://a.com/v1', model: 'bad model' } }).api.model, '');
  assert.strictEqual(sanitizeSettings({ timeoutSec: 99999 }).timeoutSec, 600);
  const settingsFile = path.join(tmp, 'cfg', 'ai-settings.json');
  const altDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clay-ai-alt-'));
  writeScript(altDir, 'claude', `
if (process.argv[2] === '--version') { console.log('1.2.3 (alt)'); process.exit(0); }
let input = ''; process.stdin.on('data', (c) => { input += c; });
process.stdin.on('end', () => process.stdout.write(JSON.stringify({ structured_output: { summary: 'alt', edits: [] } })));`);
  const conf = createAiAgents({ env, skipLoginShell: true, tmpDir: tmp, settingsFile });
  let res = conf.setSettings({ preferred: 'codex', timeoutSec: 45, paths: { claude: path.join(altDir, 'claude'), codex: '/bin/sh' } });
  assert.strictEqual(res.ok, true);
  assert.deepStrictEqual(res.rejected, ['codex']);
  assert.deepStrictEqual(res.settings, { preferred: 'codex', timeoutSec: 45, paths: { claude: path.join(altDir, 'claude') }, api: { baseUrl: '', model: '', consentOrigin: '' } });
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(settingsFile, 'utf8')), res.settings);
  const reloaded = createAiAgents({ env, skipLoginShell: true, tmpDir: tmp, settingsFile });
  assert.deepStrictEqual(reloaded.getSettings(), res.settings);
  const d2 = await reloaded.detect();
  const claudeRow = d2.agents.find((a) => a.id === 'claude');
  assert.deepStrictEqual([claudeRow.path, claudeRow.custom, claudeRow.version], [path.join(altDir, 'claude'), true, '1.2.3 (alt)']);
  assert.strictEqual(d2.settings.preferred, 'codex');
  assert.deepStrictEqual(await reloaded.test('claude'), { status: 'ready' });
  // 快速检测:不跑 --version;版本号按 agent 单独取
  const quickDetect = await reloaded.detect({ versions: false });
  assert.strictEqual(quickDetect.agents.find((a) => a.id === 'claude').version, '');
  assert.strictEqual(quickDetect.agents.find((a) => a.id === 'claude').available, true);
  assert.strictEqual(await reloaded.version('claude'), '1.2.3 (alt)');
  assert.strictEqual(await reloaded.version('kimi-nope'), '');
  res = reloaded.setSettings({ paths: { claude: '' } });
  assert.deepStrictEqual(res.settings.paths, {});
  assert.strictEqual((await reloaded.detect()).agents.find((a) => a.id === 'claude').path, path.join(bin, 'claude'));

  // ── 并行:两个各要 ~800ms 的 agent 同时测试,总耗时接近最慢的那个而不是相加 ──
  const slow = `setTimeout(() => process.stdout.write(JSON.stringify({ result: JSON.stringify({ summary: 'ok', edits: [] }) })), 800);`;
  writeScript(bin, 'gemini', slow);
  writeScript(bin, 'grok', slow);
  const t0 = Date.now();
  const both = await Promise.all([reloaded.test('gemini'), reloaded.test('cursor')]);
  assert.deepStrictEqual(both, [{ status: 'ready' }, { status: 'ready' }]);
  assert.ok(Date.now() - t0 < 1500, 'tests run in parallel: ' + (Date.now() - t0) + 'ms');

  // ── 测试连接的状态分类 ──
  writeScript(bin, 'gemini', `process.stdout.write(JSON.stringify({ error: { message: 'Please set an Auth method: login with Google or GEMINI_API_KEY' } })); process.exit(1);`);
  assert.strictEqual((await reloaded.test('gemini')).status, 'auth');
  writeScript(bin, 'gemini', `process.stderr.write('segfault\\n'); process.exit(2);`);
  const broken = await reloaded.test('gemini');
  assert.strictEqual(broken.status, 'error');
  assert.match(broken.detail, /segfault/);
  assert.strictEqual((await empty.test('claude')).status, 'missing');

  await apiChecks(tmp);

  fs.rmSync(altDir, { recursive: true, force: true });
  fs.rmSync(bin, { recursive: true, force: true });
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('ai-agents regression: all checks passed');
}

/* ── API 直连(任意 OpenAI 兼容接口):本地假服务器模拟各种回包 ── */
async function apiChecks(tmp) {
  const seen = [];
  let mode = 'ok';
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const json = body ? JSON.parse(body) : null;
      seen.push({ url: req.url, method: req.method, auth: req.headers.authorization, json });
      const reply = (status, obj) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
      if (req.url === '/v1/models') return reply(200, { object: 'list', data: [{ id: 'model-b' }, { id: 'model-a' }, { id: 'bad id' }, { id: 'model-a' }] });
      if (req.url !== '/v1/chat/completions') return reply(404, { error: 'not found' });
      if (mode === 'auth') return reply(401, { error: { message: 'Authentication Fails, Your api key: ****abcd is invalid', type: 'authentication_error' } });
      if (mode === 'empty') return reply(200, { choices: [{ message: { content: '' }, finish_reason: 'length' }] });
      if (mode === 'slow') return setTimeout(() => reply(200, { choices: [{ message: { content: '{}' } }] }), 3000);
      // 有的兼容接口不认 response_format:400 后去掉它再试
      if (mode === 'strict' && json.response_format) return reply(400, { error: { message: 'response_format is not supported' } });
      const content = /Connectivity check/.test(json.messages[1].content) ? '{"summary":"ok","edits":[]}'
        : mode === 'think' ? '<think>let me see {"a":1}</think>\nHere you go:\n```json\n' + JSON.stringify(PATCH) + '\n```' : JSON.stringify(PATCH);
      return reply(200, { choices: [{ message: { content }, finish_reason: 'stop' }] });
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port + '/v1';
  const stored = new Map();
  const secrets = { get: (id) => stored.get(id) || null, set: (id, v) => { if (v) stored.set(id, v); else stored.delete(id); } };
  const settingsFile = path.join(tmp, 'cfg-api', 'ai-settings.json');
  const api = createAiAgents({ isStoreBuild: true, secrets, settingsFile, timeoutMs: 1000 });
  const entry = async () => (await api.detect()).agents.find((a) => a.id === API_ID);

  let a = await entry();
  assert.strictEqual(a.kind, 'api');
  assert.strictEqual(a.available, false);
  assert.ok(a.presets.some((p) => p.id === 'deepseek') && a.presets.some((p) => p.id === 'openai'));
  assert.strictEqual((await api.test(API_ID)).status, 'missing');

  // 没有接口地址时不收 Key;地址不合法时拒绝保存
  assert.strictEqual(api.setApiKey(API_ID, 'sk-1').error, 'no-endpoint');
  const badUrl = api.setSettings({ api: { baseUrl: 'http://evil.example.com/v1' } });
  assert.deepStrictEqual(badUrl.rejected, [API_ID]);
  assert.strictEqual(api.getSettings().api.baseUrl, '');
  assert.ok(api.setSettings({ api: { baseUrl: base + '/chat/completions', model: 'model-a' } }).ok);
  assert.strictEqual(api.getSettings().api.baseUrl, base);

  // Key:去掉首尾空白;带空格 / 过长的拒绝;只回末四位
  assert.strictEqual(api.setApiKey(API_ID, 'sk-has space').error, 'bad-key');
  assert.strictEqual(api.setApiKey(API_ID, 'x'.repeat(301)).error, 'bad-key');
  assert.strictEqual(api.setApiKey('deepseek', 'sk-1').error, 'unknown-agent');
  const saved = api.setApiKey(API_ID, '  sk-test-1234abcd \n');
  assert.strictEqual(saved.ok, true);
  assert.strictEqual(saved.keyHint, '••••abcd');
  assert.ok(!JSON.stringify(saved).includes('sk-test'), 'key never returned');
  assert.strictEqual(stored.get(API_ID), 'sk-test-1234abcd');
  a = await entry();
  assert.strictEqual(a.available, true);
  assert.strictEqual(a.model, 'model-a');
  assert.strictEqual(a.host, new URL(base).host);
  assert.ok(!JSON.stringify(await api.detect()).includes('sk-test'), 'detect never leaks the key');

  // 没同意发送数据前:不发请求(包括获取模型列表)
  const before = seen.length;
  assert.strictEqual((await api.run(API_ID, 'x', 'r0')).error, 'no-consent');
  assert.deepStrictEqual(await api.test(API_ID), { status: 'consent' });
  assert.strictEqual((await api.listModels()).error, 'no-consent');
  assert.strictEqual(seen.length, before, 'nothing sent without consent');
  assert.strictEqual((await entry()).consent, false);
  const consented = api.setSettings({ api: { consent: true } });
  assert.strictEqual(consented.api.consent, true);
  assert.strictEqual(api.getSettings().api.consentOrigin, new URL(base).origin);

  // 模型列表:去重、排序、丢掉不合法的 id
  assert.deepStrictEqual(await api.listModels(), { ok: true, models: ['model-a', 'model-b'] });
  assert.strictEqual(seen[seen.length - 1].auth, 'Bearer sk-test-1234abcd');

  // 正常一次修改:请求形状 + 补丁解析
  const ok = await api.run(API_ID, 'Make it bigger. Reply with json.', 'r1');
  assert.deepStrictEqual(ok, { ok: true, patch: PATCH });
  const req = seen[seen.length - 1];
  assert.strictEqual(req.url, '/v1/chat/completions');
  assert.strictEqual(req.auth, 'Bearer sk-test-1234abcd');
  assert.strictEqual(req.json.model, 'model-a');
  assert.deepStrictEqual(req.json.response_format, { type: 'json_object' });
  assert.match(req.json.messages[0].content, /json/);
  assert.strictEqual(req.json.messages[1].content, 'Make it bigger. Reply with json.');

  // 换模型
  assert.ok(api.setSettings({ api: { model: 'model-b' } }).ok);
  await api.run(API_ID, 'x', 'r2');
  assert.strictEqual(seen[seen.length - 1].json.model, 'model-b');
  assert.strictEqual(JSON.parse(fs.readFileSync(settingsFile, 'utf8')).api.model, 'model-b');
  assert.strictEqual((await entry()).consent, true, 'same server keeps consent');

  assert.deepStrictEqual(await api.test(API_ID), { status: 'ready' });

  // 不认 response_format 的接口:400 后去掉再试一次
  mode = 'strict';
  const n = seen.length;
  assert.deepStrictEqual(await api.run(API_ID, 'x', 'r-strict'), { ok: true, patch: PATCH });
  assert.strictEqual(seen.length - n, 2);
  assert.strictEqual(seen[seen.length - 1].json.response_format, undefined);
  assert.strictEqual(seen[seen.length - 1].json.max_tokens, undefined);

  // 推理模型把 JSON 包在思考过程和代码块里
  mode = 'think';
  assert.deepStrictEqual(await api.run(API_ID, 'x', 'r-think'), { ok: true, patch: PATCH });

  mode = 'auth';
  const auth = await api.run(API_ID, 'x', 'r3');
  assert.strictEqual(auth.error, 'auth');
  assert.match(auth.detail, /HTTP 401: Authentication Fails/);
  assert.strictEqual((await api.test(API_ID)).status, 'auth');

  mode = 'empty';
  assert.strictEqual((await api.run(API_ID, 'x', 'r4')).error, 'bad-output');

  mode = 'slow';
  assert.strictEqual((await api.run(API_ID, 'x', 'r5')).error, 'timeout');
  const pending = api.run(API_ID, 'x', 'r6', { timeoutMs: 5000 });
  await new Promise((r) => setTimeout(r, 100));
  assert.strictEqual(api.cancel('r6'), true);
  assert.strictEqual((await pending).error, 'cancelled');
  mode = 'ok';

  // 撤回同意后又不发了
  assert.ok(api.setSettings({ api: { consent: false } }).ok);
  assert.strictEqual(api.getSettings().api.consentOrigin, '');
  assert.strictEqual((await api.run(API_ID, 'x', 'r7')).error, 'no-consent');
  assert.ok(api.setSettings({ api: { consent: true } }).ok);

  // 404:提示检查地址(常见是少了 /v1)
  assert.ok(api.setSettings({ api: { baseUrl: base + '/wrong' } }).ok);
  // 换了路径但没换服务器:Key 和同意都保留
  assert.strictEqual(stored.get(API_ID), 'sk-test-1234abcd');
  assert.strictEqual((await entry()).consent, true);
  const notFound = await api.run(API_ID, 'x', 'r-404');
  assert.strictEqual(notFound.error, 'agent-failed');
  assert.match(notFound.detail, /HTTP 404/);
  assert.ok(api.setSettings({ api: { baseUrl: base } }).ok);

  // 换服务器(origin 变了):Key 和同意一起作废,不会把旧 Key 发到新地址
  const moved = api.setSettings({ api: { baseUrl: 'https://other.example.com/v1' } });
  assert.strictEqual(moved.ok, true);
  assert.strictEqual(moved.api.hasKey, false);
  assert.strictEqual(moved.api.consent, false);
  assert.strictEqual(stored.has(API_ID), false);
  const sentBefore = seen.length;
  assert.strictEqual((await api.run(API_ID, 'x', 'r8')).error, 'no-key');
  assert.strictEqual(seen.length, sentBefore);

  // 删 Key
  assert.ok(api.setSettings({ api: { baseUrl: base, model: 'model-a' } }).ok);
  api.setApiKey(API_ID, 'sk-2');
  const cleared = api.setApiKey(API_ID, '');
  assert.strictEqual(cleared.available, false);
  assert.strictEqual(stored.has(API_ID), false);

  // 0.2.0 迁移:Key 在 deepseek 下、设置是旧格式 → 第一次读 Key 时搬到通用接口
  const legacyFile = path.join(tmp, 'cfg-legacy', 'ai-settings.json');
  fs.mkdirSync(path.dirname(legacyFile), { recursive: true });
  fs.writeFileSync(legacyFile, JSON.stringify({ preferred: 'deepseek', timeoutSec: 120, paths: {}, models: { deepseek: 'deepseek-v4-pro' }, consent: { deepseek: true } }));
  const legacyStore = new Map([['deepseek', 'sk-legacy-9f3a']]);
  const legacySecrets = { get: (id) => legacyStore.get(id) || null, set: (id, v) => { if (v) legacyStore.set(id, v); else legacyStore.delete(id); } };
  const legacy = createAiAgents({ isStoreBuild: true, secrets: legacySecrets, settingsFile: legacyFile });
  assert.deepStrictEqual(legacy.getSettings().api, { baseUrl: 'https://api.deepseek.com', model: 'deepseek-v4-pro', consentOrigin: 'https://api.deepseek.com' });
  assert.strictEqual(legacy.getSettings().preferred, API_ID);
  const la = (await legacy.detect()).agents.find((x) => x.id === API_ID);
  assert.strictEqual(la.available, true);
  assert.strictEqual(la.consent, true);
  assert.strictEqual(la.preset, 'deepseek');
  assert.strictEqual(la.label, 'DeepSeek');
  assert.strictEqual(la.keyHint, '••••9f3a');
  assert.deepStrictEqual([...legacyStore.keys()], [API_ID]);
  // 只有 Key、旧设置里没有 DeepSeek 记录:补上 DeepSeek 地址,但不替用户同意
  const onlyKey = new Map([['deepseek', 'sk-legacy-0000']]);
  const ok2 = createAiAgents({ isStoreBuild: true, secrets: { get: (id) => onlyKey.get(id) || null, set: (id, v) => { if (v) onlyKey.set(id, v); else onlyKey.delete(id); } } });
  const oa = (await ok2.detect()).agents.find((x) => x.id === API_ID);
  assert.strictEqual(oa.baseUrl, 'https://api.deepseek.com');
  assert.strictEqual(oa.hasKey, true);
  assert.strictEqual(oa.consent, false);

  // 网络不通
  const down = createAiAgents({ isStoreBuild: true, secrets });
  down.setSettings({ api: { baseUrl: 'http://127.0.0.1:1/v1', model: 'm', consent: true } });
  down.setApiKey(API_ID, 'sk-1');
  assert.strictEqual((await down.run(API_ID, 'x')).error, 'agent-failed');

  server.closeAllConnections && server.closeAllConnections();
  await new Promise((r) => server.close(r));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
