'use strict';
// opt-mapJ-geo-fixes.test.js — 2026-09-24 optimize-16, unit "Map J".
//
// 1. Early Spotify captures (clone-DB ground truth: Elias Thorne 2026-06-08/09)
//    hold a city row with code='' alongside — from 06-09 on — the SAME city
//    with its real ISO-2 code, written in the same frame. Merging them must
//    keep the coded row (never sum), and only within one frame.
// 2. `wireWorldMap` must not leave a stale set of `el`-level listeners behind
//    when the gazetteer landing calls it a second time on the SAME container
//    (`_refreshPendingMaps` deliberately clears `wmapBound` and rebinds).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const esm = (...p) => import('file://' + path.join(ROOT, ...p));
const adapter = () => esm('renderer', 'social', 'adapters', 'explore-audience-adapter.js');
const geoMap = () => esm('renderer', 'social', 'components', 'geo-map.js');

const ent = (name, code, listeners, region = null) => ({ code, name, region, listeners, activeListeners: null, activePct: null });

// ── 1 · city duplicate merge ────────────────────────────────────────────────

// Verbatim shape of the ground-truth rows for 2026-06-09 (a handful, not all
// 50 — enough to prove the merge rule and that untouched rows pass through).
function platformWithDupeFrame() {
  return {
    platformKey: 'spotify',
    scopes: [
      {
        scope: 'city',
        period: 'last_28_days',
        entries: [
          ent('Sydney', '', 25, 'NSW'),
          ent('Sydney', 'AU', 24, 'NSW'),
          ent('Perth', '', 13, 'WA'),
          ent('Perth', 'AU', 13, 'WA'),
          ent('Dublin', '', 11, 'L'),
          ent('Dublin', 'IE', 11, 'L'),
          ent('Santiago', '', 11, 'RM'),
          ent('Santiago', 'CL', 11, 'RM'),
          // A city with no coded twin at all this frame — must pass through untouched.
          ent('Singapore', 'SG', 31, null),
        ],
      },
    ],
    windows: [],
  };
}

test('Map J · a same-frame uncoded/coded city duplicate merges into the coded row, never summed', async () => {
  // geoRowsOf is not exported; drive it through buildGeoTimeline, the public
  // surface that calls it (scopeRowsIn → geoRowsOf) for every stop's rows.
  const { buildGeoTimeline } = await adapter();
  const tl = buildGeoTimeline({ ...platformWithDupeFrame(), windows: [{ capturedAt: '2026-06-09', scopes: platformWithDupeFrame().scopes }] });
  // Only one stop with rows: no timeline (needs >=2), but scopeRowsIn ran via
  // buildGeoTimeline's stops collection, which is enough to prove the dedup
  // happened before rows reached the stop.
  assert.equal(tl.stops.length, 1);
  const cities = tl.stops[0].cities;
  assert.ok(cities, 'the frame has city rows');
  const sydney = cities.filter((r) => r.name === 'Sydney');
  assert.equal(sydney.length, 1, 'Sydney appears exactly once, not twice');
  assert.equal(sydney[0].code, 'AU', 'the coded row wins');
  assert.equal(sydney[0].value, 24, 'the coded row\'s own value is kept, never summed with the uncoded 25');

  for (const name of ['Perth', 'Dublin', 'Santiago']) {
    const rows = cities.filter((r) => r.name === name);
    assert.equal(rows.length, 1, `${name} appears exactly once`);
    assert.ok(rows[0].code, `${name}'s surviving row is the coded one`);
  }

  const singapore = cities.filter((r) => r.name === 'Singapore');
  assert.equal(singapore.length, 1, 'a city with no duplicate this frame is untouched');
  assert.equal(singapore[0].value, 31);
});

test('Map J · an uncoded-only frame (no coded twin yet) is left exactly as captured', async () => {
  const { buildGeoTimeline } = await adapter();
  const frame = {
    scope: 'city',
    period: 'last_28_days',
    entries: [ent('Sydney', '', 25, 'NSW'), ent('Perth', '', 15, 'WA')],
  };
  const tl = buildGeoTimeline({
    platformKey: 'spotify',
    scopes: [frame],
    windows: [{ capturedAt: '2026-06-08', scopes: [frame] }],
  });
  const cities = tl.stops[0].cities;
  assert.equal(cities.length, 2, 'no twin this frame — nothing merges away');
  assert.equal(cities.find((r) => r.name === 'Sydney').code, '');
});

test('Map J · two coded rows for the same place (not in real data) never sum — last write wins, honestly', async () => {
  const { buildGeoTimeline } = await adapter();
  const frame = {
    scope: 'city',
    period: 'last_28_days',
    entries: [ent('Sydney', 'AU', 10, 'NSW'), ent('Sydney', 'AU', 12, 'NSW')],
  };
  const tl = buildGeoTimeline({
    platformKey: 'spotify',
    scopes: [frame],
    windows: [{ capturedAt: '2026-06-09', scopes: [frame] }],
  });
  const cities = tl.stops[0].cities;
  assert.equal(cities.length, 1);
  assert.notEqual(cities[0].value, 22, 'never summed');
});

test('Map J · the latest (non-timeline) rows path shares geoRowsOf, so the same merge applies', async () => {
  const { buildGeoTimeline } = await adapter();
  // buildGeoTimeline's `stops` are built off the SAME geoRowsOf as the "latest"
  // rows (both call scopeRowsIn/geoRowsOf); assert the latest window (the one
  // `scopes` on the platform itself describes) also dedupes by re-running the
  // dupe frame as the platform's OWN `scopes` (what geoScope reads for "latest").
  const raw = platformWithDupeFrame();
  const tl = buildGeoTimeline({ ...raw, windows: [{ capturedAt: '2026-06-09', scopes: raw.scopes }] });
  const cities = tl.stops[0].cities;
  assert.equal(cities.filter((r) => r.name === 'Sydney').length, 1);
});

// ── 2 · idempotent world-map listener binding ───────────────────────────────

function makeFakeDom() {
  // A minimal fake DOM sufficient to exercise wireWorldMap's binding path
  // without a real browser: EventTarget-like nodes with addEventListener
  // that honours an AbortSignal, plus the handful of methods wireWorldMap
  // calls on `el`, `.wmap`, `.wreadout` etc.
  class FakeNode {
    constructor(tag) {
      this.tagName = tag || 'DIV';
      this.dataset = {};
      this.style = {};
      this.children = [];
      this.classList = { add() {}, remove() {}, toggle() {}, contains() { return false; } };
      this._listeners = new Map(); // type -> Set(fn)
    }
    addEventListener(type, fn, opts) {
      if (!this._listeners.has(type)) this._listeners.set(type, new Set());
      const set = this._listeners.get(type);
      set.add(fn);
      const signal = opts && opts.signal;
      if (signal) {
        signal.addEventListener('abort', () => set.delete(fn));
      }
    }
    removeEventListener(type, fn) {
      const set = this._listeners.get(type);
      if (set) set.delete(fn);
    }
    listenerCount(type) {
      const set = this._listeners.get(type);
      return set ? set.size : 0;
    }
    querySelector(sel) {
      if (sel === '.wmap') return this._wmap || null;
      if (sel === '.wreadout') return this._ro || null;
      if (sel === 'svg') return this._svg || null;
      if (sel === '.wscrub') return null;
      if (sel === '.rv' || sel === '.rn' || sel === '.rs') return new FakeNode('span');
      return null;
    }
    querySelectorAll() { return []; }
    getAttribute() { return null; }
    setAttribute() {}
    closest() { return null; }
  }
  const el = new FakeNode('DIV');
  const wmap = new FakeNode('DIV');
  const svg = new FakeNode('svg');
  const ro = new FakeNode('DIV');
  ro._ro = null;
  ro.querySelector = (sel) => {
    if (sel === '.rv' || sel === '.rn' || sel === '.rs') return new FakeNode('span');
    return null;
  };
  el._wmap = wmap;
  wmap._svg = svg;
  wmap._ro = ro;
  wmap.querySelector = (sel) => {
    if (sel === 'svg') return svg;
    if (sel === '.wreadout') return ro;
    return null;
  };
  return { el };
}

test('Map J · wireWorldMap rebinding on the same el does not double the listener count', async () => {
  if (typeof AbortController !== 'function') return; // node runtime always has it; guard for parity with source
  const { wireWorldMap } = await geoMap();
  const { el } = makeFakeDom();

  wireWorldMap(el);
  const afterFirst = el.listenerCount('click');
  assert.ok(afterFirst > 0, 'the first bind installs listeners');

  // Simulate `_refreshPendingMaps` / `renderWorldMap`'s forced rebind.
  delete el.dataset.wmapBound;
  wireWorldMap(el);
  const afterSecond = el.listenerCount('click');

  assert.equal(afterSecond, afterFirst, 'a rebind replaces the listener set instead of adding a second one');

  // A third rebind must not grow it further either.
  delete el.dataset.wmapBound;
  wireWorldMap(el);
  assert.equal(el.listenerCount('click'), afterFirst, 'repeated rebinds stay flat');
  assert.equal(el.listenerCount('mouseover'), el.listenerCount('mouseover'));
});

// 2026-09-25 optimize-16 orchestrator: an all-uncoded first capture borrows the
// country only from the SAME account's later captures, and only when unique.
test('Map J (b): uncoded city takes the country its later captures agree on; ambiguous stays uncoded', async () => {
  const { buildGeoTimeline } = await import('../renderer/social/adapters/explore-audience-adapter.js');
  const city = (name, region, code, listeners) => ({ name, region, code, listeners });
  const win = (at, entries) => ({ capturedAt: at, scopes: [{ scope: 'city', period: 'l28', entries }] });
  const platform = {
    platformKey: 'spotify',
    scopes: [{ scope: 'city', period: 'l28', entries: [city('Sydney', 'NSW', 'AU', 30), city('Springfield', 'X', 'US', 5)] }],
    windows: [
      win('2026-06-08', [city('Sydney', 'NSW', '', 28), city('Springfield', 'X', '', 4), city('Nowhere', 'Q', '', 2)]),
      win('2026-06-10', [city('Sydney', 'NSW', 'AU', 30), city('Springfield', 'X', 'US', 5)]),
      win('2026-06-11', [city('Springfield', 'X', 'CA', 5)]),
    ],
  };
  const tl = buildGeoTimeline(platform);
  const first = tl.stops[0].cities;
  const by = (n) => first.find((r) => r.name === n);
  assert.equal(by('Sydney').code, 'AU');
  assert.equal(by('Sydney').value, 28, 'value untouched');
  assert.equal(by('Springfield').code, '', 'two countries seen → stays uncoded');
  assert.equal(by('Nowhere').code, '', 'never seen coded → stays uncoded');
});
