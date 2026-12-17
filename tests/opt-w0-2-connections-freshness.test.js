'use strict';

// tests/opt-w0-2-connections-freshness.test.js — optimize-16 wave 0, unit
// w0-2-freshness (2026-09-25).
//
// Fixtures below are REAL clone-derived rows, read read-only from
// scratchpad/profile/fanmetrics.sqlite:
//
//   Elias Thorne (a622d8bb-ad69-45db-a80e-7bb7b7547ce7):
//     connection_freshness: soundcloud/twitch/youtubemusic last_captured_synced_at
//       = 2026-08-18T17:02:10.xxxZ, source_origin='scrape' (a stale heartbeat —
//       the desktop collector has not run these since Aug 18).
//     daily_snapshots: soundcloud/twitch/youtubemusic max(snapshot_date) =
//       2026-09-21 (the server-side bulk dashboard runs that DO write
//       daily_snapshots but never touch connection_freshness).
//
//   Delia Marsh (5e92973e-6893-41d2-92bf-581659f7343e):
//     connection_freshness: youtubemusic last_captured_synced_at =
//       2026-08-19T16:00:39.619Z.
//     daily_snapshots: youtubemusic max(snapshot_date) = 2026-09-24.
//
// findings fixed: today-collectors-ignore-api-lane,
// connections-false-overdue-freshness-wins.
//
// BEFORE this fix: connections-adapter.js trusted `r.freshness.syncedAt`
// whenever a freshness row existed at all, so every one of these read
// "36-38 days ago · Overdue" (Sep 25 minus Aug 18/19) though the true capture
// landed 1-4 days ago. AFTER: `lastCaptureDate` is the newer of the two
// sources (adapters/_shared/freshness.js `newestCaptureDate`), and `health`
// is regraded against that date on exactly the rows where it changed the
// winning source, so the printed age and the printed state word can never
// disagree again.
//
// The Collectors widget (screens/today/widgets/collector-health.js) reads
// this SAME `loadConnectionsBoardVM()` view-model, so this one fix also
// closes today-collectors-ignore-api-lane without touching that widget file.

const { test } = require('node:test');
const assert = require('node:assert/strict');

let adapter;
async function _load() {
  if (adapter) return;
  adapter = await import('../renderer/social/adapters/connections-adapter.js');
}

const MAX = { id: 'a622d8bb-ad69-45db-a80e-7bb7b7547ce7', name: 'Elias Thorne' };
const DELIA = { id: '5e92973e-6893-41d2-92bf-581659f7343e', name: 'Delia Marsh' };

// "Now"/the board's grading clock — 2026-09-25, matching the date this unit
// ran on (see the session's own date reminder). Real gaps below are measured
// against this instant, exactly as the freshness board's own `generatedAt`
// anchors the Connections screen and the Collectors widget in the live app.
const GRADED_AT = Date.UTC(2026, 8, 25, 12, 0, 0);

function freshRow(accountId, artistName, platformKey, sourceTier, isoStale) {
  return {
    accountId, platformKey, artistName,
    status: 'stale', // the board's own status, computed off the stale heartbeat alone
    lastSyncedAt: Date.parse(isoStale),
    rowCount: 5,
    captureOutcome: 'ok',
    // The real coordLoad channel carries the source_tier value under the key
    // `lane` (connections-adapter.js:1349 `sourceTier: f.lane || null` — a
    // confusing but pinned name; see tests/opt-u6-connections-health.test.js's
    // own `row(platformKey, lane, ...)` helper for the same convention).
    lane: sourceTier,
    source: 'connection_freshness',
  };
}

function stub({ freshRows, coverageAccounts, audienceByAcct = null, audienceCalls = null }) {
  return {
    team: { coordLoad: async () => ({ freshness: freshRows, generatedAt: GRADED_AT }) },
    accounts: { list: async () => ({ accounts: [{ id: MAX.id, name: MAX.name }, { id: DELIA.id, name: DELIA.name }] }) },
    activity: { load: async () => ({ runs: [] }) }, // no run rows at all → hasRunFailure is always false
    v2: {
      coverage: { load: async () => ({ accounts: coverageAccounts }) },
      workspace: {
        load: async () => ({
          artists: [
            { id: MAX.id, name: MAX.name, enabledPlatforms: [] },
            { id: DELIA.id, name: DELIA.name, enabledPlatforms: [] },
          ],
        }),
      },
      health: { load: async () => null },
      personas: { list: async () => ({ personas: [] }) },
      ...(audienceByAcct ? {
        audience: {
          load: async (accountId, opts) => {
            if (audienceCalls) audienceCalls.push({ accountId, opts });
            const v = audienceByAcct[accountId];
            if (v instanceof Error) throw v;
            // 2026-09-25 optimize-16 w0r (r2-freshness): the stub now answers in
            // the REAL handler's shape (electron/ipc-handlers.js V2.AUDIENCE_LOAD:
            // `{ demographics, geo }`, no top-level `platforms`). The first build's
            // stub returned `{ available, platforms }` at the top level, a shape
            // the IPC never sends, so this test passed while the live app skipped
            // every artist. A fixture written in the old shape is wrapped as the
            // demographics half; tests/opt-w0r-r2-freshness-audience-ipc.test.js
            // drives the real registered handler end to end.
            const demo = v || { available: false, platforms: [] };
            return (demo && (demo.demographics || demo.geo))
              ? demo
              : { demographics: demo, geo: { available: false, platforms: [] } };
          },
        },
      } : {}),
    },
  };
}

function byUid(vm, accountName, platformKey) {
  return vm.connections.find((c) => c.accountName === accountName && c.platformKey === platformKey);
}

async function board(opts) {
  const had = Object.prototype.hasOwnProperty.call(globalThis, 'window');
  const prev = globalThis.window;
  globalThis.window = { api: stub(opts) };
  try {
    return await adapter.loadConnectionsBoardVM({});
  } finally {
    if (had) globalThis.window = prev; else delete globalThis.window;
  }
}

test('w0-2-freshness: Elias soundcloud/twitch/youtubemusic read their true ~4-day gap, not the false 36-38 days', async () => {
  await _load();
  const freshRows = [
    freshRow(MAX.id, MAX.name, 'soundcloud', 'streaming', '2026-08-18T17:02:10.636Z'),
    freshRow(MAX.id, MAX.name, 'twitch', 'social', '2026-08-18T17:02:10.429Z'),
    freshRow(MAX.id, MAX.name, 'youtubemusic', 'streaming', '2026-08-18T17:02:10.084Z'),
  ];
  const coverageAccounts = [{
    accountId: MAX.id,
    name: MAX.name,
    platforms: [
      { platformKey: 'soundcloud', lastSnapshotDate: '2026-09-21' },
      { platformKey: 'twitch', lastSnapshotDate: '2026-09-21' },
      { platformKey: 'youtubemusic', lastSnapshotDate: '2026-09-21' },
    ],
  }];
  const vm = await board({ freshRows, coverageAccounts });

  for (const platformKey of ['soundcloud', 'twitch', 'youtubemusic']) {
    const conn = byUid(vm, MAX.name, platformKey);
    assert.ok(conn, `${platformKey} row present`);
    // The fix: the newer of the two sources wins, not "freshness whenever any
    // row exists at all".
    assert.equal(conn.lastCaptureDate, '2026-09-21',
      `${platformKey}: lastCaptureDate must be the coverage-lane date (Sep 21), not the stale Aug 18 heartbeat`);
    assert.equal(conn.captureDateSource, 'daily_snapshots');
    // BEFORE: gapDays was ~38 (Sep 25 - Aug 18). AFTER: it is the true ~4-day
    // gap to Sep 21. Never the false 36-38 day figure.
    assert.equal(conn.gapDays, 4, `${platformKey}: gapDays must be the true gap to the real capture, not 36-38`);
    assert.ok(conn.gapDays < 10, `${platformKey}: must not read anywhere near "36-38 days ago"`);
    // The state word is regraded against that SAME date (never left reading
    // the board's status computed off the 38-day-stale heartbeat) — the
    // healthSource says so.
    assert.equal(conn.healthSource, 'regraded against newest capture date');
    // The connection's own stated cadence (browser lane, 3-day default — see
    // tests/opt-u6-connections-health.test.js) makes a 4-day-old browser
    // capture a HONEST "slightly overdue", not a fabricated "Current" — but
    // it must never again be conflated with an ACTUAL failure: no run for
    // this connection has failed, so healthWord is the neutral 'stale', never
    // the alarming raw 'error' word a viewer would read as "Failing".
    assert.equal(conn.healthWord, 'stale');
    assert.equal(conn.hasRunFailure, false);
  }
});

test('w0-2-freshness: Delia youtubemusic (1 day old) reads Current, not the false 36-37 days', async () => {
  await _load();
  const freshRows = [
    freshRow(DELIA.id, DELIA.name, 'youtubemusic', 'streaming', '2026-08-19T16:00:39.619Z'),
  ];
  const coverageAccounts = [{
    accountId: DELIA.id,
    name: DELIA.name,
    platforms: [{ platformKey: 'youtubemusic', lastSnapshotDate: '2026-09-24' }],
  }];
  const vm = await board({ freshRows, coverageAccounts });
  const conn = byUid(vm, DELIA.name, 'youtubemusic');
  assert.ok(conn);
  assert.equal(conn.lastCaptureDate, '2026-09-24');
  assert.equal(conn.captureDateSource, 'daily_snapshots');
  assert.equal(conn.gapDays, 1, 'one day old (Sep 24 -> Sep 25), not 36-37');
  // A one-day-old capture is well inside the 3-day browser-lane cadence, so
  // this one really does regrade all the way to "Current" — proving the
  // regrade is not merely "less wrong" but produces the honestly correct
  // word when the true gap supports it.
  assert.equal(conn.health, 'ok');
  assert.equal(conn.healthWord, 'ok');
});

test('w0-2-freshness: a connection with NO coverage-lane date is untouched (no regression)', async () => {
  await _load();
  const freshRows = [freshRow(MAX.id, MAX.name, 'instagram', 'social', '2026-09-20T00:00:00.000Z')];
  const vm = await board({ freshRows, coverageAccounts: [] });
  const conn = byUid(vm, MAX.name, 'instagram');
  assert.ok(conn);
  assert.equal(conn.lastCaptureDate, '2026-09-20');
  assert.equal(conn.captureDateSource, 'connection_freshness');
  // No coverage lane to override with — the board's own status still governs.
  assert.equal(conn.healthSource, 'freshness board status');
});

test('w0-2-freshness: a connection whose freshness date is ALREADY the newer one is untouched', async () => {
  await _load();
  const freshRows = [freshRow(MAX.id, MAX.name, 'spotify', 'streaming', '2026-09-23T00:00:00.000Z')];
  const coverageAccounts = [{
    accountId: MAX.id,
    name: MAX.name,
    platforms: [{ platformKey: 'spotify', lastSnapshotDate: '2026-09-01' }], // older
  }];
  const vm = await board({ freshRows, coverageAccounts });
  const conn = byUid(vm, MAX.name, 'spotify');
  assert.ok(conn);
  assert.equal(conn.lastCaptureDate, '2026-09-23', 'the freshness lane is already the newer date');
  assert.equal(conn.captureDateSource, 'connection_freshness');
  assert.equal(conn.healthSource, 'freshness board status', 'the board\'s own grade still wins here');
});

// ── Per-kind "last arrived" (fix round, 2026-09-25) ──────────────────────────
// REAL clone rows, read through the real audience read model
// (loadAudienceDemographics(id, { includeWindows: true }) on a copy of
// scratchpad/profile/fanmetrics.sqlite): Apple audience_demographics
// holds only age + gender.
//   Elias Thorne   windows 2026-06-10 … 2026-08-04 (8), latest 2026-08-04.
//   Delia Marsh  windows 2026-07-04, 07-11, 07-18,     latest 2026-07-18.
//   Spotify (both): age/gender/audienceChange latest 2026-09-20.
// connection_freshness: apple passive heartbeat 2026-09-21 for both (tier
// 'streaming'), so the platform itself reads current.
function audWin(capturedAt, dims) {
  return { capturedAt, source: 'extension', dimensions: dims.map((d) => ({ dimension: d, period: null, buckets: [] })) };
}
function audPlatform(platformKey, dates, dims) {
  const sorted = dates.slice().sort().reverse();
  return { platformKey, ...audWin(sorted[0], dims), windows: sorted.map((d) => audWin(d, dims)) };
}
const MAX_APPLE_WINDOWS = ['2026-06-10', '2026-07-04', '2026-07-11', '2026-07-13', '2026-07-18', '2026-07-25', '2026-07-31', '2026-08-04'];
const DELIA_APPLE_WINDOWS = ['2026-07-04', '2026-07-11', '2026-07-18'];
const AUDIENCE = {
  [MAX.id]: { available: true, platforms: [
    audPlatform('apple', MAX_APPLE_WINDOWS, ['age', 'gender']),
    audPlatform('spotify', ['2026-09-13', '2026-09-20'], ['age', 'audienceChange', 'gender']),
  ] },
  [DELIA.id]: { available: true, platforms: [
    audPlatform('apple', DELIA_APPLE_WINDOWS, ['age', 'gender']),
  ] },
};

test('w0-2-freshness: Apple reads Current, but age & gender last arrived Aug 4 (Elias) / Jul 18 (Delia) — named, per artist', async () => {
  await _load();
  const freshRows = [
    { ...freshRow(MAX.id, MAX.name, 'apple', 'streaming', '2026-09-21T18:25:27.564Z'), status: 'fresh' },
    { ...freshRow(MAX.id, MAX.name, 'spotify', 'streaming', '2026-09-21T18:21:32.114Z'), status: 'fresh' },
    { ...freshRow(DELIA.id, DELIA.name, 'apple', 'streaming', '2026-09-21T18:31:01.569Z'), status: 'fresh' },
  ];
  const coverageAccounts = [
    { accountId: MAX.id, name: MAX.name, platforms: [{ platformKey: 'apple', lastSnapshotDate: '2026-09-19' }, { platformKey: 'spotify', lastSnapshotDate: '2026-09-20' }] },
    { accountId: DELIA.id, name: DELIA.name, platforms: [{ platformKey: 'apple', lastSnapshotDate: '2026-09-19' }] },
  ];
  const calls = [];
  const vm = await board({ freshRows, coverageAccounts, audienceByAcct: AUDIENCE, audienceCalls: calls });

  const maxApple = byUid(vm, MAX.name, 'apple');
  assert.equal(maxApple.lastCaptureDate, '2026-09-21', 'the platform itself is current');
  assert.equal(maxApple.health, 'ok');
  assert.deepEqual(maxApple.kindFreshness, {
    age: { date: '2026-08-04', ageDays: 52 },
    gender: { date: '2026-08-04', ageDays: 52 },
  });
  assert.deepEqual(maxApple.staleKinds.map((k) => k.kind), ['age', 'gender']);
  assert.equal(maxApple.staleKindsNote, 'Age and gender last arrived Aug 4.');

  const kitApple = byUid(vm, DELIA.name, 'apple');
  assert.equal(kitApple.lastCaptureDate, '2026-09-21');
  assert.equal(kitApple.kindFreshness.age.date, '2026-07-18', 'Delia\'s own date, never Elias\'s Aug 4');
  assert.equal(kitApple.kindFreshness.gender.date, '2026-07-18');
  assert.equal(kitApple.staleKindsNote, 'Age and gender last arrived Jul 18.');

  // Spotify's kinds arrived with the platform (Sep 20, 5 days) — inside the
  // lane's cadence, so nothing is flagged.
  const maxSpotify = byUid(vm, MAX.name, 'spotify');
  assert.equal(maxSpotify.kindFreshness.age.date, '2026-09-20');
  assert.deepEqual(maxSpotify.staleKinds, []);
  assert.equal(maxSpotify.staleKindsNote, null);

  // One local read per artist, through the EXISTING channel, windows opted in.
  assert.deepEqual(calls.map((c) => c.accountId).sort(), [MAX.id, DELIA.id].sort());
  for (const c of calls) assert.deepEqual(c.opts, { includeWindows: true });
});

test('w0-2-freshness: per-kind fields stay absent (never 0, never guessed) when the audience read fails or is missing', async () => {
  await _load();
  const freshRows = [{ ...freshRow(MAX.id, MAX.name, 'apple', 'streaming', '2026-09-21T18:25:27.564Z'), status: 'fresh' }];
  const coverageAccounts = [{ accountId: MAX.id, name: MAX.name, platforms: [{ platformKey: 'apple', lastSnapshotDate: '2026-09-19' }] }];
  for (const audienceByAcct of [null, { [MAX.id]: new Error('ipc down') }, { [MAX.id]: { available: false, platforms: [] } }]) {
    const vm = await board({ freshRows, coverageAccounts, audienceByAcct });
    const c = byUid(vm, MAX.name, 'apple');
    assert.equal(c.kindFreshness, null);
    assert.deepEqual(c.staleKinds, []);
    assert.equal(c.staleKindsNote, null);
    assert.equal(c.lastCaptureDate, '2026-09-21', 'the platform date is unaffected');
  }
});
