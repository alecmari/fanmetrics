'use strict';
// Single-user behaviour under test: pin the team-sync flags off so an ambient
// SA_TEAM_CAPTURE/SA_SERVICE_EDITIONS run (review F3: on + no lock = refused) cannot leak in.
delete process.env.SA_TEAM_CAPTURE; delete process.env.SA_SERVICE_EDITIONS;

// tests/scraper-runner-spotify-skip.test.js
//
// Defect 1 — unconfigured Spotify must NOT produce a failed run row.
// Defect 2 — anonymous orchestrator rows (null platform_key) are excluded from
//            the health attention groups; the health read model maps the
//            outcomes correctly.
//
// Exercises:
//   A. runScraper('spotify') with no credentials → returns null, zero run rows inserted
//   B. runScraper('spotify') with credentials configured → proceeds normally (run row inserted)
//   C. runAllScrapers with one Spotify platform (unconfigured) → zero failed rows, zero insertions
//      for Spotify; parent orchestrator row still inserted but marked success
//   D. runScheduledScrapes with unconfigured Spotify → same outcome as C
//   E. health-read-model _buildAttention: a failed row with platform_key IS NULL is excluded
//   F. health-read-model _buildAttention: a failed row with a real platform_key IS included

const test  = require('node:test');
const assert = require('node:assert/strict');
const path   = require('path');
const os     = require('os');
const Module = require('module');

// ── Electron shim ─────────────────────────────────────────────────────────────

const origResolve = Module._resolveFilename;
const origLoad    = Module._load;

const electronStub = {
  app: { getPath: () => os.tmpdir() },
  BrowserWindow: { getAllWindows: () => [] },
};

function installElectronStub() {
  Module._resolveFilename = function patched(req, parent, ...rest) {
    if (req === 'electron') return req;
    return origResolve.call(this, req, parent, ...rest);
  };
  Module._load = function patched(req, parent, ...rest) {
    if (req === 'electron') return electronStub;
    return origLoad.call(this, req, parent, ...rest);
  };
}

function uninstallElectronStub() {
  Module._resolveFilename = origResolve;
  Module._load    = origLoad;
}

// ── Shared stub helpers ────────────────────────────────────────────────────────

function stubUsageTracker() {
  const resolved = require.resolve('../electron/usage-tracker');
  require.cache[resolved] = {
    id: resolved, filename: resolved, loaded: true,
    exports: {
      COST_ESTIMATES: { spotify: { total: 0 }, instagram: { total: 0 } },
      logScrapeRun: () => {},
    },
  };
}

function stubCommentsRunner() {
  const resolved = require.resolve('../electron/comments-runner');
  require.cache[resolved] = {
    id: resolved, filename: resolved, loaded: true,
    exports: { runCommentsScrape: async () => {} },
  };
}

function stubNormalizer() {
  const resolved = require.resolve('../src/utils/normalize');
  require.cache[resolved] = {
    id: resolved, filename: resolved, loaded: true,
    exports: (base, raw) => raw,
  };
}

// Insert/finish call tracking
let insertRunCalls = [];
let finishRunCalls = [];

function stubMirror() {
  const resolved = require.resolve('../electron/v2/ingest/scrape-runs-mirror');
  require.cache[resolved] = {
    id: resolved, filename: resolved, loaded: true,
    exports: {
      mirrorInsertRun:    (row) => { insertRunCalls.push({ ...row }); },
      mirrorFinishRun:    (row) => { finishRunCalls.push({ ...row }); },
      mirrorInsertRawResult: () => {},
      RUN_TYPE: { dashboard: 'dashboard', comments: 'comments', scheduled: 'scheduled', bulk: 'bulk' },
      STATUS:   { success: 'success', failed: 'failed', cancelled: 'cancelled', running: 'running' },
    },
  };
}

function stubStore(platformMap, settings = {}) {
  const resolved = require.resolve('../electron/store');
  require.cache[resolved] = {
    id: resolved, filename: resolved, loaded: true,
    exports: {
      isTombstoned:      () => false,
      loadSettings:      () => ({
        youtubeApiKey: '',
        apifyToken: '',
        autoScrapePerArtist: {},
        ...settings,
      }),
      loadAccounts:      () => ({
        accounts: [{
          id: 'acct1', name: 'Test Artist',
          platforms: platformMap,
        }],
      }),
      loadLatestData:    () => null,
      saveAnalyticsData: async () => {},
      updateAccount:     async () => {},
    },
  };
}

// Spotify client stub: isConfigured returns the passed boolean
function stubSpotifyClient(isConfigured) {
  const resolved = require.resolve('../electron/spotify/client');
  require.cache[resolved] = {
    id: resolved, filename: resolved, loaded: true,
    exports: { isConfigured: () => isConfigured },
  };
}

function stubSpotifyScraper(impl) {
  const resolved = require.resolve('../src/scrapers/spotify.js');
  // The runner's optional-integration guard asks the SCRAPER MODULE for
  // isConfigured (so generic test stubs without it run unguarded — see the H6
  // signal tests). This suite specifically tests the guard, so its stub
  // delegates isConfigured to the stubbed electron/spotify/client.
  require.cache[resolved] = {
    id: resolved, filename: resolved, loaded: true,
    exports: {
      scrape: impl,
      isConfigured: () => require('../electron/spotify/client').isConfigured(),
    },
  };
}

function stubInstagramScraper(impl) {
  const resolved = require.resolve('../src/scrapers/instagram.js');
  require.cache[resolved] = {
    id: resolved, filename: resolved, loaded: true,
    exports: { scrape: impl },
  };
}

function stubSheetsSync() {
  const resolved = require.resolve('../electron/sheets-sync');
  require.cache[resolved] = {
    id: resolved, filename: resolved, loaded: true,
    exports: { runSheetsSync: async () => ({}), buildSnapshotForArtist: () => ({}) },
  };
  const stateResolved = require.resolve('../electron/sheets-sync-state');
  require.cache[stateResolved] = {
    id: stateResolved, filename: stateResolved, loaded: true,
    exports: { recordSheetsSync: () => {} },
  };
}

function freshRunner() {
  delete require.cache[require.resolve('../electron/scraper-runner')];
  delete require.cache[require.resolve('../electron/scrape-gate')];
  return require('../electron/scraper-runner');
}

async function drain(n = 40) { for (let i = 0; i < n; i++) await Promise.resolve(); }

// ── Setup: install electron stub once ─────────────────────────────────────────
installElectronStub();

// ── A. runScraper(spotify) unconfigured → null, zero run rows ─────────────────

test('A: unconfigured Spotify → null return, no run rows inserted or failed', async () => {
  insertRunCalls = [];
  finishRunCalls = [];

  stubStore({ spotify: { enabled: true, url: 'https://open.spotify.com/artist/abc' } });
  stubUsageTracker();
  stubMirror();
  stubCommentsRunner();
  stubNormalizer();
  stubSpotifyClient(false); // NOT configured
  stubSheetsSync();

  // The real Spotify scraper must NOT be called (no credentials); stub it to
  // fail loudly if reached, proving the skip fires before the scraper.
  stubSpotifyScraper(async () => {
    throw new Error('SCRAPER_MUST_NOT_BE_CALLED');
  });

  const runner = freshRunner();
  const result = await runner.runScraper('acct1', 'spotify', null, { maxPosts: 10 });

  assert.strictEqual(result, null, 'unconfigured Spotify must return null (quiet skip)');

  // No scrape_runs row must have been inserted for Spotify.
  const spotifyInserts = insertRunCalls.filter((r) => r.platformKey === 'spotify');
  assert.strictEqual(spotifyInserts.length, 0,
    `no run row must be inserted for unconfigured Spotify; got ${JSON.stringify(spotifyInserts)}`);

  // No failed row.
  const failedFinishes = finishRunCalls.filter((r) => r.status === 'failed');
  assert.strictEqual(failedFinishes.length, 0,
    `no failed finish row must be written; got ${JSON.stringify(failedFinishes)}`);
});

// ── B. runScraper(spotify) configured → run row is inserted ──────────────────

test('B: configured Spotify → run row IS inserted (scraper allowed to proceed)', async () => {
  insertRunCalls = [];
  finishRunCalls = [];

  stubStore({ spotify: { enabled: true, url: 'https://open.spotify.com/artist/abc' } });
  stubUsageTracker();
  stubMirror();
  stubCommentsRunner();
  stubNormalizer();
  stubSpotifyClient(true); // IS configured
  stubSheetsSync();

  // Stub the Spotify scraper to return a minimal success result.
  stubSpotifyScraper(async () => ({ profile: { username: 'artist', followers: 1000 }, recent_posts: [] }));

  const runner = freshRunner();

  let caught = null;
  try {
    await runner.runScraper('acct1', 'spotify', null, { maxPosts: 10 });
  } catch (e) { caught = e; }

  // The run row for spotify MUST have been inserted (skip did not fire).
  const spotifyInserts = insertRunCalls.filter((r) => r.platformKey === 'spotify');
  assert.ok(spotifyInserts.length > 0,
    `configured Spotify must insert a run row; insertRunCalls=${JSON.stringify(insertRunCalls)}`);

  // If it threw, the error must NOT be SPOTIFY_NOT_CONFIGURED (that is the scraper's
  // "no credentials" check which should not fire when isConfigured()===true).
  if (caught) {
    assert.ok(
      !String(caught.message).includes('SPOTIFY_NOT_CONFIGURED'),
      `configured-but-failing Spotify must not produce SPOTIFY_NOT_CONFIGURED; got: ${caught.message}`,
    );
  }
});

// ── C. runAllScrapers: unconfigured Spotify — no failed rows, success outcome ─

test('C: runAllScrapers with unconfigured Spotify → no Spotify run rows, orchestrator succeeds', async () => {
  insertRunCalls = [];
  finishRunCalls = [];

  stubStore({
    spotify: { enabled: true, url: 'https://open.spotify.com/artist/abc' },
  });
  stubUsageTracker();
  stubMirror();
  stubCommentsRunner();
  stubNormalizer();
  stubSpotifyClient(false); // NOT configured
  stubSheetsSync();

  stubSpotifyScraper(async () => { throw new Error('SCRAPER_MUST_NOT_BE_CALLED'); });

  const runner = freshRunner();
  const summary = await runner.runAllScrapers('acct1', null);
  await drain();

  // Spotify must not have produced a run row.
  const spotifyInserts = insertRunCalls.filter((r) => r.platformKey === 'spotify');
  assert.strictEqual(spotifyInserts.length, 0,
    `no Spotify run row must be inserted; insertRunCalls=${JSON.stringify(insertRunCalls)}`);

  // No failed finishes.
  const failedFinishes = finishRunCalls.filter((r) => r.status === 'failed');
  assert.strictEqual(failedFinishes.length, 0,
    `no failed finish rows; finishRunCalls=${JSON.stringify(finishRunCalls)}`);

  // Summary must not have errors for Spotify.
  assert.ok(!summary.errors || !summary.errors.spotify,
    'summary.errors must not contain a Spotify entry');

  // The orchestrator bulk run row must be present and must finish as success.
  const bulkInsert = insertRunCalls.find((r) => r.platformKey === null && r.runType === 'bulk');
  assert.ok(bulkInsert, 'orchestrator bulk run row must be inserted');
  const bulkFinish = finishRunCalls.find((r) => r.id === bulkInsert.id);
  assert.ok(bulkFinish, 'orchestrator bulk run row must be finished');
  assert.strictEqual(bulkFinish.status, 'success',
    `orchestrator must finish as success when only skipped platforms; got ${bulkFinish.status}`);
});

// ── D. runScheduledScrapes with unconfigured Spotify ─────────────────────────

test('D: runScheduledScrapes with unconfigured Spotify → no Spotify rows, no failed rows', async () => {
  insertRunCalls = [];
  finishRunCalls = [];

  stubStore({
    spotify: { enabled: true, url: 'https://open.spotify.com/artist/abc' },
  });
  stubUsageTracker();
  stubMirror();
  stubCommentsRunner();
  stubNormalizer();
  stubSpotifyClient(false); // NOT configured
  stubSheetsSync();

  stubSpotifyScraper(async () => { throw new Error('SCRAPER_MUST_NOT_BE_CALLED'); });

  const runner = freshRunner();
  await runner.runScheduledScrapes(null);
  await drain();

  const spotifyInserts = insertRunCalls.filter((r) => r.platformKey === 'spotify');
  assert.strictEqual(spotifyInserts.length, 0,
    `no Spotify run row must be inserted; insertRunCalls=${JSON.stringify(insertRunCalls)}`);

  const failedFinishes = finishRunCalls.filter((r) => r.status === 'failed');
  assert.strictEqual(failedFinishes.length, 0,
    `no failed finish rows; finishRunCalls=${JSON.stringify(failedFinishes)}`);
});

// ── E. health read model: null-platform_key rows excluded from attention ──────
//
// We exercise _buildAttention by constructing a minimal in-memory SQLite
// database that mimics the scrape_runs + accounts tables and calling
// buildHealthVM directly.

test('E: health read model — failed row with null platform_key excluded from attention', () => {
  // We need a real SQLite DB to run this. Use better-sqlite3 from the project.
  let Database;
  try {
    Database = require('better-sqlite3');
  } catch (_) {
    // If better-sqlite3 isn't available in the test environment, skip.
    console.log('  [skip] better-sqlite3 not resolvable; skipping health read-model DB test');
    return;
  }

  const db = new Database(':memory:');

  // Minimal schema: just the tables/columns buildAttention needs.
  db.exec(`
    CREATE TABLE accounts (id TEXT PRIMARY KEY, name TEXT);
    CREATE TABLE account_platforms (account_id TEXT, platform_key TEXT, label TEXT);
    CREATE TABLE scrape_runs (
      id TEXT PRIMARY KEY,
      account_id TEXT,
      platform_key TEXT,
      base_platform TEXT,
      run_type TEXT,
      status TEXT,
      started_at TEXT,
      finished_at TEXT,
      error_code TEXT,
      error_message TEXT,
      error_detail TEXT,
      acknowledged_at TEXT,
      meta_json TEXT
    );
    CREATE TABLE health_events (
      id TEXT PRIMARY KEY,
      occurred_at TEXT,
      source TEXT,
      error_code TEXT,
      account_id TEXT,
      platform_key TEXT,
      message TEXT,
      detail_json TEXT,
      acknowledged_at TEXT
    );
    CREATE TABLE stream_imports (
      id TEXT PRIMARY KEY,
      account_id TEXT,
      service TEXT,
      row_count INTEGER,
      source_origin TEXT,
      created_at TEXT
    );
  `);

  const now = new Date().toISOString();
  const sevenDaysAgo = new Date(Date.now() - 6 * 24 * 60 * 60 * 1000).toISOString();

  db.prepare(`INSERT INTO accounts VALUES (?, ?)`).run('acct1', 'Test Artist');
  db.prepare(`INSERT INTO account_platforms VALUES (?, ?, ?)`).run('acct1', 'tiktok', 'TikTok');

  // Row with platform_key IS NULL (orchestrator row) — must be EXCLUDED from attention.
  db.prepare(`
    INSERT INTO scrape_runs
      (id, account_id, platform_key, base_platform, run_type, status, started_at, error_code, error_message)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run('run-anon', 'acct1', null, null, 'scheduled', 'failed', sevenDaysAgo,
         'E_UNKNOWN', null);

  // Row with a real platform_key (tiktok) — must be INCLUDED in attention.
  db.prepare(`
    INSERT INTO scrape_runs
      (id, account_id, platform_key, base_platform, run_type, status, started_at, error_code, error_message)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run('run-tiktok', 'acct1', 'tiktok', 'tiktok', 'scheduled', 'failed', sevenDaysAgo,
         'TIKTOK_AUTH_REQUIRED', 'TikTok session expired');

  // Wire the health read model to use our in-memory db.
  const hmPath = require.resolve('../electron/v2/read-models/health-read-model');
  // We must stub getDb in the v2/db module.
  const dbModPath = require.resolve('../electron/v2/db');
  const origDbModule = require.cache[dbModPath];
  require.cache[dbModPath] = {
    id: dbModPath, filename: dbModPath, loaded: true,
    exports: { getDb: () => db },
  };

  // Clear cached health-read-model so it picks up our db stub.
  delete require.cache[hmPath];
  const { buildHealthVM } = require('../electron/v2/read-models/health-read-model');

  const vm = buildHealthVM({}, {});

  // Restore.
  if (origDbModule) require.cache[dbModPath] = origDbModule;
  else delete require.cache[dbModPath];
  delete require.cache[hmPath];

  // The null-platform orchestrator row must NOT appear in attention.
  const anonGroup = vm.attention.find((g) => g.platformKey === null);
  assert.strictEqual(anonGroup, undefined,
    'null-platform orchestrator rows must be excluded from attention groups');

  // The tiktok row MUST appear in attention.
  const tiktokGroup = vm.attention.find((g) => g.platformKey === 'tiktok');
  assert.ok(tiktokGroup, 'tiktok failed row must be in attention groups');
  assert.strictEqual(tiktokGroup.code, 'TIKTOK_AUTH_REQUIRED',
    'tiktok attention group must carry the correct error code');

  db.close();
});

// ── F. health read model: SPOTIFY_NOT_CONFIGURED failure row (from a configured-
//      but-broken Spotify credential) IS included in attention (it has platform_key).

test('F: health read model — Spotify row with real platform_key IS in attention', () => {
  let Database;
  try {
    Database = require('better-sqlite3');
  } catch (_) {
    console.log('  [skip] better-sqlite3 not resolvable; skipping health read-model DB test');
    return;
  }

  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE accounts (id TEXT PRIMARY KEY, name TEXT);
    CREATE TABLE account_platforms (account_id TEXT, platform_key TEXT, label TEXT);
    CREATE TABLE scrape_runs (
      id TEXT PRIMARY KEY,
      account_id TEXT,
      platform_key TEXT,
      base_platform TEXT,
      run_type TEXT,
      status TEXT,
      started_at TEXT,
      finished_at TEXT,
      error_code TEXT,
      error_message TEXT,
      error_detail TEXT,
      acknowledged_at TEXT,
      meta_json TEXT
    );
    CREATE TABLE health_events (
      id TEXT PRIMARY KEY,
      occurred_at TEXT,
      source TEXT,
      error_code TEXT,
      account_id TEXT,
      platform_key TEXT,
      message TEXT,
      detail_json TEXT,
      acknowledged_at TEXT
    );
    CREATE TABLE stream_imports (
      id TEXT PRIMARY KEY,
      account_id TEXT,
      service TEXT,
      row_count INTEGER,
      source_origin TEXT,
      created_at TEXT
    );
  `);

  const sevenDaysAgo = new Date(Date.now() - 6 * 24 * 60 * 60 * 1000).toISOString();
  db.prepare(`INSERT INTO accounts VALUES (?, ?)`).run('acct1', 'Test Artist');

  // A failed Spotify row WITH platform_key='spotify' (e.g. credentials configured but wrong).
  db.prepare(`
    INSERT INTO scrape_runs
      (id, account_id, platform_key, base_platform, run_type, status, started_at, error_code, error_message)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run('run-spotify-bad', 'acct1', 'spotify', 'spotify', 'scheduled', 'failed', sevenDaysAgo,
         'SPOTIFY_NOT_CONFIGURED', 'SPOTIFY_NOT_CONFIGURED — add your Spotify Client ID and Client Secret');

  const hmPath = require.resolve('../electron/v2/read-models/health-read-model');
  const dbModPath = require.resolve('../electron/v2/db');
  const origDbModule = require.cache[dbModPath];
  require.cache[dbModPath] = {
    id: dbModPath, filename: dbModPath, loaded: true,
    exports: { getDb: () => db },
  };
  delete require.cache[hmPath];
  const { buildHealthVM } = require('../electron/v2/read-models/health-read-model');

  const vm = buildHealthVM({}, {});

  if (origDbModule) require.cache[dbModPath] = origDbModule;
  else delete require.cache[dbModPath];
  delete require.cache[hmPath];

  const spotifyGroup = vm.attention.find((g) => g.platformKey === 'spotify');
  assert.ok(spotifyGroup,
    'a Spotify failure with a real platform_key must still appear in attention (configured-but-broken case)');

  db.close();
});

// ── Cleanup ───────────────────────────────────────────────────────────────────
// Uninstall the electron stub after all tests in this file complete.
process.on('exit', uninstallElectronStub);
