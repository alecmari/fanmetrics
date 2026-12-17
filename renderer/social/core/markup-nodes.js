// core/markup-nodes.js — build DOM nodes from the kit's own markup without
// innerHTML (1.9 Plan B, Task 10).
//
// The kit draws HTML strings; a few surfaces live outside #app and are built
// node by node (core/toast.js's confirm dialog, whose file rule is "no
// innerHTML in toast.js"). nodesFromMarkup(html, doc) turns a kit string into
// nodes with createElement / setAttribute / textContent only, so such a
// surface can draw with the kit and keep its posture. It reads well-formed
// markup the way the kit writes it (double-quoted attributes, closed tags,
// void elements, self-closing SVG), decodes the five entities escapeHtml()
// writes plus numeric ones, and refuses event-handler attributes. It is not a
// general HTML parser: hand it kit output, never text from elsewhere.

const SVG_NS = 'http://www.w3.org/2000/svg';
const VOID = new Set(['area', 'br', 'col', 'hr', 'img', 'input', 'link', 'meta', 'source', 'wbr']);
const TOKEN = /<!--[\s\S]*?-->|<\/([a-zA-Z][\w:-]*)\s*>|<([a-zA-Z][\w:-]*)((?:\s+[^\s"'<>/=]+(?:\s*=\s*"[^"]*")?)*)\s*(\/?)>|([^<]+)/g;
const ATTR = /([^\s"'<>/=]+)(?:\s*=\s*"([^"]*)")?/g;
const ENTITY = /&(amp|lt|gt|quot|#39|#x[0-9a-f]+|#\d+);/gi;
const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" };

export function decodeEntities(text) {
  return String(text).replace(ENTITY, (m, name) => {
    const key = name.toLowerCase();
    if (NAMED[key] != null) return NAMED[key];
    const code = key[1] === 'x' ? parseInt(key.slice(2), 16) : parseInt(key.slice(1), 10);
    return Number.isFinite(code) ? String.fromCodePoint(code) : m;
  });
}

function makeEl(tag, svg, doc) {
  if (svg && typeof doc.createElementNS === 'function') return doc.createElementNS(SVG_NS, tag);
  return doc.createElement(tag);
}

function setAttr(el, name, value, svg) {
  const n = name.toLowerCase();
  if (n.startsWith('on') || n === 'srcdoc') return; // never an event handler
  if (!svg && n === 'class') { el.className = value; return; }
  if (!svg && n === 'id') { el.id = value; return; }
  el.setAttribute(name, value);
}

function finish(frame, doc) {
  const { el, kids } = frame;
  if (kids.every((k) => typeof k === 'string')) {
    const text = kids.join('');
    if (text) el.textContent = text;
    return;
  }
  for (const k of kids) {
    if (typeof k !== 'string') { el.appendChild(k); continue; }
    if (typeof doc.createTextNode === 'function') el.appendChild(doc.createTextNode(k));
    else if (k.trim()) { const span = doc.createElement('span'); span.textContent = k; el.appendChild(span); }
  }
}

/**
 * nodesFromMarkup(html, doc = document) -> Node[] (the top-level nodes, in
 * order). Throws on a closing tag that does not match the open one.
 */
export function nodesFromMarkup(html, doc = (typeof document !== 'undefined' ? document : null)) {
  if (!doc || typeof doc.createElement !== 'function') return [];
  const top = { el: null, kids: [], svg: false };
  const stack = [top];
  TOKEN.lastIndex = 0;
  let m;
  while ((m = TOKEN.exec(String(html ?? '')))) {
    const cur = stack[stack.length - 1];
    if (m[0].startsWith('<!--')) continue;
    if (m[1]) { // a closing tag
      if (stack.length === 1 || cur.tag !== m[1].toLowerCase()) throw new Error(`nodesFromMarkup: unexpected </${m[1]}>`);
      finish(cur, doc);
      stack.pop();
      continue;
    }
    if (m[2]) { // an opening tag
      const tag = m[2].toLowerCase();
      const svg = cur.svg || tag === 'svg';
      const el = makeEl(svg ? m[2] : tag, svg, doc);
      ATTR.lastIndex = 0;
      let a;
      while ((a = ATTR.exec(m[3] || ''))) setAttr(el, a[1], a[2] == null ? '' : decodeEntities(a[2]), svg);
      cur.kids.push(el);
      if (m[4] === '/' || (!svg && VOID.has(tag))) continue;
      stack.push({ el, tag, kids: [], svg });
      continue;
    }
    cur.kids.push(decodeEntities(m[5]));
  }
  if (stack.length !== 1) throw new Error(`nodesFromMarkup: <${stack[stack.length - 1].tag}> is not closed`);
  return top.kids.filter((k) => typeof k !== 'string' || k.trim()).map((k) => (
    typeof k === 'string' && typeof doc.createTextNode === 'function' ? doc.createTextNode(k) : k
  )).filter((k) => typeof k !== 'string');
}
