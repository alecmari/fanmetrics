'use strict';

// Tests for electron/scraper-drift-canary.js — S4 hardening finding
// D-distribution-25/26: a non-throwing observability canary that surfaces
// silently-broken scrapes (shape drift, baseline zero-spikes, and consecutive
// empty captures) via health_events rows, without ever throwing itself.
//
// Hermetic DB setup mirrors tests/hardening/scrape-run-status.test.js and
// tests/health-events.test.js: a real on-disk SQLite DB bootstrapped per test
// via electron/v2/db/index, with `electron` stubbed before any
// electron-adjacent require.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

// ---------------------------------------------------------------------------
// Hermetic DB setup — must happen BEFORE requiring any electron-adjacent module
// ---------------------------------------------------------------------------
const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'harden-drift-canary-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: {
    app: { getPath: () => TEST_BASE },
    BrowserWindow: { getAllWindows: () => [] },
  },
};

try {
  require.cache[require.resolve('electron-log')] = {
    id: require.resolve('electron-log'),
    filename: require.resolve('electron-log'),
    loaded: true,
    exports: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
  };
} catch (_) { /* not installed — fine */ }

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount, upsertPlatform } = require('../electron/v2/write-models/accounts');
const { insertRun, insertRawResult, STATUS, RUN_TYPE } = require('../electron/v2/write-models/scrape-runs');
const { loadRecentHealthEvents } = require('../electron/v2/write-models/health-events');
const { runDriftCanary, PLATFORM_SHAPE } = require('../electron/scraper-drift-canary');

let _n = 0;
function freshDb() {
  closeDatabase();
  _n++;
  return bootstrap(path.join(TEST_BASE, 'db-' + _n + '.sqlite'));
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

let _seq = 0;
function makeId(prefix) {
  _seq++;
  return `${prefix}-${_seq}-${Date.now()}`;
}

// Seeds `count` successful raw_scrape_results rows for accountId+platformKey,
// each carrying { followers: value } in normalized_json, captured at
// strictly increasing timestamps so ORDER BY captured_at DESC is unambiguous.
function seedBaseline({ accountId, platformKey, basePlatform, count, value }) {
  for (let i = 0; i < count; i++) {
    const runId = makeId('run');
    insertRun({
      id: runId,
      accountId,
      platformKey,
      basePlatform,
      runType: RUN_TYPE.dashboard,
      status: STATUS.success,
      startedAt: `2026-06-${String(10 + i).padStart(2, '0')}T00:00:00.000Z`,
    });
    insertRawResult({
      runId,
      accountId,
      platformKey,
      basePlatform,
      rawJson: { raw: true },
      normalizedJson: { followers: value, monthly_listeners: value },
      capturedAt: `2026-06-${String(10 + i).padStart(2, '0')}T00:00:00.000Z`,
    });
  }
}

function seedAccount(accountId, platformKey, basePlatform) {
  upsertAccount({ id: accountId, name: 'Drift Canary Test Artist' });
  upsertPlatform({ accountId, platformKey, basePlatform });
}

function getHealthEvents(accountId, errorCode) {
  const rows = loadRecentHealthEvents({ limit: 100, accountId }) || [];
  return rows.filter((r) => r.errorCode === errorCode);
}

// ---------------------------------------------------------------------------
// 1. Healthy scrape with a positive baseline → NO health_event.
// ---------------------------------------------------------------------------
test('healthy scrape with a positive baseline produces no health_event', () => {
  freshDb();
  const accountId = makeId('acc');
  const platformKey = 'spotify';
  const basePlatform = 'spotify';
  seedAccount(accountId, platformKey, basePlatform);
  seedBaseline({ accountId, platformKey, basePlatform, count: 5, value: 1000 });

  const result = runDriftCanary({
    accountId,
    platformKey,
    basePlatform,
    normalizedResult: { followers: 1050, monthly_listeners: 1100 },
    runId: makeId('run'),
  });

  assert.deepEqual(result.alarms, [], 'no alarms expected for a healthy in-line scrape');
  const events = getHealthEvents(accountId, 'E_SCRAPE_DRIFT_DETECTED');
  assert.equal(events.length, 0, 'no E_SCRAPE_DRIFT_DETECTED health_event expected');
});

// ---------------------------------------------------------------------------
// 2. Missing required field (spotify without monthly_listeners) → one
//    E_SCRAPE_DRIFT_DETECTED health_event.
// ---------------------------------------------------------------------------
test('missing required field fires one E_SCRAPE_DRIFT_DETECTED health_event', () => {
  freshDb();
  const accountId = makeId('acc');
  const platformKey = 'spotify';
  const basePlatform = 'spotify';
  seedAccount(accountId, platformKey, basePlatform);

  const result = runDriftCanary({
    accountId,
    platformKey,
    basePlatform,
    normalizedResult: { followers: 500 }, // monthly_listeners missing
    runId: makeId('run'),
  });

  assert.equal(result.alarms.length, 1, 'one shape-drift alarm expected');
  assert.equal(result.alarms[0].kind, 'missing_field');
  assert.equal(result.alarms[0].field, 'monthly_listeners');

  const events = getHealthEvents(accountId, 'E_SCRAPE_DRIFT_DETECTED');
  assert.equal(events.length, 1, 'exactly one E_SCRAPE_DRIFT_DETECTED health_event expected');
  assert.equal(events[0].platformKey, platformKey);
  assert.equal(events[0].detail.field, 'monthly_listeners');
  assert.equal(events[0].detail.kind, 'missing_field');
});

// ---------------------------------------------------------------------------
// 3. Zero-spike: >=3 successful baseline rows with followers>0, then current
//    followers:0 → one E_SCRAPE_DRIFT_DETECTED.
// ---------------------------------------------------------------------------
test('zero-spike against a positive baseline fires one E_SCRAPE_DRIFT_DETECTED', () => {
  freshDb();
  const accountId = makeId('acc');
  const platformKey = 'instagram';
  const basePlatform = 'instagram';
  seedAccount(accountId, platformKey, basePlatform);
  seedBaseline({ accountId, platformKey, basePlatform, count: 5, value: 1000 });

  const result = runDriftCanary({
    accountId,
    platformKey,
    basePlatform,
    normalizedResult: { followers: 0, recent_posts: [{ id: 'p1' }] },
    runId: makeId('run'),
  });

  const spikeAlarms = result.alarms.filter((a) => a.kind === 'zero_spike');
  assert.equal(spikeAlarms.length, 1, 'one zero_spike alarm expected');
  assert.equal(spikeAlarms[0].field, 'followers');
  assert.equal(spikeAlarms[0].baseline, 1000);
  assert.equal(spikeAlarms[0].current, 0);

  const events = getHealthEvents(accountId, 'E_SCRAPE_DRIFT_DETECTED');
  assert.equal(events.length, 1, 'exactly one E_SCRAPE_DRIFT_DETECTED health_event expected');
  assert.equal(events[0].detail.kind, 'zero_spike');
  assert.equal(events[0].detail.baseline, 1000);
  assert.equal(events[0].detail.current, 0);
});

// ---------------------------------------------------------------------------
// 4. Fewer than 3 baseline rows + current 0 → NO spike alarm (under-baseline
//    guard); new accounts have no baseline to compare against.
// ---------------------------------------------------------------------------
test('under-baseline guard: fewer than 3 baseline rows suppresses the spike check', () => {
  freshDb();
  const accountId = makeId('acc');
  const platformKey = 'instagram';
  const basePlatform = 'instagram';
  seedAccount(accountId, platformKey, basePlatform);
  // Only 2 baseline rows — below MIN_BASELINE_ROWS (3).
  seedBaseline({ accountId, platformKey, basePlatform, count: 2, value: 1000 });

  const result = runDriftCanary({
    accountId,
    platformKey,
    basePlatform,
    normalizedResult: { followers: 0, recent_posts: [{ id: 'p1' }] },
    runId: makeId('run'),
  });

  const spikeAlarms = result.alarms.filter((a) => a.kind === 'zero_spike');
  assert.equal(spikeAlarms.length, 0, 'no zero_spike alarm expected under the 3-row baseline minimum');

  const events = getHealthEvents(accountId, 'E_SCRAPE_DRIFT_DETECTED');
  assert.equal(events.length, 0, 'no E_SCRAPE_DRIFT_DETECTED health_event expected');
});

// ---------------------------------------------------------------------------
// 5. Last 3 SUCCESSFUL captures all empty (0 posts + no positive followers) →
//    one E_SCRAPE_CONSECUTIVE_EMPTY. Uses append-only raw_scrape_results (the
//    real per-run history) rather than the upsert-per-peer connection_freshness
//    table, so it works on a single-machine (no-mesh) install.
// ---------------------------------------------------------------------------
function seedEmptyRuns({ accountId, platformKey, basePlatform, count }) {
  for (let i = 0; i < count; i++) {
    const runId = makeId('run');
    insertRun({
      id: runId, accountId, platformKey, basePlatform,
      runType: RUN_TYPE.dashboard, status: STATUS.success,
      startedAt: `2026-06-${String(20 + i).padStart(2, '0')}T00:00:00.000Z`,
    });
    insertRawResult({
      runId, accountId, platformKey, basePlatform,
      rawJson: { raw: true },
      normalizedJson: { followers: 0, recent_posts: [] }, // empty capture
      capturedAt: `2026-06-${String(20 + i).padStart(2, '0')}T00:00:00.000Z`,
    });
  }
}

test('3 consecutive empty captures fire one E_SCRAPE_CONSECUTIVE_EMPTY', () => {
  freshDb();
  const accountId = makeId('acc');
  const platformKey = 'tiktok';
  const basePlatform = 'tiktok';
  seedAccount(accountId, platformKey, basePlatform);
  seedEmptyRuns({ accountId, platformKey, basePlatform, count: 3 });

  const result = runDriftCanary({
    accountId,
    platformKey,
    basePlatform,
    normalizedResult: { followers: 0, recent_posts: [] },
    runId: makeId('run'),
  });

  const emptyAlarms = result.alarms.filter((a) => a.kind === 'consecutive_empty');
  assert.equal(emptyAlarms.length, 1, 'one consecutive_empty alarm expected');

  const events = getHealthEvents(accountId, 'E_SCRAPE_CONSECUTIVE_EMPTY');
  assert.equal(events.length, 1, 'exactly one E_SCRAPE_CONSECUTIVE_EMPTY health_event expected');
  assert.equal(events[0].platformKey, platformKey);
});

// 5b. A streaming platform with no posts must NOT be flagged consecutive-empty.
test('streaming platform with empty captures does NOT fire consecutive-empty', () => {
  freshDb();
  const accountId = makeId('acc');
  const platformKey = 'apple';
  const basePlatform = 'apple';
  seedAccount(accountId, platformKey, basePlatform);
  seedEmptyRuns({ accountId, platformKey, basePlatform, count: 3 });

  const result = runDriftCanary({
    accountId, platformKey, basePlatform,
    normalizedResult: { streams: 5 }, runId: makeId('run'),
  });

  assert.equal(result.alarms.filter((a) => a.kind === 'consecutive_empty').length, 0,
    'streaming (posts not required) must not be flagged consecutive-empty');
});

// ---------------------------------------------------------------------------
// 6. Never throws: runDriftCanary({}) and runDriftCanary({ normalizedResult:
//    null }) return without throwing.
// ---------------------------------------------------------------------------
test('never throws: empty args and null normalizedResult return quietly', () => {
  freshDb();

  assert.doesNotThrow(() => {
    const result = runDriftCanary({});
    assert.ok(result && Array.isArray(result.alarms), 'should return a summary object even with no args');
  });

  assert.doesNotThrow(() => {
    const result = runDriftCanary({ normalizedResult: null });
    assert.ok(result && Array.isArray(result.alarms), 'should return a summary object with normalizedResult: null');
  });

  assert.doesNotThrow(() => {
    const result = runDriftCanary({ accountId: 'acc-x', platformKey: 'spotify', basePlatform: 'spotify', normalizedResult: null });
    assert.ok(result && Array.isArray(result.alarms));
  });
});

// ---------------------------------------------------------------------------
// Sanity: PLATFORM_SHAPE export exists and covers the platforms exercised above.
// ---------------------------------------------------------------------------
test('PLATFORM_SHAPE export covers spotify/instagram/tiktok', () => {
  assert.ok(PLATFORM_SHAPE.spotify);
  assert.ok(PLATFORM_SHAPE.instagram);
  assert.ok(PLATFORM_SHAPE.tiktok);
});
