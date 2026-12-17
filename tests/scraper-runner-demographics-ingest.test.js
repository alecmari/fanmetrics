'use strict';

// scraper-runner demographics ingest — SHARED-7 / IG-PROV-1 (runner level).
//
// Verifies that _runScraperInternal's generic envelope-shape demographics hook
// (the `rawResult.demographics_source === 'api'` guard) correctly writes rows
// into the real audience_demographics + audience_geo tables via the live DB.
//
// Tests:
//   1. IG fixture envelope → audience_demographics + audience_geo rows with
//      source='api' and platform_key='instagram'.
//   2. Idempotency: run twice with same envelope → no duplicate rows
//      (ON CONFLICT DO UPDATE — latest-wins).
//   3. Envelope WITHOUT demographics keys → zero audience writes.
//   4. demographics write-model throwing → scrape result still saved
//      (failure-tolerance: demographics error must not fail the run).
//
// All tests are OFFLINE. No live network, no Electron runtime, no browser.
// House style: CommonJS, node:test / node:assert/strict.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const os = require('os');
const fs = require('fs');
const Module = require('module');

// ── DB bootstrap ──────────────────────────────────────────────────────────────
// Bootstrap a real SQLite DB (same pattern as connector-instagram-ingest.test.js)
// so we can assert actual rows written by the live write-models.
const _DB_TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'runner-demo-ingest-'));
const { bootstrap: _dbBootstrap, getDb: _getDb, closeDatabase: _closeDatabase } =
  require('../electron/v2/db/index');
const { upsertAccount: _upsertAccount } = require('../electron/v2/write-models/accounts');

let _dbCounter = 0;
function _freshDb() {
  _closeDatabase();
  _dbCounter++;
  return _dbBootstrap(path.join(_DB_TEST_BASE, `runner-demo-${_dbCounter}.sqlite`));
}

process.on('exit', () => {
  try { _closeDatabase(); } catch (_) {}
  try { fs.rmSync(_DB_TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

// ── Electron shim ─────────────────────────────────────────────────────────────
const origResolve = Module._resolveFilename;
const origLoad = Module._load;

const electronStub = {
  app: {
    getPath(kind) {
      if (kind === 'userData') return os.tmpdir();
      return os.tmpdir();
    },
  },
  BrowserWindow: {
    getAllWindows() { return []; },
  },
};

function installElectronStub() {
  Module._resolveFilename = function patched(request, parent, ...rest) {
    if (request === 'electron') return request;
    return origResolve.call(this, request, parent, ...rest);
  };
  Module._load = function patched(request, parent, ...rest) {
    if (request === 'electron') return electronStub;
    return origLoad.call(this, request, parent, ...rest);
  };
}

function uninstallElectronStub() {
  Module._resolveFilename = origResolve;
  Module._load = origLoad;
}

// ── Stub helpers ──────────────────────────────────────────────────────────────

function setScraper(basePlatform, impl) {
  const resolved = require.resolve(path.join('..', 'src', 'scrapers', `${basePlatform}.js`));
  require.cache[resolved] = {
    id: resolved, filename: resolved, loaded: true,
    exports: { scrape: impl },
  };
}

function stubStore(accountId, platforms) {
  const resolved = require.resolve(path.join('..', 'electron', 'store'));
  require.cache[resolved] = {
    id: resolved, filename: resolved, loaded: true,
    exports: {
      isTombstoned: () => false,
      loadSettings: () => ({}),
      loadAccounts: () => ({
        accounts: [{
          id: accountId,
          name: 'Demo Test Artist',
          platforms,
        }],
      }),
      saveAnalyticsData: async () => {},
      loadLatestData: () => null,
      updateAccount: async () => {},
    },
  };
}

function stubUsageTracker() {
  const resolved = require.resolve(path.join('..', 'electron', 'usage-tracker'));
  require.cache[resolved] = {
    id: resolved, filename: resolved, loaded: true,
    exports: {
      COST_ESTIMATES: { instagram: { total: 0 }, facebook: { total: 0 } },
      logScrapeRun: () => {},
    },
  };
}

function stubMirror() {
  const resolved = require.resolve(path.join('..', 'electron', 'v2', 'ingest', 'scrape-runs-mirror'));
  require.cache[resolved] = {
    id: resolved, filename: resolved, loaded: true,
    exports: {
      mirrorInsertRun: () => {},
      mirrorFinishRun: () => {},
      mirrorInsertRawResult: () => {},
      RUN_TYPE: { dashboard: 'dashboard', comments: 'comments', scheduled: 'scheduled', bulk: 'bulk' },
      STATUS: { success: 'success', failed: 'failed', cancelled: 'cancelled', running: 'running' },
    },
  };
}

function stubCommentsRunner() {
  const resolved = require.resolve(path.join('..', 'electron', 'comments-runner'));
  require.cache[resolved] = {
    id: resolved, filename: resolved, loaded: true,
    exports: { runCommentsScrape: async () => {} },
  };
}

function stubSessionsShared() {
  const resolved = require.resolve(path.join('..', 'electron', 'sessions'));
  const real = require(resolved);
  const marker = path.join(os.tmpdir(), 'scraper-runner-demo-ingest-test-marker');
  if (!fs.existsSync(marker)) fs.writeFileSync(marker, '{}');
  require.cache[resolved] = {
    id: resolved, filename: resolved, loaded: true,
    exports: { ...real, sharedSessionStoragePath: () => marker },
  };
}

// Creates a fresh scraper-runner (re-requires, clearing module cache entry) so
// module-level in-flight maps start clean for each test.
function freshRunner(accountId, platforms) {
  installElectronStub();
  stubStore(accountId, platforms);
  stubUsageTracker();
  stubMirror();
  stubCommentsRunner();
  stubSessionsShared();
  delete require.cache[require.resolve('../electron/scraper-runner')];
  return require('../electron/scraper-runner');
}

// ── Fixtures ──────────────────────────────────────────────────────────────────
// Canonical IG demographics envelope emitted by src/scrapers/instagram.js when
// Meta returns follower_demographics data (matches connector-instagram-ingest.test.js).
const IG_DEMO_ENVELOPE = {
  platform: 'Instagram',
  followers: 45230,
  followers_source: 'graph',
  demographics_source: 'api',
  scraped_at: '2026-06-11T14:00:00.000Z',
  demographics: {
    age: { '18-24': 24, '25-34': 41, '35-44': 18, '45-54': 9, '55-64': 6, '65+': 2 },
    gender: { F: 52, M: 46, U: 2 },
  },
  geo: {
    countries: [
      { code: 'US', name: 'US', listeners: 410 },
      { code: 'GB', name: 'GB', listeners: 190 },
      { code: 'DE', name: 'DE', listeners: 120 },
      { code: 'CA', name: 'CA', listeners: 80 },
    ],
    cities: [
      { code: null, name: 'London, England', region: null, listeners: 95 },
      { code: null, name: 'New York, New York', region: null, listeners: 88 },
      { code: null, name: 'Berlin, Berlin', region: null, listeners: 60 },
    ],
  },
  recent_posts: [],
};

// Envelope WITHOUT demographics — simulates the suppressed / non-IG case.
const PLAIN_ENVELOPE = {
  platform: 'Instagram',
  followers: 100,
  followers_source: 'graph',
  recent_posts: [],
  // NO demographics_source, NO demographics, NO geo
};

// Expected row counts from IG_DEMO_ENVELOPE:
// age: 6 buckets, gender: 3 buckets → 9 demographic rows
// countries: 4, cities: 3 → 7 geo rows
const EXPECTED_DEMO_ROWS = 9;
const EXPECTED_GEO_ROWS = 7;

// ── Tests ─────────────────────────────────────────────────────────────────────

test('SHARED-7/IG-PROV-1: IG envelope → audience_demographics + audience_geo rows with source="api"', async () => {
  _freshDb();
  const accountId = 'runner-demo-1-acc';
  _upsertAccount({ id: accountId, name: 'Runner Demo 1' });

  const runner = freshRunner(accountId, {
    instagram: { enabled: true, username: 'testartist' },
  });

  setScraper('instagram', async () => IG_DEMO_ENVELOPE);

  await runner.runScraper(accountId, 'instagram', null, { maxPosts: 5, skipComments: true });

  const db = _getDb();

  // audience_demographics rows
  const demoRows = db.prepare(
    "SELECT dimension, bucket, pct, source FROM audience_demographics WHERE account_id = ? AND platform_key = 'instagram'"
  ).all(accountId);

  assert.equal(demoRows.length, EXPECTED_DEMO_ROWS,
    `expected ${EXPECTED_DEMO_ROWS} audience_demographics rows; got ${demoRows.length}`);

  for (const row of demoRows) {
    assert.equal(row.source, 'api',
      `all demographic rows must have source='api'; got '${row.source}' for ${row.dimension}/${row.bucket}`);
  }

  const r1824 = demoRows.find(r => r.dimension === 'age' && r.bucket === '18-24');
  assert.ok(r1824, 'age/18-24 row must be present');
  assert.equal(r1824.pct, 24, 'age/18-24 pct must match fixture');

  // audience_geo rows
  const geoRows = db.prepare(
    "SELECT scope, code, name, listeners, source FROM audience_geo WHERE account_id = ? AND platform_key = 'instagram'"
  ).all(accountId);

  assert.equal(geoRows.length, EXPECTED_GEO_ROWS,
    `expected ${EXPECTED_GEO_ROWS} audience_geo rows; got ${geoRows.length}`);

  for (const row of geoRows) {
    assert.equal(row.source, 'api',
      `all geo rows must have source='api'; got '${row.source}' for ${row.scope}/${row.name}`);
  }

  const us = geoRows.find(r => r.scope === 'country' && r.code === 'US');
  assert.ok(us, 'US country row must be present');
  assert.equal(us.listeners, 410, 'US listeners must match fixture');

  uninstallElectronStub();
});

test('SHARED-7/IG-PROV-1 idempotency: running twice with same envelope produces no duplicate rows', async () => {
  _freshDb();
  const accountId = 'runner-demo-idem-acc';
  _upsertAccount({ id: accountId, name: 'Runner Demo Idempotency' });

  const runner = freshRunner(accountId, {
    instagram: { enabled: true, username: 'idempotent_artist' },
  });

  setScraper('instagram', async () => IG_DEMO_ENVELOPE);

  // Run 1
  await runner.runScraper(accountId, 'instagram', null, { maxPosts: 5, skipComments: true });

  const db = _getDb();
  const demoAfterR1 = db.prepare(
    "SELECT COUNT(*) AS n FROM audience_demographics WHERE account_id = ? AND platform_key = 'instagram'"
  ).get(accountId).n;
  const geoAfterR1 = db.prepare(
    "SELECT COUNT(*) AS n FROM audience_geo WHERE account_id = ? AND platform_key = 'instagram'"
  ).get(accountId).n;

  assert.equal(demoAfterR1, EXPECTED_DEMO_ROWS,
    `audience_demographics after run 1 must have ${EXPECTED_DEMO_ROWS} rows`);
  assert.equal(geoAfterR1, EXPECTED_GEO_ROWS,
    `audience_geo after run 1 must have ${EXPECTED_GEO_ROWS} rows`);

  // Run 2 — same envelope, same captured_at (scraped_at unchanged in fixture)
  // ON CONFLICT DO UPDATE → no new rows, same count.
  const runner2 = freshRunner(accountId, {
    instagram: { enabled: true, username: 'idempotent_artist' },
  });
  setScraper('instagram', async () => IG_DEMO_ENVELOPE);
  await runner2.runScraper(accountId, 'instagram', null, { maxPosts: 5, skipComments: true });

  const demoAfterR2 = db.prepare(
    "SELECT COUNT(*) AS n FROM audience_demographics WHERE account_id = ? AND platform_key = 'instagram'"
  ).get(accountId).n;
  const geoAfterR2 = db.prepare(
    "SELECT COUNT(*) AS n FROM audience_geo WHERE account_id = ? AND platform_key = 'instagram'"
  ).get(accountId).n;

  assert.equal(demoAfterR2, EXPECTED_DEMO_ROWS,
    `audience_demographics after run 2 must still be ${EXPECTED_DEMO_ROWS} rows (DO UPDATE — no duplicates)`);
  assert.equal(geoAfterR2, EXPECTED_GEO_ROWS,
    `audience_geo after run 2 must still be ${EXPECTED_GEO_ROWS} rows (DO UPDATE — no duplicates)`);

  uninstallElectronStub();
});

test('SHARED-7: envelope without demographics_source → zero audience_demographics + audience_geo writes', async () => {
  _freshDb();
  const accountId = 'runner-demo-no-demo-acc';
  _upsertAccount({ id: accountId, name: 'Runner No Demographics' });

  const runner = freshRunner(accountId, {
    instagram: { enabled: true, username: 'no_demo_artist' },
  });

  setScraper('instagram', async () => PLAIN_ENVELOPE);

  await runner.runScraper(accountId, 'instagram', null, { maxPosts: 5, skipComments: true });

  const db = _getDb();
  const demoCount = db.prepare(
    "SELECT COUNT(*) AS n FROM audience_demographics WHERE account_id = ?"
  ).get(accountId).n;
  const geoCount = db.prepare(
    "SELECT COUNT(*) AS n FROM audience_geo WHERE account_id = ?"
  ).get(accountId).n;

  assert.equal(demoCount, 0,
    'no audience_demographics rows when envelope lacks demographics_source');
  assert.equal(geoCount, 0,
    'no audience_geo rows when envelope lacks demographics_source');

  uninstallElectronStub();
});

test('SHARED-7 failure-tolerance: demographics write-model throwing → scrape result still saved', async () => {
  // This test stubs ingestInstagramDemographics to throw synchronously and
  // asserts that the run still resolves (saveAnalyticsData succeeded) rather
  // than propagating the error.
  _freshDb();
  const accountId = 'runner-demo-fail-acc';
  _upsertAccount({ id: accountId, name: 'Runner Demographics Failure' });

  // Track whether saveAnalyticsData was called (proxy for "snapshot written").
  let snapshotSaved = false;
  const storeResolved = require.resolve(path.join('..', 'electron', 'store'));
  require.cache[storeResolved] = {
    id: storeResolved, filename: storeResolved, loaded: true,
    exports: {
      isTombstoned: () => false,
      loadSettings: () => ({}),
      loadAccounts: () => ({
        accounts: [{
          id: accountId,
          name: 'Runner Demographics Failure',
          platforms: { instagram: { enabled: true, username: 'fail_artist' } },
        }],
      }),
      saveAnalyticsData: async () => { snapshotSaved = true; },
      loadLatestData: () => null,
      updateAccount: async () => {},
    },
  };

  // Stub the ingest module to throw so we can verify failure-tolerance.
  const ingestResolved = require.resolve(
    path.join('..', 'electron', 'v2', 'ingest', 'instagram-demographics')
  );
  require.cache[ingestResolved] = {
    id: ingestResolved, filename: ingestResolved, loaded: true,
    exports: {
      ingestInstagramDemographics: () => {
        throw new Error('Simulated demographics write failure');
      },
    },
  };

  installElectronStub();
  stubUsageTracker();
  stubMirror();
  stubCommentsRunner();
  stubSessionsShared();
  delete require.cache[require.resolve('../electron/scraper-runner')];
  const runner = require('../electron/scraper-runner');

  setScraper('instagram', async () => IG_DEMO_ENVELOPE);

  let caughtErr = null;
  let runResult = null;
  try {
    runResult = await runner.runScraper(accountId, 'instagram', null, {
      maxPosts: 5,
      skipComments: true,
    });
  } catch (e) {
    caughtErr = e;
  }

  // The run must NOT propagate the demographics failure.
  assert.ok(!caughtErr,
    `runScraper must not throw when demographics ingest fails; got: ${caughtErr && caughtErr.message}`);

  // The snapshot save must have occurred (normal run path was not aborted).
  assert.ok(snapshotSaved,
    'saveAnalyticsData must be called even when demographics ingest throws');

  // The run result should be present (normalizeResult of the plain envelope).
  assert.ok(runResult !== null,
    'runScraper must return the normalized result even when demographics ingest fails');

  // Clean up the injected ingest stub so subsequent tests get the real module.
  delete require.cache[ingestResolved];
  uninstallElectronStub();
});
