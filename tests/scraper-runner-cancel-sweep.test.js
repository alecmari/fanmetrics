'use strict';

// Verifies the orphaned-run cancel fix:
//
//   (a) cancelScrapesForAccount marks an account's 'running' DB rows terminal
//       even when _activeRuns has NO entry for them (orphaned after a reload).
//   (b) cancelAllScrapes sweeps ALL running rows to 'cancelled' regardless of
//       whether _activeRuns contains them.
//   (c) After cancel, loadActivity no longer reports the cancelled rows as
//       in-flight — the UI "stuck loading" state clears.
//
// All three cases simulate the post-reload scenario: _activeRuns is empty
// (module just reinitialized) but 'running' rows exist in the DB because the
// scraper was hung/orphaned.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'cancel-sweep-'));

// Electron shim — scraper-runner requires BrowserWindow at top-level.
const origLoad = Module._load;
const origResolve = Module._resolveFilename;
function installElectronShim() {
  Module._resolveFilename = function (req, parent, ...rest) {
    if (req === 'electron') return req;
    return origResolve.call(this, req, parent, ...rest);
  };
  Module._load = function (req, parent, ...rest) {
    if (req === 'electron') return {
      app: { getPath: () => TEST_BASE },
      BrowserWindow: { getAllWindows: () => [] },
    };
    return origLoad.call(this, req, parent, ...rest);
  };
}
function removeElectronShim() {
  Module._resolveFilename = origResolve;
  Module._load = origLoad;
}

// Bootstrap a fresh SQLite DB for each test so runs don't cross-contaminate.
let _dbCounter = 0;
let _db, _bootstrap, _closeDatabase;

function freshDb() {
  if (_closeDatabase) { try { _closeDatabase(); } catch (_) {} }
  // Re-require db/index freshly so getDbSafe() points at the new file.
  const dbIndexPath = require.resolve('../electron/v2/db/index');
  delete require.cache[dbIndexPath];
  // Also clear the db-safe helper so it picks up the new connection.
  const dbSafePath = require.resolve('../electron/v2/db/helpers/db-safe');
  delete require.cache[dbSafePath];
  const dbIndex = require('../electron/v2/db/index');
  _bootstrap = dbIndex.bootstrap;
  _closeDatabase = dbIndex.closeDatabase;
  _db = _bootstrap(path.join(TEST_BASE, `sweep-${++_dbCounter}.sqlite`));
  return _db;
}

function getDb() {
  // Always re-require so we get the active connection.
  return require('../electron/v2/db/index').getDb();
}

process.on('exit', () => {
  try { if (_closeDatabase) _closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

// Stubs that scraper-runner needs at module load time.
function stubDeps() {
  // store
  const storePath = require.resolve('../electron/store');
  require.cache[storePath] = {
    id: storePath, filename: storePath, loaded: true,
    exports: {
      isTombstoned: () => false,
      loadSettings: () => ({}),
      loadAccounts: () => ({ accounts: [] }),
      saveAnalyticsData: async () => {},
    },
  };
  // usage-tracker
  const usagePath = require.resolve('../electron/usage-tracker');
  require.cache[usagePath] = {
    id: usagePath, filename: usagePath, loaded: true,
    exports: { COST_ESTIMATES: {}, logScrapeRun: () => {} },
  };
  // The mirror module must reach the SAME db/index that the test bootstrapped.
  // Don't stub it — let it load real so finishRun writes land in the DB.
  delete require.cache[require.resolve('../electron/v2/ingest/scrape-runs-mirror')];
  delete require.cache[require.resolve('../electron/v2/write-models/scrape-runs')];
}

function freshRunner() {
  installElectronShim();
  stubDeps();
  delete require.cache[require.resolve('../electron/scraper-runner')];
  return require('../electron/scraper-runner');
}

// Insert a 'running' scrape_run row directly into the DB (simulates a run
// that started before the module was reloaded — NOT in _activeRuns).
function insertRunningRow({ id, accountId, platformKey = 'instagram', parentRunId = null }) {
  const db = getDb();
  const meta = parentRunId ? JSON.stringify({ parentRunId }) : JSON.stringify({});
  db.prepare(`
    INSERT INTO scrape_runs
      (id, account_id, platform_key, base_platform, run_type, status, started_at, meta_json)
    VALUES (?, ?, ?, ?, 'dashboard', 'running', ?, ?)
  `).run(id, accountId, platformKey, platformKey, new Date().toISOString(), meta);
}

function upsertTestAccount(id, name) {
  const { upsertAccount } = require('../electron/v2/write-models/accounts');
  upsertAccount({ id, name });
}

function statusOf(id) {
  return getDb().prepare('SELECT status FROM scrape_runs WHERE id = ?').get(id);
}

function inFlightIds() {
  const { loadActivity } = require('../electron/v2/read-models/activity-read-model');
  return loadActivity().inFlight.map(r => r.id);
}

// ---------------------------------------------------------------------------

test('cancelScrapesForAccount marks orphaned running rows for that account as cancelled', () => {
  freshDb();
  const runner = freshRunner();
  upsertTestAccount('acct-orphan', 'Orphaned Artist');

  // Insert two running rows that are NOT in _activeRuns (simulating post-reload).
  insertRunningRow({ id: 'orphan-run-1', accountId: 'acct-orphan' });
  insertRunningRow({ id: 'orphan-run-2', accountId: 'acct-orphan', platformKey: 'tiktok' });

  // Both rows have no parentRunId, so they count as top-level and show up in
  // inFlight before cancel.
  const before = getDb().prepare("SELECT id FROM scrape_runs WHERE status = 'running'").all();
  assert.equal(before.length, 2, 'two running rows before cancel');

  // Call cancel — _activeRuns has NO entry for acct-orphan (module just loaded).
  runner.cancelScrapesForAccount('acct-orphan');

  // Both rows must now be 'cancelled'.
  const r1 = statusOf('orphan-run-1');
  const r2 = statusOf('orphan-run-2');
  assert.ok(r1, 'orphan-run-1 must exist');
  assert.ok(r2, 'orphan-run-2 must exist');
  assert.equal(r1.status, 'cancelled', 'orphan-run-1 must be cancelled');
  assert.equal(r2.status, 'cancelled', 'orphan-run-2 must be cancelled');

  removeElectronShim();
});

test('cancelAllScrapes sweeps ALL running rows to cancelled, including other accounts', () => {
  freshDb();
  const runner = freshRunner();
  upsertTestAccount('acct-a', 'Artist A');
  upsertTestAccount('acct-b', 'Artist B');

  insertRunningRow({ id: 'run-a1', accountId: 'acct-a', platformKey: 'instagram' });
  insertRunningRow({ id: 'run-b1', accountId: 'acct-b', platformKey: 'spotify' });
  // A child run (parentRunId set) — also should be swept.
  insertRunningRow({ id: 'run-a2', accountId: 'acct-a', platformKey: 'tiktok', parentRunId: 'run-a1' });

  const runningBefore = getDb().prepare("SELECT id FROM scrape_runs WHERE status = 'running'").all();
  assert.equal(runningBefore.length, 3, 'three running rows before cancel-all');

  runner.cancelAllScrapes();

  const runningAfter = getDb().prepare("SELECT id FROM scrape_runs WHERE status = 'running'").all();
  assert.equal(runningAfter.length, 0, 'no running rows should remain after cancelAllScrapes');

  assert.equal(statusOf('run-a1').status, 'cancelled');
  assert.equal(statusOf('run-b1').status, 'cancelled');
  assert.equal(statusOf('run-a2').status, 'cancelled');

  removeElectronShim();
});

test('loadActivity no longer reports cancelled rows as in-flight', () => {
  freshDb();
  const runner = freshRunner();
  upsertTestAccount('acct-c', 'Artist C');

  insertRunningRow({ id: 'run-c1', accountId: 'acct-c', platformKey: 'instagram' });

  // Before cancel: loadActivity sees it as in-flight (top-level, no parentRunId).
  const { loadActivity } = require('../electron/v2/read-models/activity-read-model');
  const beforeCancel = loadActivity();
  const beforeIds = beforeCancel.inFlight.map(r => r.id);
  assert.ok(beforeIds.includes('run-c1'), 'run-c1 must appear in inFlight before cancel');

  runner.cancelScrapesForAccount('acct-c');

  // After cancel: inFlight must be empty.
  const afterCancel = loadActivity();
  const afterIds = afterCancel.inFlight.map(r => r.id);
  assert.equal(afterIds.length, 0, 'inFlight must be empty after cancel sweeps the DB row to cancelled');

  removeElectronShim();
});

test('cancelScrapesForAccount does not cancel running rows for other accounts', () => {
  freshDb();
  const runner = freshRunner();
  upsertTestAccount('acct-target', 'Target Artist');
  upsertTestAccount('acct-other', 'Other Artist');

  insertRunningRow({ id: 'run-target', accountId: 'acct-target', platformKey: 'instagram' });
  insertRunningRow({ id: 'run-other',  accountId: 'acct-other',  platformKey: 'tiktok' });

  runner.cancelScrapesForAccount('acct-target');

  assert.equal(statusOf('run-target').status, 'cancelled', 'target run must be cancelled');
  assert.equal(statusOf('run-other').status, 'running',   'other account run must be untouched');

  removeElectronShim();
});

// Insert an account-wide bulk run row (platform_key IS NULL) — the row a
// runAllScrapers / scheduled batch writes. A per-platform cancel must NEVER
// sweep this row: the other platforms of the batch keep going.
function insertAccountWideRow({ id, accountId }) {
  const db = getDb();
  db.prepare(`
    INSERT INTO scrape_runs
      (id, account_id, platform_key, base_platform, run_type, status, started_at, meta_json)
    VALUES (?, ?, NULL, NULL, 'bulk', 'running', ?, '{}')
  `).run(id, accountId, new Date().toISOString());
}

test('cancelScrapesForPlatform sweeps ONLY that platform\'s running row', () => {
  freshDb();
  const runner = freshRunner();
  upsertTestAccount('acct-p', 'Platform Artist');

  insertRunningRow({ id: 'ig-run',  accountId: 'acct-p', platformKey: 'instagram' });
  insertRunningRow({ id: 'tt-run',  accountId: 'acct-p', platformKey: 'tiktok' });

  const swept = runner.cancelScrapesForPlatform('acct-p', 'instagram');

  assert.equal(swept, 1, 'exactly one row swept');
  assert.equal(statusOf('ig-run').status, 'cancelled', 'instagram row cancelled');
  assert.equal(statusOf('tt-run').status, 'running',   'tiktok row on the SAME account untouched');

  removeElectronShim();
});

test('cancelScrapesForPlatform never touches the account-wide bulk run row', () => {
  freshDb();
  const runner = freshRunner();
  upsertTestAccount('acct-bulk', 'Bulk Artist');

  // A bulk run in progress: one account-wide parent row (platform_key NULL) +
  // per-platform child rows for the platforms it is sweeping.
  insertAccountWideRow({ id: 'bulk-parent', accountId: 'acct-bulk' });
  insertRunningRow({ id: 'ig-child', accountId: 'acct-bulk', platformKey: 'instagram', parentRunId: 'bulk-parent' });
  insertRunningRow({ id: 'tt-child', accountId: 'acct-bulk', platformKey: 'tiktok', parentRunId: 'bulk-parent' });

  runner.cancelScrapesForPlatform('acct-bulk', 'instagram');

  assert.equal(statusOf('ig-child').status, 'cancelled', 'the cancelled platform child row is terminal');
  assert.equal(statusOf('tt-child').status, 'running',    'the OTHER platform of the bulk run keeps going');
  assert.equal(statusOf('bulk-parent').status, 'running', 'the account-wide bulk run row is NOT cancelled');

  removeElectronShim();
});

test('cancelScrapesForPlatform does not cancel the same platform on another account', () => {
  freshDb();
  const runner = freshRunner();
  upsertTestAccount('acct-1', 'Artist One');
  upsertTestAccount('acct-2', 'Artist Two');

  insertRunningRow({ id: 'a1-ig', accountId: 'acct-1', platformKey: 'instagram' });
  insertRunningRow({ id: 'a2-ig', accountId: 'acct-2', platformKey: 'instagram' });

  runner.cancelScrapesForPlatform('acct-1', 'instagram');

  assert.equal(statusOf('a1-ig').status, 'cancelled', 'target account+platform cancelled');
  assert.equal(statusOf('a2-ig').status, 'running',   'same platform on another account untouched');

  removeElectronShim();
});

// ---------------------------------------------------------------------------
// S2-P8-P2 r1 — a hard ledger failure must not leave a phantom registry entry.
//
// `mirrorInsertRun` became a HARD write in S2-P8-P2 (it throws
// E_RUN_LEDGER_UNAVAILABLE instead of silently handing out a run_id with no
// row). All three bulk entry points — runAllScrapers, runAllAccounts,
// runScheduledScrapes — used to call `_activeRuns.set()` BEFORE that insert,
// while their cleanup lives in a `try { … } finally { _activeRuns.delete() }`
// that only begins afterwards. The throw therefore escaped past the
// registration: the map kept an entry for a run that never existed, and the
// next cancelAllScrapes swept zero DB rows yet still broadcast a cancel to
// every window because `_activeRuns.size > 0`.
//
// `_activeRuns` is module-private, so the observable is that broadcast: with
// the phantom entry present, a sweep of zero rows still pings the windows.
// Each test also runs a positive control (a real running row → exactly one
// broadcast) so a green "no broadcast" can never be a dead capture sink.

let _capturedSends = [];

// Same shim as installElectronShim, except getAllWindows() returns one live
// fake window whose webContents.send() records every activity broadcast.
function installElectronShimCapturing() {
  const win = {
    isDestroyed: () => false,
    webContents: { send: (channel, payload) => { _capturedSends.push({ channel, payload }); } },
  };
  Module._resolveFilename = function (req, parent, ...rest) {
    if (req === 'electron') return req;
    return origResolve.call(this, req, parent, ...rest);
  };
  Module._load = function (req, parent, ...rest) {
    if (req === 'electron') return {
      app: { getPath: () => TEST_BASE },
      BrowserWindow: { getAllWindows: () => [win] },
    };
    return origLoad.call(this, req, parent, ...rest);
  };
}

// Load the runner with mirrorInsertRun forced to fail the way a dead SQLite
// bootstrap makes it fail. Everything else in the mirror stays real.
function ledgerFailureRunner(accounts) {
  installElectronShimCapturing();
  stubDeps();
  const storePath = require.resolve('../electron/store');
  require.cache[storePath] = {
    id: storePath, filename: storePath, loaded: true,
    exports: {
      isTombstoned: () => false,
      loadSettings: () => ({}),
      loadAccounts: () => ({ accounts }),
      saveAnalyticsData: async () => {},
    },
  };
  // Re-bind the broadcaster's BrowserWindow to the capturing shim.
  delete require.cache[require.resolve('../electron/shared/activity-broadcast')];
  const mirrorPath = require.resolve('../electron/v2/ingest/scrape-runs-mirror');
  const realMirror = require('../electron/v2/ingest/scrape-runs-mirror');
  require.cache[mirrorPath] = {
    id: mirrorPath, filename: mirrorPath, loaded: true,
    exports: {
      ...realMirror,
      mirrorInsertRun: () => {
        const err = new Error('[scrape-runs] run ledger INSERT failed: forced by test');
        err.code = 'E_RUN_LEDGER_UNAVAILABLE';
        throw err;
      },
    },
  };
  delete require.cache[require.resolve('../electron/scraper-runner')];
  _capturedSends = [];
  return require('../electron/scraper-runner');
}

function restoreAfterLedgerFailure() {
  delete require.cache[require.resolve('../electron/v2/ingest/scrape-runs-mirror')];
  delete require.cache[require.resolve('../electron/shared/activity-broadcast')];
  delete require.cache[require.resolve('../electron/scraper-runner')];
  removeElectronShim();
}

async function assertLedgerFailureLeavesNoPhantomRun(accounts, invoke) {
  freshDb();
  const runner = ledgerFailureRunner(accounts);
  try {
    await assert.rejects(
      () => invoke(runner),
      (err) => {
        assert.equal(err.code, 'E_RUN_LEDGER_UNAVAILABLE', 'the hard ledger failure propagates');
        return true;
      },
    );

    // The INSERT never landed, so there is nothing for a cancel to sweep.
    const rows = getDb().prepare('SELECT id FROM scrape_runs').all();
    assert.equal(rows.length, 0, 'a failed run INSERT must leave no scrape_runs row');

    // The crux: no phantom _activeRuns entry survived the throw. A sweep of
    // zero rows over an empty registry must stay silent. Pre-fix this fired.
    assert.equal(runner.cancelAllScrapes(), 0, 'cancelAllScrapes sweeps nothing');
    assert.equal(
      _capturedSends.length, 0,
      'no activity broadcast: _activeRuns must be empty after the ledger failure',
    );

    // Positive control — the capture sink is live, so the 0 above is a fact.
    upsertTestAccount('acct-ledger-probe', 'Ledger Probe');
    insertRunningRow({ id: 'ledger-probe-run', accountId: 'acct-ledger-probe' });
    assert.equal(runner.cancelAllScrapes(), 1, 'the probe row is swept');
    assert.equal(_capturedSends.length, 1, 'a real cancel DOES reach the capture sink');
  } finally {
    restoreAfterLedgerFailure();
  }
}

test('runAllScrapers: ledger INSERT failure leaves no phantom _activeRuns entry', async () => {
  await assertLedgerFailureLeavesNoPhantomRun(
    [{ id: 'acct-ledger', name: 'Ledger Artist', platforms: { instagram: { enabled: true, username: 'x' } } }],
    (runner) => runner.runAllScrapers('acct-ledger', null),
  );
});

test('runAllAccounts: ledger INSERT failure leaves no phantom _activeRuns entry', async () => {
  await assertLedgerFailureLeavesNoPhantomRun(
    [],
    (runner) => runner.runAllAccounts(null),
  );
});

test('runScheduledScrapes: ledger INSERT failure leaves no phantom _activeRuns entry', async () => {
  await assertLedgerFailureLeavesNoPhantomRun(
    [],
    (runner) => runner.runScheduledScrapes(null),
  );
});
