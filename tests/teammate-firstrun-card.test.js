'use strict';

// teammate-firstrun-card.test.js — D4: the Today first-run card that walks a
// new teammate through the coworker onboarding runbook's §4 sequence in-UI.
//
// Two layers, pinned separately:
//   1. adapters/today-adapter.js's `workspaceEmpty` derivation — "nothing at
//      all" (no connected platform account on any artist AND no snapshot,
//      captured or imported, anywhere in the install), a STRONGER and
//      DIFFERENT condition than the pre-existing `.start-here` strip's
//      "fewer than half the placed widgets read live" threshold.
//   2. screens/today/view.js's `firstRunTeammateCardHTML` — renders only on
//      that condition, never in edit mode, never twice (persisted dismiss via
//      the SAME session-once coach-mark Set command-palette.js's coach-marks
//      already use), and every one of its four doors is a real
//      `data-action="route"` deep link, never a synthetic step.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

function rendererUrl(rel) {
  return 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel);
}
async function loadAdapter() { return import(rendererUrl('adapters/today-adapter.js')); }
async function loadView() { return import(rendererUrl('screens/today/view.js')); }
async function loadClock() { return import(rendererUrl('adapters/_shared/dataset-clock.js')); }

function stubApi(over = {}) {
  globalThis.window = {
    api: {
      v2: {
        workspace: { load: over.workspace || (async () => ({ artists: [], activeArtistId: null })) },
        ...(over.coverage ? { coverage: { load: over.coverage } } : {}),
      },
      team: over.team,
      activity: over.activity,
    },
  };
}

// ===========================================================================
// 1. adapters/today-adapter.js — the `workspaceEmpty` condition
// ===========================================================================

test('workspaceEmpty: no artists at all, no coverage anywhere → true', async () => {
  const { resetDatasetClock } = await loadClock();
  resetDatasetClock();
  stubApi({ workspace: async () => ({ artists: [], activeArtistId: null }) });
  const { loadTodayBoardVM } = await loadAdapter();
  const vm = await loadTodayBoardVM();
  assert.strictEqual(vm.workspaceEmpty, true);
});

test('workspaceEmpty: artists exist but every one has zero connected accounts, no coverage → true', async () => {
  const { resetDatasetClock } = await loadClock();
  resetDatasetClock();
  stubApi({
    workspace: async () => ({
      artists: [{ id: 'a1', name: 'Elias Thorne III', platformCount: 0 }],
      activeArtistId: 'a1',
    }),
  });
  const { loadTodayBoardVM } = await loadAdapter();
  const vm = await loadTodayBoardVM();
  assert.strictEqual(vm.workspaceEmpty, true);
});

test('workspaceEmpty: an artist has a connected account → false, even with no dataset date', async () => {
  const { resetDatasetClock } = await loadClock();
  resetDatasetClock();
  stubApi({
    workspace: async () => ({
      artists: [{ id: 'a1', name: 'Elias Thorne III', platformCount: 2 }],
      activeArtistId: 'a1',
    }),
  });
  const { loadTodayBoardVM } = await loadAdapter();
  const vm = await loadTodayBoardVM();
  assert.strictEqual(vm.workspaceEmpty, false);
});

test('workspaceEmpty: no connected accounts, but coverage carries a snapshot date somewhere in the install → false', async () => {
  const { resetDatasetClock } = await loadClock();
  resetDatasetClock();
  try {
    stubApi({
      workspace: async () => ({ artists: [], activeArtistId: null }),
      // Coverage is UNSCOPED across the whole install — a snapshot on ANY
      // account/platform (captured or CSV-imported) seeds the dataset clock.
      coverage: async () => ({
        accounts: [{ id: 'a9', platforms: [{ platformKey: 'spotify', lastSnapshotDate: '2026-08-01' }] }],
      }),
    });
    const { loadTodayBoardVM } = await loadAdapter();
    const vm = await loadTodayBoardVM();
    assert.strictEqual(vm.datasetDate, '2026-08-01');
    assert.strictEqual(vm.workspaceEmpty, false);
  } finally {
    resetDatasetClock();
  }
});

test('workspaceEmpty: a REJECTING workspace channel never reads as "empty on purpose"', async () => {
  const { resetDatasetClock } = await loadClock();
  resetDatasetClock();
  // `loadWorkspaceVM()` throws when `v2.workspace.load` itself rejects (a real
  // IPC/network failure) — `loadTodayBoardVM`'s `.catch(() => null)` turns
  // that into `ws === null`, which must NOT be read as a genuinely empty
  // workspace the card should coach someone through.
  stubApi({ workspace: async () => { throw new Error('boom'); } });
  const { loadTodayBoardVM } = await loadAdapter();
  const vm = await loadTodayBoardVM();
  assert.strictEqual(vm.workspaceEmpty, false, 'a failed read must not trigger the card');
});

// ===========================================================================
// 2. screens/today/view.js — firstRunTeammateCardHTML
// ===========================================================================

test('firstRunTeammateCardHTML: renders all four real doors on the empty condition', async () => {
  const { firstRunTeammateCardHTML, TEAMMATE_FIRSTRUN_COACH_ID } = await loadView();
  const html = firstRunTeammateCardHTML({ workspaceEmpty: true }, { coachMarksSeen: new Set() }, false);
  assert.match(html, /tm-firstrun/);
  assert.strictEqual(TEAMMATE_FIRSTRUN_COACH_ID, 'teammate-firstrun');

  // Door 1 — Sign in
  assert.match(html, /data-action="route" data-route="settings" data-section="account"[^>]*>Sign in</);
  // Door 2 — Enter your invitation
  assert.match(html, /data-action="route" data-route="settings" data-section="account"[^>]*>Enter invitation</);
  // Door 3 — Use this organization
  assert.match(html, /data-action="route" data-route="settings" data-section="account"[^>]*>Choose organization</);
  // Door 4 — Import the workspace snapshot
  assert.match(html, /data-action="route" data-route="settings" data-section="workspace"[^>]*>Import workspace</);

  // Exactly 3 doors point at 'account' and 1 at 'workspace' — no fifth/extra door.
  const accountDoors = html.match(/data-section="account"/g) || [];
  const workspaceDoors = html.match(/data-section="workspace"/g) || [];
  assert.strictEqual(accountDoors.length, 3);
  assert.strictEqual(workspaceDoors.length, 1);

  // No step claims the WORK is already done (a completion claim about this
  // card's own steps, as opposed to true premise copy like "no accounts
  // connected yet" or step 3's "the organization you just joined" — which
  // presupposes step 2, not the card itself, succeeded).
  assert.doesNotMatch(html, /you (are|have) (signed in|connected)|this mac is (signed in|connected)|import(ed)? successfully/i);
});

test('firstRunTeammateCardHTML: dismiss reuses the existing session-once coach-mark action, not a new one', async () => {
  const { firstRunTeammateCardHTML } = await loadView();
  const html = firstRunTeammateCardHTML({ workspaceEmpty: true }, { coachMarksSeen: new Set() }, false);
  assert.match(html, /data-action="coach-dismiss" data-coach-id="teammate-firstrun"/);
});

test('firstRunTeammateCardHTML: absent once dismissed — never reappears', async () => {
  const { firstRunTeammateCardHTML } = await loadView();
  const seen = new Set(['teammate-firstrun']);
  const html = firstRunTeammateCardHTML({ workspaceEmpty: true }, { coachMarksSeen: seen }, false);
  assert.strictEqual(html, '');
});

test('firstRunTeammateCardHTML: absent on a populated workspace', async () => {
  const { firstRunTeammateCardHTML } = await loadView();
  const html = firstRunTeammateCardHTML({ workspaceEmpty: false }, { coachMarksSeen: new Set() }, false);
  assert.strictEqual(html, '');
});

test('firstRunTeammateCardHTML: absent while the board is in edit mode', async () => {
  const { firstRunTeammateCardHTML } = await loadView();
  const html = firstRunTeammateCardHTML({ workspaceEmpty: true }, { coachMarksSeen: new Set() }, true);
  assert.strictEqual(html, '');
});

test('firstRunTeammateCardHTML: no ctx / no coachMarksSeen Set does not throw and still shows the card', async () => {
  const { firstRunTeammateCardHTML } = await loadView();
  const html = firstRunTeammateCardHTML({ workspaceEmpty: true }, {}, false);
  assert.match(html, /tm-firstrun/);
});

test('renderTodayBoardPage: the card renders above the board on a genuinely empty, populated-roster fixture', async () => {
  const { renderTodayBoardPage } = await loadView();
  const vm = { workspaceEmpty: true, workspaceName: 'Elias Thorne III', datasetDate: null, findings: { tierGraded: false }, advisory: { days: null }, integrity: { gate: 'not-paired' } };
  const board = { ready: true, packed: { placed: [], holes: [] }, items: [{ iid: 'w1', templateId: 't1' }], editing: false, cols: 4, chrome: 'hairline' };
  const html = renderTodayBoardPage(vm, { coachMarksSeen: new Set() }, board);
  const cardIdx = html.indexOf('tm-firstrun');
  const boardIdx = html.indexOf('id="sa-board"');
  assert.ok(cardIdx > -1 && boardIdx > -1 && cardIdx < boardIdx, 'the card sits above the board grid');
});

// ===========================================================================
// 3. PACKAGED-QA regression — a TRUE first launch (zero artists at all) hits
//    renderTodayBoardPage's EARLY-RETURN absence branch (handlers.js's
//    initBoard() sets BOARD.ready=true/items=[] and returns before any board
//    exists to belong to), which previously never called
//    firstRunTeammateCardHTML at all — the one state the card was built for.
// ===========================================================================

test('renderTodayBoardPage: zero-artist state (ready, no items, no packed) renders the card + all four doors above the absence sentence', async () => {
  const { renderTodayBoardPage } = await loadView();
  const vm = { workspaceEmpty: true, workspaceName: null, datasetDate: null, findings: { tierGraded: false }, advisory: { days: null }, integrity: { gate: 'not-paired' } };
  const board = { ready: true, items: [], editing: false };
  const html = renderTodayBoardPage(vm, { coachMarksSeen: new Set() }, board);
  const cardIdx = html.indexOf('tm-firstrun');
  const absenceIdx = html.indexOf('There is no artist workspace to draw a board for.');
  assert.ok(cardIdx > -1, 'the teammate first-run card renders on a true zero-artist launch');
  assert.ok(absenceIdx > -1, 'the existing absence sentence is kept as context');
  assert.ok(cardIdx < absenceIdx, 'the card sits above the absence sentence');
  assert.match(html, /data-action="route" data-route="settings" data-section="account"[^>]*>Sign in</);
  assert.match(html, /data-action="route" data-route="settings" data-section="account"[^>]*>Enter invitation</);
  assert.match(html, /data-action="route" data-route="settings" data-section="account"[^>]*>Choose organization</);
  assert.match(html, /data-action="route" data-route="settings" data-section="workspace"[^>]*>Import workspace</);
});

test('renderTodayBoardPage: zero-artist state, card already dismissed → falls back to the bare absence plate', async () => {
  const { renderTodayBoardPage } = await loadView();
  const vm = { workspaceEmpty: true, workspaceName: null, datasetDate: null, findings: { tierGraded: false }, advisory: { days: null }, integrity: { gate: 'not-paired' } };
  const board = { ready: true, items: [], editing: false };
  const seen = new Set(['teammate-firstrun']);
  const html = renderTodayBoardPage(vm, { coachMarksSeen: seen }, board);
  assert.doesNotMatch(html, /tm-firstrun/);
  assert.match(html, /There is no artist workspace to draw a board for\./);
});

test('renderTodayBoardPage: populated board (workspaceEmpty false) stays card-free even when it hits the early-return shape', async () => {
  const { renderTodayBoardPage } = await loadView();
  const vm = { workspaceEmpty: false, workspaceName: 'Elias Thorne III', datasetDate: '2026-08-01', findings: { tierGraded: false }, advisory: { days: null }, integrity: { gate: 'not-paired' } };
  const board = { ready: true, items: [], editing: false };
  const html = renderTodayBoardPage(vm, { coachMarksSeen: new Set() }, board);
  assert.doesNotMatch(html, /tm-firstrun/);
  assert.match(html, /There is no artist workspace to draw a board for\./);
});
