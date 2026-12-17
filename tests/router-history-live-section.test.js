'use strict';

// tests/router-history-live-section.test.js — F-27 (Wave 2 live-QA bug 1).
//
// THE LIVE FAILURE. A history entry snapshotted `section` at PUSH time only
// (router/index.js's _historySnapshot, via _pushHistory), i.e. at the moment
// the visit BEGAN. But a section is exactly the thing a visit changes while it
// is running: Music's subnav ('music-subnav-select' → _setMusicSection) writes
// state.musicSection in place and nothing ever wrote that back onto the entry
// representing the visit. So:
//
//   Music (lands Catalog) → click Pitching → go to Today → press Back
//   ⇒ Back restored 'catalog', the section the visit STARTED on.
//
// THE FIX IS ROUTER-LEVEL AND GENERIC. Before the cursor leaves the current
// entry — a new push, or a Back/Forward travel — the router re-reads that
// entry's section from live state through ROUTE_SECTION_FIELD, the same map
// _historySnapshot already uses. Every route with a section field benefits;
// no screen gained a writer into routeHistory.
//
// These rows drive the REAL subnav action (screens/music/handlers.js's
// exported `actions`), not a hand-set field, so the repro is the user's.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

function rendererUrl(rel) {
  return 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel);
}
async function loadRouter() { return import(rendererUrl('router/index.js')); }
async function loadMusicHandlers() { return import(rendererUrl('screens/music/handlers.js')); }

// applyRouteAndClearState touches state.activity unconditionally — same
// minimal fixture shape tests/drill.test.js and tests/retired-route-
// rejection.test.js use.
function baseState(over = {}) {
  const s = {
    route: 'music',
    notice: null,
    drillStack: [],
    activity: { open: false, data: null, loading: false },
    activeArtistId: 'a1',
    // Truthy so _setMusicSection's lazy Pitching first-load does not fire a
    // fetch — this file is about the router, not about the pitching read.
    playlisting: { submissions: [] },
    musicSection: 'catalog',
    musicSectionLast: 'catalog',
    musicSectionSeed: false,
    currentReleaseId: null,
    ...over,
  };
  s._rerenderWithLoad = async () => {};
  return s;
}

// The real DOM contract of the subnav button: data-value carries the section.
function targetWithValue(v) {
  return { getAttribute: (k) => (k === 'data-value' ? v : null) };
}

test('F-27 THE LIVE REPRO — Music → Pitching via the REAL subnav → Today → Back restores Pitching', async () => {
  const { seedHistory, navigateTo, historyBack } = await loadRouter();
  const { actions } = await loadMusicHandlers();

  const state = baseState();
  seedHistory(state); // the boot seed: one entry, {route:'music', section:'catalog'}
  assert.deepEqual(state.routeHistory.stack, [{ route: 'music', section: 'catalog' }]);

  // The in-visit switch, through the action the button actually dispatches.
  actions['music-subnav-select'](targetWithValue('pitching'), state, 'click');
  assert.strictEqual(state.musicSection, 'pitching', 'precondition: the subnav moved the section');

  await navigateTo(state, 'today', { rerenderWithLoad: state._rerenderWithLoad });
  assert.strictEqual(state.route, 'today');

  await historyBack(state, { rerenderWithLoad: state._rerenderWithLoad });
  assert.strictEqual(state.route, 'music', 'Back lands on Music');
  assert.strictEqual(state.musicSection, 'pitching',
    'Back restores the section the visit ENDED on, not the one it started on');
  assert.strictEqual(state.musicSectionSeed, true,
    'and it arrives stamped as an explicit ask, so Music\'s loader honours it over FR-P6\'s default');
});

test('F-27 — the outgoing entry itself is updated, so a later Forward is right too', async () => {
  const { seedHistory, navigateTo, historyBack, historyForward } = await loadRouter();
  const { actions } = await loadMusicHandlers();

  const state = baseState();
  seedHistory(state);
  actions['music-subnav-select'](targetWithValue('pitching'), state, 'click');
  await navigateTo(state, 'today', { rerenderWithLoad: state._rerenderWithLoad });

  assert.deepEqual(state.routeHistory.stack, [
    { route: 'music', section: 'pitching' },
    { route: 'today', section: null },
  ], 'the entry the visit left carries the section the visit ended on');

  await historyBack(state, { rerenderWithLoad: state._rerenderWithLoad });
  // Switch again while re-visiting, then Forward and Back once more.
  actions['music-subnav-select'](targetWithValue('catalog'), state, 'click');
  await historyForward(state, { rerenderWithLoad: state._rerenderWithLoad });
  assert.strictEqual(state.route, 'today');
  await historyBack(state, { rerenderWithLoad: state._rerenderWithLoad });
  assert.strictEqual(state.musicSection, 'catalog',
    'the second visit\'s own ending section was banked on the way out, exactly like the first');
});

test('F-27 — the fix is GENERIC: a non-Music route with a section field gets it too, with no per-screen writer', async () => {
  const { seedHistory, navigateTo, historyBack } = await loadRouter();

  // Explore's section field is `exploreFamily` (ROUTE_SECTION_FIELD). S9 · U1
  // repointed it from the deleted `exploreMode` canvas-mode field to the
  // FAMILY — which question is open is what a reader means by "where I was" on
  // this screen. Field renamed, section ids swapped for real families; the
  // generic-banking mechanic under test is untouched.
  const state = baseState({ route: 'explore', exploreFamily: 'growth' });
  seedHistory(state);
  assert.deepEqual(state.routeHistory.stack, [{ route: 'explore', section: 'growth' }]);

  // An in-visit family change, written the way that screen writes it.
  state.exploreFamily = 'crossplat';
  await navigateTo(state, 'today', { rerenderWithLoad: state._rerenderWithLoad });
  await historyBack(state, { rerenderWithLoad: state._rerenderWithLoad });
  assert.strictEqual(state.route, 'explore');
  assert.strictEqual(state.exploreFamily, 'crossplat', 'the live section was banked, not the entry section');
  // MUSIC-ONLY marker stays music-only: no invented `<route>SectionSeed`.
  assert.strictEqual(state.exploreFamilySeed, undefined);
});

test('F-27 — travelling history never corrupts the TARGET entry with the outgoing visit\'s section', async () => {
  const { seedHistory, navigateTo, historyBack } = await loadRouter();
  const { actions } = await loadMusicHandlers();

  const state = baseState();
  seedHistory(state);                                     // music/catalog
  await navigateTo(state, 'today', { rerenderWithLoad: state._rerenderWithLoad });
  // Re-enter Music from Today and end this visit on Pitching.
  await navigateTo(state, 'music', { rerenderWithLoad: state._rerenderWithLoad });
  actions['music-subnav-select'](targetWithValue('pitching'), state, 'click');
  await navigateTo(state, 'today', { rerenderWithLoad: state._rerenderWithLoad });

  assert.deepEqual(state.routeHistory.stack.map((e) => e.route + ':' + e.section), [
    'music:catalog', 'today:null', 'music:pitching', 'today:null',
  ]);

  // Back twice: the OLDER music entry must still be 'catalog'.
  await historyBack(state, { rerenderWithLoad: state._rerenderWithLoad }); // → music:pitching
  assert.strictEqual(state.musicSection, 'pitching');
  await historyBack(state, { rerenderWithLoad: state._rerenderWithLoad }); // → today
  await historyBack(state, { rerenderWithLoad: state._rerenderWithLoad }); // → music:catalog
  assert.strictEqual(state.musicSection, 'catalog',
    'the older entry kept its own section — travel banks the entry it LEAVES, never the one it enters');
});

test('F-27 — history travel still does not grow the stack (the pre-existing contract survives)', async () => {
  const { seedHistory, navigateTo, historyBack, historyForward } = await loadRouter();
  const state = baseState();
  seedHistory(state);
  await navigateTo(state, 'today', { rerenderWithLoad: state._rerenderWithLoad });
  const before = state.routeHistory.stack.length;
  await historyBack(state, { rerenderWithLoad: state._rerenderWithLoad });
  await historyForward(state, { rerenderWithLoad: state._rerenderWithLoad });
  assert.strictEqual(state.routeHistory.stack.length, before);
});
