const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('clay', {
  platform: process.platform,
  setWindowTheme: (theme) => ipcRenderer.send('clay:window-theme', theme),
  showAppMenu: (point) => ipcRenderer.invoke('clay:app-menu', point),
  onActivateMenu: (cb) => {
    const handler = () => cb();
    ipcRenderer.on('clay:activate-menu', handler);
    return () => ipcRenderer.removeListener('clay:activate-menu', handler);
  },
  onWindowFullscreen: (cb) => {
    const handler = (_event, fullscreen) => cb(fullscreen);
    ipcRenderer.on('clay:window-fullscreen', handler);
    return () => ipcRenderer.removeListener('clay:window-fullscreen', handler);
  },
  getUpdateState: () => ipcRenderer.invoke('clay:update-state'),
  checkForUpdates: () => ipcRenderer.invoke('clay:check-updates'),
  appInfo: () => ipcRenderer.invoke('clay:app-info'),
  openInfoPage: (which) => ipcRenderer.invoke('clay:open-info-page', which),
  onUpdateState: (cb) => {
    const handler = (_event, state) => cb(state);
    ipcRenderer.on('clay:update-state-changed', handler);
    return () => ipcRenderer.removeListener('clay:update-state-changed', handler);
  },
  saveFile: (defaultName, content, sourcePath) =>
    ipcRenderer.invoke('clay:save-file', defaultName, content, sourcePath),
  // 从桌面拖文件进窗口:拖来的 File 对象本身不带磁盘路径(渲染进程沙箱化后
  // File.path 已经拿不到了),要用主进程这边的 webUtils 才能换出真实路径。
  getPathForFile: async (file) => {
    try {
      const filePath = webUtils.getPathForFile(file);
      // Drag-and-drop 的路径能力必须在主进程登记后,readPath 才会接受。
      return filePath && await ipcRenderer.invoke('clay:authorize-path', filePath) ? filePath : '';
    } catch (err) {
      return '';
    }
  },
  writeFile: (filePath, content) => ipcRenderer.invoke('clay:write-file', filePath, content),
  exportPdf: (defaultName, content, width, height, sourcePath) =>
    ipcRenderer.invoke('clay:export-pdf', defaultName, content, width, height, sourcePath),
  openFile: () => ipcRenderer.invoke('clay:open-file'),
  filterExisting: (paths) => ipcRenderer.invoke('clay:filter-existing', paths),
  readPath: (filePath) => ipcRenderer.invoke('clay:read-path', filePath),
  watchSource: (filePath) => ipcRenderer.invoke('clay:watch-source', filePath),
  unwatchSource: () => ipcRenderer.invoke('clay:unwatch-source'),
  onSourceChanged: (cb) => {
    const handler = (_e, change) => cb(change);
    ipcRenderer.on('clay:source-changed', handler);
    return () => ipcRenderer.removeListener('clay:source-changed', handler);
  },
  // 运行模式:真实运行当前页面的沙盒视图(脚本、子页面、动效)。
  runStart: (html, sourcePath, bounds) => ipcRenderer.invoke('clay:run-start', html, sourcePath, bounds),
  runReload: (html) => ipcRenderer.invoke('clay:run-reload', html),
  runBounds: (bounds) => ipcRenderer.send('clay:run-bounds', bounds),
  runNavigate: (action) => ipcRenderer.send('clay:run-navigate', action),
  runStop: () => ipcRenderer.send('clay:run-stop'),
  onRunState: (cb) => {
    const handler = (_e, state) => cb(state);
    ipcRenderer.on('clay:run-state', handler);
    return () => ipcRenderer.removeListener('clay:run-state', handler);
  },
  aiAgents: (refresh) => ipcRenderer.invoke('clay:ai-agents', refresh === true),
  aiTest: (agentId) => ipcRenderer.invoke('clay:ai-test', agentId),
  aiVersion: (agentId) => ipcRenderer.invoke('clay:ai-version', agentId),
  aiSettings: (partial) => ipcRenderer.invoke('clay:ai-settings', partial),
  aiPickBinary: () => ipcRenderer.invoke('clay:ai-pick-binary'),
  aiSetKey: (agentId, key) => ipcRenderer.invoke('clay:ai-set-key', agentId, key),
  aiOpenKeyPage: (presetId, which) => ipcRenderer.invoke('clay:ai-open-key-page', presetId, which),
  aiListModels: () => ipcRenderer.invoke('clay:ai-list-models'),
  aiRun: (agentId, prompt, requestId) => ipcRenderer.invoke('clay:ai-run', agentId, prompt, requestId),
  aiCancel: (requestId) => ipcRenderer.invoke('clay:ai-cancel', requestId),
  confirm: (opts) => ipcRenderer.invoke('clay:confirm', opts),
  saveWorkspace: (json) => ipcRenderer.invoke('clay:save-workspace', json),
  // 关窗瞬间用同步通道,否则异步 IPC 还没往返完窗口就没了
  saveWorkspaceSync: (json) => ipcRenderer.sendSync('clay:save-workspace-sync', json),
  // { status: 'valid', json, source } | { status: 'missing'|'corrupt'|'error', json: null }
  loadWorkspace: () => ipcRenderer.invoke('clay:load-workspace'),
  setLocale: (locale) => ipcRenderer.send('clay:set-locale', locale),
  reloadForLocale: (locale) => ipcRenderer.send('clay:reload-for-locale', locale),
  onMenu: (cb) => ipcRenderer.on('clay-menu', (_e, action) => cb(action)),
  onRequestClose: (cb) => {
    const handler = () => cb();
    ipcRenderer.on('clay:request-close', handler);
    return () => ipcRenderer.removeListener('clay:request-close', handler);
  },
  respondToClose: (shouldClose) => ipcRenderer.send('clay:close-result', !!shouldClose),
  onCloseCancelled: (cb) => {
    const handler = () => cb();
    ipcRenderer.on('clay:close-cancelled', handler);
    return () => ipcRenderer.removeListener('clay:close-cancelled', handler);
  },
  ...(process.env.CLAY_TEST_CLOSE
    ? {
      testRequestClose: () => ipcRenderer.send('clay:test-close-window'),
      testRequestQuit: () => ipcRenderer.send('clay:test-quit'),
      testTriggerStaleWatchError: () => ipcRenderer.send('clay:test-trigger-stale-watch-error'),
      testSourceWatchPath: () => ipcRenderer.invoke('clay:test-source-watch-path'),
    }
    : {}),
  ...(process.env.CLAY_TEST_RUN
    ? { testRunEval: (code) => ipcRenderer.invoke('clay:test-run-eval', code) }
    : {}),
});
