'use strict';

// TW-IDEM-1 (DB layer) — PARITY-CRITERIA.md §5, TW-IDEM-1
//
// Verifies that calling the Twitch write layer twice with identical connector
// output produces:
//   • daily_snapshots:    DO UPDATE on second call — exactly 1 row per
//                         (account_id, platform_key, snapshot_date)
//   • posts:              DO UPDATE on second call — no duplicate rows per
//                         (account_id, platform_key, external_post_id);
//                         both VODs (type:'video') and clips (type:'clip')
//   • post_metric_points: DO NOTHING on second call — no duplicate rows per
//                         (post_id, captured_at)
//
// This covers the gap left by the envelope-level TW-IDEM-1 check in
// connector-twitch.test.js (line 198), which only asserts that the scraper
// produces the same output on two calls but does not exercise the DB/write-model
// layer.  The PARITY-CRITERIA criterion reads:
//   "snapshot DO UPDATE/day; posts DO UPDATE on stable VOD id / clip slug"
//
// ALL tests are OFFLINE — fixture JSON only; NO live network/platform calls.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const FIXTURES = path.join(__dirname, 'fixtures', 'twitch');
const FX_VIDEOS = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'videos.json'), 'utf8'));
const FX_CLIPS = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'clips.json'), 'utf8'));
const FX_FOLLOWERS = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'followers-raw.json'), 'utf8'));

// ─────────────────────────────────────────────────────────────────────────────
// Bootstrap isolated SQLite DB (same pattern as connector-tiktok-idem-db.test.js)
// ─────────────────────────────────────────────────────────────────────────────
const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'tw-idem-db-'));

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
// Build a synthetic scraper result from the Twitch fixtures, mirroring what
// src/scrapers/twitch.js returns from Helix data.
// ─────────────────────────────────────────────────────────────────────────────
function buildTwitchResult() {
  const followerTotal = FX_FOLLOWERS.total; // 48302

  const vodPosts = FX_VIDEOS.map((v) => ({
    id: String(v.id),
    caption: v.title || '',
    date: v.createdAt || '',
    type: 'video',
    likes: 0,
    comments: 0,
    views: typeof v.viewCount === 'number' ? v.viewCount : 0,
    url: v.url || '',
    cover: v.thumbnailUrl || '',
  }));

  const clipPosts = FX_CLIPS.map((c) => ({
    id: String(c.id),
    caption: c.title || '',
    date: c.createdAt || '',
    type: 'clip',
    likes: 0,
    comments: 0,
    views: typeof c.viewCount === 'number' ? c.viewCount : 0,
    url: c.url || '',
    cover: c.thumbnailUrl || '',
  }));

  return {
    platform: 'Twitch',
    username: 'TestStreamer',
    avatar: 'https://example.com/avatar.jpg',
    followers: followerTotal,
    followers_source: 'exact',
    viewers: null,
    is_live: false,
    profile_url: 'https://www.twitch.tv/teststreamer',
    recent_posts: [...vodPosts, ...clipPosts],
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// TW-IDEM-1 (DB): daily_snapshots DO UPDATE — second upsert must not add a row
// ─────────────────────────────────────────────────────────────────────────────
test('TW-IDEM-1 (DB): upsertDailySnapshot twice same day → daily_snapshots DO UPDATE (1 row)', () => {
  freshDb();
  upsertAccount({ id: 'acc-tw-idem-1', name: 'Twitch Idem DB Test 1' });

  const result = buildTwitchResult();
  assert.ok(result.followers > 0, 'fixture must produce a non-zero follower count');

  const SCRAPED_AT = '2026-06-11T10:00:00.000Z';
  const SNAPSHOT_DATE = '2026-06-11';

  // First upsert — inserts the row.
  upsertDailySnapshot({
    accountId: 'acc-tw-idem-1',
    platformKey: 'twitch',
    basePlatform: 'twitch',
    snapshotDate: SNAPSHOT_DATE,
    scrapedAt: SCRAPED_AT,
    snapshot: result,
  });

  const after1 = getDb()
    .prepare('SELECT COUNT(*) AS n FROM daily_snapshots WHERE account_id = ?')
    .get('acc-tw-idem-1');
  assert.equal(after1.n, 1,
    `after first upsert: expected 1 daily_snapshot row, got ${after1.n}`);

  // Second upsert with IDENTICAL date and account — must DO UPDATE, not INSERT.
  upsertDailySnapshot({
    accountId: 'acc-tw-idem-1',
    platformKey: 'twitch',
    basePlatform: 'twitch',
    snapshotDate: SNAPSHOT_DATE,
    scrapedAt: SCRAPED_AT,
    snapshot: result,
  });

  const after2 = getDb()
    .prepare('SELECT COUNT(*) AS n FROM daily_snapshots WHERE account_id = ?')
    .get('acc-tw-idem-1');
  assert.equal(after2.n, 1,
    `after second upsert same day: daily_snapshots must still have exactly 1 row; got ${after2.n} — DO UPDATE must fire`);
});

// ─────────────────────────────────────────────────────────────────────────────
// TW-IDEM-1 (DB): snapshot DO UPDATE on DIFFERENT days — two distinct rows
// ─────────────────────────────────────────────────────────────────────────────
test('TW-IDEM-1 (DB): upsertDailySnapshot on different days → 2 distinct rows in daily_snapshots', () => {
  freshDb();
  upsertAccount({ id: 'acc-tw-idem-1b', name: 'Twitch Idem DB Test 1b' });

  const result = buildTwitchResult();

  upsertDailySnapshot({
    accountId: 'acc-tw-idem-1b',
    platformKey: 'twitch',
    basePlatform: 'twitch',
    snapshotDate: '2026-06-10',
    scrapedAt: '2026-06-10T10:00:00.000Z',
    snapshot: result,
  });

  upsertDailySnapshot({
    accountId: 'acc-tw-idem-1b',
    platformKey: 'twitch',
    basePlatform: 'twitch',
    snapshotDate: '2026-06-11',
    scrapedAt: '2026-06-11T10:00:00.000Z',
    snapshot: result,
  });

  const count = getDb()
    .prepare('SELECT COUNT(*) AS n FROM daily_snapshots WHERE account_id = ?')
    .get('acc-tw-idem-1b');
  assert.equal(count.n, 2,
    `different snapshot_date values must produce 2 distinct rows; got ${count.n}`);
});

// ─────────────────────────────────────────────────────────────────────────────
// TW-IDEM-1 (DB): posts DO UPDATE — second mirrorPosts must not duplicate rows
// Tests both VOD ids (type:'video') and clip ids (type:'clip') independently.
// ─────────────────────────────────────────────────────────────────────────────
test('TW-IDEM-1 (DB): mirrorPosts twice → posts table has no duplicate rows (DO UPDATE on stable VOD id / clip slug)', () => {
  freshDb();
  upsertAccount({ id: 'acc-tw-idem-2', name: 'Twitch Idem DB Test 2' });

  const result = buildTwitchResult();
  assert.ok(result.recent_posts.length > 0, 'fixture must produce at least one post');

  const CAPTURED_AT = '2026-06-11T10:00:00.000Z';

  // First mirror — inserts post rows.
  mirrorPosts('acc-tw-idem-2', 'twitch', result.recent_posts, { contextScrapedAt: CAPTURED_AT });

  const after1 = getDb()
    .prepare('SELECT COUNT(*) AS n FROM posts WHERE account_id = ?')
    .get('acc-tw-idem-2');
  assert.equal(after1.n, result.recent_posts.length,
    `after first mirror: expected ${result.recent_posts.length} post rows, got ${after1.n}`);

  // Verify we have both VODs and clips.
  const vodCount = getDb()
    .prepare("SELECT COUNT(*) AS n FROM posts WHERE account_id = ? AND post_type = 'video'")
    .get('acc-tw-idem-2');
  const clipCount = getDb()
    .prepare("SELECT COUNT(*) AS n FROM posts WHERE account_id = ? AND post_type = 'clip'")
    .get('acc-tw-idem-2');
  assert.equal(vodCount.n, FX_VIDEOS.length,
    `expected ${FX_VIDEOS.length} VOD post rows (type='video'), got ${vodCount.n}`);
  assert.equal(clipCount.n, FX_CLIPS.length,
    `expected ${FX_CLIPS.length} clip post rows (type='clip'), got ${clipCount.n}`);

  // Second mirror — identical posts + same captured_at → DO UPDATE on posts.
  mirrorPosts('acc-tw-idem-2', 'twitch', result.recent_posts, { contextScrapedAt: CAPTURED_AT });

  const after2 = getDb()
    .prepare('SELECT COUNT(*) AS n FROM posts WHERE account_id = ?')
    .get('acc-tw-idem-2');
  assert.equal(after2.n, result.recent_posts.length,
    `after second mirror: posts must not duplicate; expected ${result.recent_posts.length} rows, got ${after2.n} — DO UPDATE must fire on stable VOD id / clip id`);
});

// ─────────────────────────────────────────────────────────────────────────────
// TW-IDEM-1 (DB): post_metric_points DO NOTHING — second mirrorPosts must not
// append duplicate metric point rows when contextScrapedAt is identical.
// ─────────────────────────────────────────────────────────────────────────────
test('TW-IDEM-1 (DB): mirrorPosts twice with same contextScrapedAt → post_metric_points DO NOTHING', () => {
  freshDb();
  upsertAccount({ id: 'acc-tw-idem-3', name: 'Twitch Idem DB Test 3' });

  const result = buildTwitchResult();
  assert.ok(result.recent_posts.length > 0, 'fixture must produce at least one post');

  const CAPTURED_AT = '2026-06-11T10:00:00.000Z';

  // First mirror — inserts post rows + metric point rows.
  mirrorPosts('acc-tw-idem-3', 'twitch', result.recent_posts, { contextScrapedAt: CAPTURED_AT });

  const after1 = getDb()
    .prepare(`
      SELECT COUNT(*) AS n FROM post_metric_points
      WHERE post_id IN (SELECT id FROM posts WHERE account_id = ?)
    `)
    .get('acc-tw-idem-3');
  assert.equal(after1.n, result.recent_posts.length,
    `after first mirror: expected ${result.recent_posts.length} metric point rows, got ${after1.n}`);

  // Second mirror — IDENTICAL posts + SAME contextScrapedAt → DO NOTHING on metric points.
  mirrorPosts('acc-tw-idem-3', 'twitch', result.recent_posts, { contextScrapedAt: CAPTURED_AT });

  const after2 = getDb()
    .prepare(`
      SELECT COUNT(*) AS n FROM post_metric_points
      WHERE post_id IN (SELECT id FROM posts WHERE account_id = ?)
    `)
    .get('acc-tw-idem-3');
  assert.equal(after2.n, result.recent_posts.length,
    `after second mirror (same capturedAt): metric point count must NOT grow; expected ${result.recent_posts.length}, got ${after2.n} — DO NOTHING must fire`);
});

// ─────────────────────────────────────────────────────────────────────────────
// TW-IDEM-1 (DB): post_metric_points grows on NEW captured_at — each re-poll
// on a different day appends a new metric point row per post.
// ─────────────────────────────────────────────────────────────────────────────
test('TW-IDEM-1 (DB): mirrorPosts with different contextScrapedAt → new metric point rows (DO NOTHING only for same captured_at)', () => {
  freshDb();
  upsertAccount({ id: 'acc-tw-idem-4', name: 'Twitch Idem DB Test 4' });

  const result = buildTwitchResult();
  assert.ok(result.recent_posts.length > 0, 'fixture must produce at least one post');

  const CAPTURED_AT_1 = '2026-06-10T10:00:00.000Z';
  const CAPTURED_AT_2 = '2026-06-11T10:00:00.000Z';

  mirrorPosts('acc-tw-idem-4', 'twitch', result.recent_posts, { contextScrapedAt: CAPTURED_AT_1 });
  mirrorPosts('acc-tw-idem-4', 'twitch', result.recent_posts, { contextScrapedAt: CAPTURED_AT_2 });

  const mpCount = getDb()
    .prepare(`
      SELECT COUNT(*) AS n FROM post_metric_points
      WHERE post_id IN (SELECT id FROM posts WHERE account_id = ?)
    `)
    .get('acc-tw-idem-4');
  // Each of the N posts should have 2 metric point rows (one per distinct captured_at).
  const expectedMp = result.recent_posts.length * 2;
  assert.equal(mpCount.n, expectedMp,
    `with 2 distinct captured_at values: expected ${expectedMp} metric point rows (${result.recent_posts.length} posts × 2 days), got ${mpCount.n}`);

  // But posts table itself must still have only N rows (DO UPDATE, no dups).
  const postCount = getDb()
    .prepare('SELECT COUNT(*) AS n FROM posts WHERE account_id = ?')
    .get('acc-tw-idem-4');
  assert.equal(postCount.n, result.recent_posts.length,
    `posts table must still have ${result.recent_posts.length} rows after two mirrors; got ${postCount.n}`);
});
