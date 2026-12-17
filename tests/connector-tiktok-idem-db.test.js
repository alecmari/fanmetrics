'use strict';

// TT-IDEM-1 (DB layer) — PARITY-CRITERIA.md §3, line 171
//
// Verifies that calling the TikTok write layer twice with identical connector
// output produces:
//   • daily_snapshots:    DO UPDATE on second call — exactly 1 row per
//                         (account_id, platform_key, snapshot_date)
//   • posts:              DO UPDATE on second call — no duplicate rows per
//                         (account_id, platform_key, external_post_id)
//   • post_metric_points: DO NOTHING on second call — no duplicate rows per
//                         (post_id, captured_at)
//
// This covers the gap left by the envelope-level TT-IDEM-1 check in
// connector-tiktok.test.js, which only asserts that the scraper produces the
// same envelope on re-run but does not exercise the write-model layer.
//
// ALL tests are OFFLINE — fixture JSON only; NO live network/platform calls.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const FIXTURES = path.join(__dirname, 'fixtures', 'tiktok');
const FX_USER_INFO = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'user-info.json'), 'utf8'));
const FX_VIDEO_PAGE1 = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'video-list-page1.json'), 'utf8'));

// ─────────────────────────────────────────────────────────────────────────────
// Bootstrap isolated SQLite DB (same pattern as connector-fb-idem-db.test.js)
// ─────────────────────────────────────────────────────────────────────────────
const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'tt-idem-db-'));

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
// Fake TikTok Display API client — mirrors the pattern from connector-tiktok.test.js
// ─────────────────────────────────────────────────────────────────────────────
function makeFakeClient() {
  return {
    isConfigured: () => true,
    getUserStats: async () => ({
      follower_count: FX_USER_INFO.data.user.follower_count,
      following_count: FX_USER_INFO.data.user.following_count,
      video_count: FX_USER_INFO.data.user.video_count,
    }),
    getVideoList: async () => ({ videos: FX_VIDEO_PAGE1.data.videos }),
  };
}

const TEST_OPEN_ID = 'tt_idem_db_test_open_id';

// Clear require cache between test runs so the tiktok scraper re-loads fresh.
function clearCache() {
  const keys = Object.keys(require.cache).filter(
    k => k.includes('scrapers/tiktok') && !k.includes('tiktok-client') &&
         !k.includes('tiktok-posts') && !k.includes('tiktok-profile') &&
         !k.includes('tiktok-browser') && !k.includes('tiktok-comments')
  );
  keys.forEach(k => { delete require.cache[k]; });
}

// ─────────────────────────────────────────────────────────────────────────────
// TT-IDEM-1 (DB): daily_snapshots DO UPDATE — second upsert must not add a row
// ─────────────────────────────────────────────────────────────────────────────
test('TT-IDEM-1 (DB): upsertDailySnapshot twice same day → daily_snapshots DO UPDATE (1 row)', async () => {
  freshDb();
  upsertAccount({ id: 'acc-tt-idem-1', name: 'TikTok Idem DB Test 1' });

  clearCache();
  const { scrape } = require('../src/scrapers/tiktok');
  const result = await scrape(
    { platform: { openId: TEST_OPEN_ID, username: 'testartist' }, maxPosts: 20 },
    { client: makeFakeClient() }
  );
  assert.ok(result.followers > 0, 'fixture must produce a non-zero follower count');

  const SCRAPED_AT = '2026-06-11T10:00:00.000Z';
  const SNAPSHOT_DATE = '2026-06-11';

  // First upsert — inserts the row.
  upsertDailySnapshot({
    accountId: 'acc-tt-idem-1',
    platformKey: 'tiktok',
    basePlatform: 'tiktok',
    snapshotDate: SNAPSHOT_DATE,
    scrapedAt: SCRAPED_AT,
    snapshot: result,
  });

  const after1 = getDb()
    .prepare('SELECT COUNT(*) AS n FROM daily_snapshots WHERE account_id = ?')
    .get('acc-tt-idem-1');
  assert.equal(after1.n, 1,
    `after first upsert: expected 1 daily_snapshot row, got ${after1.n}`);

  // Second upsert with IDENTICAL date and account — must DO UPDATE, not INSERT.
  upsertDailySnapshot({
    accountId: 'acc-tt-idem-1',
    platformKey: 'tiktok',
    basePlatform: 'tiktok',
    snapshotDate: SNAPSHOT_DATE,
    scrapedAt: SCRAPED_AT,
    snapshot: result,
  });

  const after2 = getDb()
    .prepare('SELECT COUNT(*) AS n FROM daily_snapshots WHERE account_id = ?')
    .get('acc-tt-idem-1');
  assert.equal(after2.n, 1,
    `after second upsert same day: daily_snapshots must still have exactly 1 row; got ${after2.n} — DO UPDATE must fire`);
});

// ─────────────────────────────────────────────────────────────────────────────
// TT-IDEM-1 (DB): posts DO UPDATE — second mirrorPosts must not duplicate post rows
// ─────────────────────────────────────────────────────────────────────────────
test('TT-IDEM-1 (DB): mirrorPosts twice → posts table has no duplicate rows (DO UPDATE)', async () => {
  freshDb();
  upsertAccount({ id: 'acc-tt-idem-2', name: 'TikTok Idem DB Test 2' });

  clearCache();
  const { scrape } = require('../src/scrapers/tiktok');
  const result = await scrape(
    { platform: { openId: TEST_OPEN_ID, username: 'testartist' }, maxPosts: 20 },
    { client: makeFakeClient() }
  );
  assert.ok(result.recent_posts.length > 0, 'fixture must produce at least one post');

  const CAPTURED_AT = '2026-06-11T10:00:00.000Z';

  // First mirror — inserts post rows.
  mirrorPosts('acc-tt-idem-2', 'tiktok', result.recent_posts, { contextScrapedAt: CAPTURED_AT });

  const after1 = getDb()
    .prepare('SELECT COUNT(*) AS n FROM posts WHERE account_id = ?')
    .get('acc-tt-idem-2');
  assert.equal(after1.n, result.recent_posts.length,
    `after first mirror: expected ${result.recent_posts.length} post rows, got ${after1.n}`);

  // Second mirror — identical posts + same captured_at → DO UPDATE on posts.
  mirrorPosts('acc-tt-idem-2', 'tiktok', result.recent_posts, { contextScrapedAt: CAPTURED_AT });

  const after2 = getDb()
    .prepare('SELECT COUNT(*) AS n FROM posts WHERE account_id = ?')
    .get('acc-tt-idem-2');
  assert.equal(after2.n, result.recent_posts.length,
    `after second mirror: posts must not duplicate; expected ${result.recent_posts.length} rows, got ${after2.n} — DO UPDATE must fire`);
});

// ─────────────────────────────────────────────────────────────────────────────
// TT-IDEM-1 (DB): post_metric_points DO NOTHING — second mirrorPosts must not
// append duplicate metric point rows when contextScrapedAt is identical.
// ─────────────────────────────────────────────────────────────────────────────
test('TT-IDEM-1 (DB): mirrorPosts twice with same contextScrapedAt → post_metric_points DO NOTHING', async () => {
  freshDb();
  upsertAccount({ id: 'acc-tt-idem-3', name: 'TikTok Idem DB Test 3' });

  clearCache();
  const { scrape } = require('../src/scrapers/tiktok');
  const result = await scrape(
    { platform: { openId: TEST_OPEN_ID, username: 'testartist' }, maxPosts: 20 },
    { client: makeFakeClient() }
  );
  assert.ok(result.recent_posts.length > 0, 'fixture must produce at least one post');

  const CAPTURED_AT = '2026-06-11T10:00:00.000Z';

  // First mirror — inserts post rows + metric point rows.
  mirrorPosts('acc-tt-idem-3', 'tiktok', result.recent_posts, { contextScrapedAt: CAPTURED_AT });

  const after1 = getDb()
    .prepare(`
      SELECT COUNT(*) AS n FROM post_metric_points
      WHERE post_id IN (SELECT id FROM posts WHERE account_id = ?)
    `)
    .get('acc-tt-idem-3');
  assert.equal(after1.n, result.recent_posts.length,
    `after first mirror: expected ${result.recent_posts.length} metric point rows, got ${after1.n}`);

  // Second mirror — IDENTICAL posts + SAME contextScrapedAt → DO NOTHING on metric points.
  mirrorPosts('acc-tt-idem-3', 'tiktok', result.recent_posts, { contextScrapedAt: CAPTURED_AT });

  const after2 = getDb()
    .prepare(`
      SELECT COUNT(*) AS n FROM post_metric_points
      WHERE post_id IN (SELECT id FROM posts WHERE account_id = ?)
    `)
    .get('acc-tt-idem-3');
  assert.equal(after2.n, result.recent_posts.length,
    `after second mirror (same capturedAt): metric point count must NOT grow; expected ${result.recent_posts.length}, got ${after2.n} — DO NOTHING must fire`);
});
