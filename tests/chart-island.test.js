'use strict';

// tests/chart-island.test.js
//
// W-MOTION M5 (RENDER-ARCH-DECISION.md T-ISL-3, MOTION-SPEC.md D4) — the
// 'chart' island kind (renderer/social/components/chart-island.js), the
// second real consumer of the Stable Islands primitive (core/islands.js,
// W-MOTION M2/T-ISL-1), following the 'counter' island's (T-ISL-2)
// self-registration-at-import pattern. Proves:
//
//   1. chartIslandAttrs() emits the data-island/-id/-hash triple, escaped, and
//      reuses the SAME key for both id and hash (the chart's own
//      data-chart-key IS the freshness signal — no second hash invented).
//   2. Hash match (same data-chart-key as before) -> the OLD live <svg> node
//      is re-adopted verbatim (node identity survives an unrelated
//      re-render) and onAdopt performs NO class mutation on it (B26: no
//      invented animation vocabulary).
//   3. Hash mismatch (data changed) -> the freshly-rendered node always wins
//      (R1), matching every other island kind's contract.
//   4. First appearance (isNew) -> the fresh node is left untouched.
//   5. onDiscard is a documented no-op (no timers/media to release, unlike
//      the counter island's rAF tween).
//
// No jsdom in this repo — reuses the same hand-rolled FakeElement DOM shim
// style as tests/islands.test.js / tests/counter-island.test.js.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const ISLANDS_URL = 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'core', 'islands.js');
const CHART_ISLAND_URL = 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'components', 'chart-island.js');

// ---------------------------------------------------------------------------
// Minimal DOM shim (mirrors tests/islands.test.js's FakeElement).
// ---------------------------------------------------------------------------

class FakeElement {
  constructor(tag, attrs = {}) {
    this.tagName = tag;
    this._attrs = new Map(Object.entries(attrs));
    this.children = [];
    this.parentNode = null;
    this._classList = new Set(attrs.class ? String(attrs.class).split(/\s+/).filter(Boolean) : []);
    this.classList = {
      add: (c) => this._classList.add(c),
      remove: (c) => this._classList.delete(c),
      contains: (c) => this._classList.has(c),
    };
    this.dataset = new Proxy({}, {
      get: (_t, prop) => this._attrs.get(_camelToDash(prop)),
      set: (_t, prop, val) => { this._attrs.set(_camelToDash(prop), val); return true; },
      has: (_t, prop) => this._attrs.has(_camelToDash(prop)),
    });
  }

  getAttribute(name) {
    return this._attrs.has(name) ? this._attrs.get(name) : null;
  }

  appendChild(child) {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  removeChild(child) {
    const i = this.children.indexOf(child);
    if (i >= 0) this.children.splice(i, 1);
    child.parentNode = null;
    return child;
  }

  replaceChild(newChild, oldChild) {
    const i = this.children.indexOf(oldChild);
    if (i < 0) throw new Error('replaceChild: oldChild not found');
    this.children[i] = newChild;
    oldChild.parentNode = null;
    newChild.parentNode = this;
    return oldChild;
  }

  replaceWith(newEl) {
    if (this.parentNode) this.parentNode.replaceChild(newEl, this);
  }

  querySelectorAll(selector) {
    if (selector !== '[data-island]') throw new Error(`unsupported selector in shim: ${selector}`);
    const out = [];
    const walk = (el) => {
      for (const child of el.children) {
        if (child._attrs.has('data-island')) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }
}

function _camelToDash(s) {
  return 'data-' + s.replace(/([A-Z])/g, '-$1').toLowerCase();
}

function makeChartIsland({ id, hash, cls }) {
  const attrs = { 'data-island': 'chart', 'data-island-id': id, class: cls || 'linechart trend-combined' };
  if (hash != null) attrs['data-island-hash'] = hash;
  return new FakeElement('svg', attrs);
}

function makeRoot(children) {
  const root = new FakeElement('div', {});
  for (const c of children) root.appendChild(c);
  return root;
}

async function loadModules() {
  const islands = await import(ISLANDS_URL);
  const chartIsland = await import(CHART_ISLAND_URL);
  return { islands, chartIsland };
}

// ---------------------------------------------------------------------------
// 1. chartIslandAttrs() — pure string builder.
// ---------------------------------------------------------------------------

test('chartIslandAttrs: id and hash are the SAME chart key, escaped', async () => {
  const { chartIsland } = await loadModules();
  const { chartIslandAttrs } = chartIsland;

  const attrs = chartIslandAttrs('rel-trend-ambersignal');
  assert.match(attrs, /data-island="chart"/);
  assert.match(attrs, /data-island-id="rel-trend-ambersignal"/);
  assert.match(attrs, /data-island-hash="rel-trend-ambersignal"/, 'the hash reuses the exact chart key — no second signal invented');

  const evilKey = chartIslandAttrs('<script>alert(1)</script>');
  assert.doesNotMatch(evilKey, /<script>/, 'the key is escaped even though callers only pass internal keys today');
  assert.match(evilKey, /&lt;script&gt;/);
});

// ---------------------------------------------------------------------------
// 2-4. Integration: harvestIslands + adoptIslands + the real registered
//    'chart' onAdopt.
// ---------------------------------------------------------------------------

test('chart island: hash match (unchanged data-chart-key) re-adopts the OLD live <svg> untouched, no class mutation', async () => {
  const { islands } = await loadModules();
  const { harvestIslands, adoptIslands, resetForTest, hasIslandType } = islands;
  resetForTest();
  // Same cache-busting trick counter-island.test.js documents: resetForTest()
  // wipes the kind registry the top-level registerIslandType() call populated
  // on first import; a plain re-import is a module-cache hit and will not
  // re-fire that top-level side effect, so force a fresh evaluation.
  await import(CHART_ISLAND_URL + '?bust=' + Date.now());
  assert.ok(hasIslandType('chart'), 'the chart kind must be registered after re-import');

  const oldEl = makeChartIsland({ id: 'rel-trend-ambersignal', hash: 'rel-trend-ambersignal', cls: 'linechart trend-combined chart-draw' });
  oldEl._liveMarker = 'THE-SAME-LIVE-SVG-NODE';
  const outgoing = makeRoot([oldEl]);
  const token = harvestIslands(outgoing);

  // Fresh render carries the SAME key (unrelated data tick — nothing about
  // this chart's data changed).
  const freshEl = makeChartIsland({ id: 'rel-trend-ambersignal', hash: 'rel-trend-ambersignal', cls: 'linechart trend-combined chart-settled' });
  const fresh = makeRoot([freshEl]);
  adoptIslands(fresh, token);

  assert.equal(fresh.children[0]._liveMarker, 'THE-SAME-LIVE-SVG-NODE', 'the OLD live <svg> is re-adopted — node identity preserved, no re-parse');
  // onAdopt must not have added/removed any class on the reused node — the
  // reused node's classes are whatever they settled into on its OWN last
  // adoption, never touched reactively here (B26: no invented mutation).
  assert.ok(fresh.children[0]._classList.has('chart-draw'), 'reused node classes are left completely alone by chart-island onAdopt');
  assert.ok(!fresh.children[0]._classList.has('chart-settled'));
});

test('chart island: hash mismatch (data-chart-key changed) always keeps the freshly-rendered node (R1)', async () => {
  const { islands } = await loadModules();
  const { harvestIslands, adoptIslands, resetForTest, hasIslandType } = islands;
  resetForTest();
  if (!hasIslandType('chart')) await import(CHART_ISLAND_URL + '?bust=' + Date.now());

  const oldEl = makeChartIsland({ id: 'rel-trend-ambersignal', hash: 'rel-trend-ambersignal' });
  oldEl._liveMarker = 'OLD-SVG-MUST-NOT-SURVIVE';
  const outgoing = makeRoot([oldEl]);
  const token = harvestIslands(outgoing);

  // Same island id, but the release's underlying chart data changed (e.g. a
  // navigation to a different release re-keys the chart) -> different hash.
  const freshEl = makeChartIsland({ id: 'rel-trend-ambersignal', hash: 'rel-trend-other-release', cls: 'linechart trend-combined chart-draw' });
  freshEl._liveMarker = 'FRESH-SVG-MUST-WIN';
  const fresh = makeRoot([freshEl]);
  adoptIslands(fresh, token);

  assert.equal(fresh.children[0]._liveMarker, 'FRESH-SVG-MUST-WIN', 'a hash mismatch must always keep the freshly-rendered node, never the stale one');
  assert.ok(fresh.children[0]._classList.has('chart-draw'), 'the fresh node keeps whatever draw/settled class chart-anim.js already decided for it');
});

test('chart island: first appearance (isNew) leaves the fresh node exactly as rendered', async () => {
  const { islands } = await loadModules();
  const { harvestIslands, adoptIslands, resetForTest, hasIslandType } = islands;
  resetForTest();
  if (!hasIslandType('chart')) await import(CHART_ISLAND_URL + '?bust=' + Date.now());

  const outgoing = makeRoot([]); // nothing to harvest — first ever render of this screen
  const token = harvestIslands(outgoing);
  const freshEl = makeChartIsland({ id: 'rel-trend-ambersignal', hash: 'rel-trend-ambersignal', cls: 'linechart trend-combined chart-draw' });
  const fresh = makeRoot([freshEl]);
  adoptIslands(fresh, token);

  assert.ok(fresh.children[0]._classList.has('chart-draw'), 'first appearance is left as rendered — chart-anim.js already decided draw vs settled');
});

test('chart island: an orphaned chart (navigated away) discards without throwing (onDiscard is a documented no-op)', async () => {
  const { islands } = await loadModules();
  const { harvestIslands, adoptIslands, resetForTest, hasIslandType } = islands;
  resetForTest();
  if (!hasIslandType('chart')) await import(CHART_ISLAND_URL + '?bust=' + Date.now());

  const oldEl = makeChartIsland({ id: 'rel-trend-ambersignal', hash: 'rel-trend-ambersignal' });
  const outgoing = makeRoot([oldEl]);
  const token = harvestIslands(outgoing);

  // Fresh DOM has NO chart island at all (user navigated to a screen with no
  // release-detail chart) — the parked node must be discarded without error.
  const fresh = makeRoot([]);
  assert.doesNotThrow(() => adoptIslands(fresh, token));
});
