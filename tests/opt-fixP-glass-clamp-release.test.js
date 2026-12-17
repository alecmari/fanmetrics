// tests/opt-fixP-glass-clamp-release.test.js — optimize-16 Fix P (2026-09-24)
//
// Live bug: change the theme with the Appearance popover open and the frame is
// over the chrome plane's 25% (chrome ~16% + popover ~19%). applyGlass() clamps
// the chrome plane — and because the clamp was only ever decided inside
// applyGlass(), and nothing re-resolves when a popover CLOSES, the sidebar and
// top-bar pills stayed matte until reload.
//
// These tests close the popover WITHOUT calling applyGlass() and require the
// engine to lift the clamp on its own. The DOM shim is tests/f26-budget-clamp's.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const rendererUrl = (rel) => 'file://' + path.resolve(ROOT, 'renderer', 'social', rel);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const ALL_SHIM_NODES = [];
function installDom() {
  for (const n of ALL_SHIM_NODES) {
    n.isConnected = false;
    for (const c of n.children) c.isConnected = false;
  }
  const registry = [];
  const mkEl = (cls) => {
    const classes = new Set(String(cls).split(/\s+/).filter(Boolean));
    const el = {
      tagName: 'DIV',
      children: [],
      dataset: {},
      isConnected: true,
      _box: { left: 0, top: 0, width: 0, height: 0 },
      style: { setProperty() {}, removeProperty() {}, getPropertyValue: () => '' },
      classList: {
        contains: (c) => classes.has(c),
        add: (...c) => c.forEach((x) => classes.add(x)),
        remove: (...c) => c.forEach((x) => classes.delete(x)),
      },
      get className() { return [...classes].join(' '); },
      set className(v) { classes.clear(); String(v).split(/\s+/).filter(Boolean).forEach((x) => classes.add(x)); },
      get firstElementChild() { return el.children[0] || null; },
      insertBefore(child, before) {
        const i = before ? el.children.indexOf(before) : -1;
        if (i < 0) el.children.push(child); else el.children.splice(i, 0, child);
        child.isConnected = true;
        return child;
      },
      appendChild(child) { el.children.push(child); child.isConnected = true; return child; },
      querySelector(sel) {
        const want = String(sel).replace(/^\./, '');
        return el.children.find((c) => c.classList.contains(want)) || null;
      },
      querySelectorAll: () => [],
      setAttribute() {},
      setAttributeNS() {},
      getAttribute: () => null,
      removeAttribute() {},
      remove() {},
      getBoundingClientRect() {
        const b = el._box;
        return { ...b, right: b.left + b.width, bottom: b.top + b.height };
      },
      get offsetWidth() { return el._box.width; },
      get offsetHeight() { return el._box.height; },
    };
    return el;
  };
  globalThis.innerWidth = 1440;
  globalThis.innerHeight = 900;
  const rootStyle = {
    _p: new Map(),
    setProperty(k, v) { this._p.set(k, v); },
    removeProperty(k) { this._p.delete(k); },
    getPropertyValue(k) { return this._p.get(k) || ''; },
  };
  const html = { dataset: {}, style: rootStyle, classList: { contains: () => false }, getAttribute: () => null };
  globalThis.document = {
    documentElement: html,
    body: mkEl('body'),
    // A canvas the displacement-map generator can actually draw into. The maps
    // are not what this file is about, but glass.js legitimately builds them
    // and a shim that made it throw would be testing the shim.
    createElement: (tag) => {
      const el = mkEl('');
      if (String(tag).toLowerCase() === 'canvas') {
        el.getContext = () => ({
          createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
          putImageData: () => {},
        });
        el.toDataURL = () => 'data:image/png;base64,AA==';
      }
      return el;
    },
    createElementNS: () => mkEl(''),
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: (sel) => (sel === '.lg[data-glass]' ? registry.slice() : []),
    addEventListener() {}, removeEventListener() {},
    hasFocus: () => true,
  };
  globalThis.window = globalThis;
  globalThis.getComputedStyle = () => ({ getPropertyValue: () => '', borderTopLeftRadius: '12px' });
  globalThis.matchMedia = () => ({ matches: false, addEventListener() {}, addListener() {} });
  // Without this the resolver takes its "this platform cannot composite a
  // backdrop filter at all" branch, forces matte, and every surface goes
  // inactive — which would make the budget green for the wrong reason and this
  // whole file vacuous.
  globalThis.CSS = { supports: () => true };
  globalThis.addEventListener = () => {};
  globalThis.removeEventListener = () => {};
  globalThis.requestAnimationFrame = (fn) => { fn(0); return 1; };
  globalThis.cancelAnimationFrame = () => {};
  globalThis.setTimeout = globalThis.setTimeout;
  return {
    html,
    add(cls, box) {
      const el = mkEl(cls);
      registry.push(el);
      ALL_SHIM_NODES.push(el);
      el._box = { ...(box || { left: 0, top: 0, width: 0, height: 0 }) };
      return el;
    },
  };
}

// The live geometry, at 1440×900: sidebar plate + seven top-bar capsules
// (~16% of the viewport), and the Appearance popover (~19%, charged to the
// chrome plane — it is .lg--overlay, not .lg--sheet).
const CHROME = [
  { left: 12, top: 60, width: 220, height: 800 },   // sidebar plate ≈ 13.6%
  { left: 90, top: 12, width: 120, height: 36 },
  { left: 1000, top: 12, width: 36, height: 36 },
  { left: 1040, top: 12, width: 130, height: 36 },
  { left: 1180, top: 12, width: 36, height: 36 },
  { left: 1220, top: 12, width: 36, height: 36 },
  { left: 1260, top: 12, width: 36, height: 36 },
  { left: 1300, top: 12, width: 36, height: 36 },
];
const POPOVER = { left: 900, top: 56, width: 380, height: 650 }; // ≈ 19%

function frame(env) {
  const chrome = CHROME.map((b, i) => env.add(i ? 'cpill lg' : 'sb-plate lg lg--chrome', b));
  const pop = env.add('pop lg lg--overlay', POPOVER);
  return { chrome, pop };
}

test('Fix P · premise: a resolve with the popover open clamps the chrome plane', async () => {
  const env = installDom();
  const glass = await import(rendererUrl('components/glass.js'));
  frame(env);
  glass.initGlass({ level: 0.7 });
  const out = glass.applyGlass(); // the theme change while Appearance is open
  assert.equal(out.clamp.plane, 'chrome', `chrome plane clamped (got ${JSON.stringify(out.clamp)})`);
});

test('Fix P · closing the popover lifts the clamp with NO applyGlass() call', async () => {
  const env = installDom();
  const glass = await import(rendererUrl('components/glass.js'));
  const { pop } = frame(env);
  glass.initGlass({ level: 0.7 });
  glass.glassScan();
  assert.equal(glass.applyGlass().clamp.plane, 'chrome', 'clamped while the popover is open');

  // The popover closes: hidden → 0×0. Nobody tells glass.js.
  pop._box = { left: 0, top: 0, width: 0, height: 0 };

  // The watch (500ms) notices, prices the frame unclamped, and re-resolves.
  await sleep(900);
  assert.equal(glass.glassClamp().plane, null,
    'the chrome regained its material after the transient overlay closed');
  assert.equal(glass.glassBudget().over, false, 'and the budget is green');
  assert.ok(glass.glassBudget().area > 0.1, 'with the chrome plane charged again (it is live, not held)');
});

test('Fix P · any measurement after the close lifts the clamp promptly', async () => {
  const env = installDom();
  const glass = await import(rendererUrl('components/glass.js'));
  const { pop } = frame(env);
  glass.initGlass({ level: 0.7 });
  glass.glassScan();
  assert.equal(glass.applyGlass().clamp.plane, 'chrome');
  pop._box = { left: 0, top: 0, width: 0, height: 0 };
  glass.areaBudget(); // e.g. a glassSettle/glassScan from the next overlay or render
  await sleep(10);
  assert.equal(glass.glassClamp().plane, null, 'released on the next tick, not the next reload');
});

test('Fix P · while the frame is still over, the clamp HOLDS (no resolve loop)', async () => {
  const env = installDom();
  const glass = await import(rendererUrl('components/glass.js'));
  frame(env);
  glass.initGlass({ level: 0.7 });
  glass.glassScan();
  assert.equal(glass.applyGlass().clamp.plane, 'chrome');
  let resolves = 0;
  const html = env.html;
  const orig = html.style.setProperty.bind(html.style);
  html.style.setProperty = (k, v) => { if (k === '--glass') resolves += 1; orig(k, v); };
  await sleep(1200);
  assert.equal(glass.glassClamp().plane, 'chrome', 'still over with the popover open, so still clamped');
  assert.equal(resolves, 0, 'and the watch only measured — it never re-resolved an unaffordable frame');
});
