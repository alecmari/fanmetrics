'use strict';

// Coverage read model tests (Phase 2.5, DESIGN-SPEC §5 row 3).
// Exercises loadCoverage(accountId?, opts?) from coverage-read-model.js.
// Covers: empty DB / missing account → EMPTY_COVERAGE spread, seeded gaps with
// exact counts, first-seen guard (DB-AUDIT §3 C1: a feed born mid-window must
// never show phantom gaps for days before it existed), import-driven platform
// freshness (apple/amazon/pandora have no daily_snapshots presence), and
// determinism under an injected `now`.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'coverage-read-model-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};
try {
  require.cache[require.resolve('electron-log')] = {
    id: require.resolve('electron-log'),
    filename: require.resolve('electron-log'),
    loaded: true,
    exports: { info: () => {}, warn: () => {}, error: () => {} },
  };
} catch (_) {}

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount, upsertPlatform } = require('../electron/v2/write-models/accounts');
const { insertStreamImport, upsertRelease, upsertReleaseMetricPoint } = require('../electron/v2/write-models/releases');
const { loadCoverage, EMPTY_COVERAGE, PLATFORM_RETENTION } = require('../electron/v2/read-models/coverage-read-model');
const { toDateKey } = require('../electron/v2/db/helpers/timestamps');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  bootstrap(path.join(TEST_BASE, `coverage-${_counter}.sqlite`));
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const A1 = 'aaaaaaaa-0000-0000-0000-0000covrage1';
const A2 = 'aaaaaaaa-0000-0000-0000-0000covrage2';

function insertSnapshot(db, { accountId, platformKey, basePlatform, date }) {
  db.prepare(`
    INSERT INTO daily_snapshots
      (account_id, platform_key, base_platform, snapshot_date, scraped_at, followers, payload_json)
    VALUES (?, ?, ?, ?, ?, ?, '{}')
  `).run(accountId, platformKey, basePlatform, date, `${date}T12:00:00.000Z`, 1000);
}

// ---------------------------------------------------------------------------
// Empty / missing states
// ---------------------------------------------------------------------------

test('coverage: no DB bootstrap-less call returns EMPTY spread', () => {
  freshDb();
  closeDatabase(); // force tryDb() to fail (no live connection)
  const result = loadCoverage();
  assert.deepEqual(result.accounts, []);
  assert.equal(typeof result.generatedAt, 'string');
  assert.equal(result.windowDays, 30);
});

test('coverage: missing/unknown accountId returns EMPTY spread', () => {
  freshDb();
  const result = loadCoverage('aaaaaaaa-0000-0000-0000-00000000ffff');
  assert.deepEqual(result.accounts, []);
});

test('coverage: archived account returns EMPTY spread', () => {
  freshDb();
  const db = getDb();
  const now = new Date().toISOString();
  db.prepare(
    'INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?)'
  ).run(A1, 'Archived', now, now, now);
  upsertPlatform({ accountId: A1, platformKey: 'instagram', basePlatform: 'instagram' });
  const result = loadCoverage(A1);
  assert.deepEqual(result.accounts, []);
});

test('coverage: account with no enabled platforms returns EMPTY spread', () => {
  freshDb();
  upsertAccount({ id: A1, name: 'No Platforms' });
  const result = loadCoverage(A1);
  assert.deepEqual(result.accounts, []);
});

test('coverage: account with only a disabled platform returns EMPTY spread', () => {
  freshDb();
  upsertAccount({ id: A1, name: 'Disabled Only' });
  upsertPlatform({ accountId: A1, platformKey: 'instagram', basePlatform: 'instagram', enabled: 0 });
  const result = loadCoverage(A1);
  assert.deepEqual(result.accounts, []);
});

test('coverage: returned spread is not the frozen singleton (mutation isolation)', () => {
  freshDb();
  const r1 = loadCoverage('aaaaaaaa-0000-0000-0000-00000000ffff');
  assert.ok(r1 !== EMPTY_COVERAGE, 'result is not the frozen singleton itself');
  r1.accounts.push({ fake: true });
  const r2 = loadCoverage('aaaaaaaa-0000-0000-0000-00000000ffff');
  assert.deepEqual(r2.accounts, [], 'mutation of prior result does not affect subsequent calls');
});

// ---------------------------------------------------------------------------
// Seeded gaps -> exact counts, deterministic under injected `now`
// ---------------------------------------------------------------------------

test('coverage: exact daysWithSnapshots/missingDays/worstGapDays over a seeded window', () => {
  freshDb();
  const db = getDb();
  upsertAccount({ id: A1, name: 'Gap Artist' });
  upsertPlatform({ accountId: A1, platformKey: 'instagram', basePlatform: 'instagram' });

  // Window: trailing 10 days ending 2026-01-10 (inclusive), i.e. 2025-12-31..2026-01-10.
  // First-seen predates the window (seed a snapshot well before it) so the
  // window itself is NOT clipped by the first-seen guard in this test.
  insertSnapshot(db, { accountId: A1, platformKey: 'instagram', basePlatform: 'instagram', date: '2025-12-01' });

  // Seed snapshots on 3 of the 11 days in the trailing window:
  // present: 12-31, 01-05, 01-10 (last day = "now").
  // missing: 01-01..01-04 (4-day gap), 01-06..01-09 (4-day gap) = worst gap 4.
  for (const d of ['2025-12-31', '2026-01-05', '2026-01-10']) {
    insertSnapshot(db, { accountId: A1, platformKey: 'instagram', basePlatform: 'instagram', date: d });
  }

  const now = '2026-01-10T18:00:00.000Z';
  const result = loadCoverage(A1, { windowDays: 10, now });

  assert.equal(result.accounts.length, 1);
  const acct = result.accounts[0];
  assert.equal(acct.accountId, A1);
  assert.equal(acct.platforms.length, 1);
  const ig = acct.platforms[0];
  assert.equal(ig.platformKey, 'instagram');
  assert.equal(ig.basePlatform, 'instagram');
  // Window is 2025-12-31..2026-01-10 inclusive = 11 days.
  assert.equal(ig.daysWithSnapshots, 3, '3 days have a snapshot');
  assert.equal(ig.missingDays, 8, '8 days are missing (11 - 3)');
  assert.equal(ig.worstGapDays, 4, 'worst run of missing days is 4');
  assert.equal(ig.lastSnapshotDate, '2026-01-10');
  assert.equal(ig.currentGapDays, 0, 'last snapshot IS "now"');
});

test('coverage: currentGapDays reflects days since the last real snapshot', () => {
  freshDb();
  const db = getDb();
  upsertAccount({ id: A1, name: 'Stale Artist' });
  upsertPlatform({ accountId: A1, platformKey: 'tiktok', basePlatform: 'tiktok' });
  insertSnapshot(db, { accountId: A1, platformKey: 'tiktok', basePlatform: 'tiktok', date: '2026-01-01' });

  const now = '2026-01-10T12:00:00.000Z';
  const result = loadCoverage(A1, { windowDays: 30, now });
  const tt = result.accounts[0].platforms[0];
  assert.equal(tt.lastSnapshotDate, '2026-01-01');
  assert.equal(tt.currentGapDays, 9);
});

test('coverage: a platform with zero captures ever reports honest nulls/zeros, not fabricated data', () => {
  freshDb();
  upsertAccount({ id: A1, name: 'Never Captured' });
  upsertPlatform({ accountId: A1, platformKey: 'facebook', basePlatform: 'facebook' });

  const result = loadCoverage(A1, { windowDays: 30, now: '2026-01-10T12:00:00.000Z' });
  const fb = result.accounts[0].platforms[0];
  assert.equal(fb.daysWithSnapshots, 0);
  assert.equal(fb.missingDays, 31, 'full 31-day inclusive window all missing');
  assert.equal(fb.lastSnapshotDate, null);
  assert.equal(fb.currentGapDays, null, 'no capture ever -> no gap to measure, not a fabricated number');
  assert.equal(fb.worstGapDays, 31);
  assert.equal(fb.vault.oldestDataDate, null);
  assert.equal(fb.vault.spanDays, null);
});

// ---------------------------------------------------------------------------
// First-seen guard (DB-AUDIT §3 C1): a feed born mid-window must not show
// phantom gaps for days before it existed.
// ---------------------------------------------------------------------------

test('coverage: first-seen guard — feed born mid-window shows no phantom gaps before birth', () => {
  freshDb();
  const db = getDb();
  upsertAccount({ id: A1, name: 'Newborn Feed' });
  upsertPlatform({ accountId: A1, platformKey: 'youtube', basePlatform: 'youtube' });

  // Window requested: 30 days ending 2026-01-30. The feed's FIRST-EVER
  // snapshot is 2026-01-25 (5 days before "now") — it was only just connected.
  // Without the first-seen guard, this would show 30 - 1 = 29 missing days.
  // With the guard, only 2026-01-25..2026-01-30 (6 days) are "possible", of
  // which 1 has data -> missingDays must be 5, not 29.
  insertSnapshot(db, { accountId: A1, platformKey: 'youtube', basePlatform: 'youtube', date: '2026-01-25' });

  const now = '2026-01-30T12:00:00.000Z';
  const result = loadCoverage(A1, { windowDays: 30, now });
  const yt = result.accounts[0].platforms[0];
  assert.equal(yt.daysWithSnapshots, 1, 'only the one real day counts');
  assert.equal(yt.missingDays, 5, 'guarded to the 6-day possible window, not the full 31-day request');
  assert.equal(yt.worstGapDays, 5);
  assert.equal(yt.vault.oldestDataDate, '2026-01-25');
  assert.equal(yt.vault.spanDays, 5);
});

test('coverage: first-seen guard applies identically to import-driven platforms', () => {
  freshDb();
  upsertAccount({ id: A1, name: 'Newborn Import Feed' });
  upsertPlatform({ accountId: A1, platformKey: 'apple', basePlatform: 'apple' });

  // Apple's only data is a single stream_imports batch 3 days before "now".
  insertStreamImport({ accountId: A1, service: 'apple', rowCount: 10, createdAt: '2026-02-07T00:00:00.000Z' });

  const now = '2026-02-10T12:00:00.000Z';
  const result = loadCoverage(A1, { windowDays: 30, now });
  const apple = result.accounts[0].platforms[0];
  assert.equal(apple.daysWithSnapshots, 1);
  // First-seen 02-07, now 02-10 -> possible window is 4 days (02-07..02-10); 1 has data.
  assert.equal(apple.missingDays, 3);
  assert.equal(apple.vault.oldestDataDate, '2026-02-07');
});

// ---------------------------------------------------------------------------
// Import-driven platform freshness (apple/amazon/pandora — no daily_snapshots
// presence; stream_imports + release_metric_points are the "data exists" signal)
// ---------------------------------------------------------------------------

test('coverage: apple freshness derives from stream_imports when daily_snapshots is absent', () => {
  freshDb();
  upsertAccount({ id: A1, name: 'Apple Only' });
  upsertPlatform({ accountId: A1, platformKey: 'apple', basePlatform: 'apple' });
  insertStreamImport({ accountId: A1, service: 'apple', rowCount: 50, createdAt: '2026-01-08T00:00:00.000Z' });

  const now = '2026-01-10T12:00:00.000Z';
  const result = loadCoverage(A1, { windowDays: 30, now });
  const apple = result.accounts[0].platforms[0];
  assert.equal(apple.platformKey, 'apple');
  assert.equal(apple.lastSnapshotDate, '2026-01-08');
  assert.equal(apple.daysWithSnapshots, 1);
});

test('coverage: amazon freshness derives from release_metric_points when daily_snapshots is absent', () => {
  freshDb();
  upsertAccount({ id: A1, name: 'Amazon Only' });
  upsertPlatform({ accountId: A1, platformKey: 'amazon', basePlatform: 'amazon' });
  const rel = upsertRelease({ accountId: A1, title: 'Amazon Single', canonicalKey: 'title:amazon-single' });
  upsertReleaseMetricPoint({
    releaseId: rel.id, platformKey: 'amazon', capturedAt: '2026-01-09T00:00:00.000Z', streams: 500,
  });

  const now = '2026-01-10T12:00:00.000Z';
  const result = loadCoverage(A1, { windowDays: 30, now });
  const amazon = result.accounts[0].platforms[0];
  assert.equal(amazon.platformKey, 'amazon');
  assert.equal(amazon.lastSnapshotDate, '2026-01-09');
  assert.equal(amazon.daysWithSnapshots, 1);
});

test('coverage: pandora freshness merges stream_imports AND release_metric_points (latest wins)', () => {
  freshDb();
  upsertAccount({ id: A1, name: 'Pandora Both' });
  upsertPlatform({ accountId: A1, platformKey: 'pandora', basePlatform: 'pandora' });
  insertStreamImport({ accountId: A1, service: 'pandora', rowCount: 20, createdAt: '2026-01-05T00:00:00.000Z' });
  const rel = upsertRelease({ accountId: A1, title: 'Pandora Track', canonicalKey: 'title:pandora-track' });
  upsertReleaseMetricPoint({
    releaseId: rel.id, platformKey: 'pandora', capturedAt: '2026-01-09T00:00:00.000Z', streams: 300,
  });

  const now = '2026-01-10T12:00:00.000Z';
  const result = loadCoverage(A1, { windowDays: 30, now });
  const pandora = result.accounts[0].platforms[0];
  assert.equal(pandora.lastSnapshotDate, '2026-01-09', 'the more recent of the two sources wins');
  assert.equal(pandora.daysWithSnapshots, 2, 'both distinct capture days count');
});

// ---------------------------------------------------------------------------
// Vault block: retention notes only where known; never invented
// ---------------------------------------------------------------------------

test('coverage: retentionNote is populated only for platforms with a known policy', () => {
  freshDb();
  const db = getDb();
  upsertAccount({ id: A1, name: 'Vault Artist' });
  upsertPlatform({ accountId: A1, platformKey: 'spotify', basePlatform: 'spotify' });
  upsertPlatform({ accountId: A1, platformKey: 'tiktok', basePlatform: 'tiktok' });
  upsertPlatform({ accountId: A1, platformKey: 'instagram', basePlatform: 'instagram' });
  insertSnapshot(db, { accountId: A1, platformKey: 'spotify', basePlatform: 'spotify', date: '2025-01-01' });
  insertSnapshot(db, { accountId: A1, platformKey: 'tiktok', basePlatform: 'tiktok', date: '2025-06-01' });
  insertSnapshot(db, { accountId: A1, platformKey: 'instagram', basePlatform: 'instagram', date: '2025-06-01' });

  const now = '2026-01-10T12:00:00.000Z';
  const result = loadCoverage(A1, { windowDays: 30, now });
  const byKey = Object.fromEntries(result.accounts[0].platforms.map(p => [p.platformKey, p]));

  assert.equal(byKey.spotify.vault.retentionNote, PLATFORM_RETENTION.spotify);
  assert.equal(byKey.tiktok.vault.retentionNote, PLATFORM_RETENTION.tiktok);
  assert.equal(byKey.instagram.vault.retentionNote, null, 'no invented retention policy for instagram');
});

test('coverage: vault spanDays counts from oldest data date to now', () => {
  freshDb();
  const db = getDb();
  upsertAccount({ id: A1, name: 'Span Artist' });
  upsertPlatform({ accountId: A1, platformKey: 'spotify', basePlatform: 'spotify' });
  insertSnapshot(db, { accountId: A1, platformKey: 'spotify', basePlatform: 'spotify', date: '2025-01-01' });
  insertSnapshot(db, { accountId: A1, platformKey: 'spotify', basePlatform: 'spotify', date: '2026-01-01' });

  const now = '2026-01-11T12:00:00.000Z';
  const result = loadCoverage(A1, { windowDays: 30, now });
  const spotify = result.accounts[0].platforms[0];
  assert.equal(spotify.vault.oldestDataDate, '2025-01-01');
  // 2025-01-01 -> 2026-01-11 = 375 days (2025 is not a leap year: 365 + 10).
  assert.equal(spotify.vault.spanDays, 375);
});

// ---------------------------------------------------------------------------
// Determinism under injected `now` + multi-account / all-accounts scope
// ---------------------------------------------------------------------------

test('coverage: identical injected now produces identical results across calls', () => {
  freshDb();
  const db = getDb();
  upsertAccount({ id: A1, name: 'Deterministic Artist' });
  upsertPlatform({ accountId: A1, platformKey: 'instagram', basePlatform: 'instagram' });
  insertSnapshot(db, { accountId: A1, platformKey: 'instagram', basePlatform: 'instagram', date: '2026-01-05' });

  const now = '2026-01-10T12:00:00.000Z';
  const r1 = loadCoverage(A1, { windowDays: 30, now });
  const r2 = loadCoverage(A1, { windowDays: 30, now });
  assert.deepEqual(r1, r2, 'same injected now -> byte-identical result');
  assert.equal(r1.generatedAt, now);
});

test('coverage: omitted accountId scopes across every enabled connection workspace-wide', () => {
  freshDb();
  const db = getDb();
  upsertAccount({ id: A1, name: 'Artist One' });
  upsertAccount({ id: A2, name: 'Artist Two' });
  upsertPlatform({ accountId: A1, platformKey: 'instagram', basePlatform: 'instagram' });
  upsertPlatform({ accountId: A2, platformKey: 'tiktok', basePlatform: 'tiktok' });
  insertSnapshot(db, { accountId: A1, platformKey: 'instagram', basePlatform: 'instagram', date: '2026-01-05' });
  insertSnapshot(db, { accountId: A2, platformKey: 'tiktok', basePlatform: 'tiktok', date: '2026-01-06' });

  const now = '2026-01-10T12:00:00.000Z';
  const result = loadCoverage(null, { windowDays: 30, now });
  assert.equal(result.accounts.length, 2);
  const ids = result.accounts.map(a => a.accountId).sort();
  assert.deepEqual(ids, [A1, A2].sort());
});

test('coverage: accountId scopes to a single artist even when others exist', () => {
  freshDb();
  const db = getDb();
  upsertAccount({ id: A1, name: 'Artist One' });
  upsertAccount({ id: A2, name: 'Artist Two' });
  upsertPlatform({ accountId: A1, platformKey: 'instagram', basePlatform: 'instagram' });
  upsertPlatform({ accountId: A2, platformKey: 'tiktok', basePlatform: 'tiktok' });
  insertSnapshot(db, { accountId: A1, platformKey: 'instagram', basePlatform: 'instagram', date: '2026-01-05' });
  insertSnapshot(db, { accountId: A2, platformKey: 'tiktok', basePlatform: 'tiktok', date: '2026-01-06' });

  const result = loadCoverage(A1, { windowDays: 30, now: '2026-01-10T12:00:00.000Z' });
  assert.equal(result.accounts.length, 1);
  assert.equal(result.accounts[0].accountId, A1);
});

test('coverage: default windowDays is 30 when omitted', () => {
  freshDb();
  upsertAccount({ id: A1, name: 'Default Window Artist' });
  upsertPlatform({ accountId: A1, platformKey: 'instagram', basePlatform: 'instagram' });
  const result = loadCoverage(A1);
  assert.equal(result.windowDays, 30);
});

// ---------------------------------------------------------------------------
// ONB-2: "now" must derive from the HOST-LOCAL calendar date (toDateKey), the
// SAME derivation daily_snapshots.snapshot_date is written with
// (write-models/snapshots.js:54) — not a UTC slice of the injected instant.
// ---------------------------------------------------------------------------

test('coverage: nowDate is derived via toDateKey (host-local), not a UTC slice — ONB-2', () => {
  freshDb();
  const db = getDb();
  upsertAccount({ id: A1, name: 'TZ Artist' });
  upsertPlatform({ accountId: A1, platformKey: 'instagram', basePlatform: 'instagram' });

  // "8pm local, today" as the injected `now`. In any timezone BEHIND UTC
  // (positive getTimezoneOffset — every US zone included) this instant's ISO
  // (UTC) calendar date has already rolled over to tomorrow, while the host's
  // own wall clock — and therefore the date a live scraper stamps into
  // snapshot_date via toDateKey — still reads today. In a UTC-hosted run this
  // is a same-day no-op; the assertion holds either way.
  const localEvening = new Date();
  localEvening.setHours(20, 0, 0, 0);
  const nowInstant = localEvening.toISOString();
  const localToday = toDateKey(localEvening);

  insertSnapshot(db, { accountId: A1, platformKey: 'instagram', basePlatform: 'instagram', date: localToday });

  const result = loadCoverage(A1, { windowDays: 30, now: nowInstant });
  const ig = result.accounts[0].platforms[0];
  assert.equal(ig.lastSnapshotDate, localToday, 'last snapshot is dated today (local)');
  assert.equal(ig.currentGapDays, 0,
    'a snapshot captured today must not show a manufactured 1-day gap just because UTC has already rolled to tomorrow');
  assert.equal(ig.missingDays, 0, 'today has a snapshot — the trailing window shows no missing days');
});

test('coverage: vault spanDays/oldestDataDate are also anchored on the host-local nowDate — ONB-2', () => {
  freshDb();
  const db = getDb();
  upsertAccount({ id: A1, name: 'TZ Vault Artist' });
  upsertPlatform({ accountId: A1, platformKey: 'spotify', basePlatform: 'spotify' });

  const localEvening = new Date();
  localEvening.setHours(20, 0, 0, 0);
  const nowInstant = localEvening.toISOString();
  const localToday = toDateKey(localEvening);

  insertSnapshot(db, { accountId: A1, platformKey: 'spotify', basePlatform: 'spotify', date: localToday });

  const result = loadCoverage(A1, { windowDays: 30, now: nowInstant });
  const spotify = result.accounts[0].platforms[0];
  // oldestDataDate === the only capture (today) => spanDays from today to
  // today (host-local) is 0, not 1 (which a UTC-rolled-over nowDate would give
  // whenever the host is behind UTC in the evening).
  assert.equal(spotify.vault.oldestDataDate, localToday);
  assert.equal(spotify.vault.spanDays, 0);
});
