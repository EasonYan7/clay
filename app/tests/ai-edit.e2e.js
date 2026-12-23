/* 端到端:真实主进程 + preload + 编辑器,PATH 里放一个假的 `claude`。
 * 选中元素 → 工具栏 AI 按钮 → 输入描述 → 应用补丁 → 历史显示 AI 标签 → 一步撤销还原。 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { app, BrowserWindow } = require('electron');

const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clay-ai-edit-test-'));
const binDir = path.join(testDir, 'bin');
const promptLog = path.join(testDir, 'prompt.txt');
fs.mkdirSync(binDir);
fs.mkdirSync(path.join(testDir, 'home'));

const PATCH = {
  summary: '标题放大并改成深蓝色',
  html: null,
  styles: [{ selector: '@self', declarations: [
    { property: 'font-size', value: '48px' },
    { property: 'color', value: 'rgb(10, 30, 90)' },
    { property: 'background-color', value: 'rgb(240, 240, 240)' },
  ] }],
  insertBefore: null,
  insertAfter: null,
};

fs.writeFileSync(path.join(binDir, 'claude'), `#!/usr/bin/env node
const fs = require('fs');
if (process.argv[2] === '--version') { process.stdout.write('9.9.9 (Claude Code)\\n'); process.exit(0); }
let input = '';
process.stdin.on('data', (c) => { input += c; });
process.stdin.on('end', () => {
  if (fs.existsSync(${JSON.stringify(path.join(testDir, 'logged-out'))})) {
    process.stdout.write(JSON.stringify({ type: 'result', is_error: true, result: 'Not logged in · Please run /login' }));
    process.exit(1);
  }
  fs.writeFileSync(${JSON.stringify(promptLog)}, input);
  // MULTI:给提示词里列出的每个元素各返回一项,字号 = 30 + 编号
  const count = Math.max(1, (input.match(/^## Selected element \\d+ \\(outerHTML\\)/gm) || []).length);
  const out = input.includes('MULTI')
    ? { summary: '多个元素一起改', edits: Array.from({ length: count }, (_, i) => ({ element: i + 1, html: null, insertBefore: null, insertAfter: null,
        styles: [{ selector: '@self', declarations: [{ property: 'font-size', value: (30 + i + 1) + 'px' }] }] })) }
    : ${JSON.stringify(PATCH)};
  setTimeout(() => process.stdout.write(JSON.stringify({ type: 'result', is_error: false, result: '', structured_output: out })), input.includes('SLOW') ? 1800 : 200);
});
`);
fs.chmodSync(path.join(binDir, 'claude'), 0o755);

process.env.PATH = binDir + path.delimiter + (process.env.PATH || '');
process.env.HOME = path.join(testDir, 'home');
process.env.SHELL = '/bin/false';   // 不读开发机的登录 shell,保证只用假 claude
process.env.CLAY_USERDATA = path.join(testDir, 'user-data');
process.env.CLAY_TEST_MEMORY_SECRETS = '1';   // 不碰系统钥匙串(macOS CI 上会弹窗挂住)
// 兜底:任何一步卡住都在 3 分钟内失败退出,而不是等 CI 30 分钟超时
setTimeout(() => { process.stderr.write('ai-edit.e2e: timed out after 180s\n'); app.exit(1); }, 180000).unref();

const fixture = `<!doctype html><html><head><style>
  .title{font-size:20px;color:red}
</style></head><body><section><h1 class="title">Hello</h1><p>Body</p></section></body></html>`;

function wait(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

require('../main');

app.whenReady().then(async () => {
  let ok = false;
  try {
    let win = null;
    for (let i = 0; i < 100 && !win; i++) { win = BrowserWindow.getAllWindows()[0]; if (!win) await wait(50); }
    assert(win, 'main window was not created');
    if (win.webContents.isLoading()) await new Promise((r) => win.webContents.once('did-finish-load', r));
    const js = (code) => win.webContents.executeJavaScript(code);
    await js(`(async () => { await window.__clayReady; return true; })()`);

    const detected = await js('window.clay.aiAgents()');
    assert.strictEqual(detected.supported, true);
    assert.strictEqual(detected.agents.find((a) => a.id === 'claude').available, true);

    await js(`(async () => {
      await window.__clay.runImport(${JSON.stringify(fixture)}, 'ai-edit', '', 'ai-edit-test');
      await new Promise((r) => setTimeout(r, 1500));
      return true;
    })()`);

    const style = () => js(`(() => {
      const h1 = window.__clayEditor.Canvas.getDocument().querySelector('h1');
      const cs = getComputedStyle(h1);
      return { size: cs.fontSize, color: cs.color, bg: cs.backgroundColor };
    })()`);
    assert.deepStrictEqual(await style(), { size: '20px', color: 'rgb(255, 0, 0)', bg: 'rgba(0, 0, 0, 0)' });

    await js(`(() => { const ed = window.__clayEditor; ed.select(ed.getWrapper().find('h1')[0]); return true; })()`);
    let hasButton = false;
    for (let i = 0; i < 40 && !hasButton; i++) {
      hasButton = await js(`window.__clayEditor.getSelected().get('toolbar').some((x) => x.command === 'clay:ai-edit')`);
      if (!hasButton) await wait(100);
    }
    assert.strictEqual(hasButton, true, 'AI toolbar button missing');

    await js(`window.__clayEditor.runCommand('clay:ai-edit')`);
    await wait(200);
    const opened = await js(`(() => {
      const pop = document.querySelector('#ai-pop');
      return { visible: !pop.hidden, agent: pop.querySelector('.ai-agent').value };
    })()`);
    assert.deepStrictEqual(opened, { visible: true, agent: 'claude' });

    await js(`(() => {
      const pop = document.querySelector('#ai-pop');
      pop.querySelector('.ai-input').value = '把标题改大,颜色改成深蓝,加浅灰背景';
      pop.querySelector('.ai-go').click();
      return true;
    })()`);
    let applied = null;
    for (let i = 0; i < 60; i++) {
      applied = await style();
      if (applied.size === '48px') break;
      await wait(100);
    }
    assert.deepStrictEqual(applied, { size: '48px', color: 'rgb(10, 30, 90)', bg: 'rgb(240, 240, 240)' });
    assert.strictEqual(await js(`document.querySelector('#ai-pop').hidden`), true, 'popover should close after success');

    const prompt = fs.readFileSync(promptLog, 'utf8');
    assert.match(prompt, /把标题改大/);
    assert.match(prompt, /\.title \{ font-size: 20px; color: red; \}/);
    assert.match(prompt, /<h1[^>]*class="title"/);

    await wait(500);
    const labels = await js(`(() => { window.__clay.renderHistory(); return [...document.querySelectorAll('#history-mount .hi-label')].map((n) => n.textContent); })()`);
    assert(labels.some((l) => /^AI[:：] ?/.test(l) && l.endsWith(PATCH.summary)), 'history labels: ' + JSON.stringify(labels));

    await js(`document.querySelector('#btn-undo').click()`);
    await wait(400);
    assert.deepStrictEqual(await style(), { size: '20px', color: 'rgb(255, 0, 0)', bg: 'rgba(0, 0, 0, 0)' }, 'one undo should revert the AI edit');

    // 并行:A(标题,慢)还在改时选中 B(段落)再提一个;两个都落地、各自一步撤销。
    const pStyle = () => js(`getComputedStyle(window.__clayEditor.Canvas.getDocument().querySelector('p')).fontSize`);
    const pBefore = await pStyle();
    const submitOn = async (sel, text) => {
      await js(`(() => { const ed = window.__clayEditor; ed.select(ed.getWrapper().find(${JSON.stringify(sel)})[0]); ed.runCommand('clay:ai-edit'); return true; })()`);
      await wait(250);
      return js(`(() => {
        const pop = document.querySelector('#ai-pop');
        const state = { visible: !pop.hidden, busy: pop.classList.contains('busy'), value: pop.querySelector('.ai-input').value };
        pop.querySelector('.ai-input').value = ${JSON.stringify(text)};
        pop.querySelector('.ai-go').click();
        return state;
      })()`);
    };
    assert.deepStrictEqual(await submitOn('h1', 'SLOW 标题改大'), { visible: true, busy: false, value: '' });
    await wait(150);
    const bState = await submitOn('p', '段落改大');
    assert.deepStrictEqual(bState, { visible: true, busy: false, value: '' }, 'B starts idle while A is running');
    await wait(80);
    assert.strictEqual(await js(`document.querySelectorAll('#ai-busy-layer .ai-busy-box').length`), 2, 'both elements marked as running');
    await js(`(() => { const ed = window.__clayEditor; ed.select(ed.getWrapper().find('h1')[0]); ed.runCommand('clay:ai-edit'); return true; })()`);
    await wait(150);
    assert.deepStrictEqual(await js(`(() => { const p = document.querySelector('#ai-pop'); return { busy: p.classList.contains('busy'), value: p.querySelector('.ai-input').value }; })()`),
      { busy: true, value: 'SLOW 标题改大' }, 'reopening A shows its running state');
    for (let i = 0; i < 60 && (await pStyle()) !== '48px'; i++) await wait(100);
    assert.strictEqual(await pStyle(), '48px', 'B applied while A still running');
    assert.strictEqual((await style()).size, '20px', 'A not applied yet');
    for (let i = 0; i < 60 && (await style()).size !== '48px'; i++) await wait(100);
    assert.strictEqual((await style()).size, '48px', 'A applied');
    await wait(200);
    assert.strictEqual(await js(`document.querySelector('#ai-busy-layer').hidden`), true, 'busy marks cleared');
    await js(`document.querySelector('#btn-undo').click()`);
    await wait(400);
    assert.strictEqual((await style()).size, '20px', 'undo reverts A only');
    assert.strictEqual(await pStyle(), '48px');
    await js(`document.querySelector('#btn-undo').click()`);
    await wait(400);
    assert.strictEqual(await pStyle(), pBefore, 'second undo reverts B');

    // 多选:一次对话改一组;组之间可以重叠(h1+p 慢,p 单独快),各自一步撤销。
    const sizes = () => js(`(() => { const d = window.__clayEditor.Canvas.getDocument(); return ['h1', 'p', 'section'].map((s) => getComputedStyle(d.querySelector(s)).fontSize); })()`);
    const base = await sizes();
    const submitGroup = async (sels, text) => {
      await js(`(() => { const ed = window.__clayEditor; const w = ed.getWrapper(); ed.select(${JSON.stringify(sels)}.map((s) => w.find(s)[0])); ed.runCommand('clay:ai-edit'); return true; })()`);
      await wait(250);
      return js(`(() => {
        const pop = document.querySelector('#ai-pop');
        const state = { visible: !pop.hidden, title: pop.querySelector('.ai-title').textContent };
        pop.querySelector('.ai-input').value = ${JSON.stringify(text)};
        pop.querySelector('.ai-go').click();
        return state;
      })()`);
    };
    // 多选可视化:每个选中元素一个编号框,顺序 = getSelectedAll 顺序 = 发给 AI 的编号;弹层列出编号和元素名
    await js(`(() => { const ed = window.__clayEditor; const w = ed.getWrapper(); ed.select([w.find('p')[0], w.find('h1')[0]]); return true; })()`);
    await wait(200);
    const numbered = await js(`(() => {
      const d = window.__clayEditor.Canvas.getDocument();
      const frame = document.querySelector('.gjs-frame').getBoundingClientRect();
      return [...document.querySelectorAll('#sel-num-layer .sel-num-box')].map((b) => {
        const r = b.getBoundingClientRect();
        const hit = ['h1', 'p'].find((s) => Math.abs(d.querySelector(s).getBoundingClientRect().top + frame.top - r.top) < 2);
        return b.querySelector('.sel-num-tag').textContent + ':' + hit;
      });
    })()`);
    const order = await js(`window.__clayEditor.getSelectedAll().map((c, i) => (i + 1) + ':' + c.get('tagName'))`);
    assert.deepStrictEqual(numbered, order, 'numbered boxes follow the same order as the AI prompt');
    assert.strictEqual(numbered.length, 2);
    await js(`window.__clayEditor.runCommand('clay:ai-edit')`);
    await wait(200);
    const chips = await js(`[...document.querySelectorAll('#ai-pop .ai-chip')].map((c) => c.textContent)`);
    assert.strictEqual(chips.length, 2);
    assert.match(chips[0], /^1/);
    assert.match(chips[1], /^2/);
    await js(`document.querySelector('#ai-pop .ai-x').click()`);
    await js(`(() => { const ed = window.__clayEditor; ed.select(ed.getWrapper().find('h1')[0]); return true; })()`);
    await wait(200);
    assert.strictEqual(await js(`document.querySelector('#sel-num-layer').hidden`), true, 'single selection has no number badges');

    const g1 = await submitGroup(['h1', 'p'], 'MULTI SLOW 一起放大');
    assert.strictEqual(g1.visible, true);
    assert.match(g1.title, /2/, 'title shows element count: ' + g1.title);
    await wait(150);
    await submitGroup(['p'], 'MULTI 再改一组');
    await wait(80);
    const tags = await js(`[...document.querySelectorAll('#ai-busy-layer .ai-busy-tag')].map((n) => n.textContent)`);
    assert.strictEqual(tags.length, 2, 'h1 and p marked: ' + JSON.stringify(tags));
    assert(tags.some((x) => /×2/.test(x)), 'p is in two jobs: ' + JSON.stringify(tags));
    for (let i = 0; i < 60 && (await sizes())[1] !== '31px'; i++) await wait(100);
    assert.deepStrictEqual(await sizes(), [base[0], '31px', base[2]], 'fast group applied first');
    for (let i = 0; i < 60 && (await sizes())[0] !== '31px'; i++) await wait(100);
    assert.deepStrictEqual(await sizes(), ['31px', '32px', base[2]], 'slow group applied to h1 and p');
    await js(`document.querySelector('#btn-undo').click()`);
    await wait(400);
    assert.deepStrictEqual(await sizes(), [base[0], '31px', base[2]], 'one undo reverts the whole slow group');
    await js(`document.querySelector('#btn-undo').click()`);
    await wait(400);
    assert.deepStrictEqual(await sizes(), base, 'second undo reverts the other group');


    // 设置页:状态、版本、测试连接(就绪 / 未登录)、首选 agent 持久化、非法路径拒收
    // 设置分栏:默认“通用”;快捷键、关于、主题偏好
    await js(`window.__clay.openSettings()`);
    await wait(300);
    const panes = await js(`[...document.querySelectorAll('#settings-modal .set-pane')].filter((p) => !p.hidden).map((p) => p.dataset.pane)`);
    assert.deepStrictEqual(panes, ['general']);
    assert.strictEqual(await js(`document.querySelector('#set-theme').value`), 'dark');
    await js(`(() => { const s = document.querySelector('#set-theme'); s.value = 'light'; s.dispatchEvent(new Event('change')); return true; })()`);
    await wait(100);
    assert.strictEqual(await js(`document.body.classList.contains('light')`), true, 'theme preference applied');
    assert.strictEqual(await js(`localStorage.getItem('clay-theme')`), 'light');
    await js(`(() => { const s = document.querySelector('#set-theme'); s.value = 'dark'; s.dispatchEvent(new Event('change')); return true; })()`);
    await js(`document.querySelector('#settings-modal .set-nav [data-pane="keys"]').click()`);
    await wait(100);
    const keyRows = await js(`[...document.querySelectorAll('#settings-keys .set-key-row kbd')].map((k) => k.textContent)`);
    assert.ok(keyRows.length >= 10 && keyRows.some((k) => /S$/.test(k)), 'shortcut list: ' + JSON.stringify(keyRows));
    await js(`document.querySelector('#settings-modal .set-nav [data-pane="about"]').click()`);
    await wait(300);
    assert.match(await js(`document.querySelector('#settings-about .set-about-ver').textContent`), /\d+\.\d+\.\d+/);
    assert.ok(await js(`[...document.querySelectorAll('#settings-about button')].length >= 1`), 'about actions');
    await js(`document.querySelector('#settings-modal [data-close]').click()`);

    await js(`window.__clay.openSettings('ai')`);
    await wait(400);
    const row = () => js(`(() => {
      const r = document.querySelector('#settings-ai .set-agent[data-agent="claude"]');
      return r && { status: r.querySelector('.set-status').className.replace('set-status ', ''), ver: r.querySelector('.set-ver').textContent,
        detail: r.querySelector('.set-agent-detail').hidden ? '' : r.querySelector('.set-agent-detail').textContent };
    })()`);
    // 第一次打开设置会自动并行测试所有已安装的 agent;版本号单独并行补上
    let r1 = null;
    for (let i = 0; i < 50; i++) { r1 = await row(); if (r1.status !== 'testing' && r1.ver !== '…') break; await wait(100); }
    assert.deepStrictEqual(r1, { status: 'ready', ver: '9.9.9 (Claude Code)', detail: '' }, 'auto test on open: ' + JSON.stringify(r1));
    // 开发机上 /opt/homebrew/bin 等常见目录里可能真装着 codex:只检查它和检测结果一致
    const codexFound = (await js('window.clay.aiAgents()')).agents.find((a) => a.id === 'codex').available;
    if (!codexFound) assert.strictEqual(await js(`document.querySelector('#settings-ai .set-agent[data-agent="codex"] .set-status').className`), 'set-status missing');
    fs.writeFileSync(path.join(testDir, 'logged-out'), '');
    await js(`document.querySelector('#settings-ai .set-agent[data-agent="claude"] .set-test').click()`);
    for (let i = 0; i < 50; i++) { r1 = await row(); if (r1.status !== 'testing') break; await wait(100); }
    assert.strictEqual(r1.status, 'auth', 'logged-out agent detected: ' + JSON.stringify(r1));
    assert.match(r1.detail, /Terminal|终端/);
    fs.rmSync(path.join(testDir, 'logged-out'));
    await js(`(() => { const s = document.querySelector('#set-ai-preferred'); s.value = 'claude'; s.dispatchEvent(new Event('change')); return true; })()`);
    await wait(300);
    const saved = JSON.parse(fs.readFileSync(path.join(process.env.CLAY_USERDATA, 'ai-settings.json'), 'utf8'));
    assert.strictEqual(saved.preferred, 'claude');
    const bad = await js(`window.clay.aiSettings({ paths: { claude: '/bin/sh' } })`);
    assert.deepStrictEqual(bad.rejected, ['claude'], 'non-claude executable rejected');
    assert.strictEqual(bad.settings.paths.claude, undefined);

    // OpenAI 兼容接口(API 直连):填地址和模型 → 填 Key → 只显示末四位、落盘不含明文 → 测试连接 → 弹层选它改元素
    const apiSeen = [];
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        if (req.url === '/v1/models') { apiSeen.push({ auth: req.headers.authorization, models: true }); return res.end(JSON.stringify({ data: [{ id: 'model-x' }, { id: 'model-y' }] })); }
        const json = JSON.parse(body);
        apiSeen.push({ url: req.url, auth: req.headers.authorization, json });
        const user = json.messages[json.messages.length - 1].content;
        const patch = /Connectivity check/.test(user) ? { summary: 'ok', edits: [] }
          : { summary: '字号 44', edits: [{ element: 1, html: null, styles: [{ selector: '@self', declarations: [{ property: 'font-size', value: '44px' }] }], insertBefore: null, insertAfter: null }] };
        res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(patch) }, finish_reason: 'stop' }] }));
      });
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const apiBase = 'http://127.0.0.1:' + server.address().port + '/v1';
    const ROW = `#settings-ai .set-agent[data-agent="api"]`;
    const apiRow = () => js(`(() => {
      const r = document.querySelector('${ROW}');
      return r && { status: r.querySelector('.set-status').className.replace('set-status ', ''), hint: /^•/.test(r.querySelector('.set-key').placeholder) ? r.querySelector('.set-key').placeholder : '',
        test: !r.querySelector('.set-test').hidden, clear: !r.querySelector('.set-key-clear').hidden, model: r.querySelector('.set-model').value,
        base: r.querySelector('.set-base').value, keyDisabled: r.querySelector('.set-key').disabled };
    })()`);
    assert.deepStrictEqual(await apiRow(), { status: 'missing', hint: '', test: false, clear: false, model: '', base: '', keyDisabled: true });
    const setField = (cls, value) => js(`(() => {
      const el = document.querySelector('${ROW} ${cls}'); el.value = ${JSON.stringify(value)}; el.dispatchEvent(new Event('change')); return true;
    })()`);
    // 不合法的地址:拒绝并提示,什么都不存
    await setField('.set-base', 'http://example.com/v1');
    await wait(300);
    assert.strictEqual((await apiRow()).base, '');
    // 预设一键填地址
    await setField('.set-preset', 'deepseek');
    await wait(300);
    assert.deepStrictEqual(await js(`(() => { const r = document.querySelector('${ROW}'); return [r.querySelector('.set-base').value, r.querySelector('.set-model').value, r.querySelector('.set-preset').value, !r.querySelector('.set-key-link').hidden]; })()`),
      ['https://api.deepseek.com', 'deepseek-flash', 'deepseek', true]);
    await setField('.set-base', apiBase + '/');
    await wait(300);
    await setField('.set-model', 'model-x');
    await wait(300);
    let r0 = await apiRow();
    assert.strictEqual(r0.base, apiBase);
    assert.strictEqual(r0.model, 'model-x');
    assert.strictEqual(r0.keyDisabled, false);
    const typeKey = () => js(`(() => {
      const input = document.querySelector('${ROW} .set-key');
      input.value = 'sk-e2e-secret-9f3a';
      input.dispatchEvent(new Event('input'));
      document.querySelector('${ROW} .set-key-save').click();
      return true;
    })()`);
    // 第一次填 Key 先弹同意框:拒绝 → 不保存、不发请求
    process.env.CLAY_TEST_CONFIRM_RESPONSE = '0';
    await typeKey();
    await wait(400);
    assert.strictEqual((await apiRow()).status, 'missing', 'declined consent keeps key unsaved');
    assert.strictEqual(apiSeen.length, 0);
    process.env.CLAY_TEST_CONFIRM_RESPONSE = '1';
    await typeKey();
    let d1 = null;
    for (let i = 0; i < 50; i++) { d1 = await apiRow(); if (d1 && d1.status === 'ready') break; await wait(100); }
    assert.deepStrictEqual(d1, { status: 'ready', hint: '••••9f3a', test: true, clear: true, model: 'model-x', base: apiBase, keyDisabled: false }, 'api ready: ' + JSON.stringify(d1));
    assert.strictEqual(apiSeen[0].auth, 'Bearer sk-e2e-secret-9f3a');
    assert.strictEqual(apiSeen[0].url, '/v1/chat/completions');
    assert.ok(!JSON.stringify(await js('window.clay.aiAgents()')).includes('sk-e2e'), 'renderer never sees the key');
    const keysFile = path.join(process.env.CLAY_USERDATA, 'ai-keys.json');
    if (fs.existsSync(keysFile)) assert.ok(!fs.readFileSync(keysFile, 'utf8').includes('sk-e2e'), 'key is not stored in plain text');
    // 获取模型列表 → 填进候选
    await js(`document.querySelector('${ROW} .set-list-models').click()`);
    let opts = [];
    for (let i = 0; i < 30; i++) { opts = await js(`[...document.querySelectorAll('#set-model-list option')].map((o) => o.value)`); if (opts.length) break; await wait(100); }
    assert.deepStrictEqual(opts, ['model-x', 'model-y']);
    await setField('.set-model', 'model-y');
    await wait(300);
    const savedAi = JSON.parse(fs.readFileSync(path.join(process.env.CLAY_USERDATA, 'ai-settings.json'), 'utf8'));
    assert.deepStrictEqual(savedAi.api, { baseUrl: apiBase, model: 'model-y', consentOrigin: new URL(apiBase).origin });
    assert.match(await js(`document.querySelector('${ROW} .set-consent').textContent`), /127\.0\.0\.1/);
    await js(`document.querySelector('#settings-modal .modal-close, #settings-modal [data-close]') && document.querySelector('#settings-modal .modal-close, #settings-modal [data-close]').click()`);

    await js(`(() => { const ed = window.__clayEditor; ed.select(ed.getWrapper().find('h1')[0]); return true; })()`);
    await js(`window.__clayEditor.runCommand('clay:ai-edit')`);
    await wait(200);
    const options = await js(`[...document.querySelectorAll('#ai-pop .ai-agent option')].map((o) => o.value)`);
    assert.ok(options.includes('api'), 'api selectable in popover: ' + JSON.stringify(options));
    await js(`(() => {
      const pop = document.querySelector('#ai-pop');
      const sel = pop.querySelector('.ai-agent'); sel.value = 'api'; sel.dispatchEvent(new Event('change'));
      pop.querySelector('.ai-input').value = '字号改成 44';
      pop.querySelector('.ai-go').click();
      return true;
    })()`);
    let dsSize = '';
    for (let i = 0; i < 60; i++) { dsSize = (await style()).size; if (dsSize === '44px') break; await wait(100); }
    assert.strictEqual(dsSize, '44px', 'api patch applied');
    const last = apiSeen[apiSeen.length - 1].json;
    assert.strictEqual(last.model, 'model-y');
    assert.deepStrictEqual(last.response_format, { type: 'json_object' });
    assert.match(last.messages[1].content, /字号改成 44/);
    // 撤回同意 → 弹层里再用会先问;拒绝则不发请求
    await js(`window.__clay.openSettings('ai')`);
    await wait(300);
    await js(`document.querySelector('${ROW} .set-consent-toggle').click()`);
    await wait(300);
    assert.strictEqual((await apiRow()).status, 'installed');
    await js(`document.querySelector('#settings-modal [data-close]').click()`);
    const sentBefore = apiSeen.length;
    process.env.CLAY_TEST_CONFIRM_RESPONSE = '0';
    await js(`(() => { const ed = window.__clayEditor; ed.select(ed.getWrapper().find('h1')[0]); return true; })()`);
    await js(`window.__clayEditor.runCommand('clay:ai-edit')`);
    await wait(200);
    await js(`(() => {
      const pop = document.querySelector('#ai-pop');
      const sel = pop.querySelector('.ai-agent'); sel.value = 'api'; sel.dispatchEvent(new Event('change'));
      pop.querySelector('.ai-input').value = '字号改成 50';
      pop.querySelector('.ai-go').click();
      return true;
    })()`);
    await wait(500);
    assert.strictEqual(apiSeen.length, sentBefore, 'no request after consent withdrawn and declined');
    assert.match(await js(`document.querySelector('#ai-pop .ai-msg').textContent`), /同意|allow/i);
    delete process.env.CLAY_TEST_CONFIRM_RESPONSE;
    // 换到别的服务器:旧 Key 和同意一起清掉
    await js(`window.__clay.openSettings('ai')`);
    await wait(300);
    await setField('.set-base', 'https://other.example.com/v1');
    await wait(400);
    const moved = await apiRow();
    assert.strictEqual(moved.hint, '');
    assert.strictEqual(moved.clear, false);
    assert.strictEqual(moved.status, 'missing');
    await js(`document.querySelector('#settings-modal [data-close]').click()`);
    await new Promise((r) => server.close(r));

    // 商店版 / Windows:只有 API,不出现本机 agent、首选 agent 和“去用别的版本”之类的提示
    const { ipcMain } = require('electron');
    const only = await js('window.clay.aiAgents()');
    ipcMain.removeHandler('clay:ai-agents');
    ipcMain.handle('clay:ai-agents', () => Object.assign({}, only, { cliSupported: false, agents: only.agents.filter((a) => a.kind === 'api') }));
    win.webContents.reload();
    for (let i = 0; i < 60; i++) { await wait(200); if (await js(`!!(window.__clay && window.__clay.openSettings)`).catch(() => false)) break; }
    await js(`window.__clay.openSettings('ai')`);
    await wait(400);
    assert.deepStrictEqual(await js(`[...document.querySelectorAll('#settings-ai .set-agent')].map((r) => r.dataset.agent)`), ['api']);
    assert.strictEqual(await js(`!!document.querySelector('#set-ai-preferred, #set-ai-refresh')`), false);
    assert.strictEqual(await js(`document.querySelectorAll('#set-ai-timeout').length`), 1);
    assert.doesNotMatch(await js(`document.querySelector('.set-pane[data-pane="ai"]').innerText`), /Claude|Codex|直装|direct download/i);

    process.stdout.write('ai-edit.e2e: ok\n');
    ok = true;
  } catch (err) {
    process.stderr.write((err && err.stack) || String(err));
    process.stderr.write('\n');
  } finally {
    BrowserWindow.getAllWindows().forEach((w) => { try { w.destroy(); } catch (e) { /* closed */ } });
    if (ok) try { fs.rmSync(testDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch (e) { /* temp */ }
    else process.stderr.write(`ai-edit test data preserved at ${testDir}\n`);
    app.exit(ok ? 0 : 1);
  }
});
