'use strict';

// helpers/kit-dom.js — a small event-capable DOM for the K5 / K7 behaviour
// tests (1.9 Plan B, Task 11). It builds on helpers/glass-pilot-dom.js (the
// selector engine and the element model) and adds what the dropdown engine,
// the menu keys and the tooltip engine touch: text, focus, contains,
// per-element listeners, a document and a window with capture and bubble
// listeners, and dispatch in the real order (window capture, document
// capture, the target path, document bubble, window bubble) with
// stopPropagation and stopImmediatePropagation honoured. Markup goes in with
// core/markup-nodes.js nodesFromMarkup(), the renderer's own string-to-node
// builder. No jsdom (the repo takes no new dependencies).
//
// ITS LIMITS (read before trusting a result):
//   · The listeners on the target path all run in one pass, target first and
//     then each ancestor, with no capture/bubble split per element (only the
//     document and the window have separate capture and bubble lists).
//   · focus() and blur() set activeElement only; they fire no focus, blur,
//     focusin or focusout. A test fires those itself.
//   · Layout is whatever a test writes into `el.box`; nothing is measured.
//   · Binding an engine twice in one fake document stacks its listeners (the
//     fake document is never torn down): use one document per bind.
//
// LIVE CHILDREN AND THE WRITE LOG (1.9 Plan B, Task 14 fix round 1).
//   · `el.children` is LIVE, like a browser's HTMLCollection: indexing,
//     `length` and `for…of` read the child list at the moment of each step,
//     so removing nodes while looping over it skips the next one, exactly as
//     in a browser (a review found a roll that drew ",998" because the old
//     double handed out a snapshot). Array.from / spread snapshot it.
//   · `doc.writes` records every write made through an element of this
//     document: setAttribute / removeAttribute, className and id, classList
//     add / remove / toggle, dataset set and delete, style.setProperty /
//     removeProperty AND direct `style.<prop> = …` writes, textContent, and
//     appendChild / insertBefore / removeChild. Each entry is
//     [kind, ...detail], with the element as the hidden `entry.target`.
//     mount() clears it, so a test starts from []. A test
//     that proves "nothing was written" reads `doc.writes` after the call.
//   · A `style="…"` attribute (from markup) fills the element's style map, as
//     a browser parses it, so getPropertyValue reads inline custom properties.

const { FakeElement, FakeDocument } = require('./glass-pilot-dom');

const kebab = (s) => s.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase());

// Record one write on the element's document (no-op before the log exists:
// the document's own constructor builds <html>, <head> and <body>).
// Each entry also carries the element written through as `entry.target`
// (not enumerable, so deepEqual of the log is unchanged), for a test that
// asks which node was written (1.9 Plan B, Task 16 fix round 1).
function logWrite(el, ...entry) {
  const doc = el && el.ownerDocument;
  if (doc && Array.isArray(doc.writes)) {
    Object.defineProperty(entry, 'target', { value: el, enumerable: false });
    doc.writes.push(entry);
  }
}

// A live view of an element's element children (an HTMLCollection stand-in).
function liveChildren(el) {
  const now = () => el.childNodes.filter((n) => n && n.nodeType === 1);
  const target = {
    get length() { return now().length; },
    item(i) { return now()[i] || null; },
    // Index by index, re-reading the list at every step: removal while
    // iterating skips the next node, as in a browser.
    *[Symbol.iterator]() { for (let i = 0; i < now().length; i += 1) yield now()[i]; },
  };
  return new Proxy(target, {
    get(t, p, r) {
      if (typeof p === 'string' && /^\d+$/.test(p)) return now()[Number(p)];
      return Reflect.get(t, p, r);
    },
    has(t, p) { return (typeof p === 'string' && /^\d+$/.test(p)) ? Number(p) < now().length : Reflect.has(t, p); },
  });
}

class KitEl extends FakeElement {
  constructor(tag, doc) {
    super(tag, doc);
    const el = this;
    this._text = '';
    this._own = [];
    const style = {};
    Object.defineProperties(style, {
      setProperty: { value: (k, v) => { logWrite(el, 'style', k, String(v)); style[k] = String(v); } },
      removeProperty: { value: (k) => { logWrite(el, 'style-', k); delete style[k]; } },
      getPropertyValue: { value: (k) => (style[k] == null ? '' : style[k]) },
    });
    this._style = style;
    this.style = new Proxy(style, {
      set: (t, p, v) => { logWrite(el, 'style', String(p), String(v)); t[p] = String(v); return true; },
      deleteProperty: (t, p) => { logWrite(el, 'style-', String(p)); delete t[p]; return true; },
    });
    this.dataset = new Proxy({}, {
      get: (_t, p) => (typeof p === 'string' && el._attrs.has('data-' + kebab(p)) ? el._attrs.get('data-' + kebab(p)) : undefined),
      set: (_t, p, v) => { logWrite(el, 'attr', 'data-' + kebab(p), String(v)); el._attrs.set('data-' + kebab(p), String(v)); return true; },
      deleteProperty: (_t, p) => { logWrite(el, 'attr-', 'data-' + kebab(p)); el._attrs.delete('data-' + kebab(p)); return true; },
      has: (_t, p) => el._attrs.has('data-' + kebab(p)),
    });
    const base = this.classList;
    this.classList = {
      add(...n) { logWrite(el, 'class+', n.join(' ')); base.add(...n); },
      remove(...n) { logWrite(el, 'class-', n.join(' ')); base.remove(...n); },
      contains: base.contains,
      toggle(n, force) {
        const on = force === undefined ? !base.contains(n) : !!force;
        if (on) this.add(n); else this.remove(n);
        return on;
      },
    };
  }
  get textContent() { return this._text + this.childNodes.map((c) => c.textContent).join(''); }
  set textContent(v) { logWrite(this, 'text'); for (const c of this.childNodes) c.parentNode = null; this.childNodes = []; this._text = String(v); }
  get children() { return liveChildren(this); }
  get className() { return this._attrs.get('class') || ''; }
  set className(v) { logWrite(this, 'attr', 'class', String(v)); this._attrs.set('class', String(v)); }
  get id() { return this._attrs.get('id') || ''; }
  set id(v) { logWrite(this, 'attr', 'id', String(v)); this._attrs.set('id', String(v)); }
  setAttribute(n, v) {
    logWrite(this, 'attr', n, String(v));
    super.setAttribute(n, v);
    if (n === 'style') {
      for (const part of String(v).split(';')) {
        const i = part.indexOf(':');
        if (i > 0) this._style[part.slice(0, i).trim()] = part.slice(i + 1).trim();
      }
    }
  }
  removeAttribute(n) { logWrite(this, 'attr-', n); super.removeAttribute(n); }
  appendChild(child) { logWrite(this, 'append'); return super.appendChild(child); }
  removeChild(child) { logWrite(this, 'remove'); return super.removeChild(child); }
  get firstChild() { return this.childNodes[0] || null; }
  get firstElementChild() { return this.childNodes[0] || null; }
  get offsetHeight() { return this.box.height; }
  get offsetWidth() { return this.box.width; }
  get disabled() { return this.hasAttribute('disabled'); }
  get value() {
    if (this.tagName === 'SELECT') { const o = this.options.find((x) => x.selected); return o ? o.value : ''; }
    return this._value != null ? this._value : (this.getAttribute('value') || '');
  }
  set value(v) { this._value = String(v); }
  get selected() { return this.hasAttribute('selected'); }
  set selected(v) { if (v) this.setAttribute('selected', ''); else this.removeAttribute('selected'); }
  get selectedIndex() { return this.options.findIndex((o) => o.selected); }
  set selectedIndex(i) { this.options.forEach((o, j) => { o.selected = j === i; }); }
  get text() { return this.textContent; }
  insertBefore(child, ref) {
    logWrite(this, 'insert');
    if (child.parentNode) child.parentNode.removeChild(child);
    const i = ref ? this.childNodes.indexOf(ref) : -1;
    child.parentNode = this;
    if (i < 0) this.childNodes.push(child); else this.childNodes.splice(i, 0, child);
    return child;
  }
  contains(n) { for (let p = n; p; p = p.parentNode) if (p === this) return true; return false; }
  // Element.replaceWith(...nodes) (Task 19L: the kit page's filter demo repaints with it).
  replaceWith(...nodes) {
    const parent = this.parentNode;
    if (!parent) return;
    for (const n of nodes) parent.insertBefore(n, this);
    parent.removeChild(this);
  }
  focus() { this.ownerDocument.activeElement = this; this._focusCount = (this._focusCount || 0) + 1; }
  blur() { if (this.ownerDocument.activeElement === this) this.ownerDocument.activeElement = this.ownerDocument.body; }
  scrollIntoView() {}
  click() { return this.ownerDocument.fire('click', { target: this }); }
  matches(sel) {
    if (sel === ':focus-visible') return !!this._focusVisible && this.ownerDocument.activeElement === this;
    return super.matches(sel);
  }
  addEventListener(type, fn, opts) { this._own.push({ type, fn, capture: opts === true || !!(opts && opts.capture) }); }
  removeEventListener(type, fn) { const i = this._own.findIndex((l) => l.type === type && l.fn === fn); if (i >= 0) this._own.splice(i, 1); }
  dispatchEvent(ev) { return this.ownerDocument.fire(ev.type, { ...ev, target: this, _evt: ev }); }
  get options() { return this.querySelectorAll('option'); }
}

// A listener host (the document and the window share it).
function listenerHost(obj) {
  obj._ls = [];
  obj.addEventListener = (type, fn, opts) => { obj._ls.push({ type, fn, capture: opts === true || !!(opts && opts.capture) }); };
  obj.removeEventListener = (type, fn, opts) => {
    const capture = opts === true || !!(opts && opts.capture);
    const i = obj._ls.findIndex((l) => l.type === type && l.fn === fn && l.capture === capture);
    if (i >= 0) obj._ls.splice(i, 1);
  };
  obj.listenersOf = (type, capture) => obj._ls.filter((l) => l.type === type && (capture == null || l.capture === capture));
  return obj;
}

class KitDocument extends FakeDocument {
  constructor() {
    super();
    this.writes = [];
    listenerHost(this);
    this.window = listenerHost({ innerWidth: 1280, innerHeight: 800 });
    this.activeElement = this.body;
  }
  createElement(tag) { return new KitEl(tag, this); }
  // The real dispatch order. Returns the event.
  fire(type, init = {}) {
    const ev = {
      type,
      bubbles: true,
      defaultPrevented: false,
      _stop: false,
      _stopNow: false,
      ...init,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() { this._stop = true; },
      stopImmediatePropagation() { this._stop = true; this._stopNow = true; },
    };
    const target = ev.target || this.activeElement || this.body;
    ev.target = target;
    const path = [];
    for (let n = target; n && n.nodeType === 1; n = n.parentNode) path.push(n);
    const run = (list) => {
      for (const l of list.slice()) {
        if (ev._stopNow) return;
        l.fn.call(null, ev);
      }
    };
    const steps = [
      () => run(this.window._ls.filter((l) => l.type === type && l.capture)),
      () => run(this._ls.filter((l) => l.type === type && l.capture)),
      ...path.map((n) => () => run(n._own.filter((l) => l.type === type))),
      () => run(this._ls.filter((l) => l.type === type && !l.capture)),
      () => run(this.window._ls.filter((l) => l.type === type && !l.capture)),
    ];
    for (const step of steps) {
      step();
      if (ev._stop) break;
    }
    return ev;
  }
  // fireTrusted(type, init) -> Promise<event>: the same order as fire(), but
  // the way a browser dispatches a TRUSTED event: the microtask checkpoint
  // runs after each listener returns (so a microtask queued by one listener
  // runs before the next listener), where fire() runs them all in one go.
  async fireTrusted(type, init = {}) {
    const ev = {
      type, bubbles: true, defaultPrevented: false, _stop: false, _stopNow: false, isTrusted: true, ...init,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() { this._stop = true; },
      stopImmediatePropagation() { this._stop = true; this._stopNow = true; },
    };
    const target = ev.target || this.activeElement || this.body;
    ev.target = target;
    const path = [];
    for (let n = target; n && n.nodeType === 1; n = n.parentNode) path.push(n);
    const lists = [
      () => this.window._ls.filter((l) => l.type === type && l.capture),
      () => this._ls.filter((l) => l.type === type && l.capture),
      ...path.map((n) => () => n._own.filter((l) => l.type === type)),
      () => this._ls.filter((l) => l.type === type && !l.capture),
      () => this.window._ls.filter((l) => l.type === type && !l.capture),
    ];
    for (const list of lists) {
      for (const l of list().slice()) {
        if (ev._stopNow) return ev;
        l.fn.call(null, ev);
        await Promise.resolve(); // the checkpoint: queued microtasks run now
        await Promise.resolve();
      }
      if (ev._stop) break;
    }
    return ev;
  }
  dispatchEvent(ev) { return this.fire(ev.type, { ...ev, target: this.body, _evt: ev }); }
  key(k, extra = {}) { return this.fire('keydown', { key: k, target: this.activeElement, ...extra }); }
}

/** mount(doc, html, parent?) -> the top-level nodes, appended to parent (body by default). */
async function mount(doc, html, parent) {
  const path = require('node:path');
  const { pathToFileURL } = require('node:url');
  const { nodesFromMarkup } = await import(pathToFileURL(path.join(__dirname, '..', '..', 'renderer', 'social', 'core', 'markup-nodes.js')).href);
  const nodes = nodesFromMarkup(html, doc);
  for (const n of nodes) (parent || doc.body).appendChild(n);
  if (Array.isArray(doc.writes)) doc.writes.length = 0;
  return nodes;
}

/**
 * install(doc, extra) -> restore(). Puts the document, its window, Node and
 * CustomEvent on globalThis (the modules read them late, never at import).
 */
function install(doc, extra = {}) {
  const prev = new Map();
  const set = (k, v) => {
    prev.set(k, Object.getOwnPropertyDescriptor(globalThis, k));
    Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true, enumerable: true });
  };
  set('document', doc);
  set('window', doc.window);
  set('Node', FakeElement);
  set('CustomEvent', class { constructor(type, init) { this.type = type; Object.assign(this, init || {}); } });
  set('Event', class { constructor(type, init) { this.type = type; Object.assign(this, init || {}); } });
  for (const [k, v] of Object.entries(extra)) set(k, v);
  return () => {
    for (const [k, d] of prev) {
      if (d) Object.defineProperty(globalThis, k, d);
      else delete globalThis[k];
    }
  };
}

module.exports = { KitEl, KitDocument, mount, install };
