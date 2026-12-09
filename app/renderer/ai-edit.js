/* 选中元素后的“AI 修改”:把元素上下文和用户描述交给本地 agent,
 * 拿回一个 JSON 补丁,再通过 GrapesJS 模型应用 —— 一次 AI 修改 = 一步撤销。
 *
 * 补丁格式(与 app/ai-agents.js 的 PATCH_SCHEMA 一致):
 *   { summary, html|null, styles:[{selector, declarations:[{property,value}]}],
 *     insertBefore|null, insertAfter|null }
 * selector 为 "@self" 时作用于选中元素本身(componentFirst 下落在它的 #id 规则上)。 */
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

  function buildPrompt(ctx, instruction, locale) {
    const lang = locale === 'en-US' ? 'English' : 'Simplified Chinese';
    return [
      'You are a precise front-end editing engine inside Clay, a visual HTML editor.',
      'The user selected ONE element on an HTML page and describes a change in natural language.',
      'Do not use any tools or read any files. Everything you need is below.',
      'Respond with ONLY a JSON object (no prose, no markdown fences) of this shape:',
      '{"summary": string, "html": string|null, "styles": [{"selector": string, "declarations": [{"property": string, "value": string}]}], "insertBefore": string|null, "insertAfter": string|null}',
      '',
      'Rules:',
      '- Prefer "styles" with selector "@self" for visual changes (size, color, spacing, background, borders, shadows) of the selected element.',
      '- Use "html" (the full replacement outerHTML of the selected element, same root tag unless asked) only when the structure, text, attributes or classes must change. Otherwise null.',
      '- To add something behind or around the element (e.g. a background layer), either style "@self" (background, ::before is NOT available) or return "html" that wraps/extends it.',
      '- Use "insertBefore"/"insertAfter" only to add new sibling elements.',
      '- Other selectors are allowed only for new classes you introduce in "html"; never restyle unrelated page elements.',
      ctx.tailwind
        ? '- The page uses Tailwind CSS (Play CDN). Prefer changing Tailwind utility classes via "html".'
        : '- The page uses plain CSS.',
      '- Never output <script> tags or inline event handlers. Keep existing ids, classes and data-* attributes unless the change requires otherwise.',
      '- CSS values must be plain values without semicolons or braces.',
      '- "summary": one short sentence in ' + lang + ' describing what you changed.',
      '',
      '## Selected element (outerHTML)',
      ctx.html,
      '',
      '## Parent element',
      ctx.parent || '(none)',
      '',
      '## CSS rules currently matching the element',
      ctx.cssRules || '(none)',
      '',
      '## Computed style summary (viewport ' + ctx.viewport + ')',
      ctx.computed,
      '',
      '## User request',
      instruction,
    ].join('\n');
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

  /* 检查补丁是否有可应用的内容;返回规整后的补丁或 null。 */
  function normalizePatch(patch) {
    if (!patch || typeof patch !== 'object') return null;
    const str = (v) => (typeof v === 'string' && v.trim() ? v : null);
    const out = {
      summary: typeof patch.summary === 'string' ? patch.summary.trim().slice(0, 200) : '',
      html: str(patch.html),
      insertBefore: str(patch.insertBefore),
      insertAfter: str(patch.insertAfter),
      styles: [],
    };
    (Array.isArray(patch.styles) ? patch.styles : []).forEach((s) => {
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

  /* 同步应用,GrapesJS 会把同一调用栈内的改动合并为一个撤销组。返回新的选中组件。 */
  function applyPatch(ed, comp, patch, sanitize) {
    const clean = (html) => (sanitize ? sanitize(html) : html);
    let target = comp;
    const parent = comp.parent && comp.parent();
    if (patch.html && parent) {
      const html = clean(patch.html).trim();
      if (html) {
        const added = comp.replaceWith(html);
        if (added && added.length) target = added[0];
      }
    }
    if (parent && (patch.insertBefore || patch.insertAfter)) {
      const host = target.parent() || parent;
      if (patch.insertBefore) {
        const html = clean(patch.insertBefore).trim();
        if (html) host.append(html, { at: target.index() });
      }
      if (patch.insertAfter) {
        const html = clean(patch.insertAfter).trim();
        if (html) host.append(html, { at: target.index() + 1 });
      }
    }
    patch.styles.forEach((s) => {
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

  window.ClayAiEdit = { buildContext, buildPrompt, normalizePatch, applyPatch };
})();
