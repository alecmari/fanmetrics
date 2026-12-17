'use strict';

// helpers/glass-pilot-dom.js — a minimal hand-rolled DOM for the glass-pilot
// tests. The repo has no jsdom (and gets no new dependencies), so this models
// only what renderer/social/components/glass-pilot*.js touch: elements with
// attributes / classes / dataset / hidden, a small CSS selector engine (comma
// lists, descendant and child combinators, #id .class [attr] [attr="v"] tag),
// closest/matches/querySelectorAll, cloneNode, a controllable layout box, and
// a recording Element.animate stub.

const kebab = (s) => s.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase());

/* ── selector engine ─────────────────────────────────────────────────────── */

function parseCompound(src) {
  const c = { tag: null, id: null, classes: [], attrs: [] };
  const re = /(#[\w-]+|\.[\w-]+|\[[^\]]+\]|\*|[a-zA-Z][\w-]*)/g;
  let m;
  while ((m = re.exec(src))) {
    const t = m[1];
    if (t[0] === '#') c.id = t.slice(1);
    else if (t[0] === '.') c.classes.push(t.slice(1));
    else if (t[0] === '[') {
      const mm = /^\[\s*([\w-]+)\s*(?:=\s*"?([^"\]]*)"?)?\s*\]$/.exec(t);
      c.attrs.push({ name: mm[1], value: mm[2] === undefined ? null : mm[2] });
    } else if (t !== '*') c.tag = t.toUpperCase();
  }
  return c;
}

function parseComplex(src) {
  const items = [];
  let comb = ' ';
  const tokens = src.trim().replace(/\s*>\s*/g, ' > ').split(/\s+/).filter(Boolean);
  for (const tok of tokens) {
    if (tok === '>') { comb = '>'; continue; }
    items.push({ c: parseCompound(tok), comb });
    comb = ' ';
  }
  return items;
}

const cache = new Map();
function parseSelector(sel) {
  let p = cache.get(sel);
  if (!p) { p = sel.split(',').map(parseComplex); cache.set(sel, p); }
  return p;
}

function matchCompound(el, c) {
  if (c.tag && el.tagName !== c.tag) return false;
  if (c.id && el.id !== c.id) return false;
  for (const k of c.classes) if (!el.classList.contains(k)) return false;
  for (const a of c.attrs) {
    if (!el.hasAttribute(a.name)) return false;
    if (a.value !== null && el.getAttribute(a.name) !== a.value) return false;
  }
  return true;
}

function matchFrom(el, items, i) {
  if (!matchCompound(el, items[i].c)) return false;
  if (i === 0) return true;
  if (items[i].comb === '>') {
    const p = el.parentNode;
    return !!p && p.nodeType === 1 && matchFrom(p, items, i - 1);
  }
  for (let p = el.parentNode; p && p.nodeType === 1; p = p.parentNode) {
    if (matchFrom(p, items, i - 1)) return true;
  }
  return false;
}

/* ── nodes ───────────────────────────────────────────────────────────────── */

class FakeElement {
  constructor(tag, doc) {
    this.nodeType = 1;
    this.tagName = String(tag).toUpperCase();
    this.ownerDocument = doc;
    this.parentNode = null;
    this.childNodes = [];
    this._attrs = new Map();
    this.style = {};
    // Test-controlled layout: `box` feeds getBoundingClientRect, `laidOut`
    // decides whether getClientRects() is empty (display:none) or not.
    this.box = { left: 0, top: 0, width: 100, height: 50 };
    this.laidOut = true;
    this.animateCalls = [];
    const el = this;
    this.classList = {
      add(...n) { const s = new Set(el._classes()); n.forEach((x) => s.add(x)); el._attrs.set('class', [...s].join(' ')); },
      remove(...n) { const s = new Set(el._classes()); n.forEach((x) => s.delete(x)); el._attrs.set('class', [...s].join(' ')); },
      contains(n) { return el._classes().includes(n); },
    };
    this.dataset = new Proxy({}, {
      get: (_t, p) => (typeof p === 'string' && el._attrs.has('data-' + kebab(p)) ? el._attrs.get('data-' + kebab(p)) : undefined),
      set: (_t, p, v) => { el._attrs.set('data-' + kebab(p), String(v)); return true; },
    });
  }
  _classes() { return String(this._attrs.get('class') || '').split(/\s+/).filter(Boolean); }
  /** NamedNodeMap-ish: iterable { name, value } pairs (the ghost host mirrors <html>'s). */
  get attributes() { return [...this._attrs].map(([name, value]) => ({ name, value })); }
  /**
   * A shadow root that, like the real thing, is NOT in childNodes: document
   * queries never reach inside it. Tests read it back through `_shadow`.
   */
  attachShadow() {
    const root = new FakeElement('#shadow-root', this.ownerDocument);
    root.adoptedStyleSheets = [];
    this._shadow = root;
    return root;
  }
  get id() { return this._attrs.get('id') || ''; }
  set id(v) { this._attrs.set('id', String(v)); }
  get className() { return this._attrs.get('class') || ''; }
  set className(v) { this._attrs.set('class', String(v)); }
  get hidden() { return this._attrs.has('hidden'); }
  set hidden(v) { if (v) this._attrs.set('hidden', ''); else this._attrs.delete('hidden'); }
  get children() { return this.childNodes.slice(); }
  get isConnected() {
    let n = this;
    while (n.parentNode) n = n.parentNode;
    return n.nodeType === 9;
  }
  getAttribute(n) { return this._attrs.has(n) ? this._attrs.get(n) : null; }
  setAttribute(n, v) { this._attrs.set(n, String(v)); }
  removeAttribute(n) { this._attrs.delete(n); }
  hasAttribute(n) { return this._attrs.has(n); }
  appendChild(child) {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }
  removeChild(child) {
    const i = this.childNodes.indexOf(child);
    if (i >= 0) this.childNodes.splice(i, 1);
    child.parentNode = null;
    return child;
  }
  remove() { if (this.parentNode) this.parentNode.removeChild(this); }
  matches(sel) { return parseSelector(sel).some((items) => matchFrom(this, items, items.length - 1)); }
  closest(sel) {
    for (let n = this; n && n.nodeType === 1; n = n.parentNode) if (n.matches(sel)) return n;
    return null;
  }
  querySelectorAll(sel) {
    const out = [];
    const walk = (n) => {
      for (const c of n.childNodes) {
        if (c.matches(sel)) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  getBoundingClientRect() {
    const b = this.box;
    return { left: b.left, top: b.top, width: b.width, height: b.height, right: b.left + b.width, bottom: b.top + b.height };
  }
  getClientRects() { return this.laidOut ? [this.getBoundingClientRect()] : []; }
  cloneNode(deep) {
    const c = new FakeElement(this.tagName, this.ownerDocument);
    for (const [k, v] of this._attrs) c._attrs.set(k, v);
    Object.assign(c.style, this.style);
    c.box = { ...this.box };
    c.laidOut = this.laidOut;
    if (deep) for (const k of this.childNodes) c.appendChild(k.cloneNode(true));
    return c;
  }
  animate(keyframes, options) {
    this.animateCalls.push({ keyframes, options });
    const anim = { cancel() {}, finished: null };
    anim.finished = Promise.resolve(anim);
    return anim;
  }
  addEventListener() {}
  removeEventListener() {}
}

class FakeDocument {
  constructor() {
    this.nodeType = 9;
    this.parentNode = null;
    this.childNodes = [];
    this.documentElement = this.createElement('html');
    this.head = this.createElement('head');
    this.body = this.createElement('body');
    this.documentElement.appendChild(this.head);
    this.documentElement.appendChild(this.body);
    this.childNodes.push(this.documentElement);
    this.documentElement.parentNode = this;
    this.activeElement = null;
  }
  createElement(tag) { return new FakeElement(tag, this); }
  querySelectorAll(sel) { return this.documentElement.querySelectorAll(sel); }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  getElementById(id) { return this.querySelectorAll('#' + id)[0] || null; }
  addEventListener() {}
  removeEventListener() {}
}

/** h('div', { id: 'x', 'data-row': 'a' }, [child, ...]) */
function h(doc, tag, attrs = {}, kids = []) {
  const el = doc.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  for (const k of kids) el.appendChild(k);
  return el;
}

/* ── globals ─────────────────────────────────────────────────────────────── */

function makeLocalStorage(opts = {}) {
  const m = new Map();
  return {
    _m: m,
    getItem(k) { if (opts.throws) throw new Error('blocked'); return m.has(k) ? m.get(k) : null; },
    setItem(k, v) { if (opts.throws) throw new Error('blocked'); m.set(k, String(v)); },
    removeItem(k) { if (opts.throws) throw new Error('blocked'); m.delete(k); },
  };
}

/** Define globals; returns a restore() that puts the previous descriptors back. */
function setGlobals(map) {
  const prev = new Map();
  for (const [k, v] of Object.entries(map)) {
    prev.set(k, Object.getOwnPropertyDescriptor(globalThis, k));
    Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true, enumerable: true });
  }
  return () => {
    for (const [k, d] of prev) {
      if (d) Object.defineProperty(globalThis, k, d);
      else delete globalThis[k];
    }
  };
}

module.exports = { FakeElement, FakeDocument, h, makeLocalStorage, setGlobals };
