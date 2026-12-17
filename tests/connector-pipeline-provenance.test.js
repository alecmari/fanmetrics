'use strict';

// SHARED-5 (provenance persistence) — DB-layer pipeline for tiktok, soundcloud,
// bluesky, youtube (Data API path).
//
// Parity-criteria gap (SHARED-5): no test exercises the FULL pipeline —
//   connector envelope → normalizeResult(platform, raw)
//                      → upsertDailySnapshot
//                      → daily_snapshots row read-back
//   asserting:
//     1. followers_source persisted in payload_json (e.g. 'exact').
//     2. posts + post_metric_points row counts correct after one run.
//     3. A second identical run is idempotent:
//          daily_snapshots  DO UPDATE (still 1 row)
//          post_metric_points DO NOTHING (count unchanged)
//
// All four platforms (tiktok / soundcloud / bluesky / youtube) are driven by
// synthetic fixture envelopes that mirror the real scraper output shapes,
// then normalizeResult() is called (the real module) before writing.
//
// ALL tests are OFFLINE — no live network calls.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

// ─────────────────────────────────────────────────────────────────────────────
// Electron + electron-log stubs BEFORE any v2 module loads.
// ─────────────────────────────────────────────────────────────────────────────
const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'pipeline-prov-'));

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
} catch (_) { /* not installed — v2 modules guard this */ }

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const { upsertDailySnapshot } = require('../electron/v2/write-models/snapshots');
const { mirrorPosts } = require('../electron/v2/ingest/posts-mirror');
const normalizeResult = require('../src/utils/normalize');

// ─────────────────────────────────────────────────────────────────────────────
// Fresh isolated DB per test group.
// ─────────────────────────────────────────────────────────────────────────────
let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  return bootstrap(path.join(TEST_BASE, `prov-${_counter}.sqlite`));
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

// ─────────────────────────────────────────────────────────────────────────────
// Synthetic connector envelopes — one per platform.
// Each mirrors the real scraper output shape (followers_source, recent_posts).
// ─────────────────────────────────────────────────────────────────────────────

function tiktokEnvelope() {
  // Mirrors output of src/scrapers/tiktok.js when Display API is connected
  // and getUserStats() returns an exact follower_count.
  return {
    platform: 'TikTok',
    followers: 88143,
    followers_source: 'exact',
    following: 412,
    total_posts: 94,
    avg_likes_recent: 31933,
    avg_comments_recent: 232,
    avg_views_recent: 618333,
    recent_posts_sampled: 3,
    profile_url: 'https://www.tiktok.com/@testartist',
    recent_posts: [
      { id: '7300000000000000001', caption: 'First post caption #music', date: '2024-03-15', likes: 45200, comments: 312, views: 890000, shares: 1200, saves: 0, url: 'https://www.tiktok.com/@testartist/video/7300000000000000001', top_comments: [] },
      { id: '7300000000000000002', caption: 'Second post #vibes', date: '2024-03-14', likes: 32100, comments: 241, views: 620000, shares: 980, saves: 0, url: 'https://www.tiktok.com/@testartist/video/7300000000000000002', top_comments: [] },
      { id: '7300000000000000003', caption: 'Third post', date: '2024-03-13', likes: 18500, comments: 145, views: 345000, shares: 760, saves: 0, url: 'https://www.tiktok.com/@testartist/video/7300000000000000003', top_comments: [] },
    ],
  };
}

function soundcloudEnvelope() {
  // Mirrors output of src/scrapers/soundcloud.js when the API returns a
  // followers_count integer (marks followers_source: 'exact').
  return {
    platform: 'SoundCloud',
    followers: 8,
    followers_source: 'exact',
    following: 5,
    total_posts: 59,
    avg_likes_recent: 0,
    avg_comments_recent: 0,
    avg_views_recent: 0,
    monthly_listeners: null,
    recent_posts_sampled: 2,
    profile_url: 'https://soundcloud.com/eliasthorne',
    recent_posts: [
      { id: '2321029664', title: 'Hidden Gems', caption: 'Hidden Gems', date: '2024-01-10', likes: 0, comments: 0, views: 249220, shares: 0, saves: 0, url: 'https://soundcloud.com/eliasthorne/national-treasures-1', top_comments: [] },
      { id: '2321029547', title: 'Rustic Intro', caption: 'Rustic Intro', date: '2024-01-09', likes: 0, comments: 0, views: 48424, shares: 0, saves: 0, url: 'https://soundcloud.com/eliasthorne/rusty-intro-1', top_comments: [] },
    ],
  };
}

function blueskyEnvelope() {
  // Mirrors output of src/scrapers/bluesky.js when followersCount is non-null
  // (stamps followers_source: 'exact', rank-4 per PARITY-CRITERIA §0.1).
  return {
    platform: 'Bluesky',
    followers: 1234,
    followers_source: 'exact',
    following: 567,
    total_posts: 89,
    avg_likes_recent: 12,
    avg_comments_recent: 3,
    avg_views_recent: 0,
    recent_posts_sampled: 2,
    profile_url: 'https://bsky.app/profile/testartist.bsky.social',
    recent_posts: [
      { id: 'at://did:plc:testuser/app.bsky.feed.post/3ktest1', caption: 'First test post', date: '2026-06-10T12:00:00Z', likes: 15, comments: 4, views: 0, shares: 2, saves: 0, url: '', top_comments: [] },
      { id: 'at://did:plc:testuser/app.bsky.feed.post/3ktest2', caption: 'Second test post', date: '2026-06-09T12:00:00Z', likes: 9, comments: 2, views: 0, shares: 1, saves: 0, url: '', top_comments: [] },
    ],
  };
}

function youtubeEnvelope() {
  // Mirrors output of src/scrapers/youtube.js (Data API path) when
  // stampAnalyticsProvenance() fires (channel is OAuth-connected).
  // The scraper sets followers_source:'exact' (rank-4, NEVER 'api').
  return {
    platform: 'YouTube',
    followers: 15000,
    followers_source: 'exact',
    following: 0,
    total_posts: 45,
    avg_likes_recent: 820,
    avg_comments_recent: 43,
    avg_views_recent: 18500,
    recent_posts_sampled: 2,
    profile_url: 'https://youtube.com/@testchannel',
    recent_posts: [
      { id: 'dQw4w9WgXcQ', caption: 'Never Gonna Give You Up', date: '2024-01-01', likes: 1200, comments: 65, views: 28000, shares: 0, saves: 0, url: 'https://youtube.com/watch?v=dQw4w9WgXcQ', top_comments: [] },
      { id: 'abcdef12345', caption: 'Ambersignal', date: '2024-01-15', likes: 440, comments: 21, views: 9000, shares: 0, saves: 0, url: 'https://youtube.com/watch?v=abcdef12345', top_comments: [] },
    ],
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Helpers shared across parameterized tests
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Run the full pipeline:
 *   raw envelope → normalizeResult → upsertDailySnapshot (+ mirrorPosts).
 * Returns the normalizedResult so callers can inspect it.
 */
function runPipeline(accountId, platformKey, rawEnvelope, { snapshotDate, scrapedAt }) {
  const normalized = normalizeResult(platformKey, rawEnvelope);
  upsertDailySnapshot({
    accountId,
    platformKey,
    basePlatform: platformKey,
    snapshotDate,
    scrapedAt,
    snapshot: normalized,
  });
  if (normalized.recent_posts && normalized.recent_posts.length > 0) {
    mirrorPosts(accountId, platformKey, normalized.recent_posts, { contextScrapedAt: scrapedAt });
  }
  return normalized;
}

// ─────────────────────────────────────────────────────────────────────────────
// SHARED-5 (provenance): followers_source persists into payload_json
// ─────────────────────────────────────────────────────────────────────────────

const PROVENANCE_CASES = [
  { label: 'tiktok',     platformKey: 'tiktok',     buildEnvelope: tiktokEnvelope },
  { label: 'soundcloud', platformKey: 'soundcloud', buildEnvelope: soundcloudEnvelope },
  { label: 'bluesky',    platformKey: 'bluesky',    buildEnvelope: blueskyEnvelope },
  { label: 'youtube',    platformKey: 'youtube',    buildEnvelope: youtubeEnvelope },
];

for (const { label, platformKey, buildEnvelope } of PROVENANCE_CASES) {
  test(`SHARED-5 (${label}): normalizeResult preserves followers_source:'exact' from connector envelope`, () => {
    const raw = buildEnvelope();
    assert.equal(raw.followers_source, 'exact',
      `${label} fixture must carry followers_source:'exact' — check buildEnvelope()`);
    const normalized = normalizeResult(platformKey, raw);
    assert.equal(normalized.followers_source, 'exact',
      `${label}: normalizeResult must preserve followers_source:'exact' (conditional spread at normalize.js:207)`);
  });

  test(`SHARED-5 (${label}): followers_source:'exact' persists into daily_snapshots.payload_json`, () => {
    freshDb();
    const accountId = `acc-prov-${label}-1`;
    upsertAccount({ id: accountId, name: `Prov Test ${label}` });

    const raw = buildEnvelope();
    const SCRAPED_AT = '2026-06-11T10:00:00.000Z';
    const SNAPSHOT_DATE = '2026-06-11';
    runPipeline(accountId, platformKey, raw, { snapshotDate: SNAPSHOT_DATE, scrapedAt: SCRAPED_AT });

    const row = getDb()
      .prepare('SELECT payload_json FROM daily_snapshots WHERE account_id = ? AND platform_key = ? AND snapshot_date = ?')
      .get(accountId, platformKey, SNAPSHOT_DATE);

    assert.ok(row, `${label}: daily_snapshots row must exist after pipeline run`);
    assert.ok(typeof row.payload_json === 'string' && row.payload_json.length > 0,
      `${label}: payload_json must be a non-empty string`);

    const payload = JSON.parse(row.payload_json);
    assert.equal(payload.followers_source, 'exact',
      `${label}: payload_json.followers_source must be 'exact' — normalizeResult + upsertDailySnapshot must round-trip this field`);
  });

  test(`SHARED-5 (${label}): posts table has correct row count after pipeline run`, () => {
    freshDb();
    const accountId = `acc-prov-${label}-2`;
    upsertAccount({ id: accountId, name: `Posts Test ${label}` });

    const raw = buildEnvelope();
    const SCRAPED_AT = '2026-06-11T10:00:00.000Z';
    runPipeline(accountId, platformKey, raw, { snapshotDate: '2026-06-11', scrapedAt: SCRAPED_AT });

    const normalized = normalizeResult(platformKey, raw);
    const expectedPosts = normalized.recent_posts.length;

    const postsRow = getDb()
      .prepare('SELECT COUNT(*) AS n FROM posts WHERE account_id = ?')
      .get(accountId);
    assert.equal(postsRow.n, expectedPosts,
      `${label}: posts table must have ${expectedPosts} rows after pipeline run, got ${postsRow.n}`);

    const mpRow = getDb()
      .prepare('SELECT COUNT(*) AS n FROM post_metric_points WHERE post_id IN (SELECT id FROM posts WHERE account_id = ?)')
      .get(accountId);
    assert.equal(mpRow.n, expectedPosts,
      `${label}: post_metric_points must have ${expectedPosts} rows (one per post) after first run, got ${mpRow.n}`);
  });

  test(`SHARED-5 (${label}): second identical run is idempotent — snapshots DO UPDATE, metric points DO NOTHING`, () => {
    freshDb();
    const accountId = `acc-prov-${label}-3`;
    upsertAccount({ id: accountId, name: `Idem Test ${label}` });

    const raw = buildEnvelope();
    const SCRAPED_AT = '2026-06-11T10:00:00.000Z';
    const SNAPSHOT_DATE = '2026-06-11';
    const pipelineOpts = { snapshotDate: SNAPSHOT_DATE, scrapedAt: SCRAPED_AT };

    // First run — inserts snapshot + posts + metric points.
    runPipeline(accountId, platformKey, raw, pipelineOpts);

    const after1 = getDb()
      .prepare('SELECT COUNT(*) AS n FROM daily_snapshots WHERE account_id = ? AND platform_key = ?')
      .get(accountId, platformKey);
    assert.equal(after1.n, 1, `${label}: after first run: expected 1 snapshot row, got ${after1.n}`);

    const mp1 = getDb()
      .prepare('SELECT COUNT(*) AS n FROM post_metric_points WHERE post_id IN (SELECT id FROM posts WHERE account_id = ?)')
      .get(accountId);

    // Second run — SAME snapshotDate + SAME scrapedAt.
    runPipeline(accountId, platformKey, raw, pipelineOpts);

    // daily_snapshots must DO UPDATE — still exactly 1 row.
    const after2 = getDb()
      .prepare('SELECT COUNT(*) AS n FROM daily_snapshots WHERE account_id = ? AND platform_key = ?')
      .get(accountId, platformKey);
    assert.equal(after2.n, 1,
      `${label}: after second run same day: daily_snapshots must stay at 1 row (DO UPDATE), got ${after2.n}`);

    // post_metric_points must DO NOTHING — count unchanged.
    const mp2 = getDb()
      .prepare('SELECT COUNT(*) AS n FROM post_metric_points WHERE post_id IN (SELECT id FROM posts WHERE account_id = ?)')
      .get(accountId);
    assert.equal(mp2.n, mp1.n,
      `${label}: second run same capturedAt must not grow post_metric_points (DO NOTHING); ` +
      `expected ${mp1.n}, got ${mp2.n}`);

    // followers_source in the updated snapshot must still be 'exact'.
    const row2 = getDb()
      .prepare('SELECT payload_json FROM daily_snapshots WHERE account_id = ? AND platform_key = ?')
      .get(accountId, platformKey);
    const payload2 = JSON.parse(row2.payload_json);
    assert.equal(payload2.followers_source, 'exact',
      `${label}: after DO UPDATE, payload_json.followers_source must still be 'exact'`);
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// SHARED-5 edge cases
// ─────────────────────────────────────────────────────────────────────────────

test('SHARED-5: followers_source absent from envelope → absent from payload_json (no phantom field)', () => {
  // When a scraper does not set followers_source (e.g. legacy path before OAuth),
  // normalizeResult must NOT inject a phantom value — the field should be absent.
  freshDb();
  const accountId = 'acc-prov-edge-1';
  upsertAccount({ id: accountId, name: 'Edge: no followers_source' });

  const rawNoSource = {
    platform: 'TikTok',
    followers: 5000,
    // followers_source deliberately absent
    following: 100,
    total_posts: 20,
    recent_posts: [],
  };

  const normalized = normalizeResult('tiktok', rawNoSource);
  assert.ok(!Object.prototype.hasOwnProperty.call(normalized, 'followers_source'),
    'normalizeResult must not inject followers_source when absent from raw envelope (conditional spread)');

  const SCRAPED_AT = '2026-06-11T11:00:00.000Z';
  upsertDailySnapshot({
    accountId,
    platformKey: 'tiktok',
    basePlatform: 'tiktok',
    snapshotDate: '2026-06-11',
    scrapedAt: SCRAPED_AT,
    snapshot: normalized,
  });

  const row = getDb()
    .prepare('SELECT payload_json FROM daily_snapshots WHERE account_id = ?')
    .get(accountId);
  const payload = JSON.parse(row.payload_json);
  // The field may be absent or undefined — but must never be 'exact' or any
  // fabricated value when the scraper never set it.
  assert.ok(payload.followers_source == null,
    `When scraper did not set followers_source, payload_json must not contain a fabricated value; got '${payload.followers_source}'`);
});

test('SHARED-5 (tiktok): two runs on different days each persist their own followers_source', () => {
  freshDb();
  const accountId = 'acc-prov-tt-multiday';
  upsertAccount({ id: accountId, name: 'TikTok Multiday Prov' });

  const raw = tiktokEnvelope();

  // Day 1: followers_source = 'exact'
  const normalized1 = normalizeResult('tiktok', raw);
  upsertDailySnapshot({ accountId, platformKey: 'tiktok', basePlatform: 'tiktok', snapshotDate: '2026-06-10', scrapedAt: '2026-06-10T10:00:00.000Z', snapshot: normalized1 });

  // Day 2: second entry (same source) on a different day
  const normalized2 = normalizeResult('tiktok', raw);
  upsertDailySnapshot({ accountId, platformKey: 'tiktok', basePlatform: 'tiktok', snapshotDate: '2026-06-11', scrapedAt: '2026-06-11T10:00:00.000Z', snapshot: normalized2 });

  const rows = getDb()
    .prepare('SELECT snapshot_date, payload_json FROM daily_snapshots WHERE account_id = ? ORDER BY snapshot_date ASC')
    .all(accountId);
  assert.equal(rows.length, 2, 'two distinct days must produce 2 snapshot rows');
  for (const r of rows) {
    const p = JSON.parse(r.payload_json);
    assert.equal(p.followers_source, 'exact',
      `snapshot for ${r.snapshot_date} must carry followers_source:'exact', got '${p.followers_source}'`);
  }
});
