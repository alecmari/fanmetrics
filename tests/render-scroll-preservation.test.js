// tests/render-scroll-preservation.test.js
//
// Unit tests for the central render-cycle scroll + focus preservation logic
// that lives in renderer/social/core/scroll-keeper.js and is wired into the
// central render() path in app.js.
//
// Test contract:
//   1. Same-route re-render: scroll position captured just before the innerHTML
//      swap is restored on the .content element after the swap.
//   2. Route change: scroll resets to the destination route's saved position,
//      or 0 when the route has never been visited before (first-visit default).
//   3. Saved position returned on back-navigation: a route's last scroll is
//      stored and retrieved correctly across visits.
//   4. Content shrink: restore is clamped so the app never scrolls below the
//      fold when the new layout is shorter than the old snapshot.
//   5. Focus preservation: stableSelectorFor() produces the right selector for
//      various element shapes; snapshotFocus/restoreFocus round-trip correctly.
//   6. Focus NOT preserved on route change: focusSel is null when routes differ.

'use strict';

const { test, beforeEach } = require('node:test');
const assert = require('node:assert');
const path = require('path');

// ---------------------------------------------------------------------------
// Load the ESM module under CommonJS test runner.
// The worktree uses "type": "module" for the renderer source, so we read the
// source and run it through a factory (same approach as scroll-preserve.test.js).
// ---------------------------------------------------------------------------
const fs = require('fs');

const SRC = fs.readFileSync(
  path.resolve(__dirname, '..', 'renderer', 'social', 'core', 'scroll-keeper.js'),
  'utf8',
);

// Strip the ES `export` keywords so the code can run inside a Function body.
const STRIPPED = SRC
  .replace(/^export\s+function\s+/gm, 'function ')
  .replace(/^export\s+const\s+/gm, 'const ')
  .replace(/^export\s+\{[^}]*\}\s*;?\s*$/gm, '');

// Build a factory that accepts a fake `document` object and returns all the
// exported helpers.  CSS.escape is used by stableSelectorFor — provide a
// minimal shim.
function buildModule(fakeDocument) {
  // Minimal CSS.escape shim: identity for ASCII, good enough for test selectors.
  const CSS = { escape: (s) => String(s).replace(/[!"#$%&'()*+,.\/:;<=>?@[\\\]^`{|}~]/g, '\\$&') };
  // eslint-disable-next-line no-new-func
  const factory = new Function(
    'document',
    'CSS',
    `${STRIPPED}
    return {
      contentScrollTop,
      captureBeforeRender,
      applyAfterRender,
      commitRoute,
      resetForTest,
      snapshotFocus,
      stableSelectorFor,
      restoreFocus,
    };`,
  );
  return factory(fakeDocument, CSS);
}

// ---------------------------------------------------------------------------
// Fake DOM helpers
// ---------------------------------------------------------------------------

function makeContentEl({ scrollTop = 0, scrollHeight = 5000, clientHeight = 1000 } = {}) {
  return { scrollTop, scrollHeight, clientHeight };
}

function makeDoc(contentEl, appEl) {
  const qs = (sel) => {
    if (sel === '.content') return contentEl;
    if (sel === '#app') return appEl;
    // For focus restoration: querySelector returns the matching child from #app
    if (appEl && typeof appEl._findBySelector === 'function') return appEl._findBySelector(sel);
    return null;
  };
  return { querySelector: qs };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

// Reset keeper state before each test so tests are isolated.
let mod;
beforeEach(() => {
  const contentEl = makeContentEl();
  const doc = makeDoc(contentEl, null);
  mod = buildModule(doc);
  mod.resetForTest();
});

test('captureBeforeRender: first visit returns targetY=0 and sameRoute=false', () => {
  const contentEl = makeContentEl({ scrollTop: 0 });
  const doc = makeDoc(contentEl, null);
  const m = buildModule(doc);
  m.resetForTest();

  const { targetY, sameRoute } = m.captureBeforeRender('trends');
  assert.equal(targetY, 0, 'first visit should default to 0');
  assert.equal(sameRoute, false, 'no prior route → not sameRoute');
});

test('captureBeforeRender: same-route re-render returns live scroll as targetY', () => {
  const contentEl = makeContentEl({ scrollTop: 350, scrollHeight: 5000, clientHeight: 1000 });
  const doc = makeDoc(contentEl, null);
  const m = buildModule(doc);
  m.resetForTest();

  // First render commits 'trends' as the current route.
  m.captureBeforeRender('trends');
  m.commitRoute('trends');

  // Second call on the same route — should return sameRoute=true and targetY=live scroll.
  const { targetY, sameRoute } = m.captureBeforeRender('trends');
  assert.equal(sameRoute, true, 'same route → sameRoute must be true');
  assert.equal(targetY, 350, 'same-route targetY must equal live .content.scrollTop');
});

test('captureBeforeRender: route change returns 0 for an unvisited destination', () => {
  const contentEl = makeContentEl({ scrollTop: 500 });
  const doc = makeDoc(contentEl, null);
  const m = buildModule(doc);
  m.resetForTest();

  m.captureBeforeRender('dashboard');
  m.commitRoute('dashboard');

  // Navigate to a route that has never been visited.
  const { targetY, sameRoute } = m.captureBeforeRender('trends');
  assert.equal(sameRoute, false);
  assert.equal(targetY, 0, 'unvisited route defaults to 0');
});

test('captureBeforeRender: route change restores saved scroll for a previously-visited route', () => {
  const contentEl = makeContentEl({ scrollTop: 0 });
  const doc = makeDoc(contentEl, null);
  const m = buildModule(doc);
  m.resetForTest();

  // First render on trends at top.
  m.captureBeforeRender('trends');
  m.commitRoute('trends');

  // User scrolls to 420 on the trends screen, then triggers a filter re-render.
  // captureBeforeRender reads the live .content.scrollTop (420) and persists it
  // as the outgoing scroll for 'trends' right before the swap.
  contentEl.scrollTop = 420;
  m.captureBeforeRender('trends'); // saves trends→420 before same-route re-render
  m.commitRoute('trends');

  // User then navigates away to dashboard. captureBeforeRender reads scroll=420
  // again (the user hasn't moved since the last render) and saves trends→420.
  // Destination is dashboard (unvisited) so targetY=0.
  contentEl.scrollTop = 420; // still at 420 when the navigation click happens
  m.captureBeforeRender('dashboard');
  m.commitRoute('dashboard');

  // Return to trends — should restore 420.
  contentEl.scrollTop = 0; // innerHTML swap resets scroll
  const { targetY } = m.captureBeforeRender('trends');
  assert.equal(targetY, 420, 'back-navigation must restore last saved scroll for that route');
});

test('applyAfterRender: restores exact targetY when content is tall enough', () => {
  const contentEl = makeContentEl({ scrollTop: 0, scrollHeight: 5000, clientHeight: 900 });
  const doc = makeDoc(contentEl, null);
  const m = buildModule(doc);

  m.applyAfterRender(600);
  assert.equal(contentEl.scrollTop, 600);
});

test('applyAfterRender: clamps targetY when content shrank after render', () => {
  // After a filter toggle the list shrank: scrollHeight 1200, viewport 900 → max 300.
  const contentEl = makeContentEl({ scrollTop: 0, scrollHeight: 1200, clientHeight: 900 });
  const doc = makeDoc(contentEl, null);
  const m = buildModule(doc);

  // User was at 800 on the old layout; after shrink that would be below the fold.
  m.applyAfterRender(800);
  assert.equal(contentEl.scrollTop, 300, 'must clamp to new scrollHeight - clientHeight');
});

test('applyAfterRender: clamps to 0 when content is shorter than viewport', () => {
  const contentEl = makeContentEl({ scrollTop: 0, scrollHeight: 500, clientHeight: 900 });
  const doc = makeDoc(contentEl, null);
  const m = buildModule(doc);

  m.applyAfterRender(999);
  assert.equal(contentEl.scrollTop, 0, 'no scrollable space → must stay at 0');
});

test('full round-trip: same-route scroll is preserved through a simulated render cycle', () => {
  const contentEl = makeContentEl({ scrollTop: 420, scrollHeight: 5000, clientHeight: 1000 });
  const doc = makeDoc(contentEl, null);
  const m = buildModule(doc);
  m.resetForTest();

  // Simulate first render.
  m.captureBeforeRender('trends');
  m.commitRoute('trends');

  // User scrolls to 420.
  contentEl.scrollTop = 420;

  // Platform toggle fires → second render on same route.
  const { targetY, sameRoute } = m.captureBeforeRender('trends');
  assert.equal(sameRoute, true);

  // Simulate innerHTML wipe (scrollTop resets to 0).
  contentEl.scrollTop = 0;

  // Restore.
  m.applyAfterRender(targetY);
  m.commitRoute('trends');

  assert.equal(contentEl.scrollTop, 420, 'scroll must be preserved across same-route re-render');
});

test('full round-trip: route change resets scroll to 0 for first visit', () => {
  const contentEl = makeContentEl({ scrollTop: 800, scrollHeight: 5000, clientHeight: 1000 });
  const doc = makeDoc(contentEl, null);
  const m = buildModule(doc);
  m.resetForTest();

  // Render dashboard at scroll 800.
  m.captureBeforeRender('dashboard');
  m.commitRoute('dashboard');
  contentEl.scrollTop = 800;

  // Navigate to trends (first visit).
  const { targetY, sameRoute } = m.captureBeforeRender('trends');
  assert.equal(sameRoute, false);
  contentEl.scrollTop = 0; // innerHTML swap
  m.applyAfterRender(targetY);
  m.commitRoute('trends');

  assert.equal(contentEl.scrollTop, 0, 'first visit to a new route must start at top');
});

// ---------------------------------------------------------------------------
// Focus preservation
// ---------------------------------------------------------------------------

test('stableSelectorFor: uses #id when present', () => {
  const contentEl = makeContentEl();
  const doc = makeDoc(contentEl, null);
  const m = buildModule(doc);

  const el = { id: 'my-btn', dataset: {}, getAttribute: () => null, value: '' };
  const sel = m.stableSelectorFor(el);
  assert.ok(sel && sel.includes('my-btn'), `expected id-based selector, got: ${sel}`);
});

test('stableSelectorFor: uses data-action + value for filter controls', () => {
  const contentEl = makeContentEl();
  const doc = makeDoc(contentEl, null);
  const m = buildModule(doc);

  const el = { id: '', dataset: { action: 'trends-set-range' }, getAttribute: () => null, value: '90' };
  const sel = m.stableSelectorFor(el);
  assert.ok(sel && sel.includes('trends-set-range'), `expected action-based selector, got: ${sel}`);
  assert.ok(sel && sel.includes('90'), `expected value in selector, got: ${sel}`);
});

test('stableSelectorFor: uses data-action alone when no value', () => {
  const contentEl = makeContentEl();
  const doc = makeDoc(contentEl, null);
  const m = buildModule(doc);

  const el = { id: '', dataset: { action: 'toggle-activity' }, getAttribute: () => null, value: '' };
  const sel = m.stableSelectorFor(el);
  assert.ok(sel && sel.includes('toggle-activity'), `expected action-based selector, got: ${sel}`);
});

test('stableSelectorFor: falls back to [name] for form controls', () => {
  const contentEl = makeContentEl();
  const doc = makeDoc(contentEl, null);
  const m = buildModule(doc);

  const el = { id: '', dataset: {}, getAttribute: (a) => a === 'name' ? 'persona-select' : null, value: '' };
  const sel = m.stableSelectorFor(el);
  assert.ok(sel && sel.includes('persona-select'), `expected name-based selector, got: ${sel}`);
});

test('stableSelectorFor: returns null when no stable identity available', () => {
  const contentEl = makeContentEl();
  const doc = makeDoc(contentEl, null);
  const m = buildModule(doc);

  const el = { id: '', dataset: {}, getAttribute: () => null, value: '' };
  const sel = m.stableSelectorFor(el);
  assert.equal(sel, null, 'element with no stable id/action/name should return null');
});

// W-INTERACT-FIX-2 (send-back Bug 5): a roving-tabindex chart datum circle
// (chart-core.js's hitTarget(), `.chart-hit[data-inspect]`) has no id/
// data-action/name — the real 'lens-open' action lives on the chart's
// WRAPPER, one level up — so every branch above fell through to null, and
// Esc-closing a Lens opened from a keyboard-focused point left
// document.activeElement on <body> (live QA finding 5). data-cs (series
// name) + data-cl (the point's label/date) together identify a chart datum
// exactly the way components/lens.js's own `anchorKey` (`${seriesName}|
// ${date}`) already does.
function chartHitEl({ cs = 'Followers', cl = '2026-06-01' } = {}) {
  const classes = new Set(['chart-hit']);
  return {
    id: '',
    dataset: { cs, cl },
    getAttribute: () => null,
    value: '',
    classList: { contains: (c) => classes.has(c) },
  };
}

test('stableSelectorFor: a .chart-hit circle with data-cs+data-cl resolves a selector scoped to those two attrs', () => {
  const contentEl = makeContentEl();
  const doc = makeDoc(contentEl, null);
  const m = buildModule(doc);

  const sel = m.stableSelectorFor(chartHitEl());
  assert.ok(sel, 'must not be null — this is the exact gap the fix closes');
  assert.match(sel, /^\.chart-hit/);
  assert.ok(sel.includes('Followers'), `expected series name in selector, got: ${sel}`);
  assert.ok(sel.includes('2026-06-01'), `expected date/label in selector, got: ${sel}`);
});

test('stableSelectorFor: a .chart-hit circle missing EITHER data-cs or data-cl still returns null (never a partial/ambiguous selector)', () => {
  const contentEl = makeContentEl();
  const doc = makeDoc(contentEl, null);
  const m = buildModule(doc);

  assert.equal(m.stableSelectorFor(chartHitEl({ cs: '', cl: '2026-06-01' })), null);
  assert.equal(m.stableSelectorFor(chartHitEl({ cs: 'Followers', cl: '' })), null);
});

test('stableSelectorFor: a plain (non-chart-hit) element with no classList never throws reaching the new branch', () => {
  const contentEl = makeContentEl();
  const doc = makeDoc(contentEl, null);
  const m = buildModule(doc);

  // No `classList` property at all (most fake/real elements in this suite
  // don't carry one) — the new branch must guard for its absence, not just
  // for classList.contains returning false.
  const el = { id: '', dataset: {}, getAttribute: () => null, value: '' };
  assert.doesNotThrow(() => m.stableSelectorFor(el));
  assert.equal(m.stableSelectorFor(el), null);
});

test('snapshotFocus + restoreFocus: a focused .chart-hit round-trips through the innerHTML swap (the real Esc-close-Lens repro)', () => {
  const contentEl = makeContentEl();
  const focusedHit = chartHitEl({ cs: 'Followers', cl: '2026-06-01' });
  let focusCalls = 0;
  const freshHit = chartHitEl({ cs: 'Followers', cl: '2026-06-01' });
  freshHit.focus = () => { focusCalls += 1; };
  const appEl = {
    contains: (el) => el === focusedHit,
    _findBySelector: (sel) => (sel && sel.includes('Followers') ? freshHit : null),
  };
  const doc = {
    ...makeDoc(contentEl, appEl),
    getElementById: (id) => (id === 'app' ? appEl : null),
    activeElement: focusedHit,
  };
  const m = buildModule(doc);

  const snap = m.snapshotFocus();
  assert.ok(snap && snap.selector, 'a focused chart-hit must produce a real snapshot, not null');
  assert.ok(snap.selector.includes('Followers'));
  // Simulate the innerHTML swap (a NEW element replaces the old one, same
  // shape, matched only by the stable selector).
  m.restoreFocus(snap);
  assert.equal(focusCalls, 1, 'restoreFocus must call .focus() on the fresh element matched by the stable selector');
});

test('snapshotFocus: returns null when activeElement is not inside #app', () => {
  const contentEl = makeContentEl();
  const appEl = {
    contains: () => false,
    _findBySelector: () => null,
  };
  const doc = { ...makeDoc(contentEl, appEl), activeElement: { id: 'sidebar', dataset: {} } };
  const m = buildModule(doc);

  const sel = m.snapshotFocus();
  assert.equal(sel, null, 'focus outside #app must not be preserved');
});

test('snapshotFocus: returns selector when activeElement is inside #app', () => {
  const contentEl = makeContentEl();
  const focusedEl = { id: 'my-filter', dataset: {}, getAttribute: () => null, value: '' };
  const appEl = { contains: (el) => el === focusedEl, _findBySelector: () => null };
  const doc = {
    ...makeDoc(contentEl, appEl),
    getElementById: (id) => (id === 'app' ? appEl : null),
    activeElement: focusedEl,
  };
  const m = buildModule(doc);

  const snap = m.snapshotFocus();
  assert.ok(snap && snap.selector && snap.selector.includes('my-filter'),
    `expected id-based selector, got: ${JSON.stringify(snap)}`);
});

test('restoreFocus: calls focus() on the matching element', () => {
  const contentEl = makeContentEl();
  let focused = false;
  const targetEl = {
    focus: (opts) => { focused = true; assert.deepEqual(opts, { preventScroll: true }); },
  };
  const appEl = { _findBySelector: () => null };
  const doc = {
    ...makeDoc(contentEl, appEl),
    querySelector: (sel) => {
      if (sel === '.content') return contentEl;
      if (sel === '[data-action="my-action"]') return targetEl;
      return null;
    },
  };
  const m = buildModule(doc);

  m.restoreFocus('[data-action="my-action"]');
  assert.equal(focused, true, 'restoreFocus must call .focus() on the matched element');
});

test('restoreFocus: no-ops gracefully when selector matches nothing', () => {
  const contentEl = makeContentEl();
  const doc = {
    ...makeDoc(contentEl, null),
    querySelector: (sel) => sel === '.content' ? contentEl : null,
  };
  const m = buildModule(doc);

  // Must not throw even when the element was removed from the DOM.
  assert.doesNotThrow(() => m.restoreFocus('[data-action="gone"]'));
});

test('restoreFocus: no-ops when selector is null', () => {
  const contentEl = makeContentEl();
  const doc = makeDoc(contentEl, null);
  const m = buildModule(doc);
  // null selector → should silently return.
  assert.doesNotThrow(() => m.restoreFocus(null));
});

// ---------------------------------------------------------------------------
// Caret preservation (regression: geo search typing backwards)
// ---------------------------------------------------------------------------

test('snapshotFocus: captures caret position for a text input', () => {
  const input = {
    id: '', dataset: { action: 'geo-search' }, value: 'law',
    selectionStart: 3, selectionEnd: 3,
    getAttribute: () => null,
  };
  const appEl = { contains: () => true };
  const doc = {
    activeElement: input,
    getElementById: (id) => (id === 'app' ? appEl : null),
    querySelector: () => null,
  };
  const m = buildModule(doc);
  const snap = m.snapshotFocus();
  assert.ok(snap && typeof snap === 'object', 'snapshot is an object');
  assert.equal(snap.selStart, 3, 'caret start captured');
  assert.equal(snap.selEnd, 3, 'caret end captured');
  assert.match(snap.selector, /geo-search/, 'selector still identifies the input');
});

test('restoreFocus: restores caret to end so typing appends (no reversal)', () => {
  // Reproduces the geo-search bug: re-render rebuilds the input, focus lands
  // the caret at 0, every new char inserts at the front → reversed text.
  let range = null;
  const newInput = {
    value: 'law',
    focus() {},
    setSelectionRange(s, e) { range = [s, e]; },
  };
  const contentEl = makeContentEl();
  const doc = {
    querySelector: (sel) => (sel === '.content' ? contentEl
      : sel.includes('geo-search') ? newInput : null),
  };
  const m = buildModule(doc);
  m.restoreFocus({ selector: '[data-action="geo-search"]', selStart: 3, selEnd: 3 });
  assert.deepEqual(range, [3, 3], 'caret restored to end of value, not 0');
});

test('restoreFocus: clamps caret to the new (shorter) value length', () => {
  let range = null;
  const newInput = { value: 'ab', focus() {}, setSelectionRange(s, e) { range = [s, e]; } };
  const contentEl = makeContentEl();
  const doc = {
    querySelector: (sel) => (sel === '.content' ? contentEl
      : sel.includes('q') ? newInput : null),
  };
  const m = buildModule(doc);
  m.restoreFocus({ selector: '[data-action="q"]', selStart: 9, selEnd: 9 });
  assert.deepEqual(range, [2, 2], 'caret clamped to new value length (2)');
});

test('restoreFocus: legacy bare-string selector still works (back-compat)', () => {
  let focused = false;
  const el = { value: '', focus() { focused = true; } };
  const contentEl = makeContentEl();
  const doc = {
    querySelector: (sel) => (sel === '.content' ? contentEl
      : sel === '[data-action="x"]' ? el : null),
  };
  const m = buildModule(doc);
  assert.doesNotThrow(() => m.restoreFocus('[data-action="x"]'));
  assert.equal(focused, true, 'bare string selector still focuses');
});

// ── S3 QA bug 4 (live-qa root cause): same-action sibling discrimination ─────
// Plain <button> pagers/presets share one data-action and have no DOM .value,
// so the bare-action fallback always re-focused the FIRST sibling — and this
// generic restore re-runs on every render (incl. async fetch resolves),
// clobbering locally-correct restores. data-* variants now discriminate.
test('stableSelectorFor: data-dir discriminates same-action pager siblings', () => {
  const m = buildModule(makeDoc(makeContentEl(), null));
  const el = { dataset: { action: 'timeline-page', dir: 'next' }, getAttribute: () => null, value: '' };
  assert.strictEqual(
    m.stableSelectorFor(el),
    '[data-action="timeline-page"][data-dir="next"]',
    'next-pager selector carries its data-dir discriminator',
  );
});

test('stableSelectorFor: data-value discriminates segmented-preset siblings', () => {
  const m = buildModule(makeDoc(makeContentEl(), null));
  const el = { dataset: { action: 'timeline-set-zoom', value: 'Y' }, getAttribute: () => null, value: '' };
  assert.strictEqual(m.stableSelectorFor(el), '[data-action="timeline-set-zoom"][data-value="Y"]');
});

test('stableSelectorFor: bare action still falls through when no variant attrs exist', () => {
  const m = buildModule(makeDoc(makeContentEl(), null));
  const el = { dataset: { action: 'dismiss-notice' }, getAttribute: () => null, value: '' };
  assert.strictEqual(m.stableSelectorFor(el), '[data-action="dismiss-notice"]');
});

// ── S6-CLOSE-1 FIX 1 (live-qa root cause): Content->Library platform/type
// filter-chip focus loss ────────────────────────────────────────────────────
// screens/content/library/view.js's chip() renders same-action sibling
// buttons (data-action="posts-set-platform" / "posts-set-type") discriminated
// ONLY by data-platform/data-type — neither key was in the discriminator
// list, so every chip on the row collapsed to the same bare
// `[data-action="posts-set-platform"]` selector and focus always snapped
// back to the FIRST sibling after a filter change (the exact S3 QA bug 4
// shape, for a different pair of data-* variants). The same pattern also
// backs Music's seg-platform-tab/demo-platform-tab/geo-platform-tab/
// release-detail-toggle-platform/discography-group-type and Explore's
// explore-toggle-platform/compare-toggle-platform, so the fix is app-wide
// (extending the discriminator list), not a Library-only patch.
test('stableSelectorFor: data-platform discriminates same-action platform-chip siblings', () => {
  const m = buildModule(makeDoc(makeContentEl(), null));
  const el = { dataset: { action: 'posts-set-platform', platform: 'tiktok' }, getAttribute: () => null, value: '' };
  assert.strictEqual(
    m.stableSelectorFor(el),
    '[data-action="posts-set-platform"][data-platform="tiktok"]',
    'a real platform chip must carry its data-platform discriminator',
  );
});

test('stableSelectorFor: data-type discriminates same-action type-chip siblings', () => {
  const m = buildModule(makeDoc(makeContentEl(), null));
  const el = { dataset: { action: 'posts-set-type', type: 'reel' }, getAttribute: () => null, value: '' };
  assert.strictEqual(m.stableSelectorFor(el), '[data-action="posts-set-type"][data-type="reel"]');
});

test('stableSelectorFor: the "All" chip\'s data-platform="" is honored as a real, exact-match discriminator (never treated as absent)', () => {
  const m = buildModule(makeDoc(makeContentEl(), null));
  const el = { dataset: { action: 'posts-set-platform', platform: '' }, getAttribute: () => null, value: '' };
  assert.strictEqual(
    m.stableSelectorFor(el),
    '[data-action="posts-set-platform"][data-platform=""]',
    'the All chip has its own exact-match selector, not the ambiguous bare-action fallback',
  );
});

test('stableSelectorFor: the "All" type chip\'s data-type="" is likewise honored', () => {
  const m = buildModule(makeDoc(makeContentEl(), null));
  const el = { dataset: { action: 'posts-set-type', type: '' }, getAttribute: () => null, value: '' };
  assert.strictEqual(m.stableSelectorFor(el), '[data-action="posts-set-type"][data-type=""]');
});

test('snapshotFocus + restoreFocus: a focused platform chip round-trips through a filter re-render (the real Library repro)', () => {
  const contentEl = makeContentEl();
  const focusedChip = { dataset: { action: 'posts-set-platform', platform: 'instagram' }, getAttribute: () => null, value: '' };
  let focusCalls = 0;
  const freshChip = { focus: () => { focusCalls += 1; } };
  const appEl = {
    contains: (el) => el === focusedChip,
    _findBySelector: (sel) => (sel && sel.includes('data-platform="instagram"') ? freshChip : null),
  };
  const doc = {
    ...makeDoc(contentEl, appEl),
    getElementById: (id) => (id === 'app' ? appEl : null),
    activeElement: focusedChip,
  };
  const m = buildModule(doc);

  const snap = m.snapshotFocus();
  assert.ok(snap && snap.selector, 'a focused platform chip must produce a real snapshot, not null');
  assert.ok(snap.selector.includes('instagram'));
  m.restoreFocus(snap);
  assert.equal(focusCalls, 1, 'restoreFocus must call .focus() on the fresh chip matched by data-platform, not the first sibling');
});

// Other data-* keys keep their existing "empty string = absent" behavior —
// this fix is scoped to platform/type only, where "" is the All chip's real
// identity, not a missing attribute.
test('stableSelectorFor: an empty data-value (non platform/type) still falls through to the bare-action selector, unchanged', () => {
  const m = buildModule(makeDoc(makeContentEl(), null));
  const el = { dataset: { action: 'timeline-set-zoom', value: '' }, getAttribute: () => null, value: '' };
  assert.strictEqual(m.stableSelectorFor(el), '[data-action="timeline-set-zoom"]');
});
