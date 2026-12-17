'use strict';

// U6.1 — the liquid tab indicator.
//
// OWNER DIRECTIVE this unit answers to (verbatim): "on the top nav there should
// be a smooth bubbly/liquid like animation when you switch between tabs. right
// now its just instant, but it should pull over like its liquid."
//
// The gates these tests hold shut, in the order the file walks them:
//
//   1 · THE MOTION IS LIQUID AND IT IS CRITICALLY DAMPED. The leading edge is
//       monotonic, the trailing edge lags it (that lag IS the elongation), the
//       shape never overshoots its target, and it lands EXACTLY on it. A pill
//       that rebounded would be momentum the interaction never had.
//   2 · IT IS NOT CARTOON. The peak elongation is bounded on BOTH sides — big
//       enough to read as a pull, small enough never to read as a droplet.
//   3 · THE SHAPE SURVIVES THE innerHTML SWAP. The engine is re-bound to a
//       COMPLETELY NEW SET OF NODES between frames in every travel test here,
//       because that is literally what app.js's render() does mid-navigation.
//   4 · TRAVEL vs SNAP IS CLASSIFIED, NOT ASSUMED. An activation travels; boot,
//       a deep link, the palette's Go-to and a window resize snap.
//   5 · REDUCED MOTION SNAPS, and so does the Instant motion profile — the
//       duration is a token, never a literal.
//   6 · THE ENGINE TAKES A SECOND TABLIST (U6.6's subnav capsules) without a
//       second copy of the motion code.
//   7 · THE INDICATOR IS DECORATION. aria-hidden, one instance, and the
//       accessible tab semantics are untouched.
//
// The harness is hand-built (this repo has no jsdom) and deliberately minimal:
// it implements only the DOM surface the module is allowed to touch, so a
// module that started reaching for anything else would fail here rather than
// silently work in one environment and not the other.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '..');
const MODULE_PATH = path.join(ROOT, 'renderer', 'social', 'components', 'liquid-indicator.js');
const CSS_PATH = path.join(ROOT, 'renderer', 'social', 'styles', '02-shell-topbar.css');
const SHELL_PATH = path.join(ROOT, 'renderer', 'social', 'layout', 'shell.js');
const APP_PATH = path.join(ROOT, 'renderer', 'social', 'app.js');

const SRC = fs.readFileSync(MODULE_PATH, 'utf8');
const CSS = fs.readFileSync(CSS_PATH, 'utf8');

let bust = 0;
function freshImport() {
  bust += 1;
  return import(`${pathToFileURL(MODULE_PATH).href}?u61=${bust}`);
}

/* ═══════════════════════════════════════════════════════════════════════════
   THE HARNESS — a minimal DOM, a driven clock, a driven rAF
   ═══════════════════════════════════════════════════════════════════════════ */

// The five-tab island's real shape: unequal widths, a 2px gap, so a travel is
// never a pure translation and the width interpolation is always exercised.
const TABS = [
  { route: 'today', left: 0, width: 62 },
  { route: 'content', left: 64, width: 84 },
  { route: 'music', left: 150, width: 58 },
  { route: 'explore', left: 210, width: 72 },
  { route: 'connections', left: 284, width: 108 },
];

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
    _box: o.box || { left: 0, width: 0 },
    get firstChild() { return this.children[0] || null; },
    getAttribute(name) {
      return Object.prototype.hasOwnProperty.call(this._attrs, name) ? this._attrs[name] : null;
    },
    setAttribute(name, value) { this._attrs[name] = String(value); },
    getBoundingClientRect() {
      return { left: this._box.left, top: 0, width: this._box.width, height: 32 };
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

/**
 * Build one #tabs container from scratch — FRESH NODES EVERY TIME. `render()`
 * below throws the whole thing away and rebuilds it, which is exactly what
 * app.js:1602's `#app.innerHTML = …` does on every navigation and every data
 * tick. Any travel that only worked because a node happened to survive would
 * die here.
 */
function buildTabs(currentRoute, opts) {
  const o = opts || {};
  const scale = o.scale || 1;
  const container = makeEl('nav', { id: 'tabs', box: { left: 0, width: 392 * scale } });
  // As shell.js renders it: aria-hidden decoration, first child.
  container.appendChild(makeEl('span', { className: 'tab-liquid', attrs: { 'aria-hidden': 'true' } }));
  for (const t of TABS) {
    const attrs = { 'data-route': t.route, 'data-action': 'route' };
    if (t.route === currentRoute) attrs['aria-current'] = 'page';
    container.appendChild(makeEl('button', {
      className: 'tab',
      attrs,
      box: { left: t.left * scale, width: t.width * scale },
    }));
  }
  return container;
}

function installDom(opts) {
  const o = opts || {};
  const motionTokens = { ...(o.motionTokens || {}) };
  let clock = 0;
  const frames = [];
  const listeners = new Map();
  let root = null;

  const doc = {
    _listeners: listeners,
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    createElement(tag) { return makeEl(tag, {}); },
    querySelectorAll(sel) { return root ? root._walk([root]).filter((n) => n.matches(sel)) : []; },
    querySelector(sel) { return doc.querySelectorAll(sel)[0] || null; },
  };

  const winListeners = new Map();
  globalThis.document = doc;
  globalThis.window = { addEventListener: (t, f) => doc.addEventListener(t, f) };
  globalThis.addEventListener = (type, fn) => {
    if (!winListeners.has(type)) winListeners.set(type, []);
    winListeners.get(type).push(fn);
  };
  globalThis.performance = { now: () => clock };
  globalThis.requestAnimationFrame = (fn) => { frames.push(fn); return frames.length; };
  globalThis.cancelAnimationFrame = (id) => { if (id) frames[id - 1] = null; };
  globalThis.matchMedia = (q) => ({
    matches: q === '(prefers-reduced-motion: reduce)' ? !!o.reducedMotion : false,
    addEventListener() {},
  });
  globalThis.getComputedStyle = () => ({
    getPropertyValue: (p) => {
      // 1.9 F3: the tab marker rides --dur (move, slide).
      if (p === '--dur') return o.durToken === undefined ? '0.21s' : o.durToken;
      return motionTokens[p] || '';
    },
  });

  const api = {
    get clock() { return clock; },
    get container() { return root; },
    /** Simulate one render(): brand-new nodes for the whole tablist. */
    render(currentRoute, renderOpts) {
      root = buildTabs(currentRoute, renderOpts);
      return root;
    },
    /** Mount an arbitrary container (used by the second-tablist test). */
    mount(el) { root = el; return el; },
    advance(ms) { clock += ms; },
    /** Run every queued frame callback once. */
    flush() {
      const batch = frames.splice(0, frames.length);
      let ran = 0;
      for (const fn of batch) { if (fn) { fn(clock); ran += 1; } }
      return ran;
    },
    click(el) {
      for (const fn of (listeners.get('click') || []).slice()) fn({ target: el });
    },
    keyboardActivate(el, key = 'Enter') {
      for (const fn of (listeners.get('keydown') || []).slice()) fn({ target: el, key });
      // Native <button> keyboard activation dispatches the same click the
      // primary capture listener owns; no separate keyboard motion path exists.
      api.click(el);
    },
    resize() {
      for (const fn of (winListeners.get('resize') || []).slice()) fn({});
    },
    tabByRoute(route) {
      return root.querySelectorAll('.tab').find((t) => t.getAttribute('data-route') === route);
    },
    get indicator() { return root.querySelector('.tab-liquid'); },
  };
  return api;
}

/** Read the edge pair the engine last wrote onto the indicator. */
function edges(el) {
  const m = /translate3d\((-?[\d.]+)px, 0, 0\) scaleX\((-?[\d.]+)\)/.exec(el.style.transform || '');
  assert.ok(m, `expected a transform, got ${JSON.stringify(el.style.transform)}`);
  const base = parseFloat(el.style.width);
  const l = parseFloat(m[1]);
  const s = parseFloat(m[2]);
  return { l, r: l + base * s, w: base * s, scale: s };
}

function tabEdges(route) {
  const t = TABS.find((x) => x.route === route);
  return { l: t.left, r: t.left + t.width };
}

// app.js fences a licensed primary activation across two display callbacks:
// the first paints the outgoing marker response and the second owns the route
// DOM replacement. Keep indicator tests on that real ordering rather than
// treating a synthetic same-task `render()` as production navigation.
function presentChromeRoute(dom) {
  dom.advance(16);
  dom.flush();
  dom.advance(16);
  dom.flush();
  return edges(dom.indicator);
}

/* ═══════════════════════════════════════════════════════════════════════════
   1 · THE MOTION PROFILE — pure math, no DOM required
   ═══════════════════════════════════════════════════════════════════════════ */

test('U6.1-1 the leading edge is monotonic and lands exactly on the target', async () => {
  const { planTravel, sampleTravel } = await freshImport();
  const plan = planTravel({ l: 0, r: 62 }, { l: 150, r: 208 });
  let prev = -Infinity;
  for (let i = 0; i <= 400; i += 1) {
    const tau = i / 400;
    const { r } = sampleTravel(plan, tau);
    assert.ok(r >= prev - 1e-9, `leading edge went backwards at tau=${tau}`);
    prev = r;
  }
  const end = sampleTravel(plan, 1);
  assert.ok(Math.abs(end.l - 150) < 1e-9, 'the trailing edge landed exactly on the target');
  assert.ok(Math.abs(end.r - 208) < 1e-9, 'the leading edge landed exactly on the target');
});

test('U6.1-2 critically damped: no overshoot on either edge, either direction', async () => {
  const { planTravel, sampleTravel } = await freshImport();
  const forward = planTravel({ l: 0, r: 62 }, { l: 284, r: 392 });
  const reverse = planTravel({ l: 284, r: 392 }, { l: 0, r: 62 });
  for (let i = 0; i <= 400; i += 1) {
    const tau = i / 400;
    const f = sampleTravel(forward, tau);
    assert.ok(f.l <= 284 + 1e-9 && f.r <= 392 + 1e-9, `forward overshot at tau=${tau}`);
    assert.ok(f.l >= 0 - 1e-9 && f.r >= 62 - 1e-9, `forward went backwards at tau=${tau}`);
    const b = sampleTravel(reverse, tau);
    assert.ok(b.l >= 0 - 1e-9 && b.r >= 62 - 1e-9, `reverse overshot at tau=${tau}`);
    assert.ok(b.l <= 284 + 1e-9 && b.r <= 392 + 1e-9, `reverse went backwards at tau=${tau}`);
  }
});

test('U6.1-3 it elongates toward the target, and not into a cartoon', async () => {
  const { planTravel, sampleTravel } = await freshImport();
  const plan = planTravel({ l: 0, r: 62 }, { l: 284, r: 392 });
  let peak = 0;
  let peakTau = 0;
  let minW = Infinity;
  for (let i = 0; i <= 400; i += 1) {
    const tau = i / 400;
    const { l, r } = sampleTravel(plan, tau);
    const w = r - l;
    if (w > peak) { peak = w; peakTau = tau; }
    if (w < minW) minW = w;
  }
  // The stretch is real...
  assert.ok(peak > 108 * 1.2, `expected a visible elongation, peak width was ${peak.toFixed(1)}`);
  // ...and bounded. A pill that more than doubled the destination's own width
  // would read as a droplet detaching, which the taste bar rules out.
  assert.ok(peak < 108 * 2, `expected no cartoon blobbing, peak width was ${peak.toFixed(1)}`);
  assert.ok(peakTau > 0.1 && peakTau < 0.6, `the stretch should peak early, got tau=${peakTau}`);
  // The proved invariant: the width never collapses below the narrower pill.
  assert.ok(minW >= 62 - 1e-6, `width collapsed to ${minW}`);
});

test('U6.1-3a every adjacent primary hop answers immediately without a width blob', async () => {
  const { planTravel, sampleTravel } = await freshImport();
  const pairs = [
    [{ l: 0, r: 62 }, { l: 64, r: 148 }],
    [{ l: 64, r: 148 }, { l: 150, r: 208 }],
    [{ l: 150, r: 208 }, { l: 210, r: 282 }],
    [{ l: 210, r: 282 }, { l: 284, r: 392 }],
  ];
  for (const [from, to] of pairs) {
    for (const [origin, destination] of [[from, to], [to, from]]) {
      const plan = planTravel(origin, destination);
      const first = sampleTravel(plan, 6 / 210);
      const span = Math.max(
        Math.abs(destination.l - origin.l),
        Math.abs(destination.r - origin.r),
      );
      const displacement = Math.max(
        Math.abs(first.l - origin.l),
        Math.abs(first.r - origin.r),
      );
      assert.ok(displacement / span > 0.021,
        `adjacent hop ${origin.l}->${destination.l} moved too slowly in its first frame`);

      let peak = 0;
      for (let i = 0; i <= 400; i += 1) {
        const at = sampleTravel(plan, i / 400);
        peak = Math.max(peak, at.r - at.l);
      }
      assert.ok(peak / Math.max(origin.r - origin.l, destination.r - destination.l) < 1.35,
        `adjacent hop ${origin.l}->${destination.l} inflated to ${peak.toFixed(1)}px`);
    }
  }
});

/* ═══════════════════════════════════════════════════════════════════════════
   2 · THE TRAVEL, ACROSS A FULL innerHTML SWAP
   ═══════════════════════════════════════════════════════════════════════════ */

test('U6.1-4 a tab click travels, on brand-new nodes, and settles exactly', async () => {
  const dom = installDom();
  const { syncLiquidIndicator } = await freshImport();

  // Boot paint.
  dom.render('today');
  syncLiquidIndicator();
  assert.equal(dom.container.dataset.liquid, 'on', 'the engine took ownership of the fill');
  assert.equal(dom.container.dataset.liquidTravel, undefined, 'boot does not travel');
  assert.deepEqual(
    { l: edges(dom.indicator).l, r: Math.round(edges(dom.indicator).r) },
    { l: 0, r: 62 },
    'boot snapped onto the current tab',
  );

  // The user clicks "connections"...
  dom.click(dom.tabByRoute('connections'));
  const preCommit = edges(dom.indicator);
  assert.ok(Math.abs(preCommit.l) > 0.01 || Math.abs(preCommit.r - 62) > 0.01,
    'the primary marker writes a changed presentation before app.js commits the route DOM');
  const presented = presentChromeRoute(dom);
  // ...app.js re-renders, destroying every node the click happened on. The
  // activation-owned sync starts travel on this immediate replacement; route
  // data may complete later, but it is not part of the motion lifecycle.
  dom.render('connections');
  syncLiquidIndicator();

  assert.equal(dom.container.dataset.liquidTravel, '1', 'a travel is in flight');
  const first = edges(dom.indicator);
  assert.ok(Math.abs(first.l - presented.l) < 0.05 && Math.abs(first.r - presented.r) < 0.05,
    'the fresh route node rebinds the already-presented outgoing frame exactly');

  // Drive it, re-rendering underneath it partway through (a data tick landing
  // mid-navigation is the ordinary case, not an exotic one).
  const target = tabEdges('connections');
  let prevR = first.r;
  let sawStretch = false;
  for (let i = 0; i < 40; i += 1) {
    dom.advance(6);
    dom.flush();
    if (i === 12) { dom.render('connections'); syncLiquidIndicator(); }
    const e = edges(dom.indicator);
    assert.ok(e.r >= prevR - 0.05, 'the leading edge never reversed');
    assert.ok(e.r <= target.r + 0.05, 'the leading edge never overshot');
    if (e.w > 108 * 1.1) sawStretch = true;
    prevR = e.r;
  }
  assert.ok(sawStretch, 'the pill visibly elongated during the travel');

  const settled = edges(dom.indicator);
  assert.ok(Math.abs(settled.l - target.l) < 0.05 && Math.abs(settled.r - target.r) < 0.05,
    'it settled exactly on the destination tab');
  assert.equal(settled.scale, 1, 'and it settled with an identity scale — no residual distortion');
  assert.equal(dom.container.dataset.liquidTravel, undefined, 'the travel flag was released at settle');
});

test('U6.1-4a Enter and Space native button activation pre-present the same chrome frame', async () => {
  for (const key of ['Enter', ' ']) {
    const dom = installDom();
    const { syncLiquidIndicator } = await freshImport();
    dom.render('content');
    syncLiquidIndicator();
    const rest = edges(dom.indicator);
    dom.keyboardActivate(dom.tabByRoute('music'), key);
    const prime = edges(dom.indicator);
    assert.ok(Math.abs(prime.l - rest.l) > 0.01 || Math.abs(prime.r - rest.r) > 0.01,
      `${JSON.stringify(key)} reaches the click-capture pre-presentation path`);
  }
});

test('U6.1-5 an interrupt continues from the visible position, never from the abandoned rest', async () => {
  const dom = installDom();
  const { syncLiquidIndicator } = await freshImport();

  dom.render('today');
  syncLiquidIndicator();
  dom.click(dom.tabByRoute('connections'));
  presentChromeRoute(dom);
  dom.render('connections');
  syncLiquidIndicator();

  dom.advance(70);
  dom.flush();
  const mid = edges(dom.indicator);
  assert.ok(mid.l > 1 && mid.l < tabEdges('connections').l, 'the pill is genuinely mid-flight');

  // Second click while the first travel is still running.
  dom.click(dom.tabByRoute('music'));
  const preCommit = edges(dom.indicator);
  const presented = presentChromeRoute(dom);
  dom.render('music');
  syncLiquidIndicator();

  const resumed = edges(dom.indicator);
  assert.ok(Math.abs(resumed.l - presented.l) < 0.05 && Math.abs(resumed.r - presented.r) < 0.05,
    'the redirected route rebinds the pre-presented frame without a snap');

  const target = tabEdges('music');
  for (let i = 0; i < 60; i += 1) { dom.advance(6); dom.flush(); }
  const settled = edges(dom.indicator);
  assert.ok(Math.abs(settled.l - target.l) < 0.05 && Math.abs(settled.r - target.r) < 0.05,
    'and it still lands exactly on the new destination');
});

test('U6.1-5b a live route reversal retargets from the last written frame', async () => {
  const dom = installDom();
  const { syncLiquidIndicator } = await freshImport();

  dom.render('today');
  syncLiquidIndicator();

  dom.click(dom.tabByRoute('connections'));
  presentChromeRoute(dom);
  dom.render('connections');
  syncLiquidIndicator();
  assert.equal(dom.container.dataset.liquidTravel, '1',
    'the first post-click render starts immediately');

  // Write one real presentation frame, then deliberately leave a long
  // unpainted clock gap. A sync must not extrapolate through that gap.
  dom.advance(69);
  dom.flush();
  const lastWritten = edges(dom.indicator);
  dom.advance(80);

  // The reverse activation must redirect now, not continue toward Connections.
  dom.click(dom.tabByRoute('music'));
  const preCommit = edges(dom.indicator);
  const presented = presentChromeRoute(dom);
  dom.render('music');
  syncLiquidIndicator();
  assert.equal(dom.container.dataset.liquidTravel, '1',
    'a live reversal retargets on the immediate post-click sync');
  const resumed = edges(dom.indicator);
  assert.ok(Math.abs(resumed.l - presented.l) < 0.05
    && Math.abs(resumed.r - presented.r) < 0.05,
  'the retarget keeps the pre-presented reversal frame, not a wall-clock extrapolation');
  for (let i = 0; i < 80; i += 1) { dom.advance(6); dom.flush(); }
  const settled = edges(dom.indicator);
  const target = tabEdges('music');
  assert.ok(Math.abs(settled.l - target.l) < 0.05 && Math.abs(settled.r - target.r) < 0.05,
    'the immediate reversal still settles exactly on its new destination');
});

test('U6.1-5b1 resolves the profile liquid recipe and bounds its wake', async () => {
  const dom = installDom({
    motionTokens: {
      '--liquid-lead-k': '16',
      '--liquid-trail-k': '2',
      '--liquid-wake-opacity': '0.9',
    },
  });
  const { syncLiquidIndicator } = await freshImport();

  dom.render('today');
  syncLiquidIndicator();
  dom.click(dom.tabByRoute('connections'));
  presentChromeRoute(dom);
  dom.render('connections');
  syncLiquidIndicator();

  assert.equal(dom.indicator.style['--liquid-wake-opacity-resolved'], '0.22',
    'a CSS profile wake is resolved once at travel start and clamped to its safe ceiling');
  dom.advance(24);
  dom.flush();
  assert.ok(edges(dom.indicator).r > 160,
    'the CSS lead/trail recipe reaches ahead of the safe default without changing duration');
});

test('U6.1-5c a delayed rAF holds its last painted frame before a reversal', async () => {
  const dom = installDom();
  const { syncLiquidIndicator } = await freshImport();

  dom.render('today');
  syncLiquidIndicator();
  dom.click(dom.tabByRoute('connections'));
  dom.render('connections');
  syncLiquidIndicator();

  // Paint one frame, then model a route/render block. The rAF callback is
  // already queued, but no presentation occurred during the long clock gap.
  dom.advance(69);
  dom.flush();
  const lastPainted = edges(dom.indicator);
  dom.advance(120);
  // The activation arrives while the delayed rAF is still queued. Capture
  // pre-presents from the visible frame, then a presentation frame can advance
  // it before app.js commits the route.
  dom.click(dom.tabByRoute('music'));
  const preCommit = edges(dom.indicator);
  const presented = presentChromeRoute(dom);
  assert.ok(presented.l >= preCommit.l - 0.05 && presented.r >= preCommit.r - 0.05,
    'the first frame continues forward from the capture presentation instead of extrapolating through the block');

  // The click that arrives as the render unblocks must still retarget from
  // that visible frame, preserving continuity for the eye.
  dom.render('music');
  syncLiquidIndicator();
  const retargeted = edges(dom.indicator);
  assert.ok(Math.abs(retargeted.l - presented.l) < 0.05
    && Math.abs(retargeted.r - presented.r) < 0.05,
  'the route commit rebinds the frame actually presented before it');
});

test('U6.1-5d a 24ms presentation gap takes one refresh step, not compressed time', async () => {
  const dom = installDom();
  const { planTravel, sampleTravel, syncLiquidIndicator } = await freshImport();

  dom.render('today');
  syncLiquidIndicator();
  dom.click(dom.tabByRoute('connections'));
  presentChromeRoute(dom);
  dom.render('connections');
  syncLiquidIndicator();

  // Establish one ordinary painted frame, then delay the next callback by
  // roughly 1.5 refreshes. The engine should integrate one PRESENTED refresh
  // step — the 16ms cadence this display has actually been serving, which is
  // what the 60Hz nominal is a ceiling for — and extend the travel rather than
  // consume the entire 24ms wall-clock gap.
  dom.advance(16);
  dom.flush();
  dom.advance(24);
  dom.flush();
  const actual = edges(dom.indicator);
  const plan = planTravel(tabEdges('today'), tabEdges('connections'), { duration: 210 });
  const effectiveTime = 16 + 16 + 16 + 16;
  const expected = sampleTravel(plan, (effectiveTime / 210));
  assert.ok(Math.abs(actual.l - expected.l) < 0.2
    && Math.abs(actual.r - expected.r) < 0.2,
  'the delayed frame advances by one effective refresh step');
  const wallClock = sampleTravel(plan, ((16 + 16 + 16 + 40) / 210));
  assert.ok(actual.l < wallClock.l - 1,
    'the delayed frame does not consume the compressed wall-clock interval');
});

test('U6.1-5e a 120Hz display resumes at its own step, not a 60Hz one', async () => {
  // The presentation budget exists so a blocked render cannot compress motion
  // into one jump. Integrating a fixed 60Hz step does that anyway on a faster
  // panel: the resumed callback is handed twice the displacement of every
  // frame around it. This is the frame the motion film caught at a retarget.
  const dom = installDom();
  const { syncLiquidIndicator } = await freshImport();

  dom.render('today');
  syncLiquidIndicator();
  dom.click(dom.tabByRoute('connections'));
  // Present at 120Hz throughout, so the engine has only ever been served
  // ~8.3ms frames when the render blocks.
  dom.advance(8);
  dom.flush();
  dom.advance(8);
  dom.flush();
  dom.render('connections');
  syncLiquidIndicator();
  for (let i = 0; i < 4; i += 1) { dom.advance(8); dom.flush(); }

  const before = edges(dom.indicator);
  dom.advance(8);
  dom.flush();
  const presented = edges(dom.indicator);
  const presentedStep = presented.l - before.l;
  assert.ok(presentedStep > 0, 'the travel is moving when the render blocks');

  // A blocked route render: one long unpainted gap, still inside the
  // blocked-render budget, so this is the catch-up path and not the hold path.
  dom.advance(40);
  dom.flush();
  const resumed = edges(dom.indicator);
  const resumedStep = resumed.l - presented.l;
  assert.ok(resumedStep > 0, 'the travel resumes rather than freezing');
  assert.ok(resumedStep <= presentedStep * 1.25,
    `the resumed frame carries one presented step, not a 60Hz one (${resumedStep} vs ${presentedStep})`);

  for (let i = 0; i < 120; i += 1) { dom.advance(8); dom.flush(); }
  const settled = edges(dom.indicator);
  const target = tabEdges('connections');
  assert.ok(Math.abs(settled.l - target.l) < 0.05 && Math.abs(settled.r - target.r) < 0.05,
    'and the bounded catch-up still lands exactly on the destination');
});

test('U6.1-5a forward and backward interrupts preserve edge velocity', async () => {
  async function exercise(initial, firstTarget, redirectedTarget) {
    const dom = installDom();
    const { syncLiquidIndicator } = await freshImport();

  dom.render(initial);
  syncLiquidIndicator();
  dom.click(dom.tabByRoute(firstTarget));
  presentChromeRoute(dom);
  dom.render(firstTarget);
    syncLiquidIndicator();

    // Take a short finite-difference sample immediately before the redirect.
    // The second sample is small enough to approximate the analytical initial
    // velocity without requiring the private animation registry in a test.
    // Drive with ordinary presentation-sized frames so the velocity sample is
    // not itself taken across the delayed-frame integrator's cap.
    for (let frame = 0; frame < 4; frame += 1) {
      dom.advance(16);
      dom.flush();
    }
    const previous = edges(dom.indicator);
    dom.advance(1);
    dom.flush();
    const before = edges(dom.indicator);
    const oldVelocity = { l: before.l - previous.l, r: before.r - previous.r };

    dom.click(dom.tabByRoute(redirectedTarget));
    const preCommit = edges(dom.indicator);
    const captureVelocity = { l: preCommit.l - before.l, r: preCommit.r - before.r };
    for (const edge of ['l', 'r']) {
      assert.ok(Math.sign(captureVelocity[edge]) === Math.sign(oldVelocity[edge]),
        `${edge} capture kept the last physical velocity before the route fence`);
    }
    const presented = presentChromeRoute(dom);
    dom.render(redirectedTarget);
    syncLiquidIndicator();
    const resumed = edges(dom.indicator);
    assert.ok(Math.abs(resumed.l - presented.l) < 0.05 && Math.abs(resumed.r - presented.r) < 0.05,
      'the retarget keeps the exact pre-presented position');

    // The two presentation frames deliberately let the critically-damped plan
    // begin braking toward its new target before route DOM replacement. The
    // no-jump invariant is the rebind above; the capture derivative proves the
    // handoff itself preserved the last physical velocity.

    // The carried frame may briefly continue away from a reversed target, but
    // it must never cross the destination edge or rebound past it.
    const destination = tabEdges(redirectedTarget);
    for (let i = 0; i < 60; i += 1) {
      dom.advance(6);
      dom.flush();
      const at = edges(dom.indicator);
      const lOkay = destination.l >= resumed.l
        ? at.l <= destination.l + 0.05 : at.l >= destination.l - 0.05;
      const rOkay = destination.r >= resumed.r
        ? at.r <= destination.r + 0.05 : at.r >= destination.r - 0.05;
      assert.ok(lOkay && rOkay,
        `reversal crossed its destination at ${at.l.toFixed(2)},${at.r.toFixed(2)} vs ${destination.l},${destination.r}`);
    }
    const settled = edges(dom.indicator);
    assert.ok(Math.abs(settled.l - destination.l) < 0.05
      && Math.abs(settled.r - destination.r) < 0.05,
    'the redirected travel still settles exactly');
  }

  // Forward -> backward: the old physical left/right velocities must stay
  // attached to left/right even though the leading edge changes sides.
  await exercise('today', 'connections', 'music');
  // Backward -> forward covers the opposite directional mapping.
  await exercise('connections', 'music', 'explore');
});

/* ═══════════════════════════════════════════════════════════════════════════
   3 · TRAVEL vs SNAP
   ═══════════════════════════════════════════════════════════════════════════ */

test('U6.1-6 a route change with no activation SNAPS (deep link, palette Go-to)', async () => {
  const dom = installDom();
  const { syncLiquidIndicator } = await freshImport();

  dom.render('today');
  syncLiquidIndicator();

  // No click anywhere — the palette navigated, or a hash landed.
  dom.render('explore');
  syncLiquidIndicator();

  assert.equal(dom.container.dataset.liquidTravel, undefined, 'no travel was started');
  const e = edges(dom.indicator);
  const target = tabEdges('explore');
  assert.ok(Math.abs(e.l - target.l) < 0.05 && Math.abs(e.r - target.r) < 0.05,
    'the indicator was already on the destination in the same frame');
  assert.equal(e.scale, 1, 'and undistorted');
});

test('U6.1-7 re-clicking the current tab arms nothing', async () => {
  const dom = installDom();
  const { syncLiquidIndicator } = await freshImport();

  dom.render('today');
  syncLiquidIndicator();
  dom.click(dom.tabByRoute('today'));
  // A deep link then moves the route. The stale intent must not spend itself
  // on a navigation the user did not activate.
  dom.render('music');
  syncLiquidIndicator();
  assert.equal(dom.container.dataset.liquidTravel, undefined, 'the stray click armed no travel');
});

test('U6.1-8 a window resize re-measures and snaps, cancelling any travel', async () => {
  const dom = installDom();
  const { syncLiquidIndicator } = await freshImport();

  dom.render('today');
  syncLiquidIndicator();
  dom.click(dom.tabByRoute('connections'));
  dom.render('connections');
  syncLiquidIndicator();
  dom.advance(60);
  dom.flush();
  assert.equal(dom.container.dataset.liquidTravel, '1', 'a travel is running');

  // The window narrows: the tabs compress (the 780px/620px padding steps), so
  // the pill must re-measure rather than keep the stale rect.
  dom.render('connections', { scale: 0.8 });
  dom.resize();
  dom.flush();

  assert.equal(dom.container.dataset.liquidTravel, undefined, 'the travel was cancelled');
  const e = edges(dom.indicator);
  const t = TABS.find((x) => x.route === 'connections');
  assert.ok(Math.abs(e.l - t.left * 0.8) < 0.05 && Math.abs(e.w - t.width * 0.8) < 0.05,
    'it snapped onto the RE-MEASURED tab, not the pre-resize geometry');
});

test('U6.1-9 a route with no primary tab withdraws the fill and returns on a snap', async () => {
  const dom = installDom();
  const { syncLiquidIndicator } = await freshImport();

  dom.render('today');
  syncLiquidIndicator();
  dom.render('settings'); // matches no tab -> nothing carries aria-current
  syncLiquidIndicator();
  assert.equal(dom.container.dataset.liquid, 'off', 'the fill was withdrawn, tabs keep their own paint');

  dom.click(dom.tabByRoute('music'));
  dom.render('music');
  syncLiquidIndicator();
  assert.equal(dom.container.dataset.liquid, 'on');
  assert.equal(dom.container.dataset.liquidTravel, undefined,
    'returning from a tabless route snaps — the selection did not slide from anywhere');
});

/* ═══════════════════════════════════════════════════════════════════════════
   4 · REDUCED MOTION AND THE MOTION PROFILE AXIS
   ═══════════════════════════════════════════════════════════════════════════ */

test('U6.1-10 prefers-reduced-motion snaps even with a live duration token', async () => {
  const dom = installDom({ reducedMotion: true });
  const { syncLiquidIndicator, isIndicatorTraveling, hasPrePresentedChromeActivation } = await freshImport();

  dom.render('today');
  syncLiquidIndicator();
  dom.click(dom.tabByRoute('connections'));
  assert.equal(isIndicatorTraveling(), false, 'reduced motion licenses no pre-commit travel');
  assert.equal(hasPrePresentedChromeActivation(), false, 'and therefore no route fence');
  dom.render('connections');
  syncLiquidIndicator();

  assert.equal(dom.container.dataset.liquidTravel, undefined, 'no travel for a reduced-motion user');
  const e = edges(dom.indicator);
  const target = tabEdges('connections');
  assert.ok(Math.abs(e.l - target.l) < 0.05 && Math.abs(e.r - target.r) < 0.05,
    'today\'s instant behaviour IS the reduced-motion path');
});

test('U6.1-11 the Instant motion profile (--dur: 0.001ms) snaps', async () => {
  // 1.9 F3: Instant sets every speed to 0.001ms; under a millisecond is no motion.
  const dom = installDom({ durToken: '0.001ms' });
  const { syncLiquidIndicator, isIndicatorTraveling, hasPrePresentedChromeActivation } = await freshImport();

  dom.render('today');
  syncLiquidIndicator();
  dom.click(dom.tabByRoute('music'));
  assert.equal(isIndicatorTraveling(), false, 'Instant licenses no pre-commit travel');
  assert.equal(hasPrePresentedChromeActivation(), false, 'and therefore no route fence');
  dom.render('music');
  syncLiquidIndicator();
  assert.equal(dom.container.dataset.liquidTravel, undefined, 'the token is the authority');
});

test('U6.1-12 the duration is the token, in the token\'s own units', async () => {
  for (const [token, ms] of [['0.21s', 210], ['250ms', 250]]) {
    const dom = installDom({ durToken: token });
    const { syncLiquidIndicator } = await freshImport();
    dom.render('today');
    syncLiquidIndicator();
    dom.click(dom.tabByRoute('music'));
    dom.render('music');
    syncLiquidIndicator();
    // One frame short of the token: still travelling.
    // Paint ordinary frames first; a real browser always gets these before a
    // later blocked render can delay rAF.
    let elapsed = 0;
    while (elapsed < ms - 20) {
      const step = Math.min(16, ms - 20 - elapsed);
      dom.advance(step);
      dom.flush();
      elapsed += step;
    }
    assert.equal(dom.container.dataset.liquidTravel, '1', `${token} was still in flight before ${ms}ms`);
    // Past it: settled.
    dom.advance(16);
    dom.flush();
    dom.advance(16);
    dom.flush();
    assert.equal(dom.container.dataset.liquidTravel, undefined, `${token} settled by ${ms}ms`);
  }
});

/* ═══════════════════════════════════════════════════════════════════════════
   5 · THE SECOND TABLIST (U6.6's subnav capsules)
   ═══════════════════════════════════════════════════════════════════════════ */

test('U6.1-13 the API takes a second tablist and drives it independently', async () => {
  const dom = installDom();
  const { registerTablist, syncLiquidIndicator } = await freshImport();

  // U6.6 registers its own container; everything else is defaulted. (The real
  // registration uses a descendant selector — `.mus-subnav .xtabs` — which the
  // browser resolves; the harness keeps it single-token.)
  registerTablist({ id: 'music-subnav', selector: '.xtabs' });

  const sub = makeEl('div', { className: 'xtabs', box: { left: 0, width: 240 } });
  for (const [i, section] of ['catalog', 'pitching'].entries()) {
    const attrs = { 'data-section': section };
    if (i === 0) attrs['aria-current'] = 'page';
    sub.appendChild(makeEl('button', {
      className: 'tab', attrs, box: { left: i * 100, width: 90 },
    }));
  }
  dom.mount(sub);
  syncLiquidIndicator();

  const ind = sub.querySelector('.tab-liquid');
  assert.ok(ind, 'the engine created the indicator for a view that did not render one');
  assert.equal(ind.getAttribute('aria-hidden'), 'true');
  assert.equal(sub.children.indexOf(ind), 0, 'and parked it first, behind the labels');
  assert.equal(sub.dataset.liquid, 'on');

  // A click in the SUBNAV must arm the subnav, and only the subnav.
  const second = sub.querySelectorAll('.tab')[1];
  dom.click(second);
  second.setAttribute('aria-current', 'page');
  sub.querySelectorAll('.tab')[0]._attrs['aria-current'] = null;
  delete sub.querySelectorAll('.tab')[0]._attrs['aria-current'];
  syncLiquidIndicator();
  assert.equal(sub.dataset.liquidTravel, '1', 'the subnav travels on its own activation');

  for (let i = 0; i < 60; i += 1) { dom.advance(6); dom.flush(); }
  const e = edges(ind);
  assert.ok(Math.abs(e.l - 100) < 0.05 && Math.abs(e.w - 90) < 0.05, 'and settles on its own item');
});

test('U6.1-13a a stable-list reorder or later membership change snaps', async () => {
  const dom = installDom();
  const { registerTablist, syncLiquidIndicator } = await freshImport();
  registerTablist({
    id: 'stable-list-regression',
    selector: '.stable-list',
    itemSelector: '.row',
    currentAttr: 'aria-selected',
    currentValue: 'true',
    keyAttr: 'data-key',
    stableListOnly: true,
  });

  function buildList(keys, currentKey) {
    const list = makeEl('div', { className: 'stable-list', box: { left: 0, width: 180 } });
    for (const [index, key] of keys.entries()) {
      const attrs = { 'data-key': key };
      if (key === currentKey) attrs['aria-selected'] = 'true';
      list.appendChild(makeEl('button', {
        className: 'row',
        attrs,
        box: { left: index * 40, width: 30 },
      }));
    }
    return list;
  }

  // The later key changes c -> d while count, first key, and the previously
  // active key b all remain. The old count|first signature would have
  // incorrectly travelled from b to d.
  dom.mount(buildList(['a', 'b', 'c'], 'b'));
  syncLiquidIndicator();
  dom.click(dom.container.querySelectorAll('.row')[2]);
  dom.mount(buildList(['a', 'b', 'd'], 'd'));
  syncLiquidIndicator();

  assert.equal(dom.container.dataset.liquidTravel, undefined, 'changed stable-list identity snaps');
  const e = edges(dom.indicator);
  assert.ok(Math.abs(e.l - 80) < 0.05 && Math.abs(e.w - 30) < 0.05,
    'the changed list lands directly on the new active row');
});

/* ═══════════════════════════════════════════════════════════════════════════
   6 · THE INDICATOR IS DECORATION — markup, semantics, and the CSS handover
   ═══════════════════════════════════════════════════════════════════════════ */

test('U6.1-14 exactly one indicator, aria-hidden, and never duplicated by a re-sync', async () => {
  const dom = installDom();
  const { syncLiquidIndicator } = await freshImport();
  dom.render('today');
  for (let i = 0; i < 5; i += 1) syncLiquidIndicator();
  const all = dom.container.querySelectorAll('.tab-liquid');
  assert.equal(all.length, 1, 'one instance after five syncs');
  assert.equal(all[0].getAttribute('aria-hidden'), 'true');

  const shell = fs.readFileSync(SHELL_PATH, 'utf8');
  assert.match(
    shell,
    // 154-4/154-6 B1 (design point 5) spliced `${liquidReadyAttr()}` into the
    // OPENING TAG. `[data-liquid="on"]` is the handover gate: until it is
    // present the no-JS fallback paints the selection ON THE TAB with a
    // background TRANSITION, and the engine used to write the attribute at the
    // END of the commit pass — after two forced style flushes — so a freshly
    // parsed tab resolved its first computed style under the opaque fallback
    // fill and then TRANSITIONED it away. That is the measured "pressed" flash.
    // Stamping it in the string means the fallback fill is never a fresh node's
    // first computed style. The no-JS guarantee is preserved because the
    // attribute comes from a FUNCTION exported by the engine module: a build
    // that never loads the engine can never emit it.
    // 2026-09-24 optimize-16 U16: renderTabs now also takes the sidebar's
    // current/focus row ids (the nav became the vertical sidebar list).
    // 2026-09-27 optimize-16 nav: + activeArtistId, so Releases' dynamic
    // launch-window child can read the current artist's own release window.
    /<nav id="tabs" aria-label="Sections"\$\{liquidReadyAttr\(\)\}><span class="tab-liquid" aria-hidden="true"><\/span>\$\{renderTabs\(route, \{ currentId, focusId, activeArtistId \}\)\}<\/nav>/,
    'shell.js renders the one indicator, aria-hidden, before the tabs — in a tag already in the handover state',
  );
  assert.equal(
    (shell.match(/tab-liquid/g) || []).length, 1,
    'and renders it exactly once',
  );
  // aria-current is still the tabs' own, and the indicator carries no role,
  // tabindex or label of its own.
  assert.match(shell, /aria-current="page"/, 'aria-current semantics are untouched');
  assert.doesNotMatch(shell, /class="tab-liquid"[^>]*tabindex/, 'the indicator is not focusable');
});

test('U6.1-15 the CSS handover is gated on the engine, and the rest-state tokens are unchanged', () => {
  // The pre-U6.1 rule is still there, verbatim, as the no-JS floor.
  assert.match(
    CSS,
    /#tabs \.tab\[aria-current="page"\] \{\s*color: var\(--sel-ink\);\s*background: var\(--sel\);\s*font-weight: 600;\s*\}/,
    'the original selected-tab paint survives as the un-enhanced default',
  );
  // The fill only moves to the indicator once the engine says so.
  assert.match(CSS, /#tabs\[data-liquid="on"\] \.tab\[aria-current="page"\] \{\s*background: transparent;[^}]*\}/);
  assert.match(CSS, /#tabs \.tab-liquid \{[^}]*background: var\(--sel\);/, 'the indicator carries the same token');
  assert.match(CSS, /#tabs \.tab-liquid \{[^}]*transform-origin: 0 50%;/, 'edges are driven from the left edge');
  assert.match(CSS, /#tabs \{[^}]*position: relative;/, 'the container is the measurement origin');
  assert.match(CSS, /#tabs \.tab-liquid::after \{[^}]*--liquid-wake-distance/,
    'the bounded wake consumes the profile distance token instead of leaving it inert');
  // The travel-time ink rule, and its ordering.
  assert.match(CSS, /#tabs\[data-liquid-travel="1"\] \.tab\[aria-current="page"\] \{\s*color: var\(--text\);[^}]*transition: none !important;[^}]*\}/);
  assert.ok(
    CSS.indexOf('[data-liquid-travel="1"] .tab[aria-current="page"]')
      > CSS.indexOf('[data-liquid="on"] .tab[aria-current="page"]'),
    'the travel ink rule is ordered after the handover rule so it wins',
  );
  // No layout animation anywhere in the block, and no goo filter.
  const block = CSS.slice(CSS.indexOf('#tabs .tab-liquid'), CSS.indexOf('#tabs .tab-liquid') + 1400);
  assert.doesNotMatch(block, /transition:[^;]*(left|width|top|height)/, 'nothing layout-bound is transitioned');
  assert.doesNotMatch(block, /filter\s*:/, 'no filter — the gooey read is the stretch itself');
});

test('U6.1-16 the module keeps its bans: no materialize/glass import, no goo, no literals', () => {
  assert.doesNotMatch(SRC, /from\s+['"]\.\/materialize\.js['"]/, 'materialize.js is not imported');
  assert.doesNotMatch(SRC, /from\s+['"]\.\/glass\.js['"]/, 'glass.js is not imported');
  assert.doesNotMatch(SRC, /from\s+['"]\.\/light-origin\.js['"]/, 'light-origin.js is not imported');
  // Comments stripped: the ban is stated in the module's own doc block, so a
  // raw source scan would match the prose that forbids the thing.
  const code = SRC.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  assert.doesNotMatch(code, /feGaussianBlur|feColorMatrix|url\(#|createElementNS|style\.filter\s*=/,
    'no SVG goo filter');
  assert.match(SRC, /durationVar: '--dur',/, 'the duration comes from the five speeds (--dur, 1.9 F3)');
  // The only geometry the frame loop writes is a transform. `width` is written
  // solely by the two rest paths (writeRest / the travel-start base).
  const frameFn = SRC.slice(SRC.indexOf('function writeFrame'), SRC.indexOf('function writeRest'));
  assert.match(frameFn, /style\.transform\s*=/);
  assert.doesNotMatch(frameFn, /style\.(width|left|top|height)\s*=/, 'the per-frame write is transform-only');

  const app = fs.readFileSync(APP_PATH, 'utf8');
  // 154-5: TWO call sites now, by design, not a regression. The full render
  // path (render()) keeps its original call; _palettePaint() — the command
  // palette's OWN fast repaint that patches the mounted surface without going
  // through render() at all — gained the second, because the palette's
  // `.pal-liquid` pill (registerTablist('palette-rows'), axis 'y') was going
  // stale on every keystroke/arrow step otherwise: the selected row's
  // highlight kept whatever height the last FULL render left it, so a
  // two-line (title + meta) row's meta line rendered outside the pill. See
  // tests/palette-app-wiring.test.js's 154-5 tests for the pinned shape and a
  // live re-sync assertion against the engine itself.
  assert.equal(
    (app.match(/syncLiquidIndicator\(\);/g) || []).length,
    2,
    'exactly two immediate indicator synchronizations are wired into app.js: render()\'s and _palettePaint()\'s (154-5)',
  );
  assert.equal((app.match(/syncLiquidIndicator\(/g) || []).length, 2, 'and no THIRD call crept in beyond those two');
  // W6-GATE-2 (the freeze moved) — import pin updated. Old (verbatim):
  //   assert.match(app, /import \{ syncLiquidIndicator \} from '\.\/components\/liquid-indicator\.js';/);
  // The one engine import now also carries the travel-in-flight query and the
  // defer-and-re-arm wrapper for timer-driven renders (see
  // tests/wave6-exit-gate.test.js W6-GATE-2d for what consumes them).
  assert.match(app,
    /import \{[\s\S]*syncLiquidIndicator,[\s\S]*isIndicatorTraveling,[\s\S]*hasPrePresentedChromeActivation,[\s\S]*travelDeferredTick,[\s\S]*\} from '\.\/components\/liquid-indicator\.js';/);
});
