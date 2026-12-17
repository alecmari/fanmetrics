'use strict';

// SHARED-5 (TikTok) — full normalizeResult → upsertDailySnapshot transport chain.
//
// Parity gap closed:
//   docs/oauth-migration/parity/tiktok.md §3 + §4 say:
//     scrape()
//       → normalizeResult('tiktok', rawResult)
//       → upsertDailySnapshot({ snapshot: normalizedResult })
//       → daily_snapshots.payload_json = full normalizedResult
//
//   tiktok.md §4 says followers_source is stored inside payload_json (NOT a
//   dedicated column); the dashboard read model surfaces followersSource from
//   there (dashboard-read-model.js lines 121-122).
//
//   SHARED-5 requires: "Envelope → mirrors: normalizeResult → saveAnalyticsData
//   → daily_snapshots write the documented columns; assert against the parity
//   ingest table. Provenance inside payload_json is untested at DB level."
//
// What this test pins:
//   1. scrape() with a fresh-creds fake client → raw result has followers_source='exact'
//   2. normalizeResult('tiktok', rawResult) preserves followers_source='exact'
//   3. upsertDailySnapshot with the normalized result → daily_snapshots row created
//   4. Reading daily_snapshots.payload_json back: JSON.parse reveals followers_source='exact'
//   5. Double write (same account_id + snapshot_date) → still exactly 1 row (DO UPDATE)
//      and payload_json still has followers_source='exact' after the second write
//
// ALL tests are OFFLINE — fixture JSON only; NO live platform/network calls.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

// ─────────────────────────────────────────────────────────────────────────────
// Fixtures
// ─────────────────────────────────────────────────────────────────────────────
const FIXTURES = path.join(__dirname, 'fixtures', 'tiktok');
const FX_USER_INFO = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'user-info.json'), 'utf8'));
const FX_VIDEO_PAGE1 = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'video-list-page1.json'), 'utf8'));

// ─────────────────────────────────────────────────────────────────────────────
// Bootstrap isolated SQLite DB (same pattern as connector-tiktok-idem-db.test.js)
// ─────────────────────────────────────────────────────────────────────────────
const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'tt-transport-chain-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const { upsertDailySnapshot } = require('../electron/v2/write-models/snapshots');
const normalizeResult = require('../src/utils/normalize');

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
// Fake TikTok Display API client — returns fixture data, no network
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

const TEST_OPEN_ID = 'tt_transport_chain_open_id';
const SNAPSHOT_DATE = '2026-06-11';
const SCRAPED_AT = '2026-06-11T10:00:00.000Z';

// ─────────────────────────────────────────────────────────────────────────────
// Clear require cache for tiktok scraper between tests
// ─────────────────────────────────────────────────────────────────────────────
function clearScraperCache() {
  const keys = Object.keys(require.cache).filter(
    k => k.includes('scrapers/tiktok') &&
         !k.includes('tiktok-client') &&
         !k.includes('tiktok-posts') &&
         !k.includes('tiktok-profile') &&
         !k.includes('tiktok-browser') &&
         !k.includes('tiktok-comments')
  );
  keys.forEach(k => { delete require.cache[k]; });
}

// ─────────────────────────────────────────────────────────────────────────────
// SHARED-5 (TikTok) — Test 1:
// scrape() → normalizeResult() preserves followers_source='exact' in envelope
// ─────────────────────────────────────────────────────────────────────────────
test('SHARED-5 (TikTok): normalizeResult preserves followers_source="exact" from scrape() envelope', async () => {
  clearScraperCache();
  const { scrape } = require('../src/scrapers/tiktok');
  const rawResult = await scrape(
    { platform: { openId: TEST_OPEN_ID, username: 'testartist' }, maxPosts: 20 },
    { client: makeFakeClient() }
  );

  // Precondition: raw scrape result has followers_source='exact'
  assert.equal(rawResult.followers_source, 'exact',
    'precondition: scrape() must set followers_source to "exact" for the Display API path');

  // Transport step: normalizeResult must preserve followers_source
  const normalized = normalizeResult('tiktok', rawResult);
  assert.equal(normalized.followers_source, 'exact',
    'normalizeResult must preserve followers_source="exact" in the envelope');
  assert.ok(normalized.followers > 0,
    'normalizeResult must preserve a non-zero follower count');
});

// ─────────────────────────────────────────────────────────────────────────────
// SHARED-5 (TikTok) — Test 2:
// upsertDailySnapshot writes normalizedResult into payload_json; reading it
// back from SQLite confirms followers_source='exact' is persisted at DB level.
// ─────────────────────────────────────────────────────────────────────────────
test('SHARED-5 (TikTok): upsertDailySnapshot writes followers_source="exact" into daily_snapshots.payload_json', async () => {
  freshDb();
  upsertAccount({ id: 'acc-tt-transport-1', name: 'TikTok Transport Chain Test 1' });

  clearScraperCache();
  const { scrape } = require('../src/scrapers/tiktok');
  const rawResult = await scrape(
    { platform: { openId: TEST_OPEN_ID, username: 'testartist' }, maxPosts: 20 },
    { client: makeFakeClient() }
  );

  const normalized = normalizeResult('tiktok', rawResult);

  // The transport chain: normalizedResult → upsertDailySnapshot
  upsertDailySnapshot({
    accountId: 'acc-tt-transport-1',
    platformKey: 'tiktok',
    basePlatform: 'tiktok',
    snapshotDate: SNAPSHOT_DATE,
    scrapedAt: SCRAPED_AT,
    snapshot: normalized,
  });

  // Read back from SQLite and assert payload_json contains followers_source='exact'
  const row = getDb()
    .prepare(`
      SELECT payload_json
      FROM daily_snapshots
      WHERE account_id = ? AND platform_key = ? AND snapshot_date = ?
    `)
    .get('acc-tt-transport-1', 'tiktok', SNAPSHOT_DATE);

  assert.ok(row, 'daily_snapshots must have a row after upsertDailySnapshot');
  assert.ok(row.payload_json, 'daily_snapshots.payload_json must not be null/empty');

  const payload = JSON.parse(row.payload_json);
  assert.equal(payload.followers_source, 'exact',
    'SHARED-5: daily_snapshots.payload_json must contain followers_source="exact" ' +
    '(tiktok.md §4 says this is how provenance is surfaced by the dashboard read model)');
  assert.ok(typeof payload.followers === 'number' && payload.followers > 0,
    'payload_json must contain non-zero followers');
});

// ─────────────────────────────────────────────────────────────────────────────
// SHARED-5 (TikTok) — Test 3:
// Double write (idempotency): calling upsertDailySnapshot twice with identical
// account_id + snapshot_date → exactly 1 row (DO UPDATE), and the second write
// must not overwrite followers_source with a different value or null it out.
// This is the idempotency component of SHARED-5 at DB level for payload_json.
// ─────────────────────────────────────────────────────────────────────────────
test('SHARED-5 (TikTok): double upsertDailySnapshot → 1 row, payload_json.followers_source still "exact" after DO UPDATE', async () => {
  freshDb();
  upsertAccount({ id: 'acc-tt-transport-2', name: 'TikTok Transport Chain Test 2' });

  clearScraperCache();
  const { scrape } = require('../src/scrapers/tiktok');
  const rawResult = await scrape(
    { platform: { openId: TEST_OPEN_ID, username: 'testartist' }, maxPosts: 20 },
    { client: makeFakeClient() }
  );

  const normalized = normalizeResult('tiktok', rawResult);

  // First write
  upsertDailySnapshot({
    accountId: 'acc-tt-transport-2',
    platformKey: 'tiktok',
    basePlatform: 'tiktok',
    snapshotDate: SNAPSHOT_DATE,
    scrapedAt: SCRAPED_AT,
    snapshot: normalized,
  });

  const after1 = getDb()
    .prepare('SELECT COUNT(*) AS n FROM daily_snapshots WHERE account_id = ?')
    .get('acc-tt-transport-2');
  assert.equal(after1.n, 1, 'after first write: must have exactly 1 daily_snapshots row');

  // Second write with identical inputs
  upsertDailySnapshot({
    accountId: 'acc-tt-transport-2',
    platformKey: 'tiktok',
    basePlatform: 'tiktok',
    snapshotDate: SNAPSHOT_DATE,
    scrapedAt: SCRAPED_AT,
    snapshot: normalized,
  });

  const after2 = getDb()
    .prepare('SELECT COUNT(*) AS n FROM daily_snapshots WHERE account_id = ?')
    .get('acc-tt-transport-2');
  assert.equal(after2.n, 1,
    'after second write same day: must still have exactly 1 row (DO UPDATE, not INSERT)');

  // Read back after DO UPDATE and confirm payload_json is intact
  const row = getDb()
    .prepare(`
      SELECT payload_json
      FROM daily_snapshots
      WHERE account_id = ? AND platform_key = ? AND snapshot_date = ?
    `)
    .get('acc-tt-transport-2', 'tiktok', SNAPSHOT_DATE);

  assert.ok(row && row.payload_json, 'row with payload_json must exist after double write');

  const payload = JSON.parse(row.payload_json);
  assert.equal(payload.followers_source, 'exact',
    'SHARED-5: after DO UPDATE, payload_json.followers_source must still be "exact" — ' +
    'the upsert must not clobber provenance');
});
