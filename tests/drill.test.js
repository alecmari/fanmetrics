'use strict';

// tests/drill.test.js — W-INT-1 (docs/v5-redesign/INTERACTION-SPEC.md §2 VERB
// 2, §7 W-INT-1, §9 verification item 12).
//
// Proves adapters/drill.js's drillTo()/jumpToFrame() orchestration in
// isolation from the real Electron/app.js boot — a bare ctx fixture object
// (mirrors tests/today-screen.test.js's navCtx() convention) stands in for
// the shared app state, since router/index.js's navigateTo()/
// applyRouteAndClearState() both take `state` as a plain parameter and never
// touch the imported module-level singleton directly.
//
// Covers:
//   1. drillTo() non-bypass path: pushes a frame, applies seed, routes
//      through navigateTo — and specifically the ORDERING FIX that avoids
//      applyRouteAndClearState's own ctx.drillStack=[] wipe clobbering the
//      just-pushed frame (the bug the module's own header comment documents).
//   2. drillTo() bypassNavigate path: byte-equivalent to the pre-consolidation
//      openRelease() body (direct route/section/notice mutation, no
//      redirect/clear block).
//   3. jumpToFrame(): truncates the stack, re-derives the exact prior
//      navigation, both bypass and non-bypass shapes.
//   4. Honest no-ops: invalid ctx, invalid index, frame missing required
//      fields never throw.
//   5. §9 item 7: no per-render-cycle over-firing — one rerender call per
//      drillTo()/jumpToFrame() invocation.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

function rendererUrl(rel) {
  return 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel);
}

async function loadDrill() {
  return import(rendererUrl('adapters/drill.js'));
}

// Mirrors tests/today-screen.test.js's navCtx() — applyRouteAndClearState
// (router/index.js) unconditionally touches state.activity.open, so a bare
// ctx fixture must carry the same minimal shape real `state` does for
// navigateTo's redirect+clear block to run at all.
function baseCtx(overrides = {}) {
  let rerenderCalls = 0;
  const ctx = {
    route: 'today',
    notice: { kind: 'info', text: 'stale' },
    drillStack: [],
    activity: { open: false, data: null, loading: false },
    _rerenderWithLoad: async () => { rerenderCalls += 1; },
    ...overrides,
  };
  Object.defineProperty(ctx, '_rerenderCalls', { get: () => rerenderCalls, enumerable: false });
  return ctx;
}

// ─── drillTo — non-bypass (normal navigateTo) path ──────────────────────────

test('drillTo (non-bypass): pushes a breadcrumb frame that SURVIVES applyRouteAndClearState\'s own drillStack wipe', async () => {
  const { drillTo } = await loadDrill();
  // S9 · U1: the example seed was `{ exploreConfig, exploreMode }` — both
  // deleted with Explore's series builder
  // (docs/v5-redesign/S9-EXPLORE-REDESIGN.md §2.4). Re-pointed at
  // `exploreHiddenPlatforms`, a field that SURVIVES (it is part of the saved
  // investigation record shape, migration 047), and at the live section field
  // `exploreFamily`. The invariant under test — a drill's seed and section both
  // land and the frame outlives the clear block — is unchanged; only the
  // example fields moved.
  const ctx = baseCtx({ route: 'today', exploreHiddenPlatforms: null, exploreFamily: null });
  await drillTo(ctx, {
    level: 'total', label: 'Reach', route: 'explore',
    section: 'crossplat',
    seed: { exploreHiddenPlatforms: ['tiktok'] },
  });
  assert.strictEqual(ctx.route, 'explore');
  assert.strictEqual(ctx.drillStack.length, 1, 'the frame must survive the clear block, not be wiped by it');
  assert.strictEqual(ctx.drillStack[0].label, 'Reach');
  assert.strictEqual(ctx.drillStack[0].level, 'total');
  assert.strictEqual(ctx.drillStack[0].route, 'explore');
  assert.deepEqual(ctx.exploreHiddenPlatforms, ['tiktok']);
  assert.strictEqual(ctx.exploreFamily, 'crossplat');
  assert.strictEqual(ctx._rerenderCalls, 1);
});

// U1.1 (audit F-00): re-pointed from data→dataSection to music→musicSection.
// The invariant is identical and is what this test was always about — a
// drill's `section` must actually LAND on the destination's companion field,
// not merely be recorded on the breadcrumb frame. Only the example route
// changed, because 'data' is retired: applySectionForRoute's data branch is
// deleted and navigateTo would reject the route before the hook ran. The
// rejection path itself is covered by tests/retired-route-rejection.test.js.
test('drillTo (non-bypass): applies `section` onto the correct REHOMED_SECTIONS-style companion field (music → musicSection)', async () => {
  const { drillTo } = await loadDrill();
  const ctx = baseCtx({ route: 'explore', musicSection: null });
  await drillTo(ctx, { level: 'entity', label: 'Music', route: 'music', section: 'pitching' });
  assert.strictEqual(ctx.route, 'music');
  assert.strictEqual(ctx.musicSection, 'pitching', 'section must actually land on ctx.musicSection, not just be recorded on the frame');
  assert.strictEqual(ctx.drillStack[0].section, 'pitching');
});

test('drillTo (non-bypass): clears ctx.notice via the normal applyRouteAndClearState clear block (same as every other navigateTo call)', async () => {
  const { drillTo } = await loadDrill();
  const ctx = baseCtx({ route: 'today', notice: { kind: 'error', text: 'boom' } });
  await drillTo(ctx, { level: 'total', label: 'X', route: 'explore' });
  assert.strictEqual(ctx.notice, null);
});

test('drillTo (non-bypass): the caller\'s own afterClear hook runs before the frame push', async () => {
  const { drillTo } = await loadDrill();
  const order = [];
  const ctx = baseCtx({ route: 'today' });
  await drillTo(ctx, {
    level: 'total', label: 'X', route: 'explore',
    afterClear: () => order.push('caller-afterClear'),
  });
  // The frame landed (drillTo's own afterClear ran too) and the caller's hook
  // ran first per the documented ordering.
  order.push(ctx.drillStack.length === 1 ? 'frame-pushed' : 'frame-missing');
  assert.deepEqual(order, ['caller-afterClear', 'frame-pushed']);
});

test('drillTo (non-bypass): an invalid level/label/route silently drops the frame but still navigates (honest-omission)', async () => {
  const { drillTo } = await loadDrill();
  const ctx = baseCtx({ route: 'today' });
  await drillTo(ctx, { label: 'No level', route: 'explore' }); // missing `level`
  assert.strictEqual(ctx.route, 'explore', 'navigation still happens');
  assert.strictEqual(ctx.drillStack.length, 0, 'no bogus breadcrumb for an unclassified drill');
});

test('drillTo (non-bypass): pushes onto an EXISTING stack (a second drill deepens the path)', async () => {
  const { drillTo } = await loadDrill();
  const ctx = baseCtx({ route: 'music', drillStack: [{ level: 'total', label: 'Streams', route: 'music', section: null, sectionKey: null, bypassNavigate: false, seed: null, anchorId: null }] });
  await drillTo(ctx, { level: 'entity', label: 'Release', route: 'music', section: 'release', sectionKey: 'musicSection', bypassNavigate: true, seed: { currentReleaseId: 'rel-1' } });
  assert.strictEqual(ctx.drillStack.length, 2);
  assert.strictEqual(ctx.drillStack[0].label, 'Streams');
  assert.strictEqual(ctx.drillStack[1].label, 'Release');
});

// ─── drillTo — bypassNavigate path (mirrors openRelease's exact shape) ──────

test('drillTo (bypassNavigate): byte-equivalent to the pre-consolidation openRelease() body', async () => {
  const { drillTo } = await loadDrill();
  const ctx = baseCtx({ route: 'music', musicSection: 'catalog', currentReleaseId: null, notice: { kind: 'info', text: 'x' } });
  await drillTo(ctx, {
    level: 'entity', label: 'Release', route: 'music', section: 'release',
    sectionKey: 'musicSection', bypassNavigate: true, anchorId: 'rel-1',
    seed: { currentReleaseId: 'rel-1' },
  });
  assert.strictEqual(ctx.currentReleaseId, 'rel-1');
  assert.strictEqual(ctx.route, 'music');
  assert.strictEqual(ctx.musicSection, 'release');
  assert.strictEqual(ctx.notice, null);
  assert.strictEqual(ctx._rerenderCalls, 1);
  assert.strictEqual(ctx.drillStack.length, 1);
  assert.strictEqual(ctx.drillStack[0].bypassNavigate, true);
  assert.strictEqual(ctx.drillStack[0].anchorId, 'rel-1');
});

test('drillTo (bypassNavigate): does NOT invoke navigateTo\'s redirect/clear machinery (drillStack from a prior route is NOT wiped)', async () => {
  const { drillTo } = await loadDrill();
  const priorFrame = { level: 'total', label: 'Streams', route: 'music', section: null, sectionKey: null, bypassNavigate: false, seed: null, anchorId: null };
  const ctx = baseCtx({ route: 'music', musicSection: 'catalog', drillStack: [priorFrame] });
  await drillTo(ctx, {
    level: 'entity', label: 'Release', route: 'music', section: 'release',
    sectionKey: 'musicSection', bypassNavigate: true, seed: { currentReleaseId: 'rel-1' },
  });
  // bypassNavigate never runs applyRouteAndClearState, so the PRIOR frame
  // survives (as frame 0) and the new one is appended (frame 1) — this is the
  // "conditional pill, not a route change" contract.
  assert.strictEqual(ctx.drillStack.length, 2);
  assert.strictEqual(ctx.drillStack[0].label, 'Streams');
  assert.strictEqual(ctx.drillStack[1].label, 'Release');
});

test('drillTo (bypassNavigate): sectionKey omitted → section never applied anywhere (no crash, no stray field)', async () => {
  const { drillTo } = await loadDrill();
  const ctx = baseCtx({ route: 'today' });
  await drillTo(ctx, { level: 'entity', label: 'X', route: 'music', section: 'release', bypassNavigate: true });
  assert.strictEqual(ctx.route, 'music');
  assert.strictEqual(ctx.musicSection, undefined, 'no sectionKey means nothing gets auto-guessed');
});

// ─── jumpToFrame — breadcrumb chip click ────────────────────────────────────

test('jumpToFrame: truncates the stack to (and including) the clicked frame, non-bypass shape', async () => {
  const { drillTo, jumpToFrame } = await loadDrill();
  // S9 · U1: Explore's section companion is `exploreFamily` (which question is
  // open) — `exploreMode` was the canvas-mode field, deleted with the series
  // builder (docs/v5-redesign/S9-EXPLORE-REDESIGN.md §2.4). Field renamed,
  // section id swapped for a real family; the truncation mechanics under test
  // are unchanged.
  const ctx = baseCtx({ route: 'today', exploreFamily: null });
  await drillTo(ctx, { level: 'total', label: 'Total', route: 'explore', section: 'crossplat' });
  // U1.1 (audit F-00): the second hop was `route: 'data', section: 'collect'`.
  // Retired routes are refused entry to the stack by pushFrame now, so that
  // frame would never have existed and the truncation this test is about could
  // not be exercised. Re-pointed at a live route+section — the truncation
  // mechanics under test are route-agnostic. Retired-frame handling has its own
  // coverage in tests/retired-route-rejection.test.js (PATH 5).
  await drillTo(ctx, { level: 'platform', label: 'Spotify', route: 'music', section: 'catalog' });
  assert.strictEqual(ctx.drillStack.length, 2);

  await jumpToFrame(ctx, 0); // click "Total"
  assert.strictEqual(ctx.drillStack.length, 1);
  assert.strictEqual(ctx.drillStack[0].label, 'Total');
  assert.strictEqual(ctx.route, 'explore');
  assert.strictEqual(ctx.exploreFamily, 'crossplat', 'section companion re-applied on jump-back');
});

test('jumpToFrame: re-applies the frame\'s own seed on jump-back', async () => {
  const { drillTo, jumpToFrame } = await loadDrill();
  const ctx = baseCtx({ route: 'today' });
  // S9 · U1: same field swap as the seed test above — exploreConfig is deleted;
  // exploreHiddenPlatforms is the surviving Explore-owned seedable field.
  await drillTo(ctx, { level: 'total', label: 'A', route: 'explore', seed: { exploreHiddenPlatforms: ['x'] } });
  await drillTo(ctx, { level: 'entity', label: 'B', route: 'music', bypassNavigate: true, sectionKey: 'musicSection', section: 'release', seed: { currentReleaseId: 'rel-1' } });
  ctx.exploreHiddenPlatforms = null; // simulate it having been overwritten meanwhile
  await jumpToFrame(ctx, 0);
  assert.deepEqual(ctx.exploreHiddenPlatforms, ['x']);
});

test('jumpToFrame: bypassNavigate frame jump-back mirrors drillTo\'s own bypass shape (no redirect/clear)', async () => {
  const { drillTo, jumpToFrame } = await loadDrill();
  const ctx = baseCtx({ route: 'today' });
  await drillTo(ctx, { level: 'entity', label: 'Release', route: 'music', bypassNavigate: true, sectionKey: 'musicSection', section: 'release', seed: { currentReleaseId: 'rel-1' } });
  ctx.route = 'today'; // simulate navigating elsewhere
  ctx.currentReleaseId = null;
  await jumpToFrame(ctx, 0);
  assert.strictEqual(ctx.route, 'music');
  assert.strictEqual(ctx.musicSection, 'release');
  assert.strictEqual(ctx.currentReleaseId, 'rel-1');
  assert.strictEqual(ctx.notice, null);
});

test('jumpToFrame: out-of-range / invalid index is a safe no-op (never throws, never rerenders)', async () => {
  const { drillTo, jumpToFrame } = await loadDrill();
  const ctx = baseCtx({ route: 'today' });
  await drillTo(ctx, { level: 'total', label: 'A', route: 'explore' });
  const before = ctx._rerenderCalls;
  await jumpToFrame(ctx, 99);
  await jumpToFrame(ctx, -1);
  await jumpToFrame(ctx, 1.5);
  await jumpToFrame(ctx, NaN);
  assert.strictEqual(ctx._rerenderCalls, before, 'no navigation attempted on an invalid index');
  assert.strictEqual(ctx.drillStack.length, 1, 'stack untouched');
});

test('jumpToFrame: invalid ctx is a safe no-op', async () => {
  const { jumpToFrame } = await loadDrill();
  assert.doesNotThrow(() => jumpToFrame(null, 0));
  assert.doesNotThrow(() => jumpToFrame(undefined, 0));
  assert.doesNotThrow(() => jumpToFrame('not an object', 0));
});

test('drillTo: invalid ctx is a safe no-op', async () => {
  const { drillTo } = await loadDrill();
  assert.doesNotThrow(() => drillTo(null, { level: 'total', label: 'X', route: 'explore' }));
  assert.doesNotThrow(() => drillTo(undefined, {}));
});

// ─── applySectionForRoute — shared mapping (used by drill.js + app.js boot) ─

// U1.1 (audit F-00): the `data → dataSection` row is dropped from this sweep.
// applySectionForRoute's data branch is deleted — 'data' is a retired route,
// so navigateTo rewrites it to the fallback before this hook ever runs, and a
// surviving writer could only leave a Data-shaped value on a screen that is
// not Data. The no-op assertion below still exercises 'data', now as an
// UNKNOWN route, which is the correct new behaviour.
test('applySectionForRoute: maps every REHOMED_SECTIONS-style route to its own companion field', async () => {
  const { applySectionForRoute } = await loadDrill();
  const ctx = {};
  applySectionForRoute(ctx, 'settings', 'personas');
  // S9 · U1: 'exploreFamily', not the deleted 'exploreMode'.
  applySectionForRoute(ctx, 'explore', 'crossplat');
  applySectionForRoute(ctx, 'timeline', 'month');
  applySectionForRoute(ctx, 'music', 'catalog');
  assert.strictEqual(ctx.settingsSection, 'personas');
  assert.strictEqual(ctx.exploreFamily, 'crossplat');
  assert.strictEqual(ctx.timelineView, 'month');
  assert.strictEqual(ctx.musicSection, 'catalog');
});

test('applySectionForRoute: a null section is a no-op; an unknown route is a no-op', async () => {
  const { applySectionForRoute } = await loadDrill();
  const ctx = {};
  applySectionForRoute(ctx, 'music', null);
  applySectionForRoute(ctx, 'unknown-route', 'whatever');
  // U1.1: 'data' is now an UNKNOWN route here (its branch is deleted), so even
  // a non-null section must not write anything.
  applySectionForRoute(ctx, 'data', 'collect');
  assert.deepEqual(ctx, {});
});

// ─── Deep-link hash sync (best-effort, never throws without window) ────────

test('drillTo: never throws when window/history are unavailable (Node test environment)', async () => {
  const { drillTo } = await loadDrill();
  const ctx = baseCtx({ route: 'today' });
  await assert.doesNotReject(() => drillTo(ctx, { level: 'total', label: 'X', route: 'explore' }));
});

test('drillTo: writes a #/route?drill=<encoded> hash via history.replaceState (best-effort DOM sync)', async () => {
  const calls = [];
  global.window = {
    history: { replaceState: (...args) => calls.push(args) },
    location: { hash: '' },
  };
  try {
    const { drillTo } = await loadDrill();
    const ctx = baseCtx({ route: 'today' });
    await drillTo(ctx, { level: 'total', label: 'Reach', route: 'explore' });
    assert.strictEqual(calls.length, 1);
    const [, , next] = calls[0];
    assert.match(next, /^#\/explore\?drill=/);
  } finally {
    delete global.window;
  }
});

test('drillTo: does not re-write the hash when it already matches (no-op replaceState)', async () => {
  const calls = [];
  global.window = {
    history: { replaceState: (...args) => calls.push(args) },
    // Pre-seed location.hash to whatever drillTo is about to compute is tricky
    // without duplicating serializeStack, so this test instead verifies the
    // SECOND identical drillTo call (same resulting stack/route) does not
    // grow the call count a second time once location.hash has been updated
    // to match by the first call.
  };
  global.window.location = { hash: '' };
  const realReplaceState = global.window.history.replaceState;
  global.window.history.replaceState = (...args) => {
    calls.push(args);
    global.window.location.hash = args[2];
  };
  try {
    const { drillTo, jumpToFrame } = await loadDrill();
    const ctx = baseCtx({ route: 'today' });
    await drillTo(ctx, { level: 'total', label: 'Reach', route: 'explore' });
    assert.strictEqual(calls.length, 1);
    // A jump-to-the-same-frame-again (idempotent re-visit) must not write a
    // second time if the hash already matches — the same route + same stack
    // serialize to the same string (determinism, §9 item 8).
    await jumpToFrame(ctx, 0);
    assert.strictEqual(calls.length, 1, 'no redundant replaceState call for an unchanged hash');
  } finally {
    delete global.window;
    void realReplaceState;
  }
});
