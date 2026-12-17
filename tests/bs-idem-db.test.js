'use strict';

// BS-IDEM-1 (DB-level) — verifies the two storage contracts the PARITY-CRITERIA
// criterion requires:
//   1. posts keyed on stable AT-URI with ON CONFLICT(account_id, platform_key,
//      external_post_id) DO UPDATE — two upserts of the same AT-URI must leave
//      exactly ONE posts row, updated in place.
//   2. post_metric_points keyed on (post_id, captured_at) DO NOTHING — a re-run
//      with the same capturedAt must not add a second metric-point row.
//
// connector-bluesky.test.js lines 125-140 cover envelope-level idempotency only.
// This file closes the DB write-model gap.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-idem-db-'));

// Stub electron before any v2 module is required.
require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

// Suppress electron-log (used by mirror.js; not required here but guards against
// transitive pulls).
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
const { upsertPost, upsertMetricPoint } = require('../electron/v2/write-models/posts');
const { upsertDailySnapshot } = require('../electron/v2/write-models/snapshots');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  return bootstrap(path.join(TEST_BASE, `bs-idem-${_counter}.sqlite`));
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

// ─────────────────────────────────────────────────────────────────────────────
// BS-IDEM-1 / posts: two upsertPost calls with the SAME AT-URI (external_post_id)
// must leave exactly ONE posts row (DO UPDATE, not a duplicate insert).
// ─────────────────────────────────────────────────────────────────────────────
test('BS-IDEM-1 posts: two upserts of the same AT-URI produce exactly 1 posts row', () => {
  freshDb();
  upsertAccount({ id: 'bs-idem-acc1', name: 'Bluesky Artist 1' });

  // Stable AT Protocol URI — this is the key bluesky.md says must be used as
  // external_post_id.
  const AT_URI = 'at://did:plc:testbluesky123/app.bsky.feed.post/3kzabcdef001';

  const post1 = {
    id: AT_URI,
    caption: 'First capture of this post',
    date: '2026-06-10T10:00:00.000Z',
    likes: 120,
    comments: 8,
    views: 0,
    shares: 15,
    saves: 0,
    url: 'https://bsky.app/profile/testartist/post/3kzabcdef001',
  };

  const post2 = {
    ...post1,
    caption: 'Updated caption (same AT-URI, second scrape)',
    likes: 145,
    comments: 12,
  };

  upsertPost({
    accountId: 'bs-idem-acc1',
    platformKey: 'bluesky',
    basePlatform: 'bluesky',
    post: post1,
    indexedAt: '2026-06-10T10:00:00.000Z',
  });

  upsertPost({
    accountId: 'bs-idem-acc1',
    platformKey: 'bluesky',
    basePlatform: 'bluesky',
    post: post2,
    indexedAt: '2026-06-10T10:00:00.000Z',
  });

  const db = getDb();
  const rows = db.prepare(
    "SELECT * FROM posts WHERE account_id = ? AND platform_key = 'bluesky'"
  ).all('bs-idem-acc1');

  assert.equal(rows.length, 1, 'BS-IDEM-1: two upserts of the same AT-URI must produce exactly 1 posts row');
  assert.equal(rows[0].external_post_id, AT_URI, 'external_post_id must be the AT-URI');
});

// ─────────────────────────────────────────────────────────────────────────────
// BS-IDEM-1 / posts DO UPDATE: the surviving row reflects updated fields from
// the second upsert (caption, payload), confirming DO UPDATE (not DO NOTHING).
// ─────────────────────────────────────────────────────────────────────────────
test('BS-IDEM-1 posts DO UPDATE: second upsert overwrites caption in the surviving row', () => {
  freshDb();
  upsertAccount({ id: 'bs-idem-acc2', name: 'Bluesky Artist 2' });

  const AT_URI = 'at://did:plc:testbluesky456/app.bsky.feed.post/3kzabcdef002';

  upsertPost({
    accountId: 'bs-idem-acc2',
    platformKey: 'bluesky',
    basePlatform: 'bluesky',
    post: { id: AT_URI, caption: 'Original caption', date: '2026-06-10T09:00:00.000Z', likes: 50, comments: 3, views: 0, shares: 5, saves: 0 },
    indexedAt: '2026-06-10T09:00:00.000Z',
  });

  upsertPost({
    accountId: 'bs-idem-acc2',
    platformKey: 'bluesky',
    basePlatform: 'bluesky',
    post: { id: AT_URI, caption: 'Updated caption on re-scrape', date: '2026-06-10T09:00:00.000Z', likes: 75, comments: 7, views: 0, shares: 9, saves: 0 },
    indexedAt: '2026-06-10T09:00:00.000Z',
  });

  const db = getDb();
  const rows = db.prepare(
    "SELECT caption FROM posts WHERE account_id = ? AND platform_key = 'bluesky'"
  ).all('bs-idem-acc2');

  assert.equal(rows.length, 1, 'must still be exactly 1 row after second upsert');
  assert.equal(rows[0].caption, 'Updated caption on re-scrape', 'DO UPDATE must have applied — caption must be from the second upsert');
});

// ─────────────────────────────────────────────────────────────────────────────
// BS-IDEM-1 / post_metric_points: same (post_id, captured_at) DO NOTHING —
// a re-run with identical capturedAt must NOT add a second metric-point row.
// ─────────────────────────────────────────────────────────────────────────────
test('BS-IDEM-1 metric-points DO NOTHING: same capturedAt produces exactly 1 metric-point row', () => {
  freshDb();
  upsertAccount({ id: 'bs-idem-acc3', name: 'Bluesky Artist 3' });

  const AT_URI = 'at://did:plc:testbluesky789/app.bsky.feed.post/3kzabcdef003';
  const CAPTURED_AT = '2026-06-10T12:00:00.000Z';

  const postResult = upsertPost({
    accountId: 'bs-idem-acc3',
    platformKey: 'bluesky',
    basePlatform: 'bluesky',
    post: { id: AT_URI, caption: 'Test post', date: '2026-06-10T11:00:00.000Z', likes: 80, comments: 5, views: 0, shares: 10, saves: 0 },
    indexedAt: '2026-06-10T11:00:00.000Z',
  });

  assert.ok(postResult && postResult.id, 'upsertPost must return a row id');
  const postId = postResult.id;

  // First metric-point write
  upsertMetricPoint({
    postId,
    capturedAt: CAPTURED_AT,
    likes: 80,
    comments: 5,
    views: 0,
    shares: 10,
    saves: 0,
  });

  // Re-run with the SAME capturedAt (simulates re-scrape same timestamp) —
  // DO NOTHING means no second row appears.
  upsertMetricPoint({
    postId,
    capturedAt: CAPTURED_AT,
    likes: 95,   // updated metrics — but same timestamp, so DO NOTHING
    comments: 7,
    views: 0,
    shares: 12,
    saves: 0,
  });

  const db = getDb();
  const rows = db.prepare(
    'SELECT * FROM post_metric_points WHERE post_id = ? AND captured_at = ?'
  ).all(postId, CAPTURED_AT);

  assert.equal(rows.length, 1, 'BS-IDEM-1: same (post_id, captured_at) must produce exactly 1 metric-point row (DO NOTHING)');
  // DO NOTHING: the first write's values are preserved, NOT the second's
  assert.equal(rows[0].likes, 80, 'DO NOTHING: original likes value preserved, not overwritten');
});

// ─────────────────────────────────────────────────────────────────────────────
// BS-IDEM-1 / post_metric_points: different capturedAt values DO produce
// separate rows (guards against over-dedup collapsing historical metric points).
// ─────────────────────────────────────────────────────────────────────────────
test('BS-IDEM-1 metric-points: different capturedAt values each get their own metric-point row', () => {
  freshDb();
  upsertAccount({ id: 'bs-idem-acc4', name: 'Bluesky Artist 4' });

  const AT_URI = 'at://did:plc:testbluesky111/app.bsky.feed.post/3kzabcdef004';

  const postResult = upsertPost({
    accountId: 'bs-idem-acc4',
    platformKey: 'bluesky',
    basePlatform: 'bluesky',
    post: { id: AT_URI, caption: 'Multi-day post', date: '2026-06-09T10:00:00.000Z', likes: 60, comments: 4, views: 0, shares: 8, saves: 0 },
    indexedAt: '2026-06-09T10:00:00.000Z',
  });

  assert.ok(postResult && postResult.id, 'upsertPost must return a row id');
  const postId = postResult.id;

  upsertMetricPoint({ postId, capturedAt: '2026-06-09T12:00:00.000Z', likes: 60, comments: 4, views: 0, shares: 8, saves: 0 });
  upsertMetricPoint({ postId, capturedAt: '2026-06-10T12:00:00.000Z', likes: 75, comments: 6, views: 0, shares: 10, saves: 0 });

  const db = getDb();
  const rows = db.prepare('SELECT captured_at FROM post_metric_points WHERE post_id = ?').all(postId);

  assert.equal(rows.length, 2, 'different capturedAt values must each produce their own metric-point row');
});

// ─────────────────────────────────────────────────────────────────────────────
// BS-IDEM-1 / daily_snapshots: two upsertDailySnapshot calls on the same
// (account_id, platform_key='bluesky', snapshot_date) must leave exactly ONE row.
// ─────────────────────────────────────────────────────────────────────────────
test('BS-IDEM-1 snapshots: two same-day Bluesky upserts produce exactly 1 daily_snapshots row', () => {
  freshDb();
  upsertAccount({ id: 'bs-idem-acc5', name: 'Bluesky Artist 5' });

  const SNAPSHOT_DATE = '2026-06-10';

  const snapshot1 = {
    platform: 'Bluesky',
    followers: 3500,
    following: 850,
    total_posts: 245,
    avg_likes_recent: 87.3,
    avg_comments_recent: 8.0,
    avg_views_recent: 0,
    recent_posts_sampled: 3,
    profile_url: 'https://bsky.app/profile/testartist.bsky.social',
    recent_posts: [],
  };

  const snapshot2 = {
    ...snapshot1,
    followers: 3520,   // a few more followers by the afternoon
    avg_likes_recent: 89.1,
  };

  upsertDailySnapshot({
    accountId: 'bs-idem-acc5',
    platformKey: 'bluesky',
    basePlatform: 'bluesky',
    snapshotDate: SNAPSHOT_DATE,
    scrapedAt: '2026-06-10T10:00:00.000Z',
    snapshot: snapshot1,
  });

  upsertDailySnapshot({
    accountId: 'bs-idem-acc5',
    platformKey: 'bluesky',
    basePlatform: 'bluesky',
    snapshotDate: SNAPSHOT_DATE,
    scrapedAt: '2026-06-10T14:00:00.000Z',
    snapshot: snapshot2,
  });

  const db = getDb();
  const { n } = db.prepare(
    "SELECT COUNT(*) AS n FROM daily_snapshots WHERE account_id = ? AND platform_key = 'bluesky'"
  ).get('bs-idem-acc5');

  assert.equal(n, 1, 'BS-IDEM-1: two same-day Bluesky upserts must produce exactly 1 daily_snapshots row');
});

// ─────────────────────────────────────────────────────────────────────────────
// BS-IDEM-1 / daily_snapshots: the surviving row reflects the SECOND (later)
// run — DO UPDATE means the re-run overwrites scalar columns.
// ─────────────────────────────────────────────────────────────────────────────
test('BS-IDEM-1 snapshots: the surviving row has updated followers from the second upsert', () => {
  freshDb();
  upsertAccount({ id: 'bs-idem-acc6', name: 'Bluesky Artist 6' });

  const base = {
    platform: 'Bluesky',
    following: 850,
    total_posts: 245,
    avg_likes_recent: 87.3,
    avg_comments_recent: 8.0,
    avg_views_recent: 0,
    recent_posts_sampled: 0,
    profile_url: 'https://bsky.app/profile/testartist2.bsky.social',
    recent_posts: [],
  };

  upsertDailySnapshot({
    accountId: 'bs-idem-acc6',
    platformKey: 'bluesky',
    basePlatform: 'bluesky',
    snapshotDate: '2026-06-10',
    scrapedAt: '2026-06-10T09:00:00.000Z',
    snapshot: { ...base, followers: 3500 },
  });

  upsertDailySnapshot({
    accountId: 'bs-idem-acc6',
    platformKey: 'bluesky',
    basePlatform: 'bluesky',
    snapshotDate: '2026-06-10',
    scrapedAt: '2026-06-10T18:00:00.000Z',
    snapshot: { ...base, followers: 3540 },
  });

  const db = getDb();
  const rows = db.prepare(
    "SELECT followers, scraped_at FROM daily_snapshots WHERE account_id = ? AND platform_key = 'bluesky'"
  ).all('bs-idem-acc6');

  assert.equal(rows.length, 1, 'must still be exactly 1 row after second upsert');
  assert.equal(rows[0].followers, 3540, 'DO UPDATE must have applied — followers should be from the second run');
  assert.equal(rows[0].scraped_at, '2026-06-10T18:00:00.000Z', 'scraped_at must reflect the later run');
});
