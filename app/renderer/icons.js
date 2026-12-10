/* Clay 图标集:16×16 描边图标,统一 1.5px 线宽、圆角端点。
 * 用 SVG 而非 emoji —— emoji 在不同系统渲染不一致,且带彩色噪点,不适合工具类界面。 */
(function () {
  const P = {
    home: '<path d="M2.75 7.2 8 2.75l5.25 4.45V12.5a.75.75 0 0 1-.75.75h-9a.75.75 0 0 1-.75-.75V7.2Z"/><path d="M6.5 13.25V9.25h3v4"/>',
    plus: '<path d="M8 3.5v9M3.5 8h9"/>',
    close: '<path d="m4.75 4.75 6.5 6.5m0-6.5-6.5 6.5"/>',
    file: '<path d="M9.25 2.25H4.5a.75.75 0 0 0-.75.75v10a.75.75 0 0 0 .75.75h7a.75.75 0 0 0 .75-.75V5.25l-3-3Z"/><path d="M9 2.5v3h3"/>',
    desktop: '<rect x="2.25" y="3.25" width="11.5" height="7.5" rx="1"/><path d="M6 13.25h4M8 10.75v2.5"/>',
    tablet: '<rect x="4.25" y="2.25" width="7.5" height="11.5" rx="1.25"/><path d="M7.25 11.75h1.5"/>',
    mobile: '<rect x="5.25" y="2.25" width="5.5" height="11.5" rx="1.25"/><path d="M7.25 11.75h1.5"/>',
    undo: '<path d="M5.5 4.75 2.75 7.5 5.5 10.25"/><path d="M2.75 7.5h6.75a3.25 3.25 0 0 1 0 6.5H6.5"/>',
    redo: '<path d="M10.5 4.75 13.25 7.5 10.5 10.25"/><path d="M13.25 7.5H6.5a3.25 3.25 0 0 0 0 6.5h3"/>',
    play: '<path d="M5 3.4v9.2a.5.5 0 0 0 .76.43l7.3-4.6a.5.5 0 0 0 0-.86l-7.3-4.6A.5.5 0 0 0 5 3.4Z"/>',
    back: '<path d="M9.75 3.75 5.5 8l4.25 4.25"/>',
    forward: '<path d="M6.25 3.75 10.5 8l-4.25 4.25"/>',
    reload: '<path d="M12.9 6.25A5 5 0 1 0 13 9.5"/><path d="M13.25 2.75v3.5h-3.5"/>',
    pencil: '<path d="m10.25 3.25 2.5 2.5L6 12.5l-3.25.75L3.5 10l6.75-6.75Z"/>',
    eye: '<path d="M1.75 8S4.25 3.75 8 3.75 14.25 8 14.25 8 11.75 12.25 8 12.25 1.75 8 1.75 8Z"/><circle cx="8" cy="8" r="1.85"/>',
    sun: '<circle cx="8" cy="8" r="2.75"/><path d="M8 1.5v1.4M8 13.1v1.4M14.5 8h-1.4M2.9 8H1.5M12.6 3.4l-1 1M4.4 11.6l-1 1M12.6 12.6l-1-1M4.4 4.4l-1-1"/>',
    moon: '<path d="M13.25 9.4A5.6 5.6 0 0 1 6.6 2.75 5.65 5.65 0 1 0 13.25 9.4Z"/>',
    upload: '<path d="M8 10.5V2.75m0 0L5.25 5.5M8 2.75 10.75 5.5"/><path d="M2.75 9.75v2.5a1 1 0 0 0 1 1h8.5a1 1 0 0 0 1-1v-2.5"/>',
    export: '<path d="M6.25 2.75H3.75a1 1 0 0 0-1 1v8.5a1 1 0 0 0 1 1h8.5a1 1 0 0 0 1-1v-2.5"/><path d="M9.75 2.75h3.5v3.5"/><path d="m8.25 7.75 5-5"/>',
    sliders: '<path d="M2.75 4.75h10.5M2.75 11.25h10.5"/><circle cx="6" cy="4.75" r="1.6"/><circle cx="10" cy="11.25" r="1.6"/>',
    layers: '<path d="M8 2.25 2.25 5.5 8 8.75 13.75 5.5 8 2.25Z"/><path d="m2.25 10.5 5.75 3.25 5.75-3.25"/>',
    parent: '<path d="M8 12.75V3.25m0 0L4.75 6.5M8 3.25l3.25 3.25"/>',
    folder: '<path d="M1.75 4.25a1 1 0 0 1 1-1h3l1.5 1.75h5a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-9.5a1 1 0 0 1-1-1v-7.75Z"/>',
    save: '<path d="M3.75 2.75h7l2.5 2.5v7a1 1 0 0 1-1 1h-8.5a1 1 0 0 1-1-1v-8.5a1 1 0 0 1 1-1Z"/><path d="M5.25 2.75v3h5v-3"/><path d="M5 13.25V9.5h6v3.75"/>',
    history: '<path d="M8 4.9V8l2.2 1.6"/><path d="M2.9 6.25A5.5 5.5 0 1 1 2.5 8"/><path d="M2.5 5.25v3h3"/>',
    addblank: '<rect x="2.5" y="2.5" width="11" height="4.4" rx="1.3"/><path d="M8 9.4v3.9M6.05 11.35h3.9"/>',
    gear: '<circle cx="8" cy="8" r="2.1"/><path d="M8 1.75v1.6M8 12.65v1.6M14.25 8h-1.6M3.35 8h-1.6M12.42 3.58l-1.13 1.13M4.71 11.29l-1.13 1.13M12.42 12.42l-1.13-1.13M4.71 4.71 3.58 3.58"/><circle cx="8" cy="8" r="4.6"/>',
    keyboard: '<rect x="1.75" y="4" width="12.5" height="8" rx="1.5"/><path d="M4.25 6.5h.01M6.75 6.5h.01M9.25 6.5h.01M11.75 6.5h.01M5 9.5h6"/>',
    info: '<circle cx="8" cy="8" r="6.25"/><path d="M8 7.25v3.75M8 5h.01"/>',
    sparkle: '<path d="M7 2.5 8.2 6 11.5 7.2 8.2 8.4 7 11.9 5.8 8.4 2.5 7.2 5.8 6 7 2.5Z"/><path d="M12 2.25v2.5M10.75 3.5h2.5M12.25 10.75v2M11.25 11.75h2"/>',
    pdf: '<path d="M9 2.25H4.5a.75.75 0 0 0-.75.75v10a.75.75 0 0 0 .75.75h7a.75.75 0 0 0 .75-.75V5.25L9 2.25Z"/><path d="M8.75 2.5v3h3"/><path d="M8 7.75v3.5m0 0L6.5 9.75M8 11.25l1.5-1.5"/>',
  };
  window.icon = function (name, size) {
    const s = size || 16;
    return '<svg class="ic" width="' + s + '" height="' + s + '" viewBox="0 0 16 16" fill="none" ' +
      'stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" ' +
      'aria-hidden="true">' + (P[name] || '') + '</svg>';
  };

  /* 品牌标记:app/build/icon.svg 的简化版(浅色底、叠层页面卡片、白色 C、AI 星芒)。
   * id 必须唯一,同页多处使用时渐变才不会互相覆盖。 */
  let markSeq = 0;
  window.brandMark = function (size, radius) {
    const id = 'clayg' + (++markSeq);
    const r = radius === undefined ? 24 : radius;
    const star = (x, y, s) => 'M' + x + ' ' + (y - s) + ' C' + (x + s * .14) + ' ' + (y - s * .14) + ' ' + (x + s * .14) + ' ' + (y - s * .14) + ' ' + (x + s) + ' ' + y +
      ' C' + (x + s * .14) + ' ' + (y + s * .14) + ' ' + (x + s * .14) + ' ' + (y + s * .14) + ' ' + x + ' ' + (y + s) +
      ' C' + (x - s * .14) + ' ' + (y + s * .14) + ' ' + (x - s * .14) + ' ' + (y + s * .14) + ' ' + (x - s) + ' ' + y +
      ' C' + (x - s * .14) + ' ' + (y - s * .14) + ' ' + (x - s * .14) + ' ' + (y - s * .14) + ' ' + x + ' ' + (y - s) + ' Z';
    return '<svg width="' + size + '" height="' + size + '" viewBox="0 0 100 100" aria-hidden="true">' +
      '<defs><linearGradient id="' + id + 'b" x1="0" y1="0" x2="0" y2="1">' +
      '<stop offset="0" stop-color="#ffffff"/><stop offset="1" stop-color="#ece8fb"/></linearGradient>' +
      '<linearGradient id="' + id + '" x1="0" y1="0" x2=".6" y2="1">' +
      '<stop offset="0" stop-color="#9f82ff"/><stop offset="1" stop-color="#5126ec"/></linearGradient></defs>' +
      '<rect width="100" height="100" rx="' + r + '" fill="url(#' + id + 'b)"/>' +
      '<rect x="31" y="22" width="44" height="58" rx="8" fill="#d6ccff" transform="rotate(9 53 51)"/>' +
      '<rect x="26" y="25" width="44" height="58" rx="8" fill="#b9a6ff" transform="rotate(4 48 54)"/>' +
      '<rect x="20" y="28" width="46" height="59" rx="8" fill="url(#' + id + ')"/>' +
      '<path d="M53.5 49 A12.5 12.5 0 1 0 53.5 66" fill="none" stroke="#fff" stroke-width="10" stroke-linecap="round"/>' +
      '<path d="' + star(70, 27, 15) + '" fill="#6d4aff" stroke="#fff" stroke-width="4" stroke-linejoin="round" paint-order="stroke"/>' +
      '<path d="' + star(85, 49, 5) + '" fill="#8f75ff"/>' +
      '</svg>';
  };
})();
