'use strict';

// tests/focus-island.test.js
//
// RENDER-ARCH-DECISION.md T-ISL-4 (PHASE5-FIXLIST.md SEQUENCED TAIL) — the
// implicit 'focus' island kind: core/islands.js's harvestIslands()/
// adoptIslands() auto-detect `doc.activeElement` as a synthetic focus island
// when it's a text-entry element inside #app, and components/focus-island.js
// supplies that kind's lifecycle hooks. Proves the caret-race hardening the
// fixlist names explicitly:
//
//   1. A focused text input survives a same-render harvest/adopt round-trip
//      with the SAME live node (not a clone) — value/selectionStart/
//      selectionEnd/listeners all travel with it via node identity, never
//      re-derived from a hash.
//   2. "Stale hash must not clobber a live caret": the fresh render's
//      `value=` attribute for that field is DELIBERATELY stale (mirrors a
//      real uncontrolled-input re-render where state hasn't caught up with
//      every keystroke) — the live node's caret/value win regardless, because
//      the hash gates on FIELD IDENTITY (the stable selector), never on the
//      live value.
//   3. Type-during-async-rerender caret race (the dropdown-engine-conventions
//      dedicated test the brief calls for): a caret mid-string (not at the
//      end) survives an intervening harvest/adopt cycle untouched — proving
//      this is real node-identity preservation, not scroll-keeper's
//      selection-clamping restoreFocus() path (which would reset an
//      out-of-range caret, not preserve an in-range one exactly).
//   4. Double-restore guard: a re-adopted node is marked
//      `_saFocusIslandReadopted`, and scroll-keeper.js's restoreFocus() (the
//      belt-and-braces fallback, still called unconditionally by app.js)
//      detects and skips it — proving no double .focus()/.setSelectionRange()
//      race between the two mechanisms on the same tick.
//   5. Orphan discard: focus moved to a field that no longer exists in the
//      fresh render -> onDiscard fires, no leak, no throw.
//   6. Verified no-op when components/focus-island.js was never imported
//      (the 'focus' kind isn't registered) — matches every other island
//      kind's "missing registration degrades to today's behavior" contract.
//   7. TYPE-01 / render-scroll-preservation / dropdown-engine stay green
//      UNCHANGED — asserted by simply running those suites alongside this
//      one in the same command (not duplicated here); this file only proves
//      the NEW mechanism in isolation, per RENDER-ARCH-DECISION's own gate
//      wording for T-ISL-4.
//
// No jsdom in this repo (grep-verified elsewhere) — reuses the same
// hand-rolled FakeElement DOM shim style as tests/islands.test.js/
// tests/counter-island.test.js, extended with querySelector/contains (the
// implicit-focus path needs both; explicit islands never did).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const ISLANDS_URL = 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'core', 'islands.js');
const FOCUS_URL = 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'components', 'focus-island.js');
const KEEPER_URL = 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'core', 'scroll-keeper.js');

// ---------------------------------------------------------------------------
// Minimal DOM shim (mirrors tests/islands.test.js's FakeElement), extended
// with the handful of Element/Document methods the implicit-focus path uses
// that no explicit island ever needed: `.contains()` (root scoping) and a
// document-level `.querySelector()` (fresh-side selector resolution).
// ---------------------------------------------------------------------------

function _camelToDash(s) {
  return 'data-' + s.replace(/([A-Z])/g, '-$1').toLowerCase();
}

// Array-like (NOT a real Array) proxy over an internal Array, mimicking the
// real DOM's `Element.children` (an HTMLCollection) — which has numeric
// indices + `.length` but critically NO `.indexOf`/`.map`/etc. Array.prototype
// methods. This distinction is load-bearing: a real production bug
// (`renderer/social/core/islands.js`'s `_focusPositionPath` originally called
// `node.parentNode.children.indexOf(node)`) was invisible to this test suite
// entirely because an earlier version of this shim used a plain Array for
// `.children`, which DOES have `.indexOf` — masking a TypeError that only
// ever threw in a real browser (caught via live Electron verification, not
// this unit suite — see this unit's own memory note). Every future test
// touching `.children` from PRODUCTION code (islands.js, not this shim's own
// internal bookkeeping) is protected against silently re-introducing the same
// class of Array-vs-HTMLCollection API assumption by this wrapper.
function _makeChildrenCollection(arr) {
  return new Proxy(arr, {
    get(target, prop, receiver) {
      if (['indexOf', 'map', 'filter', 'forEach', 'find', 'includes'].includes(prop)) {
        return undefined; // HTMLCollection has none of these Array.prototype methods
      }
      return Reflect.get(target, prop, receiver);
    },
  });
}

class FakeElement {
  constructor(tag, attrs = {}) {
    this.tagName = tag;
    this._attrs = new Map(Object.entries(attrs));
    this._childrenArr = [];
    this.parentNode = null;
    this.value = attrs.value !== undefined ? attrs.value : '';
    this.type = attrs.type || 'text';
    this.id = attrs.id || '';
    this.selectionStart = null;
    this.selectionEnd = null;
    this._focused = false;
    this.dataset = new Proxy({}, {
      get: (_t, prop) => this._attrs.get(_camelToDash(prop)),
      set: (_t, prop, val) => { this._attrs.set(_camelToDash(prop), val); return true; },
      has: (_t, prop) => this._attrs.has(_camelToDash(prop)),
    });
  }

  // Public `.children` is the HTMLCollection-shaped proxy (see
  // _makeChildrenCollection above) — production code (islands.js) must only
  // use indexed access (`children[i]`) or `.length`, never Array.prototype
  // methods, exactly like the real DOM.
  get children() {
    return _makeChildrenCollection(this._childrenArr);
  }

  getAttribute(name) {
    if (name === 'name') return this._attrs.get('name') || null;
    return this._attrs.has(name) ? this._attrs.get(name) : null;
  }

  appendChild(child) {
    child.parentNode = this;
    this._childrenArr.push(child);
    return child;
  }

  removeChild(child) {
    const i = this._childrenArr.indexOf(child);
    if (i >= 0) this._childrenArr.splice(i, 1);
    child.parentNode = null;
    return child;
  }

  replaceChild(newChild, oldChild) {
    const i = this._childrenArr.indexOf(oldChild);
    if (i < 0) throw new Error('replaceChild: oldChild not found');
    this._childrenArr[i] = newChild;
    oldChild.parentNode = null;
    newChild.parentNode = this;
    return oldChild;
  }

  replaceWith(newEl) {
    if (this.parentNode) this.parentNode.replaceChild(newEl, this);
  }

  contains(el) {
    let node = el;
    let guard = 0;
    while (node && guard < 1000) {
      if (node === this) return true;
      node = node.parentNode;
      guard += 1;
    }
    return false;
  }

  focus() { this._focused = true; }
  setSelectionRange(s, e) { this.selectionStart = s; this.selectionEnd = e; }

  // querySelectorAll: only the exact selector islands.js issues.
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

  // querySelector: supports the two shapes stableSelectorFor() produces for
  // a plain <input> — `[data-action="X"][value="Y"]` / `[data-action="X"]`
  // / `[name="X"]` / `#id` — by walking the tree and testing attributes
  // directly rather than a real CSS engine (good enough for this shim's
  // scope, mirrors the philosophy of the querySelectorAll stub above).
  querySelector(selector) {
    let found = null;
    const matches = (el) => {
      if (selector.startsWith('#')) return el.id === selector.slice(1);
      // action/value/name attribute-selector forms, e.g.
      // [data-action="q"][value="ab"] or [data-action="q"] or [name="q"].
      const parts = [...selector.matchAll(/\[([\w-]+)="([^"]*)"\]/g)];
      if (!parts.length) return false;
      return parts.every(([, attr, val]) => {
        if (attr === 'data-action') return (el._attrs.get('data-action') || '') === val;
        if (attr === 'value') return String(el.value ?? '') === val;
        if (attr === 'name') return (el._attrs.get('name') || '') === val;
        return (el._attrs.get(attr) || '') === val;
      });
    };
    const walk = (el) => {
      if (found) return;
      for (const child of el.children) {
        if (matches(child)) { found = child; return; }
        walk(child);
        if (found) return;
      }
    };
    if (matches(this)) return this;
    walk(this);
    return found;
  }
}

function makeRoot(children) {
  const root = new FakeElement('div', { id: 'app' });
  for (const c of children) root.appendChild(c);
  return root;
}

function makeInput({ dataAction, value = '', selectionStart = null, selectionEnd = null } = {}) {
  const attrs = { value };
  if (dataAction) attrs['data-action'] = dataAction;
  const el = new FakeElement('INPUT', attrs);
  el.tagName = 'INPUT';
  el.value = value;
  el.selectionStart = selectionStart;
  el.selectionEnd = selectionEnd;
  return el;
}

function makeFakeDoc(root, activeElement) {
  return {
    activeElement,
    getElementById: (id) => (id === 'app' ? root : null),
    querySelector: (sel) => root.querySelector(sel),
  };
}

async function loadModules() {
  const islands = await import(ISLANDS_URL);
  const focus = await import(FOCUS_URL);
  const keeper = await import(KEEPER_URL);
  return { islands, focus, keeper };
}

// Cache-busting re-import so a resetForTest() (which wipes core/islands.js's
// _kinds registry) re-triggers focus-island.js's top-level
// registerIslandType('focus', ...) side effect — same trick
// tests/counter-island.test.js/tests/chart-island.test.js use for the
// identical reason. Uses a monotonically-incrementing counter rather than
// Date.now() (which those two files use) — this file's tests issue enough
// re-imports in quick succession that two calls can land in the same
// millisecond, producing an IDENTICAL '?bust=' query string that Node's ESM
// loader then treats as a cache HIT (skipping the top-level
// registerIslandType side effect entirely) instead of a fresh module
// evaluation — a genuine, reproducible flake verified while building this
// file (5 rapid iterations of the Date.now() version produced 3 silent cache
// hits). A per-process counter can never collide.
let _focusBustCounter = 0;
async function ensureFocusRegistered(islands) {
  if (!islands.hasIslandType('focus')) {
    _focusBustCounter += 1;
    await import(FOCUS_URL + '?bust=' + _focusBustCounter);
  }
}

let prevCSS;
test.before(() => {
  prevCSS = globalThis.CSS;
  // Real CSS.escape isn't available under plain Node; identity-escape is
  // sufficient for these ASCII test selectors (same shim
  // render-scroll-preservation.test.js/dropdown-engine.test.js use).
  globalThis.CSS = { escape: (s) => String(s) };
});
test.after(() => {
  if (prevCSS === undefined) delete globalThis.CSS; else globalThis.CSS = prevCSS;
});

// ---------------------------------------------------------------------------
// 1. Basic round-trip: the live node survives harvest/adopt with identity.
// ---------------------------------------------------------------------------

test('focus island: a focused text input round-trips through harvest/adopt as the SAME live node', async () => {
  const { islands } = await loadModules();
  const { harvestIslands, adoptIslands, resetForTest, hasIslandType } = islands;
  resetForTest();
  await ensureFocusRegistered(islands);
  assert.ok(hasIslandType('focus'), 'focus kind must be registered after import');

  const liveInput = makeInput({ dataAction: 'geo-search', value: 'law', selectionStart: 3, selectionEnd: 3 });
  const outgoingRoot = makeRoot([liveInput]);
  const doc = makeFakeDoc(outgoingRoot, liveInput);

  const token = harvestIslands(outgoingRoot, doc);

  // Simulate the innerHTML wipe: a brand-new tree with a FRESH (stale-value)
  // input at the same logical position.
  const freshInput = makeInput({ dataAction: 'geo-search', value: 'l' }); // stale — view hasn't caught up to the user's 3rd keystroke yet
  const freshRoot = makeRoot([freshInput]);

  adoptIslands(freshRoot, token, doc);

  // The LIVE node must now be the one attached under freshRoot, not the
  // freshly-parsed placeholder.
  assert.equal(freshRoot.children[0], liveInput, 'the re-adopted node must be the SAME live object, not a clone');
  assert.equal(Array.prototype.includes.call(freshRoot.children, freshInput), false, 'the stale fresh placeholder must be discarded from the DOM');
  assert.equal(liveInput.value, 'law', 'the live value (what the user actually typed) survives, not the stale fresh value');
  assert.equal(liveInput.selectionStart, 3, 'caret start untouched — never reset to 0');
  assert.equal(liveInput.selectionEnd, 3, 'caret end untouched');
});

// ---------------------------------------------------------------------------
// 2. "Stale hash must not clobber a live caret" — the exact PHASE5-FIXLIST
//    wording. Hash is FIELD IDENTITY (the selector), never the live value,
//    so a mismatched/stale rendered value never triggers a discard.
// ---------------------------------------------------------------------------

test('focus island: hash is field identity (selector), not value — a stale fresh value never discards the live caret', async () => {
  const { islands } = await loadModules();
  const { harvestIslands, adoptIslands, resetForTest, hasIslandType } = islands;
  resetForTest();
  await ensureFocusRegistered(islands);
  assert.ok(hasIslandType('focus'));

  // User has typed far ahead of what any hypothetical value-based hash
  // compare would have captured — if this were value-hashed, this would look
  // like a "hash mismatch" and (per R1) get discarded. It must NOT be.
  const liveInput = makeInput({ dataAction: 'q', value: 'the quick brown fox', selectionStart: 19, selectionEnd: 19 });
  const outgoingRoot = makeRoot([liveInput]);
  const doc = makeFakeDoc(outgoingRoot, liveInput);
  const token = harvestIslands(outgoingRoot, doc);

  const freshInput = makeInput({ dataAction: 'q', value: '' }); // view's stale echo of state.query
  const freshRoot = makeRoot([freshInput]);
  adoptIslands(freshRoot, token, doc);

  assert.equal(freshRoot.children[0], liveInput, 'live node wins regardless of the fresh render\'s stale value');
  assert.equal(liveInput.value, 'the quick brown fox', 'nothing typed is lost');
});

// ---------------------------------------------------------------------------
// 3. Type-during-async-rerender caret race — a mid-string caret (not at the
//    end) survives EXACTLY, proving real node-identity (not scroll-keeper's
//    clamp-to-length restoreFocus() heuristic, which would behave differently
//    for an out-of-range vs in-range caret).
// ---------------------------------------------------------------------------

test('focus island: a mid-string caret survives an intervening background re-render untouched (caret-race repro)', async () => {
  const { islands } = await loadModules();
  const { harvestIslands, adoptIslands, resetForTest, hasIslandType } = islands;
  resetForTest();
  await ensureFocusRegistered(islands);
  assert.ok(hasIslandType('focus'));

  // Caret sits in the MIDDLE of the string (typed "helloworld", caret placed
  // back at index 5 to insert a space) — this is the exact shape that a
  // clamp-only restore (scroll-keeper's restoreFocus, which just clamps to
  // value.length) could accidentally "fix" into looking correct by
  // coincidence. Node-identity preservation must get this right for the
  // NON-coincidental reason: it's the same node.
  const liveInput = makeInput({ dataAction: 'rename', value: 'helloworld', selectionStart: 5, selectionEnd: 5 });
  const outgoingRoot = makeRoot([liveInput]);
  const doc = makeFakeDoc(outgoingRoot, liveInput);

  // Simulate TWO consecutive background renders (e.g. an activity poll tick
  // followed immediately by a scrape-progress tick) while the user is mid
  // keystroke between them — the live node must survive both cycles with the
  // SAME caret.
  for (let cycle = 0; cycle < 2; cycle += 1) {
    const token = harvestIslands(outgoingRoot, doc);
    const freshInput = makeInput({ dataAction: 'rename', value: 'helloworld' });
    const freshRoot = makeRoot([freshInput]);
    adoptIslands(freshRoot, token, doc);
    assert.equal(freshRoot.children[0], liveInput, `cycle ${cycle}: live node still wins`);
    assert.equal(liveInput.selectionStart, 5, `cycle ${cycle}: caret start still exactly 5`);
    assert.equal(liveInput.selectionEnd, 5, `cycle ${cycle}: caret end still exactly 5`);
    // Re-parent for the next cycle's harvest (mirrors app.js re-using #app).
    outgoingRoot.children.length = 0;
    outgoingRoot.appendChild(liveInput);
  }
});

// ---------------------------------------------------------------------------
// 4. Double-restore guard: scroll-keeper's restoreFocus() must detect a
//    re-adopted node and skip it (no double .focus()/.setSelectionRange()).
// ---------------------------------------------------------------------------

test('double-restore guard: a re-adopted focus-island node is marked, and restoreFocus() skips it', async () => {
  const { islands, keeper } = await loadModules();
  const { harvestIslands, adoptIslands, resetForTest, hasIslandType } = islands;
  resetForTest();
  await ensureFocusRegistered(islands);
  assert.ok(hasIslandType('focus'));

  const liveInput = makeInput({ dataAction: 'geo-search', value: 'law', selectionStart: 3, selectionEnd: 3 });
  const outgoingRoot = makeRoot([liveInput]);
  const doc = makeFakeDoc(outgoingRoot, liveInput);
  const token = harvestIslands(outgoingRoot, doc);

  const freshInput = makeInput({ dataAction: 'geo-search', value: 'la' });
  const freshRoot = makeRoot([freshInput]);
  adoptIslands(freshRoot, token, doc);

  assert.equal(liveInput._saFocusIslandReadopted, true, 'islands.js must mark the reused node');
  assert.equal(islands.wasFocusIslandReadopted(liveInput), true, 'the exported read-only helper agrees with the raw property');
  assert.equal(islands.wasFocusIslandReadopted(freshInput), false, 'the discarded fresh placeholder was never marked');
  assert.equal(islands.wasFocusIslandReadopted(null), false, 'a null element never throws and reads as false');

  // Now simulate app.js's belt-and-braces restoreFocus() call, which
  // normally runs unconditionally after adoptIslands. It must find the
  // marker and skip re-focusing/re-selecting — proven by asserting
  // setSelectionRange is never invoked a SECOND time (it wasn't called at
  // all by the island itself, so a call count of 0 here proves restoreFocus
  // genuinely skipped, not that it happened to compute the same numbers).
  let setSelectionCalls = 0;
  const originalSetSelectionRange = liveInput.setSelectionRange.bind(liveInput);
  liveInput.setSelectionRange = (...args) => { setSelectionCalls += 1; return originalSetSelectionRange(...args); };
  let focusCalls = 0;
  const originalFocus = liveInput.focus.bind(liveInput);
  liveInput.focus = (...args) => { focusCalls += 1; return originalFocus(...args); };

  // restoreFocus needs a document whose querySelector resolves to the (now
  // re-adopted) liveInput for the snapshotted selector.
  const restoreDoc = { querySelector: (sel) => freshRoot.querySelector(sel) };
  keeper.restoreFocus({ selector: '[data-action="geo-search"]', selStart: 3, selEnd: 3 }, restoreDoc);

  assert.equal(focusCalls, 0, 'restoreFocus must NOT call .focus() on an already-island-restored node');
  assert.equal(setSelectionCalls, 0, 'restoreFocus must NOT call .setSelectionRange() on an already-island-restored node');
});

test('restoreFocus: still restores normally when the marker is absent (no island involved)', async () => {
  const { keeper } = await loadModules();
  let focusCalls = 0;
  const el = { value: 'x', focus() { focusCalls += 1; }, setSelectionRange() {} };
  const doc = { querySelector: (sel) => (sel === '[data-action="y"]' ? el : null) };
  keeper.restoreFocus({ selector: '[data-action="y"]', selStart: 1, selEnd: 1 }, doc);
  assert.equal(focusCalls, 1, 'restoreFocus must still run its normal path when no island marker is present');
});

// ---------------------------------------------------------------------------
// 5. Orphan discard: the focused field no longer exists in the fresh render.
// ---------------------------------------------------------------------------

test('focus island: a field removed from the fresh render is discarded, not leaked or thrown', async () => {
  const { islands } = await loadModules();
  const { harvestIslands, adoptIslands, resetForTest, hasIslandType } = islands;
  resetForTest();
  await ensureFocusRegistered(islands);
  assert.ok(hasIslandType('focus'));

  const liveInput = makeInput({ dataAction: 'temp-filter', value: 'x' });
  const outgoingRoot = makeRoot([liveInput]);
  const doc = makeFakeDoc(outgoingRoot, liveInput);
  const token = harvestIslands(outgoingRoot, doc);

  // Fresh render no longer has this field at all (e.g. filter panel closed).
  const freshRoot = makeRoot([]);
  assert.doesNotThrow(() => adoptIslands(freshRoot, token, doc));
  assert.equal(freshRoot.children.length, 0, 'no orphaned node leaks into the fresh DOM');
});

// ---------------------------------------------------------------------------
// 6. Verified no-op when focus-island.js was never imported.
// ---------------------------------------------------------------------------

test('focus island: harvestIslands/adoptIslands are a true no-op for activeElement when the focus kind is unregistered', async () => {
  _focusBustCounter += 1;
  const islands = await import(ISLANDS_URL + '?bust=' + _focusBustCounter);
  islands.resetForTest(); // 'focus' kind never (re-)registered after this reset in THIS test
  assert.equal(islands.hasIslandType('focus'), false);

  const liveInput = makeInput({ dataAction: 'q', value: 'abc' });
  const outgoingRoot = makeRoot([liveInput]);
  const doc = makeFakeDoc(outgoingRoot, liveInput);
  const token = islands.harvestIslands(outgoingRoot, doc);

  // liveInput must NOT have been detached — harvest should have left it
  // exactly where it was (today's default: the wipe simply discards it,
  // same as before T-ISL-4 existed).
  assert.equal(liveInput.parentNode, outgoingRoot, 'without the focus kind registered, activeElement must never be detached');

  const freshInput = makeInput({ dataAction: 'q', value: 'abc' });
  const freshRoot = makeRoot([freshInput]);
  assert.doesNotThrow(() => islands.adoptIslands(freshRoot, token, doc));
  assert.equal(freshRoot.children[0], freshInput, 'fresh node is left as rendered — no reconciliation attempted');
});

// ---------------------------------------------------------------------------
// 7. Non-text activeElement (button, select, checkbox) is never harvested.
// ---------------------------------------------------------------------------

test('focus island: a focused BUTTON/SELECT/checkbox is never treated as a focus island', async () => {
  const { islands } = await loadModules();
  const { harvestIslands, resetForTest, hasIslandType } = islands;
  resetForTest();
  await ensureFocusRegistered(islands);
  assert.ok(hasIslandType('focus'));

  for (const shape of [
    { tag: 'BUTTON', type: undefined },
    { tag: 'SELECT', type: undefined },
    { tag: 'INPUT', type: 'checkbox' },
    { tag: 'INPUT', type: 'radio' },
  ]) {
    const el = new FakeElement(shape.tag, shape.type ? { type: shape.type } : {});
    el.tagName = shape.tag;
    if (shape.type) el.type = shape.type;
    const root = makeRoot([el]);
    const doc = makeFakeDoc(root, el);
    harvestIslands(root, doc);
    assert.equal(el.parentNode, root, `${shape.tag}${shape.type ? `[type=${shape.type}]` : ''} must never be detached as a focus island`);
  }
});

// ---------------------------------------------------------------------------
// 8. activeElement outside #app is never harvested.
// ---------------------------------------------------------------------------

test('focus island: activeElement outside root is never harvested', async () => {
  const { islands } = await loadModules();
  const { harvestIslands, resetForTest, hasIslandType } = islands;
  resetForTest();
  await ensureFocusRegistered(islands);
  assert.ok(hasIslandType('focus'));

  const outsideInput = makeInput({ dataAction: 'palette-search', value: 'abc' });
  const root = makeRoot([]); // outsideInput is NOT a child of root
  const doc = makeFakeDoc(root, outsideInput);
  assert.doesNotThrow(() => harvestIslands(root, doc));
  assert.equal(outsideInput.parentNode, null, 'never touched — was never inside root to begin with');
});
