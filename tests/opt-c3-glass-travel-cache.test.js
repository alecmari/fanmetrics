// tests/opt-c3-glass-travel-cache.test.js — optimize-16 C3.
//
// glass.js applyScale used to call getComputedStyle six times per node per
// frame of a materialize.js travel. It now reads the static inputs once per
// travel (cached on the record, cleared by any rebuild/resolve) and the two
// ramped ones (--g-blur, --g-refract) from the surface's inline style. These
// tests pin that the filter attributes are unchanged by the cache and that a
// travel costs one computed-style read, not one per frame.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const glassUrl = 'file://' + path.resolve(ROOT, 'renderer', 'social', 'components', 'glass.js');

const SHEET = {
  '--g-refract': '1.9', '--g-bezel': '9', '--glass': '1', '--g-sat': '1.55',
  '--g-bright': '1.01', '--g-blur': '12px', '--g-thickness': '14', '--g-content': '0',
};

function mkStyle() {
  const p = new Map();
  return {
    setProperty(k, v) { p.set(k, String(v)); },
    removeProperty(k) { p.delete(k); },
    getPropertyValue(k) { return p.has(k) ? p.get(k) : ''; },
  };
}

function installDom() {
  const registry = [];
  const mkEl = (cls, tag) => {
    const classes = new Set(String(cls || '').split(/\s+/).filter(Boolean));
    const attrs = new Map();
    const el = {
      tagName: String(tag || 'div'),
      children: [],
      dataset: {},
      isConnected: true,
      _box: { left: 0, top: 0, width: 0, height: 0 },
      style: mkStyle(),
      classList: { contains: (c) => classes.has(c), add: (c) => classes.add(c), remove: (c) => classes.delete(c) },
      get className() { return [...classes].join(' '); },
      set className(v) { classes.clear(); String(v).split(/\s+/).filter(Boolean).forEach((x) => classes.add(x)); },
      get firstElementChild() { return el.children[0] || null; },
      insertBefore(child, before) {
        const i = before ? el.children.indexOf(before) : -1;
        if (i < 0) el.children.push(child); else el.children.splice(i, 0, child);
        child.isConnected = true; child.parentNode = el; return child;
      },
      appendChild(child) { el.children.push(child); child.isConnected = true; child.parentNode = el; return child; },
      querySelector(sel) {
        const s = String(sel);
        if (s.startsWith('.')) return el.children.find((c) => c.classList.contains(s.slice(1))) || null;
        return el.children.find((c) => c.tagName === s) || null;
      },
      querySelectorAll: () => [],
      setAttribute(k, v) { attrs.set(k, String(v)); },
      setAttributeNS(_n, k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
      removeAttribute(k) { attrs.delete(k); },
      remove() { el.isConnected = false; },
      getBoundingClientRect() { const b = el._box; return { ...b, right: b.left + b.width, bottom: b.top + b.height }; },
      get offsetWidth() { return el._box.width; },
      get offsetHeight() { return el._box.height; },
    };
    return el;
  };
  const html = mkEl('');
  html.getAttribute = () => null;
  globalThis.innerWidth = 1440;
  globalThis.innerHeight = 900;
  globalThis.document = {
    documentElement: html,
    body: mkEl('body'),
    createElement: (tag) => {
      const el = mkEl('', tag);
      if (String(tag).toLowerCase() === 'canvas') {
        el.getContext = () => ({
          createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
          putImageData: () => {},
        });
        el.toDataURL = () => 'data:image/png;base64,AA==';
      }
      return el;
    },
    createElementNS: (_ns, tag) => mkEl('', tag),
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: (sel) => (sel === '.lg[data-glass]' ? registry.slice() : []),
    addEventListener() {}, removeEventListener() {},
    hasFocus: () => true,
  };
  globalThis.window = globalThis;
  let reads = 0;
  globalThis.getComputedStyle = (el) => {
    reads += 1;
    return {
      borderTopLeftRadius: '16px',
      getPropertyValue: (k) => {
        const inline = el && el.style ? el.style.getPropertyValue(k) : '';
        return inline !== '' ? inline : (SHEET[k] !== undefined ? SHEET[k] : '');
      },
    };
  };
  globalThis.matchMedia = () => ({ matches: false, addEventListener() {}, addListener() {} });
  globalThis.CSS = { supports: () => true };
  globalThis.addEventListener = () => {};
  globalThis.removeEventListener = () => {};
  globalThis.requestAnimationFrame = (fn) => { fn(0); return 1; };
  globalThis.cancelAnimationFrame = () => {};
  return {
    reads: () => reads,
    add(cls, box) {
      const el = mkEl(cls);
      el.dataset.glass = '';
      el._box = { ...box };
      registry.push(el);
      return el;
    },
  };
}

async function freshGlass(tag) {
  return import(glassUrl + '?c3=' + tag);
}

test('C3 · a travel reads computed style once, and the filter attributes track the inline ramp exactly', async () => {
  const env = installDom();
  const glass = await freshGlass('travel');
  glass.initGlass();
  const pop = env.add('pop lg lg--overlay', { left: 300, top: 200, width: 280, height: 160 });
  glass.glassScan();

  const lens = pop.children.find((c) => c.classList.contains('lg__lens'));
  assert.ok(lens, 'the surface was mounted');
  const filterHost = { dm: null, gb: null };
  // The filter the engine built for this surface.
  const readFilter = () => {
    const defs = globalThis.document.body.children.find((c) => c.getAttribute && c.getAttribute('id') === 'lg-defs');
    const f = defs && defs.children[defs.children.length - 1];
    filterHost.dm = f && f.querySelector('feDisplacementMap');
    filterHost.gb = f && f.querySelector('feGaussianBlur');
  };
  readFilter();
  assert.ok(filterHost.dm && filterHost.gb, 'the lens filter exists');

  const before = env.reads();
  const frames = 12;
  for (let i = 0; i < frames; i++) {
    const t = i / (frames - 1);
    const refract = 1.9 * (0.3 + 0.7 * t);
    const blur = 12 * (0.35 + 0.65 * t);
    pop.style.setProperty('--g-refract', refract.toFixed(5));
    pop.style.setProperty('--g-blur', `${blur.toFixed(3)}px`);
    glass.glassRefreshTravel(pop);
    // What the pre-cache engine computed: refract × bezel × glass, and sigma
    // capped at 0.45 of the filter padding.
    assert.equal(filterHost.dm.getAttribute('scale'), String(parseFloat(refract.toFixed(5)) * 9 * 1));
    // pad for bezel 9 is 45, so the 0.45·pad cap (20.25) never binds here.
    assert.equal(filterHost.gb.getAttribute('stdDeviation'), parseFloat(blur.toFixed(3)).toFixed(2));
    // 2026-09-27 optimize-16 w2c: during a travel the lens is the frost recipe
    // (the ramped blur, no url(#…) displacement pass); the lensed filter —
    // whose attributes tracked the ramp above — lands at settle.
    assert.equal(lens.style.backdropFilter, `blur(${Math.min(12, parseFloat(blur.toFixed(3))).toFixed(2)}px) saturate(1.55) brightness(1.01)`);
  }
  assert.equal(env.reads() - before, 1, `one computed-style read for the whole ${frames}-frame travel`);

  // Settle (materialize.js runs a full refresh), then a new travel re-reads.
  pop.style.removeProperty('--g-refract');
  pop.style.removeProperty('--g-blur');
  glass.glassRefresh();
  const afterSettle = env.reads();
  pop.style.setProperty('--g-refract', '0.57');
  glass.glassRefreshTravel(pop);
  glass.glassRefreshTravel(pop);
  assert.equal(env.reads() - afterSettle, 1, 'the cache was cleared by the settle and refilled once');
  assert.equal(filterHost.dm.getAttribute('scale'), String(0.57 * 9 * 1));
  // …and a full refresh puts the lensed filter back on the resting surface.
  pop.style.removeProperty('--g-refract');
  glass.glassRefresh();
  assert.equal(lens.style.backdropFilter, `url(#${pop.dataset.lgId}) saturate(1.55) brightness(1.01)`);
});
