/* 运行模式回归：用真实 main.js 启动 Clay,打开一个多页面小站并进入运行态，验证
 *   1. 作者脚本、onclick 在运行视图中真实执行，编辑画布仍然不执行;
 *   2. 未保存的编辑会被带进运行视图;
 *   3. 同目录子页面、fetch 相对资源可用;
 *   4. 隔离边界：拿不到 window.clay,读不到项目目录外的文件(含符号链接)、file: 被拦截，
 *      权限请求被拒绝，外链不会在运行视图里打开;
 *   5. 退出运行态后视图被移除，画布恢复。 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app, BrowserWindow } = require('electron');

const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clay-run-mode-test-'));
const userData = path.join(testDir, 'user-data');
const site = path.join(testDir, 'site');
const entry = path.join(site, 'index.html');
fs.mkdirSync(path.join(site, 'assets'), { recursive: true });
fs.mkdirSync(userData, { recursive: true });
fs.writeFileSync(path.join(testDir, 'secret.txt'), 'TOP-SECRET', 'utf8');
fs.writeFileSync(path.join(site, 'assets', 'data.json'), '{"answer":42}', 'utf8');
let symlinkCreated = false;
try { fs.symlinkSync(path.join(testDir, 'secret.txt'), path.join(site, 'leak.txt')); symlinkCreated = true; } catch (err) { /* Windows 无权限时跳过 */ }
fs.writeFileSync(entry, `<!doctype html>
<html><head><meta charset="utf-8"><title>Run home</title></head>
<body>
  <h1 id="headline">Original headline</h1>
  <button id="inc" onclick="window.__clicks = (window.__clicks || 0) + 1; document.getElementById('out').textContent = String(window.__clicks)">Add</button>
  <span id="out">0</span>
  <a id="about-link" href="about.html">About</a>
  <a id="external-link" href="https://example.com/">External</a>
  <script>window.__scriptRan = true; document.body.dataset.ran = 'yes';</script>
</body></html>`, 'utf8');
fs.writeFileSync(path.join(site, 'about.html'), `<!doctype html>
<html><head><meta charset="utf-8"><title>About page</title></head>
<body><p id="about">About</p><script>window.__aboutRan = true;</script></body></html>`, 'utf8');
fs.writeFileSync(path.join(userData, 'workspace.json'), JSON.stringify({ docs: [], recents: [{ path: entry, name: 'index' }] }), 'utf8');

process.env.CLAY_USERDATA = userData;
process.env.CLAY_TEST_RUN = '1';
require('../main');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(fn, label, timeout = 8000) {
  const deadline = Date.now() + timeout;
  let last;
  while (Date.now() < deadline) {
    try { last = await fn(); if (last) return last; } catch (err) { last = err; }
    await sleep(60);
  }
  throw new Error('timed out waiting for ' + label + (last instanceof Error ? ': ' + last.message : ''));
}

async function runEval(win, code) {
  const result = await win.webContents.executeJavaScript(`window.clay.testRunEval(${JSON.stringify(code)})`);
  if (!result || !result.ok) throw new Error('run eval failed: ' + JSON.stringify(result));
  return result.value;
}

let failure = null;
app.whenReady().then(async () => {
  try {
    const win = await waitFor(() => BrowserWindow.getAllWindows()[0], 'main window');
    await waitFor(() => !win.webContents.isLoading(), 'renderer load');
    await win.webContents.executeJavaScript(`(async () => { await window.__clayReady; return true; })()`);
    await win.webContents.executeJavaScript(`window.__clay.openRecent(${JSON.stringify(entry)})`);
    await waitFor(() => win.webContents.executeJavaScript(
      `!!(window.__clayEditor && window.__clayEditor.getWrapper().find('#headline').length)`), 'document import');

    // 编辑画布：脚本不执行。
    const canvasRan = await win.webContents.executeJavaScript(
      `!!window.__clayEditor.Canvas.getWindow().__scriptRan || window.__clayEditor.Canvas.getDocument().body.dataset.ran === 'yes'`);
    assert.strictEqual(canvasRan, false, 'author scripts must not run in the edit canvas');

    // 未保存的编辑。
    await win.webContents.executeJavaScript(`(() => {
      const c = window.__clayEditor.getWrapper().find('#headline')[0];
      c.components('Edited headline');
      return true;
    })()`);

    assert.strictEqual(await win.webContents.executeJavaScript(`window.__clay.startRun()`), true, 'run mode should start');
    assert.strictEqual(await win.webContents.executeJavaScript(`!document.querySelector('#run-bar').hidden`), true);
    assert.strictEqual(win.contentView.children.length, 1, 'one run view is attached');
    const bounds = win.contentView.children[0].getBounds();
    assert(bounds.width > 100 && bounds.height > 100, 'run view has real bounds: ' + JSON.stringify(bounds));

    await waitFor(() => runEval(win, `document.readyState === 'complete' && window.__scriptRan === true`), 'author script in run view');
    assert.strictEqual(await runEval(win, `document.getElementById('headline').textContent`), 'Edited headline');
    assert.strictEqual(await runEval(win, `typeof window.clay`), 'undefined', 'run view must not see the Clay bridge');
    assert.strictEqual(await runEval(win, `typeof require`), 'undefined', 'run view must not have Node');

    await runEval(win, `document.getElementById('inc').click(); document.getElementById('inc').click(); true`);
    assert.strictEqual(await runEval(win, `document.getElementById('out').textContent`), '2', 'onclick handlers run');

    assert.strictEqual(await runEval(win, `fetch('assets/data.json').then((r) => r.json()).then((j) => j.answer)`), 42);
    assert.strictEqual(await runEval(win, `fetch('../secret.txt').then((r) => r.status + ':' + (r.ok ? 'ok' : 'blocked'))`), '404:blocked');
    assert.strictEqual(await runEval(win, `fetch('%2e%2e/secret.txt').then((r) => r.status)`), 404);
    if (symlinkCreated) assert.strictEqual(await runEval(win, `fetch('leak.txt').then((r) => r.status)`), 404, 'symlink escape blocked');
    const fileUrl = 'file://' + path.join(testDir, 'secret.txt').replace(/\\/g, '/');
    assert.strictEqual(await runEval(win, `fetch(${JSON.stringify(fileUrl)}).then(() => 'read', () => 'blocked')`), 'blocked');
    assert.strictEqual(await runEval(win, `navigator.permissions.query({ name: 'geolocation' }).then((p) => p.state)`) === 'granted', false);
    assert.strictEqual(await runEval(win, `Notification.requestPermission()`), 'denied');

    // 外链：运行视图本身不离开项目(确认框在测试里不点，视图仍停在原页)。
    const before = win.contentView.children[0].webContents.getURL();
    await runEval(win, `document.getElementById('external-link').click(); true`);
    await sleep(300);
    assert.strictEqual(win.contentView.children[0].webContents.getURL(), before, 'external link stays out of the run view');

    // 子页面跳转 + 后退。
    await runEval(win, `document.getElementById('about-link').click(); true`);
    await waitFor(() => runEval(win, `location.pathname === '/about.html' && window.__aboutRan === true`), 'sub page navigation');
    await waitFor(() => win.webContents.executeJavaScript(`document.querySelector('#run-path').textContent === 'about.html' && !document.querySelector('#btn-run-back').disabled`), 'run bar state');
    await win.webContents.executeJavaScript(`document.querySelector('#btn-run-back').click(); true`);
    await waitFor(() => runEval(win, `document.title === 'Run home'`), 'back navigation');

    // 退出运行态。
    await win.webContents.executeJavaScript(`document.querySelector('#btn-run-exit').click(); true`);
    await waitFor(() => win.contentView.children.length === 0, 'run view removal');
    const after = await win.webContents.executeJavaScript(`({
      running: window.__clay.isRunning(),
      barHidden: document.querySelector('#run-bar').hidden,
      canvasVisible: getComputedStyle(document.querySelector('#canvas')).visibility === 'visible',
      canvasRan: !!window.__clayEditor.Canvas.getWindow().__scriptRan,
    })`);
    assert.deepStrictEqual(after, { running: false, barHidden: true, canvasVisible: true, canvasRan: false });

    // 回主页也会结束运行态。
    assert.strictEqual(await win.webContents.executeJavaScript(`window.__clay.startRun()`), true);
    await waitFor(() => win.contentView.children.length === 1, 'run view re-attach');
    await win.webContents.executeJavaScript(`window.__clay.goHome()`);
    await waitFor(() => win.contentView.children.length === 0, 'run view removal on home');
    console.log('run-mode e2e: ok');
  } catch (err) {
    failure = err;
    console.error(err);
  } finally {
    for (const w of BrowserWindow.getAllWindows()) w.destroy();
    if (!failure) fs.rmSync(testDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    else console.error('run-mode e2e: retained ' + testDir);
    app.exit(failure ? 1 : 0);
  }
});
