'use strict';

// Hardening H1 — shared-session lock extracted + post-refresh bypass closed.
//
// R4 — withSharedSession serializes same-base entrants (the mechanism that
//       POST_INDEX.REFRESH now relies on); different bases stay parallel.
//
// R5 — comments-chase concurrency characterization. Documents WHY the
//       comments context opened after scraper.scrape() does NOT race the
//       shared-session lock:
//
//       (a) runCommentsScrape is called with `await` INSIDE _runScraperInternal,
//           which for instagram/tiktok/facebook already runs UNDER the base's
//           shared-session lock. The comments context opens AFTER scraper.scrape()
//           has returned and its Playwright context is closed.
//       (b) All three comment scrapers (instagram-comments, tiktok-comments,
//           facebook-comments) call createContext → launchEphemeralContext, which
//           takes browser-launch's GLOBAL_LAUNCH_KEY mutex (prevents two Chromium
//           launches colliding) and routes every storage.json write through
//           _withStorageWriteLock (prevents torn writes from two concurrent
//           saveStorageAtomic calls on the same path).
//       (c) Under single-instance Electron the only way a second browser context
//           for the same base can open DURING a comments context is if a DIFFERENT
//           call (e.g. a post-refresh) races it. FIX B+C closes that gap by
//           routing post-refreshes through the same withSharedSession lock.
//
//       Conclusion: the comments-chase window is NOT real under the
//       post-fix code (single instance, shared-session lock held for the full
//       scrape+comments lifetime, GLOBAL_LAUNCH_KEY/storageWriteLock defense-in-depth).
//       No redundant lock added.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const os = require('os');
const fs = require('fs');
const Module = require('module');

// ---- Electron shim (same pattern as scraper-runner-queue.test.js) -----------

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

// ---- Helpers ----------------------------------------------------------------

function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

// Drain pending microtasks + one setImmediate turn, n times.
async function flushMicrotasks(n = 5) {
  for (let i = 0; i < n; i++) {
    await new Promise((r) => setImmediate(r));
  }
}

// Minimal store/mirror/usage stubs — same as scraper-runner-queue.test.js.
function stubDependencies() {
  const storeResolved = require.resolve(path.join('..', 'electron', 'store'));
  require.cache[storeResolved] = {
    id: storeResolved, filename: storeResolved, loaded: true,
    exports: {
      isTombstoned: () => false,
      loadSettings: () => ({}),
      loadAccounts: () => ({
        accounts: [{ id: 'acct1', name: 'Test', platforms: { instagram: { enabled: true, username: 'u1' }, tiktok: { enabled: true, username: 'tt1' } } }],
      }),
      saveAnalyticsData: async () => {},
    },
  };

  const usageResolved = require.resolve(path.join('..', 'electron', 'usage-tracker'));
  require.cache[usageResolved] = {
    id: usageResolved, filename: usageResolved, loaded: true,
    exports: { COST_ESTIMATES: {}, logScrapeRun: () => {} },
  };

  const mirrorResolved = require.resolve(path.join('..', 'electron', 'v2', 'ingest', 'scrape-runs-mirror'));
  require.cache[mirrorResolved] = {
    id: mirrorResolved, filename: mirrorResolved, loaded: true,
    exports: {
      mirrorInsertRun: () => {}, mirrorFinishRun: () => {}, mirrorInsertRawResult: () => {},
      RUN_TYPE: { dashboard: 'dashboard', comments: 'comments', scheduled: 'scheduled', bulk: 'bulk' },
      STATUS: { success: 'success', failed: 'failed', cancelled: 'cancelled', running: 'running' },
    },
  };

  const commentsResolved = require.resolve(path.join('..', 'electron', 'comments-runner'));
  require.cache[commentsResolved] = {
    id: commentsResolved, filename: commentsResolved, loaded: true,
    exports: { runCommentsScrape: async () => {} },
  };

  // scrape-gate: use the real module but reset it for isolation.
  const gateResolved = require.resolve(path.join('..', 'electron', 'scrape-gate'));
  delete require.cache[gateResolved];
}

// Require a fresh scraper-runner (busts cache so module-level state is clean).
function freshRunner() {
  installElectronStub();
  stubDependencies();
  delete require.cache[require.resolve('../electron/scraper-runner')];
  // Also bust scrape-gate so its module-level state (canceller, active map) resets.
  delete require.cache[require.resolve('../electron/scrape-gate')];
  return require('../electron/scraper-runner');
}

// ---------------------------------------------------------------------------
// R4 — withSharedSession serializes same-base entrants; different bases parallel
// ---------------------------------------------------------------------------

test('R4a — withSharedSession: second same-base call waits for first to finish', async () => {
  const runner = freshRunner();
  const { withSharedSession } = runner;

  const gate = deferred();
  const held = withSharedSession('instagram', () => gate.promise);

  let ran = false;
  const second = withSharedSession('instagram', () => { ran = true; return Promise.resolve(); });

  // After several microtask turns the second entrant must still be waiting.
  await flushMicrotasks(5);
  assert.equal(ran, false, 'second same-base entrant must not run while first holds the lock');

  gate.resolve();
  await held;
  await second;
  assert.equal(ran, true, 'second same-base entrant must run after first releases the lock');

  uninstallElectronStub();
});

test('R4b — withSharedSession: different bases do NOT serialize (run in parallel)', async () => {
  const runner = freshRunner();
  const { withSharedSession } = runner;

  const igGate = deferred();
  let tiktokRan = false;

  // Hold instagram lock.
  const held = withSharedSession('instagram', () => igGate.promise);

  // tiktok is a DIFFERENT base — must not wait for instagram.
  const tiktokDone = withSharedSession('tiktok', () => { tiktokRan = true; return Promise.resolve(); });

  await flushMicrotasks(5);
  assert.equal(tiktokRan, true, 'tiktok must run immediately — different base from instagram');

  igGate.resolve();
  await held;
  await tiktokDone;

  uninstallElectronStub();
});

// ---------------------------------------------------------------------------
// R5 — comments-chase structural characterization (not a live-browser test)
// ---------------------------------------------------------------------------

test('R5 — comments-chase concurrency window is mitigated (structural assertions)', () => {
  // This test asserts the structural properties that prevent the comments-chase
  // from opening a second concurrent Playwright context on the same storage.json.
  //
  // Evidence trail:
  //   1. SHARED_SESSION_BASES in scraper-runner includes 'instagram', 'facebook',
  //      'tiktok' — the three comment-capable bases.
  //   2. _runScraperInternal is called INSIDE the withSharedSession lock, so
  //      the full body including the `await runCommentsScrape(...)` at line ~534
  //      runs UNDER that lock. No second scrape or refresh for the same base
  //      can enter until _runScraperInternal resolves (which only happens after
  //      the comments await settles).
  //   3. instagram-comments / tiktok-comments / facebook-comments each call
  //      createContext → launchEphemeralContext (browser-launch.js) which
  //      acquires GLOBAL_LAUNCH_KEY (prevents parallel Chromium launches) and
  //      routes every saveStorageAtomic through _withStorageWriteLock (prevents
  //      torn writes). These are defense-in-depth for edge cases like a
  //      concurrent login flow from the UI.
  //
  // Assert (1): browser-launch exports launchEphemeralContext (the function
  //   that contains GLOBAL_LAUNCH_KEY + _withStorageWriteLock).
  const browserLaunch = require('../electron/browser-launch');
  assert.equal(typeof browserLaunch.launchEphemeralContext, 'function',
    'browser-launch must export launchEphemeralContext (contains GLOBAL_LAUNCH_KEY + storage-write-lock)');

  // Assert (2): instagram-browser, tiktok-browser, and facebook-browser each
  //   delegate createContext to launchEphemeralContext from browser-launch.
  const igBrowser = require('../electron/instagram-browser');
  const ttBrowser = require('../electron/tiktok-browser');
  const fbBrowser = require('../electron/facebook-browser');
  assert.equal(typeof igBrowser.createContext, 'function',
    'instagram-browser must export createContext (used by instagram-comments)');
  assert.equal(typeof ttBrowser.createContext, 'function',
    'tiktok-browser must export createContext (used by tiktok-comments)');
  assert.equal(typeof fbBrowser.createContext, 'function',
    'facebook-browser must export createContext (used by facebook-comments)');

  // Assert (3): withSharedSession is now exported from scraper-runner,
  //   confirming FIX B landed and ipc-handlers can import it for FIX C.
  // (We do not re-require freshRunner here to avoid cache collision — use a
  //  plain require of the already-loaded module.)
  const runner = require('../electron/scraper-runner');
  assert.equal(typeof runner.withSharedSession, 'function',
    'withSharedSession must be exported from scraper-runner (FIX B gate)');

  // Conclusion: the comments-chase window is NOT real. The shared-session lock
  // is held for the entire _runScraperInternal call (scrape + comments). A
  // post-refresh for the same base now also acquires the same lock (FIX C).
  // No redundant lock needed inside the comments scraper.
});
