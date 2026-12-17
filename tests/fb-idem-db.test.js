'use strict';

// SHARED-6 (FB) — TRACK-B §8 shared criterion 6, Facebook connector:
// "running the same fixture twice produces no duplicate rows
//  (snapshots DO UPDATE same-day; metric points DO NOTHING; comments DO NOTHING)."
//
// connector-facebook.test.js:FB-IDEM-2 covers ENVELOPE equality only (same
// scrape() output returned twice).  This file covers the DB-level semantics
// exercised by the pipeline:
//   scrape() → mirrorDailySnapshot → upsertDailySnapshot  (DO UPDATE)
//   scrape() → mirrorPosts → upsertMetricPoint             (DO NOTHING)
//
// We use upsertDailySnapshot / upsertMetricPoint directly (exactly as
// ig-idem-db.test.js does for Instagram) because mirrorDailySnapshot /
// mirrorPosts are thin error-catching wrappers around the same write-model
// calls; testing the write-model with Facebook-shaped data is the intended
// pattern (see ig-idem-db.test.js header comment).
//
// ALL tests are OFFLINE — no network calls, no live Meta client.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-idem-db-'));

// Stub electron before any v2 module is required.
require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

// Suppress electron-log (transitively used by mirror.js).
try {
  require.cache[require.resolve('electron-log')] = {
    id: require.resolve('electron-log'),
    filename: require.resolve('electron-log'),
    loaded: true,
    exports: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
  };
} catch (_) { /* electron-log not installed — fine */ }

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const { upsertDailySnapshot } = require('../electron/v2/write-models/snapshots');
const { upsertPost, upsertMetricPoint } = require('../electron/v2/write-models/posts');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  return bootstrap(path.join(TEST_BASE, `fb-idem-${_counter}.sqlite`));
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

// ─────────────────────────────────────────────────────────────────────────────
// FB-IDEM-1 (DB-level snapshots): two same-day upsertDailySnapshot calls with
// Facebook-shaped connector output → exactly ONE daily_snapshots row (DO UPDATE).
//
// The write-model uses ON CONFLICT(account_id, platform_key, snapshot_date)
// DO UPDATE — same calendar day must update in place, never append.
// ─────────────────────────────────────────────────────────────────────────────
test('FB-IDEM-1 (DB): two same-day Facebook upserts produce exactly 1 daily_snapshots row', () => {
  freshDb();
  upsertAccount({ id: 'fb-idem-acc1', name: 'Test FB Artist' });

  const SNAPSHOT_DATE = '2026-06-10';
  const SCRAPED_AT_1 = '2026-06-10T10:00:00.000Z';
  const SCRAPED_AT_2 = '2026-06-10T15:30:00.000Z';

  // Facebook-shaped snapshot (matches shape returned by src/scrapers/facebook.js:scrape).
  // followers_source: 'graph' is the mandatory FB connector stamp (FB-VAL-1 / §3.1).
  const snapshot1 = {
    platform: 'Facebook',
    followers: 32100,
    followers_source: 'graph',
    followers_displayed: null,
    following: null,
    total_posts: 412,
    avg_likes_recent: 323,
    avg_comments_recent: 15,
    avg_views_recent: 6200,
    recent_posts_sampled: 2,
    profile_url: 'https://www.facebook.com/testartist',
    recent_posts: [
      {
        id: '111222333444555_999888777666555',
        type: 'video',
        likes: 432,
        comments: 23,
        views: 12400,
        shares: 9,
        saves: 0,
      },
      {
        id: '111222333444555_888777666555444',
        type: 'post',
        likes: 215,
        comments: 8,
        views: 0,
        shares: 3,
        saves: 0,
      },
    ],
    scraped_at: SCRAPED_AT_1,
  };

  // Second run: same posts, slightly updated follower count (afternoon re-poll).
  const snapshot2 = {
    ...snapshot1,
    followers: 32110,
    avg_likes_recent: 330,
    scraped_at: SCRAPED_AT_2,
  };

  upsertDailySnapshot({
    accountId: 'fb-idem-acc1',
    platformKey: 'facebook',
    basePlatform: 'facebook',
    snapshotDate: SNAPSHOT_DATE,
    scrapedAt: SCRAPED_AT_1,
    snapshot: snapshot1,
  });

  upsertDailySnapshot({
    accountId: 'fb-idem-acc1',
    platformKey: 'facebook',
    basePlatform: 'facebook',
    snapshotDate: SNAPSHOT_DATE,
    scrapedAt: SCRAPED_AT_2,
    snapshot: snapshot2,
  });

  const db = getDb();
  const { n } = db.prepare(
    "SELECT COUNT(*) AS n FROM daily_snapshots WHERE account_id = ? AND platform_key = 'facebook'"
  ).get('fb-idem-acc1');

  assert.equal(n, 1,
    'FB-IDEM-1: two same-day Facebook upserts must produce exactly 1 daily_snapshots row (DO UPDATE)');
});

// ─────────────────────────────────────────────────────────────────────────────
// FB-IDEM-1 (DB): the surviving snapshot row reflects the SECOND (later) run —
// DO UPDATE means the re-poll overwrites scalar columns with the newer values.
// ─────────────────────────────────────────────────────────────────────────────
test('FB-IDEM-1 (DB): surviving row has followers + followers_source from the second run', () => {
  freshDb();
  upsertAccount({ id: 'fb-idem-acc2', name: 'Test FB Artist 2' });

  const SNAPSHOT_DATE = '2026-06-10';
  const SCRAPED_AT_1 = '2026-06-10T09:00:00.000Z';
  const SCRAPED_AT_2 = '2026-06-10T18:00:00.000Z';

  const base = {
    platform: 'Facebook',
    followers_source: 'graph',
    followers_displayed: null,
    following: null,
    total_posts: 412,
    avg_likes_recent: 300,
    avg_comments_recent: 12,
    avg_views_recent: 5000,
    recent_posts_sampled: 0,
    profile_url: 'https://www.facebook.com/testartist2',
    recent_posts: [],
  };

  upsertDailySnapshot({
    accountId: 'fb-idem-acc2',
    platformKey: 'facebook',
    basePlatform: 'facebook',
    snapshotDate: SNAPSHOT_DATE,
    scrapedAt: SCRAPED_AT_1,
    snapshot: { ...base, followers: 32000, scraped_at: SCRAPED_AT_1 },
  });

  upsertDailySnapshot({
    accountId: 'fb-idem-acc2',
    platformKey: 'facebook',
    basePlatform: 'facebook',
    snapshotDate: SNAPSHOT_DATE,
    scrapedAt: SCRAPED_AT_2,
    snapshot: { ...base, followers: 32110, scraped_at: SCRAPED_AT_2 },
  });

  const db = getDb();
  const rows = db.prepare(
    "SELECT followers, scraped_at FROM daily_snapshots WHERE account_id = ? AND platform_key = 'facebook'"
  ).all('fb-idem-acc2');

  assert.equal(rows.length, 1, 'must be exactly 1 row after the second upsert');
  assert.equal(rows[0].followers, 32110,
    'DO UPDATE must have applied — followers must be from the second run (32110)');
  assert.equal(rows[0].scraped_at, SCRAPED_AT_2,
    'scraped_at must reflect the later run');
});

// ─────────────────────────────────────────────────────────────────────────────
// followers_source='graph' survives through to the DB column (payload_json).
// This guards against the rank-4 stamp being lost in the upsert path.
// ─────────────────────────────────────────────────────────────────────────────
test('FB-IDEM-1 (DB): followers_source="graph" is preserved in payload_json after DO UPDATE', () => {
  freshDb();
  upsertAccount({ id: 'fb-idem-acc3', name: 'Test FB Artist 3' });

  const SNAPSHOT_DATE = '2026-06-10';
  const snapshot = {
    platform: 'Facebook',
    followers: 32100,
    followers_source: 'graph',
    followers_displayed: null,
    following: null,
    total_posts: 412,
    avg_likes_recent: 300,
    avg_comments_recent: 12,
    avg_views_recent: 5000,
    recent_posts_sampled: 0,
    profile_url: 'https://www.facebook.com/testartist3',
    recent_posts: [],
    scraped_at: '2026-06-10T12:00:00.000Z',
  };

  // First write.
  upsertDailySnapshot({
    accountId: 'fb-idem-acc3',
    platformKey: 'facebook',
    basePlatform: 'facebook',
    snapshotDate: SNAPSHOT_DATE,
    scrapedAt: '2026-06-10T12:00:00.000Z',
    snapshot,
  });

  // Second write (same day, same shape).
  upsertDailySnapshot({
    accountId: 'fb-idem-acc3',
    platformKey: 'facebook',
    basePlatform: 'facebook',
    snapshotDate: SNAPSHOT_DATE,
    scrapedAt: '2026-06-10T16:00:00.000Z',
    snapshot: { ...snapshot, followers: 32120, scraped_at: '2026-06-10T16:00:00.000Z' },
  });

  const db = getDb();
  const row = db.prepare(
    "SELECT payload_json FROM daily_snapshots WHERE account_id = ? AND platform_key = 'facebook'"
  ).get('fb-idem-acc3');

  assert.ok(row, 'row must exist after two upserts');
  const payload = JSON.parse(row.payload_json);
  assert.equal(payload.followers_source, 'graph',
    'followers_source must remain "graph" in payload_json after DO UPDATE (rank-4 stamp preserved)');
});

// ─────────────────────────────────────────────────────────────────────────────
// FB-IDEM-2 (DB): re-polling same Facebook posts twice with the same capturedAt
// must NOT append duplicate post_metric_points rows (DO NOTHING).
//
// The write-model uses ON CONFLICT(post_id, captured_at) DO NOTHING.
// This is the DB-level assertion for the pipeline:
//   scrape() → mirrorPosts → upsertMetricPoint  (DO NOTHING on same capturedAt)
// ─────────────────────────────────────────────────────────────────────────────
test('FB-IDEM-2 (DB): same Facebook post + same capturedAt produces exactly 1 metric-point row (DO NOTHING)', () => {
  freshDb();
  upsertAccount({ id: 'fb-idem-acc4', name: 'Test FB Artist 4' });

  // Facebook-shaped post with the Graph-API id format <pageId>_<postId>.
  const FB_POST_EXTERNAL_ID = '111222333444555_999888777666555';
  const CAPTURED_AT = '2026-06-10T10:00:00.000Z';

  const { id: postId } = upsertPost({
    accountId: 'fb-idem-acc4',
    platformKey: 'facebook',
    basePlatform: 'facebook',
    post: {
      id: FB_POST_EXTERNAL_ID,
      caption: 'New album out now! Stream everywhere.',
      type: 'video',
      likes: 432,
      comments: 23,
      views: 12400,
      shares: 9,
      saves: 0,
    },
    indexedAt: CAPTURED_AT,
  });

  assert.ok(postId, 'post row must be created');

  // First metric-point write (simulates first scrape).
  upsertMetricPoint({ postId, capturedAt: CAPTURED_AT, likes: 432, comments: 23, views: 12400, shares: 9 });
  // Second identical write (simulates re-poll on same day — same capturedAt).
  upsertMetricPoint({ postId, capturedAt: CAPTURED_AT, likes: 432, comments: 23, views: 12400, shares: 9 });

  const db = getDb();
  const { n } = db.prepare(
    'SELECT COUNT(*) AS n FROM post_metric_points WHERE post_id = ?'
  ).get(postId);

  assert.equal(n, 1,
    'FB-IDEM-2: two writes with the same (post_id, captured_at) must produce exactly 1 metric-point row (DO NOTHING)');
});

// ─────────────────────────────────────────────────────────────────────────────
// First value wins on DO NOTHING — re-poll does NOT overwrite the metric point.
// ─────────────────────────────────────────────────────────────────────────────
test('FB-IDEM-2 (DB): first metric-point value wins — re-poll with different values leaves first intact', () => {
  freshDb();
  upsertAccount({ id: 'fb-idem-acc5', name: 'Test FB Artist 5' });

  const FB_POST_EXTERNAL_ID = '111222333444555_888777666555444';
  const CAPTURED_AT = '2026-06-10T10:00:00.000Z';

  const { id: postId } = upsertPost({
    accountId: 'fb-idem-acc5',
    platformKey: 'facebook',
    basePlatform: 'facebook',
    post: { id: FB_POST_EXTERNAL_ID, caption: 'Studio session', type: 'post', likes: 215 },
    indexedAt: CAPTURED_AT,
  });

  upsertMetricPoint({ postId, capturedAt: CAPTURED_AT, likes: 215, comments: 8, views: 0 });
  // Simulate a re-run that accidentally provides different counts — DO NOTHING must ignore it.
  upsertMetricPoint({ postId, capturedAt: CAPTURED_AT, likes: 999, comments: 999, views: 999 });

  const db = getDb();
  const rows = db.prepare(
    'SELECT likes, comments, views FROM post_metric_points WHERE post_id = ?'
  ).all(postId);

  assert.equal(rows.length, 1, 'still exactly 1 metric-point row');
  assert.equal(rows[0].likes, 215, 'first value must win — likes must be 215, not 999');
  assert.equal(rows[0].comments, 8, 'first value must win — comments must be 8, not 999');
  assert.equal(rows[0].views, 0, 'first value must win — views must be 0, not 999');
});

// ─────────────────────────────────────────────────────────────────────────────
// Cross-day sanity: different capturedAt values DO produce multiple metric rows.
// (Guards against overly-aggressive dedup collapsing distinct metric points.)
// ─────────────────────────────────────────────────────────────────────────────
test('FB-IDEM-2 (DB): different capturedAt values each produce their own metric-point row', () => {
  freshDb();
  upsertAccount({ id: 'fb-idem-acc6', name: 'Test FB Artist 6' });

  const FB_POST_EXTERNAL_ID = '111222333444555_777666555444333';
  const CAPTURED_AT_1 = '2026-06-09T12:00:00.000Z';
  const CAPTURED_AT_2 = '2026-06-10T12:00:00.000Z';

  const { id: postId } = upsertPost({
    accountId: 'fb-idem-acc6',
    platformKey: 'facebook',
    basePlatform: 'facebook',
    post: { id: FB_POST_EXTERNAL_ID, caption: 'Cross-day post', type: 'post', likes: 100 },
    indexedAt: CAPTURED_AT_1,
  });

  upsertMetricPoint({ postId, capturedAt: CAPTURED_AT_1, likes: 100, comments: 5, views: 0 });
  upsertMetricPoint({ postId, capturedAt: CAPTURED_AT_2, likes: 120, comments: 7, views: 0 });

  const db = getDb();
  const { n } = db.prepare(
    'SELECT COUNT(*) AS n FROM post_metric_points WHERE post_id = ?'
  ).get(postId);

  assert.equal(n, 2,
    'different capturedAt values must each have their own metric-point row — no over-dedup');
});
