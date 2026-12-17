'use strict';

// BS-IDEM-1 (DB layer) — PARITY-CRITERIA.md §6, BS-IDEM-1 + TRACK-B §8 shared criterion 6
//
// Verifies that calling the Bluesky write layer twice with identical connector
// output produces:
//   • daily_snapshots:    DO UPDATE on second call — exactly 1 row per
//                         (account_id, platform_key, snapshot_date)
//   • posts:              DO UPDATE on second call — no duplicate rows per
//                         (account_id, platform_key, external_post_id);
//                         keyed on stable AT-URI
//   • post_metric_points: DO NOTHING on second call — no duplicate rows per
//                         (post_id, captured_at)
//
// This covers the SHARED-6 gap: the existing BS-IDEM-1 test in connector-bluesky.test.js
// (lines 125-140) asserts only that two consecutive scrape() calls return identical
// envelopes, but never exercises the DB/write-model layer.
//
// TRACK-B §8 shared criterion 6:
//   "running the same fixture twice produces no duplicate rows
//    (snapshots DO UPDATE same-day; metric points DO NOTHING; comments DO NOTHING)"
//
// Note from TRACK-B §4.6 / PARITY-CRITERIA §6 / INDEX.md WU-B8:
//   post_metric_points = DO NOTHING (reconciled with bluesky.md:112; same mirrorPosts path
//   as IG/TT/FB/YT, so the generic DO NOTHING applies, overriding the stale DO UPDATE SET
//   that bluesky.md:112 listed for legacy Apify).
//
// ALL tests are OFFLINE — fixture JSON only; NO live network/platform calls.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const FIXTURES = path.join(__dirname, 'fixtures', 'bluesky');
const FX_PROFILE = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'profile.json'), 'utf8'));
const FX_FEED = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'feed.json'), 'utf8'));

// ─────────────────────────────────────────────────────────────────────────────
// Bootstrap isolated SQLite DB (same pattern as connector-twitch-idem-db.test.js)
// ─────────────────────────────────────────────────────────────────────────────
const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-idem-db-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const { upsertDailySnapshot } = require('../electron/v2/write-models/snapshots');
const { mirrorPosts } = require('../electron/v2/ingest/posts-mirror');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  return bootstrap(path.join(TEST_BASE, `test-${_counter}.sqlite`));
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

// ─────────────────────────────────────────────────────────────────────────────
// Build a synthetic scraper result from the Bluesky fixtures, mirroring what
// src/scrapers/bluesky.js returns from AppView data.
// ─────────────────────────────────────────────────────────────────────────────
function buildBlueskyResult() {
  const feedPosts = (FX_FEED.feed || []).map((item) => {
    const post = item.post || item;
    return {
      id: post.uri || '',
      caption: (post.record && post.record.text ? post.record.text : '').substring(0, 200),
      date: (post.record && post.record.createdAt) || post.createdAt || '',
      likes: typeof post.likeCount === 'number' ? post.likeCount : 0,
      comments: typeof post.replyCount === 'number' ? post.replyCount : 0,
      views: 0,   // Bluesky has no view metric
      shares: typeof post.repostCount === 'number' ? post.repostCount : 0,
      saves: 0,
      quote_count: typeof post.quoteCount === 'number' ? post.quoteCount : 0,
      url: '',
      top_comments: [],
    };
  });

  return {
    platform: 'Bluesky',
    followers: FX_PROFILE.followersCount,
    followers_source: 'exact',
    following: FX_PROFILE.followsCount,
    total_posts: FX_PROFILE.postsCount,
    avg_likes_recent: feedPosts.length > 0
      ? feedPosts.reduce((s, p) => s + p.likes, 0) / feedPosts.length : 0,
    avg_comments_recent: feedPosts.length > 0
      ? feedPosts.reduce((s, p) => s + p.comments, 0) / feedPosts.length : 0,
    avg_views_recent: 0,
    recent_posts_sampled: feedPosts.length,
    profile_url: `https://bsky.app/profile/${FX_PROFILE.handle}`,
    recent_posts: feedPosts,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// BS-IDEM-1 (DB): daily_snapshots DO UPDATE — second upsert must not add a row
// ─────────────────────────────────────────────────────────────────────────────
test('BS-IDEM-1 (DB): upsertDailySnapshot twice same day → daily_snapshots DO UPDATE (1 row)', () => {
  freshDb();
  upsertAccount({ id: 'acc-bs-idem-1', name: 'Bluesky Idem DB Test 1' });

  const result = buildBlueskyResult();
  assert.ok(result.followers > 0, 'fixture must produce a non-zero follower count');

  const SCRAPED_AT = '2026-06-11T10:00:00.000Z';
  const SNAPSHOT_DATE = '2026-06-11';

  // First upsert — inserts the row.
  upsertDailySnapshot({
    accountId: 'acc-bs-idem-1',
    platformKey: 'bluesky',
    basePlatform: 'bluesky',
    snapshotDate: SNAPSHOT_DATE,
    scrapedAt: SCRAPED_AT,
    snapshot: result,
  });

  const after1 = getDb()
    .prepare('SELECT COUNT(*) AS n FROM daily_snapshots WHERE account_id = ?')
    .get('acc-bs-idem-1');
  assert.equal(after1.n, 1,
    `after first upsert: expected 1 daily_snapshot row, got ${after1.n}`);

  // Second upsert with IDENTICAL date and account — must DO UPDATE, not INSERT.
  upsertDailySnapshot({
    accountId: 'acc-bs-idem-1',
    platformKey: 'bluesky',
    basePlatform: 'bluesky',
    snapshotDate: SNAPSHOT_DATE,
    scrapedAt: SCRAPED_AT,
    snapshot: result,
  });

  const after2 = getDb()
    .prepare('SELECT COUNT(*) AS n FROM daily_snapshots WHERE account_id = ?')
    .get('acc-bs-idem-1');
  assert.equal(after2.n, 1,
    `after second upsert same day: daily_snapshots must still have exactly 1 row; got ${after2.n} — DO UPDATE must fire`);
});

// ─────────────────────────────────────────────────────────────────────────────
// BS-IDEM-1 (DB): snapshot DO UPDATE on DIFFERENT days — two distinct rows
// ─────────────────────────────────────────────────────────────────────────────
test('BS-IDEM-1 (DB): upsertDailySnapshot on different days → 2 distinct rows in daily_snapshots', () => {
  freshDb();
  upsertAccount({ id: 'acc-bs-idem-1b', name: 'Bluesky Idem DB Test 1b' });

  const result = buildBlueskyResult();

  upsertDailySnapshot({
    accountId: 'acc-bs-idem-1b',
    platformKey: 'bluesky',
    basePlatform: 'bluesky',
    snapshotDate: '2026-06-10',
    scrapedAt: '2026-06-10T10:00:00.000Z',
    snapshot: result,
  });

  upsertDailySnapshot({
    accountId: 'acc-bs-idem-1b',
    platformKey: 'bluesky',
    basePlatform: 'bluesky',
    snapshotDate: '2026-06-11',
    scrapedAt: '2026-06-11T10:00:00.000Z',
    snapshot: result,
  });

  const count = getDb()
    .prepare('SELECT COUNT(*) AS n FROM daily_snapshots WHERE account_id = ?')
    .get('acc-bs-idem-1b');
  assert.equal(count.n, 2,
    `different snapshot_date values must produce 2 distinct rows; got ${count.n}`);
});

// ─────────────────────────────────────────────────────────────────────────────
// BS-IDEM-1 (DB): posts DO UPDATE — second mirrorPosts must not duplicate rows
// Bluesky posts are keyed on stable AT-URIs (unique per post on the protocol).
// ─────────────────────────────────────────────────────────────────────────────
test('BS-IDEM-1 (DB): mirrorPosts twice → posts table has no duplicate rows (DO UPDATE on stable AT-URI)', () => {
  freshDb();
  upsertAccount({ id: 'acc-bs-idem-2', name: 'Bluesky Idem DB Test 2' });

  const result = buildBlueskyResult();
  assert.ok(result.recent_posts.length > 0, 'fixture must produce at least one post');

  const CAPTURED_AT = '2026-06-11T10:00:00.000Z';

  // First mirror — inserts post rows.
  mirrorPosts('acc-bs-idem-2', 'bluesky', result.recent_posts, { contextScrapedAt: CAPTURED_AT });

  const after1 = getDb()
    .prepare('SELECT COUNT(*) AS n FROM posts WHERE account_id = ?')
    .get('acc-bs-idem-2');
  assert.equal(after1.n, result.recent_posts.length,
    `after first mirror: expected ${result.recent_posts.length} post rows, got ${after1.n}`);

  // Second mirror — identical posts + same captured_at → DO UPDATE on posts.
  mirrorPosts('acc-bs-idem-2', 'bluesky', result.recent_posts, { contextScrapedAt: CAPTURED_AT });

  const after2 = getDb()
    .prepare('SELECT COUNT(*) AS n FROM posts WHERE account_id = ?')
    .get('acc-bs-idem-2');
  assert.equal(after2.n, result.recent_posts.length,
    `after second mirror: posts must not duplicate; expected ${result.recent_posts.length} rows, got ${after2.n} — DO UPDATE must fire on stable AT-URI`);
});

// ─────────────────────────────────────────────────────────────────────────────
// BS-IDEM-1 (DB): post_metric_points DO NOTHING — second mirrorPosts must not
// append duplicate metric point rows when contextScrapedAt is identical.
//
// Per TRACK-B §4.6 reconciliation: Bluesky uses the generic DO NOTHING rule
// (same as IG/TT/FB/YT via mirrorPosts→upsertMetricPoint ON CONFLICT DO NOTHING),
// overriding the stale "DO UPDATE SET" in bluesky.md:112 which was written for
// the legacy Apify scraper and was never the correct semantics for this path.
// ─────────────────────────────────────────────────────────────────────────────
test('BS-IDEM-1 (DB): mirrorPosts twice with same contextScrapedAt → post_metric_points DO NOTHING', () => {
  freshDb();
  upsertAccount({ id: 'acc-bs-idem-3', name: 'Bluesky Idem DB Test 3' });

  const result = buildBlueskyResult();
  assert.ok(result.recent_posts.length > 0, 'fixture must produce at least one post');

  const CAPTURED_AT = '2026-06-11T10:00:00.000Z';

  // First mirror — inserts post rows + metric point rows.
  mirrorPosts('acc-bs-idem-3', 'bluesky', result.recent_posts, { contextScrapedAt: CAPTURED_AT });

  const after1 = getDb()
    .prepare(`
      SELECT COUNT(*) AS n FROM post_metric_points
      WHERE post_id IN (SELECT id FROM posts WHERE account_id = ?)
    `)
    .get('acc-bs-idem-3');
  assert.equal(after1.n, result.recent_posts.length,
    `after first mirror: expected ${result.recent_posts.length} metric point rows, got ${after1.n}`);

  // Second mirror — IDENTICAL posts + SAME contextScrapedAt → DO NOTHING on metric points.
  mirrorPosts('acc-bs-idem-3', 'bluesky', result.recent_posts, { contextScrapedAt: CAPTURED_AT });

  const after2 = getDb()
    .prepare(`
      SELECT COUNT(*) AS n FROM post_metric_points
      WHERE post_id IN (SELECT id FROM posts WHERE account_id = ?)
    `)
    .get('acc-bs-idem-3');
  assert.equal(after2.n, result.recent_posts.length,
    `after second mirror (same capturedAt): metric point count must NOT grow; expected ${result.recent_posts.length}, got ${after2.n} — DO NOTHING must fire`);
});

// ─────────────────────────────────────────────────────────────────────────────
// BS-IDEM-1 (DB): post_metric_points grows on NEW captured_at — each re-poll
// on a different day appends a new metric point row per post.
// ─────────────────────────────────────────────────────────────────────────────
test('BS-IDEM-1 (DB): mirrorPosts with different contextScrapedAt → new metric point rows (DO NOTHING only for same captured_at)', () => {
  freshDb();
  upsertAccount({ id: 'acc-bs-idem-4', name: 'Bluesky Idem DB Test 4' });

  const result = buildBlueskyResult();
  assert.ok(result.recent_posts.length > 0, 'fixture must produce at least one post');

  const CAPTURED_AT_1 = '2026-06-10T10:00:00.000Z';
  const CAPTURED_AT_2 = '2026-06-11T10:00:00.000Z';

  mirrorPosts('acc-bs-idem-4', 'bluesky', result.recent_posts, { contextScrapedAt: CAPTURED_AT_1 });
  mirrorPosts('acc-bs-idem-4', 'bluesky', result.recent_posts, { contextScrapedAt: CAPTURED_AT_2 });

  const mpCount = getDb()
    .prepare(`
      SELECT COUNT(*) AS n FROM post_metric_points
      WHERE post_id IN (SELECT id FROM posts WHERE account_id = ?)
    `)
    .get('acc-bs-idem-4');
  // Different captured_at values → two metric points per post (not DO NOTHING).
  assert.equal(mpCount.n, result.recent_posts.length * 2,
    `two different capturedAt values should yield ${result.recent_posts.length * 2} metric points; got ${mpCount.n}`);
});
