'use strict';

// IG-IDEM-1 (DB-level) — two upsertDailySnapshot calls on the same
// (account_id, platform_key='instagram', snapshot_date) must leave exactly
// ONE row in daily_snapshots. This covers the path exercised by
// mirrorDailySnapshot → upsertDailySnapshot which uses
// ON CONFLICT(account_id, platform_key, snapshot_date) DO UPDATE.
//
// The connector-instagram.test.js covers envelope-level idempotency (same
// field values returned by two scrape() calls); this test covers the SQLite
// write-model layer to close the gap reported in IG-IDEM-1.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'ig-idem-db-'));

// Stub electron before any v2 module is required.
require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

// Suppress electron-log used by mirror.js (not required here but guard against
// transitive pulls from any helper that might be loaded later).
try {
  require.cache[require.resolve('electron-log')] = {
    id: require.resolve('electron-log'),
    filename: require.resolve('electron-log'),
    loaded: true,
    exports: { info: () => {}, warn: () => {}, error: () => {} },
  };
} catch (_) { /* electron-log not installed — fine */ }

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const { upsertDailySnapshot } = require('../electron/v2/write-models/snapshots');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  return bootstrap(path.join(TEST_BASE, `ig-idem-${_counter}.sqlite`));
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

// ─────────────────────────────────────────────────────────────────────────────
// IG-IDEM-1: two upsertDailySnapshot calls on the SAME (account, instagram,
// snapshot_date) must yield exactly 1 row — not 2.
// ─────────────────────────────────────────────────────────────────────────────
test('IG-IDEM-1: two same-day Instagram upserts produce exactly 1 daily_snapshots row', () => {
  freshDb();
  upsertAccount({ id: 'ig-idem-acc', name: 'Test Artist' });

  const SNAPSHOT_DATE = '2026-06-10';
  const SCRAPED_AT_1 = '2026-06-10T10:00:00.000Z';
  const SCRAPED_AT_2 = '2026-06-10T14:00:00.000Z';

  // IG-shaped snapshot payload (matches the shape returned by
  // src/scrapers/instagram.js:scrape).
  const snapshot1 = {
    platform: 'Instagram',
    followers: 45230,
    followers_source: 'graph',
    following: 312,
    total_posts: 189,
    avg_likes_recent: 1842,
    avg_comments_recent: 47,
    avg_views_recent: 28500,
    recent_posts_sampled: 3,
    profile_url: 'https://www.instagram.com/testartist',
    recent_posts: [
      { id: '17854360000001111', type: 'reel', likes: 1842, comments: 47, views: 28500 },
      { id: '17854360000002222', type: 'video', likes: 920,  comments: 18, views: 0    },
      { id: '17854360000003333', type: 'image', likes: 1100, comments: 22, views: 0    },
    ],
    scraped_at: SCRAPED_AT_1,
  };

  // Second run: same posts but slightly updated metrics (simulates a re-run on
  // the same calendar day with fresh API data — MUST NOT add a second row).
  const snapshot2 = {
    ...snapshot1,
    followers: 45235,  // a few more followers by the afternoon
    avg_likes_recent: 1850,
    scraped_at: SCRAPED_AT_2,
  };

  upsertDailySnapshot({
    accountId: 'ig-idem-acc',
    platformKey: 'instagram',
    basePlatform: 'instagram',
    snapshotDate: SNAPSHOT_DATE,
    scrapedAt: SCRAPED_AT_1,
    snapshot: snapshot1,
  });

  upsertDailySnapshot({
    accountId: 'ig-idem-acc',
    platformKey: 'instagram',
    basePlatform: 'instagram',
    snapshotDate: SNAPSHOT_DATE,
    scrapedAt: SCRAPED_AT_2,
    snapshot: snapshot2,
  });

  const db = getDb();
  const { n } = db.prepare(
    "SELECT COUNT(*) AS n FROM daily_snapshots WHERE account_id = ? AND platform_key = 'instagram'"
  ).get('ig-idem-acc');

  assert.equal(n, 1, 'IG-IDEM-1: two same-day upserts must produce exactly 1 daily_snapshots row');
});

// ─────────────────────────────────────────────────────────────────────────────
// IG-IDEM-1 (secondary): the surviving row reflects the SECOND (later) run —
// ON CONFLICT DO UPDATE means the re-run overwrites scalar columns.
// ─────────────────────────────────────────────────────────────────────────────
test('IG-IDEM-1: the surviving row has the updated followers from the second upsert', () => {
  freshDb();
  upsertAccount({ id: 'ig-idem-acc2', name: 'Test Artist 2' });

  const SNAPSHOT_DATE = '2026-06-10';
  const SCRAPED_AT_1 = '2026-06-10T09:00:00.000Z';
  const SCRAPED_AT_2 = '2026-06-10T18:00:00.000Z';

  const base = {
    platform: 'Instagram',
    followers_source: 'graph',
    following: 312,
    total_posts: 189,
    avg_likes_recent: 1842,
    avg_comments_recent: 47,
    avg_views_recent: 28500,
    recent_posts_sampled: 3,
    profile_url: 'https://www.instagram.com/testartist2',
    recent_posts: [],
  };

  upsertDailySnapshot({
    accountId: 'ig-idem-acc2',
    platformKey: 'instagram',
    basePlatform: 'instagram',
    snapshotDate: SNAPSHOT_DATE,
    scrapedAt: SCRAPED_AT_1,
    snapshot: { ...base, followers: 45000, scraped_at: SCRAPED_AT_1 },
  });

  upsertDailySnapshot({
    accountId: 'ig-idem-acc2',
    platformKey: 'instagram',
    basePlatform: 'instagram',
    snapshotDate: SNAPSHOT_DATE,
    scrapedAt: SCRAPED_AT_2,
    snapshot: { ...base, followers: 45500, scraped_at: SCRAPED_AT_2 },
  });

  const db = getDb();
  const rows = db.prepare(
    "SELECT followers, scraped_at FROM daily_snapshots WHERE account_id = ? AND platform_key = 'instagram'"
  ).all('ig-idem-acc2');

  assert.equal(rows.length, 1, 'must still be exactly 1 row after second upsert');
  assert.equal(rows[0].followers, 45500, 'DO UPDATE must have applied — followers should be from the second run');
  assert.equal(rows[0].scraped_at, SCRAPED_AT_2, 'scraped_at should reflect the later run');
});

// ─────────────────────────────────────────────────────────────────────────────
// Cross-day sanity: two different snapshot_dates DO produce 2 rows.
// (Guards against an overly-aggressive dedup accidentally collapsing history.)
// ─────────────────────────────────────────────────────────────────────────────
test('IG-IDEM-1 (cross-day): different snapshot_dates each produce their own row', () => {
  freshDb();
  upsertAccount({ id: 'ig-idem-acc3', name: 'Test Artist 3' });

  const snap = {
    platform: 'Instagram',
    followers_source: 'graph',
    following: 312,
    total_posts: 189,
    avg_likes_recent: 1842,
    avg_comments_recent: 47,
    avg_views_recent: 28500,
    recent_posts_sampled: 0,
    profile_url: 'https://www.instagram.com/testartist3',
    recent_posts: [],
  };

  upsertDailySnapshot({
    accountId: 'ig-idem-acc3',
    platformKey: 'instagram',
    basePlatform: 'instagram',
    snapshotDate: '2026-06-09',
    scrapedAt: '2026-06-09T12:00:00.000Z',
    snapshot: { ...snap, followers: 45000, scraped_at: '2026-06-09T12:00:00.000Z' },
  });

  upsertDailySnapshot({
    accountId: 'ig-idem-acc3',
    platformKey: 'instagram',
    basePlatform: 'instagram',
    snapshotDate: '2026-06-10',
    scrapedAt: '2026-06-10T12:00:00.000Z',
    snapshot: { ...snap, followers: 45230, scraped_at: '2026-06-10T12:00:00.000Z' },
  });

  const db = getDb();
  const { n } = db.prepare(
    "SELECT COUNT(*) AS n FROM daily_snapshots WHERE account_id = ? AND platform_key = 'instagram'"
  ).get('ig-idem-acc3');

  assert.equal(n, 2, 'different snapshot_dates must each have their own row — no over-dedup');
});
