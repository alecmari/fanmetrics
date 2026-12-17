'use strict';

// SC-SHARED-5 (DB layer) — PARITY-CRITERIA.md §5, TRACK-B SHARED-5
//
// The existing connector-soundcloud-idem-db.test.js verifies the discography
// path (release_metric_points) at the DB layer.  The auditor gap (SHARED-5)
// flagged that the STANDARD SNAPSHOT MIRROR path:
//
//   normalizeResult → saveAnalyticsData
//     → mirrorDailySnapshot → upsertDailySnapshot → daily_snapshots
//     → mergePostsIntoIndex  → mirrorPosts
//         → upsertPost            → posts
//         → upsertMetricPoint     → post_metric_points
//
// has NO DB-backed test for SoundCloud.  Criterion 5 requires:
//   "daily_snapshots (+ posts/post_metric_points + discography for SC) write the
//    documented columns; assert against the parity ingest table"
//
// This file closes the snapshot/posts half of SHARED-5.  Three groups, all
// exercised against a real SQLite DB with platform_key='soundcloud':
//
//   Group 1 — daily_snapshots:
//     1a. upsertDailySnapshot twice same day → 1 row (DO UPDATE, no duplicate)
//     1b. upsertDailySnapshot on different days → 2 rows (distinct snapshots)
//     1c. columns written match parity contract (followers / total_posts / payload)
//
//   Group 2 — posts:
//     2a. mirrorPosts twice same capturedAt → post count unchanged (DO UPDATE)
//     2b. mirrorPosts on different capturedAt → still no post duplicates
//
//   Group 3 — post_metric_points:
//     3a. mirrorPosts twice same capturedAt → metric-point count unchanged (DO NOTHING)
//     3b. mirrorPosts on different capturedAt → new metric-point rows appended
//
// ALL tests are OFFLINE — synthetic fixture JSON only; no live network/platform
// calls.  The electron stub must be in place before any project module is loaded.

const test   = require('node:test');
const assert = require('node:assert/strict');
const fs     = require('fs');
const os     = require('os');
const path   = require('path');

// ─────────────────────────────────────────────────────────────────────────────
// Electron + electron-log stubs must be placed BEFORE any project module loads.
// ─────────────────────────────────────────────────────────────────────────────
const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-snap-db-'));

require.cache[require.resolve('electron')] = {
  id:       require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded:   true,
  exports:  { app: { getPath: () => TEST_BASE } },
};

try {
  require.cache[require.resolve('electron-log')] = {
    id:       require.resolve('electron-log'),
    filename: require.resolve('electron-log'),
    loaded:   true,
    exports:  { info: () => {}, warn: () => {}, error: () => {} },
  };
} catch (_) { /* not installed — fine */ }

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount }                   = require('../electron/v2/write-models/accounts');
const { upsertDailySnapshot }             = require('../electron/v2/write-models/snapshots');
const { mirrorPosts }                     = require('../electron/v2/ingest/posts-mirror');

// ─────────────────────────────────────────────────────────────────────────────
// Fresh isolated DB per test (same pattern as connector-bluesky-idem-db.test.js
// and connector-soundcloud-idem-db.test.js).
// ─────────────────────────────────────────────────────────────────────────────
let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  return bootstrap(path.join(TEST_BASE, `sc-snap-${_counter}.sqlite`));
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

// ─────────────────────────────────────────────────────────────────────────────
// Synthetic SoundCloud scraper result — matches the shape that saveAnalyticsData
// / mirrorDailySnapshot / mirrorPosts receive after normalizeResult runs.
// Two tracks: Hidden Gems (non-null plays) and Rustic Intro (non-null).
// A third track with null plays is intentionally excluded from recent_posts
// because the scraper only includes it in recent_posts when plays is non-null.
// ─────────────────────────────────────────────────────────────────────────────
function buildSoundcloudResult() {
  return {
    platform: 'SoundCloud',
    followers: 8,
    followers_source: 'exact',
    following: 5,
    total_posts: 59,
    avg_likes_recent: 4724,
    avg_comments_recent: 58.5,
    avg_views_recent: 148822,
    recent_posts_sampled: 2,
    profile_url: 'https://soundcloud.com/eliasthorne',
    recent_posts: [
      {
        id: '2321029664',
        caption: 'Hidden Gems',
        date: '2026-05-15T07:23:33Z',
        views: 249220,
        plays: 249220,
        likes: 8375,
        comments: 91,
        shares: 62,
        saves: null, // HARD-018: SoundCloud has no saves concept
        url: 'https://soundcloud.com/octobersveryown/national-treasures-1',
        top_comments: [],
      },
      {
        id: '2321029547',
        caption: 'Rustic Intro',
        date: '2026-05-15T07:23:24Z',
        views: 48424,
        plays: 48424,
        likes: 1073,
        comments: 26,
        shares: 6,
        saves: null, // HARD-018: SoundCloud has no saves concept
        url: 'https://soundcloud.com/octobersveryown/rusty-intro-1',
        top_comments: [],
      },
    ],
  };
}

// =============================================================================
// Group 1 — daily_snapshots
// =============================================================================

// 1a. Same snapshot_date twice → exactly 1 row (DO UPDATE, no duplicate).
test('SC-SHARED-5 (DB) 1a: upsertDailySnapshot twice same day → daily_snapshots DO UPDATE (1 row)', () => {
  freshDb();
  upsertAccount({ id: 'acc-sc-snap-1a', name: 'SoundCloud Snap Test 1a' });

  const result = buildSoundcloudResult();
  assert.equal(result.followers, 8, 'fixture must carry a non-zero follower count');

  const SNAPSHOT_DATE = '2026-06-11';
  const SCRAPED_AT    = '2026-06-11T10:00:00.000Z';

  // First upsert — inserts the row.
  upsertDailySnapshot({
    accountId:    'acc-sc-snap-1a',
    platformKey:  'soundcloud',
    basePlatform: 'soundcloud',
    snapshotDate: SNAPSHOT_DATE,
    scrapedAt:    SCRAPED_AT,
    snapshot:     result,
  });

  const after1 = getDb()
    .prepare('SELECT COUNT(*) AS n FROM daily_snapshots WHERE account_id = ?')
    .get('acc-sc-snap-1a');
  assert.equal(after1.n, 1,
    `after first upsert: expected 1 daily_snapshot row, got ${after1.n}`);

  // Second upsert with IDENTICAL date + account → DO UPDATE, not INSERT.
  upsertDailySnapshot({
    accountId:    'acc-sc-snap-1a',
    platformKey:  'soundcloud',
    basePlatform: 'soundcloud',
    snapshotDate: SNAPSHOT_DATE,
    scrapedAt:    SCRAPED_AT,
    snapshot:     result,
  });

  const after2 = getDb()
    .prepare('SELECT COUNT(*) AS n FROM daily_snapshots WHERE account_id = ?')
    .get('acc-sc-snap-1a');
  assert.equal(after2.n, 1,
    `after second upsert same day: daily_snapshots must still have exactly 1 row; ` +
    `got ${after2.n} — DO UPDATE must fire for platform_key='soundcloud'`);
});

// 1b. Different snapshot_date values → 2 distinct rows.
test('SC-SHARED-5 (DB) 1b: upsertDailySnapshot on different days → 2 distinct rows in daily_snapshots', () => {
  freshDb();
  upsertAccount({ id: 'acc-sc-snap-1b', name: 'SoundCloud Snap Test 1b' });

  const result = buildSoundcloudResult();

  upsertDailySnapshot({
    accountId:    'acc-sc-snap-1b',
    platformKey:  'soundcloud',
    basePlatform: 'soundcloud',
    snapshotDate: '2026-06-10',
    scrapedAt:    '2026-06-10T10:00:00.000Z',
    snapshot:     result,
  });
  upsertDailySnapshot({
    accountId:    'acc-sc-snap-1b',
    platformKey:  'soundcloud',
    basePlatform: 'soundcloud',
    snapshotDate: '2026-06-11',
    scrapedAt:    '2026-06-11T10:00:00.000Z',
    snapshot:     result,
  });

  const count = getDb()
    .prepare('SELECT COUNT(*) AS n FROM daily_snapshots WHERE account_id = ?')
    .get('acc-sc-snap-1b');
  assert.equal(count.n, 2,
    `different snapshot_date values must produce 2 distinct rows; got ${count.n}`);
});

// 1c. Written columns match parity contract: followers / total_posts /
//     platform_key = 'soundcloud' / payload_json contains the result.
test('SC-SHARED-5 (DB) 1c: upsertDailySnapshot writes correct columns for soundcloud parity contract', () => {
  freshDb();
  upsertAccount({ id: 'acc-sc-snap-1c', name: 'SoundCloud Snap Test 1c' });

  const result = buildSoundcloudResult();
  const SNAPSHOT_DATE = '2026-06-11';
  const SCRAPED_AT    = '2026-06-11T10:00:00.000Z';

  upsertDailySnapshot({
    accountId:    'acc-sc-snap-1c',
    platformKey:  'soundcloud',
    basePlatform: 'soundcloud',
    snapshotDate: SNAPSHOT_DATE,
    scrapedAt:    SCRAPED_AT,
    snapshot:     result,
  });

  const row = getDb()
    .prepare(`
      SELECT account_id, platform_key, base_platform, snapshot_date,
             followers, total_posts, payload_json
      FROM daily_snapshots WHERE account_id = ?
    `)
    .get('acc-sc-snap-1c');

  assert.ok(row, 'daily_snapshots row must exist after upsert');
  assert.equal(row.account_id,   'acc-sc-snap-1c');
  assert.equal(row.platform_key, 'soundcloud',
    `platform_key must be lowercase 'soundcloud', got '${row.platform_key}'`);
  assert.equal(row.base_platform, 'soundcloud');
  assert.equal(row.snapshot_date, SNAPSHOT_DATE);
  assert.equal(row.followers, 8, 'followers column must match fixture value');
  assert.equal(row.total_posts, 59, 'total_posts column must match fixture value');

  // payload_json must round-trip the essential followers field.
  let payload;
  assert.doesNotThrow(() => { payload = JSON.parse(row.payload_json); },
    'payload_json must be valid JSON');
  assert.equal(payload.followers, 8,
    'payload_json.followers must match the fixture value');
});

// =============================================================================
// Group 2 — posts
// =============================================================================

// 2a. mirrorPosts twice same capturedAt → post count unchanged (DO UPDATE on
//     (account_id, platform_key, external_post_id)).
test('SC-SHARED-5 (DB) 2a: mirrorPosts twice same capturedAt → posts table has no duplicate rows (DO UPDATE)', () => {
  freshDb();
  upsertAccount({ id: 'acc-sc-snap-2a', name: 'SoundCloud Snap Test 2a' });

  const result = buildSoundcloudResult();
  assert.equal(result.recent_posts.length, 2, 'fixture must provide exactly 2 posts');

  const CAPTURED_AT = '2026-06-11T10:00:00.000Z';

  // First mirror — inserts 2 post rows.
  mirrorPosts('acc-sc-snap-2a', 'soundcloud', result.recent_posts, { contextScrapedAt: CAPTURED_AT });

  const after1 = getDb()
    .prepare('SELECT COUNT(*) AS n FROM posts WHERE account_id = ?')
    .get('acc-sc-snap-2a');
  assert.equal(after1.n, 2,
    `after first mirrorPosts: expected 2 post rows, got ${after1.n}`);

  // Second mirror — identical posts + same capturedAt → DO UPDATE on posts.
  mirrorPosts('acc-sc-snap-2a', 'soundcloud', result.recent_posts, { contextScrapedAt: CAPTURED_AT });

  const after2 = getDb()
    .prepare('SELECT COUNT(*) AS n FROM posts WHERE account_id = ?')
    .get('acc-sc-snap-2a');
  assert.equal(after2.n, 2,
    `after second mirrorPosts (same capturedAt): posts must not duplicate; ` +
    `expected 2 rows, got ${after2.n} — DO UPDATE must fire on (account_id, platform_key, external_post_id)`);
});

// 2b. mirrorPosts on different capturedAt → post count still not duplicated
//     (posts are deduplicated by external_post_id, not by capturedAt).
test('SC-SHARED-5 (DB) 2b: mirrorPosts on different capturedAt → posts deduplicated by external_post_id (no cross-day post duplicates)', () => {
  freshDb();
  upsertAccount({ id: 'acc-sc-snap-2b', name: 'SoundCloud Snap Test 2b' });

  const result = buildSoundcloudResult();

  mirrorPosts('acc-sc-snap-2b', 'soundcloud', result.recent_posts, { contextScrapedAt: '2026-06-10T10:00:00.000Z' });
  mirrorPosts('acc-sc-snap-2b', 'soundcloud', result.recent_posts, { contextScrapedAt: '2026-06-11T10:00:00.000Z' });

  const postCount = getDb()
    .prepare('SELECT COUNT(*) AS n FROM posts WHERE account_id = ?')
    .get('acc-sc-snap-2b');
  // posts are keyed on external_post_id — same 2 posts across 2 days = still 2 rows.
  assert.equal(postCount.n, 2,
    `posts table must have 2 rows regardless of capturedAt changes; ` +
    `got ${postCount.n} — posts are deduplicated by external_post_id`);
});

// =============================================================================
// Group 3 — post_metric_points
// =============================================================================

// 3a. mirrorPosts twice same capturedAt → metric-point count unchanged (DO NOTHING
//     on UNIQUE(post_id, captured_at)).
test('SC-SHARED-5 (DB) 3a: mirrorPosts twice same capturedAt → post_metric_points DO NOTHING (no duplicate metric rows)', () => {
  freshDb();
  upsertAccount({ id: 'acc-sc-snap-3a', name: 'SoundCloud Snap Test 3a' });

  const result = buildSoundcloudResult();
  assert.equal(result.recent_posts.length, 2, 'fixture must provide exactly 2 posts');

  const CAPTURED_AT = '2026-06-11T10:00:00.000Z';

  // First mirror — inserts 2 post rows + 2 metric-point rows.
  mirrorPosts('acc-sc-snap-3a', 'soundcloud', result.recent_posts, { contextScrapedAt: CAPTURED_AT });

  const after1 = getDb()
    .prepare(`
      SELECT COUNT(*) AS n FROM post_metric_points
      WHERE post_id IN (SELECT id FROM posts WHERE account_id = ?)
    `)
    .get('acc-sc-snap-3a');
  assert.equal(after1.n, 2,
    `after first mirrorPosts: expected 2 metric-point rows, got ${after1.n}`);

  // Second mirror — IDENTICAL posts + SAME capturedAt → ON CONFLICT DO NOTHING.
  mirrorPosts('acc-sc-snap-3a', 'soundcloud', result.recent_posts, { contextScrapedAt: CAPTURED_AT });

  const after2 = getDb()
    .prepare(`
      SELECT COUNT(*) AS n FROM post_metric_points
      WHERE post_id IN (SELECT id FROM posts WHERE account_id = ?)
    `)
    .get('acc-sc-snap-3a');
  assert.equal(after2.n, 2,
    `after second mirrorPosts (same capturedAt): metric-point count must NOT grow; ` +
    `expected 2, got ${after2.n} — ON CONFLICT DO NOTHING must fire on (post_id, captured_at)`);
});

// 3b. mirrorPosts on different capturedAt → new metric-point rows appended.
//     The DO NOTHING is keyed on (post_id, captured_at), so a different
//     scrape timestamp must produce a new row per post.
test('SC-SHARED-5 (DB) 3b: mirrorPosts with different capturedAt → new post_metric_point rows (DO NOTHING only for same captured_at)', () => {
  freshDb();
  upsertAccount({ id: 'acc-sc-snap-3b', name: 'SoundCloud Snap Test 3b' });

  const result = buildSoundcloudResult();
  assert.equal(result.recent_posts.length, 2, 'fixture must provide exactly 2 posts');

  const CAPTURED_AT_1 = '2026-06-10T10:00:00.000Z';
  const CAPTURED_AT_2 = '2026-06-11T10:00:00.000Z';

  mirrorPosts('acc-sc-snap-3b', 'soundcloud', result.recent_posts, { contextScrapedAt: CAPTURED_AT_1 });
  mirrorPosts('acc-sc-snap-3b', 'soundcloud', result.recent_posts, { contextScrapedAt: CAPTURED_AT_2 });

  const mpCount = getDb()
    .prepare(`
      SELECT COUNT(*) AS n FROM post_metric_points
      WHERE post_id IN (SELECT id FROM posts WHERE account_id = ?)
    `)
    .get('acc-sc-snap-3b');

  // 2 posts × 2 distinct capturedAt timestamps → 4 metric-point rows.
  assert.equal(mpCount.n, 4,
    `2 posts × 2 distinct capturedAt values must yield 4 metric-point rows; got ${mpCount.n}`);

  // Posts themselves must remain deduplicated (2 rows, not 4).
  const postCount = getDb()
    .prepare('SELECT COUNT(*) AS n FROM posts WHERE account_id = ?')
    .get('acc-sc-snap-3b');
  assert.equal(postCount.n, 2,
    `posts table must have exactly 2 rows (no cross-day duplicates); got ${postCount.n}`);
});
