/* 选中元素后的“AI 修改”:把元素上下文和用户描述交给本地 agent,
 * 拿回一个 JSON 补丁,再通过 GrapesJS 模型应用 —— 一次 AI 修改 = 一步撤销。
 *
 * 补丁格式(与 app/ai-agents.js 的 PATCH_SCHEMA 一致):
 *   { summary, edits: [{ element: 1..N, html|null, styles:[{selector, declarations:[{property,value}]}],
 *                        insertBefore|null, insertAfter|null }] }
 * 一次可以带多个选中元素;selector 为 "@self" 时作用于这一项对应的元素(落在它的 #id 规则上)。
 * 也接受旧的单元素格式(顶层 html/styles/...),当作 element 1。 */
(function () {
  const MAX_HTML = 16000;
  const MAX_CSS = 12000;
  const MAX_RULES = 60;
  const COMPUTED_PROPS = [
    'display', 'position', 'width', 'height', 'margin', 'padding', 'color', 'background-color',
    'background-image', 'font-family', 'font-size', 'font-weight', 'line-height', 'text-align',
    'border', 'border-radius', 'box-shadow', 'opacity', 'gap', 'flex-direction', 'justify-content',
    'align-items', 'grid-template-columns', 'z-index', 'transform', 'transition', 'animation',
  ];
  const PROP_RE = /^(--[\w-]+|-?[a-z][a-z0-9-]*)$/;
  const UNSAFE_VALUE_RE = /expression\s*\(|javascript:|<\/?style|[{};]/i;

  function clip(text, max) {
    const s = String(text || '');
    return s.length > max ? s.slice(0, max) + '\n/* …truncated */' : s;
  }

  function matchedRules(el) {
    const out = [];
    let size = 0;
    const doc = el.ownerDocument;
    const visit = (rules, media) => {
      for (const rule of Array.from(rules || [])) {
        if (out.length >= MAX_RULES || size >= MAX_CSS) return;
        if (rule.cssRules && rule.media) { visit(rule.cssRules, rule.media.mediaText); continue; }
        if (!rule.selectorText) continue;
        if (/gjs-|data-gjs/.test(rule.selectorText)) continue;   // 编辑器自己的高亮样式,不属于页面
        let hit = false;
        try { hit = el.matches(rule.selectorText); } catch (e) { hit = false; }
        if (!hit) continue;
        const text = media ? '@media ' + media + ' { ' + rule.cssText + ' }' : rule.cssText;
        size += text.length;
        out.push(text);
      }
    };
    Array.from(doc.styleSheets || []).forEach((sheet) => {
      try { visit(sheet.cssRules, ''); } catch (e) { /* 跨域样式表读不到 */ }
    });
    return clip(out.join('\n'), MAX_CSS);
  }

  function computedSummary(el) {
    const cs = el.ownerDocument.defaultView.getComputedStyle(el);
    const lines = [];
    COMPUTED_PROPS.forEach((p) => {
      const v = cs.getPropertyValue(p);
      if (v && v !== 'none' && v !== 'normal' && v !== 'auto' && v !== '0px') lines.push(p + ': ' + v);
    });
    const r = el.getBoundingClientRect();
    lines.push('rendered-size: ' + Math.round(r.width) + 'x' + Math.round(r.height) + 'px');
    return lines.join('\n');
  }

  function describeNode(el) {
    if (!el || el.nodeType !== 1) return '';
    const cls = el.getAttribute('class');
    const id = el.getAttribute('id');
    return '<' + el.tagName.toLowerCase() + (id ? ' id="' + id + '"' : '') + (cls ? ' class="' + cls + '"' : '') + '>';
  }

  function buildContext(ed, comp) {
    const el = comp.getEl && comp.getEl();
    if (!el) return null;
    const win = el.ownerDocument.defaultView;
    return {
      html: clip(comp.toHTML(), MAX_HTML),
      cssRules: matchedRules(el),
      computed: computedSummary(el),
      parent: describeNode(el.parentElement),
      tailwind: !!(win && win.tailwind),
      viewport: win ? win.innerWidth + 'x' + win.innerHeight : '',
    };
  }

  function buildPrompt(ctxs, instruction, locale) {
    const list = Array.isArray(ctxs) ? ctxs : [ctxs];
    const multi = list.length > 1;
    const lang = locale === 'en-US' ? 'English' : 'Simplified Chinese';
    const head = [
      'You are a precise front-end editing engine inside Clay, a visual HTML editor.',
      multi
        ? 'The user selected ' + list.length + ' elements on an HTML page (numbered 1-' + list.length + ' below) and describes ONE change that applies to them.'
        : 'The user selected ONE element on an HTML page and describes a change in natural language.',
      'Do not use any tools or read any files. Everything you need is below.',
      'Respond with ONLY a JSON object (no prose, no markdown fences) of this shape:',
      '{"summary": string, "edits": [{"element": number, "html": string|null, "styles": [{"selector": string, "declarations": [{"property": string, "value": string}]}], "insertBefore": string|null, "insertAfter": string|null}]}',
      '',
      'Rules:',
      '- "element" is the number of the selected element that edit changes' + (multi ? '. Give at most one edit per element; leave out elements the request does not need to change.' : ' (always 1).'),
      '- Prefer "styles" with selector "@self" for visual changes (size, color, spacing, background, borders, shadows) of that element.',
      '- Use "html" (the full replacement outerHTML of that element, same root tag unless asked) only when the structure, text, attributes or classes must change. Otherwise null.',
      multi ? '- Selected elements may be nested; never return "html" for an element that contains another selected element you also edit.' : null,
      '- To add something behind or around the element (e.g. a background layer), either style "@self" (background, ::before is NOT available) or return "html" that wraps/extends it.',
      '- Use "insertBefore"/"insertAfter" only to add new sibling elements.',
      '- Other selectors are allowed only for new classes you introduce in "html"; never restyle unrelated page elements.',
      list[0].tailwind
        ? '- The page uses Tailwind CSS (Play CDN). Prefer changing Tailwind utility classes via "html".'
        : '- The page uses plain CSS.',
      '- Never output <script> tags or inline event handlers. Keep existing ids, classes and data-* attributes unless the change requires otherwise.',
      '- CSS values must be plain values without semicolons or braces.',
      '- "summary": one short sentence in ' + lang + ' describing what you changed.',
    ].filter((l) => l !== null);
    const body = [];
    list.forEach((ctx, i) => {
      const n = multi ? ' ' + (i + 1) : '';
      body.push('', '## Selected element' + n + ' (outerHTML)' + (multi ? '' : ' — element 1'), ctx.html,
        '', '## Parent of element' + n, ctx.parent || '(none)',
        '', '## CSS rules currently matching element' + n, ctx.cssRules || '(none)',
        '', '## Computed style summary of element' + n + ' (viewport ' + ctx.viewport + ')', ctx.computed);
    });
    return head.concat(body, ['', '## User request', instruction]).join('\n');
  }

  function cleanDeclarations(list) {
    const style = {};
    (Array.isArray(list) ? list : []).forEach((d) => {
      if (!d || typeof d.property !== 'string' || typeof d.value !== 'string') return;
      const prop = d.property.trim().toLowerCase();
      const value = d.value.trim().replace(/\s*!important\s*$/i, '');
      if (!PROP_RE.test(prop) || !value || UNSAFE_VALUE_RE.test(value)) return;
      style[prop] = value;
    });
    return style;
  }

  function validSelector(sel) {
    if (typeof sel !== 'string' || !sel.trim() || /[{}]/.test(sel)) return false;
    try { document.createDocumentFragment().querySelector(sel); return true; } catch (e) { return false; }
  }

  function normalizeEdit(e) {
    if (!e || typeof e !== 'object') return null;
    const str = (v) => (typeof v === 'string' && v.trim() ? v : null);
    const out = { html: str(e.html), insertBefore: str(e.insertBefore), insertAfter: str(e.insertAfter), styles: [] };
    (Array.isArray(e.styles) ? e.styles : []).forEach((s) => {
      if (!s) return;
      const selector = typeof s.selector === 'string' ? s.selector.trim() : '';
      const style = cleanDeclarations(s.declarations);
      if (!Object.keys(style).length) return;
      if (selector !== '@self' && !validSelector(selector)) return;
      out.styles.push({ selector, style });
    });
    if (!out.html && !out.insertBefore && !out.insertAfter && !out.styles.length) return null;
    return out;
  }

  /* 检查补丁是否有可应用的内容;返回 { summary, edits:[{index(0 起), ...}] } 或 null。
   * count = 这次请求选中的元素个数,越界或重复的项丢弃。 */
  function normalizePatch(patch, count) {
    if (!patch || typeof patch !== 'object') return null;
    const n = Math.max(1, count || 1);
    const raw = Array.isArray(patch.edits) ? patch.edits : [Object.assign({ element: 1 }, patch)];
    const seen = new Set();
    const edits = [];
    raw.forEach((e) => {
      const index = (e && Number.isInteger(Number(e.element)) ? Number(e.element) : (n === 1 ? 1 : 0)) - 1;
      if (index < 0 || index >= n || seen.has(index)) return;
      const clean = normalizeEdit(e);
      if (!clean) return;
      seen.add(index);
      edits.push(Object.assign({ index }, clean));
    });
    if (!edits.length) return null;
    return { summary: typeof patch.summary === 'string' ? patch.summary.trim().slice(0, 200) : '', edits };
  }

  function applyEdit(ed, comp, edit, clean) {
    let target = comp;
    const parent = comp.parent && comp.parent();
    if (!parent) return null;   // 已被同一补丁里更外层的替换带走
    if (edit.html) {
      const html = clean(edit.html).trim();
      if (html) {
        const added = comp.replaceWith(html);
        if (added && added.length) target = added[0];
      }
    }
    if (edit.insertBefore || edit.insertAfter) {
      const host = target.parent() || parent;
      if (edit.insertBefore) {
        const html = clean(edit.insertBefore).trim();
        if (html) host.append(html, { at: target.index() });
      }
      if (edit.insertAfter) {
        const html = clean(edit.insertAfter).trim();
        if (html) host.append(html, { at: target.index() + 1 });
      }
    }
    edit.styles.forEach((s) => {
      if (s.selector === '@self') {
        target.addStyle(s.style);
        return;
      }
      const rule = ed.Css.getRule(s.selector);
      if (rule) rule.addStyle(s.style);
      else ed.Css.setRule(s.selector, s.style);
    });
    return target;
  }

  /* 同步应用,GrapesJS 会把同一调用栈内的改动合并为一个撤销组。
   * comps = 请求时选中的组件(按编号);返回与之一一对应的新组件(没改到的为原组件,已不存在的为 null)。 */
  function applyPatch(ed, comps, patch, sanitize) {
    const list = Array.isArray(comps) ? comps : [comps];
    const clean = (html) => (sanitize ? sanitize(html) : html);
    const targets = list.slice();
    // 先改样式、后做整段替换:替换外层元素时,里面已选中的元素先拿到自己的样式。
    const order = patch.edits.slice().sort((a, b) => (a.html ? 1 : 0) - (b.html ? 1 : 0));
    order.forEach((edit) => {
      const comp = list[edit.index];
      if (!comp) return;
      targets[edit.index] = applyEdit(ed, comp, edit, clean);
    });
    return targets;
  }

  window.ClayAiEdit = { buildContext, buildPrompt, normalizePatch, applyPatch };
})();
