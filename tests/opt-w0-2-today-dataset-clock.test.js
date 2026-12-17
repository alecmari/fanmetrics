'use strict';

// tests/opt-w0-2-today-dataset-clock.test.js — optimize-16 wave 0, unit
// w0-2-freshness (2026-09-25).
//
// findings fixed: today-health-signals-disagree, data-truth-freshness-dates-
// disagree ("Elias's pages must never print Delia's 'data through' date; the
// dataset clock is per artist").
//
// Fixture dates are REAL clone-derived rows (scratchpad/profile/
// fanmetrics.sqlite, read-only):
//   Elias Thorne   (a622d8bb-ad69-45db-a80e-7bb7b7547ce7): max(daily_snapshots.
//                snapshot_date) = 2026-09-21 across every platform.
//   Delia Marsh  (5e92973e-6893-41d2-92bf-581659f7343e): max(daily_snapshots.
//                snapshot_date) = 2026-09-24.
//
// BEFORE this fix: `seedDatasetClock()` fed BOTH artists' dates into the one
// module-global monotonic clock, and `loadTodayBoardVM` published that same
// global value as `vm.datasetDate` regardless of which artist was active —
// so Elias Thorne's board kicker read "data through 2026-09-24 UTC", a date
// nothing of his ever captured. AFTER: the per-artist clock is seeded from the
// SAME coverage payload, scoped by account, and `loadTodayBoardVM` scopes the
// WHOLE clock (adapters/_shared/dataset-clock.js `scopeDatasetClockToArtist`)
// to the active artist — so the kicker AND every widget stamp / day count /
// window end (all of which read `datasetDate()`) carry that artist's own date.
//
// FIX ROUND (2026-09-25): the first pass scoped only the kicker; every widget
// stamp still read the workspace-wide date (Delia's 2026-09-24 on Elias's
// page). The tests below now pin the widget stamps too.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

function rendererUrl(rel) {
  return 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel);
}
async function loadAdapter() { return import(rendererUrl('adapters/today-adapter.js')); }
async function loadClock() { return import(rendererUrl('adapters/_shared/dataset-clock.js')); }

const MAX = { id: 'a622d8bb-ad69-45db-a80e-7bb7b7547ce7', name: 'Elias Thorne' };
const DELIA = { id: '5e92973e-6893-41d2-92bf-581659f7343e', name: 'Delia Marsh' };

function stubApi() {
  globalThis.window = {
    api: {
      v2: {
        workspace: {
          load: async () => ({
            artists: [
              { id: MAX.id, name: MAX.name, platformCount: 12 },
              { id: DELIA.id, name: DELIA.name, platformCount: 8 },
            ],
            activeArtistId: MAX.id,
          }),
        },
        coverage: {
          // Unscoped, workspace-wide — exactly the shape
          // coverage-read-model.js's loadCoverage(null, null) returns:
          // accounts[].accountId + accounts[].platforms[].lastSnapshotDate.
          load: async () => ({
            accounts: [
              {
                accountId: MAX.id,
                name: MAX.name,
                platforms: [
                  { platformKey: 'instagram', lastSnapshotDate: '2026-09-21' },
                  { platformKey: 'spotify', lastSnapshotDate: '2026-09-20' },
                ],
              },
              {
                accountId: DELIA.id,
                name: DELIA.name,
                platforms: [
                  { platformKey: 'youtubemusic', lastSnapshotDate: '2026-09-24' },
                ],
              },
            ],
          }),
        },
      },
      team: undefined,
      activity: undefined,
    },
  };
}

test('w0-2-freshness: Elias Thorne\'s board reads his OWN newest capture (Sep 21), never Delia\'s (Sep 24)', async () => {
  const { resetDatasetClock, datasetDate } = await loadClock();
  resetDatasetClock();
  try {
    stubApi();
    const { loadTodayBoardVM } = await loadAdapter();
    const vm = await loadTodayBoardVM(MAX.id);
    assert.strictEqual(vm.activeArtistId, MAX.id);
    assert.strictEqual(vm.datasetDate, '2026-09-21',
      'Elias\'s own kicker date — must not be Delia\'s newer Sep 24 capture');
    assert.strictEqual(datasetDate(), '2026-09-21', 'and the clock every widget reads agrees');
  } finally {
    resetDatasetClock();
  }
});

test('w0-2-freshness: Delia Marsh\'s board reads her OWN newest capture (Sep 24), not Elias\'s Sep 21', async () => {
  const { resetDatasetClock, datasetDate } = await loadClock();
  resetDatasetClock();
  try {
    stubApi();
    const { loadTodayBoardVM } = await loadAdapter();
    const vm = await loadTodayBoardVM(DELIA.id);
    assert.strictEqual(vm.activeArtistId, DELIA.id);
    assert.strictEqual(vm.datasetDate, '2026-09-24');
    assert.strictEqual(datasetDate(), '2026-09-24');
  } finally {
    resetDatasetClock();
  }
});

test('w0-2-freshness: per-artist seeding never touches the workspace-wide date, and unscoped reads are unchanged', async () => {
  const {
    resetDatasetClock,
    observeCaptureDate, observeCaptureDateForArtist,
    datasetDate, datasetDateForArtist, workspaceDatasetDate, datasetClockScope,
  } = await loadClock();
  resetDatasetClock();
  try {
    observeCaptureDate('2026-09-24'); // some other adapter seeds the workspace clock
    observeCaptureDateForArtist(MAX.id, '2026-09-21');
    assert.strictEqual(datasetClockScope(), null);
    assert.strictEqual(datasetDate(), '2026-09-24', 'unscoped, the clock reads workspace-wide exactly as before');
    assert.strictEqual(workspaceDatasetDate(), '2026-09-24');
    assert.strictEqual(datasetDateForArtist(MAX.id), '2026-09-21', 'Elias\'s own date never absorbs the workspace max');
    assert.strictEqual(datasetDateForArtist(DELIA.id), null, 'an artist never observed reads null, never 0 or a guess');
    observeCaptureDateForArtist(MAX.id, '2026-09-01');
    assert.strictEqual(datasetDateForArtist(MAX.id), '2026-09-21', 'never walks one artist\'s date backwards');
  } finally {
    resetDatasetClock();
  }
});

test('w0-2-freshness: scoping moves EVERY read path to the artist\'s own date, with no fallback', async () => {
  const c = await loadClock();
  c.resetDatasetClock();
  try {
    c.observeCaptureDate('2026-09-24');
    c.observeCaptureDateForArtist(MAX.id, '2026-09-21');
    c.observeCaptureDateForArtist(DELIA.id, '2026-09-24');
    assert.strictEqual(c.scopeDatasetClockToArtist(MAX.id), '2026-09-21');
    assert.strictEqual(c.datasetDate(), '2026-09-21');
    assert.strictEqual(c.DATASET_DATE, '2026-09-21', 'the live binding follows the scope');
    assert.strictEqual(c.AS_OF, 'as of 2026-09-21');
    assert.strictEqual(c.asOf(), 'as of 2026-09-21');
    assert.strictEqual(c.hasDatasetDate(), true);
    assert.strictEqual(c.daysSinceDataset('2026-09-14'), 7, 'silent-day counts measure to Elias\'s date');
    assert.strictEqual(c.windowStart(7).ms, Date.parse('2026-09-14T00:00:00Z'), 'window ends at Elias\'s date');
    assert.strictEqual(c.workspaceDatasetDate(), '2026-09-24', 'the tenant-wide date is still there for tenant facts');
    // A newer capture for the SCOPED artist republishes at once.
    c.observeCaptureDateForArtist(MAX.id, '2026-09-22');
    assert.strictEqual(c.DATASET_DATE, '2026-09-22');
    // A newer capture for ANOTHER artist never moves the scoped clock.
    c.observeCaptureDateForArtist(DELIA.id, '2026-09-25');
    c.observeCaptureDate('2026-09-25');
    assert.strictEqual(c.datasetDate(), '2026-09-22');
    // An artist with nothing captured reads null — never another artist's date.
    assert.strictEqual(c.scopeDatasetClockToArtist('new-artist-no-captures'), null);
    assert.strictEqual(c.datasetDate(), null);
    assert.strictEqual(c.asOf(), c.NOT_A_CAPTURE);
    assert.strictEqual(c.windowStart(7).ok, false);
    // Clearing the scope restores the workspace-wide read.
    assert.strictEqual(c.scopeDatasetClockToArtist(null), '2026-09-25');
  } finally {
    c.resetDatasetClock();
  }
});

test('w0-2-freshness: on Elias\'s board every widget stamp reads Elias\'s date, the same value as the kicker', async () => {
  const c = await loadClock();
  c.resetDatasetClock();
  try {
    stubApi();
    await import(rendererUrl('screens/today/widgets/index.js'));
    const board = await import(rendererUrl('screens/today/board.js'));
    const { loadTodayBoardVM } = await loadAdapter();
    const vm = await loadTodayBoardVM(MAX.id);
    assert.strictEqual(vm.datasetDate, '2026-09-21');
    assert.strictEqual(c.datasetDate(), vm.datasetDate,
      'the value published on the VM and the value every widget stamp reads are the same value');
    // The widgets the verifier named: each stamps `() => datasetDate()`.
    // 2026-09-30 optimize-16 cleanup: cross-platform-matchup, notify-findings, digest, geography,
    // head-to-head and badge-findings were cut from Today and deleted; their stamp checks go with them.
    const tpls = ['streaming-snapshot', 'top-movers', 'milestones', 'quiet-gainers', 'pinned-release', 'countdown'];
    for (const tpl of tpls) {
      const def = board.getWidget(tpl);
      assert.ok(def, tpl + ' is registered');
      const iso = board.defStr(def.stamp, {}, null);
      assert.strictEqual(iso, '2026-09-21', tpl + ' stamps Elias\'s own date, never Delia\'s 2026-09-24');
      const txt = board.freshTextOf(def, null);
      assert.ok(!/2026-09-24/.test(txt), tpl + ': ' + txt);
    }
    // Switching to Delia re-scopes: her board and her stamps read her date.
    const vmK = await loadTodayBoardVM(DELIA.id);
    assert.strictEqual(vmK.datasetDate, '2026-09-24');
    assert.strictEqual(board.defStr(board.getWidget('streaming-snapshot').stamp, {}, null), '2026-09-24');
    // The tenant facts keep the workspace-wide date.
    assert.strictEqual(c.workspaceDatasetDate(), '2026-09-24');
  } finally {
    c.resetDatasetClock();
  }
});

test('w0-2-freshness: primeDatasetClock(accountId) seeds and scopes for pages other than Today', async () => {
  const c = await loadClock();
  c.resetDatasetClock();
  try {
    stubApi();
    const { primeDatasetClock } = await loadAdapter();
    assert.strictEqual(await primeDatasetClock(MAX.id), '2026-09-21');
    assert.strictEqual(c.datasetDate(), '2026-09-21');
    assert.strictEqual(await primeDatasetClock(DELIA.id), '2026-09-24');
    // 2026-09-25 optimize-16 w0r (r2-freshness): with no artist the unkeyed
    // reads fall back to the PAGE date, which the cross-artist coverage seed
    // no longer feeds (that is how Delia's date reached Elias's Music page).
    // The install-wide date is still there for tenant facts.
    assert.strictEqual(await primeDatasetClock(null), null, 'no artist → no artist date, never another artist\'s');
    assert.strictEqual(c.workspaceDatasetDate(), '2026-09-24', 'the tenant-wide date is kept');
    assert.strictEqual(c.datasetClockScope(), null);
  } finally {
    c.resetDatasetClock();
  }
});
