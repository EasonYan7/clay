const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { createUpdater } = require('../updater');

const appDir = path.join(__dirname, '..');
const mainSource = fs.readFileSync(path.join(appDir, 'main.js'), 'utf8');
const i18nSource = fs.readFileSync(path.join(appDir, 'renderer', 'i18n.js'), 'utf8');
const rendererSource = fs.readFileSync(path.join(appDir, 'renderer', 'app.js'), 'utf8');
const fileDirSource = rendererSource.slice(rendererSource.indexOf('  function fileDirHref('), rendererSource.indexOf('  function applyCanvasBase('));

function inspectMain(platform, preferences, workArea = { width: 1920, height: 1040 }, store = false) {
  let options;
  let menu;
  let whenReady;
  const windowOptions = [];
  class BrowserWindow {
    constructor(value) {
      options = value;
      windowOptions.push(value);
      this.webContents = { setWindowOpenHandler() {}, on() {} };
    }
    loadFile() {}
    on() {}
    once() {}
  }
  const electron = {
    app: {
      getPath: () => os.tmpdir(), getLocale: () => 'en-US', isPackaged: store,
      whenReady: () => ({ then(callback) { whenReady = callback; } }), on() {}, once() {},
    },
    BrowserWindow,
    Menu: { buildFromTemplate: (value) => value, setApplicationMenu: (value) => { menu = value; } },
    ipcMain: { handle() {}, on() {} },
    protocol: { registerSchemesAsPrivileged() {} },
    screen: { getPrimaryDisplay: () => ({ workAreaSize: workArea }) },
  };
  const context = {
    require: (name) => {
      if (name === 'electron') return electron;
      if (name === './updater') return store
        ? { createUpdater: () => { throw new Error('Store builds must not create a DMG updater'); } }
        : require('../updater');
      if (name === './sandbox-folders') return require('../sandbox-folders');
      if (name === './run-view') return require('../run-view');
      if (name === './ai-agents') return require('../ai-agents');
      if (name === 'fs' && preferences !== undefined) return {
        ...fs,
        readFileSync: (filePath, ...args) => path.basename(filePath) === 'window-state.json'
          ? typeof preferences === 'string' ? preferences : JSON.stringify(preferences)
          : fs.readFileSync(filePath, ...args),
      };
      return require(name);
    },
    process: { platform, mas: store, env: {} },
    __dirname: appDir,
    module: { exports: {} },
  };
  vm.runInNewContext(mainSource + (store ? '' : '\ncurrentLocale = "en-US"; buildMenu(); createWindow();'), context);
  if (store) whenReady();
  return { options, menu, windowOptions };
}

function translations(platform, locale) {
  const window = { clay: { platform } };
  vm.runInNewContext(i18nSource, {
    window,
    document: { documentElement: { dataset: {} }, addEventListener() {} },
    localStorage: { getItem: () => locale },
    navigator: { language: locale },
  });
  return window.ClayI18n;
}

function fileDir(platform, sourcePath) {
  return vm.runInNewContext(fileDirSource + '\nfileDirHref(sourcePath)', { isWindows: platform === 'win32', sourcePath });
}

async function checkStoreSaveAsWithoutExistingCapability() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'clay-store-save-test-'));
  const original = path.join(directory, 'original.html');
  fs.writeFileSync(original, 'original');
  const handlers = new Map();
  let overwriteResponse = 0;
  let warning;
  const electron = {
    app: { getPath: () => directory, on() {}, once() {}, whenReady: () => ({ then() {} }) },
    ipcMain: { handle: (name, callback) => handlers.set(name, callback), on() {} },
    protocol: { registerSchemesAsPrivileged() {} },
    dialog: {
      showSaveDialog: async () => ({ filePath: original, canceled: false }),
      showMessageBox: async (_win, options) => { warning = options; return { response: overwriteResponse }; },
    },
  };
  const context = {
    require: (name) => name === 'electron' ? electron : name === './ai-agents' ? require('../ai-agents') : name === './sandbox-folders'
      ? require('../sandbox-folders') : name === './updater' ? require('../updater')
        : name === './run-view' ? require('../run-view') : require(name),
    process: { platform: 'darwin', mas: true, env: {}, pid: process.pid },
    __dirname: appDir,
    module: { exports: {} },
  };
  vm.runInNewContext(mainSource + '\nisTrustedMainFrameEvent = () => true; authorizeSandboxFolder = async () => true;', context);
  const save = handlers.get('clay:save-file');
  try {
    assert.strictEqual(await save({}, 'copy.html', 'replacement', original), null);
    assert(warning.detail.startsWith('original.html'), 'overwrite warning must identify the original file');
    assert.strictEqual(fs.readFileSync(original, 'utf8'), 'original', 'cancel must preserve the source');
    overwriteResponse = 1;
    assert.strictEqual(await save({}, 'copy.html', 'replacement', original), fs.realpathSync.native(original));
    assert.strictEqual(fs.readFileSync(original, 'utf8'), 'replacement');
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

async function checkStoreFolderAccessFlow() {
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'clay-store-folder-test-')));
  const pages = path.join(directory, 'site');
  fs.mkdirSync(pages);
  const first = path.join(pages, 'first.html');
  const second = path.join(pages, 'second.html');
  fs.writeFileSync(first, 'first');
  fs.writeFileSync(second, 'second');
  const handlers = new Map();
  const calls = [];
  let nextFile = first;
  const electron = {
    app: {
      getPath: () => path.join(directory, 'data'), on() {}, once() {}, whenReady: () => ({ then() {} }),
      startAccessingSecurityScopedResource: () => () => {},
    },
    ipcMain: { handle: (name, callback) => handlers.set(name, callback), on() {} },
    protocol: { registerSchemesAsPrivileged() {} },
    dialog: {
      showOpenDialog: async (_win, options) => {
        calls.push(['open', options.properties[0], options.message || '']);
        return options.properties[0] === 'openFile'
          ? { canceled: false, filePaths: [nextFile] }
          // Picking the parent folder must also be accepted.
          : { canceled: false, filePaths: [directory], bookmarks: ['parent-bookmark'] };
      },
      showMessageBox: async (_win, options) => { calls.push(['message', options.message]); return { response: 0 }; },
    },
  };
  const context = {
    require: (name) => name === 'electron' ? electron
      : name.startsWith('./') ? require(path.join(appDir, name)) : require(name),
    process: { platform: 'darwin', mas: true, env: {}, pid: process.pid },
    __dirname: appDir,
    module: { exports: {} },
  };
  vm.runInNewContext(mainSource + '\nisTrustedMainFrameEvent = () => true; currentLocale = "zh-CN";', context);
  const open = handlers.get('clay:open-file');
  try {
    assert.strictEqual((await open({})).content, 'first');
    assert.deepStrictEqual(calls.map((call) => call.slice(0, 2)), [
      ['open', 'openFile'], ['message', 'Clay 需要访问「site」文件夹'], ['open', 'openDirectory']]);
    assert(calls[2][2].includes('site'), 'the folder panel must say which folder to allow');
    calls.length = 0;
    nextFile = second;
    assert.strictEqual((await open({})).content, 'second');
    assert.deepStrictEqual(calls.map((call) => call.slice(0, 2)), [['open', 'openFile']],
      'a folder that is already allowed must not prompt again');
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

async function run() {
  const mac = inspectMain('darwin');
  const windows = inspectMain('win32');
  assert.strictEqual(mac.options.titleBarStyle, 'hiddenInset');
  assert.strictEqual(windows.options.titleBarStyle, 'hidden');
  assert.strictEqual(windows.options.titleBarOverlay.height, 48);
  assert.strictEqual(windows.options.titleBarOverlay.color, '#151517');
  assert.strictEqual(windows.options.autoHideMenuBar, true);
  assert.strictEqual(windows.options.show, false);
  assert.strictEqual(mac.options.titleBarOverlay, undefined);
  assert.strictEqual(mac.options.autoHideMenuBar, undefined);
  assert.strictEqual(mac.options.show, undefined);
  const restored = inspectMain('win32', { width: 1280, height: 800, theme: 'light' });
  assert.strictEqual(restored.options.width, 1280);
  assert.strictEqual(restored.options.height, 800);
  assert.strictEqual(restored.options.titleBarOverlay.color, '#ffffff');
  const smallDisplay = inspectMain('win32', { width: 99999, height: 99999 }, { width: 1024, height: 640 });
  assert.strictEqual(smallDisplay.options.width, 1024);
  assert.strictEqual(smallDisplay.options.height, 640);
  assert.strictEqual(smallDisplay.options.minWidth, 1024);
  assert.strictEqual(smallDisplay.options.minHeight, 640);
  const corruptState = inspectMain('win32', '{broken JSON');
  assert.strictEqual(corruptState.options.width, 1480);
  assert.strictEqual(corruptState.options.height, 940);
  assert.strictEqual(mac.options.webPreferences.sandbox, true);
  assert.strictEqual(windows.options.webPreferences.sandbox, true);
  assert.strictEqual(JSON.stringify(mac.menu.map((item) => item.label)), JSON.stringify(['Clay', 'File', 'Edit', 'View', 'Window']));
  assert.strictEqual(JSON.stringify(windows.menu.map((item) => item.label)), JSON.stringify(['File', 'Edit', 'View', 'Help']));
  assert(mac.menu[0].submenu.some((item) => item.role === 'hide'));
  assert.strictEqual(mac.menu[0].submenu[0].role, 'about');
  assert(mac.menu[0].submenu.some((item) => item.id === 'clay-check-updates'));
  const store = inspectMain('darwin', undefined, undefined, true);
  assert(!store.menu[0].submenu.some((item) => item.id === 'clay-check-updates'));
  assert(store.menu[0].submenu.some((item) => item.id === 'clay-privacy-policy'));
  assert(store.menu[0].submenu.some((item) => item.id === 'clay-third-party-notices'));
  for (const id of ['clay-privacy-policy', 'clay-third-party-notices']) {
    store.menu[0].submenu.find((item) => item.id === id).click();
    const infoWindow = store.windowOptions.at(-1);
    assert(!infoWindow.modal, `${id} must not open as a non-dismissable modal sheet`);
    assert.strictEqual(infoWindow.webPreferences.javascript, false);
  }
  await checkStoreSaveAsWithoutExistingCapability();
  await checkStoreFolderAccessFlow();
  assert(store.menu[1].submenu.some((item) => item.id === 'clay-grant-folders'));
  assert(!mac.menu[1].submenu.some((item) => item.id === 'clay-grant-folders'));
  assert(!windows.menu.some((item) => item.submenu.some((child) => child.role === 'hide')));
  assert(windows.menu[0].submenu.some((item) => item.role === 'quit' && item.label === 'Exit'));
  assert(windows.menu[0].submenu.some((item) => item.role === 'close'));
  assert(windows.menu[3].submenu.some((item) => item.role === 'about'));
  assert.strictEqual(windows.menu[3].submenu.length, 1);
  assert(!windows.menu.some((item) => item.submenu.some((child) => child.id === 'clay-check-updates')));
  assert.strictEqual(windows.menu[1].submenu.find((item) => item.role === 'redo').accelerator, 'Ctrl+Shift+Z');
  assert.strictEqual(mac.menu[2].submenu.find((item) => item.role === 'redo').accelerator, undefined);

  for (const locale of ['zh-CN', 'en-US']) {
    const original = translations('darwin', locale);
    const ported = translations('win32', locale);
    for (const [key, value] of Object.entries(original.messages[locale])) {
      if (!value.includes('⌘')) continue;
      assert.strictEqual(original.t(key), value);
      assert.strictEqual(ported.t(key), value.replace(/⇧⌘/g, 'Ctrl+Shift+').replace(/⌘/g, 'Ctrl+'));
    }
    const name = '页面 ⌘ ⇧⌘Z.html';
    assert(ported.t('status.savedAs', { file: name }).includes(name));
  }

  assert.strictEqual(fileDir('darwin', '/tmp/页面 #100%/source.html'), 'file:///tmp/' + encodeURIComponent('页面 #100%') + '/');
  assert.strictEqual(fileDir('darwin', '/tmp/back\\slash/source.html'), 'file:///tmp/back%5Cslash/');
  assert.strictEqual(fileDir('win32', 'C:\\页面 #100%\\source.html'), 'file:///C:/' + encodeURIComponent('页面 #100%') + '/');
  assert.strictEqual(fileDir('win32', 'C:/folder/source.html'), 'file:///C:/folder/');
  assert.strictEqual(fileDir('win32', '\\\\server\\share\\页面 #100%\\source.html'), 'file://server/share/' + encodeURIComponent('页面 #100%') + '/');
  assert.strictEqual(fileDir('win32', ''), '');
  // Test harnesses without the preload still see Windows-shaped paths.
  assert.strictEqual(fileDir('darwin', 'C:\\folder\\source.html'), 'file:///C:/folder/');
  assert.strictEqual(fileDir('darwin', '\\\\server\\share\\source.html'), 'file://server/share/');

  const updater = createUpdater({
    currentVersion: '0.1.4', platform: 'win32', arch: 'x64', cacheDir: os.tmpdir(),
    fetch: () => { throw new Error('Windows updater must not access the network'); },
    openPath: () => { throw new Error('Windows updater must not open a DMG'); },
  });
  assert.strictEqual((await updater.check()).phase, 'unsupported');
  assert.strictEqual((await updater.download()).error, 'missing-asset');
  assert.strictEqual(await updater.openInstaller(), false);
  process.stdout.write('platform-regression-test: macOS/Windows menus, shortcuts, paths and unsupported updater passed\n');
}

run().catch((error) => { console.error(error); process.exitCode = 1; });
