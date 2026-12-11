const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { pathToFileURL } = require('url');
const { app, BrowserWindow } = require('electron');

// 两个文件夹里的页面引用同名的相对资源(style.css、dot.png)。切换标签页时,
// 画布必须按当前页面所在的文件夹解析,不能沿用上一个页面的样式和图片。
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clay-canvas-tab-base-test-'));
app.setPath('userData', path.join(testDir, 'user-data'));

function png(size) {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf) => {
    let c = 0xffffffff;
    for (const byte of buf) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc(body));
    return Buffer.concat([len, body, sum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8; header[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(size * 3, 0x80)]);
  const pixels = zlib.deflateSync(Buffer.concat(Array.from({ length: size }, () => row)));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header), chunk('IDAT', pixels), chunk('IEND', Buffer.alloc(0))]);
}

const page = `<!doctype html><html><head><meta charset="utf-8">
<link rel="stylesheet" href="style.css"></head>
<body><h1 id="title">Same markup</h1><img id="dot" src="dot.png" alt="dot"></body></html>`;
const folders = {
  a: { color: 'rgb(200, 10, 10)', size: 4 },
  b: { color: 'rgb(10, 10, 200)', size: 9 },
};
const paths = {};
for (const [name, spec] of Object.entries(folders)) {
  const dir = path.join(testDir, name);
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'style.css'), `#title{color:${spec.color}}`, 'utf8');
  fs.writeFileSync(path.join(dir, 'dot.png'), png(spec.size));
  paths[name] = path.join(dir, 'page.html');
  fs.writeFileSync(paths[name], page, 'utf8');
}

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    show: false,
    width: 1280,
    height: 820,
    webPreferences: { contextIsolation: true, nodeIntegration: false },
  });
  try {
    await win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
    await win.webContents.executeJavaScript(`(async () => {
      if (!window.__clayReady) throw new Error('window.__clayReady is missing');
      await window.__clayReady;
      return true;
    })()`);
    const result = await win.webContents.executeJavaScript(`(async () => {
      const raw = ${JSON.stringify(page)};
      const settle = () => new Promise((r) => setTimeout(r, 2300));
      const read = () => {
        const cdoc = window.__clayEditor.Canvas.getDocument();
        const img = cdoc.getElementById('dot');
        const link = cdoc.querySelector('link[data-clay-fidelity]');
        return {
          color: cdoc.defaultView.getComputedStyle(cdoc.getElementById('title')).color,
          imgWidth: img ? img.naturalWidth : -1,
          imgSrc: img ? img.currentSrc : '',
          linkHref: link ? link.href : '',
        };
      };
      await window.__clay.runImport(raw, 'page', ${JSON.stringify(paths.a)}, 'canvas-tab-base');
      await settle();
      const first = read();
      await window.__clay.runImport(raw, 'page', ${JSON.stringify(paths.b)}, 'canvas-tab-base');
      await settle();
      const second = read();
      const docs = window.__clay.getDocs();
      await window.__clay.activateDoc(docs.find((d) => d.sourcePath === ${JSON.stringify(paths.a)}).id);
      await settle();
      const back = read();
      return { first, second, back };
    })()`);

    const expect = (state, name, label) => {
      const spec = folders[name];
      // 比较前统一解码、转小写:Windows 上 pathToFileURL 会转义 RUNNER~1 这类短路径里的字符。
      const norm = (url) => decodeURIComponent(url).toLowerCase();
      const dir = norm(pathToFileURL(path.join(testDir, name) + path.sep).href);
      assert.strictEqual(state.color, spec.color, `${label}: stylesheet from the wrong folder (${JSON.stringify(state)})`);
      assert.strictEqual(state.imgWidth, spec.size, `${label}: image from the wrong folder (${JSON.stringify(state)})`);
      assert.ok(norm(state.imgSrc).startsWith(dir), `${label}: image URL ${state.imgSrc}`);
      assert.ok(norm(state.linkHref).startsWith(dir), `${label}: stylesheet URL ${state.linkHref}`);
    };
    expect(result.first, 'a', 'first tab');
    expect(result.second, 'b', 'second tab');
    expect(result.back, 'a', 'switch back');
    process.stdout.write('canvas-tab-base.e2e: ok\n');
  } catch (err) {
    process.stderr.write((err && err.stack) || String(err));
    process.stderr.write('\n');
    process.exitCode = 1;
  } finally {
    try { win.destroy(); } catch (e) { /* already closed */ }
    if (process.exitCode) process.stderr.write(`canvas tab base test data preserved at ${testDir}\n`);
    else try { fs.rmSync(testDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch (e) { /* left for the OS temp cleaner */ }
    app.exit(process.exitCode || 0);
  }
});
