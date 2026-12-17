'use strict';

// Iteration 13 (deep audit, concurrency): `runScheduledScrapes` fires
// `_autoSyncSheets(account.id)` whenever `errors.length === 0`. But the
// inner `if (e.code === 'CANCELLED') { break; }` branch exits without
// adding to `errors`, so a mid-artist cancel left `errors` empty and
// auto-sync pushed partial data to Google Sheets. Fix gates the
// auto-sync on a new `artistCancelled` flag that tracks cancellation
// during this artist's inner loop.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const os = require('os');
const fs = require('fs');
const Module = require('module');

const origResolve = Module._resolveFilename;
const origLoad = Module._load;

const electronStub = {
  app: { getPath: () => os.tmpdir() },
  BrowserWindow: { getAllWindows: () => [] },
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

function setScraper(basePlatform, impl) {
  const resolved = require.resolve(path.join('..', 'src', 'scrapers', `${basePlatform}.js`));
  require.cache[resolved] = {
    id: resolved, filename: resolved, loaded: true,
    exports: { scrape: impl },
  };
}

function stubStore() {
  const resolved = require.resolve(path.join('..', 'electron', 'store'));
  require.cache[resolved] = {
    id: resolved, filename: resolved, loaded: true,
    exports: {
      isTombstoned: () => false,
      loadSettings: () => ({
        // Sheets is "configured" — but the auto-sync we're guarding against
        // is the fire-and-forget call inside the scheduled loop, which we
        // intercept via a sheets-sync stub below.
        sheetsAutoSyncEnabled: true,
        sheetsServiceAccountJsonPath: '/x',
        sheetsSpreadsheetId: 'SHEET1',
        autoScrapePerArtist: {},
      }),
      loadAccounts: () => ({
        accounts: [
          {
            id: 'acct1',
            name: 'Artist 1',
            platforms: {
              instagram: { enabled: true, username: 'a' },
              tiktok:    { enabled: true, username: 'b' },
            },
          },
        ],
      }),
      saveAnalyticsData: async () => {},
      getBasePlatform: (p) => p.replace(/_\d+$/, ''),
    },
  };
}

function stubUsageTracker() {
  const resolved = require.resolve(path.join('..', 'electron', 'usage-tracker'));
  require.cache[resolved] = {
    id: resolved, filename: resolved, loaded: true,
    exports: {
      COST_ESTIMATES: { instagram: { total: 0 }, tiktok: { total: 0 } },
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
  require.cache[resolved] = {
    id: resolved, filename: resolved, loaded: true,
    exports: {
      sharedSessionStoragePath: () => {
        const fake = path.join(os.tmpdir(), 'scraper-runner-cancel-test-marker');
        if (!fs.existsSync(fake)) fs.writeFileSync(fake, '{}');
        return fake;
      },
    },
  };
}

function stubSheetsSync(spy) {
  const resolved = require.resolve(path.join('..', 'electron', 'sheets-sync'));
  require.cache[resolved] = {
    id: resolved, filename: resolved, loaded: true,
    exports: {
      runSheetsSync: spy,
      buildSnapshotForArtist: () => ({}),
    },
  };
}

function freshRunner({ sheetsSyncSpy }) {
  installElectronStub();
  stubStore();
  stubUsageTracker();
  stubMirror();
  stubCommentsRunner();
  stubSessionsShared();
  stubSheetsSync(sheetsSyncSpy);
  delete require.cache[require.resolve('../electron/scraper-runner')];
  return require('../electron/scraper-runner');
}

async function drain(n = 80) { for (let i = 0; i < n; i++) await Promise.resolve(); }

test('runScheduledScrapes: cancelling mid-artist does NOT fire auto-sync', async () => {
  const syncCalls = [];
  const sheetsSyncSpy = async (...args) => { syncCalls.push(args); return { ok: true }; };
  const runner = freshRunner({ sheetsSyncSpy });

  // instagram completes successfully (synchronously, on next tick).
  setScraper('instagram', async () => ({ profile: {}, recent_posts: [] }));

  // tiktok throws CANCELLED — simulates the user cancelling between platforms.
  setScraper('tiktok', async () => {
    const e = new Error('Scrape cancelled');
    e.code = 'CANCELLED';
    throw e;
  });

  const summary = await runner.runScheduledScrapes(null);

  // Let any fire-and-forget _autoSyncSheets attempt settle.
  await drain();

  // Acct1 had ONE successful platform then CANCELLED — auto-sync MUST be
  // skipped because the data is partial. The fix is gating on the new
  // `artistCancelled` flag in scraper-runner.js.
  assert.equal(syncCalls.length, 0,
    `expected zero sheets-sync calls after mid-artist cancel, got ${syncCalls.length}`);
  assert.ok(summary.acct1, 'summary should still include the partially-scraped account');
});

test('runScheduledScrapes: a fully-successful artist still triggers auto-sync', async () => {
  const syncCalls = [];
  const sheetsSyncSpy = async (...args) => { syncCalls.push(args); return { ok: true }; };
  const runner = freshRunner({ sheetsSyncSpy });

  setScraper('instagram', async () => ({ profile: {}, recent_posts: [] }));
  setScraper('tiktok',    async () => ({ profile: {}, recent_posts: [] }));

  await runner.runScheduledScrapes(null);
  await drain();

  // Sanity: when nothing was cancelled, the auto-sync SHOULD fire — proves
  // the new `artistCancelled` gate didn't accidentally suppress the
  // happy-path behaviour.
  assert.equal(syncCalls.length, 1, 'happy-path auto-sync should still fire');
  assert.equal(syncCalls[0][0].accountId, 'acct1');
});
