/* 端到端:真实主进程 + preload + 编辑器,PATH 里放一个假的 `claude`。
 * 选中元素 → 工具栏 AI 按钮 → 输入描述 → 应用补丁 → 历史显示 AI 标签 → 一步撤销还原。 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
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
let input = '';
process.stdin.on('data', (c) => { input += c; });
process.stdin.on('end', () => {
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
