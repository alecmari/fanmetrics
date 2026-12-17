'use strict';

// PARITY-CRITERIA TW-PROV-1 (DB-level ingest)
//
// The parity contract for Twitch mandates:
//   base_platform = 'twitch'   (lowercase)
//   platform_key  = 'twitch'   (lowercase)
// in daily_snapshots after mirrorDailySnapshot / upsertDailySnapshot is called.
//
// The scraper returns platform:'Twitch' (capital T) in the raw envelope but the
// ingest layer (scraper-runner → mirrorDailySnapshot → upsertDailySnapshot) uses
// the caller-supplied lowercase 'twitch' key from accounts.platforms, NOT from
// rawResult.platform.  These tests verify:
//   1) platform_key='twitch'  and base_platform='twitch'  are written to the DB.
//   2) followers_source from the scraper payload is preserved in payload_json.
//   3) A 'Twitch' (capital-T) raw platform string does NOT pollute platform_key
//      or base_platform in the DB row.
//
// No live network.  No Electron runtime (electron stub via require.cache).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'twitch-ingest-'));

// Stub electron before any v2 module is required.
require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

// Suppress electron-log used by mirror.js.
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
  return bootstrap(path.join(TEST_BASE, `twitch-ingest-${_counter}.sqlite`));
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

// ─────────────────────────────────────────────────────────────────────────────
// TW-PROV-1 (DB): platform_key and base_platform written as 'twitch' (lowercase)
// even when the raw scraper envelope carries platform:'Twitch' (capital T).
// ─────────────────────────────────────────────────────────────────────────────
test('TW-PROV-1: upsertDailySnapshot stores platform_key=twitch and base_platform=twitch', () => {
  freshDb();
  upsertAccount({ id: 'tw-prov-1', name: 'Twitch Test Artist' });

  // Simulate the normalized result after normalizeResult('twitch', rawResult) —
  // scraper returns platform:'Twitch' but scraper-runner calls normalizeResult
  // with the lowercase key; the DB write uses platformKey/basePlatform from
  // the caller arg, not from the snapshot object.
  const snapshot = {
    platform: 'Twitch',        // capital T — as returned by the scraper
    username: 'teststreamer',
    followers: 42753,
    followers_source: 'exact',
    viewers: null,
    is_live: false,
    profile_url: 'https://www.twitch.tv/teststreamer',
    avg_views_recent: 0,
    recent_posts_sampled: 0,
    recent_posts: [],
  };

  upsertDailySnapshot({
    accountId: 'tw-prov-1',
    platformKey: 'twitch',      // lowercase — as passed by scraper-runner
    basePlatform: 'twitch',     // lowercase — derived via getBasePlatform('twitch')
    snapshotDate: '2026-06-11',
    scrapedAt: '2026-06-11T12:00:00.000Z',
    snapshot,
  });

  const row = getDb()
    .prepare('SELECT platform_key, base_platform, followers, payload_json FROM daily_snapshots WHERE account_id = ?')
    .get('tw-prov-1');

  assert.ok(row, 'daily_snapshots row must exist after upsert');
  assert.equal(row.platform_key, 'twitch',
    'platform_key must be lowercase twitch (not Twitch) — scraper-runner always passes lowercase key');
  assert.equal(row.base_platform, 'twitch',
    'base_platform must be lowercase twitch — derived from getBasePlatform(platformKey)');
  assert.equal(row.followers, 42753,
    'followers column must reflect the snapshot value');

  const payload = JSON.parse(row.payload_json);
  assert.equal(payload.followers_source, 'exact',
    'followers_source=exact must be preserved in payload_json after upsert');
});

// ─────────────────────────────────────────────────────────────────────────────
// TW-PROV-1 (DB): followers_source=unknown preserved in payload_json
// ─────────────────────────────────────────────────────────────────────────────
test('TW-PROV-1: upsertDailySnapshot preserves followers_source=unknown in payload_json', () => {
  freshDb();
  upsertAccount({ id: 'tw-prov-2', name: 'Twitch Test Artist Unknown' });

  const snapshot = {
    platform: 'Twitch',
    username: 'teststreamer',
    followers: 0,
    followers_source: 'unknown',
    viewers: null,
    is_live: false,
    profile_url: 'https://www.twitch.tv/teststreamer',
    avg_views_recent: 0,
    recent_posts_sampled: 0,
    recent_posts: [],
  };

  upsertDailySnapshot({
    accountId: 'tw-prov-2',
    platformKey: 'twitch',
    basePlatform: 'twitch',
    snapshotDate: '2026-06-11',
    scrapedAt: '2026-06-11T12:00:00.000Z',
    snapshot,
  });

  const row = getDb()
    .prepare('SELECT platform_key, base_platform, payload_json FROM daily_snapshots WHERE account_id = ?')
    .get('tw-prov-2');

  assert.ok(row, 'daily_snapshots row must exist');
  assert.equal(row.platform_key, 'twitch',
    'platform_key must be lowercase twitch');
  assert.equal(row.base_platform, 'twitch',
    'base_platform must be lowercase twitch');

  const payload = JSON.parse(row.payload_json);
  assert.equal(payload.followers_source, 'unknown',
    'followers_source=unknown must be preserved in payload_json');
});

// ─────────────────────────────────────────────────────────────────────────────
// TW-PROV-1 (DB): capital-T 'Twitch' in snapshot.platform does NOT pollute
// the platform_key or base_platform DB columns.
// ─────────────────────────────────────────────────────────────────────────────
test('TW-PROV-1: capital-T Twitch in snapshot.platform does not leak into platform_key or base_platform', () => {
  freshDb();
  upsertAccount({ id: 'tw-prov-3', name: 'Twitch Casing Test' });

  // Deliberately pass platform:'Twitch' (capital T) in the snapshot object to
  // confirm the DB columns are driven by the caller-supplied platformKey arg,
  // not by snapshot.platform.
  const snapshot = {
    platform: 'Twitch',   // capital T — exactly as the scraper returns it
    followers: 1000,
    followers_source: 'exact',
    recent_posts: [],
  };

  upsertDailySnapshot({
    accountId: 'tw-prov-3',
    platformKey: 'twitch',   // lowercase — caller always passes lowercase
    basePlatform: 'twitch',
    snapshotDate: '2026-06-11',
    scrapedAt: '2026-06-11T10:00:00.000Z',
    snapshot,
  });

  const row = getDb()
    .prepare('SELECT platform_key, base_platform FROM daily_snapshots WHERE account_id = ?')
    .get('tw-prov-3');

  assert.ok(row, 'row must exist');
  assert.notEqual(row.platform_key, 'Twitch',
    'platform_key must NOT be capital-T Twitch — must always be lowercase');
  assert.notEqual(row.base_platform, 'Twitch',
    'base_platform must NOT be capital-T Twitch — must always be lowercase');
  assert.equal(row.platform_key, 'twitch',
    'platform_key must be lowercase twitch');
  assert.equal(row.base_platform, 'twitch',
    'base_platform must be lowercase twitch');
});
