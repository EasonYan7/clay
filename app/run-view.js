/* 运行模式:在独立沙盒里真实运行当前页面(脚本、按钮、动效、子页面跳转)。
 *
 * 编辑画布刻意不执行作者脚本:GrapesJS 画布与应用壳同源,能摸到 preload 暴露的
 * window.clay;脚本改写的 DOM 也会被当成源码保存。所以“看真实行为”放在另一个
 * WebContentsView 里:
 *   - 独立的非持久 session,无 preload、无 Node、sandbox + contextIsolation;
 *   - 内容只经 clay-run://<一次性令牌>/<相对路径> 取得:入口页 = 渲染层导出的当前
 *     编辑态 HTML(含未保存改动),其余路径 = 源文件所在目录里的文件,越界即拒绝;
 *   - file: 请求一律取消,权限请求一律拒绝,下载取消;
 *   - 顶层跳到项目外的 http(s) 链接先确认,再交给系统浏览器。 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const RUN_SCHEME = 'clay-run';
const RUN_HTML_MAX_BYTES = 64 * 1024 * 1024;

const MIME = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8', '.xml': 'application/xml; charset=utf-8', '.csv': 'text/csv; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.webp': 'image/webp', '.avif': 'image/avif', '.ico': 'image/x-icon', '.bmp': 'image/bmp',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.m4a': 'audio/mp4',
  '.wasm': 'application/wasm', '.pdf': 'application/pdf',
};

function mimeOf(filePath) {
  return MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
}

function isInside(root, candidate) {
  const rel = path.relative(root, candidate);
  return rel === '' || (!!rel && !rel.startsWith('..') && !path.isAbsolute(rel));
}

/* URL 路径 → 项目根目录内的真实文件。任何解码失败、空字节、越界(含符号链接
 * 指向目录外)都返回 null。目录请求回落到其中的 index.html。 */
function resolveProjectFile(root, urlPathname) {
  if (typeof root !== 'string' || !root || typeof urlPathname !== 'string') return null;
  let rel;
  try { rel = decodeURIComponent(urlPathname); } catch (err) { return null; }
  if (rel.includes('\0')) return null;
  rel = rel.replace(/^\/+/, '');
  const lexical = path.resolve(root, rel);
  if (!isInside(root, lexical)) return null;
  try {
    let real = fs.realpathSync.native(lexical);
    if (!isInside(root, real)) return null;
    let stat = fs.statSync(real);
    if (stat.isDirectory()) {
      real = fs.realpathSync.native(path.join(real, 'index.html'));
      if (!isInside(root, real)) return null;
      stat = fs.statSync(real);
    }
    return stat.isFile() ? real : null;
  } catch (err) {
    return null;
  }
}

function createRunController({ session, WebContentsView, shell, getWindow, confirmExternal, onState }) {
  let ses = null;
  let view = null;
  let token = '';
  let root = '';
  let entryName = 'index.html';
  let entryHtml = '';
  let lastBounds = null;

  function originPrefix() {
    return RUN_SCHEME + '://' + token + '/';
  }

  function isOwnUrl(url) {
    return !!token && typeof url === 'string' && url.startsWith(originPrefix());
  }

  function entryUrl() {
    return originPrefix() + encodeURIComponent(entryName);
  }

  function respond(status) {
    return new Response('', { status, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } });
  }

  async function handleRequest(request) {
    let url;
    try { url = new URL(request.url); } catch (err) { return respond(400); }
    if (!token || url.host !== token) return respond(403);
    let rel = url.pathname.replace(/^\/+/, '');
    try { rel = decodeURIComponent(rel); } catch (err) { return respond(400); }
    if (rel === '' || rel === entryName) {
      return new Response(entryHtml, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
    }
    if (!root) return respond(404);
    const filePath = resolveProjectFile(root, url.pathname);
    if (!filePath) return respond(404);
    try {
      const body = await fs.promises.readFile(filePath);
      return new Response(body, { status: 200, headers: { 'content-type': mimeOf(filePath), 'cache-control': 'no-store' } });
    } catch (err) {
      return respond(404);
    }
  }

  function ensureSession() {
    if (ses) return ses;
    // 非持久分区(没有 persist: 前缀):退出应用即丢弃，不在磁盘上留下作者页面的存储。
    ses = session.fromPartition('clay-run-' + process.pid + '-' + crypto.randomBytes(6).toString('hex'));
    ses.protocol.handle(RUN_SCHEME, handleRequest);
    ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
    ses.setPermissionCheckHandler(() => false);
    if (typeof ses.setDevicePermissionHandler === 'function') ses.setDevicePermissionHandler(() => false);
    ses.on('will-download', (event) => event.preventDefault());
    ses.webRequest.onBeforeRequest((details, callback) => {
      let protocol = '';
      try { protocol = new URL(details.url).protocol; } catch (err) { protocol = ''; }
      callback({ cancel: protocol === 'file:' || (protocol === RUN_SCHEME + ':' && !isOwnUrl(details.url)) });
    });
    return ses;
  }

  function relPathOf(url) {
    if (!isOwnUrl(url)) return '';
    const raw = url.slice(originPrefix().length).split(/[?#]/)[0];
    try { return decodeURIComponent(raw) || entryName; } catch (err) { return raw || entryName; }
  }

  function publish(extra) {
    if (!onState) return;
    if (!view) { onState({ active: false, ...(extra || {}) }); return; }
    const wc = view.webContents;
    if (wc.isDestroyed()) return;
    const history = wc.navigationHistory;
    onState({
      active: true,
      path: relPathOf(wc.getURL()),
      title: wc.getTitle(),
      loading: wc.isLoading(),
      canGoBack: !!(history && history.canGoBack()),
      canGoForward: !!(history && history.canGoForward()),
      ...(extra || {}),
    });
  }

  async function openExternal(url) {
    let protocol = '';
    try { protocol = new URL(url).protocol; } catch (err) { return; }
    if (!['http:', 'https:', 'mailto:'].includes(protocol)) return;
    if (await confirmExternal(url)) await shell.openExternal(url);
  }

  function wireContents(wc) {
    wc.setWindowOpenHandler(({ url }) => {
      if (isOwnUrl(url)) setImmediate(() => { if (view && !wc.isDestroyed()) wc.loadURL(url); });
      else void openExternal(url);
      return { action: 'deny' };
    });
    wc.on('will-navigate', (event, url) => {
      if (isOwnUrl(url)) return;
      event.preventDefault();
      void openExternal(url);
    });
    wc.on('will-redirect', (event, url, _inPlace, isMainFrame) => {
      if (isMainFrame !== false && !isOwnUrl(url)) event.preventDefault();
    });
    wc.on('will-attach-webview', (event) => event.preventDefault());
    ['did-navigate', 'did-navigate-in-page', 'did-start-loading', 'did-stop-loading', 'page-title-updated']
      .forEach((name) => wc.on(name, () => publish()));
    wc.on('did-fail-load', (_event, code, _desc, _url, isMainFrame) => {
      if (isMainFrame && code !== -3) publish({ error: 'load-failed' });
    });
    wc.on('render-process-gone', () => publish({ error: 'crashed' }));
  }

  function applyBounds() {
    if (!view || !lastBounds) return;
    view.setBounds(lastBounds);
  }

  function setBounds(rect) {
    if (!rect || typeof rect !== 'object') return;
    const n = (v) => (Number.isFinite(v) ? Math.max(0, Math.round(v)) : 0);
    lastBounds = { x: n(rect.x), y: n(rect.y), width: n(rect.width), height: n(rect.height) };
    applyBounds();
  }

  function start({ html, sourcePath, bounds }) {
    const win = getWindow();
    if (!win || win.isDestroyed() || typeof html !== 'string' || Buffer.byteLength(html, 'utf8') > RUN_HTML_MAX_BYTES) {
      return { ok: false };
    }
    stop();
    ensureSession();
    // 每次进入运行态都换一个新令牌 = 新 origin:上一轮页面留下的 localStorage/IndexedDB
    // 不会串到这一轮，也不会被旧链接回访。
    token = crypto.randomBytes(12).toString('hex');
    root = sourcePath ? path.dirname(sourcePath) : '';
    entryName = sourcePath ? path.basename(sourcePath) : 'index.html';
    entryHtml = html;
    view = new WebContentsView({
      webPreferences: {
        session: ses,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        nodeIntegrationInSubFrames: false,
        webviewTag: false,
        navigateOnDragDrop: false,
        spellcheck: false,
      },
    });
    view.setBackgroundColor('#ffffff');
    win.contentView.addChildView(view);
    if (bounds) setBounds(bounds);
    else applyBounds();
    wireContents(view.webContents);
    void ses.clearStorageData().catch(() => {});
    view.webContents.loadURL(entryUrl()).catch(() => {});
    publish();
    return { ok: true };
  }

  function reload(html) {
    if (!view || view.webContents.isDestroyed()) return { ok: false };
    if (typeof html === 'string' && Buffer.byteLength(html, 'utf8') <= RUN_HTML_MAX_BYTES) entryHtml = html;
    view.webContents.reload();
    return { ok: true };
  }

  function navigate(action) {
    if (!view || view.webContents.isDestroyed()) return false;
    const wc = view.webContents;
    const history = wc.navigationHistory;
    if (action === 'back' && history.canGoBack()) history.goBack();
    else if (action === 'forward' && history.canGoForward()) history.goForward();
    else if (action === 'home') wc.loadURL(entryUrl()).catch(() => {});
    else return false;
    return true;
  }

  function stop() {
    const had = !!view;
    if (view) {
      const win = getWindow();
      try { if (win && !win.isDestroyed()) win.contentView.removeChildView(view); } catch (err) { /* 窗口已销毁 */ }
      try { if (!view.webContents.isDestroyed()) view.webContents.close(); } catch (err) { /* 已关闭 */ }
      view = null;
    }
    token = '';
    entryHtml = '';
    root = '';
    if (had) publish();
    return had;
  }

  return {
    start, reload, navigate, stop, setBounds,
    isActive: () => !!view,
    getWebContents: () => (view ? view.webContents : null),
  };
}

module.exports = { RUN_SCHEME, createRunController, resolveProjectFile, mimeOf };
