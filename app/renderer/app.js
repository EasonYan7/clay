/* Clay 应用装配层 */
(function () {
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => [...document.querySelectorAll(s)];
  const t = (key, vars) => window.ClayI18n.t(key, vars);
  const isWindows = window.clay && window.clay.platform === 'win32';
  const pathSeparator = isWindows ? /[\\/]/ : '/';

  /* 取色器配置:交给底座内置的 spectrum。
   * 色板偏 Tailwind 常用值(AI 页面多用它),按"中性灰阶 / 红橙 / 绿青 / 蓝紫 / 粉玫"分行,
   * 每行由浅到深。showSelectionPalette + localStorageKey 会自动记住你最近选过的颜色。 */
  const CLAY_COLOR_PICKER = {
    palette: [
      ['#ffffff', '#f1f5f9', '#e2e8f0', '#cbd5e1', '#94a3b8', '#64748b', '#475569', '#334155', '#0f172a', '#000000'],
      ['#fee2e2', '#fca5a5', '#ef4444', '#dc2626', '#b91c1c', '#fed7aa', '#fb923c', '#f97316', '#ea580c', '#c2410c'],
      ['#fef9c3', '#fde047', '#facc15', '#eab308', '#ca8a04', '#dcfce7', '#4ade80', '#22c55e', '#16a34a', '#15803d'],
      ['#ccfbf1', '#2dd4bf', '#14b8a6', '#0d9488', '#0f766e', '#cffafe', '#22d3ee', '#06b6d4', '#0891b2', '#0e7490'],
      ['#dbeafe', '#60a5fa', '#3b82f6', '#2563eb', '#1d4ed8', '#e0e7ff', '#818cf8', '#6366f1', '#4f46e5', '#4338ca'],
      ['#ede9fe', '#a78bfa', '#8b5cf6', '#7c3aed', '#6d28d9', '#fce7f3', '#f472b6', '#ec4899', '#db2777', '#be185d'],
    ],
    showPalette: true,
    showSelectionPalette: true,      // 显示"最近用过"
    maxSelectionSize: 10,
    localStorageKey: 'clay-recent-colors',   // 最近颜色持久化到本地
    hideAfterPaletteSelect: false,
    showInput: true,                 // 顶部十六进制输入
    showInitial: false,              // 关掉"改前对比"—— 空色块会渲染成两个 × 干扰观感
    showAlpha: true,                 // 透明度滑条
    allowEmpty: true,                // 可清空成无色
    clickoutFiresChange: true,       // 点外面即应用当前选择
    preferredFormat: 'hex',
    chooseText: window.ClayI18n.getLocale() === 'en-US' ? 'Choose' : '确定',
    cancelText: t('common.cancel'),
    clearText: window.ClayI18n.getLocale() === 'en-US' ? 'Clear color' : '清除颜色',
    noColorSelectedText: window.ClayI18n.getLocale() === 'en-US' ? 'No color selected' : '未选择颜色',
    togglePaletteMoreText: window.ClayI18n.getLocale() === 'en-US' ? 'More' : '更多',
    togglePaletteLessText: window.ClayI18n.getLocale() === 'en-US' ? 'Less' : '收起',
  };

  let editor = null;
  let svgEditing = null;
  let canvasTailwind = null;   // 当前画布是否带 Tailwind 运行时
  let docTailwind = false;     // 当前文档是否 Tailwind 页面
  let previewing = false;
  // 运行模式状态(见下方“运行模式”一节);提前声明，避免启动期调用落在暂时性死区。
  const RUN_DEVICE_WIDTH = { tablet: 768, mobile: 375 };
  let currentDevice = 'desktop';
  let running = false;
  let runVersion = 0;
  let runResizeObserver = null;
  let editorLoading = false;
  let pdfExportPending = false;
  /* 导入/切换标签页时程序会批量改画布,撤销栈会收到一堆"变更"。
   * 那不是用户的操作:不能标脏、不能进历史。真人动手之前先把这门关上。 */
  let histSuppressed = false;

  /* 多文档:每个页面一份 GrapesJS 工程数据,标签页之间切换 */
  const docs = [];             // { id, name, isTailwind, scripts, data }
  let activeDocId = null;
  let docSeq = 0;
  // async 边界操作共享一个“最新导航”版本。RTE flush/confirm 等 await 期间若
  // 用户又点了另一页或回主页，旧操作回来后必须自觉退出，不能覆盖最新选择。
  let navigationVersion = 0;

  /* 工作区持久化:关掉应用不丢活儿。
   * 桌面端写磁盘(userData/workspace.json)—— localStorage 只有 5-10MB,
   * 嵌几张图就爆,而这是有文件系统权限的 Electron 应用,没理由受那个限制。
   * 浏览器里跑(开发/预览)才回退 localStorage。 */
  const STORE_KEY = 'clay-workspace-v1';
  const hasDisk = !!(window.clay && window.clay.saveWorkspace);
  let persistTimer = null;
  let persistWarned = false;
  /* 关键闸门:磁盘还没读完之前,内存里的 docs 是空的。
   * 这期间若发生任何保存(尤其是关窗时的 beforeunload),就会拿空数组
   * 覆盖掉用户的存档 —— 真实丢过一次数据。读完之前一律禁止写。 */
  let restored = false;
  let workspaceWritable = false;
  let workspaceStatus = 'pending';
  let resolveWorkspaceReady;
  let workspaceReadyResolved = false;
  const workspaceReady = new Promise((resolve) => { resolveWorkspaceReady = resolve; });
  // Public readiness contract: import/open automation must wait for the
  // restore decision instead of racing an empty in-memory workspace.
  window.__clayReady = workspaceReady;
  let persistChain = Promise.resolve();
  let persistGeneration = 0;

  /* 最近编辑过的文件(MRU,最多 9 个,存路径)。跨重启持久化,和 docs 一起存。
   * 主页在"用过编辑"后用它显示最近记录;源文件删/移则渲染时过滤掉不显示。 */
  let recents = [];
  const RECENTS_MAX = 9;
  let sourceWatchSeq = 0;       // 切页竞态:只接受最后一次 watch 请求的初始快照
  let sourceChangeBusy = false;
  let pendingSourceChange = null;
  let closePromptBusy = false;

  /* 产品约定:正常退出就是结束本轮会话,下次只回主页,不恢复任何标签。
   * 运行中仍持续保存 docs,并用 sessionOpen 标记“这轮尚未正常收尾”:只有崩溃/强杀后才恢复。
   * closed=true 用在用户已经确认退出时,明确清空本轮标签和未保存恢复稿。 */
  function workspaceJson(closed) {
    return JSON.stringify({
      docs: closed ? [] : docs,
      activeDocId: null,
      docSeq,
      recents,
      sessionOpen: !closed,
    });
  }

  let cleanExitCommitted = false;
  let committingClose = false;

  function finishWorkspaceReady(status, writable) {
    workspaceStatus = status;
    workspaceWritable = !!writable;
    if (workspaceReadyResolved) return;
    workspaceReadyResolved = true;
    resolveWorkspaceReady({ status, writable: workspaceWritable });
  }

  async function waitWorkspaceReady(requireWritable) {
    const state = await workspaceReady;
    if (requireWritable && (!state || !state.writable)) {
      toast(t('status.workspaceReadOnly'));
      return false;
    }
    return true;
  }

  function normalizeWorkspaceLoad(result) {
    if (typeof result === 'string') return { status: 'valid', json: result, source: 'primary' };
    if (result === null || result === undefined) return { status: 'missing', json: null, source: 'primary' };
    if (!result || typeof result !== 'object') return { status: 'error', json: null, error: 'invalid-workspace-response' };
    const status = result.status;
    if (status === 'valid' && typeof result.json === 'string') {
      return { status, json: result.json, source: result.source === 'backup' ? 'backup' : 'primary' };
    }
    if (status === 'missing' || status === 'corrupt') return { status, json: null, source: result.source };
    return { status: 'error', json: null, error: 'invalid-workspace-response' };
  }

  function parseWorkspaceJson(raw) {
    if (typeof raw !== 'string' || !raw.trim()) return null;
    try {
      const value = JSON.parse(raw);
      if (!value || typeof value !== 'object' || !Array.isArray(value.docs)) return null;
      return value;
    } catch (e) {
      return null;
    }
  }

  /* 在批准关窗之前同步写入“会话已结束”。不能只异步 persist 后立刻关窗:
   * beforeunload 或尚在路上的自动保存可能把旧 docs 再写回来,造成下次又出现紫点和退出提示。 */
  function commitClosedWorkspace() {
    if (!restored || !workspaceWritable) return false;
    clearTimeout(persistTimer);
    persistGeneration++;
    const json = workspaceJson(true);
    let ok = false;
    if (window.clay && window.clay.saveWorkspaceSync) ok = !!window.clay.saveWorkspaceSync(json);
    else {
      try { localStorage.setItem(STORE_KEY, json); ok = true; } catch (e) { ok = false; }
    }
    cleanExitCommitted = ok;
    if (!ok) toast(t('status.exitStateFailed'));
    return ok;
  }

  async function commitClosedWorkspaceSafely(boundaryToken) {
    if (!restored || !workspaceWritable) return false;
    clearTimeout(persistTimer);
    committingClose = true;
    persistGeneration++;
    try { await persistChain; } catch (e) { /* persist already reports its failure */ }
    if (boundaryToken && (boundaryToken.nav !== navigationVersion
      || boundaryToken.ed !== editor || boundaryToken.active !== activeDocId)) {
      committingClose = false;
      return false;
    }
    try { return commitClosedWorkspace(); }
    finally { committingClose = false; }
  }

  function persist() {
    if (!restored || !workspaceWritable || committingClose || cleanExitCommitted) return Promise.resolve(false);      // 没读完/只读/退出收口不许写
    snapshotActive();
    const json = workspaceJson();
    const generation = ++persistGeneration;
    persistChain = persistChain.catch(() => false).then(async () => {
      if (!restored || !workspaceWritable || cleanExitCommitted || generation !== persistGeneration) return false;
      if (hasDisk) {
        const r = await window.clay.saveWorkspace(json);
        if (!restored || !workspaceWritable || cleanExitCommitted || generation !== persistGeneration) return false;
        if (!r || !r.ok) {
          if (!persistWarned) { persistWarned = true; toast(t('status.autoSaveFailed', { error: r && r.error || '' })); }
          return false;
        }
        persistWarned = false;
        return true;
      }
      try { localStorage.setItem(STORE_KEY, json); return true; }
      catch (e) {
        if (!persistWarned) { persistWarned = true; toast(t('status.storageFull')); }
        return false;
      }
    }).catch((err) => {
      if (!restored || !workspaceWritable || cleanExitCommitted || generation !== persistGeneration) return false;
      if (!persistWarned) {
        persistWarned = true;
        toast(t('status.autoSaveFailed', { error: err && err.message || '' }));
      }
      return false;
    });
    return persistChain;
  }

  function schedulePersist() {
    clearTimeout(persistTimer);
    persistTimer = setTimeout(persist, 900);
  }

  async function restoreWorkspace() {
    let load;
    try {
      load = normalizeWorkspaceLoad(hasDisk ? await window.clay.loadWorkspace() : localStorage.getItem(STORE_KEY));
    } catch (e) {
      // IPC/read failures are not equivalent to an empty or corrupt file. Keep
      // writes closed so a transient main-process fault cannot overwrite data.
      toast(t('status.workspaceReadFailed'));
      await renderHome();
      finishWorkspaceReady('error', false);
      return false;
    }

    if (load.status === 'error') {
      toast(t('status.workspaceReadFailed'));
      await renderHome();
      finishWorkspaceReady('error', false);
      return false;
    }

    let saved = parseWorkspaceJson(load.json);
    // A legacy/raw response may claim "valid" while containing malformed
    // JSON. Treat that the same as an explicit corrupt status before deciding
    // whether the browser-side migration source is eligible.
    if (load.status === 'valid' && !saved) load.status = 'corrupt';
    let migrated = false;
    if ((load.status === 'missing' || load.status === 'corrupt') && hasDisk) {
      let legacyRaw = null;
      try { legacyRaw = localStorage.getItem(STORE_KEY); } catch (e) { legacyRaw = null; }
      const legacy = parseWorkspaceJson(legacyRaw);
      if (legacy) {
        saved = legacy;
        migrated = true;
        if (load.status === 'corrupt') toast(t('status.workspaceCorruptMigrated'));
      }
    }
    if (load.status === 'valid' && load.source === 'backup') toast(t('status.workspaceBackupRecovered'));
    if (load.status === 'corrupt' && !saved) {
      toast(t('status.workspaceCorrupt'));
      if (!hasDisk && load.json) {
        try { localStorage.setItem(STORE_KEY + '.corrupt-recovery', load.json); } catch (e) { /* keep warning */ }
      }
      restored = true;
      await renderHome();
      finishWorkspaceReady('corrupt', true);
      return false;
    }

    if (saved && Array.isArray(saved.recents)) recents = saved.recents.slice(0, RECENTS_MAX);

    const savedDocs = saved && Array.isArray(saved.docs)
      ? saved.docs.map((d) => {
        // One malformed legacy entry must not abort the whole restore (and
        // must never reach GrapesJS before the sanitizer has had a chance to
        // remove executable project fields).
        try { return window.ClayImporter.sanitizeWorkspaceDocument(d); }
        catch (e) { return null; }
      }).filter(Boolean)
      : [];
    // 旧版本没有 sessionOpen,它留下的 docs 可能正是“直接退出”后的废弃恢复稿。
    // 从本版本起只有明确标为运行中、随后异常中断的会话才允许恢复。
    const shouldRecover = !!(saved && saved.sessionOpen === true && savedDocs.length);
    if (!recents.length) savedDocs.forEach((d) => { if (d.sourcePath) addRecent(d.sourcePath, d.name); });

    if (!shouldRecover) {
      restored = true;
      workspaceWritable = true;
      if (migrated) await persist();
      await renderHome();             // 可能有最近记录 → 渲染最近区;没有则手绘引导页
      finishWorkspaceReady('valid', true);
      return false;
    }
    savedDocs.forEach((d) => docs.push(d));
    docSeq = saved.docSeq || docs.length;
    restored = true;
    workspaceWritable = true;
    renderTabs();
    // 冷启动永远落主页。文档工程仍保留在标签页里、最近文件仍显示在主页,
    // 只是不要替用户擅自重开上次那一页;点标签后才真正载入编辑器。
    if (migrated) await persist();
    await goHome();
    finishWorkspaceReady('valid', true);
    return true;
  }

  /* ── 最近编辑过的文件 ────────────────────── */
  function addRecent(path, name) {
    if (!path) return;   // 粘贴进来的没有源文件,不进最近记录
    recents = recents.filter((r) => r.path !== path);   // 去重
    recents.unshift({ path, name: name || path.split(pathSeparator).pop().replace(/\.html?$/i, '') });
    if (recents.length > RECENTS_MAX) recents.length = RECENTS_MAX;
  }
  function removeRecent(path) {
    recents = recents.filter((r) => r.path !== path);
    persist();
    renderHome();
  }
  async function openRecent(path) {
    if (!await waitWorkspaceReady(true)) return false;
    if (!(window.clay && window.clay.readPath)) return;
    const version = ++navigationVersion;
    let f;
    try { f = await window.clay.readPath(path); }
    catch (e) { toast(t('status.fileUnavailable')); return false; }
    if (version !== navigationVersion) return false;
    if (!f) { toast(t('status.fileUnavailable')); removeRecent(path); return false; }
    return runImport(f.content, f.name.replace(/\.html?$/i, ''), f.path);
  }

  // 只显示父级文件夹名,别把整条长路径糊上去
  function prettyDir(p) {
    const parts = String(p).split(pathSeparator).filter(Boolean);
    return parts.length >= 2 ? parts[parts.length - 2] : '';
  }

  /* 主页两态:
   *  - 没有最近记录(第一次用)→ 保持原来的手绘引导页(带指向工具栏的箭头)
   *  - 有最近记录 → 左侧放"打开文件",右侧一格最近编辑卡片;删/移的文件不显示 */
  async function renderHome(navigationToken) {
    const es = $('#empty-state');
    if (!es || es.hidden) return;   // 不在主页就不折腾
    let list = recents.slice(0, RECENTS_MAX);
    // 过滤掉源文件已被删除/移动的(只是不显示,不从存储里删,挪回来还能再出现)
    if (list.length && window.clay && window.clay.filterExisting) {
      try {
        const existing = await window.clay.filterExisting(list.map((r) => r.path));
        const set = new Set(existing || []);
        list = list.filter((r) => set.has(r.path));
      } catch (e) { /* 查不了就先都显示 */ }
    }
    if (navigationToken !== undefined && navigationToken !== navigationVersion) return false;
    const card = $('.empty-card');
    const has = list.length > 0;
    card.classList.toggle('has-recents', has);
    $('#empty-recents').hidden = !has;
    renderRecentCards(list);
    drawSketch();   // drawSketch 内部会因 has-recents 而不画箭头
    return true;
  }

  function renderRecentCards(list) {
    const mount = $('#empty-recents');
    if (!mount) return;
    mount.innerHTML = '';
    if (!list.length) return;
    const head = document.createElement('div');
    head.className = 'recent-head';
    head.textContent = t('recent.title');
    mount.appendChild(head);
    const grid = document.createElement('div');
    grid.className = 'recent-grid';
    // 按数量动态调整列数:1-2 个一列、3-4 两列、5-9 三列
    const cols = list.length <= 2 ? 1 : list.length <= 4 ? 2 : 3;
    grid.style.gridTemplateColumns = 'repeat(' + cols + ', minmax(0, 1fr))';
    list.forEach((r, i) => {
      const c = document.createElement('button');
      c.className = 'recent-card';
      c.style.transform = 'rotate(' + jitter(i * 4 + 1, 1).toFixed(2) + 'deg)';   // 手绘微歪
      c.innerHTML = '<span class="rc-ic">' + window.icon('file', 15) + '</span>' +
        '<span class="rc-name"></span>' +
        '<span class="rc-path"></span>' +
        '<span class="rc-remove" title="' + t('recent.remove') + '">' + window.icon('close', 11) + '</span>';
      const nameEl = c.querySelector('.rc-name');
      nameEl.textContent = r.name || r.path.split(pathSeparator).pop();
      nameEl.title = nameEl.textContent;   // 截断后仍能悬停看到完整文件名
      c.querySelector('.rc-path').textContent = prettyDir(r.path) || t('recent.local');
      c.onclick = (e) => {
        if (e.target.closest('.rc-remove')) { removeRecent(r.path); return; }
        openRecent(r.path);
      };
      grid.appendChild(c);
    });
    mount.appendChild(grid);
    fitRecentCardNames();
  }

  /* 标题用的手写字体(--hand)是异步换字体:先拿系统备用字体量一次宽度、判定"不用截断",
   * 字体换好后再用更宽的手写字重绘,但浏览器不会为此重新触发一次 CSS text-overflow 判定——
   * 于是布局判定用的是窄字体的宽度,实际画出来的是宽字体,文字就真的溢出卡片边界了
   * (不是显示问题,是实测复现过的真 bug)。改成不依赖 CSS 自动截断:用 canvas 量出这个
   * 元素"此刻实际会用的字体"画这行字要多宽,超了就在 JS 里手动截短加省略号 —— 跟字体
   * 什么时候换好完全无关,量的就是最终会画出来的宽度。 */
  function truncateToWidth(text, maxPx, font) {
    const canvas = truncateToWidth._canvas || (truncateToWidth._canvas = document.createElement('canvas'));
    const ctx = canvas.getContext('2d');
    ctx.font = font;
    if (ctx.measureText(text).width <= maxPx) return text;
    const ellipsis = '…';
    let lo = 0, hi = text.length;
    while (lo < hi) {   // 二分找能塞下的最长前缀
      const mid = (lo + hi + 1) >> 1;
      if (ctx.measureText(text.slice(0, mid) + ellipsis).width <= maxPx) lo = mid; else hi = mid - 1;
    }
    return text.slice(0, lo) + ellipsis;
  }
  function fitRecentCardNames() {
    const run = () => {
      $$('.rc-name').forEach((el) => {
        // 存一份没截断过的原文,重复调用(布局稳定前会跑好几次)不会拿已经截断的文本再截一轮
        if (!el.dataset.full) el.dataset.full = el.textContent;
        // 量父卡片的内容宽度,不量它自己的 clientWidth —— flex 子项没设 min-width:0 时
        // 会被长文本撑宽(实测复现过),这时量自己等于拿"已经撑宽的盒子"去判断要不要截断,
        // 永远判断不需要。虽然 CSS 那边也补了 min-width:0,这里量父级是双重保险。
        const card = el.closest('.recent-card');
        if (!card) return;
        const cardCs = getComputedStyle(card);
        const avail = card.clientWidth - parseFloat(cardCs.paddingLeft) - parseFloat(cardCs.paddingRight);
        if (!avail || avail <= 0) return;
        const cs = getComputedStyle(el);
        const font = cs.fontStyle + ' ' + cs.fontWeight + ' ' + cs.fontSize + '/' + cs.lineHeight + ' ' + cs.fontFamily;
        el.textContent = truncateToWidth(el.dataset.full, avail, font);
      });
    };
    run();   // 先跑一次,大多数情况字体已经就绪
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(run);   // 字体换好后再量一遍兜底
    requestAnimationFrame(run);   // 布局(卡片宽度)稳定后再量一遍,双重保险
  }

  /* ── 样式面板(中文化,面向非技术用户)──────────
   * 数字属性必须声明 type:'integer' + units,否则输入 "30" 会写出无单位的
   * `font-size:30`(无效 CSS,浏览器静默忽略)。颜色属性用 type:'color' 出取色器。 */
  const LEN = ['px', '%', 'em', 'rem', 'vw', 'vh'];
  const num = (property, name, units, extra) => Object.assign(
    { property, name, type: 'integer', units: units || ['px', 'em', 'rem', '%'], min: 0 }, extra || {});
  const sel = (property, name, options) => ({
    property, name, type: 'select', defaults: '',
    options: [{ id: '', label: '默认' }].concat(options),
  });

  const SECTORS = [
    {
      name: '文字', open: true,
      properties: [
        num('font-size', '字号'),
        sel('font-weight', '粗细', [
          { id: '300', label: '细' }, { id: '400', label: '常规' }, { id: '500', label: '中等' },
          { id: '600', label: '半粗' }, { id: '700', label: '加粗' }, { id: '800', label: '特粗' },
        ]),
        { property: 'color', name: '颜色', type: 'color' },
        sel('text-align', '对齐', [
          { id: 'left', label: '左对齐' }, { id: 'center', label: '居中' },
          { id: 'right', label: '右对齐' }, { id: 'justify', label: '两端对齐' },
        ]),
        num('line-height', '行高'),
        num('letter-spacing', '字距', ['px', 'em'], { min: -20 }),
      ],
    },
    {
      name: '背景', open: false,
      properties: [
        { property: 'background-color', name: '背景色', type: 'color' },
        { property: 'background-image', name: '背景图/渐变' },
      ],
    },
    {
      name: '圆角与边框', open: false,
      properties: [
        num('border-radius', '圆角', ['px', '%', 'em']),
        {
          property: 'border', name: '边框', type: 'composite',
          properties: [
            num('border-width', '粗细', ['px', 'em']),
            sel('border-style', '线型', [
              { id: 'solid', label: '实线' }, { id: 'dashed', label: '虚线' },
              { id: 'dotted', label: '点线' }, { id: 'none', label: '无' },
            ]),
            { property: 'border-color', name: '颜色', type: 'color' },
          ],
        },
        {
          // stack 类型:可叠多层阴影,每层分字段调,不用手写 CSS
          property: 'box-shadow', name: '阴影', type: 'stack',
          properties: [
            num('box-shadow-h', '水平', ['px'], { min: -100 }),
            num('box-shadow-v', '垂直', ['px'], { min: -100 }),
            num('box-shadow-blur', '模糊', ['px']),
            num('box-shadow-spread', '扩散', ['px'], { min: -100 }),
            { property: 'box-shadow-color', name: '颜色', type: 'color' },
          ],
        },
      ],
    },
    {
      name: '间距', open: false,
      properties: [
        {
          property: 'margin', name: '外间距', type: 'composite',
          properties: [
            num('margin-top', '上', LEN), num('margin-right', '右', LEN),
            num('margin-bottom', '下', LEN), num('margin-left', '左', LEN),
          ],
        },
        {
          property: 'padding', name: '内间距', type: 'composite',
          properties: [
            num('padding-top', '上', LEN), num('padding-right', '右', LEN),
            num('padding-bottom', '下', LEN), num('padding-left', '左', LEN),
          ],
        },
      ],
    },
    {
      name: '尺寸', open: false,
      properties: [
        num('width', '宽度', LEN), num('height', '高度', LEN),
        num('max-width', '最大宽度', LEN), num('min-height', '最小高度', LEN),
      ],
    },
    {
      name: '排列(容器)', open: false,
      properties: [
        sel('display', '布局方式', [
          { id: 'block', label: '块' }, { id: 'flex', label: '弹性排列' },
          { id: 'grid', label: '网格' }, { id: 'inline-block', label: '行内块' },
          { id: 'none', label: '隐藏' },
        ]),
        sel('flex-direction', '方向', [
          { id: 'row', label: '横排' }, { id: 'column', label: '竖排' },
          { id: 'row-reverse', label: '横排(反)' }, { id: 'column-reverse', label: '竖排(反)' },
        ]),
        sel('justify-content', '主轴对齐', [
          { id: 'flex-start', label: '起始' }, { id: 'center', label: '居中' },
          { id: 'flex-end', label: '末尾' }, { id: 'space-between', label: '两端分散' },
          { id: 'space-around', label: '均匀分散' },
        ]),
        sel('align-items', '交叉轴对齐', [
          { id: 'flex-start', label: '起始' }, { id: 'center', label: '居中' },
          { id: 'flex-end', label: '末尾' }, { id: 'stretch', label: '拉伸' },
        ]),
        num('gap', '子项间距', ['px', 'em', 'rem']),
        sel('flex-wrap', '换行', [
          { id: 'nowrap', label: '不换行' }, { id: 'wrap', label: '换行' },
        ]),
      ],
    },
    {
      name: '效果', open: false,
      properties: [
        { property: 'opacity', name: '不透明度', type: 'slider', defaults: 1,
          min: 0, max: 1, step: 0.01 },
      ],
    },
  ];

  const sectorKeys = ['text', 'background', 'border', 'spacing', 'size', 'layout', 'effects'];
  function localizeStyleSchema() {
    const visit = (property) => {
      if (!property) return;
      const propKey = 'style.prop.' + property.property;
      const propLabel = t(propKey);
      if (propLabel !== propKey) property.name = propLabel;
      (property.options || []).forEach((option) => {
        if (!option.id) { option.label = t('style.default'); return; }
        const optionKey = 'style.option.' + option.id;
        const optionLabel = t(optionKey);
        if (optionLabel !== optionKey) option.label = optionLabel;
      });
      (property.properties || []).forEach(visit);
    };
    SECTORS.forEach((sector, index) => {
      sector.name = t('style.sector.' + sectorKeys[index]);
      sector.properties.forEach(visit);
    });
  }
  localizeStyleSchema();

  /* ── 编辑器创建/重建 ─────────────────────── */
  function enableEditableTableCells(ed) {
    const cells = ed.DomComponents;
    const previous = cells.getType('cell');
    const previousDefaults = previous && previous.model && previous.model.prototype.defaults;

    /* GrapesJS 内置的 cell 继承普通容器:能选中和改样式,但没有 TextView 的双击富文本能力。
     * 保留原 cell 的表格结构约束,只把模型/视图改为继承 text;旧工作区里已经保存为 type=cell
     * 的单元格也会在重新载入时自动获得编辑能力。 */
    cells.addType('cell', {
      extend: 'text',
      isComponent(el) {
        const tag = String(el && el.tagName || '').toLowerCase();
        return tag === 'td' || tag === 'th';
      },
      model: {
        defaults: Object.assign({}, previousDefaults || {}, {
          type: 'cell',
          tagName: 'td',
          editable: true,
        }),
      },
    });
  }

  async function loadWindowsEditor() {
    editorLoading = true;
    updateWindowsChrome();
    try {
      await window.ClayEditorRuntime.load();
      return true;
    } catch (error) {
      toast(t('window.loadFailed', { error: error.message || t('common.unknownError') }));
      return false;
    } finally {
      editorLoading = false;
      updateWindowsChrome();
    }
  }

  function ensureEditor(tailwind) {
    if (editor && canvasTailwind === tailwind) return editor;
    if (editor) {
      editor.destroy();
      ['#canvas', '#style-mount', '#layers-mount', '#selector-mount', '#traits-mount']
        .forEach((s) => { $(s).innerHTML = ''; });
    }
    canvasTailwind = tailwind;
    editor = grapesjs.init({
      container: '#canvas',
      height: '100%',
      fromElement: false,
      storageManager: false,
      panels: { defaults: [] },
      // 关键决策:样式默认写到"这一个元素"(内部用唯一标识),
      // 修复实测的"改一张卡片三张全变"与规则打架问题
      selectorManager: { componentFirst: true, appendTo: '#selector-mount' },
      styleManager: { appendTo: '#style-mount', sectors: SECTORS },
      layerManager: { appendTo: '#layers-mount' },
      traitManager: { appendTo: '#traits-mount' },
      deviceManager: {
        devices: [
          { id: 'desktop', name: t('toolbar.desktop'), width: '' },
          { id: 'tablet', name: t('toolbar.tablet'), width: '768px', widthMedia: '992px' },
          { id: 'mobile', name: t('toolbar.mobile'), width: '375px', widthMedia: '480px' },
        ],
      },
      canvas: { scripts: tailwind ? ['vendor/tailwind-play.js'] : [] },
      // 取色器(底座内置 spectrum,本就带渐变色盘+色相+透明度):
      // 补一套精选常用色板 + 记住最近用过的颜色 + 中文按钮 + 可清空。
      colorPicker: CLAY_COLOR_PICKER,
    });
    enableEditableTableCells(editor);
    svgEditing = window.ClaySvgEditor.install(editor, { onChange: scheduleComputed });
    wireEditorEvents(editor);
    window.__clayEditor = editor; // 调试句柄
    return editor;
  }

  /* 相对路径的图片/资源(常见于 AI 工具导出的"HTML + 素材文件夹"):浏览器直接打开
   * 原文件时,相对路径天然以文件所在目录为基准解析,能正常显示;但 Clay 画布是独立的
   * iframe,不带这个基准,同样的相对路径会解析错位,图裂成"未找到"占位符。
   * 修法:给 iframe 的 <head> 插一个指回源文件目录的 <base>,相对路径就能按浏览器里
   * 同样的方式解析。没有源文件(粘贴导入)时清空,不装错的。 */
  function fileDirHref(sourcePath) {
    if (!sourcePath) return '';
    // 盘符或 \\server 开头的一定是 Windows 路径(Unix 绝对路径总以 / 开头),
    // 没注入 preload 平台信息时也照样按 Windows 规则转换。
    const windowsPath = isWindows || /^[a-z]:[\\/]|^\\\\/i.test(sourcePath);
    const normalized = windowsPath ? sourcePath.replace(/\\/g, '/') : sourcePath;
    const dir = normalized.slice(0, normalized.lastIndexOf('/') + 1);
    const encoded = dir.split('/').map(encodeURIComponent).join('/');
    if (windowsPath && /^[a-z]:\//i.test(dir)) return 'file:///' + encoded.replace('%3A', ':');
    return (windowsPath && dir.startsWith('//') ? 'file:' : 'file://') + encoded;
  }

  function applyCanvasBase(doc, sourcePath, authoredBase) {
    const old = doc.getElementById('clay-base');
    if (old) old.remove();
    const sourceBase = fileDirHref(sourcePath);
    let href = sourceBase;
    if (authoredBase) {
      try { href = new URL(authoredBase, sourceBase || doc.baseURI).href; }
      catch (e) { href = authoredBase; }
    }
    if (!href) return;
    const base = doc.createElement('base');
    base.id = 'clay-base';
    base.href = href;
    doc.head.insertBefore(base, doc.head.firstChild);
  }

  /* 画布保真:把原始 style/link 按原顺序补进画布 iframe 的 <head> 末尾。
   * 起因:GrapesJS 的 CSS 解析器会丢弃任何值里含 var() 的声明(实测复现——
   * `.hero { background: …, linear-gradient(…, var(--navy) …) }` 整条 background 被扔,
   * 画布里 hero 变透明、透出浅色 body,而 :root 的变量定义留着却没人引用得到)。
   * 同时 GrapesJS 根本不会替我们保留外链样式表、style 的 media 属性和 html 属性;
   * Google Fonts、图标字体、html[data-theme] 因此都会和浏览器原件不同。
   * 为了让"编辑时看到的"和"导出/浏览器里的"一致,这里把原文作为只读 <style> 追加到
   * <head> 末尾——它排在 GrapesJS 解析后的样式之后,同权重时原文获胜,var() 规则得以
   * 正常渲染;用户在面板上的改动走 #id 规则(优先级更高)照常覆盖,不受影响。
   * 只影响画布显示:不进组件模型、不进撤销栈、不进导出。id 固定,切文档时整块换成当前页的原文。 */
  function applyCanvasFidelityHead(doc, page, ed) {
    let source = (window.ClayImporter && window.ClayImporter.normalizeHeadNodes)
      ? window.ClayImporter.normalizeHeadNodes(page.safeHeadNodes || page.headNodes || [], true, { dropped: [] })
      : (page.safeHeadNodes || page.headNodes || []);
    const deleted = window.ClayExporter && window.ClayExporter.extractDeletedRuleKeys
      ? window.ClayExporter.extractDeletedRuleKeys(ed, page.baselineRules)
      : new Set();
    source = source.map((n) => {
      if (!n || !n.html || n.tag !== 'style') return n;
      const holder = doc.createElement('template');
      holder.innerHTML = n.html.trim();
      const style = holder.content.firstElementChild;
      if (style && window.ClayExporter && window.ClayExporter.filterCssRules) {
        style.textContent = window.ClayExporter.filterCssRules(style.textContent || '', deleted, style.getAttribute('media') || '');
        n = { tag: 'style', html: style.outerHTML };
      }
      return n;
    }).filter((n) => {
      if (!n || !n.html) return false;
      if (n.tag === 'style') return true;
      if (n.tag !== 'link') return false;
      const holder = doc.createElement('template');
      holder.innerHTML = n.html.trim();
      const link = holder.content.firstElementChild;
      return !!(link && /(^|\s)stylesheet(\s|$)/i.test(link.getAttribute('rel') || ''));
    });
    // 签名带上当前 base:两个文件夹里的页面常引用同名的 style.css,原文相同,
    // 但已插入的 <link> 只按插入时的 base 加载过一次,切标签后必须重建才会读新文件夹。
    const signature = JSON.stringify([doc.baseURI, source]);
    const existing = [...doc.querySelectorAll('[data-clay-fidelity]')];
    if (doc.documentElement.__clayFidelitySignature === signature && existing.length === source.length) return;
    existing.forEach((n) => n.remove());
    delete doc.documentElement.__clayFidelitySignature;

    /* GrapesJS 把 CssComposer 的 <style> 放在 body 尾部的内部容器里,不是 head。
     * 原件若仍 append 到 head,解析后的重复规则会在 DOM 顺序上反压原件,外链样式
     * 也无法保持原 cascade。放到 body 最末才真的满足“解析结果 < 原件”。 */
    const mount = doc.body || doc.head;

    if (source.length) {
      source.forEach((saved) => {
        const holder = doc.createElement('template');
        holder.innerHTML = saved.html.trim();
        const node = holder.content.firstElementChild;
        if (!node) return;
        node.setAttribute('data-clay-fidelity', '');
        mount.appendChild(node);
      });
    } else if (page.styleText && page.styleText.trim()) {
      // 老工作区没有 headNodes,继续走旧字段,不能升级后突然变裸页。
      const style = doc.createElement('style');
      style.setAttribute('data-clay-fidelity', '');
      style.textContent = page.styleText;
      mount.appendChild(style);
    }
    doc.documentElement.__clayFidelitySignature = signature;
  }

  function applyCanvasHtmlAttrs(doc, attrs) {
    const root = doc.documentElement;
    const previous = root.__clayHtmlAttrs || [];
    previous.forEach((name) => root.removeAttribute(name));
    const names = Object.keys(attrs || {});
    names.forEach((name) => root.setAttribute(name, attrs[name]));
    root.__clayHtmlAttrs = names;
  }

  function applyCanvasClayOverrides(doc, ed, page) {
    const old = doc.getElementById('clay-overrides');
    if (old) old.remove();
    if (!(window.ClayExporter && window.ClayExporter.extractClayRules)) return;
    const css = window.ClayExporter.extractClayRules(ed, page.baselineRules);
    if (!css) return;
    const style = doc.createElement('style');
    style.id = 'clay-overrides';
    style.textContent = css;
    // 作者原始 CSS 必须在 Grapes 的有损解析结果之后,才能补回 var() 等规则;
    // Clay 改动再单独放到最末,保证同权重的作者 #id 也压不住用户刚做的调整。
    (doc.body || doc.head).appendChild(style);
  }

  function applyCanvasTailwindConfig(doc, page) {
    if (!page.tailwindConfig || !doc.defaultView || !doc.defaultView.tailwind) return;
    const signature = JSON.stringify(page.tailwindConfig);
    if (doc.documentElement.__clayTailwindConfigSignature === signature) return;
    // importer 只会产出纯 JSON 数据;再 clone 一次,避免 Tailwind 的 Proxy 改写工作区对象。
    doc.defaultView.tailwind.config = JSON.parse(signature);
    doc.documentElement.__clayTailwindConfigSignature = signature;
  }

  /* 插入 base 这件事不跟 GrapesJS 的渲染时机打游击 —— 实测踩过两次坑:
   *  1) 本次会话第一次导入时,画布 iframe 的 document 还没就绪,插入静默落空;
   *  2) 就算插成功了,紧随其后的 setComponents()/loadProjectData() 会把 <head>
   *     按它自己的组件快照整个重置一遍(它不认识我们手动插的节点),又把它冲掉。
   * 索性都不在"装内容之前"插,统一放到装完之后的自愈扫描里、错开几拍反复补:
   * 不管 GrapesJS 什么时候把 head/图片弄乱,下一拍总能追上来修好。
   * 每一拍都校验"现在是不是还在看这个文档",避免快速切标签页时张冠李戴。 */
  function healCanvas(ed, docId) {
    if (ed !== editor || docId !== activeDocId) return;   // 早就切走了,别乱插手
    const d = docs.find((x) => x.id === docId);
    if (!d) return;
    try {
      const doc = ed.Canvas.getDocument();
      if (doc && doc.head) {
        // An empty safeBaseHref is an intentional sanitization result (for
        // example javascript:). Never fall back to the raw export-only base
        // when healing the live canvas.
        applyCanvasBase(doc, d.sourcePath, typeof d.safeBaseHref === 'string' ? d.safeBaseHref : '');
        applyCanvasHtmlAttrs(doc, d.safeHtmlAttrs || d.htmlAttrs);          // html.dark / data-theme / dir / lang
        applyCanvasFidelityHead(doc, d, ed);                 // 外链字体、style media、var() 原始规则
        applyCanvasClayOverrides(doc, ed, d);            // 最终级联顺序:解析结果 < 原件 < Clay 调整
        applyCanvasTailwindConfig(doc, d);               // 仅应用安全解析出的纯数据 Tailwind config
      }
      const wrapper = ed.getWrapper();
      if (!wrapper) return;
      const baseURI = doc && doc.baseURI;
      // "DOM 显示的 src 跟组件模型里的原始 src 对不上"(被换成了失败占位图),或者
      // "src 没变但加载完了却是 0 宽"(失败但没触发占位替换)—— 从模型里的干净原值
      // 重新触发一次加载。先移除属性再设回去,确保浏览器一定当作"变了"重新发请求。
      wrapper.find('img').forEach((comp) => {
        const el = comp.getEl && comp.getEl();
        const real = comp.getAttributes && comp.getAttributes().src;
        if (!el || !real) return;
        // 切标签时图片可能在新 base 插入前就按上一页的文件夹加载成功了,看起来没坏。
        // 实际加载的地址和按当前 base 解析的地址对不上,也要重载(srcset 由浏览器自选,跳过)。
        let stale = false;
        if (baseURI && el.currentSrc && !el.hasAttribute('srcset') && !/^(data|blob):/i.test(real)) {
          try { stale = el.currentSrc !== new URL(real, baseURI).href; } catch (e) { stale = false; }
        }
        const broken = el.getAttribute('src') !== real || (el.complete && el.naturalWidth === 0) || stale;
        if (!broken) return;
        el.removeAttribute('src');
        el.setAttribute('src', real);
      });
    } catch (e) { /* 这一拍画布没就绪就跳过,下一拍还会再试 */ }
  }
  function scheduleCanvasHeal(ed, docId) {
    [0, 300, 900, 2000].forEach((t) => setTimeout(() => healCanvas(ed, docId), t));
  }

  /* 选中元素后浮出的那四个按钮,原本全靠猜。这里给它们加悬停提示。
   * 按 toolbar 模型里的 command 认人,而不是认图标或位置 ——
   * 不同组件类型的按钮数量会变(第一个"选父级"在模型里没有 command)。 */
  const TOOLBAR_TIPS = {
    'tlb-move': t('toolbarTip.move'),
    'tlb-clone': t('toolbarTip.clone'),
    'clay:add-empty': t('toolbarTip.add'),
    'tlb-delete': t('toolbarTip.delete'),
    'clay:ai-edit': t('toolbarTip.ai'),
  };

  function tipForToolbarItem(el) {
    const bar = el.parentElement;
    if (!bar) return '';
    const idx = [...bar.children].indexOf(el);
    const sel = editor && editor.getSelected();
    const model = (sel && sel.get('toolbar')) || [];
    const cmd = model[idx] && model[idx].command;
    if (typeof cmd === 'string' && TOOLBAR_TIPS[cmd]) return TOOLBAR_TIPS[cmd];
    return idx === 0 ? t('toolbarTip.parent') : '';   // 首位固定是"选父级",模型里不带 command
  }

  function enableToolbarTips() {
    const tip = document.createElement('div');
    tip.id = 'tb-tip';
    tip.hidden = true;
    document.body.appendChild(tip);

    const show = (el) => {
      const text = tipForToolbarItem(el);
      if (!text) return;
      tip.textContent = text;
      tip.hidden = false;
      const r = el.getBoundingClientRect();
      const t = tip.getBoundingClientRect();
      // 默认压在按钮上方;顶到窗口边就翻到下方
      let top = r.top - t.height - 7;
      if (top < 4) top = r.bottom + 7;
      let left = r.left + r.width / 2 - t.width / 2;
      left = Math.max(4, Math.min(left, document.documentElement.clientWidth - t.width - 4));
      tip.style.top = top + 'px';
      tip.style.left = left + 'px';
    };

    // 工具条是 GrapesJS 动态插进来的,只能用事件委托
    document.addEventListener('mouseover', (e) => {
      const item = e.target.closest && e.target.closest('.gjs-toolbar-item');
      if (item) show(item);
    });
    document.addEventListener('mouseout', (e) => {
      const item = e.target.closest && e.target.closest('.gjs-toolbar-item');
      if (item) tip.hidden = true;
    });
    // 一按下就收起,免得挡住拖拽
    document.addEventListener('mousedown', () => { tip.hidden = true; });
  }

  function wireEditorEvents(ed) {
    ed.on('component:selected', refreshSelectionUI);
    ed.on('component:deselected', refreshSelectionUI);
    ed.on('component:selected', scheduleComputed);
    ed.on('component:deselected', scheduleComputed);
    ed.on('component:styleUpdate', scheduleComputed);
    ed.on('component:styleUpdate', () => {
      if (ed === editor && activeDocId) healCanvas(ed, activeDocId);
    });
    ed.on('update', schedulePersist);   // 任何修改后自动保存
    /* 撤销栈进出 → 重算历史并决定要不要标脏。
     * 关键:componentFirst 模式下"选中元素"会顺手建一条空占位规则,这也会进撤销栈,
     * 但它不是编辑。识别办法不去猜 GrapesJS 内部模型形状(实测时序不稳),而是复用
     * describeGroup —— 它能把真编辑分类成"调整…/删除…";它认不出的(占位)一律不算。 */
    ed.UndoManager.getStack().on('add', () => { if (!histSuppressed) scheduleEditReconcile(); });
    ed.UndoManager.getStack().on('remove reset', scheduleHistory);
    // 撤销/重做改的是底层 CSS 规则,不会触发 component:styleUpdate;画布末尾那块
    // clay-overrides 若不跟着重建,就会一直显示撤销前的样式(看上去像没撤销)。
    ed.on('undo redo', () => {
      if (ed === editor && activeDocId) healCanvas(ed, activeDocId);
      if (!histSuppressed) scheduleEditReconcile();
    });
    enableDirectDrag(ed);
    enableImageReplace(ed);
    enableAddEmpty(ed);
    enableAiEdit(ed);
    enableCanvasFileDrop(ed);
  }

  /* 选中元素后的第五个工具:在它下方插入一个"同类型、继承相同类名(样式一致)、内容为空"的元素。
   * 和"同级复制"的区别:复制会把内容一起带过来,这个是给你一个干净的空壳去填。 */
  function enableAddEmpty(ed) {
    const TEXT_TAGS = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'span', 'a', 'button', 'li', 'label', 'strong', 'em'];
    ed.Commands.add('clay:add-empty', {
      run(editor) {
        const sel = editor.getSelected();
        if (!sel) return;
        if (window.ClaySvgEditor.isEditable(sel)) return;
        const parent = sel.parent();
        if (!parent) return;                       // 页面根节点没有父级,不处理
        const tag = (sel.get('tagName') || 'div').toLowerCase();
        // 只继承 class(共享样式),不继承 id 规则 —— 那是"这一个"的专属样式;新元素拿到自己的新 id
        const classes = (sel.getClasses && sel.getClasses().slice()) || [];
        const def = { tagName: tag, classes };
        // 纯空的文本元素高度为 0、看不见也点不到,给个占位字方便双击替换;容器类才真的留空
        if (TEXT_TAGS.indexOf(tag) > -1) def.content = t('element.new', { name: baseTextName(tag) });
        const at = (typeof sel.index === 'function' ? sel.index() : 0) + 1;
        const added = parent.append(def, { at })[0];
        if (added) {
          // 给个中文名,图层树和历史里显示"标题/文本/容器"而不是"H1/DIV"
          added.set('custom-name', TEXT_TAGS.indexOf(tag) > -1 ? baseTextName(tag) : (sel.get('custom-name') || t('element.container')));
          editor.select(added);
          const el = added.getEl && added.getEl();
          if (el && el.scrollIntoView) el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        }
      },
    });

    // 选中任一元素时,把这个按钮插到工具栏"同级复制"的后面(只插一次)
    ed.on('component:selected', (comp) => {
      if (!comp || comp === ed.getWrapper()) return;
      if (window.ClaySvgEditor.isEditable(comp)) return;
      const tb = comp.get('toolbar');
      if (!tb || !tb.length) return;
      if (tb.some((t) => t.command === 'clay:add-empty')) return;   // 已经有了
      const i = tb.findIndex((t) => t.command === 'tlb-clone');
      const btn = { label: window.icon('addblank', 16), command: 'clay:add-empty' };
      tb.splice(i > -1 ? i + 1 : tb.length, 0, btn);
      comp.set('toolbar', tb.slice());   // 换新数组引用,触发工具栏重渲染
    });
  }

  /* ── AI 修改 ─────────────────────────────
   * 选中元素 → 工具栏 ✨ → 描述修改 → 本地 agent 返回 JSON 补丁 → 一次撤销即可还原。
   * agent 列表只在启动时探测一次;商店版 / 未装任何 agent 时不显示按钮。
   * 可以多选(⇧ 点击)后一次描述改一组元素;每次提交是一个独立任务,互不等待,
   * 任务之间的元素可以重叠(先改 ABC、再改 BCD)。
   * 弹层只是“当前选中这组元素”的视图;任务状态在 aiState.jobs 里,画布上用一层覆盖框标出。 */
  const AI_MAX_ELEMENTS = 20;
  const AI_AGENT_KEY = 'clay.aiAgent';
  const aiState = {
    agents: null, loading: null, pop: null, comp: null,
    comps: [],                // 弹层当前对应的那组组件
    jobs: new Map(),          // requestId -> { comps, key, agentLabel, instruction, ed, docId }
    errors: new Map(),        // 组件集合 key -> 上一次失败的提示(重新打开弹层时还看得到)
    layer: null, raf: 0,
  };
  const aiHistoryLabels = new WeakMap();   // 撤销动作对象 -> 历史面板标签

  function loadAiAgents() {
    if (aiState.loading) return aiState.loading;
    if (!(window.clay && window.clay.aiAgents)) {
      aiState.agents = [];
      aiState.loading = Promise.resolve([]);
      return aiState.loading;
    }
    aiState.loading = window.clay.aiAgents().then((res) => {
      applyAiDetect(res);
      return aiState.agents;
    }).catch(() => { aiState.agents = []; return []; });
    return aiState.loading;
  }

  function applyAiDetect(res) {
    aiState.agents = res && res.supported ? (res.agents || []) : [];
    aiState.supported = !!(res && res.supported);
    aiState.cliSupported = !!(res && res.supported && res.cliSupported !== false);
    if (res && res.settings) aiState.settings = res.settings;
  }

  function aiAgentsAvailable() {
    return (aiState.agents || []).filter((a) => a.available);
  }

  /* getGroupedStack() 每次都生成新的普通对象,只能按 index 回查栈里的 Backbone 模型。 */
  function aiHistoryLabel(actions) {
    if (!editor) return '';
    const stack = editor.UndoManager.getStack();
    for (let i = actions.length - 1; i >= 0; i--) {
      const a = actions[i];
      const model = a && typeof a.index === 'number' ? stack.at(a.index) : null;
      const label = model && aiHistoryLabels.get(model);
      if (label) return label;
    }
    return '';
  }

  function aiTargets(ed) {
    const wrapper = ed.getWrapper();
    return ed.getSelectedAll().filter((c) => c && c !== wrapper && !window.ClaySvgEditor.isEditable(c));
  }

  function aiKey(comps) {
    return comps.map((c) => c.cid).sort().join(',');
  }

  function aiJobFor(comps) {
    const key = aiKey(comps);
    for (const job of aiState.jobs.values()) if (job.key === key) return job;
    return null;
  }

  function enableAiEdit(ed) {
    ed.Commands.add('clay:ai-edit', {
      run(editor) {
        const sel = aiTargets(editor);
        if (sel.length) openAiPopover(editor, sel);
      },
    });
    const addButton = (comp) => {
      if (!comp || comp === ed.getWrapper()) return;
      if (window.ClaySvgEditor.isEditable(comp)) return;
      if (!aiState.supported) return;   // 商店版 / Windows:不加按钮
      const tb = comp.get('toolbar');
      if (!tb || !tb.length) return;
      if (tb.some((x) => x.command === 'clay:ai-edit')) return;
      const i = tb.findIndex((x) => x.command === 'tlb-delete');
      tb.splice(i > -1 ? i : tb.length, 0, { label: window.icon('sparkle', 16), command: 'clay:ai-edit' });
      comp.set('toolbar', tb.slice());
    };
    ed.on('component:selected', addButton);
    ed.on('component:selected component:deselected component:toggled', scheduleSelectionLayer);
    // 探测是异步的(要问一次登录 shell):探测完成时已选中的元素补上按钮
    loadAiAgents().then(() => addButton(ed.getSelected()));
    // 选中别的元素时弹层收起;进行中的任务继续跑,画布上的覆盖框标着它。
    ed.on('component:deselected', () => closeAiPopover());
    ed.on('component:selected', () => { if (aiState.pop && !aiState.pop.hidden) closeAiPopover(); });
  }

  function ensureAiPopover() {
    if (aiState.pop) return aiState.pop;
    const pop = document.createElement('div');
    pop.id = 'ai-pop';
    pop.hidden = true;
    pop.innerHTML =
      '<div class="ai-head">' + window.icon('sparkle', 14) + '<span class="ai-title"></span>' +
        '<select class="ai-agent"></select>' +
        '<button class="ai-gear" type="button">' + window.icon('gear', 13) + '</button>' +
        '<button class="ai-x" type="button">' + window.icon('close', 12) + '</button></div>' +
      '<div class="ai-chips" hidden></div>' +
      '<textarea class="ai-input" rows="3"></textarea>' +
      '<div class="ai-msg" hidden></div>' +
      '<div class="ai-foot"><span class="ai-hint"></span>' +
        '<button class="ai-cancel" type="button" hidden></button>' +
        '<button class="ai-go" type="button"></button></div>';
    document.body.appendChild(pop);
    pop.querySelector('.ai-title').textContent = t('toolbarTip.ai');
    pop.querySelector('.ai-agent').title = t('ai.agent');
    pop.querySelector('.ai-input').placeholder = t('ai.placeholder');
    pop.querySelector('.ai-hint').textContent = t('ai.hint');
    pop.querySelector('.ai-go').textContent = t('ai.submit');
    pop.querySelector('.ai-cancel').textContent = t('ai.cancel');
    pop.querySelector('.ai-x').title = t('ai.close');
    pop.querySelector('.ai-x').onclick = () => closeAiPopover();
    pop.querySelector('.ai-gear').title = t('settings.ai.open');
    pop.querySelector('.ai-gear').onclick = () => { closeAiPopover(); openSettings('ai'); };
    pop.querySelector('.ai-cancel').onclick = () => cancelAiRun(aiState.comps);
    pop.querySelector('.ai-go').onclick = () => submitAiEdit();
    pop.querySelector('.ai-agent').onchange = (e) => {
      try { localStorage.setItem(AI_AGENT_KEY, e.target.value); } catch (err) { /* 无痕环境 */ }
    };
    pop.addEventListener('keydown', (e) => {
      e.stopPropagation();   // 不让 Delete/⌘Z 等快捷键落到画布上
      if (e.key === 'Escape') closeAiPopover();
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); submitAiEdit(); }
    });
    aiState.pop = pop;
    return pop;
  }

  function positionAiPopover() {
    const pop = aiState.pop;
    if (!pop || pop.hidden) return;
    const bar = document.querySelector('.gjs-toolbar');
    const frame = document.querySelector('.gjs-frame');
    const anchor = (bar && bar.offsetParent !== null ? bar : frame).getBoundingClientRect();
    const w = pop.offsetWidth;
    const h = pop.offsetHeight;
    const vw = document.documentElement.clientWidth;
    const vh = document.documentElement.clientHeight;
    let top = anchor.bottom + 8;
    if (top + h > vh - 8) top = Math.max(8, anchor.top - h - 8);
    const left = Math.max(8, Math.min(anchor.right - w, vw - w - 8));
    pop.style.top = top + 'px';
    pop.style.left = left + 'px';
  }

  async function openAiPopover(ed, comps) {
    const pop = ensureAiPopover();
    aiState.comps = comps;
    aiState.comp = comps[comps.length - 1];
    await loadAiAgents();
    const agents = aiAgentsAvailable();
    const select = pop.querySelector('.ai-agent');
    select.innerHTML = '';
    agents.forEach((a) => {
      const o = document.createElement('option');
      o.value = a.id;
      o.textContent = a.label;
      select.appendChild(o);
    });
    // 默认 agent:设置里的首选 → 上次用过的 → 列表第一个
    let saved = '';
    try { saved = localStorage.getItem(AI_AGENT_KEY) || ''; } catch (e) { /* ignore */ }
    const preferred = aiState.settings && aiState.settings.preferred;
    if (preferred && agents.some((a) => a.id === preferred)) select.value = preferred;
    else if (agents.some((a) => a.id === saved)) select.value = saved;
    select.hidden = agents.length < 1;
    pop.querySelector('.ai-input').disabled = !agents.length;
    pop.querySelector('.ai-go').disabled = !agents.length;
    pop.hidden = false;
    renderAiPopover();
    if (agents.length && !aiJobFor(comps)) pop.querySelector('.ai-input').focus();
  }

  /* 弹层按“当前元素有没有任务”重画:有任务就显示它的描述和进行中状态。 */
  function renderAiPopover() {
    const pop = aiState.pop;
    if (!pop || pop.hidden) return;
    const comps = aiState.comps;
    const key = aiKey(comps);
    const job = aiJobFor(comps);
    const input = pop.querySelector('.ai-input');
    pop.querySelector('.ai-title').textContent = comps.length > 1
      ? t('ai.titleMulti', { n: comps.length }) : t('toolbarTip.ai');
    // 多选时列出编号 ↔ 元素,和画布上的角标、发给 AI 的编号是同一套
    const chips = pop.querySelector('.ai-chips');
    chips.replaceChildren();
    chips.hidden = comps.length < 2;
    if (comps.length > 1) {
      comps.forEach((c, i) => {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'ai-chip';
        chip.innerHTML = '<b></b><span></span>';
        chip.querySelector('b').textContent = String(i + 1);
        chip.querySelector('span').textContent = compName(c);
        chip.onmouseenter = () => highlightSelectionNumber(i + 1, true);
        chip.onmouseleave = () => highlightSelectionNumber(i + 1, false);
        chips.appendChild(chip);
      });
      const tip = document.createElement('span');
      tip.className = 'ai-chips-tip';
      tip.textContent = t('ai.numberHint');
      chips.appendChild(tip);
    }
    if (!aiAgentsAvailable().length) {
      setAiBusy(false);
      setAiMessage(t('ai.noAgents'), true);
      return;
    }
    // 自定义输入框占位:多选时提示可以用编号指代
    input.placeholder = comps.length > 1 ? t('ai.placeholderMulti') : t('ai.placeholder');
    if (job) {
      input.value = job.instruction;
      setAiBusy(true, job.agentLabel);
    } else {
      if (pop.__clayShownFor !== key) input.value = '';
      setAiBusy(false);
      const err = comps.length > AI_MAX_ELEMENTS
        ? t('ai.err.too-many', { max: AI_MAX_ELEMENTS }) : aiState.errors.get(key);
      setAiMessage(err || '', !!err);
      pop.querySelector('.ai-go').disabled = comps.length > AI_MAX_ELEMENTS;
    }
    pop.__clayShownFor = key;
    positionAiPopover();
  }

  function closeAiPopover() {
    if (aiState.pop) aiState.pop.hidden = true;
    aiState.comp = null;
    aiState.comps = [];
  }

  function setAiMessage(text, isError) {
    const msg = aiState.pop && aiState.pop.querySelector('.ai-msg');
    if (!msg) return;
    msg.textContent = text || '';
    msg.hidden = !text;
    msg.classList.toggle('error', !!isError);
    positionAiPopover();
  }

  function setAiBusy(busy, agentLabel) {
    const pop = aiState.pop;
    if (!pop) return;
    pop.classList.toggle('busy', !!busy);
    pop.querySelector('.ai-input').readOnly = !!busy;
    pop.querySelector('.ai-agent').disabled = !!busy;
    pop.querySelector('.ai-go').hidden = !!busy;
    pop.querySelector('.ai-cancel').hidden = !busy;
    if (busy) setAiMessage(t('ai.running', { agent: agentLabel }), false);
  }

  function cancelAiRun(comps) {
    const job = comps && comps.length && aiJobFor(comps);
    if (!job) return;
    aiState.jobs.delete(job.requestId);
    if (window.clay && window.clay.aiCancel) window.clay.aiCancel(job.requestId).catch(() => {});
    renderAiBusyLayer();
    renderAiPopover();
  }

  /* 画布上给进行中的元素套一个虚线框 + “AI 修改中”标签。放在主文档里而不是 iframe 里,
   * 不碰画布 DOM,也就不可能被导出或被画布自愈冲掉;点标签回到那个元素。 */
  function renderAiBusyLayer() {
    if (!aiState.layer) {
      const layer = document.createElement('div');
      layer.id = 'ai-busy-layer';
      document.body.appendChild(layer);
      aiState.layer = layer;
    }
    const layer = aiState.layer;
    const frame = document.querySelector('.gjs-frame');
    const byComp = new Map();   // 同一个元素可能在几个任务里:只画一个框,标签带任务数
    aiState.jobs.forEach((job) => {
      if (job.ed !== editor || job.docId !== activeDocId) return;
      job.comps.forEach((comp) => {
        const el = comp.getEl && comp.getEl();
        if (!el || !el.isConnected) return;
        const hit = byComp.get(comp) || { el, jobs: [] };
        hit.jobs.push(job);
        byComp.set(comp, hit);
      });
    });
    const live = [...byComp.entries()];
    layer.hidden = !live.length || !frame;
    if (layer.hidden) { cancelAnimationFrame(aiState.raf); aiState.raf = 0; layer.replaceChildren(); return; }
    const fr = frame.getBoundingClientRect();
    Object.assign(layer.style, { left: fr.left + 'px', top: fr.top + 'px', width: fr.width + 'px', height: fr.height + 'px' });
    while (layer.children.length > live.length) layer.lastChild.remove();
    while (layer.children.length < live.length) {
      const box = document.createElement('div');
      box.className = 'ai-busy-box';
      const tag = document.createElement('button');
      tag.type = 'button';
      tag.className = 'ai-busy-tag';
      tag.innerHTML = window.icon('sparkle', 12) + '<span></span>';
      tag.onclick = () => { if (box.__clayJob && editor) editor.select(box.__clayJob.comps.filter((c) => c.parent())); };
      box.appendChild(tag);
      layer.appendChild(box);
    }
    live.forEach(([, hit], i) => {
      const box = layer.children[i];
      const r = hit.el.getBoundingClientRect();
      box.__clayJob = hit.jobs[hit.jobs.length - 1];
      Object.assign(box.style, { left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px' });
      box.querySelector('span').textContent = hit.jobs.length > 1 ? t('ai.badge') + ' ×' + hit.jobs.length : t('ai.badge');
    });
    // 画布会滚动、元素会被别的修改挤动:有任务时每帧跟一次位置。
    cancelAnimationFrame(aiState.raf);
    aiState.raf = requestAnimationFrame(() => { aiState.raf = 0; renderAiBusyLayer(); });
  }

  async function submitAiEdit() {
    const pop = aiState.pop;
    const ed = editor;
    const comps = aiState.comps.slice();
    if (!pop || !ed || !comps.length || aiJobFor(comps)) return;
    if (comps.length > AI_MAX_ELEMENTS) return;
    const instruction = pop.querySelector('.ai-input').value.trim();
    if (!instruction) return;
    const key = aiKey(comps);
    if (comps.some((c) => !c.getEl || !c.getEl())) { setAiMessage(t('ai.err.no-element'), true); return; }
    const agentId = pop.querySelector('.ai-agent').value;
    const agent = (aiState.agents || []).find((a) => a.id === agentId);
    const agentLabel = agent ? agent.label : agentId;
    if (agent && agent.kind === 'api' && !(await ensureApiConsent(agentId))) {
      setAiMessage(t('ai.consent.declined'), true);
      return;
    }
    if (aiJobFor(comps)) return;
    const ctxs = comps.map((c) => window.ClayAiEdit.buildContext(ed, c));
    if (ctxs.some((c) => !c)) { setAiMessage(t('ai.err.no-element'), true); return; }
    const prompt = window.ClayAiEdit.buildPrompt(ctxs, instruction, window.ClayI18n.getLocale());
    const requestId = 'ai-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    const job = { requestId, comps, key, agentLabel, instruction, ed, docId: activeDocId };
    aiState.jobs.set(requestId, job);
    aiState.errors.delete(key);
    renderAiPopover();
    renderAiBusyLayer();
    let res;
    try { res = await window.clay.aiRun(agentId, prompt, requestId); }
    catch (err) { res = { ok: false, error: 'generic', detail: String(err && err.message || err) }; }
    if (aiState.jobs.get(requestId) !== job) return;   // 已取消
    aiState.jobs.delete(requestId);
    renderAiBusyLayer();
    const showing = () => aiState.pop && !aiState.pop.hidden && aiKey(aiState.comps) === key;
    const finish = (text) => {
      // 弹层正开着这组元素:提示写进弹层;否则用 toast,并记下来,回到这组元素时还能看到。
      if (text) aiState.errors.set(key, text);
      if (showing()) renderAiPopover();
      else if (text) toast(text.split('\n')[0]);
    };
    const alive = (c) => c.getEl && c.getEl() && c.parent();
    // 等待期间切了页面、换了编辑器或元素都没了(包括被另一个 AI 修改整段替换):不再落到别处
    if (ed !== editor || job.docId !== activeDocId || !comps.some(alive)) {
      if (res && res.error === 'cancelled') return;
      toast(t('ai.err.gone', { element: compName(comps[0]) }));
      return;
    }
    if (!res || !res.ok) {
      const code = res && res.error;
      if (code === 'cancelled') return finish('');
      const errKey = 'ai.err.' + code;
      const known = ['not-installed', 'timeout', 'bad-output', 'agent-failed', 'prompt-too-large', 'auth', 'no-key', 'no-consent', 'no-endpoint', 'no-model'].indexOf(code) > -1;
      let text = known ? t(errKey, { agent: agentLabel }) : t('ai.err.generic', { error: (res && (res.detail || res.error)) || '' });
      if (res && res.detail && known) text += '\n' + res.detail;
      return finish(text);
    }
    const patch = window.ClayAiEdit.normalizePatch(res.patch, comps.length);
    if (!patch) return finish(t('ai.err.bad-output', { agent: agentLabel }));
    // 只改还在页面上的元素;已不在的那几项丢弃(比如被另一个任务整段替换掉)
    patch.edits = patch.edits.filter((e) => alive(comps[e.index]));
    if (!patch.edits.length) { toast(t('ai.err.gone', { element: compName(comps[0]) })); return; }
    const um = ed.UndoManager;
    const before = um.getStack().length;
    const selectedKey = aiKey(aiTargets(ed));
    let targets = comps;
    try {
      targets = window.ClayAiEdit.applyPatch(ed, comps, patch, (html) => window.ClayImporter.sanitizeCanvasMarkup(html));
    } catch (err) {
      return finish(t('ai.err.generic', { error: String(err && err.message || err) }));
    }
    const stack = um.getStack();
    const first = targets.find(Boolean) || comps[0];
    const label = patch.summary
      ? t('ai.historyLabel', { summary: patch.summary })
      : t('ai.historyFallback', { element: compName(first) });
    for (let i = before; i < stack.length; i++) aiHistoryLabels.set(stack.at(i), label);
    // 只在用户还停在这组元素上时跟着选中替换后的新元素,不抢用户正在看的别的元素。
    const next = targets.filter((c) => c && c.parent());
    if (selectedKey === key && aiKey(next) !== key && next.length) ed.select(next);
    if (activeDocId) healCanvas(ed, activeDocId);
    scheduleComputed();
    scheduleEditReconcile();
    if (aiState.pop && aiState.pop.__clayShownFor === key) aiState.pop.__clayShownFor = null;   // 下次打开是新的描述
    if (showing()) closeAiPopover();
    toast(t('ai.done', { summary: patch.summary || compName(first) }));
  }

  window.addEventListener('resize', positionAiPopover);

  /* ── 多选编号 ─────────────────────────────
   * GrapesJS 多选时只有最后一个元素带工具条,别的元素很难看出选中了。
   * 这里给每个选中元素画描边 + 编号角标(1、2、3…),顺序和发给 AI 的编号一致。
   * 和 AI 覆盖框一样放在主文档,不碰画布 DOM。 */
  const selLayer = { el: null, raf: 0 };
  function scheduleSelectionLayer() {
    if (selLayer.raf) return;
    selLayer.raf = requestAnimationFrame(() => { selLayer.raf = 0; renderSelectionLayer(); });
  }
  function selectionNumbers() {
    if (!editor || previewing || running) return [];
    const comps = aiTargets(editor);
    return comps.length > 1 ? comps : [];
  }
  function renderSelectionLayer() {
    if (!selLayer.el) {
      const layer = document.createElement('div');
      layer.id = 'sel-num-layer';
      document.body.appendChild(layer);
      selLayer.el = layer;
    }
    const layer = selLayer.el;
    const frame = document.querySelector('.gjs-frame');
    const comps = selectionNumbers();
    const live = comps.map((c, i) => ({ n: i + 1, el: c.getEl && c.getEl() })).filter((x) => x.el && x.el.isConnected);
    layer.hidden = !live.length || !frame;
    if (layer.hidden) {
      layer.replaceChildren();
      // 预览 / 运行中暂时不画,但多选还在:继续跟着,退出后自动恢复
      if (editor && (previewing || running) && aiTargets(editor).length > 1) scheduleSelectionLayer();
      return;
    }
    const fr = frame.getBoundingClientRect();
    Object.assign(layer.style, { left: fr.left + 'px', top: fr.top + 'px', width: fr.width + 'px', height: fr.height + 'px' });
    while (layer.children.length > live.length) layer.lastChild.remove();
    while (layer.children.length < live.length) {
      const box = document.createElement('div');
      box.className = 'sel-num-box';
      const tag = document.createElement('span');
      tag.className = 'sel-num-tag';
      box.appendChild(tag);
      layer.appendChild(box);
    }
    live.forEach((x, i) => {
      const box = layer.children[i];
      const r = x.el.getBoundingClientRect();
      Object.assign(box.style, { left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px' });
      box.dataset.n = String(x.n);
      box.classList.toggle('inside', r.top < 18);   // 贴着画布顶边时角标放进框内
      box.querySelector('.sel-num-tag').textContent = String(x.n);
    });
    // 画布会滚动、元素会被修改挤动:多选期间每帧跟一次位置
    scheduleSelectionLayer();
  }
  function highlightSelectionNumber(n, on) {
    if (!selLayer.el) return;
    const box = selLayer.el.querySelector('.sel-num-box[data-n="' + n + '"]');
    if (box) box.classList.toggle('hot', !!on);
  }

  /* ── 设置 ─────────────────────────────
   * 目前只有 AI 一节:本机 agent 的状态(已就绪 / 未登录 / 未安装 / 版本)、测试连接、
   * 首选 agent、超时、自定义可执行文件路径、重新检测。设置存在主进程 userData/ai-settings.json。 */
  const settingsState = { tests: new Map(), versions: new Map(), busy: false, autoTested: false, pane: '' };

  function aiStatusOf(agent) {
    const test = settingsState.tests.get(agent.id);
    if (!agent.available) return agent.kind === 'api'
      ? { key: 'missing', text: t(!agent.baseUrl ? 'settings.ai.status.notSet' : !agent.hasKey ? 'settings.ai.status.noKey' : 'settings.ai.status.noModel') }
      : { key: 'missing', text: t('settings.ai.status.missing') };
    if (agent.kind === 'api' && !agent.consent) return { key: 'installed', text: t('settings.ai.status.consent') };
    if (test && test.status === 'testing') return { key: 'testing', text: t('settings.ai.status.testing') };
    if (test && test.status === 'ready') return { key: 'ready', text: t('settings.ai.status.ready') };
    if (test && test.status === 'auth') return { key: 'auth', text: t('settings.ai.status.auth') };
    if (test && test.status === 'timeout') return { key: 'error', text: t('settings.ai.status.timeout') };
    if (test && test.status === 'error') return { key: 'error', text: t('settings.ai.status.error') };
    return { key: 'installed', text: t(agent.kind === 'api' ? 'settings.ai.status.keySet' : 'settings.ai.status.installed') };
  }

  const SETTINGS_PANES = ['general', 'ai', 'keys', 'about'];
  const REOPEN_SETTINGS_KEY = 'clay.reopenSettings';
  const SETTINGS_NAV_ICONS = { general: 'sliders', ai: 'sparkle', keys: 'keyboard', about: 'info' };

  /* 设置:左侧分栏。pane 不传就回到这次启动里上次看的那栏(默认“通用”)。 */
  async function openSettings(pane) {
    openModal('#settings-modal');
    showSettingsPane(SETTINGS_PANES.indexOf(pane) > -1 ? pane : (settingsState.pane || 'general'));
  }

  function showSettingsPane(pane) {
    settingsState.pane = pane;
    $$('#settings-modal .set-nav [data-pane]').forEach((b) => {
      const on = b.dataset.pane === pane;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', String(on));
      const ic = b.querySelector('.set-nav-ic');
      if (ic && !ic.firstChild) ic.innerHTML = window.icon(SETTINGS_NAV_ICONS[b.dataset.pane] || 'gear', 15);
      b.onclick = () => showSettingsPane(b.dataset.pane);
    });
    $$('#settings-modal .set-pane').forEach((p) => { p.hidden = p.dataset.pane !== pane; });
    const scroller = $('#settings-modal .set-panes');
    if (scroller) scroller.scrollTop = 0;
    if (pane === 'general') renderGeneralSettings();
    if (pane === 'keys') renderKeySettings();
    if (pane === 'about') renderAboutSettings();
    if (pane === 'ai') openAiSettings();
  }

  async function openAiSettings() {
    renderSettings();
    if (window.clay && window.clay.aiAgents) {
      await loadAiAgents();
      renderSettings();
      fillAiVersions();
      // 本次启动第一次打开 AI 设置:所有已安装的 agent 同时测一遍,每行结果先到先显示
      if (!settingsState.autoTested) { settingsState.autoTested = true; testAllAiAgents(); }
    }
  }

  /* ── 设置 › 通用 ── */
  function settingsSelect(id, label, options, value, onchange) {
    const row = document.createDocumentFragment();
    const l = document.createElement('label');
    l.htmlFor = id;
    l.textContent = label;
    const sel = document.createElement('select');
    sel.id = id;
    options.forEach(([v, text]) => {
      const o = document.createElement('option');
      o.value = v;
      o.textContent = text;
      sel.appendChild(o);
    });
    sel.value = value;
    sel.onchange = () => onchange(sel.value);
    row.append(l, sel);
    return row;
  }

  function renderGeneralSettings() {
    const mount = $('#settings-general');
    if (!mount) return;
    mount.replaceChildren();
    const grid = document.createElement('div');
    grid.className = 'set-grid';
    const I18N = window.ClayI18n;
    grid.appendChild(settingsSelect('set-locale', t('settings.general.language'),
      [['zh-CN', '中文'], ['en-US', 'English']], I18N.getLocale(), (v) => {
        // 换语言会整页重载:记一下,重载后把设置窗口原样打开
        try { sessionStorage.setItem(REOPEN_SETTINGS_KEY, 'general'); } catch (e) { /* ignore */ }
        I18N.setLocale(v);
      }));
    grid.appendChild(settingsSelect('set-theme', t('settings.general.theme'),
      [['dark', t('settings.general.themeDark')], ['light', t('settings.general.themeLight')], ['system', t('settings.general.themeSystem')]],
      themePref(), (v) => setThemePref(v)));
    const followLabel = document.createElement('span');
    followLabel.className = 'set-grid-label';
    followLabel.textContent = t('settings.general.followPage');
    const follow = document.createElement('label');
    follow.className = 'set-check';
    follow.innerHTML = '<input type="checkbox" id="set-follow-page"><span></span>';
    follow.querySelector('input').checked = followPageTheme();
    follow.querySelector('span').textContent = t('settings.general.followPageHint');
    follow.querySelector('input').onchange = (e) => {
      try { localStorage.setItem(FOLLOW_PAGE_KEY, e.target.checked ? '1' : '0'); } catch (err) { /* 无痕 */ }
      refreshTheme();
    };
    grid.append(followLabel, follow);
    mount.appendChild(grid);
    const note = document.createElement('p');
    note.className = 'set-note';
    note.textContent = t('settings.general.note');
    mount.appendChild(note);
  }

  /* ── 设置 › 快捷键(只读) ── */
  function renderKeySettings() {
    const mount = $('#settings-keys');
    if (!mount || mount.childElementCount) return;
    const mod = isWindows ? 'Ctrl+' : '⌘';
    const shift = isWindows ? 'Shift+' : '⇧';
    const groups = [
      ['settings.keys.file', [
        [mod + 'O', 'settings.keys.open'], [shift + mod + 'V', 'settings.keys.paste'],
        [mod + 'S', 'settings.keys.save'], [shift + mod + 'S', 'settings.keys.saveAs'],
        [mod + 'P', 'settings.keys.exportPdf'], [mod + 'E', 'settings.keys.copyCode'],
        [mod + ',', 'settings.keys.settings'],
      ]],
      ['settings.keys.edit', [
        [mod + 'Z', 'settings.keys.undo'], [shift + mod + 'Z', 'settings.keys.redo'],
        [mod + 'C', 'settings.keys.copyEl'], [mod + 'V', 'settings.keys.pasteEl'],
        [isWindows ? 'Delete' : '⌫', 'settings.keys.delete'],
        [(isWindows ? 'Shift / Ctrl' : '⇧ / ⌘') + ' + ' + t('settings.keys.click'), 'settings.keys.multi'],
        [mod + '↩', 'settings.keys.aiSubmit'], ['Esc', 'settings.keys.close'],
      ]],
      ['settings.keys.view', [
        [shift + mod + 'R', 'settings.keys.run'],
      ]],
    ];
    groups.forEach(([title, rows]) => {
      const h = document.createElement('div');
      h.className = 'set-row-head';
      h.textContent = t(title);
      mount.appendChild(h);
      const table = document.createElement('div');
      table.className = 'set-keys';
      rows.forEach(([keys, label]) => {
        const r = document.createElement('div');
        r.className = 'set-key-row';
        r.innerHTML = '<span></span><kbd></kbd>';
        r.firstChild.textContent = t(label);
        r.lastChild.textContent = keys;
        table.appendChild(r);
      });
      mount.appendChild(table);
    });
  }

  /* ── 设置 › 关于 ── */
  async function renderAboutSettings() {
    const mount = $('#settings-about');
    if (!mount) return;
    let info = null;
    try { info = window.clay && window.clay.appInfo ? await window.clay.appInfo() : null; } catch (e) { info = null; }
    mount.replaceChildren();
    const head = document.createElement('div');
    head.className = 'set-about-head';
    head.innerHTML = '<div class="set-about-name">Clay</div><div class="set-about-ver"></div>';
    head.querySelector('.set-about-ver').textContent = info
      ? t('settings.about.version', { version: info.version }) + ' · ' + t(info.store ? 'settings.about.store' : 'settings.about.direct')
      : t('settings.about.web');
    mount.appendChild(head);
    if (info) {
      const meta = document.createElement('p');
      meta.className = 'set-note set-about-meta';
      meta.textContent = [info.platform + ' ' + info.arch, 'Electron ' + info.electron, 'Chromium ' + info.chrome].join(' · ');
      mount.appendChild(meta);
    }
    const actions = document.createElement('div');
    actions.className = 'set-about-actions';
    const button = (key, onclick) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'btn btn-soft btn-sm';
      b.textContent = t(key);
      b.onclick = onclick;
      actions.appendChild(b);
      return b;
    };
    if (info && info.store) button('settings.about.privacy', () => window.clay.openInfoPage('privacy'));
    if (info) button('settings.about.notices', () => window.clay.openInfoPage('notices'));
    if (info) button('settings.about.contact', () => window.clay.openInfoPage('contact'));
    mount.appendChild(actions);
    const contact = document.createElement('p');
    contact.className = 'set-note set-about-contact';
    contact.textContent = t('settings.about.contactNote', { email: 'clay@aveera.site' });
    mount.appendChild(contact);
  }

  /* 版本号:每个 agent 单独、同时去问,谁先回来先显示。 */
  function fillAiVersions() {
    if (!(window.clay && window.clay.aiVersion)) return;
    aiAgentsAvailable().forEach((a) => {
      if (a.kind === 'api' || a.version || settingsState.versions.has(a.id)) return;
      window.clay.aiVersion(a.id).then((v) => {
        settingsState.versions.set(a.id, v || '');
        refreshAgentRow(a.id);
      }).catch(() => { settingsState.versions.set(a.id, ''); refreshAgentRow(a.id); });
    });
  }

  function testAllAiAgents(kind) {
    aiAgentsAvailable().forEach((a) => {
      if (kind === 'cli' && a.kind === 'api') return;
      if (a.kind === 'api' && !a.consent) return;   // 没同意前不往外发任何东西
      if ((settingsState.tests.get(a.id) || {}).status !== 'testing') testAiAgent(a.id);
    });
  }

  function renderSettings() {
    const mount = $('#settings-ai');
    if (!mount) return;
    mount.replaceChildren();
    if (!(window.clay && window.clay.aiAgents) || (aiState.agents && !aiState.supported)) {
      const p = document.createElement('p');
      p.className = 'set-note';
      p.textContent = t('settings.ai.unsupported');
      mount.appendChild(p);
      return;
    }
    if (!aiState.agents) {
      const p = document.createElement('p');
      p.className = 'set-note';
      p.textContent = t('settings.ai.detecting');
      mount.appendChild(p);
      return;
    }
    const settings = aiState.settings || { preferred: '', timeoutSec: 180, paths: {} };
    const available = aiAgentsAvailable();

    // 首选 agent + 超时
    const prefs = document.createElement('div');
    prefs.className = 'set-grid';
    prefs.innerHTML =
      '<label for="set-ai-preferred"></label><select id="set-ai-preferred"></select>' +
      '<label for="set-ai-timeout"></label><div class="set-inline"><input id="set-ai-timeout" type="number" min="30" max="600" step="10"><span></span></div>';
    prefs.children[0].textContent = t('settings.ai.preferred');
    prefs.children[2].textContent = t('settings.ai.timeout');
    prefs.querySelector('.set-inline span').textContent = t('settings.ai.seconds');
    const sel = prefs.querySelector('#set-ai-preferred');
    const auto = document.createElement('option');
    auto.value = '';
    auto.textContent = t('settings.ai.preferredAuto');
    sel.appendChild(auto);
    available.forEach((a) => {
      const o = document.createElement('option');
      o.value = a.id;
      o.textContent = a.label;
      sel.appendChild(o);
    });
    sel.value = available.some((a) => a.id === settings.preferred) ? settings.preferred : '';
    sel.onchange = () => saveAiSettings({ preferred: sel.value });
    const timeout = prefs.querySelector('#set-ai-timeout');
    timeout.value = String(settings.timeoutSec || 180);
    timeout.onchange = () => saveAiSettings({ timeoutSec: Number(timeout.value) });
    mount.appendChild(prefs);

    const cliAgents = (aiState.agents || []).filter((a) => a.kind !== 'api');
    const apiAgents = (aiState.agents || []).filter((a) => a.kind === 'api');

    // API 直连(商店版也能用)
    if (apiAgents.length) {
      const apiHead = document.createElement('div');
      apiHead.className = 'set-row-head';
      apiHead.innerHTML = '<span></span>';
      apiHead.querySelector('span').textContent = t('settings.ai.api');
      mount.appendChild(apiHead);
      const apiList = document.createElement('div');
      apiList.className = 'set-agents';
      apiAgents.forEach((a) => apiList.appendChild(buildAgentRow(a)));
      mount.appendChild(apiList);
      const apiNote = document.createElement('p');
      apiNote.className = 'set-note';
      apiNote.textContent = t('settings.ai.apiHow');
      mount.appendChild(apiNote);
    }

    if (!aiState.cliSupported) {
      const p = document.createElement('p');
      p.className = 'set-note';
      p.textContent = t('settings.ai.cliUnsupported');
      mount.appendChild(p);
      return;
    }

    // 本机 agent 列表
    const head = document.createElement('div');
    head.className = 'set-row-head';
    head.innerHTML = '<span></span><div class="set-head-actions"><button type="button" class="btn btn-soft btn-sm" id="set-ai-test-all"></button>' +
      '<button type="button" class="btn btn-soft btn-sm" id="set-ai-refresh"></button></div>';
    head.querySelector('span').textContent = t('settings.ai.agents');
    const testAll = head.querySelector('#set-ai-test-all');
    testAll.textContent = t('settings.ai.testAll');
    const cliAvailable = available.filter((a) => a.kind !== 'api');
    testAll.hidden = !cliAvailable.length;
    testAll.disabled = settingsState.busy || cliAvailable.some((x) => (settingsState.tests.get(x.id) || {}).status === 'testing');
    testAll.onclick = () => testAllAiAgents('cli');
    const refresh = head.querySelector('#set-ai-refresh');
    refresh.textContent = settingsState.busy ? t('settings.ai.refreshing') : t('settings.ai.refresh');
    refresh.disabled = settingsState.busy;
    refresh.onclick = () => refreshAiAgents();
    mount.appendChild(head);

    const list = document.createElement('div');
    list.className = 'set-agents';
    cliAgents.forEach((a) => list.appendChild(buildAgentRow(a)));
    mount.appendChild(list);

    const how = document.createElement('p');
    how.className = 'set-note';
    how.textContent = t('settings.ai.how');
    mount.appendChild(how);
  }

  /* API 直连那一行:任意 OpenAI 兼容接口。地址、模型存在设置里;Key 只写不读(主进程只回末四位)。
   * 换了接口地址(origin)主进程会删掉 Key 和同意,这里只负责提示。 */
  function buildApiRow(a) {
    const st = aiStatusOf(a);
    const test = settingsState.tests.get(a.id);
    const row = document.createElement('div');
    row.className = 'set-agent set-api';
    row.dataset.agent = a.id;
    row.innerHTML =
      '<div class="set-agent-main"><span class="set-dot"></span><b></b><span class="set-ver"></span>' +
        '<span class="set-status"></span></div>' +
      '<div class="set-api-fields">' +
        '<select class="set-preset"></select>' +
        '<input type="url" class="set-base" autocomplete="off" spellcheck="false"></div>' +
      '<div class="set-api-fields">' +
        '<input type="text" class="set-model" autocomplete="off" spellcheck="false" list="set-model-list">' +
        '<datalist id="set-model-list"></datalist>' +
        '<button type="button" class="btn btn-soft btn-sm set-list-models"></button></div>' +
      '<div class="set-api-fields">' +
        '<input type="password" class="set-key" autocomplete="off" spellcheck="false">' +
        '<button type="button" class="btn btn-soft btn-sm set-key-save"></button>' +
        '<button type="button" class="btn btn-soft btn-sm set-key-clear"></button></div>' +
      '<div class="set-agent-detail" hidden></div>' +
      '<div class="set-consent"><span></span><button type="button" class="set-link set-consent-toggle"></button></div>' +
      '<div class="set-agent-actions">' +
        '<button type="button" class="btn btn-soft btn-sm set-test"></button>' +
        '<button type="button" class="btn btn-soft btn-sm set-key-link"></button>' +
        '<button type="button" class="btn btn-soft btn-sm set-privacy-link"></button></div>';
    row.querySelector('.set-dot').className = 'set-dot ' + st.key;
    row.querySelector('b').textContent = t('settings.ai.apiTitle');
    row.querySelector('.set-ver').textContent = a.hasKey ? a.keyHint || '' : '';
    row.querySelector('.set-status').textContent = st.text;
    row.querySelector('.set-status').className = 'set-status ' + st.key;

    const preset = row.querySelector('.set-preset');
    preset.setAttribute('aria-label', t('settings.ai.preset'));
    [{ id: '', label: t('settings.ai.presetCustom') }].concat(a.presets || []).forEach((p) => {
      const o = document.createElement('option');
      o.value = p.id;
      o.textContent = p.label;
      preset.appendChild(o);
    });
    preset.value = a.preset || '';
    const base = row.querySelector('.set-base');
    base.placeholder = t('settings.ai.baseUrlPlaceholder');
    base.setAttribute('aria-label', t('settings.ai.baseUrl'));
    base.value = a.baseUrl || '';
    preset.onchange = () => {
      const p = (a.presets || []).find((x) => x.id === preset.value);
      if (!p) { base.focus(); return; }
      saveApiEndpoint(a, { baseUrl: p.baseUrl, model: p.model || '' });
    };
    base.onchange = () => saveApiEndpoint(a, { baseUrl: base.value });

    const model = row.querySelector('.set-model');
    model.placeholder = t('settings.ai.modelPlaceholder');
    model.setAttribute('aria-label', t('settings.ai.model'));
    model.value = a.model || '';
    model.disabled = !a.baseUrl;
    const list = row.querySelector('#set-model-list');
    (settingsState.models || []).forEach((m) => {
      const o = document.createElement('option');
      o.value = m;
      list.appendChild(o);
    });
    model.onchange = () => saveApiEndpoint(a, { model: model.value });
    const listBtn = row.querySelector('.set-list-models');
    listBtn.textContent = t('settings.ai.listModels');
    listBtn.hidden = !(a.hasKey && window.clay && window.clay.aiListModels);
    listBtn.onclick = () => listApiModels(a);

    const input = row.querySelector('.set-key');
    input.placeholder = a.hasKey ? t('settings.ai.keyReplace') : t('settings.ai.keyPlaceholder');
    input.setAttribute('aria-label', t('settings.ai.keyLabel', { agent: a.label }));
    input.disabled = !a.baseUrl;
    const save = row.querySelector('.set-key-save');
    save.textContent = t('settings.ai.keySave');
    save.disabled = true;
    input.oninput = () => { save.disabled = !input.value.trim(); };
    input.onkeydown = (e) => { if (e.key === 'Enter' && input.value.trim()) { e.preventDefault(); saveApiKey(a.id, input.value); } };
    save.onclick = () => saveApiKey(a.id, input.value);
    const clear = row.querySelector('.set-key-clear');
    clear.textContent = t('settings.ai.keyClear');
    clear.hidden = !a.hasKey;
    clear.onclick = () => saveApiKey(a.id, '');

    const detail = row.querySelector('.set-agent-detail');
    const hint = st.key === 'auth' ? t('settings.ai.keyAuthHint', { agent: a.label }) : aiShortDetail(test && test.detail);
    if (hint) { detail.hidden = false; detail.textContent = hint; }
    const testBtn = row.querySelector('.set-test');
    testBtn.textContent = t('settings.ai.test');
    testBtn.hidden = !a.available;
    testBtn.disabled = st.key === 'testing';
    testBtn.onclick = async () => { if (await ensureApiConsent(a.id)) testAiAgent(a.id); else renderSettings(); };
    const consent = row.querySelector('.set-consent');
    consent.hidden = !a.baseUrl;
    consent.querySelector('span').textContent = t(a.consent ? 'settings.ai.consentOn' : 'settings.ai.consentOff', { agent: a.label });
    const toggle = consent.querySelector('.set-consent-toggle');
    toggle.textContent = t(a.consent ? 'settings.ai.consentRevoke' : 'settings.ai.consentGive');
    toggle.onclick = async () => {
      if (a.consent) { await setApiConsent(a.id, false); toast(t('settings.ai.consentRevoked', { agent: a.label })); }
      else await ensureApiConsent(a.id);
      renderSettings();
    };
    const privacy = row.querySelector('.set-privacy-link');
    privacy.textContent = t('settings.ai.privacy', { agent: a.label });
    privacy.hidden = !(a.privacyUrl && a.preset && window.clay && window.clay.aiOpenKeyPage);
    privacy.onclick = () => window.clay.aiOpenKeyPage(a.preset, 'privacy');
    const link = row.querySelector('.set-key-link');
    link.textContent = t('settings.ai.keyGet');
    link.hidden = !(a.keyUrl && a.preset && window.clay && window.clay.aiOpenKeyPage);
    link.onclick = () => window.clay.aiOpenKeyPage(a.preset);
    return row;
  }

  function applyApiEntry(entry) {
    if (!entry) return;
    const list = aiState.agents || [];
    const i = list.findIndex((x) => x.id === entry.id);
    const clean = Object.assign({}, entry);
    delete clean.ok;
    if (i > -1) list[i] = Object.assign({}, list[i], clean);
    else list.push(clean);
  }

  /* 改接口地址 / 模型。换了服务器时主进程已删掉旧 Key 和同意,提示一下。 */
  async function saveApiEndpoint(a, api) {
    if (!(window.clay && window.clay.aiSettings)) return;
    let res = null;
    try { res = await window.clay.aiSettings({ api }); } catch (e) { res = null; }
    if (res && res.rejected && res.rejected.length) { toast(t('settings.ai.baseUrlBad')); renderSettings(); return; }
    if (res && res.settings) aiState.settings = res.settings;
    if (res && res.api) {
      if (a.hasKey && !res.api.hasKey) toast(t('settings.ai.endpointChanged'));
      if (res.api.baseUrl !== a.baseUrl) settingsState.models = [];
      applyApiEntry(res.api);
    }
    settingsState.tests.delete(a.id);
    renderSettings();
  }

  async function listApiModels(a) {
    if (!(window.clay && window.clay.aiListModels)) return;
    if (!(await ensureApiConsent(a.id))) { renderSettings(); return; }
    let res = null;
    try { res = await window.clay.aiListModels(); } catch (e) { res = null; }
    if (!res || !res.ok) {
      toast(t('settings.ai.modelsFailed') + (res && res.detail ? '：' + aiShortDetail(res.detail) : ''));
      return;
    }
    settingsState.models = res.models || [];
    renderSettings();
    toast(t('settings.ai.modelsFound', { n: settingsState.models.length }));
    const model = document.querySelector('#settings-ai .set-api .set-model');
    if (model && !model.value) model.focus();
  }

  /* 发给第三方 AI 前的明确同意(App Review 5.1.2(i)):首次用某家 API 前问一次,可在设置里撤回。 */
  async function ensureApiConsent(id) {
    const a = (aiState.agents || []).find((x) => x.id === id);
    if (!a || a.kind !== 'api' || a.consent) return true;
    const choice = await confirmBox({
      type: 'question',
      buttons: [t('ai.consent.cancel'), t('ai.consent.agree')],
      defaultId: 1,
      cancelId: 0,
      message: t('ai.consent.title', { agent: a.label }),
      detail: t('ai.consent.detail', { agent: a.label, host: a.host || '' }),
    });
    if (choice !== 1) return false;
    await setApiConsent(id, true);
    return true;
  }

  async function setApiConsent(id, on) {
    let res = null;
    try { res = await window.clay.aiSettings({ api: { consent: on } }); } catch (e) { res = null; }
    if (res && res.settings) aiState.settings = res.settings;
    if (res && res.api) applyApiEntry(res.api);
    if (!on) settingsState.tests.delete(id);
  }

  async function saveApiKey(id, key) {
    if (!(window.clay && window.clay.aiSetKey)) return;
    if (key && key.trim() && !(await ensureApiConsent(id))) { toast(t('ai.consent.declined')); return; }
    let res = null;
    try { res = await window.clay.aiSetKey(id, key); } catch (e) { res = null; }
    if (!res || !res.ok) {
      toast(t(res && res.error === 'bad-key' ? 'settings.ai.keyBad' : res && res.error === 'no-endpoint' ? 'settings.ai.keyNeedsUrl' : 'settings.ai.keyFailed'));
      return;
    }
    applyApiEntry(res);
    settingsState.tests.delete(id);
    renderSettings();
    if (res.hasKey && !res.available) {
      toast(t('settings.ai.keySavedNoModel'));
    } else if (res.available) {
      toast(t('settings.ai.keySaved', { agent: res.label }));
      testAiAgent(id);
      if (editor) {
        const sel = editor.getSelected();
        if (sel) editor.trigger('component:selected', sel);
      }
    } else {
      toast(t('settings.ai.keyCleared', { agent: res.label }));
    }
  }

  function buildAgentRow(a) {
    if (a.kind === 'api') return buildApiRow(a);
    const st = aiStatusOf(a);
    const test = settingsState.tests.get(a.id);
    const row = document.createElement('div');
    row.className = 'set-agent';
    row.dataset.agent = a.id;
    row.innerHTML =
      '<div class="set-agent-main"><span class="set-dot"></span><b></b><span class="set-ver"></span>' +
        '<span class="set-status"></span></div>' +
      '<div class="set-agent-path"></div>' +
      '<div class="set-agent-detail" hidden></div>' +
      '<div class="set-agent-actions">' +
        '<button type="button" class="btn btn-soft btn-sm set-test"></button>' +
        '<button type="button" class="btn btn-soft btn-sm set-pick"></button>' +
        '<button type="button" class="btn btn-soft btn-sm set-clear" hidden></button></div>';
    row.querySelector('.set-dot').className = 'set-dot ' + st.key;
    row.querySelector('b').textContent = a.label;
    const ver = a.version || settingsState.versions.get(a.id);
    row.querySelector('.set-ver').textContent = a.available ? (ver === undefined ? '…' : ver) : '';
    row.querySelector('.set-status').textContent = st.text;
    row.querySelector('.set-status').className = 'set-status ' + st.key;
    row.querySelector('.set-agent-path').textContent = a.path
      ? (a.custom ? t('settings.ai.customPath', { path: a.path }) : a.path)
      : t('settings.ai.notFound');
    row.querySelector('.set-agent-path').classList.toggle('none', !a.path);
    const detail = row.querySelector('.set-agent-detail');
    const hint = st.key === 'auth' ? t('settings.ai.authHint', { agent: a.label })
      : aiShortDetail(test && test.detail);
    if (hint) { detail.hidden = false; detail.textContent = hint; }
    const testBtn = row.querySelector('.set-test');
    testBtn.textContent = t('settings.ai.test');
    testBtn.hidden = !a.available;
    testBtn.disabled = st.key === 'testing';
    testBtn.onclick = () => testAiAgent(a.id);
    const pick = row.querySelector('.set-pick');
    pick.textContent = t('settings.ai.pick');
    pick.onclick = () => pickAiBinary(a.id);
    const clear = row.querySelector('.set-clear');
    clear.textContent = t('settings.ai.clearPath');
    clear.hidden = !a.custom;
    clear.onclick = () => saveAiSettings({ paths: { [a.id]: '' } }, true);
    return row;
  }

  function refreshAgentRow(id) {
    const old = document.querySelector('#settings-ai .set-agent[data-agent="' + id + '"]');
    const a = (aiState.agents || []).find((x) => x.id === id);
    if (old && a) old.replaceWith(buildAgentRow(a));
    const all = document.querySelector('#set-ai-test-all');
    if (all) all.disabled = aiAgentsAvailable().some((x) => (settingsState.tests.get(x.id) || {}).status === 'testing');
  }

  /* CLI 的报错常带整段 Node 调用栈:只留说明文字,去掉 "at ..." 行和通用前缀。 */
  function aiShortDetail(text) {
    if (!text) return '';
    const lines = String(text).split(/\r?\n/).map((l) => l.trim())
      .filter((l) => l && !/^at\s/.test(l) && !/^[{}\[\]]+,?$/.test(l));
    const msg = lines.join(' ').replace(/^An unexpected critical error occurred:\s*/i, '').replace(/^\w*Error:\s*/, '');
    return msg.length > 280 ? msg.slice(0, 280) + '…' : msg;
  }

  async function saveAiSettings(partial, redetect) {
    if (!(window.clay && window.clay.aiSettings)) return;
    let res = null;
    try { res = await window.clay.aiSettings(partial); } catch (e) { res = null; }
    if (res && res.settings) aiState.settings = res.settings;
    if (res && res.rejected && res.rejected.length) toast(t('settings.ai.badPath'));
    if (redetect) await refreshAiAgents();
    else renderSettings();
  }

  async function refreshAiAgents() {
    if (!(window.clay && window.clay.aiAgents) || settingsState.busy) return;
    settingsState.busy = true;
    renderSettings();
    // 路径查找通常只要几十毫秒:按钮至少保持“检测中…”一小会,再给一条结果提示,否则看起来像没反应
    const minShown = new Promise((r) => setTimeout(r, 600));
    try {
      const res = await window.clay.aiAgents(true);
      await minShown;
      applyAiDetect(res);
      aiState.loading = Promise.resolve(aiState.agents);
      settingsState.tests.clear();
      settingsState.versions.clear();
    } catch (e) { /* 保留旧结果 */ }
    settingsState.busy = false;
    renderSettings();
    fillAiVersions();
    testAllAiAgents();
    const found = aiAgentsAvailable().length;
    toast(found ? t('settings.ai.redetected', { n: found }) : t('settings.ai.redetectedNone'));
    if (editor) {
      const sel = editor.getSelected();
      if (sel) editor.trigger('component:selected', sel);   // 新装好的 agent:给当前元素补上 AI 按钮
    }
  }

  async function testAiAgent(id) {
    if (!(window.clay && window.clay.aiTest)) return;
    settingsState.tests.set(id, { status: 'testing' });
    refreshAgentRow(id);
    let res;
    try { res = await window.clay.aiTest(id); } catch (e) { res = { status: 'error', detail: String(e && e.message || e) }; }
    settingsState.tests.set(id, res || { status: 'error' });
    refreshAgentRow(id);
  }

  async function pickAiBinary(id) {
    if (!(window.clay && window.clay.aiPickBinary)) return;
    const p = await window.clay.aiPickBinary();
    if (p) await saveAiSettings({ paths: { [id]: p } }, true);
  }

  // 给占位文案起个贴切的词
  function baseTextName(tag) {
    if (/^h[1-6]$/.test(tag)) return t('element.heading');
    if (tag === 'a') return t('element.link');
    if (tag === 'button') return t('element.button');
    if (tag === 'li') return t('element.listItem');
    return t('element.text');
  }

  /* 自研吸附拖拽:按住元素直接拖动,紫色指示线提示落点,
   * 松手时通过 component.move() 换位(保持 DOM 结构干净,不产生绝对定位)。
   * 不用鼠标事件裸跑:指针捕获能保证快速拖出 iframe 边界后仍收得到松手。 */
  function enableDirectDrag(ed) {
    const bind = () => {
      const cdoc = ed.Canvas.getDocument();
      if (!cdoc || !cdoc.body || cdoc.__clayDragBound) return;
      cdoc.__clayDragBound = true;
      let start = null;   // 按下待判定
      let drag = null;    // 拖拽进行中 { comp, elMap, drop }
      let line = null;

      const ensureLine = () => {
        if (line && line.ownerDocument === cdoc) return line;
        line = cdoc.createElement('div');
        line.style.cssText =
          'position:fixed;z-index:99999;background:#7c5cff;border-radius:2px;' +
          'pointer-events:none;display:none;box-shadow:0 0 8px rgba(124,92,255,.9)';
        cdoc.body.appendChild(line);
        return line;
      };

      const mapEls = () => {
        const m = new Map();
        (function walk(c) {
          const el = c.getEl && c.getEl();
          if (el && el.nodeType === 1) m.set(el, c);
          if (c.components) c.components().forEach(walk);
        })(ed.getWrapper());
        return m;
      };

      const isDescendant = (comp, ancestor) => {
        let p = comp;
        while (p) { if (p === ancestor) return true; p = p.parent && p.parent(); }
        return false;
      };

      const compFromElement = (el, elMap) => {
        while (el && el !== cdoc.body && !elMap.has(el)) el = el.parentElement;
        return el && el !== cdoc.body ? elMap.get(el) : null;
      };

      const depthOf = (comp) => {
        let depth = 0;
        for (let p = comp; p && p.parent && p.parent(); p = p.parent()) depth++;
        return depth;
      };

      const classSig = (comp) => ((comp.getClasses && comp.getClasses()) || []).slice().sort().join(' ');

      const nearestDirectChild = (parent, source, x, y) => {
        if (!parent || !parent.components) return null;
        let nearest = null;
        let nearestDistance = Infinity;
        parent.components().forEach((candidate) => {
          if (candidate === source) return;
          const el = candidate.getEl && candidate.getEl();
          if (!el) return;
          const r = el.getBoundingClientRect();
          if (!r.width && !r.height) return;
          const dx = x < r.left ? r.left - x : (x > r.right ? x - r.right : 0);
          const dy = y < r.top ? r.top - y : (y > r.bottom ? y - r.bottom : 0);
          const distance = dx * dx + dy * dy;
          if (distance < nearestDistance) {
            nearest = candidate;
            nearestDistance = distance;
          }
        });
        return nearest;
      };

      // 鼠标压在卡片里的标题/图标上时,人的意图通常仍是给"卡片"换位,
      // 不是把整张卡片塞进那个标题的父容器。优先找当前父容器的直接兄弟;
      // 跨容器时再用 class/标签/树深度找最像的结构层。
      const chooseTarget = (hovered, source) => {
        const candidates = [];
        for (let c = hovered; c && c !== ed.getWrapper(); c = c.parent && c.parent()) {
          if (c === source || isDescendant(c, source)) return null;
          const parent = c.parent && c.parent();
          if (!parent) continue;
          let allowed = true;
          try { allowed = !!ed.Components.canMove(parent, source).result; }
          catch (e) { allowed = source.get('draggable') !== false && parent.get('droppable') !== false; }
          if (allowed) candidates.push(c);
        }
        if (!candidates.length) return null;
        const sameParent = candidates.find((c) => c.parent() === source.parent());
        if (sameParent) return sameParent;

        const sourceClass = classSig(source);
        const sourceTag = (source.get('tagName') || '').toLowerCase();
        if (sourceClass) {
          const sameClass = candidates.find((c) =>
            (c.get('tagName') || '').toLowerCase() === sourceTag && classSig(c) === sourceClass);
          if (sameClass) return sameClass;
        }
        const sameTag = candidates.filter((c) => (c.get('tagName') || '').toLowerCase() === sourceTag);
        if (sameTag.length) {
          const sourceDepth = depthOf(source);
          sameTag.sort((a, b) => Math.abs(depthOf(a) - sourceDepth) - Math.abs(depthOf(b) - sourceDepth));
          return sameTag[0];
        }
        return candidates[0];
      };

      const layoutOf = (parent, target) => {
        const pEl = parent && parent.getEl && parent.getEl();
        const targetEl = target && target.getEl && target.getEl();
        const cs = pEl && cdoc.defaultView.getComputedStyle(pEl);
        const display = cs ? cs.display : '';
        const flexDir = cs ? cs.flexDirection || '' : '';
        let horizontal = false;
        let reverse = false;

        if (display === 'flex' || display === 'inline-flex') {
          horizontal = /^row/.test(flexDir);
          reverse = /-reverse$/.test(flexDir);
        } else if (pEl && targetEl) {
          // grid 不一定是横排:手机断点常会变成单列。用真实兄弟几何关系判定,
          // 同时兼容 inline-block/float 这类 display 本身看不出横排的旧页面。
          const tr = targetEl.getBoundingClientRect();
          const siblings = parent.components ? parent.components() : [];
          horizontal = siblings.some((c) => {
            if (c === target) return false;
            const el = c.getEl && c.getEl();
            if (!el) return false;
            const r = el.getBoundingClientRect();
            const overlap = Math.min(tr.bottom, r.bottom) - Math.max(tr.top, r.top);
            return overlap > Math.min(tr.height, r.height) * 0.45;
          });
        }
        if (horizontal && cs && cs.direction === 'rtl') reverse = !reverse;
        return { horizontal, reverse };
      };

      // 找落点:用 elementsFromPoint 重新命中指针下的真实元素。拖拽时已做 pointer
      // capture,e.target 会始终是按下的旧元素,再用它就会永远算错落点。
      const resolveDrop = (e) => {
        if (e.clientX < 0 || e.clientY < 0
          || e.clientX > cdoc.documentElement.clientWidth || e.clientY > cdoc.documentElement.clientHeight) {
          return undefined; // 指针捕获后出了 iframe:保留最后一个有效落点
        }
        const sr = drag.sourceRect;
        if (sr && e.clientX >= sr.left && e.clientX <= sr.right
          && e.clientY >= sr.top && e.clientY <= sr.bottom) return null;

        const currentParent = drag.comp.parent();
        const currentParentEl = currentParent && currentParent.getEl && currentParent.getEl();
        const pr = currentParentEl && currentParentEl.getBoundingClientRect();
        const insideCurrentParent = pr && e.clientX >= pr.left && e.clientX <= pr.right
          && e.clientY >= pr.top && e.clientY <= pr.bottom;

        let target = insideCurrentParent
          ? nearestDirectChild(currentParent, drag.comp, e.clientX, e.clientY)
          : null;
        if (!target) {
          let hovered = null;
          const stack = cdoc.elementsFromPoint ? cdoc.elementsFromPoint(e.clientX, e.clientY) : [e.target];
          for (let i = 0; i < stack.length && !hovered; i++) hovered = compFromElement(stack[i], drag.elMap);
          if (!hovered) return null;
          target = chooseTarget(hovered, drag.comp);
        }
        if (!target) return null;
        const parent = target.parent();
        const el = target.getEl && target.getEl();
        if (!parent || !el) return null;
        const rect = el.getBoundingClientRect();
        const layout = layoutOf(parent, target);
        const visualAfter = layout.horizontal
          ? e.clientX > rect.left + rect.width / 2
          : e.clientY > rect.top + rect.height / 2;
        const after = layout.reverse ? !visualAfter : visualAfter;
        const at = parent.components().indexOf(target) + (after ? 1 : 0);
        const currentIndex = currentParent && currentParent.components().indexOf(drag.comp);
        const finalIndex = currentParent === parent && currentIndex < at ? at - 1 : at;
        if (currentParent === parent && finalIndex === currentIndex) return null; // 别显示“移了但没动”的假落点
        return { target, parent, at, after, visualAfter, rect, horizontal: layout.horizontal };
      };

      const drawLine = (drop) => {
        const l = ensureLine();
        if (!drop) { l.style.display = 'none'; return; }
        const { rect, visualAfter, horizontal } = drop;
        l.style.display = 'block';
        if (horizontal) {
          l.style.width = '3px';
          l.style.height = rect.height + 'px';
          l.style.top = rect.y + 'px';
          l.style.left = (visualAfter ? rect.x + rect.width : rect.x) - 1.5 + 'px';
        } else {
          l.style.height = '3px';
          l.style.width = rect.width + 'px';
          l.style.left = rect.x + 'px';
          l.style.top = (visualAfter ? rect.y + rect.height : rect.y) - 1.5 + 'px';
        }
      };

      const endDrag = (commit) => {
        const active = drag;
        if (active && commit && active.drop) {
          active.comp.move(active.drop.parent, { at: active.drop.at }); // at 采用移动前的原始索引语义
          toast(t('status.moved', { name: active.comp.getName() }));
        }
        drawLine(null);
        if (active) {
          cdoc.body.style.userSelect = active.bodyUserSelect;
          if (active.sourceEl) active.sourceEl.style.pointerEvents = active.sourcePointerEvents;
        }
        const captureEl = (active && active.captureEl) || (start && start.captureEl);
        const pointerId = (active && active.pointerId) ?? (start && start.pointerId);
        if (captureEl && pointerId !== null && pointerId !== undefined
          && captureEl.hasPointerCapture && captureEl.hasPointerCapture(pointerId)) {
          try { captureEl.releasePointerCapture(pointerId); } catch (e) { /* 已自动释放 */ }
        }
        drag = null;
        start = null;
        dbg.dragOn = false;
      };

      const dbg = (window.__clayDragDbg = { down: '-', move: 0, dragOn: false });
      cdoc.addEventListener('pointerdown', (e) => {
        if (drag || start) endDrag(false);
        if (e.button !== 0 || e.isPrimary === false) return (dbg.down = 'button');
        const rawTarget = e.target;
        const targetEl = rawTarget && (rawTarget.nodeType === 1 ? rawTarget : rawTarget.parentElement);
        if (!targetEl) return (dbg.down = 'outside');
        if (targetEl.ownerSVGElement) return (dbg.down = 'svg');
        const editing = targetEl.closest && targetEl.closest('[contenteditable="true"]');
        if (editing) return (dbg.down = 'rte');
        // ⌘ 点击加选/减选、⇧ 点击连选:交给 GrapesJS 自己处理,不在这里换选中、也不启动拖拽。
        if (e.shiftKey || e.metaKey || e.ctrlKey) return (dbg.down = 'multi');

        const elMap = mapEls();
        const clicked = compFromElement(targetEl, elMap);
        const selected = ed.getSelected();
        const selectedEl = selected && selected.getEl && selected.getEl();
        // 已选卡片内按到文字仍拖整卡;直接拖未选元素也能一次启动,不再必须先点一下。
        const comp = selected && selected !== ed.getWrapper() && selectedEl && selectedEl.contains(targetEl)
          ? selected : clicked;
        if (!comp || comp === ed.getWrapper() || comp.get('draggable') === false) return (dbg.down = 'no-source');
        const sourceEl = comp.getEl && comp.getEl();
        if (!sourceEl) return (dbg.down = 'outside');
        if (comp !== selected) ed.select(comp);

        const captureEl = targetEl;
        try { captureEl.setPointerCapture(e.pointerId); } catch (err) { /* 旧引擎仍可在 iframe 内拖 */ }
        start = { x: e.clientX, y: e.clientY, comp, sourceEl, captureEl, pointerId: e.pointerId };
        dbg.down = 'armed';
      });

      cdoc.addEventListener('pointermove', (e) => {
        dbg.move++;
        if ((start && e.pointerId !== start.pointerId) || (drag && e.pointerId !== drag.pointerId)) return;
        if (start && !drag) {
          if (Math.abs(e.clientX - start.x) + Math.abs(e.clientY - start.y) > 8) {
            const sr = start.sourceEl.getBoundingClientRect();
            drag = {
              comp: start.comp, sourceEl: start.sourceEl, sourceRect: sr, elMap: mapEls(), drop: null,
              captureEl: start.captureEl, pointerId: start.pointerId,
              bodyUserSelect: cdoc.body.style.userSelect,
              sourcePointerEvents: start.sourceEl.style.pointerEvents,
            };
            cdoc.body.style.userSelect = 'none';
            start.sourceEl.style.pointerEvents = 'none';
            start = null;
            dbg.dragOn = true;
          }
        }
        if (!drag) return;
        e.preventDefault();
        const next = resolveDrop(e);
        if (next !== undefined) drag.drop = next;
        drawLine(drag.drop);
      });

      cdoc.addEventListener('pointerup', (e) => {
        if (drag && e.pointerId === drag.pointerId) {
          const next = resolveDrop(e);
          if (next !== undefined) drag.drop = next;
          endDrag(true);
        } else if (start && e.pointerId === start.pointerId) {
          endDrag(false);
        }
      });
      cdoc.addEventListener('pointercancel', () => endDrag(false));
      cdoc.addEventListener('lostpointercapture', () => { if (drag || start) endDrag(false); });
      cdoc.addEventListener('keydown', (e) => { if (e.key === 'Escape') endDrag(false); });
      cdoc.defaultView.addEventListener('blur', () => endDrag(false));
    };
    ed.on('load', bind);
    ed.on('canvas:frame:load:body', bind);
    bind(); // load 事件可能已经错过,立即尝试
    // 兜底轮询:画布 iframe 就绪时机不可靠,绑上即停
    const timer = setInterval(() => {
      bind();
      const d = ed.Canvas.getDocument();
      if (d && d.__clayDragBound) clearInterval(timer);
    }, 200);
    setTimeout(() => clearInterval(timer), 15000);
    ed.on('destroy', () => clearInterval(timer));
  }

  /* 双击图片 → 选本地文件替换(接管默认的素材库弹窗)
   * 大图先压缩再嵌入:2MB 原图直接 base64 会把 HTML 撑到 2.7MB */
  function compressImage(file, cb) {
    // 动图(GIF)和矢量图(SVG)过 canvas 会变成静态位图/丢失透明底,SVG 没有固有尺寸时
    // 甚至会得到 0×0 画布;这两类原样嵌入,不做重编码。
    if (file.type === 'image/gif' || file.type === 'image/svg+xml') {
      const raw = new FileReader();
      raw.onload = () => cb(raw.result, false);
      raw.onerror = () => toast(t('status.imageReadFailed'));
      raw.readAsDataURL(file);
      return;
    }
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      const MAX = 1600;
      const scale = Math.min(1, MAX / Math.max(img.width, img.height));
      const needResize = scale < 1;
      const needRecode = file.size > 250 * 1024;
      if (!needResize && !needRecode) {
        const r = new FileReader();
        r.onload = () => cb(r.result, false);
        r.readAsDataURL(file);
        return;
      }
      const cv = document.createElement('canvas');
      cv.width = Math.round(img.width * scale);
      cv.height = Math.round(img.height * scale);
      cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
      // PNG/WebP 可能带透明,保持原格式(转 JPEG 会把透明底变黑);其余转 JPEG 压质量
      const outType = file.type === 'image/png' || file.type === 'image/webp' ? file.type : 'image/jpeg';
      cb(cv.toDataURL(outType, 0.85), true);
    };
    img.onerror = () => { URL.revokeObjectURL(url); toast(t('status.imageReadFailed')); };
    img.src = url;
  }

  function enableImageReplace(ed) {
    ed.Commands.add('open-assets', {
      run(_ed, _sender, opts) {
        const target = opts && opts.target;
        if (!target || target.get('type') !== 'image') return;
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = 'image/*';
        input.onchange = () => {
          const file = input.files[0];
          if (!file) return;
          compressImage(file, (dataUrl, compressed) => {
            target.set('src', dataUrl);
            toast(t(compressed ? 'status.imageReplacedCompressed' : 'status.imageReplaced'));
          });
        };
        input.click();
      },
    });
  }

  /* ── 选中状态与"应用到同款" ───────────────── */
  function classSig(comp) {
    return ((comp.getAttributes().class || '') + '').trim();
  }

  function findSimilar(comp) {
    const sig = classSig(comp);
    const tag = comp.get('tagName');
    if (!sig || sig.length < 16) return [];
    const all = [];
    (function walk(c) {
      if (c !== comp && c.get('tagName') === tag && classSig(c) === sig) all.push(c);
      if (c.components) c.components().forEach(walk);
    })(editor.getWrapper());
    return all;
  }

  function refreshSelectionUI() {
    const sel = editor && editor.getSelected();
    const nameEl = $('#selection-name');
    const parentBtn = $('#btn-select-parent');
    const similarBar = $('#apply-similar-bar');
    const hint = $('#style-hint');
    if (!sel || sel === editor.getWrapper()) {
      nameEl.textContent = t('selection.none');
      nameEl.classList.add('muted');
      parentBtn.hidden = true;
      similarBar.hidden = true;
      hint.style.display = '';
      $('#style-mount').style.display = 'none'; // 没选中时不露出空字段
      return;
    }
    nameEl.textContent = sel.getName();
    nameEl.classList.remove('muted');
    parentBtn.hidden = !sel.parent();
    hint.style.display = 'none';
    $('#style-mount').style.display = window.ClaySvgEditor.isEditable(sel) ? 'none' : '';
    const similar = findSimilar(sel);
    if (similar.length) {
      $('#btn-apply-similar').textContent = t('selection.applySimilar', { count: similar.length });
      similarBar.hidden = false;
    } else {
      similarBar.hidden = true;
    }
  }

  /* ── 计算样式回显:面板显示元素的真实渲染值 ──
   * GrapesJS 只显示编辑器写过的规则;元素从类/样式表继承的实际值读不到。
   * 这里读 getComputedStyle,灰字占位回显到每个输入框,并更新信息卡。 */
  function rgb2hex(v) {
    const m = v && v.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/);
    if (!m) return v || '';
    if (m[4] !== undefined && parseFloat(m[4]) === 0) return t('style.transparent');
    const hex = '#' + [1, 2, 3].map((i) => (+m[i]).toString(16).padStart(2, '0')).join('');
    return m[4] !== undefined && parseFloat(m[4]) < 1
      ? hex + ' ' + Math.round(parseFloat(m[4]) * 100) + '%' : hex;
  }

  function computedMap(el) {
    const cs = el.ownerDocument.defaultView.getComputedStyle(el);
    const none = (v, n) => (v === n ? '' : v);
    const m = {
      'font-size': cs.fontSize,
      'font-weight': cs.fontWeight,
      'color': rgb2hex(cs.color),
      'text-align': cs.textAlign,
      'line-height': none(cs.lineHeight, 'normal'),
      'letter-spacing': none(cs.letterSpacing, 'normal'),
      'background-color': rgb2hex(cs.backgroundColor),
      'background-image': none(cs.backgroundImage, 'none'),
      'border-radius': cs.borderRadius,
      'border': cs.borderTopWidth === '0px' ? '' :
        cs.borderTopWidth + ' ' + cs.borderTopStyle + ' ' + rgb2hex(cs.borderTopColor),
      'box-shadow': none(cs.boxShadow, 'none'),
      'margin': [cs.marginTop, cs.marginRight, cs.marginBottom, cs.marginLeft].join(' '),
      'padding': [cs.paddingTop, cs.paddingRight, cs.paddingBottom, cs.paddingLeft].join(' '),
      'width': cs.width, 'height': cs.height,
      'max-width': none(cs.maxWidth, 'none'), 'min-height': cs.minHeight,
      'display': cs.display,
      'flex-direction': cs.flexDirection,
      'justify-content': cs.justifyContent,
      'align-items': cs.alignItems,
      'gap': none(cs.gap, 'normal'),
      'flex-wrap': cs.flexWrap,
      'opacity': cs.opacity,
      // 复合控件的分格子属性
      'border-width': cs.borderTopWidth, 'border-style': cs.borderTopStyle,
      'border-color': rgb2hex(cs.borderTopColor),
    };
    ['margin', 'padding'].forEach((p) => ['Top', 'Right', 'Bottom', 'Left'].forEach((s) => {
      m[p + '-' + s.toLowerCase()] = cs[p + s];
    }));
    [['top-left', 'TopLeft'], ['top-right', 'TopRight'],
     ['bottom-left', 'BottomLeft'], ['bottom-right', 'BottomRight']].forEach(([k, j]) => {
      m['border-' + k + '-radius'] = cs['border' + j + 'Radius'];
    });
    return m;
  }

  function setSwatch(swId, txtId, val) {
    const sw = $(swId), txt = $(txtId);
    txt.textContent = val || '—';
    sw.style.background = (!val || val === t('style.transparent')) ? 'transparent' : val.split(' ')[0];
  }

  /* 输入即生效:GrapesJS 默认只在失焦时提交(回车都不认),对非技术用户很不直观。
   * 这里补上"回车提交"和"停止输入 350ms 后实时预览",并在面板重建后找回焦点与光标。 */
  function enableLiveStyleInput() {
    const mount = $('#style-mount');
    let timer = null;

    const commit = (inp) => {
      const propEl = inp.closest('[class*="gjs-sm-property__"]');
      const propCls = propEl && [...propEl.classList].find((c) => c.indexOf('gjs-sm-property__') === 0);
      const caret = inp.selectionStart;
      inp.dispatchEvent(new Event('change', { bubbles: true }));
      // 面板可能被重建,把焦点和光标放回同一个属性的输入框
      setTimeout(() => {
        if (document.activeElement && document.activeElement.tagName === 'INPUT') return;
        const back = propCls && $('.' + propCls + ' input');
        if (!back) return;
        back.focus();
        try { back.setSelectionRange(caret, caret); } catch (e) { /* 非文本框忽略 */ }
      }, 0);
    };

    mount.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || e.target.tagName !== 'INPUT') return;
      clearTimeout(timer);
      commit(e.target);
    });

    mount.addEventListener('input', (e) => {
      const inp = e.target;
      if (inp.tagName !== 'INPUT') return;
      if (inp.type !== 'text' && inp.type !== 'number') return;
      clearTimeout(timer);
      timer = setTimeout(() => commit(inp), 350);
    });
  }

  let sizeObserver = null;
  let observedEl = null;
  function watchSelectedSize(el) {
    if (observedEl === el) return;
    if (sizeObserver) { sizeObserver.disconnect(); sizeObserver = null; }
    observedEl = el;
    if (!el) return;
    const W = el.ownerDocument.defaultView;
    if (!W || !W.ResizeObserver) return;
    // 布局稳定(Tailwind JIT/图片加载)后自动刷新回显
    sizeObserver = new W.ResizeObserver(() => injectComputed());
    sizeObserver.observe(el);
  }

  function injectComputed() {
    if (!editor) return;
    const sel = editor.getSelected();
    const info = $('#el-info');
    if (window.ClaySvgEditor.isEditable(sel)) {
      info.hidden = true;
      watchSelectedSize(null);
      return;
    }
    if (!sel || sel === editor.getWrapper() || !sel.getEl()) {
      info.hidden = true;
      watchSelectedSize(null);
      return;
    }
    const el = sel.getEl();
    watchSelectedSize(el);
    const map = computedMap(el);
    // 1) 每个属性输入框的灰字占位
    $$('#style-mount [class*="gjs-sm-property__"]').forEach((propEl) => {
      const cls = [...propEl.classList].find((c) => c.indexOf('gjs-sm-property__') === 0);
      const prop = cls && cls.slice('gjs-sm-property__'.length);
      const val = map[prop];
      if (val === undefined) return;
      propEl.querySelectorAll('input').forEach((inp) => {
        if (inp.type === 'text' && !inp.value) inp.placeholder = val || '—';
      });
      // 只回显"取值下拉框";整数属性旁边的单位下拉框不能碰
      const select = propEl.querySelector('.gjs-field-select select');
      if (select && !select.classList.contains('gjs-input-unit')) {
        const defOpt = [...select.options].find((o) => !o.value);
        if (defOpt) defOpt.textContent = val ? t('style.default') + ' · ' + val : t('style.default');
      }
    });
    // 2) 信息卡
    const r = el.getBoundingClientRect();
    $('#info-size').textContent = Math.round(r.width) + ' × ' + Math.round(r.height) + ' px';
    $('#info-font').textContent = map['font-size'] + ' / ' + map['font-weight'];
    setSwatch('#info-color-sw', '#info-color', map['color']);
    if (map['background-color'] === t('style.transparent') && map['background-image']) {
      $('#info-bg').textContent = map['background-image'].indexOf('gradient') > -1 ? t('style.gradient') : t('style.image');
      $('#info-bg-sw').style.background = map['background-image'];
    } else {
      setSwatch('#info-bg-sw', '#info-bg', map['background-color']);
    }
    $('#info-radius').textContent = map['border-radius'] === '0px' ? t('style.none') : map['border-radius'];
    info.hidden = false;
  }

  let computedTimers = [];
  function scheduleComputed() {
    computedTimers.forEach(clearTimeout);
    // 面板重渲染是异步的,且导入初期 Tailwind JIT 尚未完成布局,分三拍注入
    computedTimers = [60, 300, 1200].map((t) => setTimeout(injectComputed, t));
  }

  /* ── 多文档管理 ──────────────────────────── */
  function snapshotActive() {
    if (!activeDocId || !editor) return;
    const d = docs.find((x) => x.id === activeDocId);
    if (d) d.data = editor.getProjectData();
  }

  function updateWindowsChrome() {
    if (!isWindows) return;
    const active = docs.find((doc) => doc.id === activeDocId);
    const title = active ? active.name : t('window.home');
    const label = $('#window-document');
    label.textContent = title;
    label.title = title;
    const status = $('#window-status');
    status.textContent = t(pdfExportPending ? 'status.pdfGenerating' : editorLoading ? 'window.loading'
      : !active ? 'window.local' : active.dirty ? 'window.unsaved' : active.sourcePath ? 'window.saved' : 'window.draft');
    status.dataset.dirty = String(!!(active && active.dirty));
    document.title = active ? (active.dirty ? '● ' : '') + active.name + ' — Clay' : 'Clay';
    const available = !!(active && editor);
    $$('#device-seg button, #btn-undo, #btn-redo, #btn-preview, #btn-run, #btn-save').forEach((button) => { button.disabled = !available; });
    const pdfButton = $('#btn-export-pdf');
    pdfButton.disabled = !available || pdfExportPending;
    pdfButton.setAttribute('aria-busy', String(pdfExportPending));
  }

  function wireWindowsChrome() {
    if (!isWindows) return;
    const menuButton = $('#btn-app-menu');
    menuButton.onclick = async () => {
      if (menuButton.getAttribute('aria-expanded') === 'true') return;
      const bounds = menuButton.getBoundingClientRect();
      menuButton.setAttribute('aria-expanded', 'true');
      try { await window.clay.showAppMenu({ x: bounds.left, y: bounds.bottom + 4 }); }
      finally { menuButton.setAttribute('aria-expanded', 'false'); }
    };
    window.clay.onActivateMenu(() => menuButton.click());
    window.clay.onWindowFullscreen((fullscreen) => {
      document.documentElement.classList.toggle('window-fullscreen', fullscreen);
    });
    updateWindowsChrome();
  }

  function renderTabs() {
    const list = $('#tabs-list');
    list.innerHTML = '';
    docs.forEach((d) => {
      const tab = document.createElement('button');
      tab.className = 'doc-tab' + (d.id === activeDocId ? ' active' : '');
      tab.title = d.name + (d.externalConflict ? ' — ' + t('tab.conflict') : '');
      tab.dataset.id = d.id;
      tab.innerHTML = window.icon('file', 13) +
        '<span class="dt-name"></span>' +
        (d.dirty ? '<span class="dt-dot" title="' + t('tab.dirty') + '"></span>' : '') +
        '<span class="dt-close" title="' + t('tab.close') + '">' + window.icon('close', 11) + '</span>';
      tab.querySelector('.dt-name').textContent = d.name;
      tab.onclick = (e) => {
        if (tab.dataset.dragged === '1') { tab.dataset.dragged = ''; return; }  // 拖完别顺手触发点击
        if (e.target.closest('.dt-close')) { closeDoc(d.id); return; }
        activateDoc(d.id);
      };
      tab.addEventListener('mousedown', (e) => startTabDrag(e, tab));
      list.appendChild(tab);
    });
    $('#doctabs').hidden = docs.length === 0;
    // 工具栏保存按钮上的小圆点跟标签页同步
    const act = docs.find((x) => x.id === activeDocId);
    const sd = $('#save-dot');
    if (sd) sd.hidden = !(act && act.dirty);
    updateWindowsChrome();
  }

  /* 脏标记 = 「有没保存到文件里的修改」,和 Word 的语义一致。
   * 工作区自动存盘只保证关掉 Clay 不丢活儿,不等于用户的 .html 文件已更新。
   * 具体判定在 scheduleEditReconcile:相对"保存点"的增量里有真编辑才算脏。 */

  /* 标签页拖拽排序(仿 Chrome):按住横向拖,其余标签实时让位,松手落位。
   * 用鼠标事件手写而非 HTML5 drag —— 后者没法做出"边拖边让位"的实时效果。 */
  function startTabDrag(e, tab) {
    if (e.button !== 0 || e.target.closest('.dt-close')) return;
    const list = $('#tabs-list');
    const startX = e.clientX;
    const from = [...list.children].indexOf(tab);
    let dragging = false;
    let to = from;
    let sibs = [];

    const onMove = (ev) => {
      const dx = ev.clientX - startX;
      if (!dragging) {
        if (Math.abs(dx) < 6) return;      // 阈值:免得点一下就被当成拖
        dragging = true;
        tab.dataset.dragged = '1';
        tab.classList.add('dt-dragging');
        // 记下起手时各标签的中心点,拖动过程中不再重新测量(否则会自激振荡)
        sibs = [...list.children].map((el) => {
          const r = el.getBoundingClientRect();
          return { el, center: r.left + r.width / 2, width: r.width };
        });
      }
      tab.style.transform = 'translateX(' + dx + 'px)';

      // 指针越过谁的中心,谁就让位
      const px = startX + dx;
      let idx = 0;
      for (let i = 0; i < sibs.length; i++) if (px > sibs[i].center) idx = i;
      if (px < sibs[0].center) idx = 0;
      to = idx;

      const w = sibs[from].width + 2;   // 2 = 标签间距
      sibs.forEach((s, i) => {
        if (s.el === tab) return;
        let shift = 0;
        if (from < to && i > from && i <= to) shift = -w;
        else if (from > to && i >= to && i < from) shift = w;
        s.el.style.transform = shift ? 'translateX(' + shift + 'px)' : '';
      });
    };

    const onUp = () => {
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
      if (!dragging) return;
      [...list.children].forEach((el) => { el.style.transform = ''; });
      tab.classList.remove('dt-dragging');
      if (to !== from) {
        const [moved] = docs.splice(from, 1);
        docs.splice(to, 0, moved);
        renderTabs();
        persist();
      }
    };

    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  }

  /* <svg> 是 SVGElement,不继承 HTMLElement —— 它没有 hidden 这个 IDL 属性。
   * 写 svg.hidden=false 只会挂个无用的 JS 属性,DOM 上的 hidden 特性还在,CSS [hidden] 继续把它藏着。
   * 必须直接操作特性。 */
  function setSketchHidden(hide) {
    const s = $('#sketch-layer');
    if (!s) return;
    if (hide) s.setAttribute('hidden', '');
    else s.removeAttribute('hidden');
  }

  function showCanvas() {
    $('#empty-state').hidden = true;
    $('#sidebar').hidden = false;
    setSketchHidden(true);   // 进画布后收掉标注,别挡着干活
  }

  async function goHome() {
    stopRun();
    const version = ++navigationVersion;
    await reconcileBeforeBoundary();
    if (version !== navigationVersion) return false;
    snapshotActive();
    if (editor) editor.select(null);
    activeDocId = null;
    await syncSourceWatch();
    if (version !== navigationVersion) return false;
    $('#empty-state').hidden = false;
    // 没打开页面时属性面板是空的,收起来把画布让出来
    $('#sidebar').hidden = true;
    // 主页没有页面可跟随,回到用户自己的偏好
    // 默认值必须和启动时一致(无偏好 = 深色),否则首次“开页面 → 回主页”会莫名变浅色
    applyTheme(preferredLight());
    refreshSelectionUI();
    renderTabs();
    await renderHome(version);
    return version === navigationVersion;
  }

  /* ── 主题 ──────────────────────────────────
   * 编辑器皮肤跟着画布里页面的配色走:页面是深色的,编辑器就深色,
   * 免得深色作品四周围着一圈刺眼的白边。 */
  /* 界面主题偏好:dark / light / system;另有“打开页面时跟随页面明暗”(默认开)。 */
  const THEME_KEY = 'clay-theme';
  const FOLLOW_PAGE_KEY = 'clay-theme-follow-page';
  const systemLight = window.matchMedia ? window.matchMedia('(prefers-color-scheme: light)') : null;
  function themePref() {
    let v = null;
    try { v = localStorage.getItem(THEME_KEY); } catch (e) { v = null; }
    return v === 'light' || v === 'system' ? v : 'dark';
  }
  function preferredLight() {
    const p = themePref();
    return p === 'light' || (p === 'system' && !!(systemLight && systemLight.matches));
  }
  function followPageTheme() {
    try { return localStorage.getItem(FOLLOW_PAGE_KEY) !== '0'; } catch (e) { return true; }
  }
  function setThemePref(v) {
    try { localStorage.setItem(THEME_KEY, v); } catch (e) { /* 无痕 */ }
    // 设置里改的是全局偏好:清掉当前页面上手动定的明暗,让新偏好立刻生效
    const d = docs.find((x) => x.id === activeDocId);
    if (d && d.theme) { d.theme = ''; persist(); }
    refreshTheme();
  }
  function refreshTheme() {
    const d = docs.find((x) => x.id === activeDocId);
    if (d && editor) syncThemeToPage(editor, d, 0);
    else applyTheme(preferredLight());
  }
  if (systemLight && systemLight.addEventListener) {
    systemLight.addEventListener('change', () => { if (themePref() === 'system') refreshTheme(); });
  }

  function applyTheme(light) {
    const btn = $('#btn-theme');
    document.body.classList.toggle('light', light);
    if (isWindows && window.clay.setWindowTheme) window.clay.setWindowTheme(light ? 'light' : 'dark');
    if (btn) {
      btn.innerHTML = window.icon(light ? 'moon' : 'sun');
      btn.title = t(light ? 'theme.toDark' : 'theme.toLight');
    }
  }

  /* 判断画布里的页面整体是深是浅:取实际渲染出来的底色算亮度。
   * 不看 prefers-color-scheme —— 那是"页面支不支持深色模式",
   * 这里要的是"这个页面此刻长得深还是浅"。 */
  function pageIsDark(ed) {
    try {
      const doc = ed.Canvas.getDocument();
      const win = doc.defaultView;
      const solid = (el) => {
        if (!el) return null;
        const m = String(win.getComputedStyle(el).backgroundColor)
          .match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/);
        if (!m) return null;
        const a = m[4] === undefined ? 1 : parseFloat(m[4]);
        if (a < 0.5) return null;            // 透明的不算数,继续往下找
        return [+m[1], +m[2], +m[3]];
      };
      const rgb = solid(ed.getWrapper().getEl()) || solid(doc.body) || solid(doc.documentElement);
      if (!rgb) return false;                // 一片透明 → 当作浅色
      const lum = (0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2]) / 255;
      return lum < 0.5;
    } catch (e) {
      return false;
    }
  }

  // 页面渲染完(Tailwind 现场编译也得等)再判色,否则量到的是中间态
  function syncThemeToPage(ed, doc, delay) {
    setTimeout(() => {
      if (!doc || doc.id !== activeDocId) return;   // 期间切走了就别乱改
      if (doc.theme) { applyTheme(doc.theme === 'light'); return; }  // 用户手动定过就听他的
      if (!followPageTheme()) { applyTheme(preferredLight()); return; }
      // 自动跟随不落盘:doc.theme 只留给用户手动的选择,
      // 否则第一次自动识别就把字段占了,之后永远分不清是"他选的"还是"我猜的"
      applyTheme(!pageIsDark(ed));
    }, delay === undefined ? 700 : delay);
  }

  /* ── 手绘标注:箭头指向工具栏真实按钮 ──────────
   * 位置全部实测(getBoundingClientRect),不写死坐标,
   * 所以换窗口宽度、换语言、按钮增删都不会指偏。 */
  /* 标注:每条挂在自己按钮的正下方居中,row 控制纵向分层。
   * 早期版本让标签横向铺开,结果左侧四个按钮只占 250px、而标签各有 90px 宽,
   * 必然互相挤开 → 箭头交叉指错。现在靠 row 错开,箭头短且一一对应。
   * 撤销/重做在空状态没意义,不标注,顺带给左侧腾出间距。 */
  const SKETCH_NOTES = [
    { sel: '#btn-home',    text: window.ClayI18n.getLocale() === 'en-US' ? 'Home, anytime' : '点这儿随时回来', row: 0 },
    { sel: '#device-seg',  text: window.ClayI18n.getLocale() === 'en-US' ? 'Try another device' : '换设备看效果', row: 1 },
    { sel: '#btn-preview', text: window.ClayI18n.getLocale() === 'en-US' ? 'Full preview' : '全屏预览', row: 0 },
    { sel: '#btn-theme',   text: window.ClayI18n.getLocale() === 'en-US' ? 'Light / Dark' : '深色/浅色', row: 0 },
    { sel: '#btn-save',    text: window.ClayI18n.getLocale() === 'en-US' ? 'Save it back' : '改完存回文件', row: 1 },
  ];

  // 确定性抖动:同一坐标每次算出同一个偏移,重绘时线条不会乱跳
  function jitter(seed, amp) {
    const x = Math.sin(seed * 12.9898) * 43758.5453;
    return (x - Math.floor(x) - 0.5) * 2 * amp;
  }

  function sketchArrow(x1, y1, x2, y2, seed) {
    // 标注在按钮正下方,连线基本垂直:控制点往侧向推,才有手绘的弯,
    // 否则直上直下像根棍子。侧推方向按 seed 定,左右交替更自然。
    const dx = x2 - x1, dy = y2 - y1;
    const len = Math.hypot(dx, dy) || 1;
    const bow = Math.min(22, len * 0.34) * (jitter(seed, 1) > 0 ? 1 : -1);
    const mx = (x1 + x2) / 2 + (-dy / len) * bow + jitter(seed, 3);
    const my = (y1 + y2) / 2 + (dx / len) * bow + jitter(seed + 1, 3);
    const d = 'M ' + x1 + ' ' + y1 + ' Q ' + mx + ' ' + my + ' ' + x2 + ' ' + y2;
    // 箭头:根据末段切线方向张开两笔
    const ang = Math.atan2(y2 - my, x2 - mx);
    const L = 8;
    const a1 = ang + Math.PI - 0.42, a2 = ang + Math.PI + 0.42;
    const head =
      'M ' + x2 + ' ' + y2 + ' L ' + (x2 + Math.cos(a1) * L) + ' ' + (y2 + Math.sin(a1) * L) +
      ' M ' + x2 + ' ' + y2 + ' L ' + (x2 + Math.cos(a2) * L) + ' ' + (y2 + Math.sin(a2) * L);
    return d + ' ' + head;
  }

  function drawSketch() {
    const svg = $('#sketch-layer');
    if (!svg) return;
    // 只在「主页 + 一个页面都没开 + 没有最近记录(第一次用)」时才画箭头:
    // 标注是给第一次上手的人的;有最近记录时右侧已经是文件列表,再画箭头就是噪音。
    const show = !$('#empty-state').hidden && docs.length === 0
      && !$('.empty-card').classList.contains('has-recents');
    setSketchHidden(!show);
    if (!show) return;

    const NS = 'http://www.w3.org/2000/svg';
    svg.innerHTML = '';
    // 窄窗口下标注会和正文打架,宁可不画。
    // 注意:某些嵌入式/离屏渲染环境量出来是 0,那种情况不能当成"窄",否则永远不画。
    const vw = document.documentElement.clientWidth || window.innerWidth || 0;
    if (vw > 0 && vw < 900) return;

    const card = $('.empty-card').getBoundingClientRect();

    const placed = [];   // 已落位的文字盒,用来兜底防重叠

    SKETCH_NOTES.forEach((note, i) => {
      const el = $(note.sel);
      if (!el || el.offsetParent === null) return;
      const r = el.getBoundingClientRect();   // 视口坐标,与 SVG 固定层同一坐标系
      const tx = r.left + r.width / 2;
      const ty = r.bottom + 5;                // 箭头终点:按钮正下方

      // 文字就挂在按钮正下方居中 —— 箭头几乎垂直,一一对应,不可能读错
      const lx = tx + jitter(i * 3, 3);
      const ly = ty + 34 + note.row * 30 + jitter(i * 7, 3);

      const label = document.createElementNS(NS, 'text');
      label.setAttribute('class', 'sk-label');
      label.setAttribute('x', lx);
      label.setAttribute('y', ly);
      label.setAttribute('text-anchor', isWindows && note.sel === '#btn-home' ? 'start' : 'middle');
      label.setAttribute('transform', 'rotate(' + jitter(i * 5, 1.8).toFixed(2) + ' ' + lx + ' ' + ly + ')');
      label.textContent = note.text;
      svg.appendChild(label);

      const lb = label.getBBox();
      const hits = (a, b) => a.x < b.x + b.width + 10 && a.x + a.width + 10 > b.x &&
                             a.y < b.y + b.height + 6 && a.y + a.height + 6 > b.y;
      // 和正文卡片或已有标注打架就整条丢掉,宁可少画也不要糊成一团
      const cardBox = { x: card.left, y: card.top, width: card.width, height: card.height };
      if (hits(lb, cardBox) || placed.some((p) => hits(lb, p))) {
        svg.removeChild(label);
        return;
      }
      placed.push({ x: lb.x, y: lb.y, width: lb.width, height: lb.height });

      const path = document.createElementNS(NS, 'path');
      path.setAttribute('class', 'sk-path');
      path.setAttribute('d', sketchArrow(lx, lb.y - 5, tx, ty, i * 11));
      svg.appendChild(path);
    });
  }
  window.addEventListener('resize', () => { clearTimeout(drawSketch._t); drawSketch._t = setTimeout(drawSketch, 120); });

  async function activateDoc(id) {
    if (!await waitWorkspaceReady(true)) return false;
    if (id !== activeDocId) stopRun();
    const version = ++navigationVersion;
    // 切页是文档边界:先结束当前 RTE,再按当前页/编辑器实例同步脏状态。
    await reconcileBeforeBoundary();
    if (version !== navigationVersion) return false;
    if (id === activeDocId) {
      showCanvas();
      await syncSourceWatch();
      return version === navigationVersion;
    }
    snapshotActive();
    const d = docs.find((x) => x.id === id);
    if (!d) return false;
    if (isWindows && !window.grapesjs) {
      if (!await loadWindowsEditor() || version !== navigationVersion) return false;
    }
    activeDocId = id;
    docTailwind = d.isTailwind;
    const ed = ensureEditor(d.isTailwind);
    scheduleCanvasHeal(ed, d.id);   // 相对路径图片要指回这个文档的源目录;装完内容后再补,见函数注释
    histSuppressed = true;
    // GrapesJS 的 loadData 会在装载过程中补写组件/样式快照；不要把这些
    // 内部变换直接写回文档缓存，否则快速切页后旧页的 data 会被清成当前页。
    let project = d.data || {};
    try { project = JSON.parse(JSON.stringify(project)); } catch (e) { /* 旧缓存不可 clone 时沿用原值 */ }
    try {
      ed.loadProjectData(project);
      // 上一个文档的撤销栈对这个文档毫无意义,还会串门:清掉,历史从本次打开重新记
      ed.UndoManager.clear();
    } finally {
      histSuppressed = false;
    }
    // 会话基线:记下打开时刻的内容签名;打开时就带的脏要一直背着,直到真的存盘
    setSessionMark(d.id, claySig(ed, d), !!d.dirty);
    scheduleHistory();
    ed.select(null);          // 别把上一个文档的选中项带过来
    refreshSelectionUI();
    showCanvas();
    renderTabs();
    setDevice('desktop');
    syncThemeToPage(ed, d);   // 编辑器皮肤跟着这个页面的配色
    await syncSourceWatch();   // 监听当前源文件;初始快照也能发现 Clay 关闭期间的外部修改
    return version === navigationVersion;
  }

  async function closeDoc(id) {
    if (!await waitWorkspaceReady(true)) return false;
    if (id === activeDocId) stopRun();
    const version = ++navigationVersion;
    let d = docs.find((x) => x.id === id);
    if (!d) return false;
    // 兼容旧工作区/外部调用直接写入的 dirty 标记:它可能尚未有对应的
    // sessionMark(baseDirty)。如果本次边界没有发现新的模型差异，也不能因
    // 重新计算而把这类明确标记静默抹掉；正常编辑产生的脏状态仍由基线比较决定。
    const dirtyHint = !!d.dirty;

    // 关闭任一标签都可能结束当前正在编辑的文档,不能让最后一段 RTE 文本
    // 留在 iframe DOM 里而未进入组件模型/脏状态。
    await reconcileBeforeBoundary();
    if (version !== navigationVersion) return false;
    d = docs.find((x) => x.id === id);
    if (!d) return false;
    const mark = sessionMark[id];
    const undoStack = editor && editor.UndoManager && editor.UndoManager.getStack && editor.UndoManager.getStack();
    const hasUndoHistory = !!(undoStack && undoStack.length);
    if (dirtyHint && !d.dirty && !(mark && mark.baseDirty) && !hasUndoHistory) {
      d.dirty = true;
      renderTabs();
    }

    /* 有没存的修改就先问,Word 的三选一。
     * 先把这个标签页亮出来再问 —— 不能让用户对着别的页面替它做决定。 */
    if (d.dirty) {
      if (id !== activeDocId) {
        const activated = await activateDoc(id);
        if (!activated) return false;
        // 等待 RTE flush/装载期间若用户又切到了别页,不要对已经离开的
        // 页面弹窗或继续执行关闭。
        if (id !== activeDocId) return false;
      }
      const promptVersion = navigationVersion;
      const promptEditor = editor;
      const hasSrc = !!d.sourcePath;
      const r = await confirmBox({
        type: 'question',
        message: t(hasSrc ? 'dialog.closeDirty' : 'dialog.closeUnsaved', { name: d.name }),
        detail: hasSrc
          ? t('dialog.closeSaveDetail', { file: d.sourcePath.split(pathSeparator).pop() })
          : t('dialog.closeDiscardDetail'),
        buttons: [hasSrc ? t('common.save') : t('dialog.saveFile'), t('dialog.discard'), t('common.cancel')],
        defaultId: 0,
        cancelId: 2,
      });
      if (id !== activeDocId || promptVersion !== navigationVersion || promptEditor !== editor) return false;
      if (r === 2) return false;
      if (r === 0) {
        const ok = await (hasSrc ? saveToSource() : saveAsCopy());
        if (!ok || id !== activeDocId || promptVersion !== navigationVersion || promptEditor !== editor) return false;   // 保存框被取消,关闭也一并作罢
      }
    }

    const i = docs.findIndex((x) => x.id === id);   // 弹窗期间顺序可能变了,重新找
    if (i < 0 || (d.dirty && id !== activeDocId)) return false;
    const wasActive = id === activeDocId;
    docs.splice(i, 1);
    if (!wasActive) { renderTabs(); persist(); return true; }
    activeDocId = null;
    const next = docs[i] || docs[i - 1];
    if (next) {
      if (!await activateDoc(next.id)) return false;
    } else if (!await goHome()) {
      return false;
    }
    persist();
    return true;
  }

  /* ── 同一份内容不重复开 ────────────────────
   * 同一个文件开成两个标签页,两边各改各的,最后存哪个?
   * 所以给每份来源一个身份:文件按路径、示例按名字、粘贴按内容指纹。 */
  function hashOf(str) {
    let h = 5381;
    for (let i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) | 0;
    return (h >>> 0).toString(36);
  }

  /* 内容指纹:用页面自身的特征认人,不依赖来源。
   * 作用有二:
   *  1) 这个功能上线前导入的老文档没有 sourceKey,靠它照样能查重;
   *  2) 同一个页面换个路径/换个方式导入,也认得出是同一份。
   * 用导入时的原始 styleText(不随 Clay 里的编辑改变),所以是稳定的身份。 */
  function sigOf(docTitle, styleText, name) {
    return 'sig:' + hashOf((docTitle || '') + '|' + (styleText || '') + '|' + (name || ''));
  }
  function docSig(d) {
    return d.sig || sigOf(d.docTitle, d.styleText, d.name);
  }

  async function confirmBox(opts) {
    if (window.clay && window.clay.confirm) return window.clay.confirm(opts);
    // 浏览器里跑没有原生对话框;confirm 的"确定"对应按钮 1
    return window.confirm(opts.message + '\n\n' + (opts.detail || '')) ? 1 : 0;
  }

  /* ── 当前源文件的外部变更 ──────────────────
   * 干净页面:自动载入磁盘新版本。
   * Clay 内有未保存修改:绝不静默覆盖,让用户明确选择;若选择保留 Clay 版本,
   * 冲突状态会一直留到另存为/明确覆盖源文件为止。 */
  async function reloadActiveFromSource(d, raw) {
    // 空字符串是合法的外部文件内容(0 字节文件),不能用 !raw 把它当失败。
    if (!d || d.id !== activeDocId || raw === null || raw === undefined) return false;
    const device = (editor && editor.getDevice && editor.getDevice()) || 'desktop';
    try {
      const tw = window.ClayImporter.detectTailwind(raw);
      const ed = ensureEditor(tw);
      histSuppressed = true;
      let result;
      try {
        result = window.ClayImporter.importIntoEditor(ed, raw);
        ed.UndoManager.clear();
      } finally {
        histSuppressed = false;
      }

      docTailwind = result.isTailwind;
      d.isTailwind = result.isTailwind;
      d.scripts = result.scripts || [];
      d.sourceHash = hashOf(raw);
      d.styleText = result.styleText || '';
      d.docTitle = result.docTitle || '';
      d.headMeta = result.headMeta || [];
      d.headLinks = result.headLinks || [];
      d.htmlAttrs = result.rawHtmlAttrs || result.htmlAttrs || {};
      d.safeHtmlAttrs = result.safeHtmlAttrs || result.htmlAttrs || {};
      d.bodyAttrs = result.rawBodyAttrs || result.bodyAttrs || {};
      d.safeBodyAttrs = result.safeBodyAttrs || result.bodyAttrs || {};
      d.viewport = result.viewport || '';
      d.baseHref = result.rawBaseHref || result.baseHref || '';
      d.safeBaseHref = typeof result.safeBaseHref === 'string' ? result.safeBaseHref
        : (typeof result.baseHref === 'string' ? result.baseHref : '');
      d.headNodes = result.rawHeadNodes || result.headNodes || [];
      d.safeHeadNodes = result.safeHeadNodes || result.headNodes || [];
      d.rawBodyHtml = result.rawBodyHtml || '';
      d.authorActiveAttrs = result.authorActiveAttrs || {};
      d.bodyScripts = result.bodyScripts || [];
      d.fidelityVersion = result.fidelityVersion || 1;
      d.baselineRules = result.baselineRules || {};
      d.tailwindConfig = result.tailwindConfig || null;
      d.sig = sigOf(d.docTitle, d.styleText, d.name);
      d.data = ed.getProjectData();
      d.dirty = false;
      delete d.externalConflict;

      setSessionMark(d.id, claySig(ed, d), false);
      scheduleCanvasHeal(ed, d.id);
      scheduleHistory();
      ed.select(null);
      refreshSelectionUI();
      renderTabs();
      setDevice(device);
      syncThemeToPage(ed, d);
      persist();
      toast(t('status.externalReloaded', { file: d.sourcePath.split(pathSeparator).pop() }));
      return true;
    } catch (err) {
      histSuppressed = false;
      toast(t('status.externalReloadFailed'));
      return false;
    }
  }

  async function applySourceChange(change) {
    const version = ++navigationVersion;
    await reconcileBeforeBoundary();
    if (version !== navigationVersion) return;
    const d = docs.find((x) => x.id === activeDocId);
    if (!d || !d.sourcePath || !change || change.path !== d.sourcePath) return;

    if (change.exists === null) {
      toast(t('status.watchFailed'));
      return;
    }
    if (change.exists === false) {
      d.externalConflict = { missing: true };
      renderTabs();
      persist();
      toast(t('status.sourceMissing'));
      return;
    }

    const raw = change.content === null || change.content === undefined ? '' : String(change.content);
    const incomingHash = hashOf(raw);
    if (incomingHash === d.sourceHash) {
      // 外部版本又回到了 Clay 的磁盘基线(或这是 Clay 自写事件),旧冲突状态随之解除。
      if (d.externalConflict) {
        delete d.externalConflict;
        renderTabs();
        persist();
      }
      return;
    }

    if (!d.dirty) {
      await reloadActiveFromSource(d, raw);
      if (version !== navigationVersion || d.id !== activeDocId) return;
      return;
    }

    const r = await confirmBox({
      type: 'warning',
      message: t('dialog.externalChanged'),
      detail: t('dialog.externalDetail'),
      buttons: [t('dialog.keepClay'), t('dialog.loadExternal')],
      defaultId: 0,
      cancelId: 0,
    });
    // 用户考虑期间可能已经切到别的标签页;不替已经离开的页面做决定。
    if (version !== navigationVersion || d.id !== activeDocId) return;
    if (r === 1) {
      await reloadActiveFromSource(d, raw);
      if (version !== navigationVersion || d.id !== activeDocId) return;
      return;
    }
    d.externalConflict = { missing: false, hash: incomingHash };
    renderTabs();
    persist();
    toast(t('status.keptClay'));
  }

  async function queueSourceChange(change) {
    pendingSourceChange = change;   // 连续保存只处理防抖后最新的一份
    if (sourceChangeBusy) return;
    sourceChangeBusy = true;
    try {
      while (pendingSourceChange) {
        const next = pendingSourceChange;
        pendingSourceChange = null;
        await applySourceChange(next);
      }
    } catch (e) {
      toast(t('status.externalReloadFailed'));
    } finally {
      sourceChangeBusy = false;
    }
  }

  async function syncSourceWatch() {
    const seq = ++sourceWatchSeq;
    const d = docs.find((x) => x.id === activeDocId);
    const watchedEditor = editor;
    const watchedNavigation = navigationVersion;
    if (!d || !d.sourcePath || !(window.clay && window.clay.watchSource)) {
      if (window.clay && window.clay.unwatchSource) {
        try { await window.clay.unwatchSource(); } catch (e) { /* stale watcher cleanup is best effort */ }
      }
      return;
    }
    let result;
    try { result = await window.clay.watchSource(d.sourcePath); }
    catch (e) {
      if (seq !== sourceWatchSeq || d.id !== activeDocId || watchedEditor !== editor || watchedNavigation !== navigationVersion) return;
      queueSourceChange({ path: d.sourcePath, exists: null, error: e && e.message || String(e) });
      return;
    }
    if (seq !== sourceWatchSeq || d.id !== activeDocId || watchedEditor !== editor || watchedNavigation !== navigationVersion) return;
    if (!result || !result.ok) {
      queueSourceChange({ path: d.sourcePath, exists: result && result.exists === false ? false : null, error: result && result.error });
      return;
    }
    // The watch handshake can succeed while the source has already vanished
    // (the main process still has to watch the parent directory so a later
    // recreate can be observed).  Do not coerce its absent content into an
    // external empty-file edit: that would silently replace the canvas with
    // a blank document and update the wrong source hash.
    if (result.exists === false) {
      queueSourceChange({ path: result.path || d.sourcePath, exists: false, error: result.error });
      return;
    }
    // watch 建立时顺便比一次内容,覆盖“Clay 关闭期间被外部工具修改”的场景。
    if (d.externalConflict || !d.sourceHash || hashOf(result.content || '') !== d.sourceHash) {
      queueSourceChange({ path: result.path || d.sourcePath, exists: true, content: result.content || '' });
    }
  }

  /* 已经开着同一份来源时:内容没变就切过去;
   * 磁盘上变过了就问要不要重新载入(会丢掉 Clay 里的修改,必须让用户选)。 */
  async function handleDuplicate(existing, raw, navigationToken) {
    // 老文档没有 sourceHash;此时是靠内容指纹匹配上的,说明内容本来就一样,
    // 不该拿"指纹缺失"当成"磁盘变过了"去吓唬用户。
    const changed = existing.sourceHash ? existing.sourceHash !== hashOf(raw) : false;
    if (!changed) {
      if (navigationToken !== navigationVersion) return null;
      const activated = await activateDoc(existing.id);
      if (!activated) return null;
      toast(t('status.alreadyOpen'));
      return true;
    }
    const r = await confirmBox({
      type: 'question',
      message: t('dialog.duplicateChanged'),
      detail: t('dialog.duplicateDetail'),
      buttons: [t('dialog.switchExisting'), t('dialog.reloadDiscard')],
      defaultId: 0,
      cancelId: 0,
    });
    if (navigationToken !== navigationVersion || !docs.some((d) => d.id === existing.id)) return null;
    if (r !== 1) {
      const activated = await activateDoc(existing.id);
      if (!activated) return null;
      toast(t('status.switchedExisting'));
      return true;
    }
    // 安静地摘掉旧的:不走 closeDoc,免得它顺手激活别的文档或跳回主页,
    // 而紧接着 runImport 又要新建并激活 —— 白闪一下还容易打架。
    const i = docs.findIndex((x) => x.id === existing.id);
    if (i > -1) docs.splice(i, 1);
    if (activeDocId === existing.id) activeDocId = null;
    renderTabs();
    return false;   // 让调用方走正常导入流程
  }

  /* ── 导入流程 ──────────────────────────────
   * 主场景是「本地已经有 html」,所以点导入直接开系统文件框,
   * 粘贴代码退居次选(通过弹窗)。 */
  async function openFilePicker() {
    if (!await waitWorkspaceReady(true)) return false;
    if (window.clay && window.clay.openFile) {
      const version = ++navigationVersion;
      let f;
      try { f = await window.clay.openFile(); }
      catch (e) { toast(t('status.fileUnavailable')); return false; }
      if (version !== navigationVersion) return false;
      if (f) return runImport(f.content, f.name.replace(/\.html?$/i, ''), f.path);
      return false;
    }
    // 浏览器里跑(开发预览)没有原生对话框,退回 input
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.html,.htm';
    input.onchange = () => {
      const file = input.files[0];
      if (!file) return;
      const version = navigationVersion;
      file.text().then((text) => {
        if (version !== navigationVersion) return false;
        return runImport(text, file.name.replace(/\.html?$/i, ''), '');
      })
        .catch(() => toast(t('status.fileUnavailable')));
    };
    input.click();
  }

  /* 从桌面把 HTML 文件拖进窗口 → 自动打开。全窗口都能接(顶层 UI + 画布 iframe 内部
   * 都单独绑了一份,见下面 enableCanvasFileDrop),因为这本质上和 ⌘O 打开文件是同一件事。
   * 拖来的 File 对象不带磁盘路径(渲染进程沙箱化后 File.path 拿不到了),
   * 用 preload 里的 webUtils.getPathForFile 换真实路径,再走 readPath 读内容——
   * 和"打开文件"、"最近编辑"走的是同一条读取路径,行为完全一致。 */
  let dropDepth = 0;   // dragenter/dragleave 会在子元素间反复触发,用计数器防止提前收起遮罩;
                        // 顶层和画布 iframe 两套监听共用同一个计数器,跨边界移动也不会提前收起
  function isFileDrag(e) { return e.dataTransfer && [...e.dataTransfer.types].includes('Files'); }

  async function importDroppedFiles(fileList) {
    if (!await waitWorkspaceReady(true)) return false;
    const files = [...fileList].filter((f) => /\.html?$/i.test(f.name));
    if (!files.length) { toast(t('status.onlyHtml')); return false; }
    // 依次导入,不并发 —— runImport 里可能弹"文件已打开/磁盘变了"确认框,
    // 并发跑会导致好几个确认框同时弹出、互相打架
    for (const f of files) {
      const version = navigationVersion;
      const p = await window.clay.getPathForFile(f);
      if (version !== navigationVersion) return false;
      if (!p) continue;
      let got;
      try { got = await window.clay.readPath(p); } catch (e) { got = null; }
      if (version !== navigationVersion) return false;
      if (got) await runImport(got.content, got.name.replace(/\.html?$/i, ''), got.path);
    }
    return true;
  }

  // 挂一套拖拽监听到任意 EventTarget(顶层 window 或画布 iframe 的 document 都用这套)
  function bindFileDropTarget(target) {
    const overlay = $('#drop-overlay');
    target.addEventListener('dragenter', (e) => {
      if (!isFileDrag(e)) return;
      e.preventDefault();
      dropDepth++;
      overlay.hidden = false;
    });
    target.addEventListener('dragover', (e) => {
      if (!isFileDrag(e)) return;
      e.preventDefault();   // 必须 preventDefault,否则浏览器默认行为是拒绝 drop
      e.dataTransfer.dropEffect = 'copy';
    });
    target.addEventListener('dragleave', (e) => {
      if (!isFileDrag(e)) return;
      dropDepth = Math.max(0, dropDepth - 1);
      if (dropDepth === 0) overlay.hidden = true;
    });
    target.addEventListener('drop', async (e) => {
      if (!isFileDrag(e)) return;
      e.preventDefault();
      dropDepth = 0;
      overlay.hidden = true;
      await importDroppedFiles(e.dataTransfer.files);
    });
  }

  function enableFileDrop() {
    if (!(window.clay && window.clay.getPathForFile && window.clay.readPath)) return;   // 浏览器预览环境跳过
    bindFileDropTarget(window);
  }

  /* 画布是独立的 iframe(有自己的 document/window),原生文件拖拽落在它上面时,
   * 事件根本不会冒泡到外层的 window —— 实测过:一旦打开了任意文档,画布区域
   * 中心点 elementFromPoint 命中的就是 IFRAME 本身,顶层监听彻底收不到。
   * 所以画布内部要单独绑一份同样的处理。iframe 文档就绪时机不可靠(这坑在
   * enableDirectDrag 那儿也踩过),用同一套"事件 + 轮询兜底"来绑,绑过一次
   * 就在 document 上打标记,防止重复绑。 */
  function enableCanvasFileDrop(ed) {
    if (!(window.clay && window.clay.getPathForFile && window.clay.readPath)) return;
    const bind = () => {
      const cdoc = ed.Canvas.getDocument();
      if (!cdoc || !cdoc.body || cdoc.__clayFileDropBound) return false;
      cdoc.__clayFileDropBound = true;
      bindFileDropTarget(cdoc);
      return true;
    };
    ed.on('load', bind);
    ed.on('canvas:frame:load:body', bind);
    bind();
    const timer = setInterval(() => { if (bind()) clearInterval(timer); }, 200);
    setTimeout(() => clearInterval(timer), 15000);
    ed.on('destroy', () => clearInterval(timer));
  }

  async function runImport(raw, fileName, sourcePath, sampleKey) {
    if (!await waitWorkspaceReady(true)) return false;
    // 有源路径时允许 0 字节文件进入空白页面;粘贴/手动导入仍提示先输入内容。
    if (raw === null || raw === undefined || (typeof raw !== 'string')) { toast(t('import.pasteFirst')); return false; }
    if (!raw.trim() && !sourcePath) { toast(t('import.pasteFirst')); return false; }
    const version = ++navigationVersion;
    await reconcileBeforeBoundary();
    if (version !== navigationVersion) return false;

    // 身份:文件看路径,示例看名字,粘贴看内容指纹
    const sourceKey = sourcePath ? 'file:' + sourcePath
      : sampleKey ? 'sample:' + sampleKey
      : 'paste:' + hashOf(raw);

    // 先解析一遍,好算出内容指纹(老文档没有 sourceKey,只能靠这个认)
    const probe = window.ClayImporter.parseOnly(raw);
    const name = fileName || probe.title || '';
    const sig = sigOf(probe.docTitle, probe.styleText, name);

    /* 有身份的按身份认(路径不同就是不同文件,哪怕内容一模一样 ——
     * 用户复制模板改两个变体是常规操作,不能拦);
     * 只有老文档(没身份)才退回内容指纹。 */
    const existing = docs.find((d) => (d.sourceKey ? d.sourceKey === sourceKey : docSig(d) === sig));
    if (existing) {
      const duplicate = await handleDuplicate(existing, raw, version);
      if (duplicate === null) return false;
      if (duplicate === true) {
        closeModal('#import-modal');
        $('#import-textarea').value = '';
        return true;
      }
      if (version !== navigationVersion) return false;
    }

    if (isWindows && !window.grapesjs) {
      if (!await loadWindowsEditor() || version !== navigationVersion) return false;
    }
    snapshotActive();
    const tw = window.ClayImporter.detectTailwind(raw);
    const ed = ensureEditor(tw);
    let result;
    histSuppressed = true;
    try {
      result = window.ClayImporter.importIntoEditor(ed, raw);
      ed.UndoManager.clear();   // 导入过程的程序性变更不算历史,用户的第一步从这儿起算
    } catch (err) {
      toast(t('status.importFailed', { error: err.message || t('common.unknownError') }));
      return false;
    } finally {
      histSuppressed = false;
    }
    scheduleHistory();
    docTailwind = result.isTailwind;

    const doc = {
      id: 'doc' + ++docSeq,
      name: fileName || result.title || t('import.untitled', { count: docSeq }),
      isTailwind: result.isTailwind,
      scripts: result.scripts || [],
      sourcePath: sourcePath || '',   // 记住原文件,另存为时用来避开它
      sourceKey: sourceKey,           // 身份:用来判断"这份已经开着了"
      sig: sig,                       // 内容指纹:不依赖来源也能认出同一个页面
      sourceHash: hashOf(raw),        // 导入时的内容指纹,用来发现磁盘上变过了
      // 从文件/示例来的,刚打开 = 干净;粘贴来的从没落过盘,天生就是"未保存"
      dirty: !sourcePath && !sampleKey,
      // 导出时原样还原,不被 Clay 的模板覆盖
      styleText: result.styleText || '',
      htmlAttrs: result.rawHtmlAttrs || result.htmlAttrs || {},
      safeHtmlAttrs: result.safeHtmlAttrs || result.htmlAttrs || {},
      bodyAttrs: result.rawBodyAttrs || result.bodyAttrs || {},
      safeBodyAttrs: result.safeBodyAttrs || result.bodyAttrs || {},
      viewport: result.viewport || '',
      baseHref: result.rawBaseHref || result.baseHref || '',
      safeBaseHref: typeof result.safeBaseHref === 'string' ? result.safeBaseHref
        : (typeof result.baseHref === 'string' ? result.baseHref : ''),
      headNodes: result.rawHeadNodes || result.headNodes || [],
      safeHeadNodes: result.safeHeadNodes || result.headNodes || [],
      rawBodyHtml: result.rawBodyHtml || '',
      authorActiveAttrs: result.authorActiveAttrs || {},
      bodyScripts: result.bodyScripts || [],
      fidelityVersion: result.fidelityVersion || 1,
      baselineRules: result.baselineRules || {},
      tailwindConfig: result.tailwindConfig || null,
      docTitle: result.docTitle || '',
      headMeta: result.headMeta || [],
      headLinks: result.headLinks || [],
      data: ed.getProjectData(),
    };
    docs.push(doc);
    activeDocId = doc.id;
    scheduleCanvasHeal(ed, doc.id);   // 相对路径图片要指回源目录,见函数注释里踩过的坑
    // 会话基线:记下导入时刻的内容签名;粘贴来的天生未保存(baseDirty=true)
    setSessionMark(doc.id, claySig(ed, doc), !!doc.dirty);
    if (sourcePath) addRecent(sourcePath, doc.name);   // 有源文件才进"最近编辑"

    showCanvas();
    renderTabs();
    syncThemeToPage(ed, doc);   // 编辑器皮肤跟着新页面的配色
    closeModal('#import-modal');
    $('#import-textarea').value = '';
    $('#import-note').textContent = '';
    const bits = [];
    if (result.report.kept) bits.push(result.report.kept);
    if (result.report.dropped.length) bits.push(t('import.ignored', { items: result.report.dropped.join('、') }));
    toast(bits.length ? t('status.importDoneWithNotes', { notes: bits.join('; ') }) : t('status.importDone'));
    setDevice('desktop');
    persist();
    syncSourceWatch();
    return true;
  }

  /* ── 保存(⌘S)────────────────────────────
   * Word 语义:直接写回源文件。粘贴进来的没有源文件,第一次保存
   * 等于另存为,存完这个文档就"住"进那个文件,以后 ⌘S 直接写。 */
  async function saveToSource() {
    if (!await waitWorkspaceReady(true)) return false;
    const token = { id: activeDocId, ed: editor, nav: navigationVersion };
    await reconcileBeforeBoundary();
    if (token.id !== activeDocId || token.ed !== editor || token.nav !== navigationVersion) return false;
    if (!editor || !activeDocId) { toast(t('status.nothingToSave')); return false; }
    const d = docs.find((x) => x.id === activeDocId);
    if (!d) return false;
    if (!d.sourcePath || !(window.clay && window.clay.writeFile)) return saveAsCopy();

    if (d.externalConflict) {
      const r = await confirmBox({
        type: 'warning',
        message: t(d.externalConflict.missing ? 'dialog.sourceMissing' : 'dialog.sourceChanged'),
        detail: d.externalConflict.missing
          ? t('dialog.recreateDetail')
          : t('dialog.overwriteDetail'),
        buttons: [t('common.cancel'), t(d.externalConflict.missing ? 'dialog.recreate' : 'dialog.overwrite')],
        defaultId: 0,
        cancelId: 0,
      });
      if (token.id !== activeDocId || token.ed !== editor || token.nav !== navigationVersion) return false;
      if (r !== 1) return false;
    }

    let result;
    try { result = window.ClayExporter.build(token.ed, d); }
    catch (err) { toast(t('status.saveFailed', { error: err.message || t('common.unknownError') })); return false; }
    let r;
    try { r = await window.clay.writeFile(d.sourcePath, result.code); }
    catch (err) { toast(t('status.saveFailed', { error: err.message || t('common.unknownError') })); return false; }
    if (token.id !== activeDocId || token.ed !== editor || token.nav !== navigationVersion) return false;
    if (!r || !r.ok) { toast(t('status.saveFailed', { error: (r && r.error) || t('common.unknownError') })); return false; }
    d.dirty = false;
    d.sourceHash = hashOf(result.code);   // 磁盘上现在就是这份,别再误报"文件在磁盘上变了"
    delete d.externalConflict;
    setSessionMark(d.id, claySig(editor, d), false);   // 保存基线:此后签名一致即干净
    renderTabs();
    persist();
    syncSourceWatch();   // 文件若曾被删除,本次保存重建后要重新接上目录监听
    toast(t('status.savedTo', { file: d.sourcePath.split(pathSeparator).pop() }));
    return true;
  }

  /* ── 另存为(⇧⌘S)──────────────────────────
   * 源文件不动。默认名去掉已有的 -clay 再补一个,不然 A-clay 再另存
   * 会滚雪球成 A-clay-clay。存完按 Word 语义换住处:手上打开的就是新文件。 */
  async function saveAsCopy() {
    if (!await waitWorkspaceReady(true)) return false;
    const token = { id: activeDocId, ed: editor, nav: navigationVersion };
    await reconcileBeforeBoundary();
    if (token.id !== activeDocId || token.ed !== editor || token.nav !== navigationVersion) return false;
    if (!editor || !activeDocId) { toast(t('status.nothingToSave')); return false; }
    const d = docs.find((x) => x.id === activeDocId);
    if (!d) return false;
    let result;
    try { result = window.ClayExporter.build(token.ed, d); }
    catch (err) { toast(t('status.saveFailed', { error: err.message || t('common.unknownError') })); return false; }
    const base = (d.sourcePath
      ? d.sourcePath.split(pathSeparator).pop().replace(/\.html?$/i, '')
      : (d.name || 'page'))
      .replace(/[\/\\:*?"<>|]/g, '-').replace(/(-clay)+$/i, '').slice(0, 40);
    const fname = base + '-clay.html';

    if (window.clay && window.clay.saveFile) {
      let p;
      try { p = await window.clay.saveFile(fname, result.code, d.sourcePath || ''); }
      catch (err) { toast(t('status.saveFailed', { error: err.message || t('common.unknownError') })); return false; }
      if (token.id !== activeDocId || token.ed !== editor || token.nav !== navigationVersion) return false;
      if (!p) return false;   // 用户取消了保存框
      d.sourcePath = p;
      d.sourceKey = 'file:' + p;
      d.name = p.split(pathSeparator).pop().replace(/\.html?$/i, '');
      d.sourceHash = hashOf(result.code);
      d.dirty = false;
      delete d.externalConflict;
      setSessionMark(d.id, claySig(editor, d), false);   // 保存基线:此后签名一致即干净
      addRecent(p, d.name);   // 另存为的新文件也进"最近编辑"
      // 新文件可能已经换了目录:画布 iframe 的相对资源基准也要随之换到
      // 新源路径，否则另存为后仍显示旧目录里的图片/字体。
      scheduleCanvasHeal(editor, d.id);
      renderTabs();
      persist();
      syncSourceWatch();
      toast(t('status.savedAs', { file: p.split(pathSeparator).pop() }));
      return true;
    }
    const blob = new Blob([result.code], { type: 'text/html' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = fname;
    a.click();
    toast(t('status.downloaded', { file: fname }));
    return true;
  }

  /* 导出 PDF:交给主进程用隐藏窗口渲染那份自包含 HTML 再 printToPDF。
   * 这是"给人看"的终点(发老板、贴周报),和"给开发"的复制代码是两条路。 */
  /* PDF 用哪个宽度渲染:跟着工具栏当前选中的视图走,不再固定死一个值。
   * 平板/手机是设备管理器里配好的固定宽度;桌面视图本身是流式的(没有固定宽),
   * 所以直接量画布 iframe 此刻的真实渲染宽度 —— 你在 Clay 里看到的是什么宽度,
   * 导出就按什么宽度截,所见即所得。 */
  function currentExportWidth() {
    const id = (editor && editor.getDevice && editor.getDevice()) || 'desktop';
    if (id === 'tablet') return 768;
    if (id === 'mobile') return 375;
    try {
      const fr = editor.Canvas.getFrameEl();
      const w = fr && fr.clientWidth;
      if (w > 0) return w;
    } catch (e) { /* 量不到就退回下面的默认值 */ }
    return 1440;   // 常见的桌面设计宽度,量不到画布宽度时兜底
  }

  function currentExportHeight() {
    try {
      const fr = editor.Canvas.getFrameEl();
      const h = fr && fr.clientHeight;
      if (h > 0) return h;
    } catch (e) { /* 量不到就退回默认值 */ }
    return 900;
  }

  async function buildPdfWhenReady(ed, d, token) {
    let result = null;
    // Tailwind's local compiler runs inside the canvas. Give it a bounded,
    // identity-checked window to publish compiled CSS, never fall back to a
    // script-bearing PDF snapshot.
    for (let attempt = 0; attempt < 8; attempt++) {
      if (token.id !== activeDocId || token.ed !== editor || token.nav !== navigationVersion) return null;
      result = window.ClayExporter.buildForPdf(ed, d);
      if (result && result.ok) return result;
      if (!result || result.error !== 'tailwind-not-ready') return result;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    return result || { ok: false, ready: false, error: 'tailwind-not-ready' };
  }

  async function exportPdf() {
    if (!isWindows) return exportPdfNow();
    if (pdfExportPending) return false;
    pdfExportPending = true;
    updateWindowsChrome();
    try { return await exportPdfNow(); }
    finally {
      pdfExportPending = false;
      updateWindowsChrome();
    }
  }

  async function exportPdfNow() {
    if (!await waitWorkspaceReady(true)) return false;
    const token = { id: activeDocId, ed: editor, nav: navigationVersion };
    await reconcileBeforeBoundary();
    if (token.id !== activeDocId || token.ed !== editor || token.nav !== navigationVersion) return false;
    if (!editor || !activeDocId) { toast(t('status.nothingToExport')); return; }
    const d = docs.find((x) => x.id === activeDocId);
    if (!d) return;
    if (!(window.clay && window.clay.exportPdf)) { toast(t('status.pdfDesktopOnly')); return false; }
    let result;
    try { result = await buildPdfWhenReady(token.ed, d, token); }
    catch (err) { toast(t('status.pdfFailed', { error: err.message || t('common.unknownError') })); return false; }
    if (token.id !== activeDocId || token.ed !== editor || token.nav !== navigationVersion) return false;
    if (!result || !result.ok) {
      toast(t(result && result.error === 'tailwind-not-ready' ? 'status.pdfNotReady' : 'status.pdfFailed', { error: result && result.error || t('common.unknownError') }));
      return false;
    }
    const base = (d.name || 'page').replace(/[\/\\:*?"<>|]/g, '-').replace(/(-clay)+$/i, '').slice(0, 40);
    toast(t('status.pdfGenerating'));
    // 相对路径图片(素材文件夹场景)要指回源目录 —— PDF 渲染用的临时文件不和原文件同目录,
    // 跟画布里那个问题是同一类,这里传源路径给主进程去插 base 修
    let r;
    try {
      r = await window.clay.exportPdf(base + '.pdf', result.code,
        currentExportWidth(), currentExportHeight(), d.sourcePath || '');
    } catch (err) { toast(t('status.pdfFailed', { error: err.message || t('common.unknownError') })); return false; }
    if (token.id !== activeDocId || token.ed !== editor || token.nav !== navigationVersion) return false;
    if (!r) return false;                                   // 用户取消了保存框
    if (!r.ok) { toast(t('status.pdfFailed', { error: r.error || t('common.unknownError') })); return false; }
    toast(t('status.pdfDone', { file: r.path.split(pathSeparator).pop() }));
    return true;
  }

  /* 给开发的交接通道:整页代码进剪贴板。代码从主流程里退场,
   * 不再把一屏源码怼到不看代码的人脸上。 */
  async function copyCode() {
    if (!await waitWorkspaceReady(true)) return false;
    const token = { id: activeDocId, ed: editor, nav: navigationVersion };
    await reconcileBeforeBoundary();
    if (token.id !== activeDocId || token.ed !== editor || token.nav !== navigationVersion) return false;
    if (!editor || !activeDocId) { toast(t('status.nothingToCopy')); return; }
    const d = docs.find((x) => x.id === activeDocId);
    if (!d) return;
    let result;
    try { result = window.ClayExporter.build(token.ed, d); }
    catch (err) { toast(t('status.copyFailed', { error: err.message || t('common.unknownError') })); return false; }
    try { await navigator.clipboard.writeText(result.code); }
    catch (err) { toast(t('status.copyFailed', { error: err.message || t('common.unknownError') })); return false; }
    if (token.id !== activeDocId || token.ed !== editor || token.nav !== navigationVersion) return false;
    toast(t('status.codeCopied'));
    return true;
  }

  /* 一个撤销动作是不是"有意义的编辑"。
   * 只有"选中元素时建的那条空占位样式规则"不算(它是 add 一条规则,不是组件)。
   * 其余都算真编辑:改样式/内容(change)、重置组件集合(reset —— 富文本输入文字就是它)、
   * 增删组件。之前只认 describeGroup 能命名的动作,把富文本文字编辑这类误杀了,这里放宽。 */
  function isMeaningfulAction(a) {
    if (!a) return false;
    const isComp = (x) => !!(x && typeof x.getName === 'function');
    // 规则/选择器模型带不带真实样式:选中产生的占位规则是空壳;
    // 但"选中后立刻改样式"时样式会直接写进新建的规则里(栈里只有 add、没有 change),
    // 所以 add/remove 的规则只要带着样式就是真编辑,空壳才不算。
    const hasStyle = (x) => {
      if (!x || isComp(x)) return false;
      const st = (x.getStyle && x.getStyle()) || (x.attributes && x.attributes.style) || {};
      return Object.keys(st).filter((k) => !/^__/.test(k)).length > 0;
    };
    if (a.type === 'change') return true;          // 样式/内容/属性改动一定是真改
    if (a.type === 'reset') return true;           // 组件集合被重置 = 内容变了(RTE 改字)
    if (a.type === 'add') return isComp(a.after) || hasStyle(a.after);
    if (a.type === 'remove') return isComp(a.before) || hasStyle(a.before);
    return false;
  }
  function groupIsRealEdit(g) {
    return g.actions.some(isMeaningfulAction);
  }

  /* 内容签名:页面 HTML(模型序列化,确定性)+ exporter 同一套“当前规则相对
   * 导入基线的差异”。旧实现只收集 #iXXX 规则,会漏掉作者原本就带 id/class
   * 的选择器；还把 CSS 值 lower-case,会把大小写敏感的自定义属性/URL 错当成
   * 同一份内容。extractClayRules 已经负责跳过基线规则和空占位规则,这里直接
   * 复用它，保证“脏判断”和“导出结果”对同一条 CSS 的理解一致。 */
  function claySig(ed, doc) {
    let rules = '';
    try {
      if (window.ClayExporter && typeof window.ClayExporter.extractClayRules === 'function') {
        rules = window.ClayExporter.extractClayRules(ed, doc && doc.baselineRules);
      } else {
        // 极老/测试注入环境没有 exporter 时仍保留旧工作区的 #iXXX 兜底。
        const CLAY_ID = /#i[a-z0-9]{3,}/;
        const parts = [];
        ed.Css.getRules().forEach((rule) => {
          const sel = rule.selectorsToString ? rule.selectorsToString() : '';
          const styleText = (rule.styleToString ? rule.styleToString() : '').trim();
          if (!sel || !styleText || !CLAY_ID.test(sel)) return;
          parts.push(sel + '{' + styleText.replace(/\s+/g, ' ').trim() + '}@' + (rule.get('mediaText') || ''));
        });
        rules = [...new Set(parts)].sort().join('\n');
      }
    } catch (e) { /* 读不了就只按 HTML 算 */ }
    // 选中元素时底座会往元素上写 id="iXXX"(为规则占位)——这是内部记账不是用户编辑,
    // 从 HTML 签名里归一化掉,否则“点一下”就会因多了个 id 而误判为改过。
    const html = ed.getHtml().replace(/ id="i[a-z0-9]{2,}"/g, '');
    return hashOf(html + '␟' + String(rules || '').replace(/\s+/g, ' ').trim());
  }

  /* 每个文档在本次会话里的"保存基线":上次存盘(或打开)那一刻的内容签名。
   * 打开时就带的旧脏(baseDirty)要一直背着,直到真的存盘。 */
  const sessionMark = {};   // docId -> { sig, baseDirty }
  function setSessionMark(docId, sig, baseDirty) {
    sessionMark[docId] = { sig, baseDirty };
  }

  // 编辑/撤销/重做后统一收口:重画历史 + 按"当前签名 vs 保存基线"重算脏(可标脏也可清脏)
  let reconcileTimer = null;
  let reconcileVersion = 0;
  function scheduleEditReconcile() {
    clearTimeout(reconcileTimer);
    const docId = activeDocId;
    const targetEditor = editor;
    const version = ++reconcileVersion;
    reconcileTimer = setTimeout(() => {
      reconcileTimer = null;
      // 防抖任务属于“产生它的文档/编辑器实例”。切页或重建编辑器后，
      // 旧任务不能拿新页面去算脏状态。
      if (version !== reconcileVersion || docId !== activeDocId || targetEditor !== editor) return;
      scheduleHistory();
      reconcileActiveDirtyNow(docId, targetEditor);
    }, 140);
  }

  function reconcileActiveDirtyNow(docId, targetEditor) {
    const id = docId === undefined ? activeDocId : docId;
    const ed = targetEditor === undefined ? editor : targetEditor;
    const d = docs.find((x) => x.id === id);
    if (!d || !ed) return;
    const m = sessionMark[id];
    if (!m) return;   // 基线未建立(理论上不会:导入/切换/保存都会建),保持现状
    const next = m.baseDirty || claySig(ed, d) !== m.sig;
    if (next !== !!d.dirty) {
      d.dirty = next;
      renderTabs();
      schedulePersist();
    }
  }

  /* 系统菜单不在画布 iframe 里,点击“退出 Clay”不会触发 GrapesJS 平时依赖的
   * document mousedown,所以光标里的最后一段文字还只存在于 contenteditable DOM。
   * 主动结束 RTE 会把 DOM 同步回组件模型并生成对应 Undo 动作;必须等它完成后才能
   * 计算签名、画历史、保存工作区或询问退出,否则最后几个字会像从没输入过一样消失。 */
  async function flushActiveTextEditing() {
    if (!editor) return;
    if (svgEditing) svgEditing.flush();
    const editing = editor.getEditing && editor.getEditing();
    if (!editing) return;
    const view = editing.getView && editing.getView();
    if (view && typeof view.disableEditing === 'function') {
      await view.disableEditing();
    } else if (editing.trigger) {
      editing.trigger('sync:content', { force: true });
    }
    // disableEditing 内部含异步 RTE 读取;回到这里时撤销栈已同步,立即重画即可。
    clearTimeout(histTimer);
    renderHistory();
  }

  /* 所有会离开当前编辑上下文的动作都经过这里。顺序很重要:
   * 先 flush RTE → 清掉旧防抖并递增版本 → 立即按当前页重算 dirty。
   * 这样最后一段文字、作者选择器的 CSS 改动都能在保存/导出/切页/关闭前
   * 进入模型，并且旧页的延迟任务不会污染新页。 */
  async function reconcileBeforeBoundary() {
    await flushActiveTextEditing();
    clearTimeout(reconcileTimer);
    reconcileTimer = null;
    reconcileVersion++;
    reconcileActiveDirtyNow(activeDocId, editor);
  }

  async function handleCloseRequest() {
    if (closePromptBusy || !(window.clay && window.clay.respondToClose)) return;
    closePromptBusy = true;
    try {
      if (!await waitWorkspaceReady(true)) { window.clay.respondToClose(false); return; }
      const requestToken = { nav: navigationVersion, ed: editor, active: activeDocId };
      // 用户可能刚输入完就点系统菜单;先把仍在光标里的文字提交到模型和历史,
      // 再同步收口当前文档的脏状态。
      await reconcileBeforeBoundary();
      if (requestToken.nav !== navigationVersion || requestToken.ed !== editor || requestToken.active !== activeDocId) {
        window.clay.respondToClose(false);
        return;
      }
      snapshotActive();
      const dirtyIds = docs.filter((d) => d.dirty).map((d) => d.id);
      if (!dirtyIds.length) {
        window.clay.respondToClose(await commitClosedWorkspaceSafely(requestToken));
        return;
      }

      const names = dirtyIds.map((id) => {
        const d = docs.find((x) => x.id === id);
        return d ? `「${d.name}」` : '';
      }).filter(Boolean);
      const shown = names.slice(0, 3).join(window.ClayI18n.getLocale() === 'en-US' ? ', ' : '、')
        + (names.length > 3 ? (window.ClayI18n.getLocale() === 'en-US' ? ` and ${names.length - 3} more` : ` 等 ${names.length} 个页面`) : '');
      const response = await confirmBox({
        type: 'question',
        message: t(dirtyIds.length === 1 ? 'dialog.exitOne' : 'dialog.exitMany', { names: shown, count: dirtyIds.length }),
        detail: t('dialog.exitDetail'),
        buttons: [t('dialog.saveExit'), t('dialog.quitDiscard'), t('common.cancel')],
        defaultId: 0,
        cancelId: 2,
      });

      if (requestToken.nav !== navigationVersion || requestToken.ed !== editor || requestToken.active !== activeDocId) {
        window.clay.respondToClose(false);
        return;
      }

      if (response === 2) {
        window.clay.respondToClose(false);
        return;
      }
      if (response === 1) {
        window.clay.respondToClose(await commitClosedWorkspaceSafely(requestToken));
        return;
      }

      for (const id of dirtyIds) {
        const d = docs.find((x) => x.id === id);
        if (!d || !d.dirty) continue;
        if (id !== activeDocId) {
          const activated = await activateDoc(id);
          if (!activated) { window.clay.respondToClose(false); return; }
          requestToken.nav = navigationVersion;
          requestToken.ed = editor;
          requestToken.active = activeDocId;
        }
        if (id !== activeDocId) {
          window.clay.respondToClose(false);
          return;
        }
        const saved = await (d.sourcePath ? saveToSource() : saveAsCopy());
        if (!saved) {
          window.clay.respondToClose(false);
          return;
        }
        if (id !== activeDocId || requestToken.active !== activeDocId || requestToken.nav !== navigationVersion) {
          window.clay.respondToClose(false);
          return;
        }
      }
      snapshotActive();
      window.clay.respondToClose(await commitClosedWorkspaceSafely(requestToken));
    } catch (err) {
      toast(t('status.closeSaveFailed'));
      window.clay.respondToClose(false);
    } finally {
      closePromptBusy = false;
    }
  }

  /* ── 历史记录(Photoshop 式)────────────────
   * 直接读 GrapesJS 的撤销栈,不自己另记一份账 —— 两本账迟早对不上。
   * getGroupedStack() 把一次手势的多条底层变更并成一组,
   * 点某一条 = 撤销/重做若干步走到那个位置。 */
  const PROP_ZH = {
    'font-size': '字号', 'font-weight': '字重', 'font-family': '字体', 'font-style': '字形',
    color: '文字色', 'text-align': '对齐', 'line-height': '行高', 'letter-spacing': '字距',
    'text-decoration': '装饰线', 'background-color': '背景色', background: '背景',
    'background-image': '背景图', 'border-radius': '圆角', 'box-shadow': '阴影',
    opacity: '不透明度', width: '宽度', height: '高度', 'max-width': '最大宽度',
    'min-height': '最小高度', display: '布局方式', 'flex-direction': '排列方向',
    'justify-content': '主轴对齐', 'align-items': '交叉对齐', gap: '间隔', position: '定位',
  };
  const PROP_EN = {
    'font-size': 'font size', 'font-weight': 'font weight', 'font-family': 'font', 'font-style': 'font style',
    color: 'text color', 'text-align': 'alignment', 'line-height': 'line height', 'letter-spacing': 'letter spacing',
    'text-decoration': 'decoration', 'background-color': 'background color', background: 'background',
    'background-image': 'background image', 'border-radius': 'radius', 'box-shadow': 'shadow', opacity: 'opacity',
    width: 'width', height: 'height', 'max-width': 'max width', 'min-height': 'min height', display: 'layout',
    'flex-direction': 'direction', 'justify-content': 'main-axis alignment', 'align-items': 'cross-axis alignment',
    gap: 'gap', position: 'position',
  };
  function propZh(p) {
    if (window.ClayI18n.getLocale() === 'en-US') {
      if (PROP_EN[p]) return PROP_EN[p];
      if (/^margin/.test(p)) return 'margin';
      if (/^padding/.test(p)) return 'padding';
      if (/^border/.test(p)) return 'border';
      if (/^font|^text|^letter|^line/.test(p)) return 'typography';
      return p;
    }
    if (PROP_ZH[p]) return PROP_ZH[p];
    if (/^margin/.test(p)) return '外间距';
    if (/^padding/.test(p)) return '内间距';
    if (/^border/.test(p)) return '描边';
    if (/^font|^text|^letter|^line/.test(p)) return '文字样式';
    return p;
  }
  function compName(c) {
    if (!c || !c.get) return t('element.generic');
    const name = c.get('custom-name') || (c.getName && c.getName()) || t('element.generic');
    if (window.ClayI18n.getLocale() !== 'en-US') return name;
    const legacy = {
      页面: 'element.page', 页头: 'element.header', 导航: 'element.nav', 页脚: 'element.footer', 正文: 'element.main',
      侧栏: 'element.aside', 列表: 'element.list', 列表项: 'element.listItem', 图片: 'element.image', 图标: 'element.icon',
      按钮: 'element.button', 链接: 'element.link', 标题: 'element.heading', 文本: 'element.text', 文字: 'element.text',
      区块: 'element.section', 表单: 'element.form', 输入框: 'element.input', 表格: 'element.table', 单元格: 'element.cell',
      视频: 'element.video', 容器: 'element.container', 元素: 'element.generic',
    };
    return legacy[name] ? t(legacy[name]) : name;
  }
  // componentFirst 下样式改动落在 #id 规则上,从选择器倒查是哪个元素
  function ruleToComp(rule) {
    try {
      const sel = rule.getSelectorsString ? rule.getSelectorsString() : '';
      const m = String(sel).match(/#[\w-]+/);
      if (m && editor) {
        const found = editor.getWrapper().find(m[0]);
        if (found && found[0]) return found[0];
      }
    } catch (e) { /* 查不到就叫"元素" */ }
    return null;
  }
  function styleLabel(owner, beforeStyle, afterStyle) {
    const bs = beforeStyle || {}, fs = afterStyle || {};
    // 只报真正变了的属性 —— 规则的快照里还带着以前改过的旧属性,全列就是撒谎
    const props = Object.keys(Object.assign({}, bs, fs))
      .filter((p) => !/^__/.test(p) && String(bs[p]) !== String(fs[p]));
    const names = [...new Set(props.map(propZh))].slice(0, 3).join(window.ClayI18n.getLocale() === 'en-US' ? ', ' : '、');
    const detail = names ? t('history.detailPrefix', { names }) : t('history.styleSuffix');
    return t('history.adjust', { element: compName(owner), detail });
  }
  /* 撤销栈里的动作是普通对象 {index, type, before, after, object, options}
   * (实测形态,不是 Backbone 模型)。一次样式修改会顺带产生选择器模型的
   * 增删噪音,所以先认"规则 change",再看组件级的增删。 */
  function describeGroup(actions) {
    const aiLabel = aiHistoryLabel(actions);
    if (aiLabel) return aiLabel;
    // 1) 样式 / 属性修改
    for (let i = 0; i < actions.length; i++) {
      const a = actions[i];
      if (a.type !== 'change' || !a.object) continue;
      const b = a.before || {}, f = a.after || {};
      if (a.object.getSelectorsString) {            // CSS 规则(componentFirst 的落点)
        return styleLabel(ruleToComp(a.object), b.style, f.style);
      }
      if (a.object.getName) {                       // 组件自身的变化
        const keys = Object.keys(Object.assign({}, b, f));
        if (keys.indexOf('style') > -1) return styleLabel(a.object, b.style, f.style);
        if (keys.indexOf('content') > -1) return t('history.changeText', { element: compName(a.object) });
        if (keys.indexOf('attributes') > -1) {
          const attrs = Object.assign({}, b.attributes || {}, f.attributes || {});
          if ('src' in attrs) return t('history.replaceImage', { element: compName(a.object) });
          return t('history.change', { element: compName(a.object) });
        }
      }
    }
    // 2) 结构变化:只认"组件"级增删,选择器等内部模型不算
    const isComp = (x) => !!(x && x.getName && x.get);
    let added = null, removed = null, hadReset = false;
    actions.forEach((a) => {
      if (a.type === 'add' && isComp(a.after)) added = a.after;
      if (a.type === 'remove' && isComp(a.before)) removed = a.before;
      if (a.type === 'reset') hadReset = true;
    });
    if (added && removed) return t('history.move', { element: compName(added) });
    // 双击改字 = 原文字整段 reset 后放回一个新文本节点
    if (added && (hadReset || added.get('type') === 'textnode')) {
      const parent = added.parent && added.parent();
      return t('history.changeText', { element: compName(parent || added) });
    }
    if (added) return t('history.add', { element: compName(added) });
    if (removed) return t('history.delete', { element: compName(removed) });
    // 富文本输入产生的是 reset(组件集合重置)但没冒出可命名的组件 —— 也算改文字
    if (hadReset) return t('history.editText');
    // 过滤已由 groupIsRealEdit 结构化判定完成,能走到这里的都是真编辑,给个兜底标签
    return t('history.editContent');
  }

  let histTimer = null;
  function scheduleHistory() {
    clearTimeout(histTimer);
    histTimer = setTimeout(renderHistory, 150);
  }

  function renderHistory() {
    const mount = $('#history-mount');
    const hint = $('#history-hint');
    if (!mount) return;
    mount.innerHTML = '';
    if (!editor || !activeDocId) { if (hint) hint.hidden = false; return; }

    const um = editor.UndoManager;
    // 只保留"真编辑"组:选中占位规则这类 describeGroup 认不出的一律滤掉
    const groups = um.getGroupedStack().filter(groupIsRealEdit);
    const pointer = um.getPointer();   // 栈里"当前执行到"的位置;-1 = 全撤销了

    if (!groups.length) {
      /* 撤销栈是每次打开才重建的,不跨重启;而"未保存"标记会持久化。
       * 所以一个"改了没存到文件、然后重开 App"的页面,会出现:标签页有圆点、
       * 关闭时警告有未保存修改,但历史却是空的 —— 之前那些修改的操作记录已经不在了。
       * 这时候不能显示"还没有任何修改"的空状态(自相矛盾),得如实说明。 */
      const d = docs.find((x) => x.id === activeDocId);
      if (d && d.dirty) {
        if (hint) hint.hidden = true;
        const note = document.createElement('div');
        note.className = 'pane-hint';
        note.innerHTML = '<p>' + t('history.oldDirtyHtml') + '</p>'
          + '<ul class="hint-list">'
          + '<li>' + t('history.oldNoUndo') + '</li>'
          + '<li>' + t('history.newRecorded') + '</li>'
          + '<li>' + t('history.saveClears') + '</li>'
          + '</ul>';
        mount.appendChild(note);
      } else if (hint) {
        hint.hidden = false;   // 真·干净:确实还没做任何修改
      }
      return;
    }
    if (hint) hint.hidden = true;

    const list = document.createElement('div');
    list.className = 'hist-list';

    // 组的落点 = 组内最后一个动作的栈位置(动作对象自带 index,实测可靠)
    const items = groups.map((g) => ({
      label: describeGroup(g.actions),
      at: typeof g.index === 'number' ? g.index : g.actions[g.actions.length - 1].index,
    }));
    // 当前行 = 落点不超过指针的最后一组;都超过则停在"打开页面"基线
    let currentAt = -1;
    items.forEach((it) => { if (it.at <= pointer) currentAt = it.at; });

    const row = (label, at, isBase) => {
      const b = document.createElement('button');
      b.className = 'hist-item' +
        (at === currentAt ? ' current' : '') +
        (at > pointer ? ' future' : '');
      b.innerHTML = window.icon(isBase ? 'file' : 'history', 12) + '<span class="hi-label"></span>';
      b.querySelector('.hi-label').textContent = label;
      b.onclick = () => jumpHistory(at);
      list.appendChild(b);
    };

    row(t('history.base'), -1, true);
    items.forEach((it) => row(it.label, it.at, false));
    mount.appendChild(list);

    const cur = list.querySelector('.current');
    if (cur && cur.scrollIntoView) cur.scrollIntoView({ block: 'nearest' });
  }

  // 跳到栈位置 at:按"整组"为步长撤销/重做,绝不停在一次手势的中间
  function jumpHistory(at) {
    if (!editor) return;
    const um = editor.UndoManager;
    let guard = 400;
    while (um.getPointer() > at && guard--) um.undo(1);
    while (um.getPointer() < at && guard--) um.redo(1);
    scheduleHistory();
    scheduleComputed();
  }

  /* ── 小部件 ─────────────────────────────── */
  let toastTimer = null;
  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, 3200);
  }
  function openModal(s) { stopRun(); $(s).hidden = false; }
  function closeModal(s) { $(s).hidden = true; }

  /* ── 运行模式 ──────────────────────────────
   * 编辑画布永远不执行作者脚本;要看按钮、动效、子页面跳转的真实行为，就把当前编辑态
   * 导出(和保存时同一条管线，含未保存修改)交给主进程的沙盒运行视图。那是盖在画布
   * 区域上的原生视图，所以这里只负责：运行条 UI、把画布区域的位置同步过去、在任何
   * 会盖住画布的 DOM 弹层或切页之前先退出运行态。 */

  function runSupported() {
    return !!(window.clay && window.clay.runStart && window.clay.runStop);
  }

  function runViewRect() {
    const wrap = $('#canvas-wrap').getBoundingClientRect();
    const bar = $('#run-bar').getBoundingClientRect();
    const y0 = Math.max(wrap.top, bar.bottom);
    const devW = RUN_DEVICE_WIDTH[currentDevice];
    const width = devW ? Math.min(devW, wrap.width) : wrap.width;
    return { x: wrap.left + (wrap.width - width) / 2, y: y0, width, height: Math.max(0, wrap.bottom - y0) };
  }

  function syncRunBounds() {
    if (running && window.clay && window.clay.runBounds) window.clay.runBounds(runViewRect());
  }

  async function exportForRun() {
    await reconcileBeforeBoundary();
    const d = docs.find((x) => x.id === activeDocId);
    if (!editor || !d) return null;
    return { doc: d, code: window.ClayExporter.build(editor, d).code };
  }

  function renderRunUI() {
    $('#canvas-wrap').classList.toggle('running', running);
    $('#run-bar').hidden = !running;
    const btn = $('#btn-run');
    btn.classList.toggle('on', running);
    btn.setAttribute('aria-pressed', String(running));
    $('#btn-run .btn-run-label').textContent = t(running ? 'run.exit' : 'run.enter');
    if (!running) {
      $('#run-path').textContent = '';
      $('#btn-run-back').disabled = true;
      $('#btn-run-forward').disabled = true;
    }
  }

  async function startRun() {
    if (running || !runSupported() || !editor || !activeDocId) return false;
    const version = ++runVersion;
    let exported;
    try { exported = await exportForRun(); }
    catch (err) { toast(t('run.failed') + ': ' + (err.message || t('common.unknownError'))); return false; }
    if (!exported || version !== runVersion) return false;
    running = true;
    closeAiPopover();   // 运行视图是盖在画布上的原生视图,AI 弹层会被挡住;进行中的 AI 任务照常跑
    renderRunUI();
    $('#run-path').textContent = t('run.loading');
    let result;
    try { result = await window.clay.runStart(exported.code, exported.doc.sourcePath || '', runViewRect()); }
    catch (err) { result = null; }
    if (version !== runVersion) return false;
    if (!result || !result.ok) {
      running = false;
      renderRunUI();
      toast(t('run.failed'));
      return false;
    }
    if (!runResizeObserver && typeof ResizeObserver === 'function') {
      runResizeObserver = new ResizeObserver(() => syncRunBounds());
      runResizeObserver.observe($('#canvas-wrap'));
    }
    syncRunBounds();
    return true;
  }

  function stopRun() {
    if (!running) return false;
    runVersion++;
    running = false;
    if (window.clay && window.clay.runStop) window.clay.runStop();
    renderRunUI();
    return true;
  }

  async function reloadRun() {
    if (!running || !window.clay.runReload) return;
    const version = runVersion;
    let exported;
    try { exported = await exportForRun(); }
    catch (err) { toast(t('run.failed') + ': ' + (err.message || t('common.unknownError'))); return; }
    if (!exported || version !== runVersion || !running) return;
    await window.clay.runReload(exported.code);
  }

  function onRunState(state) {
    if (!state) return;
    if (!state.active) {
      if (running) { running = false; runVersion++; renderRunUI(); }
      return;
    }
    if (!running) return;
    $('#run-path').textContent = state.loading ? t('run.loading') : (state.path || '');
    $('#run-path').title = state.title || state.path || '';
    $('#btn-run-back').disabled = !state.canGoBack;
    $('#btn-run-forward').disabled = !state.canGoForward;
    if (state.error === 'crashed') toast(t('run.crashed'));
    else if (state.error === 'load-failed') toast(t('run.loadFailed'));
  }

  function wireRun() {
    const btn = $('#btn-run');
    if (!runSupported()) { btn.hidden = true; return; }
    btn.onclick = () => { if (running) stopRun(); else startRun(); };
    $('#btn-run-exit').onclick = stopRun;
    $('#btn-run-reload').onclick = reloadRun;
    $('#btn-run-back').onclick = () => window.clay.runNavigate('back');
    $('#btn-run-forward').onclick = () => window.clay.runNavigate('forward');
    $('#btn-run-home').onclick = () => window.clay.runNavigate('home');
    if (window.clay.onRunState) window.clay.onRunState(onRunState);
    window.addEventListener('resize', syncRunBounds);
    // 渲染层刚载入时(含切换语言后的重载)不应残留上一轮的运行视图。
    window.clay.runStop();
    renderRunUI();
  }

  function setDevice(id) {
    if (!editor) return;
    editor.setDevice(id);
    currentDevice = id;
    syncRunBounds();
    // 选择器必须跟着 HTML 走:工具栏改成分段控件后类名从 .device-btn 变成了 .seg-item,
    // 这里没跟着改,导致画布切了但高亮不动。
    $$('#device-seg .seg-item').forEach((b) => b.classList.toggle('active', b.dataset.device === id));
  }

  /* ── 图标填充 ────────────────────────────── */
  function paintIcons() {
    const I = window.icon;
    const set = (sel, name, size) => { const e = $(sel); if (e) e.innerHTML = I(name, size); };
    // 品牌标记(与 .app 图标同款),工具栏 20px / 主页 48px
    $('.brand-logo').innerHTML = window.brandMark(20, 24);
    $('.empty-mark').innerHTML = window.brandMark(48, 24);
    $$('#device-seg .seg-item').forEach((b) => { b.innerHTML = I(b.dataset.device, 15); });
    set('#btn-undo', 'undo'); set('#btn-redo', 'redo'); set('#btn-preview', 'eye');
    set('#btn-settings', 'gear', 15);
    set('#btn-run .btn-ic', 'play', 13);
    set('#btn-run-back', 'back', 14); set('#btn-run-forward', 'forward', 14);
    set('#btn-run-reload', 'reload', 14); set('#btn-run-home', 'home', 14);
    set('#btn-run-exit .btn-ic', 'pencil', 13);
    set('#btn-newtab', 'plus', 15);
    set('#btn-save .btn-ic', 'save', 14);
    set('#btn-export-pdf .btn-ic', 'pdf', 14);
    set('#btn-empty-import .btn-ic', 'upload', 15);
    set('.drop-ic', 'upload', 34);
    set('#btn-open-file .btn-ic', 'folder', 14);
    set('#btn-select-parent', 'parent', 12);
    $('#btn-select-parent').insertAdjacentText('beforeend', t('sidebar.parent'));
    const TAB_IC = { style: 'sliders', layers: 'layers', history: 'history' };
    $$('#sidebar-tabs .tab').forEach((t) => {
      t.querySelector('.tab-ic').innerHTML = I(TAB_IC[t.dataset.tab] || 'sliders', 13);
    });
    $$('.modal-x').forEach((b) => { b.innerHTML = I('close', 14); });
  }

  /* ── 事件接线 ────────────────────────────── */
  function wireUI() {
    paintIcons();
    wireWindowsChrome();
    $('#btn-home').onclick = goHome;
    // 主场景:本地已有文件 → 直接开系统文件框,不再多一层弹窗
    $('#btn-newtab').onclick = openFilePicker;
    $('#btn-empty-import').onclick = openFilePicker;
    $('#btn-paste-code').onclick = () => openModal('#import-modal');
    $('#btn-settings').onclick = () => openSettings();
    $$('[data-close]').forEach((b) => { b.onclick = () => b.closest('.modal-backdrop').hidden = true; });
    $$('[data-sample]').forEach((b) => {
      b.onclick = () => {
        const key = b.dataset.sample;
        const name = t(key === 'tailwind' ? 'home.sampleDark' : 'home.sampleBrand');
        runImport(window.CLAY_SAMPLES[key], name, '', key);
      };
    });

    // 弹窗里也留一条去开文件的路
    $('#btn-open-file').onclick = () => { closeModal('#import-modal'); openFilePicker(); };
    // 粘贴进来的没有原文件,sourcePath 留空
    $('#btn-do-import').onclick = () => runImport($('#import-textarea').value, '', '');

    $$('.seg-item').forEach((b) => { b.onclick = () => setDevice(b.dataset.device); });

    $('#btn-undo').onclick = () => editor && editor.UndoManager.undo();
    $('#btn-redo').onclick = () => editor && editor.UndoManager.redo();
    wireRun();
    $('#btn-preview').onclick = () => {
      if (!editor) return;
      previewing = !previewing;
      if (previewing) editor.runCommand('core:preview');
      else editor.stopCommand('core:preview');
      $('#btn-preview').classList.toggle('on', previewing);
      $('#btn-preview').title = t(previewing ? 'preview.exit' : 'preview.enter');
    };

    $('#btn-select-parent').onclick = () => {
      const sel = editor && editor.getSelected();
      if (sel && sel.parent()) editor.select(sel.parent());
    };

    $('#btn-apply-similar').onclick = () => {
      const sel = editor && editor.getSelected();
      if (!sel) return;
      const style = sel.getStyle();
      const similar = findSimilar(sel);
      similar.forEach((c) => c.addStyle(style));
      toast(t('status.appliedSimilar', { count: similar.length }));
    };

    $('#btn-save').onclick = saveToSource;
    $('#btn-export-pdf').onclick = exportPdf;

    // 侧栏 tab(pane 的 id 跟着 data-tab 走,加新面板不用回来改这里)
    $$('#sidebar-tabs .tab').forEach((t) => {
      t.onclick = () => {
        $$('#sidebar-tabs .tab').forEach((x) => x.classList.toggle('active', x === t));
        $$('.tab-pane').forEach((p) => p.classList.toggle('active', p.id === 'pane-' + t.dataset.tab));
        if (t.dataset.tab === 'history') renderHistory();
      };
    });

    // 快捷键
    document.addEventListener('keydown', (e) => {
      const meta = e.metaKey || e.ctrlKey;
      const k = e.key.toLowerCase();
      if (meta && k === 'o') { e.preventDefault(); openFilePicker(); }
      if (meta && e.shiftKey && k === 'v') { e.preventDefault(); openModal('#import-modal'); }
      if (meta && k === 's') { e.preventDefault(); if (e.shiftKey) saveAsCopy(); else saveToSource(); }
      if (meta && k === 'e') { e.preventDefault(); copyCode(); }
      if (e.key === 'Escape') $$('.modal-backdrop').forEach((m) => { m.hidden = true; });
      if (meta && e.shiftKey && k === 'r') { e.preventDefault(); if (running) stopRun(); else startRun(); }
    });

    // 深浅色切换。手动切时:若当前有打开的页面,把选择记在这个页面上
    // (下次切回这个标签页还是你选的那样,不会被自动识别覆盖)
    const themeBtn = $('#btn-theme');
    applyTheme(preferredLight());
    themeBtn.onclick = () => {
      const light = !document.body.classList.contains('light');
      try { localStorage.setItem(THEME_KEY, light ? 'light' : 'dark'); } catch (e) { /* 无痕 */ }
      applyTheme(light);
      const d = docs.find((x) => x.id === activeDocId);
      if (d) d.theme = light ? 'light' : 'dark';
      persist();
    };

    // Electron 菜单触发
    if (window.clay && window.clay.onMenu) {
      window.clay.onMenu((action) => {
        if (action === 'open') openFilePicker();
        if (action === 'paste') openModal('#import-modal');
        if (action === 'save') saveToSource();
        if (action === 'save-as') saveAsCopy();
        if (action === 'export-pdf') exportPdf();
        if (action === 'copy-code') copyCode();
        if (action === 'settings') openSettings();
      });
    }
  }

  // 调试句柄(自动化验证用,和 __clayEditor 一个性质):不参与任何用户路径
  window.__clay = { openSettings, startRun, stopRun, isRunning: () => running, runImport, getDocs: () => docs, getRecents: () => recents, getActiveDocId: () => activeDocId, getWorkspaceState: () => ({ status: workspaceStatus, writable: workspaceWritable, restored }), saveToSource, saveAsCopy, exportPdf, copyCode, closeDoc, activateDoc, goHome, jumpHistory, renderHistory, renderHome, openRecent };

  // 样式面板和 GrapesJS 内部标签只在初始化时生成。切换语言前先落盘当前画布，
  // 再轻量重载渲染层，让所有静态与动态文案一次性使用同一语言。
  window.addEventListener('clay:locale-change', async (event) => {
    if (restored) {
      await reconcileBeforeBoundary();
      await persist();
    }
    if (window.clay && window.clay.reloadForLocale) window.clay.reloadForLocale(event.detail.locale);
    else location.reload();
  });

  function wireUpdates() {
    const button = $('#btn-update');
    if (!(window.clay && window.clay.getUpdateState && window.clay.checkForUpdates)) return;
    function renderUpdate(state) {
      if (!state) return;
      const keys = { idle: 'check', checking: 'checking', available: 'available', downloading: 'downloading', ready: 'ready', current: 'current', error: 'error', unsupported: 'unsupported' };
      button.hidden = !state.hasUpdate;
      button.textContent = t('update.' + (keys[state.phase] || 'check'), { version: state.latestVersion, progress: state.progress });
      button.disabled = ['checking', 'downloading'].includes(state.phase);
      button.setAttribute('aria-busy', String(button.disabled));
      button.title = t('update.hint');
      button.classList.toggle('update-available', ['available', 'ready'].includes(state.phase));
    }
    button.onclick = async () => {
      button.disabled = true;
      try { renderUpdate(await window.clay.checkForUpdates() || { phase: 'idle' }); }
      catch (err) { renderUpdate({ phase: 'error' }); }
    };
    if (window.clay.onUpdateState) window.clay.onUpdateState(renderUpdate);
    window.clay.getUpdateState().then(renderUpdate).catch(() => renderUpdate({ phase: 'error' }));
  }

  wireUI();
  wireUpdates();
  try {
    const reopen = sessionStorage.getItem(REOPEN_SETTINGS_KEY);
    if (reopen) { sessionStorage.removeItem(REOPEN_SETTINGS_KEY); openSettings(reopen); }
  } catch (e) { /* ignore */ }
  if (window.clay && window.clay.onSourceChanged) window.clay.onSourceChanged(queueSourceChange);
  if (window.clay && window.clay.onRequestClose) window.clay.onRequestClose(handleCloseRequest);
  if (window.clay && window.clay.onCloseCancelled) window.clay.onCloseCancelled(() => {
    cleanExitCommitted = false;
    void persist();
  });
  enableFileDrop();
  enableLiveStyleInput();
  enableToolbarTips();
  refreshSelectionUI();
  // 冷启动是空工作区:先收起面板;restoreWorkspace 会渲染主页(有最近记录则显示,否则手绘引导)
  $('#sidebar').hidden = true;
  requestAnimationFrame(() => renderHome());
  restoreWorkspace().catch((err) => {
    restored = false;
    workspaceWritable = false;
    toast(t('status.workspaceReadFailed'));
    finishWorkspaceReady('error', false);
  });
  // 关窗时 async IPC 来不及往返,这里同步落一份(桌面端由主进程 sendSync 兜底)
  window.addEventListener('beforeunload', () => {
    if (!restored || !workspaceWritable) return;   // 还没读完/读失败只读 → 什么都别写
    if (cleanExitCommitted) return;   // 正常退出的空会话已同步写好,绝不能再拿旧 docs 覆盖回来
    if (svgEditing) svgEditing.flush();
    clearTimeout(persistTimer);
    snapshotActive();
    const json = workspaceJson();
    if (window.clay && window.clay.saveWorkspaceSync) window.clay.saveWorkspaceSync(json);
    else { try { localStorage.setItem(STORE_KEY, json); } catch (e) { /* 超限则依赖上一次自动保存 */ } }
  });
})();
