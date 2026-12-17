'use strict';

// chart-anim.test.js — Builder-B tests for chart-anim.js (CHART-ENGINE.md §9.5)
//
// Tests the PURE-FUNCTION part of chart-anim.js — the decideAnim() helper
// that implements the settle/draw set-comparison logic. No jsdom required
// because we only test the exported pure function, not the DOM observer.
//
// Also tests chartKey derivation determinism (requires charts.js Builder-A,
// but if not yet present the test is skipped rather than hard-failing).
//
// PHASE-5 LANE D additions (D1 selector partition + D6 rAF coalescing):
// drive initChartAnim()'s real DOM-observer path with a minimal hand-rolled
// shim (same style as tests/islands.test.js's FakeElement / tests/
// counter-island.test.js's fake-rAF harness — no jsdom dependency in this
// repo, grep-verified).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const CHART_ANIM_URL = 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'components', 'chart-anim.js');

async function loadChartAnim() {
  return import(CHART_ANIM_URL);
}

// Fresh-module loader for tests that need a NEW chart-anim.js instance (its
// own private _inited/_prevKeys/_rafHandle module state) — e.g. every
// initChartAnim()-driving test below. Date.now() alone (the pattern used
// elsewhere in this repo, e.g. tests/counter-island.test.js) can collide when
// two imports land in the same millisecond; a monotonic counter guarantees a
// distinct cache-busted URL every call.
let _freshImportCounter = 0;
async function loadFreshChartAnim() {
  // 2026-09-27 optimize-16 w2c: chart-anim rides the ONE shared commit observer
  // (renderer/social/core/commit-hook.js). Reset that singleton so this fresh
  // instance's subscription builds the observer against THIS test's fake
  // MutationObserver (harness.lastObserverCallback), with no stale subscribers.
  const hook = await import(require('url').pathToFileURL(path.join(__dirname, '..', 'renderer', 'social', 'core', 'commit-hook.js')).href);
  hook._resetCommitHookForTest();
  _freshImportCounter += 1;
  return import(CHART_ANIM_URL + '?bust=' + Date.now() + '-' + _freshImportCounter);
}

// ---------------------------------------------------------------------------
// Minimal DOM shim — just enough Element surface for chart-anim.js's
// applyAnim(): querySelectorAll(with a real attribute-selector matcher for
// the exact selector chart-anim.js uses), getAttribute, classList
// add/remove, and a MutationObserver stand-in the test drives manually.
// ---------------------------------------------------------------------------

class FakeClassList {
  constructor(el) { this._el = el; }
  add(name) { this._el._classes.add(name); }
  remove(name) { this._el._classes.delete(name); }
  contains(name) { return this._el._classes.has(name); }
}

class FakeElement {
  constructor(tag, attrs = {}) {
    this.tagName = tag;
    this._attrs = new Map(Object.entries(attrs));
    this._classes = new Set();
    this.children = [];
    this.classList = new FakeClassList(this);
  }
  getAttribute(name) {
    return this._attrs.has(name) ? this._attrs.get(name) : null;
  }
  appendChild(child) {
    this.children.push(child);
    return child;
  }
  // Supports exactly the two selectors applyAnim() issues (pre/post D1).
  querySelectorAll(selector) {
    const out = [];
    const matches = (el) => {
      if (!el._attrs.has('data-chart-anim') || el._attrs.get('data-chart-anim') !== 'draw') return false;
      if (!el._attrs.has('data-chart-key')) return false;
      if (selector.includes(':not([data-island="chart"])') && el._attrs.get('data-island') === 'chart') return false;
      return true;
    };
    const walk = (el) => {
      for (const child of el.children) {
        if (matches(child)) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }
}

function makeChartNode({ key, island = false }) {
  const attrs = { 'data-chart-anim': 'draw', 'data-chart-key': key };
  if (island) attrs['data-island'] = 'chart';
  return new FakeElement('svg', attrs);
}

function makeApp(children) {
  const app = new FakeElement('div', { id: 'app' });
  for (const c of children) app.appendChild(c);
  return app;
}

// Fake rAF harness (mirrors tests/counter-island.test.js's installFakeTimers,
// minus the performance/matchMedia bits chart-anim.js doesn't use).
function installFakeRaf() {
  const pending = [];
  global.requestAnimationFrame = (cb) => {
    pending.push(cb);
    return pending.length;
  };
  return {
    // Run every currently-pending frame callback once (simulates one browser
    // frame tick), returning how many callbacks ran.
    flush() {
      const due = pending.splice(0, pending.length);
      due.forEach((cb) => cb());
      return due.length;
    },
    pendingCount() { return pending.length; },
    cleanup() { delete global.requestAnimationFrame; },
  };
}

function installFakeDocument(app) {
  const harness = { lastObserverCallback: null };
  global.document = { getElementById: (id) => (id === 'app' ? app : null) };
  global.MutationObserver = class {
    constructor(cb) {
      this._cb = cb;
      harness.lastObserverCallback = cb;
    }
    observe() { /* no-op; the test fires callbacks manually via harness.lastObserverCallback */ }
  };
  harness.cleanup = () => {
    delete global.document;
    delete global.MutationObserver;
  };
  return harness;
}

// ─── decideAnim: the pure set-compare logic ────────────────────────────────

test('decideAnim: all nodes are "draw" when prevSet is empty', async () => {
  const { decideAnim } = await loadChartAnim();
  const result = decideAnim(new Set(), [{ key: 'k1' }, { key: 'k2' }]);
  assert.equal(result.get('k1'), 'draw');
  assert.equal(result.get('k2'), 'draw');
});

test('decideAnim: existing key is "settled", new key is "draw"', async () => {
  const { decideAnim } = await loadChartAnim();
  const prevSet = new Set(['k1']);
  const result = decideAnim(prevSet, [{ key: 'k1' }, { key: 'k2' }]);
  assert.equal(result.get('k1'), 'settled', 'k1 was in prevSet → settled');
  assert.equal(result.get('k2'), 'draw',    'k2 is new → draw');
});

test('decideAnim: all nodes settled when all keys in prevSet', async () => {
  const { decideAnim } = await loadChartAnim();
  const prevSet = new Set(['k1', 'k2', 'k3']);
  const result = decideAnim(prevSet, [{ key: 'k1' }, { key: 'k2' }, { key: 'k3' }]);
  assert.equal(result.get('k1'), 'settled');
  assert.equal(result.get('k2'), 'settled');
  assert.equal(result.get('k3'), 'settled');
});

test('decideAnim: empty nodesMeta returns empty map', async () => {
  const { decideAnim } = await loadChartAnim();
  const result = decideAnim(new Set(['k1']), []);
  assert.equal(result.size, 0);
});

test('decideAnim: nodes with falsy key are skipped', async () => {
  const { decideAnim } = await loadChartAnim();
  const result = decideAnim(new Set(), [{ key: '' }, { key: null }, { key: 'k1' }]);
  // Only 'k1' should be in the result
  assert.equal(result.size, 1);
  assert.equal(result.get('k1'), 'draw');
});

test('decideAnim: key removed from prevSet (chart gone) → new appearance is draw', async () => {
  const { decideAnim } = await loadChartAnim();
  // First pass: k1 was in prevSet (it was settled last tick)
  // Now prevSet = {k1} but nodesMeta only has k2 (k1 left DOM, k2 arrived)
  const prevSet = new Set(['k1']);
  const result = decideAnim(prevSet, [{ key: 'k2' }]);
  assert.equal(result.get('k2'), 'draw');
  assert.equal(result.has('k1'), false, 'k1 is no longer in DOM — not in result');
});

// ─── initChartAnim: idempotence (pure JS check, no DOM) ───────────────────

test('initChartAnim is exported as a function', async () => {
  const mod = await loadChartAnim();
  assert.equal(typeof mod.initChartAnim, 'function');
});

// ─── D1: selector partition — island-attributed nodes are skipped ─────────

test('D1: applyAnim() classifies a plain draw-in chart but skips one owned by the chart island', async () => {
  const rafHarness = installFakeRaf();
  const plain = makeChartNode({ key: 'plain-1' });
  const island = makeChartNode({ key: 'island-1', island: true });
  const app = makeApp([plain, island]);
  const docHarness = installFakeDocument(app);

  try {
    const mod = await loadFreshChartAnim();
    mod.initChartAnim(); // runs the initial (non-coalesced) applyAnim() pass synchronously

    assert.equal(plain.classList.contains('chart-draw'), true, 'non-island chart is classified draw (first appearance)');
    assert.equal(island.classList.contains('chart-draw'), false, 'island-owned chart is left untouched by chart-anim.js');
    assert.equal(island.classList.contains('chart-settled'), false, 'island-owned chart never gets settled either — chart-anim.js does not own it at all');
  } finally {
    docHarness.cleanup();
    rafHarness.cleanup();
  }
});

test('D1: a same-key island node never flips to chart-settled across repeated passes (ownership stays disjoint)', async () => {
  const rafHarness = installFakeRaf();
  const island = makeChartNode({ key: 'island-2', island: true });
  const app = makeApp([island]);
  const docHarness = installFakeDocument(app);

  try {
    const mod = await loadFreshChartAnim();
    mod.initChartAnim();
    // Simulate a second render tick with the SAME key still present — if
    // chart-anim.js were still tracking this node it would flip to
    // 'chart-settled' on this second pass (decideAnim's own "existing key is
    // settled" rule). Prove it does not, because the node was excluded from
    // the query entirely on both passes.
    const obsCb = docHarness.lastObserverCallback;
    if (obsCb) obsCb();
    rafHarness.flush();

    assert.equal(island.classList.contains('chart-draw'), false);
    assert.equal(island.classList.contains('chart-settled'), false);
  } finally {
    docHarness.cleanup();
    rafHarness.cleanup();
  }
});

// ─── D6: MutationObserver callbacks coalesce into one pass per rAF frame ──

test('D6: two observer callbacks within one frame collapse to a single applyAnim() pass', async () => {
  const rafHarness = installFakeRaf();
  const chart = makeChartNode({ key: 'coalesce-1' });
  const app = makeApp([chart]);
  const docHarness = installFakeDocument(app);

  try {
    const mod = await loadFreshChartAnim();
    mod.initChartAnim(); // initial synchronous pass — chart is now 'draw'
    assert.equal(chart.classList.contains('chart-draw'), true);

    // Fire the MutationObserver callback twice in immediate succession
    // (simulating two DOM mutations landing in the same tick — e.g. the
    // initial innerHTML swap plus an island adopting asynchronously right
    // after). Both should schedule via requestAnimationFrame, but only ONE
    // frame callback should ever be pending at a time (D6 coalescing).
    const obsCb = docHarness.lastObserverCallback;
    assert.equal(typeof obsCb, 'function', 'harness captured the observer callback');

    obsCb();
    const afterFirst = rafHarness.pendingCount();
    obsCb();
    const afterSecond = rafHarness.pendingCount();

    assert.equal(afterFirst, 1, 'first mutation schedules exactly one frame');
    assert.equal(afterSecond, 1, 'second mutation within the same frame does NOT schedule a second frame');

    const ran = rafHarness.flush();
    assert.equal(ran, 1, 'exactly one coalesced applyAnim() pass ran');
  } finally {
    docHarness.cleanup();
    rafHarness.cleanup();
  }
});

test('D6: after a coalesced frame runs, a later mutation schedules a fresh frame (coalescing does not wedge shut)', async () => {
  const rafHarness = installFakeRaf();
  const chart = makeChartNode({ key: 'coalesce-2' });
  const app = makeApp([chart]);
  const docHarness = installFakeDocument(app);

  try {
    const mod = await loadFreshChartAnim();
    mod.initChartAnim();

    const obsCb = docHarness.lastObserverCallback;
    obsCb();
    assert.equal(rafHarness.pendingCount(), 1);
    rafHarness.flush();
    assert.equal(rafHarness.pendingCount(), 0, 'frame consumed, nothing left pending');

    // A later, independent mutation (next tick) must schedule again.
    obsCb();
    assert.equal(rafHarness.pendingCount(), 1, 'a fresh mutation after the previous frame ran schedules a new frame');
  } finally {
    docHarness.cleanup();
    rafHarness.cleanup();
  }
});

test('D6: an island node adopted only in a later (coalesced) mutation is still classified exactly once, correctly', async () => {
  const rafHarness = installFakeRaf();
  const app = makeApp([]); // starts empty — nothing present on the initial synchronous pass
  const docHarness = installFakeDocument(app);

  try {
    const mod = await loadFreshChartAnim();
    mod.initChartAnim(); // initial pass — no charts yet, no-op

    // Simulate the async-adoption case D6 exists for: a plain (non-island)
    // chart node materializes into the DOM only after the initial swap,
    // firing the observer. Its key must only ever be classified once, by the
    // single coalesced pass — not lost, not double-counted.
    const lateChart = makeChartNode({ key: 'late-1' });
    app.appendChild(lateChart);

    const obsCb = docHarness.lastObserverCallback;
    obsCb();
    obsCb(); // a second mutation in the same tick (e.g. island adoption settling)
    assert.equal(rafHarness.pendingCount(), 1, 'still only one coalesced frame pending despite two mutations');

    const ran = rafHarness.flush();
    assert.equal(ran, 1);
    assert.equal(lateChart.classList.contains('chart-draw'), true, 'late-arriving chart is classified draw on its first real pass');
  } finally {
    docHarness.cleanup();
    rafHarness.cleanup();
  }
});

// ─── chartKey derivation determinism (if charts.js available) ─────────────

test('chartKey derivation is deterministic and collision-resistant', async () => {
  // This test is conditional on charts.js being present and exporting chartKey.
  // If Builder-A has not landed yet, skip gracefully.
  let chartKey;
  try {
    const charts = await import('file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'components', 'charts.js'));
    chartKey = charts.chartKey;
  } catch {
    // charts.js not yet present or doesn't export chartKey — skip
    return;
  }
  if (typeof chartKey !== 'function') return;

  const series = [{ points: [1, 2, 3] }];

  // Same inputs → same key
  const k1 = chartKey('trends', 'primary', series);
  const k2 = chartKey('trends', 'primary', series);
  assert.equal(k1, k2, 'chartKey must be deterministic for identical inputs');

  // Different routeId → different key
  const k3 = chartKey('dashboard', 'primary', series);
  assert.notEqual(k1, k3, 'different routeId must produce different key');

  // Different chartId → different key
  const k4 = chartKey('trends', 'secondary', series);
  assert.notEqual(k1, k4, 'different chartId must produce different key');

  // Different series sum → different key
  const k5 = chartKey('trends', 'primary', [{ points: [1, 2, 4] }]);
  assert.notEqual(k1, k5, 'different series sum must produce different key');

  // Different series first → different key
  const k6 = chartKey('trends', 'primary', [{ points: [0, 2, 3] }]);
  assert.notEqual(k1, k6, 'different series first point must produce different key');

  // Different series length → different key
  const k7 = chartKey('trends', 'primary', [{ points: [1, 2, 3, 4] }]);
  assert.notEqual(k1, k7, 'different series length must produce different key');

  // Same data but different routeId/chartId → different key
  assert.notEqual(
    chartKey('a', 'b', [{ points: [1, 2] }]),
    chartKey('a', 'c', [{ points: [1, 2] }]),
    'chartId contributes to the key'
  );
});
