'use strict';

// SP-IDEM-1 (DB layer) — PARITY-CRITERIA.md §14, SP-IDEM-1
//
// Verifies that calling upsertDailySnapshot twice with identical
// (account_id, platform_key, snapshot_date) produces:
//   • daily_snapshots: DO UPDATE on second call — exactly 1 row per
//                      (account_id, platform_key, snapshot_date)
//
// The existing SP-IDEM-1 test in connector-spotify-web.test.js (lines 335–382)
// only tests that getArtistStats() returns consistent values on two calls and
// that the token cache is exercised (callCount >= 1). It does NOT exercise the
// database ON CONFLICT(account_id, platform_key, snapshot_date) DO UPDATE
// constraint. This file closes that gap.
//
// Spotify's supplementary connector writes ONLY daily_snapshots (followers +
// popularity in payload_json) — there are no recent_posts to mirror, so this
// test covers only the snapshot layer.
//
// ALL tests are OFFLINE — synthetic data only; NO live network/platform calls.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

// ─────────────────────────────────────────────────────────────────────────────
// Bootstrap isolated SQLite DB before any v2 module is loaded.
// ─────────────────────────────────────────────────────────────────────────────
const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-idem-db-'));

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
} catch (_) { /* not installed — fine; mirror.js handles it */ }

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const { upsertDailySnapshot } = require('../electron/v2/write-models/snapshots');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  return bootstrap(path.join(TEST_BASE, `sp-idem-${_counter}.sqlite`));
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

// ─────────────────────────────────────────────────────────────────────────────
// Synthetic snapshot result — mirrors what the Spotify scraper adapter produces
// from getArtistStats(): followers + followers_source + popularity in payload.
// ─────────────────────────────────────────────────────────────────────────────
function buildSpotifySnapshot(overrides) {
  return Object.assign({
    platform: 'Spotify',
    followers: 3200,
    followers_source: 'exact',
    following: null,
    total_posts: null,
    avg_likes_recent: null,
    avg_comments_recent: null,
    avg_views_recent: null,
    recent_posts_sampled: 0,
    popularity: 55,
    recent_posts: [],
  }, overrides || {});
}

// ─────────────────────────────────────────────────────────────────────────────
// SP-IDEM-1 (DB): daily_snapshots DO UPDATE — second upsert must not add a row
// ─────────────────────────────────────────────────────────────────────────────
test('SP-IDEM-1 (DB): upsertDailySnapshot twice same day → daily_snapshots DO UPDATE (exactly 1 row)', () => {
  freshDb();
  upsertAccount({ id: 'acc-sp-idem-1', name: 'Spotify Idem DB Test 1' });

  const snapshot = buildSpotifySnapshot();

  const SCRAPED_AT = '2026-06-11T10:00:00.000Z';
  const SNAPSHOT_DATE = '2026-06-11';

  // First upsert — must INSERT the row.
  upsertDailySnapshot({
    accountId: 'acc-sp-idem-1',
    platformKey: 'spotify',
    basePlatform: 'spotify',
    snapshotDate: SNAPSHOT_DATE,
    scrapedAt: SCRAPED_AT,
    snapshot,
  });

  const after1 = getDb()
    .prepare('SELECT COUNT(*) AS n FROM daily_snapshots WHERE account_id = ?')
    .get('acc-sp-idem-1');
  assert.equal(after1.n, 1,
    `after first upsert: expected 1 daily_snapshot row, got ${after1.n}`);

  // Second upsert with IDENTICAL (account_id, platform_key, snapshot_date) —
  // must DO UPDATE, not INSERT a second row.
  upsertDailySnapshot({
    accountId: 'acc-sp-idem-1',
    platformKey: 'spotify',
    basePlatform: 'spotify',
    snapshotDate: SNAPSHOT_DATE,
    scrapedAt: SCRAPED_AT,
    snapshot,
  });

  const after2 = getDb()
    .prepare('SELECT COUNT(*) AS n FROM daily_snapshots WHERE account_id = ?')
    .get('acc-sp-idem-1');
  assert.equal(after2.n, 1,
    `after second upsert same day: daily_snapshots must still have exactly 1 row; ` +
    `got ${after2.n} — ON CONFLICT(account_id, platform_key, snapshot_date) DO UPDATE must fire`);
});

// ─────────────────────────────────────────────────────────────────────────────
// SP-IDEM-1 (DB): DO UPDATE replaces the value — a re-poll on the same day
// with updated follower count overwrites the snapshot row (not silently dropped).
// ─────────────────────────────────────────────────────────────────────────────
test('SP-IDEM-1 (DB): upsertDailySnapshot same day updated followers → DO UPDATE overwrites value', () => {
  freshDb();
  upsertAccount({ id: 'acc-sp-idem-2', name: 'Spotify Idem DB Test 2' });

  const SCRAPED_AT_1 = '2026-06-11T09:00:00.000Z';
  const SCRAPED_AT_2 = '2026-06-11T18:00:00.000Z';
  const SNAPSHOT_DATE = '2026-06-11';

  // First poll: 3200 followers.
  upsertDailySnapshot({
    accountId: 'acc-sp-idem-2',
    platformKey: 'spotify',
    basePlatform: 'spotify',
    snapshotDate: SNAPSHOT_DATE,
    scrapedAt: SCRAPED_AT_1,
    snapshot: buildSpotifySnapshot({ followers: 3200 }),
  });

  // Second poll same day: 3250 followers (value went up).
  upsertDailySnapshot({
    accountId: 'acc-sp-idem-2',
    platformKey: 'spotify',
    basePlatform: 'spotify',
    snapshotDate: SNAPSHOT_DATE,
    scrapedAt: SCRAPED_AT_2,
    snapshot: buildSpotifySnapshot({ followers: 3250 }),
  });

  const row = getDb()
    .prepare('SELECT COUNT(*) AS n, followers FROM daily_snapshots WHERE account_id = ?')
    .get('acc-sp-idem-2');

  assert.equal(row.n, 1,
    `after two same-day upserts: must have exactly 1 daily_snapshots row; got ${row.n}`);
  assert.equal(row.followers, 3250,
    `DO UPDATE must overwrite followers with the latest value; expected 3250, got ${row.followers}`);
});

// ─────────────────────────────────────────────────────────────────────────────
// SP-IDEM-1 (DB): different snapshot_date → two distinct rows (no cross-day merge)
// ─────────────────────────────────────────────────────────────────────────────
test('SP-IDEM-1 (DB): upsertDailySnapshot on different days → 2 distinct rows in daily_snapshots', () => {
  freshDb();
  upsertAccount({ id: 'acc-sp-idem-3', name: 'Spotify Idem DB Test 3' });

  const snapshot = buildSpotifySnapshot();

  upsertDailySnapshot({
    accountId: 'acc-sp-idem-3',
    platformKey: 'spotify',
    basePlatform: 'spotify',
    snapshotDate: '2026-06-10',
    scrapedAt: '2026-06-10T10:00:00.000Z',
    snapshot,
  });

  upsertDailySnapshot({
    accountId: 'acc-sp-idem-3',
    platformKey: 'spotify',
    basePlatform: 'spotify',
    snapshotDate: '2026-06-11',
    scrapedAt: '2026-06-11T10:00:00.000Z',
    snapshot,
  });

  const count = getDb()
    .prepare('SELECT COUNT(*) AS n FROM daily_snapshots WHERE account_id = ?')
    .get('acc-sp-idem-3');
  assert.equal(count.n, 2,
    `different snapshot_date values must produce 2 distinct rows; got ${count.n}`);
});
