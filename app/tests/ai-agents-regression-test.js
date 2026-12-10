/* 本地 AI agent 适配层回归测试:用假的 CLI 脚本模拟各家 agent 的输出格式,
 * 验证可执行文件探测、参数传递、输出解析、取消与超时。不需要真的安装任何 agent。 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  createAiAgents, sanitizeSettings, ADAPTERS, extractJsonObject, parseJsonEnvelope, parseJsonLines,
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
    assert.strictEqual(d.supported, false);
    assert.deepStrictEqual(d.agents, []);
    console.log('ai-agents: parsing ok (process tests skipped on Windows)');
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
  assert.deepStrictEqual(avail, { claude: true, codex: true, antigravity: true, gemini: true, cursor: true, kimi: true });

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

  // 商店版:整体不可用
  const store = createAiAgents({ isStoreBuild: true, env });
  const storeDetect = await store.detect();
  assert.strictEqual(storeDetect.supported, false);
  assert.deepStrictEqual(storeDetect.agents, []);
  assert.strictEqual((await store.run('claude', 'x')).error, 'unsupported');

  // ── 设置:白名单、范围、持久化、自定义路径只接受对应命令名 ──
  assert.deepStrictEqual(sanitizeSettings({ preferred: 'nope', timeoutSec: 5, paths: { claude: 'relative/claude', x: '/a' } }),
    { preferred: '', timeoutSec: 30, paths: {} });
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
  assert.deepStrictEqual(res.settings, { preferred: 'codex', timeoutSec: 45, paths: { claude: path.join(altDir, 'claude') } });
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

  fs.rmSync(altDir, { recursive: true, force: true });
  fs.rmSync(bin, { recursive: true, force: true });
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('ai-agents regression: all checks passed');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
