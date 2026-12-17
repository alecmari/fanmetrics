'use strict';

// tests/islands.test.js
//
// RENDER-ARCH-DECISION.md T-ISL-1 — core/islands.js, the Stable Islands
// primitive. Proves the primitive's contract in isolation (no Electron/DOM
// runtime available in this repo — a minimal hand-rolled DOM shim stands in
// for the handful of Element/Node methods harvestIslands/adoptIslands use):
//
//   1. Verified no-op: zero `data-island` anywhere -> harvest/adopt find
//      nothing, the fresh DOM is untouched (byte-identical render guarantee).
//   2. R1 hash gate: a value change (mismatched data-island-hash) always keeps
//      the freshly-rendered node; the parked node is discarded, never reused.
//      A hash MATCH re-adopts the OLD live node in the new node's place.
//   3. R2 orphan discard: a parked island not claimed by any fresh placeholder
//      fires onDiscard exactly once and is not silently kept around.
//   4. R5 determinism: the same inputs produce the same hash across N passes
//      (pinned at the harness level — islands.js treats the hash as an opaque
//      string it is GIVEN, so determinism is a contract on the HASH INPUT,
//      which this test proves by feeding the same hash twice and asserting
//      identical reconciliation decisions both times).
//   5. The soft cap (24 islands/render) warns via console.warn on overflow but
//      still adopts every island correctly (never silently drops one).
//   6. XSS-safety: island content is harvested LIVE DOM, never re-parsed from
//      a string — adoptIslands/harvestIslands never call innerHTML on a
//      harvested node's contents (asserted both by behavior — a marker
//      property on the live node survives reconciliation untouched — and by
//      a source-level grep that neither function references .innerHTML).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

async function loadIslands() {
  return import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'core', 'islands.js')
  );
}

// ---------------------------------------------------------------------------
// Minimal DOM shim — just enough Element/Node surface for islands.js:
// querySelectorAll, dataset, parentNode/removeChild/replaceChild, replaceWith.
// No jsdom/happy-dom dependency in this repo (grep-verified elsewhere), so
// every renderer test that needs live DOM behavior hand-rolls a shim like
// this one (mirrors the scroll-keeper factory pattern used by
// tests/render-scroll-preservation.test.js and tests/motion-data-nav.test.js,
// which stub only `.content`/`querySelector`).
// ---------------------------------------------------------------------------

class FakeElement {
  constructor(tag, attrs = {}) {
    this.tagName = tag;
    this._attrs = new Map(Object.entries(attrs));
    this.children = [];
    this.parentNode = null;
    this.dataset = new Proxy({}, {
      get: (_t, prop) => this._attrs.get(_camelToDash(prop)),
      set: (_t, prop, val) => { this._attrs.set(_camelToDash(prop), val); return true; },
      has: (_t, prop) => this._attrs.has(_camelToDash(prop)),
    });
    // Marker used by the "never re-parsed" test — a live-only property that
    // could never survive an innerHTML round-trip of this node's markup.
    this._liveMarker = null;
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

  // Recursive querySelectorAll supporting only the exact selectors islands.js
  // uses: '[data-island]'.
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
  // dataset.islandId -> 'data-island-id' (mirrors browser dataset behavior,
  // minus the leading 'data-' which we add here since our _attrs map stores
  // the RAW attribute name).
  return 'data-' + s.replace(/([A-Z])/g, '-$1').toLowerCase();
}

function makeIsland({ kind, id, hash }) {
  const attrs = { 'data-island': kind, 'data-island-id': id };
  if (hash != null) attrs['data-island-hash'] = hash;
  return new FakeElement('div', attrs);
}

function makeRoot(children) {
  const root = new FakeElement('div', {});
  for (const c of children) root.appendChild(c);
  return root;
}

// ---------------------------------------------------------------------------
// 1. Verified no-op — zero data-island anywhere.
// ---------------------------------------------------------------------------

test('no-op: harvestIslands + adoptIslands on a DOM with zero [data-island] leaves the fresh DOM untouched', async () => {
  const { harvestIslands, adoptIslands, resetForTest } = await loadIslands();
  resetForTest();

  const outgoing = makeRoot([new FakeElement('div', {}), new FakeElement('span', {})]);
  const token = harvestIslands(outgoing);

  const freshChild = new FakeElement('div', {});
  const fresh = makeRoot([freshChild]);
  adoptIslands(fresh, token);

  // Nothing was harvested, nothing to reconcile — the fresh tree is exactly
  // what it was before adoptIslands ran.
  assert.equal(fresh.children.length, 1);
  assert.equal(fresh.children[0], freshChild, 'fresh node must be untouched (byte-identical render guarantee)');
});

test('no-op: harvestIslands on a null/undefined root does not throw', async () => {
  const { harvestIslands, adoptIslands, resetForTest } = await loadIslands();
  resetForTest();
  const token = harvestIslands(null);
  assert.doesNotThrow(() => adoptIslands(null, token));
  assert.doesNotThrow(() => adoptIslands(undefined, token));
});

// ---------------------------------------------------------------------------
// 2. R1 — freshness-hash gate.
// ---------------------------------------------------------------------------

test('R1: hash MATCH re-adopts the OLD live node in place of the fresh one', async () => {
  const { harvestIslands, adoptIslands, registerIslandType, resetForTest } = await loadIslands();
  resetForTest();

  const adoptCalls = [];
  registerIslandType('counter', {
    onAdopt: (el, info) => adoptCalls.push({ marker: el._liveMarker, info }),
  });

  const oldEl = makeIsland({ kind: 'counter', id: 'reach', hash: 'v1' });
  oldEl._liveMarker = 'I-AM-THE-OLD-LIVE-NODE';
  const outgoing = makeRoot([oldEl]);
  const token = harvestIslands(outgoing);

  // Outgoing DOM must have detached the harvested node.
  assert.equal(outgoing.children.length, 0, 'harvested island is detached from the outgoing tree');

  const freshEl = makeIsland({ kind: 'counter', id: 'reach', hash: 'v1' }); // SAME hash
  freshEl._liveMarker = 'i-am-fresh-and-should-be-discarded';
  const fresh = makeRoot([freshEl]);

  adoptIslands(fresh, token);

  assert.equal(fresh.children.length, 1);
  assert.equal(fresh.children[0]._liveMarker, 'I-AM-THE-OLD-LIVE-NODE',
    'unchanged hash must re-adopt the OLD live node, not the freshly-parsed one');
  assert.equal(adoptCalls.length, 1);
  assert.equal(adoptCalls[0].info.reused, true);
  assert.equal(adoptCalls[0].info.isNew, false);
});

test('R1: hash MISMATCH always keeps the freshly-rendered node (never the stale one)', async () => {
  const { harvestIslands, adoptIslands, registerIslandType, resetForTest } = await loadIslands();
  resetForTest();

  const adoptCalls = [];
  const discardCalls = [];
  registerIslandType('counter', {
    onAdopt: (el, info) => adoptCalls.push({ marker: el._liveMarker, info }),
    onDiscard: (el) => discardCalls.push(el._liveMarker),
  });

  const oldEl = makeIsland({ kind: 'counter', id: 'reach', hash: 'v1' });
  oldEl._liveMarker = 'OLD-STALE-VALUE';
  const outgoing = makeRoot([oldEl]);
  const token = harvestIslands(outgoing);

  const freshEl = makeIsland({ kind: 'counter', id: 'reach', hash: 'v2' }); // DIFFERENT hash
  freshEl._liveMarker = 'FRESH-NEW-VALUE';
  const fresh = makeRoot([freshEl]);

  adoptIslands(fresh, token);

  assert.equal(fresh.children.length, 1);
  assert.equal(fresh.children[0]._liveMarker, 'FRESH-NEW-VALUE',
    'a real value change must keep the fresh render string\'s node — the honest current value wins');
  assert.equal(adoptCalls.length, 1);
  assert.equal(adoptCalls[0].info.reused, false);
  assert.equal(adoptCalls[0].info.previousEl._liveMarker, 'OLD-STALE-VALUE',
    'onAdopt must still receive the previous node so a counter can read the last value to tween from');
  // A mismatch does NOT count as an orphan (it was claimed, just not reused) —
  // onDiscard must not fire for it.
  assert.equal(discardCalls.length, 0);
});

test('R1: a fresh placeholder with NO hash is never treated as matching a parked node (even one with no hash) — safe default', async () => {
  const { harvestIslands, adoptIslands, registerIslandType, resetForTest } = await loadIslands();
  resetForTest();

  const adoptCalls = [];
  registerIslandType('chart', { onAdopt: (el, info) => adoptCalls.push(info) });

  const oldEl = makeIsland({ kind: 'chart', id: 'plays' }); // no hash
  oldEl._liveMarker = 'OLD';
  const outgoing = makeRoot([oldEl]);
  const token = harvestIslands(outgoing);

  const freshEl = makeIsland({ kind: 'chart', id: 'plays' }); // no hash
  freshEl._liveMarker = 'FRESH';
  const fresh = makeRoot([freshEl]);

  adoptIslands(fresh, token);

  assert.equal(fresh.children[0]._liveMarker, 'FRESH',
    'missing hash must degrade to "always fresh" (today\'s default), never an accidental permanent reuse');
  assert.equal(adoptCalls[0].reused, false);
});

// ---------------------------------------------------------------------------
// 3. R2 — orphan discard.
// ---------------------------------------------------------------------------

test('R2: a parked island claimed by nothing in the fresh DOM fires onDiscard exactly once', async () => {
  const { harvestIslands, adoptIslands, registerIslandType, resetForTest } = await loadIslands();
  resetForTest();

  const discardCalls = [];
  registerIslandType('media', { onDiscard: (el) => discardCalls.push(el._liveMarker) });

  const oldEl = makeIsland({ kind: 'media', id: 'now-playing', hash: 'v1' });
  oldEl._liveMarker = 'ORPHANED';
  const outgoing = makeRoot([oldEl]);
  const token = harvestIslands(outgoing);

  // The new screen has no media island at all (navigated away).
  const fresh = makeRoot([]);
  adoptIslands(fresh, token);

  assert.deepEqual(discardCalls, ['ORPHANED']);
});

test('R2: onDiscard is NOT called for an island that WAS claimed (matched or mismatched)', async () => {
  const { harvestIslands, adoptIslands, registerIslandType, resetForTest } = await loadIslands();
  resetForTest();

  const discardCalls = [];
  registerIslandType('counter', { onDiscard: (el) => discardCalls.push(el._liveMarker) });

  const oldEl = makeIsland({ kind: 'counter', id: 'reach', hash: 'v1' });
  const outgoing = makeRoot([oldEl]);
  const token = harvestIslands(outgoing);

  const freshEl = makeIsland({ kind: 'counter', id: 'reach', hash: 'v1' }); // matched
  const fresh = makeRoot([freshEl]);
  adoptIslands(fresh, token);

  assert.equal(discardCalls.length, 0, 'a claimed island (match or mismatch) must not be treated as an orphan');
});

// ---------------------------------------------------------------------------
// 4. R5 — determinism: same inputs -> same hash -> same reconciliation
// decision, repeated across N cycles.
// ---------------------------------------------------------------------------

test('R5: identical (kind, id, hash) inputs across N harvest/adopt cycles yield the identical decision every time', async () => {
  const { harvestIslands, adoptIslands, registerIslandType, resetForTest } = await loadIslands();
  resetForTest();

  const decisions = [];
  registerIslandType('counter', { onAdopt: (el, info) => decisions.push(info.reused) });

  // Simulate 5 consecutive renders where the underlying value never changes
  // (hash stays 'stable-hash' every time) — this is exactly the "unrelated
  // re-render during a running scrape" scenario T-ISL-2 depends on.
  let carryEl = null;
  for (let i = 0; i < 5; i++) {
    const outgoingEl = carryEl ?? makeIsland({ kind: 'counter', id: 'reach', hash: 'stable-hash' });
    const outgoing = makeRoot([outgoingEl]);
    const token = harvestIslands(outgoing);

    const freshEl = makeIsland({ kind: 'counter', id: 'reach', hash: 'stable-hash' });
    const fresh = makeRoot([freshEl]);
    adoptIslands(fresh, token);
    carryEl = fresh.children[0];
  }

  assert.deepEqual(decisions, [true, true, true, true, true],
    'a stable hash must reconcile identically on every cycle — no hash churn (RENDER-ARCH-DECISION weakness #2)');
});

test('R5: a hash that changes exactly once (mid-sequence) flips the decision exactly once', async () => {
  const { harvestIslands, adoptIslands, registerIslandType, resetForTest } = await loadIslands();
  resetForTest();

  const decisions = [];
  registerIslandType('counter', { onAdopt: (el, info) => decisions.push(info.reused) });

  const hashes = ['a', 'a', 'b', 'b', 'b'];
  let carryEl = makeIsland({ kind: 'counter', id: 'reach', hash: hashes[0] });
  for (let i = 1; i < hashes.length; i++) {
    const outgoing = makeRoot([carryEl]);
    const token = harvestIslands(outgoing);
    const freshEl = makeIsland({ kind: 'counter', id: 'reach', hash: hashes[i] });
    const fresh = makeRoot([freshEl]);
    adoptIslands(fresh, token);
    carryEl = fresh.children[0];
  }

  // i=1: 'a' vs 'a' -> reused=true. i=2: 'a' vs 'b' -> reused=false. i=3: 'b' vs 'b' -> true. i=4: 'b' vs 'b' -> true.
  assert.deepEqual(decisions, [true, false, true, true]);
});

// ---------------------------------------------------------------------------
// 5. Soft cap — warns but still adopts everything correctly.
// ---------------------------------------------------------------------------

test('cap: more than 24 islands in one render still adopts every one correctly, and warns once', async () => {
  const { harvestIslands, adoptIslands, registerIslandType, resetForTest } = await loadIslands();
  resetForTest();

  const adopted = [];
  registerIslandType('counter', { onAdopt: (el) => adopted.push(el.getAttribute('data-island-id')) });

  const COUNT = 30;
  const outgoingEls = [];
  for (let i = 0; i < COUNT; i++) outgoingEls.push(makeIsland({ kind: 'counter', id: `m${i}`, hash: 'v1' }));
  const outgoing = makeRoot(outgoingEls);
  const token = harvestIslands(outgoing);

  const freshEls = [];
  for (let i = 0; i < COUNT; i++) freshEls.push(makeIsland({ kind: 'counter', id: `m${i}`, hash: 'v1' }));
  const fresh = makeRoot(freshEls);

  const originalWarn = console.warn;
  let warnCount = 0;
  let warnMsg = '';
  console.warn = (msg) => { warnCount += 1; warnMsg = msg; };
  try {
    adoptIslands(fresh, token);
  } finally {
    console.warn = originalWarn;
  }

  assert.equal(adopted.length, COUNT, 'every island must still be adopted correctly, even over the cap');
  assert.equal(warnCount, 1, 'exactly one console.warn per over-cap render');
  assert.match(warnMsg, /exceeds the soft cap/i);
});

test('cap: 24 or fewer islands never warns', async () => {
  const { harvestIslands, adoptIslands, resetForTest } = await loadIslands();
  resetForTest();

  const outgoingEls = [];
  for (let i = 0; i < 24; i++) outgoingEls.push(makeIsland({ kind: 'counter', id: `m${i}`, hash: 'v1' }));
  const outgoing = makeRoot(outgoingEls);
  const token = harvestIslands(outgoing);

  const freshEls = [];
  for (let i = 0; i < 24; i++) freshEls.push(makeIsland({ kind: 'counter', id: `m${i}`, hash: 'v1' }));
  const fresh = makeRoot(freshEls);

  const originalWarn = console.warn;
  let warnCount = 0;
  console.warn = () => { warnCount += 1; };
  try {
    adoptIslands(fresh, token);
  } finally {
    console.warn = originalWarn;
  }
  assert.equal(warnCount, 0, 'exactly the cap (24) must not warn');
});

// ---------------------------------------------------------------------------
// 6. XSS-safety — island content is harvested DOM, never re-parsed from a
// string. Behavioral proof (a live-only property survives) + source-level
// proof (neither function touches .innerHTML at all).
// ---------------------------------------------------------------------------

test('XSS-safety (behavioral): a live-only property on the harvested node survives reconciliation untouched (proves no innerHTML round-trip)', async () => {
  const { harvestIslands, adoptIslands, registerIslandType, resetForTest } = await loadIslands();
  resetForTest();
  registerIslandType('counter', {});

  const oldEl = makeIsland({ kind: 'counter', id: 'reach', hash: 'v1' });
  // A property with no HTML/attribute representation at all — if islands.js
  // ever serialized this node and re-parsed it (e.g. via innerHTML), this
  // would be lost. It surviving proves the node object itself was reused.
  oldEl._liveMarker = { tween: 'in-progress', notAString: true };
  const outgoing = makeRoot([oldEl]);
  const token = harvestIslands(outgoing);

  const freshEl = makeIsland({ kind: 'counter', id: 'reach', hash: 'v1' });
  const fresh = makeRoot([freshEl]);
  adoptIslands(fresh, token);

  assert.equal(fresh.children[0]._liveMarker, oldEl._liveMarker,
    'the exact object identity of the live-only marker must survive — proves no serialize/re-parse happened');
});

test('XSS-safety (source-level): neither harvestIslands nor adoptIslands references innerHTML in executable code (comments may discuss it)', async () => {
  const fs = require('fs');
  const src = fs.readFileSync(
    path.resolve(__dirname, '..', 'renderer', 'social', 'core', 'islands.js'),
    'utf8',
  );
  // Strip //-line and /* */-block comments before scanning so the doc-comment
  // prose (which explains the no-innerHTML invariant in English) doesn't
  // false-positive against itself. What must never appear is `.innerHTML` in
  // actual executable code.
  const codeOnly = src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
  assert.ok(!/\.innerHTML/.test(codeOnly),
    'islands.js must never round-trip island content through innerHTML in code — it only moves live DOM nodes');
});

// ---------------------------------------------------------------------------
// Kind registry basics
// ---------------------------------------------------------------------------

test('registerIslandType + hasIslandType: registering with non-function hooks is tolerated (hooks become null, not thrown)', async () => {
  const { registerIslandType, hasIslandType, resetForTest } = await loadIslands();
  resetForTest();
  assert.doesNotThrow(() => registerIslandType('flip', { onAdopt: 'not-a-function' }));
  assert.equal(hasIslandType('flip'), true);
});

test('islands with no data-island-id are skipped (cannot be safely reunited) and left for the wipe to discard', async () => {
  const { harvestIslands, adoptIslands, registerIslandType, resetForTest } = await loadIslands();
  resetForTest();
  const adoptCalls = [];
  registerIslandType('counter', { onAdopt: () => adoptCalls.push(1) });

  const noIdEl = makeIsland({ kind: 'counter', id: undefined, hash: 'v1' });
  // Force-remove the id attr the helper would otherwise set to the string "undefined".
  noIdEl._attrs.delete('data-island-id');
  const outgoing = makeRoot([noIdEl]);
  const token = harvestIslands(outgoing);

  // Fresh DOM has a normal, id-bearing island — it should be treated as a
  // first appearance since nothing with a matching key was parked.
  const freshEl = makeIsland({ kind: 'counter', id: 'reach', hash: 'v1' });
  const fresh = makeRoot([freshEl]);
  adoptIslands(fresh, token);

  assert.equal(adoptCalls.length, 1);
  assert.equal(fresh.children[0], freshEl);
});

// ---------------------------------------------------------------------------
// app.js wiring pins — the two bracket calls exist at the sanctioned anchors.
// ---------------------------------------------------------------------------

test('app.js: imports harvestIslands/adoptIslands from core/islands.js', () => {
  const fs = require('fs');
  const src = fs.readFileSync(
    path.resolve(__dirname, '..', 'renderer', 'social', 'app.js'),
    'utf8',
  );
  assert.match(src, /import \{ harvestIslands, adoptIslands \} from '\.\/core\/islands\.js';/);
});

test('app.js: harvestIslands runs AFTER the sa:dd:close-all dispatch and BEFORE the innerHTML swap', () => {
  const fs = require('fs');
  const src = fs.readFileSync(
    path.resolve(__dirname, '..', 'renderer', 'social', 'app.js'),
    'utf8',
  );
  const ddCloseIdx = src.indexOf("new CustomEvent('sa:dd:close-all')");
  // The harvest ROOTS are decided from the diff (see app.js): 154-7 opens one
  // token per host genuinely about to be replaced, because harvesting detaches
  // nodes and a host that diffs clean would never give them a fresh
  // placeholder to be reunited with.
  const harvestIdx = src.indexOf('const _islandTokens = _harvestRegions.map((regionEl) => [regionEl, harvestIslands(regionEl)]);');
  // W-INT-5 appended commandPaletteHtmlStr/shortcutSheetHtmlStr to the same
  // composed literal, and UNIT 9 (bucket M) inserted meetingHtmlStr between
  // the compare tray and the palette (see tests/compare-app-wiring.test.js's
  // own updated pin). The literal is kept exact, never loosened — this test's
  // whole value is that it anchors on the ONE real swap site.
  // U-LC1 RESCUE (live-QA send-back 2026-08-24): `${commandPaletteHtmlStr}`
  // LEFT this literal. The palette now mounts outside `#app` and is patched in
  // place (components/palette-mount.js) because being inside the wholesale
  // swap cost two rebuilt dialogs and a fresh SVG glass filter per keystroke.
  // The literal stays exact — that is this pin's whole value — it simply names
  // one fewer surface. See tests/palette-app-wiring.test.js for the pins on
  // the palette's own new mount path.
  // S9 final-QA P1-1/P1-2 inserted `${routeOverlayLayer}` after
  // `${importModalHtml}`: the ROUTE-OVERLAY LAYER (00-base.css's
  // `.route-overlays`, z 230), the one fixed layer that owns the rung for a
  // route's own viewport-docked surfaces. It has to mount HERE, as a sibling of
  // the shell, because anything a screen's render() emits is sealed inside
  // `.route-workbench__content` (`position:relative; z-index:1`) and can never
  // paint above chrome. The literal stays exact and full-order — it simply
  // names one more surface.
  // 1.5.2 (Unit F) inserted `${whatsNewHtml}` after `${importModalHtml}`: the
  // "What's new" popup, another shell-level overlay rendered off state and null
  // on every launch but the first one after an update. Full-order pin, still
  // exact — one more surface named, nothing loosened.
  // 154-4/154-6 B1 · there is no single `app.innerHTML` swap left to anchor on:
  // the one commit point became three region commits, each string-diffed
  // against the markup its host already holds. The FIRST of those commits (the
  // chrome, which carries the route body inside it) is the anchor now, and the
  // ordering this test exists to protect is unchanged — harvest may not run
  // until the dropdown engine has closed, and may not run after the DOM it is
  // harvesting from has been replaced.
  const swapIdx = src.indexOf('if (wantChrome && commitHost(_chromeHostEl, shellHtml)) {');
  assert.ok(ddCloseIdx > -1 && harvestIdx > -1 && swapIdx > -1, 'all three anchors must exist');
  assert.ok(ddCloseIdx < harvestIdx, 'harvestIslands must run after the dd-close-all dispatch');
  assert.ok(harvestIdx < swapIdx, 'harvestIslands must run before the innerHTML swap');
});

test('app.js: adoptIslands runs AFTER the innerHTML swap and BEFORE applyRestore()', () => {
  const fs = require('fs');
  const src = fs.readFileSync(
    path.resolve(__dirname, '..', 'renderer', 'social', 'app.js'),
    'utf8',
  );
  // W-INT-5 appended commandPaletteHtmlStr/shortcutSheetHtmlStr to the same
  // composed literal, and UNIT 9 (bucket M) inserted meetingHtmlStr between
  // the compare tray and the palette (see tests/compare-app-wiring.test.js's
  // own updated pin). The literal is kept exact, never loosened — this test's
  // whole value is that it anchors on the ONE real swap site.
  // U-LC1 RESCUE (live-QA send-back 2026-08-24): `${commandPaletteHtmlStr}`
  // LEFT this literal. The palette now mounts outside `#app` and is patched in
  // place (components/palette-mount.js) because being inside the wholesale
  // swap cost two rebuilt dialogs and a fresh SVG glass filter per keystroke.
  // The literal stays exact — that is this pin's whole value — it simply names
  // one fewer surface. See tests/palette-app-wiring.test.js for the pins on
  // the palette's own new mount path.
  // S9 final-QA P1-1/P1-2 inserted `${routeOverlayLayer}` after
  // `${importModalHtml}`: the ROUTE-OVERLAY LAYER (00-base.css's
  // `.route-overlays`, z 230), the one fixed layer that owns the rung for a
  // route's own viewport-docked surfaces. It has to mount HERE, as a sibling of
  // the shell, because anything a screen's render() emits is sealed inside
  // `.route-workbench__content` (`position:relative; z-index:1`) and can never
  // paint above chrome. The literal stays exact and full-order — it simply
  // names one more surface.
  // 154-4/154-6 B1 · there is no single `app.innerHTML` swap left to anchor on:
  // the one commit point became three region commits, each string-diffed
  // against the markup its host already holds. The FIRST of those commits (the
  // chrome, which carries the route body inside it) is the anchor now, and the
  // ordering this test exists to protect is unchanged — harvest may not run
  // until the dropdown engine has closed, and may not run after the DOM it is
  // harvesting from has been replaced.
  const swapIdx = src.indexOf('if (wantChrome && commitHost(_chromeHostEl, shellHtml)) {');
  const adoptIdx = src.indexOf('for (const [regionEl, token] of _islandTokens) adoptIslands(regionEl, token);');
  const applyRestoreCallIdx = src.indexOf('applyRestore();');
  assert.ok(swapIdx > -1 && adoptIdx > -1 && applyRestoreCallIdx > -1, 'all three anchors must exist');
  assert.ok(swapIdx < adoptIdx, 'adoptIslands must run after the innerHTML swap');
  assert.ok(adoptIdx < applyRestoreCallIdx, 'adoptIslands must run before applyRestore() is invoked');
});
