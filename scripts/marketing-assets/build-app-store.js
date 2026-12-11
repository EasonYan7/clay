// Mac App Store screenshots: real Clay UI in Chinese and English, laid out at 2880 × 1800.
// From app/: ./node_modules/.bin/electron ../scripts/marketing-assets/build-app-store.js [output-dir] [--reuse <earlier-output-dir>]
// --reuse copies slides whose raw captures come from scripts/readme-assets/audit-features.js when that script is unavailable.
const { app, BrowserWindow, nativeImage } = require('electron');
const { execFileSync } = require('child_process');
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

app.commandLine.appendSwitch('force-device-scale-factor', '2');
const root = path.resolve(__dirname, '../..');
const argv = process.argv.slice(process.argv.findIndex(a => path.resolve(a) === __filename) + 1).filter(a => !/^--(no-sandbox|force-device-scale-factor)/.test(a));
const reuseAt = argv.indexOf('--reuse');
const reuse = reuseAt > -1 ? path.resolve(argv.splice(reuseAt, 2)[1]) : null;
const out = path.resolve(argv[0] || path.join(root, 'docs/marketing/app-store-20261210'));
const AUDIT = path.join(root, 'scripts/readme-assets/audit-features.js');
const AUDIT_SHOTS = ['reorder', 'duplicate-action', 'style-matching', 'svg-text'];
assert(fs.existsSync(AUDIT) || reuse, 'audit-features.js is missing: pass --reuse <earlier App Store output dir>');
const W = 1440, H = 900;
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'clay-app-store-'));
app.setPath('userData', path.join(temp, 'user-data'));
global.window = {};
require(path.join(root, 'app/renderer/samples.js'));
const SAMPLE = global.window.CLAY_SAMPLES.tailwind;

// The built-in dark sample, with its copy in Chinese for the Chinese storefront.
const NOVAFLOW_ZH = [
  ['Features', '功能'], ['Pricing', '价格'], ['Docs', '文档'], ['Get Started', '开始使用'], ['Now in public beta', '公测进行中'],
  ['Ship your ideas', '想法落地'], ['10x faster', '快 10 倍'],
  ["NovaFlow turns your team's scattered workflows into one automated pipeline. No code required, no meetings needed.", 'NovaFlow 把团队零散的工作流程串成一条自动化流水线。无需写代码，也不用开会对齐。'],
  ['Start free trial', '免费试用'], ['Watch demo →', '观看演示 →'], ['Active teams', '活跃团队'], ['Uptime SLA', '可用性承诺'], ['User rating', '用户评分'],
  ['Everything you need', '你需要的都在这里'], ['Powerful features to help your team move faster without breaking things.', '强大的功能，让团队跑得更快，也不出乱子。'],
  ['Instant automation', '即时自动化'], ['Connect your tools in minutes with our visual workflow builder. 200+ integrations out of the box.', '用可视化流程搭建器，几分钟连好常用工具，开箱即用 200 多种集成。'],
  ['Enterprise security', '企业级安全'], ['SOC 2 Type II certified with end-to-end encryption and granular access controls.', '通过 SOC 2 Type II 认证，端到端加密，权限细到每个人。'],
  ['Real-time analytics', '实时分析'], ['Track every workflow with live dashboards, alerts, and weekly digest reports.', '实时看板、提醒和每周摘要，每条流程都看得见。'],
  ['Ready to get started?', '准备好开始了吗？'], ['Join 40,000+ teams already shipping faster with NovaFlow.', '已有 4 万多个团队用 NovaFlow 更快交付。'],
  ['Start your free trial', '开始免费试用'],
];
function novaflow(zh) {
  if (!zh) return SAMPLE;
  let html = SAMPLE;
  for (const [en, cn] of NOVAFLOW_ZH) {
    assert(html.includes('>' + en + '<') || html.includes(en), 'Sample text changed: ' + en);
    html = html.split(en).join(cn);
  }
  return html.replace('<html lang="en"', '<html lang="zh-CN"');
}

const COPY = {
  zh: {
    file: '产品落地页', lang: 'zh-CN',
    titles: ['AI 写的网页，打开直接改', '选中几处，一句话让 AI 改', '不用再跟 AI 反复对话', '打开 HTML 文件，或粘贴代码', '点哪改哪，所见即所得', '加一段、复制一张、拖动换顺序',
      '改好一个，同款一起更新', '架构图里的文字和颜色也能改', '电脑、平板、手机，切换就能看', '改完保存 HTML，或导出 PDF'],
    before: '以前', beforeSteps: ['重新描述要改哪里', '等它重写整页', '检查别处有没有被改乱'],
    after: '用 Clay', afterSteps: ['点中要改的地方', '在画布上直接改', '保存，完成'],
    edited: '想法落地，快 10 倍',
    aiPrompt: '三个数字放大一号，改成紫色渐变',
  },
  en: {
    file: 'Product page', lang: 'en-US',
    titles: ['Edit AI-made pages directly', 'Select a few, tell AI what to change', 'Stop re-prompting AI for small fixes', 'Open an HTML file or paste code', 'Click anything to edit it',
      'Add, duplicate, and reorder', 'Style one, apply to all matching', 'Edit text and colors in SVG diagrams', 'Check desktop, tablet, and phone', 'Save as HTML or export a PDF'],
    before: 'Before', beforeSteps: ['Describe the change again', 'Wait for a full rewrite', 'Check what else broke'],
    after: 'With Clay', afterSteps: ['Click what you want to change', 'Edit it on the canvas', 'Save. Done.'],
    edited: 'Ship your ideas 10x faster',
    aiPrompt: 'Make these three numbers bigger, with a purple gradient',
  },
};

const pause = (ms = 250) => new Promise(resolve => setTimeout(resolve, ms));
async function capture(win, file) {
  await pause(600);
  const png = (await win.webContents.capturePage()).toPNG();
  assert.deepStrictEqual(nativeImage.createFromBuffer(png).getSize(), { width: W * 2, height: H * 2 }, file);
  fs.writeFileSync(file, png);
}

// Element boxes in window coordinates, saved next to each capture so callouts follow the real layout.
const BOXES = `(() => {
  const box = r => r && r.width ? [r.left, r.top, r.width, r.height].map(Math.round) : null;
  const q = s => { const el = document.querySelector(s); return el && !el.closest('[hidden]') ? box(el.getBoundingClientRect()) : null; };
  const union = (...list) => { list = list.filter(Boolean); if (!list.length) return null;
    const l = Math.min(...list.map(b => b[0])), t = Math.min(...list.map(b => b[1]));
    return [l, t, Math.max(...list.map(b => b[0] + b[2])) - l, Math.max(...list.map(b => b[1] + b[3])) - t]; };
  return { styleInfo: union(q('#selection-bar'), q('#el-info')), saveExport: union(q('#btn-theme'), q('#btn-save'), q('#btn-export-pdf')),
    aiPop: q('#ai-pop'), aiTargets: union(...[...document.querySelectorAll('#sel-num-layer .sel-num-box')].map(el => box(el.getBoundingClientRect()))) };
})()`;

// One window for everything: a second window cannot load the editor page in this harness.
async function captureNovaFlow(win, lang, dir) {
  const copy = COPY[lang];
  const js = code => win.webContents.executeJavaScript(code);
  try {
    await win.loadFile(path.join(root, 'app/renderer/index.html'));
    await js(`localStorage.clear();localStorage.setItem('clay-locale',${JSON.stringify(copy.lang)});localStorage.setItem('clay-theme','light');true`);
    const loaded = new Promise(resolve => win.webContents.once('did-finish-load', resolve));
    win.reload(); await loaded;
    await js('Promise.resolve(window.__clayReady).then(()=>true)');
    await js(`(()=>{const s=document.createElement('style');s.textContent='#toast{display:none!important}#sketch-layer{display:none!important}';document.head.appendChild(s);return true;})()`);
    await capture(win, path.join(dir, 'home.png'));

    await js(`window.__clay.runImport(${JSON.stringify(novaflow(lang === 'zh'))},${JSON.stringify(copy.file)},'','app-store-novaflow')`);
    await pause(2500);
    await js(`window.ed=window.__clayEditor;window.find=(sel,text)=>ed.getWrapper().find(sel).find(c=>!text||c.getEl().textContent.trim()===text);true`);
    // Plain captures first: nothing may be in text editing, and no text toolbar may linger.
    const idle = async () => assert(await js(`!ed.getEditing() && ![...document.querySelectorAll('.gjs-rte-toolbar')].some(el => el.offsetParent)`), 'Editor must not be in text editing');
    await idle();
    await capture(win, path.join(dir, 'page.png'));
    fs.writeFileSync(path.join(dir, 'page.json'), JSON.stringify(await js(BOXES)) + '\n');

    // The innermost block holding all three statistics: large enough that the toolbar leaves it readable.
    await js(`ed.select(ed.getWrapper().find('*').filter(c => ['40k+', '99.9%', '4.9/5'].every(t => c.getEl().textContent.includes(t))).pop());true`);
    assert(await js('!!ed.getSelected()'), 'The statistics block must be selectable');
    await idle();
    await capture(win, path.join(dir, 'select-style.png'));
    fs.writeFileSync(path.join(dir, 'select-style.json'), JSON.stringify(await js(BOXES)) + '\n');
    await js('ed.select(null);true');

    // AI editing as in the App Store build: three numbered targets, an OpenAI-compatible API (DeepSeek) over the user's own key.
    await js(`ed.select(['40k+', '99.9%', '4.9/5'].map(n => ed.getWrapper().find('*').find(c => { const t = c.getEl().textContent;
      return t.includes(n) && ['40k+', '99.9%', '4.9/5'].every(o => o === n || !t.includes(o)); })));true`);
    assert.strictEqual(await js('ed.getSelectedAll().length'), 3, 'Three statistics must be selected');
    // Scroll the statistics near the top so the popover can sit below them instead of covering one.
    await js(`(() => { const r = ed.getSelectedAll()[0].getEl().getBoundingClientRect(); ed.Canvas.getWindow().scrollBy(0, r.top - 150); return true; })()`);
    await pause(400);
    await js(`ed.runCommand('clay:ai-edit');true`); await pause(500);
    await js(`(() => { const f = document.querySelector('.gjs-frame').getBoundingClientRect(), pop = document.querySelector('#ai-pop');
      const rs = ed.getSelectedAll().map(c => c.getEl().getBoundingClientRect());
      pop.style.top = Math.round(f.top + Math.max(...rs.map(r => r.bottom)) + 28) + 'px';
      pop.style.left = Math.round(f.left + rs[2].right - pop.offsetWidth) + 'px'; return true; })()`);
    await js(`(() => { const pop = document.querySelector('#ai-pop'); pop.querySelector('.ai-agent').value = 'api';
      pop.querySelector('.ai-input').value = ${JSON.stringify(copy.aiPrompt)}; document.activeElement && document.activeElement.blur(); return true; })()`);
    assert(await js(`!document.querySelector('#ai-pop').hidden && document.querySelectorAll('#sel-num-layer .sel-num-box').length === 3`), 'AI popover and numbers must show');
    await capture(win, path.join(dir, 'ai-edit.png'));
    fs.writeFileSync(path.join(dir, 'ai-edit.json'), JSON.stringify(await js(BOXES)) + '\n');
    await js(`document.querySelector('#ai-pop .ai-x').click();ed.select(null);ed.Canvas.getWindow().scrollTo(0, 0);true`); await pause(300);

    await js(`document.querySelector('[data-device="mobile"]').click();true`); await pause(900);
    await idle();
    await capture(win, path.join(dir, 'mobile.png'));
    await js(`document.querySelector('[data-device="desktop"]').click();true`); await pause(900);

    const point = await js(`(() => {const f=ed.Canvas.getFrameEl().getBoundingClientRect();const r=find('h1').getEl().getBoundingClientRect();return {x:Math.round(f.left+r.left+r.width*0.3),y:Math.round(f.top+r.top+r.height/2)};})()`);
    win.webContents.sendInputEvent({ type: 'mouseMove', ...point });
    for (const clickCount of [1, 2]) {
      win.webContents.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount, ...point });
      win.webContents.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount, ...point });
    }
    await pause(400);
    assert(await js(`ed.getEditing()===find('h1')`), 'The heading must enter text editing');
    await capture(win, path.join(dir, 'edit-text.png'));
  } finally {
    await js('window.__clay && window.__clay.getDocs().splice(0); true').catch(() => {});
  }
}

function crop(src, x, y, w, h, width, style = '') {
  const k = width / w;
  return `<div class="zoom" style="width:${width}px;height:${Math.round(h * k)}px;${style}"><img src="${src}" style="width:${W * k}px;left:${-x * k}px;top:${-y * k}px"></div>`;
}
function zoom(src, box, pad, width, style) {
  assert(box, 'Missing element box for ' + src);
  return crop(src, box[0] - pad, box[1] - pad, box[2] + pad * 2, box[3] + pad * 2, width, style);
}
// Windows show the top 845 px of each capture, so they end above the slide edge instead of slicing content.
function windowShot(src, opts = {}) {
  const width = opts.width || 1180, top = opts.top || 176, height = Math.round(845 * width / W);
  return `<div class="window" style="width:${width}px;height:${height}px;left:${(W - width) / 2 + (opts.dx || 0)}px;top:${top}px"><img src="${src}"></div>`;
}

function union(...list) {
  list = list.filter(Boolean);
  const l = Math.min(...list.map(x => x[0])), t = Math.min(...list.map(x => x[1]));
  return [l, t, Math.max(...list.map(x => x[0] + x[2])) - l, Math.max(...list.map(x => x[1] + x[3])) - t];
}
function slides(lang) {
  const c = COPY[lang], r = name => `raw/${lang}/${name}.png`;
  const b = name => JSON.parse(fs.readFileSync(path.join(out, 'raw', lang, name + '.json'), 'utf8'));
  const earlier = reuse && JSON.parse(fs.readFileSync(path.join(reuse, 'manifest.json'), 'utf8'))[lang];
  // Without the audit captures, take the same slide (same title) from the earlier output.
  const audited = (body, i) => fs.existsSync(AUDIT) ? { body } : { reuse: path.join(reuse, earlier.find(e => e.title === c.titles[i]).file) };
  const steps = (items, cls) => items.map((s, i) => `<li><span>${i + 1}</span>${s}</li>`).join('');
  return [
    { theme: 'purple', body: windowShot(r('edit-text')) },
    { theme: 'dark', body: windowShot(r('ai-edit')) },
    { theme: 'light', body: `<div class="compare"><section class="before"><h2>${c.before}</h2><ol>${steps(c.beforeSteps)}</ol></section>`
      + `<section class="after"><h2>${c.after}</h2><ol>${steps(c.afterSteps)}</ol></section></div>`
      + crop(r('edit-text'), 300, 150, 1140, 260, 1180, 'left:130px;top:600px;border-radius:18px') },
    { theme: 'light', body: crop(r('home'), 360, 150, 720, 610, 840, 'left:300px;top:170px;border-radius:22px') },
    { theme: 'dark', body: windowShot(r('select-style')) + zoom(r('select-style'), b('select-style').styleInfo, 0, 380, 'left:60px;top:300px') },
    { theme: 'light', ...audited(() => windowShot(r('reorder')) + zoom(r('duplicate-action'), union(b('duplicate-action').selected, b('duplicate-action').toolbar), 14, 420, 'left:940px;top:420px'), 5) },
    { theme: 'purple', ...audited(() => windowShot(r('style-matching')) + zoom(r('style-matching'), b('style-matching').applySimilar, 8, 560, 'left:440px;top:640px'), 6) },
    { theme: 'dark', ...audited(() => windowShot(r('svg-text')) + zoom(r('svg-text'), union(b('svg-text').selected, b('svg-text').toolbar), 70, 460, 'left:840px;top:400px'), 7) },
    { theme: 'light', body: windowShot(r('mobile')) },
    { theme: 'purple', body: windowShot(r('page')) + zoom(r('page'), b('page').saveExport, 8, 640, 'left:700px;top:250px;border-radius:22px') },
  ].map((s, i) => ({ ...s, body: typeof s.body === 'function' ? s.body() : s.body, file: String(i + 1).padStart(2, '0'), title: c.titles[i] }));
}

const CSS = `*{box-sizing:border-box}html,body{margin:0;padding:0;background:#ddd}
body{font-family:system-ui,-apple-system,'PingFang SC',sans-serif;-webkit-font-smoothing:antialiased}
.slide{position:relative;overflow:hidden;width:${W}px;height:${H}px}.slide[hidden]{display:none}
.light{background:#f2f0f8;color:#1d1b24}.purple{background:#6d4aff;color:#fff}.dark{background:#141317;color:#fff}
h1{position:absolute;left:80px;right:80px;top:62px;margin:0;text-align:center;font-size:60px;line-height:1.2;font-weight:800;letter-spacing:-0.3px}
.window{position:absolute;border-radius:16px;overflow:hidden;box-shadow:0 30px 80px rgba(20,10,60,.35),0 0 0 1px rgba(0,0,0,.12)}
.window img{display:block;width:100%}
.zoom{position:absolute;overflow:hidden;border-radius:14px;background:#fff;box-shadow:0 24px 60px rgba(10,0,40,.45),0 0 0 3px #fff}
.zoom img{position:absolute;max-width:none}
.compare{position:absolute;left:130px;right:130px;top:190px;display:flex;gap:40px}
.compare section{flex:1;border-radius:22px;padding:34px 40px 30px}.before{background:#e4e1ec;color:#6b6676}.after{background:#6d4aff;color:#fff}
.compare h2{margin:0 0 18px;font-size:34px;font-weight:800}.compare ol{list-style:none;margin:0;padding:0}
.compare li{display:flex;align-items:center;gap:16px;font-size:28px;font-weight:600;line-height:1.3;margin:0 0 16px}
.compare li span{flex:none;width:40px;height:40px;border-radius:50%;display:grid;place-items:center;font-size:20px;font-weight:800;background:rgba(0,0,0,.08)}
.after li span{background:rgba(255,255,255,.22)}.before li{text-decoration:line-through;text-decoration-thickness:2px;text-decoration-color:rgba(107,102,118,.5)}`;

async function render(win, lang) {
  const list = slides(lang);
  const html = `<!doctype html><html lang="${COPY[lang].lang}"><head><meta charset="utf-8"><style>${CSS}</style></head><body>`
    + list.filter(s => !s.reuse).map(s => `<article class="slide ${s.theme}" id="s${s.file}"><h1>${s.title}</h1>${s.body}</article>`).join('') + '</body></html>';
  const source = path.join(out, `source-${lang}.html`);
  fs.writeFileSync(source, html);
  const ready = path.join(out, lang);
  fs.mkdirSync(ready, { recursive: true });
  {
    await win.loadFile(source);
    await win.webContents.executeJavaScript('Promise.all([...document.images].map(i=>i.decode())).then(()=>document.fonts.ready).then(()=>true)');
    for (const s of list) {
      if (s.reuse) { fs.copyFileSync(s.reuse, path.join(ready, `${s.file}.png`)); continue; }
      const titleFits = await win.webContents.executeJavaScript(`(() => {
        for (const el of document.querySelectorAll('.slide')) el.hidden = el.id !== 's${s.file}';
        const h = document.querySelector('#s${s.file} h1'); return h.scrollWidth <= h.clientWidth && h.getBoundingClientRect().height < 90;
      })()`);
      assert(titleFits, `${lang}/${s.file}: the title must fit on one line`);
      await capture(win, path.join(ready, `${s.file}.png`));
    }
  }
  return list;
}

app.whenReady().then(async () => {
  // Stand-in for the preload bridge: saving is a no-op, and AI is one OpenAI-compatible API (DeepSeek here), as in the App Store build.
  const bridge = path.join(temp, 'bridge.js');
  fs.writeFileSync(bridge, `window.clay = { saveFile: async () => null, aiAgents: async () => ({ supported: true, cliSupported: false,
    agents: [{ id: 'api', label: 'DeepSeek', kind: 'api', available: true, hasKey: true, consent: true, status: 'ready' }], settings: { preferred: 'api' } }) };`);
  const win = new BrowserWindow({ width: W, height: H, useContentSize: true, show: false,
    webPreferences: { contextIsolation: false, nodeIntegration: false, sandbox: false, preload: bridge } });
  try {
    for (const lang of ['zh', 'en']) {
      const raw = path.join(out, 'raw', lang);
      fs.mkdirSync(raw, { recursive: true });
      if (fs.existsSync(AUDIT)) {
        const audit = path.join(temp, 'audit-' + lang);
        execFileSync(process.execPath, [AUDIT, audit, COPY[lang].lang, '--force-device-scale-factor=2'],
          { cwd: path.join(root, 'app'), stdio: 'inherit' });
        for (const name of AUDIT_SHOTS) {
          for (const ext of ['png', 'json']) fs.copyFileSync(path.join(audit, `${name}-${lang}.${ext}`), path.join(raw, `${name}.${ext}`));
        }
      }
      await captureNovaFlow(win, lang, raw);
    }
    const manifest = {};
    for (const lang of ['zh', 'en']) manifest[lang] = (await render(win, lang)).map(s => ({ file: `${lang}/${s.file}.png`, title: s.title }));
    for (const lang of ['zh', 'en']) {
      const sheet = path.join(out, `overview-${lang}.html`);
      fs.writeFileSync(sheet, `<!doctype html><meta charset="utf-8"><style>body{margin:0;background:#fff;display:grid;grid-template-columns:repeat(4,1fr);gap:12px;padding:12px;width:${W}px;height:${H}px;box-sizing:border-box}img{width:100%;border-radius:6px}</style>`
        + manifest[lang].map(s => `<img src="${s.file}">`).join(''));
      await win.loadFile(sheet);
      await win.webContents.executeJavaScript('Promise.all([...document.images].map(i=>i.decode())).then(()=>true)');
      await capture(win, path.join(out, `overview-${lang}.png`));
      fs.rmSync(sheet);
      fs.rmSync(path.join(out, `source-${lang}.html`));
    }
    fs.rmSync(path.join(out, 'raw'), { recursive: true, force: true });
    fs.writeFileSync(path.join(out, 'manifest.json'), JSON.stringify({ version: require(path.join(root, 'app/package.json')).version, width: W * 2, height: H * 2, ...manifest }, null, 2) + '\n');
    fs.rmSync(temp, { recursive: true, force: true });
    console.log('Rendered App Store screenshots to ' + out);
    app.exit(0);
  } catch (error) {
    console.error(error);
    console.error('Working files retained: ' + temp);
    app.exit(1);
  }
});
