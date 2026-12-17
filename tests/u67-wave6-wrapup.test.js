'use strict';

// U6.7 — Wave 6's wrap-up: the three items the wave's earlier units discovered
// or deferred, each in a file no other unit owned.
//
//   1 · THE DRAWER CLOSE IS A REVERSAL AGAIN. 00-base.css has declared
//       `.drawer.is-closing` / `.drawer-backdrop.is-closing` since W-MOTION T2
//       — an exact reverse of the entrance, in tokens — and NOTHING ever added
//       the class, so the drawer slid in and vanished. The gates here hold the
//       wiring shut: the live nodes are marked, the unmount is DEFERRED to
//       `animationend`, a backstop resolves a close the event never resolved,
//       and the classification is honest — a dismissal the user watched plays
//       its exit, a navigation that supersedes the whole surface does not.
//       W6-EXIT item 1: D-18 removed the drawer's last live opener when
//       Content's chassis took over post detail. 1.9 Plan A (R12) then removed
//       the unreachable drawer itself with core/drawer-exit.js, and with them
//       the U6.7-1..8 and U6.7-10 choreography gates. U6.7-9 stays: the
//       `.drawer.is-closing` CSS it pins is a shared drawer rule, not
//       `.post-drawer`.
//
//   2 · THE ENGINE HAS AN AXIS. components/liquid-indicator.js is a
//       ONE-DIMENSIONAL edge-pair engine, so a vertical consumer costs an
//       option, not a second engine. `axis: 'y'` flips the measured dimension
//       and the written channel; the damped math is untouched, and the
//       horizontal default is byte-identical (U6.1's and U6.6's own suites run
//       unmodified beside this one, which is the real proof of that).
//
//   3 · TWO VERTICAL CONSUMERS. Settings' rail edge and the palette's active
//       row, both of which SNAPPED for U6.1's exact reason — the nodes are
//       rebuilt from a string, so there was nothing for a CSS transition to
//       live on. The palette adds the one classification a fixed tablist never
//       needed: a list whose MEMBERSHIP changes must snap, not travel.
//
// The harness is hand-built (no jsdom in this repo), deliberately minimal, and
// implements only the DOM surface these modules are allowed to touch.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '..');
const IND_PATH = path.join(ROOT, 'renderer', 'social', 'components', 'liquid-indicator.js');
const RAIL_PATH = path.join(ROOT, 'renderer', 'social', 'screens', 'settings', 'rail.js');
const PAL_PATH = path.join(ROOT, 'renderer', 'social', 'components', 'command-palette.js');
const APP_PATH = path.join(ROOT, 'renderer', 'social', 'app.js');
const BASE_CSS = path.join(ROOT, 'renderer', 'social', 'styles', '00-base.css');
const SET_CSS = path.join(ROOT, 'renderer', 'social', 'styles', '20-settings.css');
const PAL_CSS = path.join(ROOT, 'renderer', 'social', 'styles', '10-command-palette.css');
const BUNDLE = path.join(ROOT, 'renderer', 'social', 'styles.css');

const read = (p) => fs.readFileSync(p, 'utf8');

let bust = 0;
function freshImport(file) {
  bust += 1;
  return import(`${pathToFileURL(file).href}?u67=${bust}`);
}

/* ═══════════════════════════════════════════════════════════════════════════
   THE HARNESS
   ═══════════════════════════════════════════════════════════════════════════ */

function makeEl(tag, opts) {
  const o = opts || {};
  const el = {
    tag,
    className: o.className || '',
    _attrs: { ...(o.attrs || {}) },
    _id: o.id || '',
    dataset: {},
    children: [],
    parent: null,
    style: {},
    scrollTop: o.scrollTop || 0,
    scrollLeft: o.scrollLeft || 0,
    _box: o.box || { left: 0, width: 0, top: 0, height: 0 },
    _listeners: new Map(),
    get firstChild() { return this.children[0] || null; },
    set innerHTML(v) { if (!v) this.children = []; },
    get innerHTML() { return this.children.length ? '…' : ''; },
    classList: {
      add(name) {
        const cur = String(el.className || '').split(/\s+/).filter(Boolean);
        if (!cur.includes(name)) { cur.push(name); el.className = cur.join(' '); }
      },
      contains(name) {
        return String(el.className || '').split(/\s+/).includes(name);
      },
    },
    addEventListener(type, fn) {
      if (!this._listeners.has(type)) this._listeners.set(type, []);
      this._listeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = this._listeners.get(type) || [];
      const i = list.indexOf(fn);
      if (i >= 0) list.splice(i, 1);
    },
    emit(type, ev) {
      for (const fn of (this._listeners.get(type) || []).slice()) fn({ type, target: this, ...(ev || {}) });
    },
    getAttribute(name) {
      return Object.prototype.hasOwnProperty.call(this._attrs, name) ? this._attrs[name] : null;
    },
    setAttribute(name, value) { this._attrs[name] = String(value); },
    getBoundingClientRect() {
      return {
        left: this._box.left || 0,
        width: this._box.width || 0,
        top: this._box.top || 0,
        height: this._box.height || 0,
      };
    },
    matches(sel) {
      if (sel.startsWith('#')) return this._id === sel.slice(1);
      if (sel.startsWith('.')) return String(this.className).split(/\s+/).includes(sel.slice(1));
      return this.tag === sel;
    },
    closest(sel) {
      let n = this;
      while (n) {
        if (n.matches(sel)) return n;
        n = n.parent;
      }
      return null;
    },
    _walk(out) {
      for (const c of this.children) { out.push(c); c._walk(out); }
      return out;
    },
    querySelectorAll(sel) { return this._walk([]).filter((n) => n.matches(sel)); },
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
    appendChild(child) { child.parent = this; this.children.push(child); return child; },
    insertBefore(child, ref) {
      child.parent = this;
      const i = this.children.indexOf(ref);
      this.children.splice(i < 0 ? this.children.length : i, 0, child);
      return child;
    },
  };
  return el;
}

/** A vertical list container: rows stacked, unequal heights, a real gap. */
const ROWS = [
  { id: 'general', top: 0, height: 30 },
  { id: 'appearance', top: 32, height: 30 },
  { id: 'personas', top: 64, height: 44 },
  { id: 'danger', top: 110, height: 30 },
];

function buildRail(activeId, opts) {
  const o = opts || {};
  const nav = makeEl('nav', { className: 'sn-rail', box: { top: 0, height: 160, left: 0, width: 220 } });
  const scroll = makeEl('div', { className: 'sn-rail__scroll', box: { top: 0, height: 160, left: 0, width: 220 } });
  scroll.scrollTop = o.scrollTop || 0;
  nav.appendChild(scroll);
  scroll.appendChild(makeEl('span', { className: 'tab-liquid', attrs: { 'aria-hidden': 'true' } }));
  for (const r of ROWS) {
    const attrs = { 'data-id': r.id, 'data-action': 'rail' };
    if (r.id === activeId) attrs['aria-current'] = 'page';
    scroll.appendChild(makeEl('button', {
      className: 'sn-item',
      attrs,
      // A scrolled container reports its rows' VIEWPORT delta, which is the
      // content offset minus the scroll — the engine has to add it back.
      box: { top: r.top - (o.scrollTop || 0), height: r.height, left: 0, width: 220 },
    }));
  }
  return nav;
}

function installDom(opts) {
  const o = opts || {};
  let clock = 0;
  const frames = [];
  const listeners = new Map();
  let root = null;

  const doc = {
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    createElement(tag) { return makeEl(tag, {}); },
    querySelectorAll(sel) { return root ? root._walk([root]).filter((n) => n.matches(sel)) : []; },
    querySelector(sel) { return doc.querySelectorAll(sel)[0] || null; },
  };

  globalThis.document = doc;
  globalThis.window = { addEventListener: (t, f) => doc.addEventListener(t, f) };
  globalThis.addEventListener = () => {};
  globalThis.performance = { now: () => clock };
  globalThis.requestAnimationFrame = (fn) => { frames.push(fn); return frames.length; };
  globalThis.cancelAnimationFrame = (id) => { if (id) frames[id - 1] = null; };
  globalThis.matchMedia = (q) => ({
    matches: q === '(prefers-reduced-motion: reduce)' ? !!o.reducedMotion : false,
    addEventListener() {},
  });
  globalThis.getComputedStyle = () => ({
    getPropertyValue: (p) => {
      // 1.9 Plan B Task 5: the indicator reads --dur (was --dur-tab-marker);
      // closes and the Reduce Motion fade read --dur-fast (was overlay-close / rm-fade).
      if (p === '--dur') return o.durToken === undefined ? '0.21s' : o.durToken;
      if (p === '--dur-fast') return o.closeToken === undefined ? '0.15s' : o.closeToken;
      return '';
    },
  });

  return {
    get clock() { return clock; },
    mount(el) { root = el; return el; },
    advance(ms) { clock += ms; },
    flush() {
      const batch = frames.splice(0, frames.length);
      let ran = 0;
      for (const fn of batch) { if (fn) { fn(clock); ran += 1; } }
      return ran;
    },
    key(name, target) {
      for (const fn of (listeners.get('keydown') || []).slice()) fn({ key: name, target });
    },
    click(el) {
      for (const fn of (listeners.get('click') || []).slice()) fn({ target: el });
    },
    get indicator() { return root.querySelector('.tab-liquid') || root.querySelector('.pal-liquid'); },
  };
}

/** Read the vertical edge pair the engine last wrote. */
function yEdges(el) {
  const m = /translate3d\(0, (-?[\d.]+)px, 0\) scaleY\((-?[\d.]+)\)/.exec(el.style.transform || '');
  assert.ok(m, `expected a vertical transform, got ${JSON.stringify(el.style.transform)}`);
  const base = parseFloat(el.style.height);
  const l = parseFloat(m[1]);
  const s = parseFloat(m[2]);
  return { l, r: l + base * s, h: base * s, scale: s };
}

function rowEdges(id) {
  const r = ROWS.find((x) => x.id === id);
  return { l: r.top, r: r.top + r.height };
}

/* ═══════════════════════════════════════════════════════════════════════════
   1 · THE DRAWER CLOSE IS A REVERSAL AGAIN
   ═══════════════════════════════════════════════════════════════════════════ */

test('U6.7-9 the declared exit is the entrance reversed, and it is all tokens', () => {
  const css = read(BASE_CSS);
  const closing = /\.drawer\.is-closing\s*\{([^}]*)\}/.exec(css);
  assert.ok(closing, '.drawer.is-closing must still be declared');
  assert.match(closing[1], /animation:\s*slideOut var\(--dur-fast\) var\(--ease-exit\)/);
  const backdrop = /\.drawer-backdrop\.is-closing\s*\{([^}]*)\}/.exec(css);
  assert.ok(backdrop, '.drawer-backdrop.is-closing must still be declared');
  assert.match(backdrop[1], /animation:\s*fadeOut var\(--dur-fast\) var\(--ease-exit\)/);

  // The reversal itself: slideOut's FROM/TO are slideIn's TO/FROM, and both
  // read the same distance token, so open and close are exact reverses.
  const inKf = /@keyframes slideIn \{([^}]*\}[^}]*)\}/.exec(css);
  const outKf = /@keyframes slideOut \{([^}]*\}[^}]*)\}/.exec(css);
  assert.ok(inKf && outKf);
  assert.match(inKf[1], /from \{ transform: translateX\(var\(--dist-drawer-enter\)\); opacity: 0; \}/);
  assert.match(outKf[1], /to \{ transform: translateX\(var\(--dist-drawer-enter\)\); opacity: 0;/);
  assert.match(outKf[1], /from \{ transform: translateX\(0\); opacity: 1;/);
});

/* ═══════════════════════════════════════════════════════════════════════════
   2 · THE ENGINE'S AXIS
   ═══════════════════════════════════════════════════════════════════════════ */

async function mountRail(dom, spec, activeId, opts) {
  const mod = await freshImport(IND_PATH);
  mod.registerTablist({
    id: 'test-rail',
    selector: '.sn-rail__scroll',
    itemSelector: '.sn-item',
    currentAttr: 'aria-current',
    currentValue: 'page',
    keyAttr: 'data-id',
    axis: 'y',
    ...(spec || {}),
  });
  dom.mount(buildRail(activeId, opts));
  mod.syncLiquidIndicator();
  return mod;
}

test('U6.7-11 axis:y measures TOP/HEIGHT and writes translateY + scaleY', async () => {
  const dom = installDom({});
  await mountRail(dom, {}, 'appearance');
  const el = dom.indicator;
  assert.match(el.style.transform, /^translate3d\(0, /, 'the offset is on Y');
  assert.match(el.style.transform, /scaleY\(/, 'the scale is on Y');
  assert.ok(!/scaleX/.test(el.style.transform), 'never the X channel');
  assert.equal(el.style.height, '30.00px', 'the laid-out measure is height, not width');
  assert.equal(el.style.width, undefined, 'width is never written on a vertical list');
  const e = yEdges(el);
  assert.ok(Math.abs(e.l - rowEdges('appearance').l) < 0.01);
  assert.ok(Math.abs(e.r - rowEdges('appearance').r) < 0.01);
});

test('U6.7-12 a vertical travel elongates, never overshoots, and settles exactly', async () => {
  const dom = installDom({});
  const mod = await mountRail(dom, {}, 'general');
  const el0 = dom.indicator;
  assert.ok(Math.abs(yEdges(el0).l - rowEdges('general').l) < 0.01);

  // Activation: a click on a rail item, then the render that follows it —
  // BRAND-NEW NODES, exactly as `#app.innerHTML = …` produces.
  dom.click(dom.indicator.parent.querySelectorAll('.sn-item')[2]);
  dom.mount(buildRail('personas'));
  mod.syncLiquidIndicator();

  const from = rowEdges('general');
  const to = rowEdges('personas');
  let maxStretch = 0;
  let prevL = from.l;
  for (let t = 0; t < 210; t += 15) {
    dom.advance(15);
    dom.mount(buildRail('personas'));
    mod.syncLiquidIndicator();
    dom.flush();
    const e = yEdges(dom.indicator);
    // Never past the target, in either edge (critically damped, ζ=1).
    assert.ok(e.l <= to.l + 0.01 && e.r <= to.r + 0.01, `overshoot at t=${t}: ${JSON.stringify(e)}`);
    assert.ok(e.l >= from.l - 0.01, 'the trailing edge never runs backwards');
    assert.ok(e.l >= prevL - 0.01, 'monotonic');
    prevL = e.l;
    maxStretch = Math.max(maxStretch, e.h);
  }
  // It really did stretch — the leading edge left before the trailing one.
  assert.ok(maxStretch > Math.max(from.r - from.l, to.r - to.l) + 2, `no elongation (peak ${maxStretch})`);

  dom.advance(400);
  dom.flush();
  const settled = yEdges(dom.indicator);
  assert.ok(Math.abs(settled.l - to.l) < 0.01 && Math.abs(settled.r - to.r) < 0.01);
  assert.ok(Math.abs(settled.scale - 1) < 0.0001, 'no residual stretch is left standing');
});

test('U6.7-13 a vertical interrupt continues from the VISIBLE position', async () => {
  const dom = installDom({});
  const mod = await mountRail(dom, {}, 'general');
  dom.click(dom.indicator.parent.querySelectorAll('.sn-item')[3]);
  dom.mount(buildRail('danger'));
  mod.syncLiquidIndicator();
  dom.advance(60);
  dom.flush();
  const mid = yEdges(dom.indicator);
  assert.ok(mid.l > rowEdges('general').l && mid.l < rowEdges('danger').l, 'mid-flight');

  // A second activation, back the other way.
  dom.click(dom.indicator.parent.querySelectorAll('.sn-item')[0]);
  dom.mount(buildRail('general'));
  mod.syncLiquidIndicator();
  const resumed = yEdges(dom.indicator);
  assert.ok(Math.abs(resumed.l - mid.l) < 0.6, `bent from ${mid.l}, not teleported (got ${resumed.l})`);
});

test('U6.7-14 a vertical re-render WITHOUT an activation snaps', async () => {
  const dom = installDom({});
  const mod = await mountRail(dom, {}, 'general');
  // A deep link / a data tick that changed the section: no click, no key.
  dom.mount(buildRail('danger'));
  mod.syncLiquidIndicator();
  const e = yEdges(dom.indicator);
  assert.ok(Math.abs(e.l - rowEdges('danger').l) < 0.01);
  assert.ok(Math.abs(e.scale - 1) < 0.0001, 'a snap is never mid-stretch');
});

test('U6.7-15 reduced motion snaps on the vertical axis too', async () => {
  const dom = installDom({ reducedMotion: true });
  const mod = await mountRail(dom, {}, 'general');
  dom.click(dom.indicator.parent.querySelectorAll('.sn-item')[2]);
  dom.mount(buildRail('personas'));
  mod.syncLiquidIndicator();
  const e = yEdges(dom.indicator);
  assert.ok(Math.abs(e.l - rowEdges('personas').l) < 0.01);
  assert.ok(Math.abs(e.scale - 1) < 0.0001);
});

test('U6.7-16 a SCROLLED container is measured in content coordinates', async () => {
  const dom = installDom({});
  // The rail is scrolled 40px; the rows report a viewport delta 40px smaller.
  await mountRail(dom, {}, 'personas', { scrollTop: 40 });
  const e = yEdges(dom.indicator);
  // The indicator is positioned against the CONTENT origin, so the scroll term
  // has to be added back or it would park 40px too high.
  assert.ok(Math.abs(e.l - rowEdges('personas').l) < 0.01, `got ${e.l}, want ${rowEdges('personas').l}`);
});

test('U6.7-17 the axis DEFAULTS to x — a registration that never names it is unchanged', async () => {
  const dom = installDom({});
  const mod = await freshImport(IND_PATH);
  mod.registerTablist({ id: 'test-h', selector: '.hbar', itemSelector: '.hitem' });
  const bar = makeEl('nav', { className: 'hbar', box: { left: 0, width: 200, top: 0, height: 30 } });
  bar.appendChild(makeEl('span', { className: 'tab-liquid', attrs: { 'aria-hidden': 'true' } }));
  bar.appendChild(makeEl('button', {
    className: 'hitem',
    attrs: { 'aria-current': 'page' },
    box: { left: 10, width: 40, top: 0, height: 30 },
  }));
  dom.mount(bar);
  mod.syncLiquidIndicator();
  const el = bar.querySelector('.tab-liquid');
  assert.match(el.style.transform, /^translate3d\(10\.00px, 0, 0\) scaleX\(1\.00000\)$/);
  assert.equal(el.style.width, '40.00px');
  assert.equal(el.style.height, undefined, 'height is never written on a horizontal list');
});

/* ═══════════════════════════════════════════════════════════════════════════
   3a · THE SETTINGS RAIL
   ═══════════════════════════════════════════════════════════════════════════ */

// 2026-09-24 optimize-16 Rail Q: the Settings list moved into the one app sidebar, whose
// `#tabs` is ALREADY the vertical tablist (layout/shell.js registerTablist 'chrome-tabs',
// axis 'y', keyAttr 'data-nav-id'). U6.7-18/19 now pin that the list rides that registration.
test('U6.7-18 the rail registers itself as a VERTICAL tablist against its real markup', () => {
  const src = read(RAIL_PATH);
  const shell = read(path.join(ROOT, 'renderer', 'social', 'layout', 'shell.js'));
  assert.match(src, /import \{ liquidReadyAttr \} from '\.\.\/\.\.\/components\/liquid-indicator\.js';/);
  assert.match(src, /<nav id="tabs" aria-label="Settings sections"\$\{liquidReadyAttr\(\)\}>/,
    'the list container is the sidebar tablist and carries the pre-stamp');
  assert.match(shell, /registerTablist\(\{ id: 'chrome-tabs', selector: '#tabs', axis: 'y', keyAttr: 'data-nav-id' \}\);/);
  assert.match(src, /data-nav-id="settings-\$\{escapeHtml\(it\.id\)\}"/, 'each row has its own identity');
  assert.match(src, /aria-current="page"/);
});

test('U6.7-19 the rail EMITS its indicator: first child, aria-hidden, no aria touched', () => {
  const src = read(RAIL_PATH);
  // 2026-09-24 optimize-16 Rail Q: the indicator is the first child of the sidebar's #tabs.
  const nav = /<nav id="tabs" aria-label="Settings sections"[^]*?'<span class="tab-liquid" aria-hidden="true"><\/span>'/.exec(src);
  assert.ok(nav, 'the indicator is the first child of the list container');
  assert.match(src, /class="tab-liquid" aria-hidden="true"/);
  // The rail's accessible semantics are exactly as they were: role-free nav,
  // aria-label, aria-current on the selected item.
  assert.match(src, /aria-label="Settings sections"/);
});

// 2026-09-25 optimize-16 w1a: the Settings rail and its own edge indicator
// are gone — the list is drawn in the one app sidebar, whose liquid indicator
// (03-sidebar.css) is the only one. Settings CSS declares none.
test('U6.7-20 Settings declares no second selection indicator; the sidebar\'s is the only one', () => {
  const css = read(SET_CSS);
  assert.ok(!/\.sn-rail \.tab-liquid/.test(css), 'no Settings-owned rail indicator');
  assert.ok(!/\.sn-item\.sn-on/.test(css), 'no Settings-owned selected row');
});

/* ═══════════════════════════════════════════════════════════════════════════
   3b · THE COMMAND PALETTE
   ═══════════════════════════════════════════════════════════════════════════ */

const PAL_ROWS = [
  { key: 'route:today', top: 0, height: 34 },
  { key: 'route:music', top: 36, height: 34 },
  { key: 'release:99', top: 72, height: 34 },
];

function buildPalette(rows, activeKey) {
  const dialog = makeEl('div', { className: 'pal-dialog', box: { top: 0, height: 300, left: 0, width: 520 } });
  const box = makeEl('div', { className: 'pal-listbox', box: { top: 0, height: 200, left: 0, width: 520 } });
  dialog.appendChild(box);
  box.appendChild(makeEl('span', { className: 'pal-liquid', attrs: { 'aria-hidden': 'true' } }));
  for (const r of rows) {
    box.appendChild(makeEl('button', {
      className: `pal-item${r.key === activeKey ? ' pal-active' : ''}`,
      attrs: { 'data-pal-key': r.key, 'aria-selected': r.key === activeKey ? 'true' : 'false' },
      box: { top: r.top, height: r.height, left: 0, width: 520 },
    }));
  }
  return { dialog, box };
}

async function mountPalette(dom, rows, activeKey) {
  const mod = await freshImport(IND_PATH);
  mod.registerTablist({
    id: 'palette-rows',
    selector: '.pal-listbox',
    itemSelector: '.pal-item',
    currentAttr: 'aria-selected',
    currentValue: 'true',
    keyAttr: 'data-pal-key',
    keys: ['ArrowDown', 'ArrowUp'],
    keyScope: '.pal-dialog',
    stableListOnly: true,
    indicatorClass: 'pal-liquid',
    axis: 'y',
  });
  const built = buildPalette(rows, activeKey);
  dom.mount(built.dialog);
  mod.syncLiquidIndicator();
  return { mod, built };
}

function palIndicator(dialog) { return dialog.querySelector('.pal-liquid'); }

test('U6.7-21 the palette registers as a vertical listbox against its real markup', () => {
  const src = read(PAL_PATH);
  const reg = /registerTablist\(\{([\s\S]*?)\}\);/.exec(src);
  assert.ok(reg, 'the palette must register');
  assert.match(reg[1], /id: 'palette-rows'/);
  assert.match(reg[1], /selector: '\.pal-listbox'/);
  assert.match(reg[1], /itemSelector: '\.pal-item'/);
  assert.match(reg[1], /currentAttr: 'aria-selected'/);
  assert.match(reg[1], /axis: 'y'/);
  assert.match(reg[1], /stableListOnly: true/);
  // The markup really carries what the spec names: the rows' aria-selected and
  // the stable key, and the indicator inside the listbox.
  assert.match(src, /aria-selected="\$\{isActive \? 'true' : 'false'\}"/);
  assert.match(src, /data-pal-key="\$\{escapeHtml\(_entryKey\(entry\)\)\}"/);
  assert.match(src, /<span class="pal-liquid" aria-hidden="true"><\/span>/);
});

test('U6.7-22 an ARROW STEP inside a stable list travels', async () => {
  const dom = installDom({});
  const { mod, built } = await mountPalette(dom, PAL_ROWS, 'route:today');
  // The arrow lands on the SEARCH INPUT, a sibling of the listbox — which is
  // why the key scope is the dialog, not the list.
  const input = built.dialog.appendChild(makeEl('input', { className: 'pal-search-input' }));
  dom.key('ArrowDown', input);
  const next = buildPalette(PAL_ROWS, 'route:music');
  dom.mount(next.dialog);
  mod.syncLiquidIndicator();

  const e = palIndicator(next.dialog);
  const at = yEdges(e);
  assert.ok(at.l < 36 - 0.5, `a travel starts from the row it left (got ${at.l})`);
  // A 400ms gap is a blocked-render case, not 400ms of visible presentation.
  // The engine intentionally holds the last painted frame and queues a fresh
  // rAF; prove that hold first, then drive ordinary presentation frames until
  // the resumed travel reaches its exact target.
  dom.advance(400);
  dom.flush();
  const held = yEdges(palIndicator(next.dialog));
  assert.ok(Math.abs(held.l - at.l) < 0.01, 'a blocked frame holds the last painted row');
  for (let frame = 0; frame < 16; frame += 1) {
    dom.advance(16);
    dom.flush();
  }
  const settled = yEdges(palIndicator(next.dialog));
  assert.ok(Math.abs(settled.l - 36) < 0.01, 'and lands exactly on the new row');
});

test('U6.7-23 THE STABLE-LIST RULE — a filter re-render snaps, it never travels', async () => {
  // (a) a different LIST (fewer rows, different first row) snaps even though an
  //     arrow was armed a moment earlier.
  const dom = installDom({});
  const { mod, built } = await mountPalette(dom, PAL_ROWS, 'route:today');
  const input = built.dialog.appendChild(makeEl('input', { className: 'pal-search-input' }));
  dom.key('ArrowDown', input);
  const filtered = buildPalette([{ key: 'release:99', top: 0, height: 34 }], 'release:99');
  dom.mount(filtered.dialog);
  mod.syncLiquidIndicator();
  const e = yEdges(palIndicator(filtered.dialog));
  assert.ok(Math.abs(e.scale - 1) < 0.0001, 'a snap, not a stretch');
  assert.ok(Math.abs(e.l - 0) < 0.01);

  // (b) same count and same first row, but the PREVIOUSLY ACTIVE row is gone:
  //     there is no origin row to leave, so it snaps.
  const dom2 = installDom({});
  const rowsB = [
    { key: 'route:today', top: 0, height: 34 },
    { key: 'route:music', top: 36, height: 34 },
  ];
  const p2 = await mountPalette(dom2, rowsB, 'route:music');
  const in2 = p2.built.dialog.appendChild(makeEl('input', { className: 'pal-search-input' }));
  dom2.key('ArrowDown', in2);
  const swapped = buildPalette(
    [{ key: 'route:today', top: 0, height: 34 }, { key: 'verb:compare', top: 36, height: 34 }],
    'verb:compare',
  );
  dom2.mount(swapped.dialog);
  p2.mod.syncLiquidIndicator();
  const e2 = yEdges(palIndicator(swapped.dialog));
  assert.ok(Math.abs(e2.scale - 1) < 0.0001, 'the vanished origin row snaps');
  assert.ok(Math.abs(e2.l - 36) < 0.01);
});

test('U6.7-24 the TRANSIENT listbox is tolerated: absent container, then a snap on return', async () => {
  const dom = installDom({});
  const { mod, built } = await mountPalette(dom, PAL_ROWS, 'route:music');
  const input = built.dialog.appendChild(makeEl('input', { className: 'pal-search-input' }));
  dom.key('ArrowDown', input);

  // The palette CLOSES: the listbox is not on screen at all this paint. The
  // engine must survive it without throwing and without remembering geometry.
  dom.mount(makeEl('div', { className: 'app-shell' }));
  assert.doesNotThrow(() => mod.syncLiquidIndicator());
  assert.doesNotThrow(() => mod.syncLiquidIndicator());

  // Reopened, on a different row: a first appearance is a first appearance.
  const reopened = buildPalette(PAL_ROWS, 'release:99');
  dom.mount(reopened.dialog);
  mod.syncLiquidIndicator();
  const e = yEdges(palIndicator(reopened.dialog));
  assert.ok(Math.abs(e.scale - 1) < 0.0001, 'a reopened palette does not slide its highlight in');
  assert.ok(Math.abs(e.l - 72) < 0.01);
});

test('U6.7-25 an empty result set withdraws the fill instead of parking it on nothing', async () => {
  const dom = installDom({});
  const { mod } = await mountPalette(dom, PAL_ROWS, 'route:today');
  const empty = buildPalette([], null);
  dom.mount(empty.dialog);
  mod.syncLiquidIndicator();
  assert.equal(empty.box.dataset.liquid, 'off');
});

test('U6.7-26 the palette fill is W5\'s active tint, gated, with the row paint as the fallback', () => {
  const css = read(PAL_CSS);
  const rule = /\.pal-liquid \{([^}]*)\}/.exec(css);
  assert.ok(rule, '.pal-liquid must be declared');
  assert.match(rule[1], /background: var\(--accent-tint\)/);
  assert.match(rule[1], /opacity: 0/);
  assert.ok(!/box-shadow/.test(rule[1]), 'in-plate: no shadow');
  assert.match(css, /\.pal-listbox\[data-liquid="on"\] \.pal-liquid \{ opacity: 1; \}/);
  assert.match(css, /\.pal-listbox\[data-liquid="on"\] \.pal-item\.pal-active \{\s*background: transparent;/);
  // The no-JS fallback — the row's own tint — is still declared, and the ink
  // pair the B-7 fix depends on is untouched.
  const active = /\.pal-item\.pal-active \{([^}]*)\}/.exec(css);
  assert.match(active[1], /background: var\(--accent-tint\)/);
  assert.match(active[1], /color: var\(--accent-tint-ink\)/);
  // Order is still load-bearing: hover above active.
  assert.ok(css.indexOf('.pal-item:hover') < css.indexOf('.pal-item.pal-active {'));
});

test('U6.7-27 the compiled bundle carries this unit (run npm run css:build)', () => {
  const bundle = read(BUNDLE);
  // 2026-09-25 optimize-16 w1: the Settings rail (.sn-rail) was retired — its
  // sections live in the one sidebar now (DESIGN-1.6 §5.9) — so only the
  // palette's liquid indicator is still carried by this unit.
  assert.doesNotMatch(bundle, /\.sn-rail \.tab-liquid \{/);
  assert.match(bundle, /\.pal-liquid \{/);
});
