'use strict';

// ---------------------------------------------------------------------------
// U4 (runner level) — the post-scrape findings hook inside _runScraperInternal.
//
// The pipeline itself is proven in tests/findings-runner-pipeline.test.js. What
// is proven HERE is only what that file cannot see: the SEAM.
//
//   1. a successful scrape actually reaches the hook, and rows land in
//      `findings` through the live write model;
//   2. a hook that THROWS does not fail the scrape — the snapshot is already
//      persisted by the time it runs, and nothing may undo that;
//   3. the hook runs AFTER the P1a observations projection, not before. That
//      ordering is load-bearing: the evaluation must see a store this run has
//      already contributed to, so the assertion is on the observed CALL ORDER
//      rather than on the source's line numbers.
//
// All tests are OFFLINE. No live network, no Electron runtime, no browser.
// House style: CommonJS, node:test / node:assert/strict. Harness mirrors
// tests/scraper-runner-demographics-ingest.test.js.
// ---------------------------------------------------------------------------

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const os = require('os');
const fs = require('fs');
const Module = require('module');

// ── DB bootstrap ──────────────────────────────────────────────────────────────
const _DB_TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'runner-findings-'));
const { bootstrap: _dbBootstrap, getDb: _getDb, closeDatabase: _closeDatabase } =
  require('../electron/v2/db/index');
const { upsertAccount: _upsertAccount } = require('../electron/v2/write-models/accounts');

let _dbCounter = 0;
function _freshDb() {
  _closeDatabase();
  _dbCounter++;
  return _dbBootstrap(path.join(_DB_TEST_BASE, `runner-findings-${_dbCounter}.sqlite`));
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
    getPath() { return os.tmpdir(); },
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

let _snapshotSaved = false;

function stubStore(accountId, platforms) {
  const resolved = require.resolve(path.join('..', 'electron', 'store'));
  require.cache[resolved] = {
    id: resolved, filename: resolved, loaded: true,
    exports: {
      isTombstoned: () => false,
      loadSettings: () => ({}),
      loadAccounts: () => ({
        accounts: [{ id: accountId, name: 'Findings Hook Artist', platforms }],
      }),
      saveAnalyticsData: async () => { _snapshotSaved = true; },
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
      COST_ESTIMATES: { instagram: { total: 0 } },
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
  const marker = path.join(os.tmpdir(), 'scraper-runner-findings-hook-test-marker');
  if (!fs.existsSync(marker)) fs.writeFileSync(marker, '{}');
  require.cache[resolved] = {
    id: resolved, filename: resolved, loaded: true,
    exports: { ...real, sharedSessionStoragePath: () => marker },
  };
}

/** Replace one module's exports in the require cache. */
function stubModule(relative, exports) {
  const resolved = require.resolve(path.join('..', relative));
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports };
  return resolved;
}

/** Drop a require-cache override so the REAL module loads again. */
function unstubModule(relative) {
  delete require.cache[require.resolve(path.join('..', relative))];
}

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

// ── Fixture ───────────────────────────────────────────────────────────────────

const ENVELOPE = {
  platform: 'Instagram',
  followers: 4212,
  followers_source: 'graph',
  scraped_at: '2026-06-11T14:00:00.000Z',
  recent_posts: [],
};

const STAMP = '2026-01-01T00:00:00.000Z';

/**
 * A counter crossing the 1,000 rung between two capture days — the cheapest
 * real finding the milestone ladder produces.
 */
function seedCaptureHistory(db, accountId) {
  db.prepare(
    'INSERT INTO releases (id, account_id, persona_id, title, release_type, release_date, canonical_key, payload_json, created_at, updated_at)'
    + " VALUES (?, ?, NULL, ?, 'single', NULL, ?, '{}', ?, ?)"
  ).run(`${accountId}-rel`, accountId, 'Hook Fixture', `ck-${accountId}`, STAMP, STAMP);

  const point = db.prepare(
    'INSERT INTO release_metric_points (release_id, platform_key, captured_at, streams, source, payload_json) VALUES (?, ?, ?, ?, ?, ?)'
  );
  point.run(`${accountId}-rel`, 'spotify', '2026-01-01T12:00:00.000Z', 900, 'test', '{}');
  point.run(`${accountId}-rel`, 'spotify', '2026-01-03T12:00:00.000Z', 1200, 'test', '{}');
}

// ── Tests ─────────────────────────────────────────────────────────────────────

test('U4 seam: a successful scrape reaches the findings hook and rows land in `findings`', async () => {
  _freshDb();
  const accountId = 'runner-findings-1';
  _upsertAccount({ id: accountId, name: 'Findings Hook 1' });
  seedCaptureHistory(_getDb(), accountId);

  const runner = freshRunner(accountId, { instagram: { enabled: true, username: 'hookartist' } });
  setScraper('instagram', async () => ENVELOPE);

  await runner.runScraper(accountId, 'instagram', null, { maxPosts: 5, skipComments: true });

  const rows = _getDb().prepare(
    'SELECT identity_fp, generation, first_seen_generation, superseded_at_generation, findings_root FROM findings'
  ).all();

  assert.ok(rows.length > 0, 'the milestone crossing must be published by the post-scrape hook');
  for (const row of rows) {
    assert.equal(row.generation, 0, 'a first publication takes generation 0');
    assert.equal(row.first_seen_generation, 0);
    assert.equal(row.superseded_at_generation, null);
    assert.match(row.findings_root, /^[0-9a-f]{64}$/);
  }

  uninstallElectronStub();
});

test('U4 seam failure-tolerance: a hook that THROWS still leaves the scrape saved and successful', async () => {
  _freshDb();
  const accountId = 'runner-findings-throw';
  _upsertAccount({ id: accountId, name: 'Findings Hook Throwing' });
  seedCaptureHistory(_getDb(), accountId);

  _snapshotSaved = false;
  let hookCalled = false;
  stubModule('electron/v2/findings/runner', {
    runFindingsEvaluation: () => {
      hookCalled = true;
      throw new Error('Simulated findings evaluation failure');
    },
    ENGINE_PARAMS: Object.freeze({}),
  });

  const runner = freshRunner(accountId, { instagram: { enabled: true, username: 'throwartist' } });
  setScraper('instagram', async () => ENVELOPE);

  let caught = null;
  let result = null;
  try {
    result = await runner.runScraper(accountId, 'instagram', null, { maxPosts: 5, skipComments: true });
  } catch (err) {
    caught = err;
  }

  assert.equal(caught, null, 'a findings failure must never propagate out of the run');
  assert.equal(hookCalled, true, 'the hook was actually reached');
  assert.equal(_snapshotSaved, true, 'the snapshot persisted before the hook ran and stayed persisted');
  assert.ok(result, 'the run still returns its result envelope');

  const count = _getDb().prepare('SELECT COUNT(*) AS n FROM findings').get().n;
  assert.equal(count, 0, 'a throwing hook publishes nothing');

  unstubModule('electron/v2/findings/runner');
  uninstallElectronStub();
});

test('U4 seam ordering: the findings hook runs AFTER the observations projection', async () => {
  _freshDb();
  const accountId = 'runner-findings-order';
  _upsertAccount({ id: accountId, name: 'Findings Hook Order' });
  seedCaptureHistory(_getDb(), accountId);

  /** @type {string[]} */
  const calls = [];

  stubModule('electron/v2/ingest/scrape-observations', {
    projectScrapeObservations: () => {
      calls.push('observations');
      return { ok: true, minted: 0, duplicate: 0, skippedSubjects: 0, capped: 0, failed: 0 };
    },
    MINT_CAP_PER_RUN: 200,
    COLLECTOR_ID: 'scrape',
  });
  stubModule('electron/v2/findings/runner', {
    runFindingsEvaluation: (input) => {
      calls.push('findings');
      // The seam's contract: the caller mints the instant, because nothing
      // downstream of it reads a clock.
      assert.equal(input.accountId, accountId);
      assert.match(String(input.publishedAt), /^\d{4}-\d{2}-\d{2}T/);
      return { ok: true, status: 'ok', published: 0, generation: 0, findingsRoot: 'x'.repeat(64) };
    },
    ENGINE_PARAMS: Object.freeze({}),
  });

  const runner = freshRunner(accountId, { instagram: { enabled: true, username: 'orderartist' } });
  setScraper('instagram', async () => ENVELOPE);

  await runner.runScraper(accountId, 'instagram', null, { maxPosts: 5, skipComments: true });

  assert.deepEqual(calls, ['observations', 'findings'],
    'the projection must contribute to the store BEFORE the evaluation reads it');

  unstubModule('electron/v2/ingest/scrape-observations');
  unstubModule('electron/v2/findings/runner');
  uninstallElectronStub();
});
