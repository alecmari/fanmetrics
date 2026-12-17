'use strict';

// Covers the shared-session scrape queue in electron/scraper-runner.js:
//
//   - instagram + instagram_2 are distinct dupKeys but serialize on the same
//     shared-session lock (only one browser-based IG scrape at a time).
//   - instagram + tiktok run in parallel (different bases → different locks).
//   - An exact-duplicate invocation returns the live promise instead of
//     launching a second scrape.
//   - Same account/platform with a different effective maxPosts is NOT an
//     exact duplicate; both requested scrape depths run (serialized by base).
//   - Cancellation on a pre-existing signal prevents the queued scrape from
//     ever starting the underlying browser work.
//
// The scraper entry points (src/scrapers/<platform>.js) are stubbed with a
// controllable "scrape start" hook so the test can assert ordering without
// booting a real browser.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const os = require('os');
const fs = require('fs');
const Module = require('module');

// ---- Electron shim ----------------------------------------------------------
// scraper-runner.js uses a short slice of the Electron API at require time.
// Stub those to plain temp paths so node:test can exercise the module without
// Electron itself.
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

// ---- Scraper stubs ----------------------------------------------------------
// Each test resets the pending-promise map and swaps fake scrapers into the
// require cache so scraper-runner sees controllable handlers.
function setScraper(basePlatform, impl) {
  const resolved = require.resolve(path.join('..', 'src', 'scrapers', `${basePlatform}.js`));
  require.cache[resolved] = {
    id: resolved,
    filename: resolved,
    loaded: true,
    exports: { scrape: impl },
  };
}

function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function minimalResult() {
  return {
    profile: { username: 'x', followers: 0, verified: false },
    recent_posts: [],
  };
}

// ---- Store stubs ------------------------------------------------------------
// scraper-runner.js calls into a CommonJS `store` module for settings /
// accounts / saveAnalyticsData / isTombstoned. Replace with fakes in-cache.
function stubStore(accountName = 'Test Artist') {
  const resolved = require.resolve(path.join('..', 'electron', 'store'));
  require.cache[resolved] = {
    id: resolved,
    filename: resolved,
    loaded: true,
    exports: {
      isTombstoned: () => false,
      loadSettings: () => ({}),
      loadAccounts: () => ({
        accounts: [{
          id: 'acct1',
          name: accountName,
          platforms: {
            instagram:   { enabled: true, username: 'handle_a' },
            instagram_2: { enabled: true, username: 'handle_b' },
            tiktok:      { enabled: true, username: 'tt_handle' },
          },
        }],
      }),
      saveAnalyticsData: async () => {},
    },
  };
}

function stubUsageTracker() {
  const resolved = require.resolve(path.join('..', 'electron', 'usage-tracker'));
  require.cache[resolved] = {
    id: resolved,
    filename: resolved,
    loaded: true,
    exports: {
      COST_ESTIMATES: { instagram: { total: 0 }, tiktok: { total: 0 }, facebook: { total: 0 } },
      logScrapeRun: () => {},
    },
  };
}

function stubMirror() {
  const resolved = require.resolve(path.join('..', 'electron', 'v2', 'ingest', 'scrape-runs-mirror'));
  require.cache[resolved] = {
    id: resolved,
    filename: resolved,
    loaded: true,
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
    id: resolved,
    filename: resolved,
    loaded: true,
    exports: {
      // Skip the comments chase entirely so we're only measuring the post scrape.
      runCommentsScrape: async () => {},
    },
  };
}

// Stub the fs.existsSync check for shared storage — every platform reports
// "session present" so we don't short-circuit on E_SESSION_MISSING.
function stubSessionsShared() {
  const resolved = require.resolve(path.join('..', 'electron', 'sessions'));
  const real = require(resolved);
  require.cache[resolved] = {
    id: resolved,
    filename: resolved,
    loaded: true,
    exports: {
      ...real,
      sharedSessionStoragePath: () => {
        // Return a path that definitely exists — scraper-runner only calls
        // fs.existsSync on it, not open.
        const fake = path.join(os.tmpdir(), 'scraper-runner-queue-test-marker');
        if (!fs.existsSync(fake)) fs.writeFileSync(fake, '{}');
        return fake;
      },
    },
  };
}

function freshRunner() {
  installElectronStub();
  stubStore();
  stubUsageTracker();
  stubMirror();
  stubCommentsRunner();
  stubSessionsShared();
  // Drop any cached scraper-runner so the module re-initializes its in-memory
  // queue maps per-test.
  delete require.cache[require.resolve('../electron/scraper-runner')];
  return require('../electron/scraper-runner');
}

// ---- Tests ------------------------------------------------------------------

// Tiny drain to let pending microtasks settle. The scraper-runner chains
// several promise resolutions between entry and the first scrape() call
// (async wrapping, comments-chase setup, etc.), so a single `await` is not
// enough to guarantee the queued work has had a chance to progress.
async function drain(n = 40) { for (let i = 0; i < n; i++) await Promise.resolve(); }

test('instagram + instagram_2 serialize on the shared-session lock', async () => {
  const runner = freshRunner();
  const gateA = deferred();
  const gateB = deferred();
  const startOrder = [];
  let overlapSeen = false;
  let aActive = false;

  setScraper('instagram', async (cfg) => {
    // platform.username differentiates the two compound keys without relying on
    // a platformKey field the real config doesn't carry.
    const who = cfg.platform && cfg.platform.username;
    startOrder.push(who);
    if (who === 'handle_a') {
      aActive = true;
      await gateA.promise;
      aActive = false;
      return minimalResult();
    }
    if (who === 'handle_b') {
      if (aActive) overlapSeen = true; // a and b must never be active together
      await gateB.promise;
      return minimalResult();
    }
  });

  const pA = runner.runScraper('acct1', 'instagram',   null, { maxPosts: 5 });
  const pB = runner.runScraper('acct1', 'instagram_2', null, { maxPosts: 5 });

  await drain();
  assert.deepEqual(startOrder, ['handle_a'], 'only handle_a should have started while the lock is held');

  gateA.resolve();
  await pA;
  await drain();
  assert.deepEqual(startOrder, ['handle_a', 'handle_b'], 'handle_b should start only after handle_a completes');
  assert.equal(overlapSeen, false, 'the two scrapes must never overlap under the lock');
  gateB.resolve();
  await pB;
  uninstallElectronStub();
});

test('instagram and tiktok run in parallel (different bases, separate locks)', async () => {
  const runner = freshRunner();
  const igGate = deferred();
  const ttGate = deferred();
  const startOrder = [];

  setScraper('instagram', async () => { startOrder.push('instagram-start'); await igGate.promise; return minimalResult(); });
  setScraper('tiktok',    async () => { startOrder.push('tiktok-start');    await ttGate.promise; return minimalResult(); });

  const pIg = runner.runScraper('acct1', 'instagram', null, { maxPosts: 5 });
  const pTt = runner.runScraper('acct1', 'tiktok',    null, { maxPosts: 5 });

  await drain();
  assert.ok(startOrder.includes('instagram-start'), 'instagram should have started');
  assert.ok(startOrder.includes('tiktok-start'),    'tiktok should have started in parallel');

  igGate.resolve();
  ttGate.resolve();
  await Promise.all([pIg, pTt]);
  uninstallElectronStub();
});

test('exact-duplicate invocation does not run the scraper twice', async () => {
  const runner = freshRunner();
  const gate = deferred();
  let callCount = 0;

  setScraper('instagram', async () => { callCount += 1; await gate.promise; return minimalResult(); });

  const p1 = runner.runScraper('acct1', 'instagram', null, { maxPosts: 5 });
  const p2 = runner.runScraper('acct1', 'instagram', null, { maxPosts: 5 });

  gate.resolve();
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(callCount, 1, 'scraper.scrape should only be invoked once for duplicate requests');
  assert.equal(r1, r2, 'both awaits should resolve to the same normalized result');
  uninstallElectronStub();
});

test('different maxPosts values do not coalesce as exact duplicates', async () => {
  const runner = freshRunner();
  const firstGate = deferred();
  const secondGate = deferred();
  const seenMaxPosts = [];

  setScraper('instagram', async (cfg) => {
    seenMaxPosts.push(cfg.maxPosts);
    if (seenMaxPosts.length === 1) await firstGate.promise;
    else await secondGate.promise;
    return minimalResult();
  });

  const shallow = runner.runScraper('acct1', 'instagram', null, { maxPosts: 5 });
  const deep = runner.runScraper('acct1', 'instagram', null, { maxPosts: 20 });

  await drain();
  assert.deepEqual(seenMaxPosts, [5], 'the base lock serializes the second request while the first is live');
  firstGate.resolve();
  await shallow;
  await drain();
  assert.deepEqual(seenMaxPosts, [5, 20], 'a distinct scrape depth must start after the base lock is released');
  secondGate.resolve();
  await deep;
  assert.equal(seenMaxPosts.length, 2, 'both non-duplicate requests execute exactly once');
  uninstallElectronStub();
});

test('pre-aborted signal prevents queued shared-session scrape from running', async () => {
  const runner = freshRunner();
  const gateA = deferred();
  let bInvoked = false;

  setScraper('instagram', async (cfg) => {
    const who = cfg.platform && cfg.platform.username;
    if (who === 'handle_a') { await gateA.promise; return minimalResult(); }
    if (who === 'handle_b') { bInvoked = true; return minimalResult(); }
  });

  const ac = new AbortController();
  const pA = runner.runScraper('acct1', 'instagram',   null, { maxPosts: 5 });
  const pB = runner.runScraper('acct1', 'instagram_2', null, { maxPosts: 5 }, ac.signal);

  // Cancel B while A is still holding the lock.
  ac.abort();
  gateA.resolve();
  await pA;
  let bErr = null;
  try { await pB; } catch (e) { bErr = e; }
  assert.ok(bErr, 'queued scrape should reject when its signal was aborted before dequeue');
  assert.equal(bErr.code, 'CANCELLED', 'cancellation should surface as CANCELLED');
  assert.equal(bInvoked, false, 'the underlying scraper.scrape must not have been called for the cancelled entry');
  uninstallElectronStub();
});
