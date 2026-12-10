/* 本地 AI agent 适配层回归测试:用假的 CLI 脚本模拟各家 agent 的输出格式,
 * 验证可执行文件探测、参数传递、输出解析、取消与超时。不需要真的安装任何 agent。 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const {
  createAiAgents, sanitizeSettings, ADAPTERS, API_PROVIDERS, extractJsonObject, parseJsonEnvelope, parseJsonLines,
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
  assert.deepStrictEqual(avail, { claude: true, codex: true, antigravity: true, gemini: true, cursor: true, kimi: true, deepseek: false });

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
  assert.deepStrictEqual(storeDetect.agents.map((a) => a.id), API_PROVIDERS.map((p) => p.id));
  assert.strictEqual((await store.run('claude', 'x')).error, 'unsupported');
  assert.strictEqual((await store.run('deepseek', 'x')).error, 'no-key');

  // ── 设置:白名单、范围、持久化、自定义路径只接受对应命令名 ──
  assert.deepStrictEqual(sanitizeSettings({ preferred: 'nope', timeoutSec: 5, paths: { claude: 'relative/claude', x: '/a' } }),
    { preferred: '', timeoutSec: 30, paths: {}, models: {}, consent: {} });
  assert.deepStrictEqual(sanitizeSettings({ preferred: 'deepseek', models: { deepseek: 'deepseek-v4-pro', x: 'y' } }).models, { deepseek: 'deepseek-v4-pro' });
  assert.deepStrictEqual(sanitizeSettings({ models: { deepseek: 'gpt-x' } }).models, {});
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
  assert.deepStrictEqual(res.settings, { preferred: 'codex', timeoutSec: 45, paths: { claude: path.join(altDir, 'claude') }, models: {}, consent: {} });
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

/* ── API 直连(DeepSeek,OpenAI 兼容):本地假服务器模拟各种回包 ── */
async function apiChecks(tmp) {
  const seen = [];
  let mode = 'ok';
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const json = JSON.parse(body);
      seen.push({ url: req.url, auth: req.headers.authorization, json });
      const reply = (status, obj) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
      if (mode === 'auth') return reply(401, { error: { message: 'Authentication Fails, Your api key: ****abcd is invalid', type: 'authentication_error' } });
      if (mode === 'empty') return reply(200, { choices: [{ message: { content: '' }, finish_reason: 'length' }] });
      if (mode === 'slow') return setTimeout(() => reply(200, { choices: [{ message: { content: '{}' } }] }), 3000);
      const content = /Connectivity check/.test(json.messages[1].content) ? '{"summary":"ok","edits":[]}' : JSON.stringify(PATCH);
      return reply(200, { choices: [{ message: { content }, finish_reason: 'stop' }] });
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port;
  const stored = new Map();
  const secrets = { get: (id) => stored.get(id) || null, set: (id, v) => { if (v) stored.set(id, v); else stored.delete(id); } };
  const settingsFile = path.join(tmp, 'cfg-api', 'ai-settings.json');
  const api = createAiAgents({ isStoreBuild: true, secrets, apiBaseUrls: { deepseek: base }, settingsFile, timeoutMs: 1000 });

  let ds = (await api.detect()).agents.find((a) => a.id === 'deepseek');
  assert.strictEqual(ds.kind, 'api');
  assert.strictEqual(ds.available, false);
  assert.strictEqual((await api.test('deepseek')).status, 'missing');

  // Key:去掉首尾空白;带空格 / 过长的拒绝;只回末四位
  assert.strictEqual(api.setApiKey('deepseek', 'sk-has space').error, 'bad-key');
  assert.strictEqual(api.setApiKey('deepseek', 'x'.repeat(301)).error, 'bad-key');
  assert.strictEqual(api.setApiKey('nope', 'sk-1').error, 'unknown-agent');
  const saved = api.setApiKey('deepseek', '  sk-test-1234abcd \n');
  assert.strictEqual(saved.ok, true);
  assert.strictEqual(saved.keyHint, '••••abcd');
  assert.ok(!JSON.stringify(saved).includes('sk-test'), 'key never returned');
  assert.strictEqual(stored.get('deepseek'), 'sk-test-1234abcd');
  ds = (await api.detect()).agents.find((a) => a.id === 'deepseek');
  assert.strictEqual(ds.available, true);
  assert.strictEqual(ds.model, 'deepseek-flash');
  assert.ok(!JSON.stringify(await api.detect()).includes('sk-test'), 'detect never leaks the key');

  // 没同意发送数据前:不发请求
  const before = seen.length;
  assert.strictEqual((await api.run('deepseek', 'x', 'r0')).error, 'no-consent');
  assert.deepStrictEqual(await api.test('deepseek'), { status: 'consent' });
  assert.strictEqual(seen.length, before, 'nothing sent without consent');
  assert.strictEqual((await api.detect()).agents.find((a) => a.id === 'deepseek').consent, false);
  assert.ok(api.setSettings({ consent: { deepseek: true, claude: true } }).ok);
  assert.deepStrictEqual(api.getSettings().consent, { deepseek: true });
  assert.strictEqual((await api.detect()).agents.find((a) => a.id === 'deepseek').host, new URL(API_PROVIDERS[0].baseUrl).host);

  // 正常一次修改:请求形状 + 补丁解析
  const ok = await api.run('deepseek', 'Make it bigger. Reply with json.', 'r1');
  assert.deepStrictEqual(ok, { ok: true, patch: PATCH });
  const req = seen[seen.length - 1];
  assert.strictEqual(req.url, '/chat/completions');
  assert.strictEqual(req.auth, 'Bearer sk-test-1234abcd');
  assert.strictEqual(req.json.model, 'deepseek-flash');
  assert.deepStrictEqual(req.json.response_format, { type: 'json_object' });
  assert.match(req.json.messages[0].content, /json/);
  assert.strictEqual(req.json.messages[1].content, 'Make it bigger. Reply with json.');

  // 换模型
  assert.ok(api.setSettings({ models: { deepseek: 'deepseek-v4-pro' } }).ok);
  await api.run('deepseek', 'x', 'r2');
  assert.strictEqual(seen[seen.length - 1].json.model, 'deepseek-v4-pro');
  assert.strictEqual(JSON.parse(fs.readFileSync(settingsFile, 'utf8')).models.deepseek, 'deepseek-v4-pro');

  assert.deepStrictEqual(await api.test('deepseek'), { status: 'ready' });

  mode = 'auth';
  const auth = await api.run('deepseek', 'x', 'r3');
  assert.strictEqual(auth.error, 'auth');
  assert.match(auth.detail, /HTTP 401: Authentication Fails/);
  assert.strictEqual((await api.test('deepseek')).status, 'auth');

  mode = 'empty';
  assert.strictEqual((await api.run('deepseek', 'x', 'r4')).error, 'bad-output');

  mode = 'slow';
  assert.strictEqual((await api.run('deepseek', 'x', 'r5')).error, 'timeout');
  const pending = api.run('deepseek', 'x', 'r6', { timeoutMs: 5000 });
  await new Promise((r) => setTimeout(r, 100));
  assert.strictEqual(api.cancel('r6'), true);
  assert.strictEqual((await pending).error, 'cancelled');

  // 撤回同意后又不发了
  assert.ok(api.setSettings({ consent: { deepseek: false } }).ok);
  assert.deepStrictEqual(api.getSettings().consent, {});
  assert.strictEqual((await api.run('deepseek', 'x', 'r7')).error, 'no-consent');
  assert.ok(api.setSettings({ consent: { deepseek: true } }).ok);

  // 删 Key
  const cleared = api.setApiKey('deepseek', '');
  assert.strictEqual(cleared.available, false);
  assert.strictEqual(stored.has('deepseek'), false);

  // 网络不通
  const down = createAiAgents({ isStoreBuild: true, secrets, apiBaseUrls: { deepseek: 'http://127.0.0.1:1' } });
  down.setApiKey('deepseek', 'sk-1');
  down.setSettings({ consent: { deepseek: true } });
  assert.strictEqual((await down.run('deepseek', 'x')).error, 'agent-failed');

  server.closeAllConnections && server.closeAllConnections();
  await new Promise((r) => server.close(r));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
