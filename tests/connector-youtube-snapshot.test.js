'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// SHARED-5 gap closure — YouTube fixture-to-daily_snapshots column assertion.
//
// The verifier flagged: the Data-API scraper's output envelope →
// normalizeResult → saveAnalyticsData → mirrorDailySnapshot →
// upsertDailySnapshot path has no dedicated YouTube fixture-to-DB-column
// assertion test. The existing generic upsertDailySnapshot unit tests are
// platform-agnostic. This file closes the gap with:
//
//   1. A YouTube-shaped raw-scraper result (matching src/scrapers/youtube.js
//      return value with followers_source:'exact' stamped by
//      stampAnalyticsProvenance when the channel is OAuth-connected).
//   2. normalizeResult('youtube', rawResult) applied to produce the
//      normalized envelope (the same object mirrorDailySnapshot receives).
//   3. upsertDailySnapshot called with the normalized result against a
//      real in-process SQLite DB (no network, no electron runtime).
//   4. DB-column assertions: followers, avg_views (from avg_views_recent),
//      payload_json carries followers_source:'exact' + platform:'YouTube'.
//   5. DB-level idempotency: two upserts on the same (account, youtube,
//      snapshot_date) → exactly 1 row (ON CONFLICT DO UPDATE).
//
// NO live network. NO Electron runtime. No stubs for the write path.
// ─────────────────────────────────────────────────────────────────────────────

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'yt-snapshot-'));

// Stub electron before any v2 module is required (no real userData / safeStorage).
require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

// Suppress electron-log used by mirror.js transitive path.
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
const normalizeResult = require('../src/utils/normalize');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter += 1;
  return bootstrap(path.join(TEST_BASE, `yt-snap-${_counter}.sqlite`));
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

// ── YouTube raw-scraper result fixture ───────────────────────────────────────
// Matches the shape returned by src/scrapers/youtube.js:scrape() after
// stampAnalyticsProvenance sets followers_source:'exact' (channel connected,
// rank-4, §1.4 watch / YT-PROV-1).
function makeYouTubeRawResult(overrides = {}) {
  return {
    platform: 'YouTube',
    followers: 82400,
    following: 0,
    total_posts: 47,
    avg_likes_recent: 312,
    avg_comments_recent: 28,
    avg_views_recent: 9800,
    recent_posts_sampled: 5,
    profile_url: 'https://www.youtube.com/@testchannel',
    avatar: 'https://yt3.ggpht.com/test-avatar.jpg',
    followers_source: 'exact',   // stamped by stampAnalyticsProvenance when connected
    recent_posts: [
      { id: 'dQw4w9WgXcQ', title: 'Never Gonna Give You Up', caption: 'Never Gonna Give You Up', date: '2026-05-01', likes: 410, comments: 55, views: 8200, shares: 0, saves: 0, url: 'https://youtu.be/dQw4w9WgXcQ', type: 'video', top_comments: [] },
      { id: 'abcdef12345', title: 'Ambersignal (Official Audio)', caption: 'Ambersignal (Official Audio)', date: '2026-04-15', likes: 201, comments: 22, views: 3480, shares: 0, saves: 0, url: 'https://youtu.be/abcdef12345', type: 'video', top_comments: [] },
      { id: 'sShortsId01', title: 'Behind the Scenes Short', caption: 'Behind the Scenes Short', date: '2026-04-01', likes: 180, comments: 12, views: 14200, shares: 0, saves: 0, url: 'https://youtu.be/shorts/sShortsId01', type: 'short', top_comments: [] },
      { id: 'xLive000001', title: 'Live Listening Party', caption: 'Live Listening Party', date: '2026-03-20', likes: 310, comments: 31, views: 5500, shares: 0, saves: 0, url: 'https://youtu.be/xLive000001', type: 'video', top_comments: [] },
      { id: 'zOldVid0001', title: 'Old Collab Video', caption: 'Old Collab Video', date: '2026-01-10', likes: 460, comments: 22, views: 17600, shares: 0, saves: 0, url: 'https://youtu.be/zOldVid0001', type: 'video', top_comments: [] },
    ],
    ...overrides,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// 1. normalizeResult maps a YouTube raw result to the expected envelope shape.
//    followers_source:'exact' survives into the normalized object (whitelisted
//    at src/utils/normalize.js:207 — present in BOTH the flat key AND payload_json).
// ─────────────────────────────────────────────────────────────────────────────

test('YT SHARED-5: normalizeResult preserves followers, followers_source:exact, avg_views_recent', () => {
  const raw = makeYouTubeRawResult();
  const norm = normalizeResult('youtube', raw);

  assert.equal(norm.followers, 82400, 'followers preserved through normalize');
  assert.equal(norm.followers_source, 'exact', 'followers_source:exact survives normalizeResult');
  assert.notEqual(norm.followers_source, 'api',
    'NEVER api — api is absent from SOURCE_RANK and would rank 0');
  assert.ok(norm.avg_views_recent > 0, 'avg_views_recent computed from recent_posts');
  assert.equal(norm.recent_posts.length, 5, 'all five posts survive (valid ids)');
  // Platform field is preserved.
  assert.equal(norm.platform, 'YouTube', 'platform string preserved');
});

test('YT SHARED-5: normalizeResult computes avg_views_recent from recent_posts views', () => {
  const raw = makeYouTubeRawResult();
  const norm = normalizeResult('youtube', raw);

  // views sum: 8200 + 3480 + 14200 + 5500 + 17600 = 48980; avg = 48980/5 = 9796
  const expectedAvg = (8200 + 3480 + 14200 + 5500 + 17600) / 5;
  assert.ok(Math.abs(norm.avg_views_recent - expectedAvg) < 1,
    `avg_views_recent should be ~${expectedAvg}, got ${norm.avg_views_recent}`);
});

// ─────────────────────────────────────────────────────────────────────────────
// 2. upsertDailySnapshot writes the normalized YouTube result to daily_snapshots
//    with the correct DB columns. The payload_json carries followers_source:'exact'
//    so the dashboard read-model can label this scrape as API-grade provenance.
// ─────────────────────────────────────────────────────────────────────────────

test('YT SHARED-5: upsertDailySnapshot writes correct columns for a YouTube scrape', () => {
  freshDb();
  upsertAccount({ id: 'yt-snap-acc1', name: 'YouTube Artist' });

  const raw = makeYouTubeRawResult();
  const norm = normalizeResult('youtube', raw);

  const SNAPSHOT_DATE = '2026-06-01';
  const SCRAPED_AT = '2026-06-01T12:00:00.000Z';

  upsertDailySnapshot({
    accountId: 'yt-snap-acc1',
    platformKey: 'youtube',
    basePlatform: 'youtube',
    snapshotDate: SNAPSHOT_DATE,
    scrapedAt: SCRAPED_AT,
    snapshot: norm,
  });

  const row = getDb().prepare(
    "SELECT * FROM daily_snapshots WHERE account_id = ? AND platform_key = 'youtube'"
  ).get('yt-snap-acc1');

  assert.ok(row, 'a daily_snapshots row must be written');
  assert.equal(row.snapshot_date, SNAPSHOT_DATE, 'snapshot_date stored correctly');
  assert.equal(row.scraped_at, SCRAPED_AT, 'scraped_at stored correctly');
  assert.equal(row.followers, 82400, 'followers column matches raw value');
  assert.equal(row.base_platform, 'youtube', 'base_platform is youtube');
  assert.equal(row.total_posts, 47, 'total_posts preserved');

  // avg_views comes from avg_views_recent in the normalized envelope
  // (upsertDailySnapshot maps: avg_views = snapshot.avg_views_recent ?? snapshot.avg_views ?? null)
  const expectedAvgViews = (8200 + 3480 + 14200 + 5500 + 17600) / 5;
  assert.ok(row.avg_views !== null, 'avg_views column must not be null');
  assert.ok(Math.abs(row.avg_views - expectedAvgViews) < 1,
    `avg_views column should be ~${expectedAvgViews}, got ${row.avg_views}`);

  // payload_json must carry followers_source:'exact' so the dashboard can
  // surface the API-grade provenance badge.
  const payload = JSON.parse(row.payload_json);
  assert.equal(payload.followers_source, 'exact',
    'payload_json.followers_source must be exact (rank-4, the Analytics-API grade)');
  assert.notEqual(payload.followers_source, 'api',
    'payload_json.followers_source must NEVER be api (absent from SOURCE_RANK)');
  assert.equal(payload.platform, 'YouTube', 'payload_json.platform preserved');
  assert.equal(payload.followers, 82400, 'payload_json.followers round-trips correctly');

  // recent_posts_sampled reflects the post count
  assert.equal(row.recent_posts_sampled, 5, 'recent_posts_sampled = number of posts in the sample');
});

// ─────────────────────────────────────────────────────────────────────────────
// 3. DB-level idempotency: two upsertDailySnapshot calls on the same
//    (account_id, platform_key='youtube', snapshot_date) → exactly 1 row.
//    ON CONFLICT(account_id, platform_key, snapshot_date) DO UPDATE.
// ─────────────────────────────────────────────────────────────────────────────

test('YT SHARED-5: two same-day YouTube upserts produce exactly 1 daily_snapshots row (idempotency)', () => {
  freshDb();
  upsertAccount({ id: 'yt-idem-acc', name: 'YouTube Artist Idem' });

  const SNAPSHOT_DATE = '2026-06-02';
  const raw1 = makeYouTubeRawResult({ followers: 82400 });
  const norm1 = normalizeResult('youtube', raw1);

  const raw2 = makeYouTubeRawResult({ followers: 82450 }); // afternoon re-run
  const norm2 = normalizeResult('youtube', raw2);

  upsertDailySnapshot({
    accountId: 'yt-idem-acc',
    platformKey: 'youtube',
    basePlatform: 'youtube',
    snapshotDate: SNAPSHOT_DATE,
    scrapedAt: '2026-06-02T10:00:00.000Z',
    snapshot: norm1,
  });

  upsertDailySnapshot({
    accountId: 'yt-idem-acc',
    platformKey: 'youtube',
    basePlatform: 'youtube',
    snapshotDate: SNAPSHOT_DATE,
    scrapedAt: '2026-06-02T16:00:00.000Z',
    snapshot: norm2,
  });

  const { n } = getDb().prepare(
    "SELECT COUNT(*) AS n FROM daily_snapshots WHERE account_id = ? AND platform_key = 'youtube'"
  ).get('yt-idem-acc');

  assert.equal(n, 1,
    'YT SHARED-5 idempotency: two same-day upserts must produce exactly 1 daily_snapshots row');
});

test('YT SHARED-5: second upsert (DO UPDATE) reflects the later followers value', () => {
  freshDb();
  upsertAccount({ id: 'yt-update-acc', name: 'YouTube Update Test' });

  const SNAPSHOT_DATE = '2026-06-03';

  upsertDailySnapshot({
    accountId: 'yt-update-acc',
    platformKey: 'youtube',
    basePlatform: 'youtube',
    snapshotDate: SNAPSHOT_DATE,
    scrapedAt: '2026-06-03T08:00:00.000Z',
    snapshot: normalizeResult('youtube', makeYouTubeRawResult({ followers: 82400 })),
  });

  upsertDailySnapshot({
    accountId: 'yt-update-acc',
    platformKey: 'youtube',
    basePlatform: 'youtube',
    snapshotDate: SNAPSHOT_DATE,
    scrapedAt: '2026-06-03T20:00:00.000Z',
    snapshot: normalizeResult('youtube', makeYouTubeRawResult({ followers: 82600 })),
  });

  const row = getDb().prepare(
    "SELECT followers, scraped_at FROM daily_snapshots WHERE account_id = ? AND platform_key = 'youtube'"
  ).get('yt-update-acc');

  assert.equal(row.followers, 82600,
    'DO UPDATE must apply — followers should reflect the second (later) run');
  assert.equal(row.scraped_at, '2026-06-03T20:00:00.000Z',
    'scraped_at should reflect the later run');
});

// ─────────────────────────────────────────────────────────────────────────────
// 4. Cross-day sanity: two different snapshot_dates each produce their own row.
//    (Guards against overly-aggressive dedup collapsing history.)
// ─────────────────────────────────────────────────────────────────────────────

test('YT SHARED-5: different snapshot_dates each produce their own daily_snapshots row', () => {
  freshDb();
  upsertAccount({ id: 'yt-multiday-acc', name: 'YouTube Multi-Day' });

  const norm = normalizeResult('youtube', makeYouTubeRawResult());

  upsertDailySnapshot({
    accountId: 'yt-multiday-acc',
    platformKey: 'youtube',
    basePlatform: 'youtube',
    snapshotDate: '2026-06-04',
    scrapedAt: '2026-06-04T12:00:00.000Z',
    snapshot: norm,
  });

  upsertDailySnapshot({
    accountId: 'yt-multiday-acc',
    platformKey: 'youtube',
    basePlatform: 'youtube',
    snapshotDate: '2026-06-05',
    scrapedAt: '2026-06-05T12:00:00.000Z',
    snapshot: norm,
  });

  const { n } = getDb().prepare(
    "SELECT COUNT(*) AS n FROM daily_snapshots WHERE account_id = ? AND platform_key = 'youtube'"
  ).get('yt-multiday-acc');

  assert.equal(n, 2,
    'different snapshot_dates must each have their own row — no over-dedup');
});

// ─────────────────────────────────────────────────────────────────────────────
// 5. Unconnected (legacy) path: followers_source absent → payload_json has no
//    followers_source key (or it is undefined/null). The column still nullable.
//    This pins the legacy scrape path stays intact — normalizeResult only
//    carries followers_source when the scraper emitted it.
// ─────────────────────────────────────────────────────────────────────────────

test('YT SHARED-5: unconnected channel (no followers_source) → payload_json.followers_source absent', () => {
  freshDb();
  upsertAccount({ id: 'yt-noconn-acc', name: 'YouTube Unconnected' });

  // Raw result WITHOUT followers_source (the legacy Data-API-only path where
  // stampAnalyticsProvenance found isConfigured() === false).
  const rawLegacy = makeYouTubeRawResult();
  delete rawLegacy.followers_source;

  const normLegacy = normalizeResult('youtube', rawLegacy);
  assert.equal(normLegacy.followers_source, undefined,
    'normalizeResult does not inject a followers_source when the scraper omitted it');

  upsertDailySnapshot({
    accountId: 'yt-noconn-acc',
    platformKey: 'youtube',
    basePlatform: 'youtube',
    snapshotDate: '2026-06-06',
    scrapedAt: '2026-06-06T12:00:00.000Z',
    snapshot: normLegacy,
  });

  const row = getDb().prepare(
    "SELECT payload_json FROM daily_snapshots WHERE account_id = ? AND platform_key = 'youtube'"
  ).get('yt-noconn-acc');

  assert.ok(row, 'row must be written even without followers_source');
  const payload = JSON.parse(row.payload_json);
  // followers_source is either absent or null in the legacy case.
  const src = payload.followers_source;
  assert.ok(src === undefined || src === null,
    'legacy unconnected path: payload_json.followers_source must be absent/null, not a stale value');
});
