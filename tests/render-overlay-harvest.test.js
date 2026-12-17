'use strict';

// tests/render-overlay-harvest.test.js — FIX-154 (the fourth write) and
// 154-7 (per-region harvest tokens).
//
// THE MECHANISM UNDER TEST. The region-split commit engine
// (renderer/social/app.js) decides which DOM to harvest islands from using a
// set of `wouldCommit` gates asked BEFORE any write — that ordering IS the
// safety property, because harvesting DETACHES live nodes on the promise that
// the imminent write produces fresh placeholders for the adopt pass to reunite
// them with. A node parked out of a subtree that is NOT rewritten finds no
// placeholder and is orphan-discarded (R2) — destroyed rather than preserved.
//
// NINE hosts can be written by that block:
//
//   #sa-chrome                                    → _chromeWrites
//   #sa-route            (inside #sa-chrome)      → _routeWrites
//   #sa-overlays > [data-overlay-host="route"]    → _routeOverlayWrites
//   #sa-overlays > [data-overlay-host="…"] × 7    → _overlayWriteHosts
//
// TWO DEFECTS THIS FILE NOW PINS AGAINST, in the order they were found:
//
// FIX-154 — THE FOURTH WRITE (under-harvest). `_overlayCommits` enumerates
// SEVEN of OVERLAY_HOSTS' EIGHT keys on purpose — 'route' is omitted because
// that layer belongs to the ROUTE region — and `_routeWrites` asks about
// `#sa-route`, a DIFFERENT SUBTREE (it lives under `#sa-chrome`). So a pass in
// which ONLY the route-overlay markup changed — typing in the Explore→Compare
// picker's search field — harvested NOTHING and then destroyed that subtree
// anyway. Any island living there was annihilated rather than parked.
//
// 154-7 — THE COMMON-ANCESTOR ROOT (over-harvest). The first fix picked ONE
// root per pass and widened it to a common ancestor when two disjoint subtrees
// both wrote: `#app` for a chrome write, and `#app` again for
// `route + route-overlay`. But `#app` CONTAINS `#sa-overlays`, so that harvest
// detached islands — including the IMPLICIT FOCUS ISLAND (core/islands.js
// T-ISL-4: any focused text field) — out of drawers and panels the pass was
// never going to write, and the adopt pass then discarded them as orphans.
// Reproduced three ways below as ATTACK A / B / C.
//
// THE FIX. No common root, and so nothing to widen: every host that is
// ACTUALLY about to be written opens its OWN harvest token, scoped to exactly
// that subtree, and closes it with its own adopt. The union of harvest roots is
// exactly the union of writes.
//
// WHAT THIS FILE PINS.
//   1. AN EXECUTED CENSUS. The real decision block is lifted out of app.js's
//      source and RUN, against a fake DOM, once per scenario, with an
//      instrumented `wouldCommit`. Two properties are checked on the roots it
//      actually produces:
//        COVERAGE  — every dirty host is inside some harvest root (so a gate
//                    that exists but feeds nothing into the decision FAILS,
//                    which a "some wouldCommit mentions this identifier"
//                    textual census cannot detect);
//        TIGHTNESS — every harvest root is inside some dirty host (so `#app`
//                    or `#sa-overlays` as a root FAILS).
//      Together they say: roots == writes, exactly.
//   2. The roster of `commitHost()` targets, so a NEW host cannot be added
//      without being added to a scenario here in the same change.
//   3. The 8-vs-7 overlay roster split, and that the omitted key is 'route'.
//   4. BEHAVIOR, against the REAL core/render-regions.js and core/islands.js:
//      route-overlay-only harvests and re-adopts; an untouched overlay host
//      keeps its islands and its focused field (A/B/C); the no-write fast path
//      is a literal no-op.
//
// Mixed style, matching tests/render-regions.test.js: the engine modules are
// pure/DOM-optional and are exercised for real; app.js is DOM-dependent at
// module scope, so its decision block is extracted from source and executed
// rather than imported.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const APP_JS = fs.readFileSync(path.join(ROOT, 'renderer', 'social', 'app.js'), 'utf8');

const fileUrl = (...p) => 'file://' + path.join(ROOT, ...p);
const loadRegions = () => import(`${fileUrl('renderer', 'social', 'core', 'render-regions.js')}?t=${Math.random()}`);
const loadIslands = () => import(fileUrl('renderer', 'social', 'core', 'islands.js'));

/* ═══════════════════════════════════════════════════════════════════════════
   0 · A MINIMAL DOM — enough for render-regions + islands to run for real
   ═══════════════════════════════════════════════════════════════════════════ */

const VOID_TAGS = new Set(['input', 'img', 'br', 'hr']);

function camelToDash(s) {
  return 'data-' + s.replace(/([A-Z])/g, '-$1').toLowerCase();
}

class FakeElement {
  constructor(tag, attrs = {}) {
    this.tagName = String(tag).toUpperCase();
    this._attrs = new Map(Object.entries(attrs));
    this.children = [];
    this.parentNode = null;
    this._html = '';
    this.dataset = new Proxy({}, {
      get: (_t, prop) => this._attrs.get(camelToDash(prop)),
      set: (_t, prop, val) => { this._attrs.set(camelToDash(prop), val); return true; },
      has: (_t, prop) => this._attrs.has(camelToDash(prop)),
    });
    if (this.tagName === 'INPUT') {
      this.value = this._attrs.get('value') ?? '';
      this.selectionStart = 0;
      this.selectionEnd = 0;
    }
  }

  get id() { return this._attrs.get('id') ?? ''; }

  get type() { return this._attrs.get('type') ?? 'text'; }

  getAttribute(name) { return this._attrs.has(name) ? this._attrs.get(name) : null; }

  appendChild(child) { child.parentNode = this; this.children.push(child); return child; }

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

  replaceWith(newEl) { if (this.parentNode) this.parentNode.replaceChild(newEl, this); }

  // THE POINT OF THE SHIM: commitHost assigns innerHTML, which must genuinely
  // destroy the old children and parse fresh ones — otherwise "the write
  // destroyed the live node" could not be observed at all.
  set innerHTML(html) {
    for (const c of this.children) c.parentNode = null;
    this.children = [];
    this._html = String(html ?? '');
    for (const el of parseHTML(this._html)) this.appendChild(el);
  }

  get innerHTML() { return this._html; }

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

  querySelector(selector) {
    if (!selector.startsWith('#')) throw new Error(`unsupported selector in shim: ${selector}`);
    const wanted = selector.slice(1);
    let found = null;
    const walk = (el) => {
      for (const child of el.children) {
        if (found) return;
        if (child.id === wanted) { found = child; return; }
        walk(child);
      }
    };
    walk(this);
    return found;
  }
}

// A deliberately small parser: quoted attributes, void tags, no text nodes
// (nothing here asserts on text). Enough to turn the commit strings this file
// uses into a real element tree.
function parseHTML(html) {
  const out = [];
  const stack = [];
  const tagRe = /<(\/?)([a-zA-Z][\w-]*)((?:\s+[\w-]+(?:="[^"]*")?)*)\s*(\/?)>/g;
  let m;
  while ((m = tagRe.exec(html)) !== null) {
    const [, closing, tag, attrStr, selfClose] = m;
    if (closing) { stack.pop(); continue; }
    const attrs = {};
    const attrRe = /([\w-]+)(?:="([^"]*)")?/g;
    let a;
    while ((a = attrRe.exec(attrStr)) !== null) attrs[a[1]] = a[2] ?? '';
    const el = new FakeElement(tag, attrs);
    const parent = stack[stack.length - 1];
    if (parent) parent.appendChild(el); else out.push(el);
    if (!selfClose && !VOID_TAGS.has(tag.toLowerCase())) stack.push(el);
  }
  return out;
}

/** Ancestor-or-self containment, the relation both census properties are built on. */
function contains(root, el) {
  let node = el;
  let guard = 0;
  while (node && guard < 1000) {
    if (node === root) return true;
    node = node.parentNode;
    guard += 1;
  }
  return false;
}

// The eight overlay hosts, in OVERLAY_HOSTS order. Pinned against the source in
// section 2 so this literal cannot drift away from the app.
const OVERLAY_HOST_KEYS = ['artist', 'activity', 'import', 'whatsnew', 'route', 'compare-expanded', 'compare-tray', 'shortcut'];
// The seven `_overlayCommits` enumerates, in its own order (also pinned below).
const SHELL_OVERLAY_KEYS = ['artist', 'activity', 'import', 'whatsnew', 'compare-expanded', 'compare-tray', 'shortcut'];

function makeAppSkeleton() {
  const app = new FakeElement('div', { id: 'app' });
  app.innerHTML = `<div id="sa-chrome"></div><div id="sa-overlays">${
    OVERLAY_HOST_KEYS.map((k) => `<div data-overlay-host="${k}"></div>`).join('')
  }</div>`;
  const byId = (id) => (app.id === id ? app : app.querySelector(`#${id}`));
  const overlayHost = (key) => byId('sa-overlays').children.find((c) => c.getAttribute('data-overlay-host') === key);
  return {
    app,
    byId,
    overlayHost,
    document: { getElementById: byId },
  };
}

/* ═══════════════════════════════════════════════════════════════════════════
   1 · THE DECISION BLOCK, LIFTED OUT OF app.js AND MADE RUNNABLE
   ═══════════════════════════════════════════════════════════════════════════

   This is the load-bearing difference from the textual census this file used
   to carry. That census proved only "somewhere in the block, a `wouldCommit`
   mentions this identifier" — which a gate that computes a value and then
   feeds it into NOTHING satisfies vacuously. Executing the block instead
   observes the roots it really produces, so a dead gate cannot pass.
   ═══════════════════════════════════════════════════════════════════════════ */

// From the first host lookup down to and INCLUDING the harvest line. Nothing
// outside this slice may influence the roots.
const GATE_BLOCK = (() => {
  const from = APP_JS.indexOf("const _chromeHostEl = document.getElementById('sa-chrome');");
  const anchor = APP_JS.indexOf('const _islandTokens = _harvestRegions.map(');
  assert.ok(from > -1 && anchor > from, 'the harvest-decision block must be locatable by its own anchors');
  const to = APP_JS.indexOf('\n', anchor);
  return APP_JS.slice(from, to);
})();

// Every free identifier the block reads. `app` is deliberately still supplied:
// if a future author reintroduces the common-ancestor root, the block still
// RUNS and the tightness property below catches it, rather than the test
// erroring out with a ReferenceError that could be mistaken for a harness bug.
const BLOCK_PARAMS = [
  'document', 'app', '_overlayHost',
  'wantChrome', 'wantRoute', 'wantOverlays',
  'shellHtml', 'routeInnerHtml', 'routeOverlayLayer',
  'artistDrawerHtml', 'activityHtml', 'importModalHtml', 'whatsNewHtml',
  'compareExpandedHtmlStr', 'compareTrayHtmlStr', 'shortcutSheetHtmlStr',
  'wouldCommit', 'harvestIslands',
];

// eslint-disable-next-line no-new-func
const runGateBlock = new Function(...BLOCK_PARAMS, `${GATE_BLOCK}
  return {
    _chromeHostEl, _routeHostEl, _routeOverlayHostEl, _overlayCommits,
    _chromeWrites, _routeWrites, _overlayWrites, _routeOverlayWrites,
    _overlayWriteHosts, _harvestRegions, _islandTokens,
  };`);

/**
 * Run the REAL block against a fake DOM.
 *
 * @param dom       makeAppSkeleton()
 * @param dirty     Set of host elements a stubbed `wouldCommit` reports dirty
 * @param opts      { wantChrome, wantRoute, wantOverlays, harvestIslands }
 */
function decide(dom, dirty, opts = {}) {
  const {
    wantChrome = true, wantRoute = true, wantOverlays = true,
    harvestIslands = () => 0,
  } = opts;
  const asked = [];
  const wouldCommit = (el, html) => {
    asked.push([el, html]);
    return !!el && dirty.has(el);
  };
  const out = runGateBlock(
    dom.document, dom.app, dom.overlayHost,
    wantChrome, wantRoute, wantOverlays,
    '<shell/>', '<route/>', '<route-overlay/>',
    '<artist/>', '<activity/>', '<import/>', '<whatsnew/>',
    '<cmp-exp/>', '<cmp-tray/>', '<shortcut/>',
    wouldCommit, harvestIslands,
  );
  return { ...out, asked };
}

/** Every host the commit pass can write, by name, for a given fake DOM. */
function allHosts(dom) {
  const map = new Map();
  map.set('#sa-chrome', dom.byId('sa-chrome'));
  const routeEl = dom.byId('sa-route');
  if (routeEl) map.set('#sa-route', routeEl);
  for (const k of OVERLAY_HOST_KEYS) map.set(`overlay:${k}`, dom.overlayHost(k));
  return map;
}

/**
 * THE CENSUS PROPERTIES. Asserted on the roots the block really returned.
 *
 * COVERAGE  — every host about to be written sits inside some harvest root.
 *             A gate whose value never reaches the decision fails here.
 * TIGHTNESS — every harvest root sits inside some host about to be written.
 *             `#app` and `#sa-overlays` are inside no host, so a
 *             common-ancestor root fails here.
 */
function assertRootsEqualWrites(dom, dirty, regions, label) {
  const dirtyList = [...dirty];
  for (const [name, host] of allHosts(dom)) {
    if (!dirty.has(host)) continue;
    assert.ok(
      regions.some((r) => contains(r, host)),
      `${label}: COVERAGE — ${name} is about to be written but no harvest root contains it. `
      + 'Its live islands (and any focused field in it) will be destroyed by the write with no '
      + 'parked node to reunite them with. A wouldCommit that computes a value the harvest '
      + 'decision never reads is exactly this failure.',
    );
  }
  for (const r of regions) {
    assert.ok(
      dirtyList.some((h) => contains(h, r)),
      `${label}: TIGHTNESS — a harvest root was chosen that is NOT inside any host being `
      + 'written. Harvesting DETACHES, so every island under it that lives in an untouched '
      + 'host is orphan-discarded (R2). This is the #app common-ancestor defect.',
    );
  }
}

test('154-7/1: the roster of commitHost() targets is exactly the known four identifiers', () => {
  const committed = [...new Set([...APP_JS.matchAll(/\bcommitHost\(\s*([A-Za-z_$][\w$]*)/g)].map((m) => m[1]))].sort();
  assert.deepEqual(
    committed,
    ['_chromeHostEl', '_routeOverlayHostEl', 'hostEl', 'routeEl'],
    'a NEW commitHost target must be given a harvest region AND a scenario in this file in the '
    + 'same change — the executed census below can only check hosts it knows how to make dirty',
  );
  // `routeEl` and `_routeHostEl` are the same element; `hostEl` is the `el`
  // slot of an `_overlayCommits` tuple. Both aliases are asserted, not assumed.
  assert.match(APP_JS, /const _routeHostEl = document\.getElementById\('sa-route'\);/);
  assert.match(APP_JS, /const routeEl = document\.getElementById\('sa-route'\);/);
  assert.match(APP_JS, /for \(const \[hostEl, html\] of _overlayCommits\) \{/);
});

test('154-7/1: the gates are asked strictly BEFORE any write', () => {
  const harvestIdx = APP_JS.indexOf('const _islandTokens = _harvestRegions.map(');
  const firstWrite = APP_JS.indexOf('let _wroteAnything = false;');
  assert.ok(harvestIdx > -1 && firstWrite > harvestIdx, 'the roots are decided from the diff, BEFORE any write');
  for (const m of APP_JS.matchAll(/\bcommitHost\(/g)) {
    assert.ok(m.index > harvestIdx, 'no commitHost call may precede the harvest decision');
  }
  assert.match(APP_JS, /if \(!wantChrome && !wantRoute && !wantOverlays\) return;/);
  assert.match(APP_JS, /for \(const \[regionEl, token\] of _islandTokens\) adoptIslands\(regionEl, token\);/);
});

test('154-7/1: EXECUTED CENSUS — for every single dirty host, roots == writes', () => {
  const dom = makeAppSkeleton();
  // Give #sa-chrome a body so `#sa-route` exists as a distinct host.
  dom.byId('sa-chrome').innerHTML = '<div id="sa-route"></div>';

  for (const [name, host] of allHosts(dom)) {
    const dirty = new Set([host]);
    const res = decide(dom, dirty);
    assert.ok(res._harvestRegions.length > 0, `${name}: a dirty host must produce at least one harvest root`);
    assertRootsEqualWrites(dom, dirty, res._harvestRegions, name);
  }
});

test('154-7/1: EXECUTED CENSUS — for every PAIR of dirty hosts, roots == writes', () => {
  const dom = makeAppSkeleton();
  dom.byId('sa-chrome').innerHTML = '<div id="sa-route"></div>';
  const hosts = [...allHosts(dom)];

  for (let i = 0; i < hosts.length; i += 1) {
    for (let j = i + 1; j < hosts.length; j += 1) {
      const [nameA, hostA] = hosts[i];
      const [nameB, hostB] = hosts[j];
      const label = `${nameA} + ${nameB}`;
      // `#sa-chrome` carries `#sa-route` inside its own write, so when both are
      // dirty the route host is legitimately covered by the chrome root and
      // `_routeWrites` is false by construction. Coverage handles that via
      // containment; nothing special is needed here.
      const dirty = new Set([hostA, hostB]);
      const res = decide(dom, dirty);
      assertRootsEqualWrites(dom, dirty, res._harvestRegions, label);
    }
  }
});

test('154-7/1: EXECUTED CENSUS — nothing dirty means no root, no harvest, no token', () => {
  const dom = makeAppSkeleton();
  dom.byId('sa-chrome').innerHTML = '<div id="sa-route"></div>';
  let harvests = 0;
  const res = decide(dom, new Set(), { harvestIslands: () => { harvests += 1; return harvests; } });
  assert.deepEqual(res._harvestRegions, [], 'no host diffs dirty → no harvest root at all');
  assert.deepEqual(res._islandTokens, [], 'and therefore no token to adopt against');
  assert.equal(harvests, 0, 'harvestIslands is never called on a clean pass');
});

test('154-7/1: EXECUTED CENSUS — one harvest token per written host, and only those', () => {
  const dom = makeAppSkeleton();
  dom.byId('sa-chrome').innerHTML = '<div id="sa-route"></div>';
  const harvested = [];
  const dirty = new Set([
    dom.byId('sa-route'),
    dom.overlayHost('route'),
    dom.overlayHost('artist'),
  ]);
  const res = decide(dom, dirty, {
    harvestIslands: (el) => { harvested.push(el); return harvested.length; },
  });
  assert.deepEqual(
    harvested,
    [dom.byId('sa-route'), dom.overlayHost('route'), dom.overlayHost('artist')],
    'exactly the three dirty hosts were harvested, each on its own token — never a common ancestor',
  );
  assert.deepEqual(res._islandTokens.map(([el]) => el), harvested);
  assert.deepEqual(res._islandTokens.map(([, t]) => t), [1, 2, 3], 'tokens are independent, one per region');
  assert.ok(!res._harvestRegions.includes(dom.app), 'and #app is never a root');
  assert.ok(!res._harvestRegions.includes(dom.byId('sa-overlays')), 'nor is #sa-overlays');
});

test('154-7/1: EXECUTED CENSUS — a region that was not REQUESTED is never harvested, however dirty', () => {
  const dom = makeAppSkeleton();
  dom.byId('sa-chrome').innerHTML = '<div id="sa-route"></div>';
  const everything = new Set([...allHosts(dom).values()]);

  const overlaysOnly = decide(dom, everything, { wantChrome: false, wantRoute: false, wantOverlays: true });
  assert.deepEqual(
    overlaysOnly._harvestRegions,
    SHELL_OVERLAY_KEYS.map((k) => dom.overlayHost(k)),
    'an overlays-only pass harvests the seven shell overlay hosts and nothing from chrome/route',
  );

  const routeOnly = decide(dom, everything, { wantChrome: false, wantRoute: true, wantOverlays: false });
  assert.deepEqual(
    routeOnly._harvestRegions,
    [dom.byId('sa-route'), dom.overlayHost('route')],
    'a route-only pass harvests the route body and the route-overlay layer — the two halves of that region',
  );

  const chromeOnly = decide(dom, everything, { wantChrome: true, wantRoute: false, wantOverlays: false });
  assert.deepEqual(
    chromeOnly._harvestRegions,
    [dom.byId('sa-chrome')],
    'a chrome-only pass harvests #sa-chrome, which carries #sa-route inside its own write',
  );
});

/* ═══════════════════════════════════════════════════════════════════════════
   2 · THE ROSTER SPLIT — 8 overlay hosts, 7 of them shell-owned
   ═══════════════════════════════════════════════════════════════════════════ */

test('FIX-154/2: the 8-vs-7 roster split is deliberate, and the missing key is exactly "route"', () => {
  const rosterSrc = /const OVERLAY_HOSTS = Object\.freeze\(\[([\s\S]*?)\]\);/.exec(APP_JS)[1];
  const roster = [...rosterSrc.matchAll(/'([^']+)'/g)].map((m) => m[1]);
  assert.deepEqual(roster, OVERLAY_HOST_KEYS, 'OVERLAY_HOSTS declares these eight hosts, in this order');

  const commitsSrc = /const _overlayCommits = wantOverlays\s*\?\s*\[([\s\S]*?)\]\s*\.map\(/.exec(APP_JS)[1];
  const enumerated = [...commitsSrc.matchAll(/\[\s*'([^']+)'/g)].map((m) => m[1]);
  assert.deepEqual(enumerated, SHELL_OVERLAY_KEYS, '_overlayCommits enumerates seven of them, in this order');

  const missing = roster.filter((k) => !enumerated.includes(k));
  assert.deepEqual(missing, ['route'],
    'exactly one key is omitted, and it is the route-overlay layer (it belongs to the ROUTE region)');

  // …and the omitted one is covered by its OWN gate rather than by nothing.
  assert.match(APP_JS, /const _routeOverlayHostEl = _overlayHost\('route'\);/);
  assert.match(
    APP_JS,
    /const _routeOverlayWrites = wantRoute && wouldCommit\(_routeOverlayHostEl, routeOverlayLayer\);/,
    'the fourth write has a fourth gate, asked before the harvest',
  );
  // The layer string must be BUILT before the gate can ask about it.
  assert.ok(
    APP_JS.indexOf('const routeOverlayLayer = wantRoute')
      < APP_JS.indexOf('const _routeOverlayWrites = wantRoute'),
    'the route-overlay markup is composed above the gate block, not below it',
  );
  // Per-host overlay gating: the seven are filtered individually, so an open
  // but byte-identical panel is never a harvest root.
  assert.match(
    APP_JS,
    /const _overlayWriteHosts = _overlayCommits\.filter\(\(\[el, html\]\) => wouldCommit\(el, html\)\)\.map\(\(\[el\]\) => el\);/,
  );
});

/* ═══════════════════════════════════════════════════════════════════════════
   3 · BEHAVIOR — the real render-regions + islands modules, driven by the
       real decision block
   ═══════════════════════════════════════════════════════════════════════════ */

// The shell string, in the shape app.js emits it: `#sa-route` is inside it.
const shell = (body) => `<header class="tb" id="chrome"></header><div id="sa-route" class="view-wrap">${body}</div>`;
const routeOverlays = (inner) => `<div class="route-overlays" data-route-overlays="explore">${inner}</div>`;

/**
 * A full commit pass. The DECISION half is app.js's own source, executed; the
 * WRITE half replicates app.js's write order (chrome → route → route-overlay →
 * the seven shell overlays), and the ADOPT half runs after every write, as it
 * does in app.js. Everything it calls (`wouldCommit`, `commitHost`, `noteHost`,
 * `harvestIslands`, `adoptIslands`) is the REAL module function.
 */
function commitPass(dom, R, I, doc, opts) {
  const {
    wantChrome = false, wantRoute = false, wantOverlays = false,
    shellHtml = '', routeInnerHtml = '', routeOverlayLayer = '', overlays = {},
  } = opts;

  const decision = runGateBlock(
    dom.document, dom.app, dom.overlayHost,
    wantChrome, wantRoute, wantOverlays,
    shellHtml, routeInnerHtml, routeOverlayLayer,
    overlays.artist ?? '', overlays.activity ?? '', overlays.import ?? '', overlays.whatsnew ?? '',
    overlays['compare-expanded'] ?? '', overlays['compare-tray'] ?? '',
    overlays.shortcut ?? '',
    R.wouldCommit,
    (rootEl) => I.harvestIslands(rootEl, doc),
  );

  // The rule as it stood BEFORE 154-7, kept alongside so the tests can show the
  // over-harvest hole rather than merely assert its absence.
  const g = decision;
  let _preFixRoot = null;
  if (g._chromeWrites) _preFixRoot = dom.app;
  else if (g._routeWrites && g._routeOverlayWrites) _preFixRoot = dom.app;
  else if (g._routeWrites) _preFixRoot = dom.byId('sa-route');
  else if (g._overlayWrites) _preFixRoot = dom.byId('sa-overlays');
  else if (g._routeOverlayWrites) _preFixRoot = dom.overlayHost('route');

  let _wroteAnything = false;
  if (wantChrome && R.commitHost(decision._chromeHostEl, shellHtml)) {
    _wroteAnything = true;
    R.noteHost(dom.byId('sa-route'), routeInnerHtml);
  }
  if (wantRoute && !decision._chromeWrites) {
    const routeEl = dom.byId('sa-route');
    if (routeEl && R.commitHost(routeEl, routeInnerHtml)) _wroteAnything = true;
  }
  if (wantRoute && R.commitHost(decision._routeOverlayHostEl, routeOverlayLayer)) _wroteAnything = true;
  for (const [hostEl, html] of decision._overlayCommits) {
    if (R.commitHost(hostEl, html)) _wroteAnything = true;
  }
  for (const [regionEl, token] of decision._islandTokens) I.adoptIslands(regionEl, token);

  return {
    regions: decision._harvestRegions,
    preFixRoot: _preFixRoot,
    harvested: decision._islandTokens.length > 0,
    wrote: _wroteAnything,
    gates: {
      _chromeWrites: g._chromeWrites,
      _routeWrites: g._routeWrites,
      _overlayWrites: g._overlayWrites,
      _routeOverlayWrites: g._routeOverlayWrites,
    },
  };
}

test('FIX-154/3: a change ONLY in the route-overlay layer harvests and re-adopts an island placed there', async () => {
  const R = await loadRegions();
  const I = await loadIslands();
  I.resetForTest();

  const adopted = [];
  const discarded = [];
  I.registerIslandType('chart', {
    onAdopt: (el, info) => adopted.push({ el, info }),
    onDiscard: (el) => discarded.push(el),
  });

  const dom = makeAppSkeleton();
  const doc = { activeElement: null };

  // Boot: chrome + route + the picker's overlay, carrying one island whose
  // hash is stable across the keystroke (a chart that must not replay).
  const island = (extra) => `<div data-island="chart" data-island-id="cmp-spark" data-island-hash="h1"></div>${extra}`;
  commitPass(dom, R, I, doc, {
    wantChrome: true,
    wantRoute: true,
    shellHtml: shell('<main>explore</main>'),
    routeOverlayLayer: routeOverlays(`<div class="cmp-picker">${island('<div class="row">a</div>')}</div>`),
  });

  const liveIsland = dom.overlayHost('route').querySelectorAll('[data-island]')[0];
  assert.ok(liveIsland, 'the island exists in the route-overlay host after boot');
  liveIsland._liveMarker = 'in-flight-draw';

  // THE KEYSTROKE: the picker's search field filters the list, so ONLY the
  // route-overlay markup changed. Chrome and #sa-route are byte-identical.
  const res = commitPass(dom, R, I, doc, {
    wantChrome: true,
    wantRoute: true,
    shellHtml: shell('<main>explore</main>'),
    routeOverlayLayer: routeOverlays(`<div class="cmp-picker">${island('<div class="row">b</div>')}</div>`),
  });

  assert.deepEqual(res.gates, {
    _chromeWrites: false, _routeWrites: false, _overlayWrites: false, _routeOverlayWrites: true,
  }, 'exactly one gate is true: the fourth one');
  assert.equal(res.preFixRoot, dom.overlayHost('route'),
    'FIX-154 already covered this single-region case; 154-7 must not change it');
  assert.deepEqual(res.regions, [dom.overlayHost('route')],
    'the root is exactly the host being replaced — never wider, since harvesting detaches');
  assert.equal(res.harvested, true, 'the harvest RAN');
  assert.equal(res.wrote, true, 'and the write it was protecting really happened');

  const after = dom.overlayHost('route').querySelectorAll('[data-island]')[0];
  assert.equal(after, liveIsland, 'the SAME live node is back in the fresh tree — node identity survived');
  assert.equal(after._liveMarker, 'in-flight-draw', 'with its live-only state intact (never re-parsed from a string)');
  assert.equal(discarded.length, 0, 'and nothing was orphaned');
  assert.equal(adopted[adopted.length - 1].info.reused, true, 'the kind saw a reuse, not a fresh mount');

  I.resetForTest();
});

test('FIX-154/3: THE R2 FAILURE, reproduced — without the fourth gate the island is destroyed, not parked', async () => {
  const R = await loadRegions();
  const I = await loadIslands();
  I.resetForTest();
  I.registerIslandType('chart', {});

  const dom = makeAppSkeleton();
  const host = dom.overlayHost('route');
  const before = routeOverlays('<div data-island="chart" data-island-id="cmp-spark" data-island-hash="h1"></div>');
  R.commitHost(host, before);
  const liveIsland = host.querySelectorAll('[data-island]')[0];
  liveIsland._liveMarker = 'in-flight-draw';

  // The pre-fix pass: no gate covered this host, so no harvest — then the write.
  R.commitHost(host, routeOverlays('<div data-island="chart" data-island-id="cmp-spark" data-island-hash="h1"></div><div class="row">b</div>'));

  const after = host.querySelectorAll('[data-island]')[0];
  assert.notEqual(after, liveIsland, 'the live node is gone — replaced by a freshly parsed placeholder');
  assert.equal(after._liveMarker, null, 'and every bit of live state (tween, playback, caret) with it');
  assert.ok(!host.children.includes(liveIsland.parentNode),
    'the whole outgoing subtree is detached from the host and unreachable — this is what FIX-154 prevents');

  I.resetForTest();
});

test('FIX-154/3: a focused field inside the route-overlay layer survives — because the HARVEST ran', async () => {
  const R = await loadRegions();
  const I = await loadIslands();
  I.resetForTest();

  // The 'focus' kind must be registered for the implicit focus island to exist
  // at all (components/focus-island.js does this in production). Its onAdopt
  // is the only thing that re-focuses; nothing here calls snapshotFocus or
  // restoreFocus, so the assertions below can only pass via the island path.
  const focusAdopts = [];
  I.registerIslandType('focus', {
    onAdopt: (el, info) => {
      focusAdopts.push(info);
      if (typeof info.selStart === 'number') {
        el.selectionStart = info.selStart;
        el.selectionEnd = info.selEnd;
      }
    },
  });

  const dom = makeAppSkeleton();
  const doc = { activeElement: null };
  const picker = (rows) => routeOverlays(
    `<div class="cmp-picker"><input id="cmp-search" type="text" value=""><div class="cmp-rows">${rows}</div></div>`,
  );

  commitPass(dom, R, I, doc, {
    wantChrome: true,
    wantRoute: true,
    shellHtml: shell('<main>explore</main>'),
    routeOverlayLayer: picker('<div class="row">alpha</div><div class="row">beta</div>'),
  });

  // The user focuses the search field and types "be". The live node's value and
  // caret are ahead of the markup — the rendered string still says value="".
  const field = dom.overlayHost('route').querySelector('#cmp-search');
  assert.ok(field, 'the picker search field is in the DOM');
  field.value = 'be';
  field.selectionStart = 2;
  field.selectionEnd = 2;
  doc.activeElement = field;

  // The keystroke re-renders: only the route-overlay markup moved.
  const res = commitPass(dom, R, I, doc, {
    wantChrome: true,
    wantRoute: true,
    shellHtml: shell('<main>explore</main>'),
    routeOverlayLayer: picker('<div class="row">beta</div>'),
  });

  assert.equal(res.harvested, true, 'the harvest RAN on a route-overlay-only pass');
  assert.deepEqual(res.regions, [dom.overlayHost('route')]);
  assert.equal(res.gates._routeOverlayWrites, true);

  const survivor = dom.overlayHost('route').querySelector('#cmp-search');
  assert.equal(survivor, field, 'the SAME input node is back in the tree');
  assert.equal(survivor.value, 'be', 'carrying the value the user typed, not the empty value= the string rendered');
  assert.equal(survivor.selectionStart, 2, 'and the caret');
  assert.equal(focusAdopts.length, 1, 'exactly one focus re-adoption');
  assert.equal(focusAdopts[0].reused, true);
  assert.equal(I.wasFocusIslandReadopted(survivor), true,
    'and it is marked re-adopted, so app.js\'s belt-and-braces restoreFocus() stands down');

  I.resetForTest();
});

/* ═══════════════════════════════════════════════════════════════════════════
   4 · THE ADVERSARIAL FINDINGS — over-harvest across an UNWRITTEN host
   ═══════════════════════════════════════════════════════════════════════════
   All three were produced by an adversarial verifier against the
   common-ancestor rule 154-7 replaced. They are kept verbatim in intent: each
   opens a surface, leaves it byte-identical, writes somewhere else, and checks
   that the untouched surface came through.
   ═══════════════════════════════════════════════════════════════════════════ */

test('ATTACK A: route + route-overlay both write → an island in the UNWRITTEN activity host is untouched', async () => {
  const R = await loadRegions();
  const I = await loadIslands();
  I.resetForTest();
  const discarded = [];
  I.registerIslandType('chart', { onDiscard: (el) => discarded.push(el) });

  const dom = makeAppSkeleton();
  const doc = { activeElement: null };

  // Boot: chrome+route+overlays, with a chart island living in the ACTIVITY panel.
  const activityHtml = '<div class="act"><div data-island="chart" data-island-id="act-spark" data-island-hash="h1"></div></div>';
  commitPass(dom, R, I, doc, {
    wantChrome: true, wantRoute: true, wantOverlays: true,
    shellHtml: shell('<main>a</main>'),
    routeOverlayLayer: routeOverlays('<div>x</div>'),
    overlays: { activity: activityHtml },
  });
  const live = dom.overlayHost('activity').querySelectorAll('[data-island]')[0];
  assert.ok(live, 'island mounted in the activity host');
  live._liveMarker = 'in-flight-draw';

  // Now a pass where ONLY the route body + route overlay change. The activity
  // panel is byte-identical (open, untouched).
  R.commitHost(dom.byId('sa-route'), '<main>c</main>');
  const res = commitPass(dom, R, I, doc, {
    wantRoute: true, wantOverlays: true,
    routeInnerHtml: '<main>d</main>',
    routeOverlayLayer: routeOverlays('<div>z</div>'),
    overlays: { activity: activityHtml },
  });

  assert.equal(res.gates._routeWrites, true);
  assert.equal(res.gates._routeOverlayWrites, true);
  assert.equal(res.gates._overlayWrites, false, 'the activity panel diffs clean — nothing to write there');
  assert.equal(res.preFixRoot, dom.app, 'the pre-154-7 rule widened to #app, which CONTAINS the activity host');
  assert.deepEqual(res.regions, [dom.byId('sa-route'), dom.overlayHost('route')],
    'two roots, one per written host — and #app is not among them');

  const after = dom.overlayHost('activity').querySelectorAll('[data-island]')[0];
  assert.equal(after, live, 'the island in the untouched activity host was never detached');
  assert.equal(after._liveMarker, 'in-flight-draw', 'with its live-only state intact');
  assert.equal(discarded.length, 0, 'and nothing was orphan-discarded');
  I.resetForTest();
});

test('ATTACK B: a chrome write leaves a FOCUSED field in the UNWRITTEN activity host alone', async () => {
  const R = await loadRegions();
  const I = await loadIslands();
  I.resetForTest();
  const focusDiscards = [];
  I.registerIslandType('focus', { onAdopt: () => {}, onDiscard: (el) => focusDiscards.push(el) });

  const dom = makeAppSkeleton();
  const doc = { activeElement: null };
  const activityHtml = '<div class="act"><input id="act-note" type="text" value=""></div>';
  commitPass(dom, R, I, doc, {
    wantChrome: true, wantRoute: true, wantOverlays: true,
    shellHtml: shell('<main>a</main>'),
    routeOverlayLayer: routeOverlays('<div>x</div>'),
    overlays: { activity: activityHtml },
  });
  const field = dom.overlayHost('activity').querySelector('#act-note');
  field.value = 'typed'; field.selectionStart = 5; field.selectionEnd = 5;
  doc.activeElement = field;

  // The chrome region rebuilds (a nav/theme/shell change). The activity panel
  // is byte-identical and must not be entered at all.
  const res = commitPass(dom, R, I, doc, {
    wantChrome: true, wantRoute: true, wantOverlays: true,
    shellHtml: shell('<main>b</main>'),
    routeOverlayLayer: routeOverlays('<div>x</div>'),
    overlays: { activity: activityHtml },
  });

  assert.equal(res.gates._chromeWrites, true);
  assert.equal(res.preFixRoot, dom.app, 'the pre-154-7 chrome branch harvested #app — the original defect');
  assert.deepEqual(res.regions, [dom.byId('sa-chrome')],
    'the chrome write harvests #sa-chrome, which is exactly what it replaces');

  const survivor = dom.overlayHost('activity').querySelector('#act-note');
  assert.equal(survivor, field, 'the focused field is the SAME node, never detached');
  assert.equal(survivor.value, 'typed', 'with what the user typed still in it');
  assert.equal(survivor.selectionStart, 5, 'and the caret');
  assert.deepEqual(focusDiscards, [], 'the focus island was never harvested, so it could never be orphaned');
  I.resetForTest();
});

test('ATTACK C: route + route-overlay write, and the OPEN artist drawer keeps its half-typed field', async () => {
  const R = await loadRegions();
  const I = await loadIslands();
  I.resetForTest();
  const focusDiscards = [];
  I.registerIslandType('focus', { onAdopt: () => {}, onDiscard: (el) => focusDiscards.push(el) });

  const dom = makeAppSkeleton();
  const doc = { activeElement: null };
  const drawer = '<div class="modal-overlay"><input id="artist-name" type="text" value=""></div>';
  commitPass(dom, R, I, doc, {
    wantChrome: true, wantRoute: true, wantOverlays: true,
    shellHtml: shell('<main>a</main>'),
    routeOverlayLayer: routeOverlays('<div>x</div>'),
    overlays: { artist: drawer },
  });
  const field = dom.overlayHost('artist').querySelector('#artist-name');
  field.value = 'Half-typed name'; field.selectionStart = 15; field.selectionEnd = 15;
  doc.activeElement = field;

  // A pass that touches ONLY the route region (chrome clean): body + route overlay.
  R.commitHost(dom.byId('sa-route'), '<main>c</main>');
  const res = commitPass(dom, R, I, doc, {
    wantRoute: true, wantOverlays: true,
    routeInnerHtml: '<main>d</main>',
    routeOverlayLayer: routeOverlays('<div>z</div>'),
    overlays: { artist: drawer },
  });

  assert.equal(res.gates._chromeWrites, false);
  assert.equal(res.gates._routeWrites, true);
  assert.equal(res.gates._routeOverlayWrites, true);
  assert.equal(res.preFixRoot, dom.app, 'the pre-154-7 widening branch harvested #app — the drawer with it');
  assert.deepEqual(res.regions, [dom.byId('sa-route'), dom.overlayHost('route')]);

  const survivor = dom.overlayHost('artist').querySelector('#artist-name');
  assert.equal(survivor, field, 'the drawer input the user was typing into is the SAME node');
  assert.equal(survivor.value, 'Half-typed name', 'and still holds the half-typed name');
  assert.equal(survivor.selectionStart, 15);
  assert.deepEqual(focusDiscards, [], 'nothing was discarded, because nothing was harvested from the drawer');
  I.resetForTest();
});

test('154-7/4: an overlay panel that DOES change is harvested — narrowing is not "never harvest overlays"', async () => {
  const R = await loadRegions();
  const I = await loadIslands();
  I.resetForTest();
  const adopted = [];
  const discarded = [];
  I.registerIslandType('chart', {
    onAdopt: (el, info) => adopted.push(info),
    onDiscard: (el) => discarded.push(el),
  });

  const dom = makeAppSkeleton();
  const doc = { activeElement: null };
  const act = (rows) => `<div class="act"><div data-island="chart" data-island-id="act-spark" data-island-hash="h1"></div>${rows}</div>`;
  const artist = '<div class="modal-overlay"><div data-island="chart" data-island-id="artist-spark" data-island-hash="h9"></div></div>';

  commitPass(dom, R, I, doc, {
    wantChrome: true, wantRoute: true, wantOverlays: true,
    shellHtml: shell('<main>a</main>'),
    routeOverlayLayer: routeOverlays('<div>x</div>'),
    overlays: { activity: act('<div class="row">1</div>'), artist },
  });
  const liveAct = dom.overlayHost('activity').querySelectorAll('[data-island]')[0];
  const liveArtist = dom.overlayHost('artist').querySelectorAll('[data-island]')[0];
  liveAct._liveMarker = 'act';
  liveArtist._liveMarker = 'artist';
  adopted.length = 0;

  // A 1 Hz activity tick: the activity panel's rows move, the artist drawer is
  // byte-identical, and nothing else is dirty.
  const res = commitPass(dom, R, I, doc, {
    wantChrome: true, wantRoute: true, wantOverlays: true,
    shellHtml: shell('<main>a</main>'),
    routeOverlayLayer: routeOverlays('<div>x</div>'),
    overlays: { activity: act('<div class="row">2</div>'), artist },
  });

  assert.deepEqual(res.regions, [dom.overlayHost('activity')],
    'exactly the one overlay host that changed — not #sa-overlays, not the artist drawer');
  assert.equal(
    dom.overlayHost('activity').querySelectorAll('[data-island]')[0], liveAct,
    'the changed panel\'s island was parked and re-adopted, so its tween survives',
  );
  assert.equal(
    dom.overlayHost('artist').querySelectorAll('[data-island]')[0], liveArtist,
    'and the untouched drawer\'s island was never entered',
  );
  assert.equal(discarded.length, 0);
  assert.deepEqual(adopted.map((i) => i.reused), [true], 'exactly one adoption: the activity island');

  I.resetForTest();
});

test('154-7/4: the no-write fast path is untouched — no gate true, no harvest, no adopt, no write', async () => {
  const R = await loadRegions();
  const I = await loadIslands();
  I.resetForTest();
  let hooks = 0;
  I.registerIslandType('chart', { onAdopt: () => { hooks += 1; }, onDiscard: () => { hooks += 1; } });

  const dom = makeAppSkeleton();
  const doc = { activeElement: null };
  const args = {
    wantChrome: true,
    wantRoute: true,
    wantOverlays: true,
    shellHtml: shell('<main data-island="chart" data-island-id="m" data-island-hash="h">a</main>'),
    routeOverlayLayer: routeOverlays('<div>x</div>'),
    overlays: { artist: '<div class="modal-overlay">A</div>' },
  };
  commitPass(dom, R, I, doc, args); // first pass writes everything
  const settled = dom.byId('sa-route').innerHTML;
  hooks = 0; // the first pass legitimately mounted the island; the clean one must not touch it

  const res = commitPass(dom, R, I, doc, args); // byte-identical repeat
  assert.deepEqual(res.gates, {
    _chromeWrites: false, _routeWrites: false, _overlayWrites: false, _routeOverlayWrites: false,
  }, 'every gate is false when nothing changed');
  assert.deepEqual(res.regions, [], 'so no root is chosen');
  assert.equal(res.harvested, false, 'no harvest — nothing is detached');
  assert.equal(res.wrote, false, 'and no host is written');
  assert.equal(dom.byId('sa-route').innerHTML, settled, 'the DOM is byte-identical to what it already held');
  assert.equal(res.preFixRoot, null, 'the fix changed nothing at all about this path');

  I.resetForTest();
  assert.equal(hooks, 0, 'no island hook fired on the clean pass');
});
