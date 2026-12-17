'use strict';

// Per-launch guard coverage for scraper-runner. These tests deliberately use
// real runScraper entry points so cleanup is proven through the same promise
// terminal paths used by ordinary completion, scraper errors, and cancellation.

const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const path = require('path');
const Module = require('module');

// The desktop build deliberately disables collection. This is runner coverage,
// so enable the test-only collection and legacy-collector gates before loading
// the runner or any of its dependencies.
process.env.SA_ENABLE_COLLECTION = '1';
process.env.ALLOW_LEGACY_COLLECTION = '1';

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

function uninstallElectronStub() {
  Module._resolveFilename = origResolve;
  Module._load = origLoad;
}

function setModule(relativePath, exports) {
  const resolved = require.resolve(relativePath);
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports };
}

function setScraper(platform, scrape) {
  setModule(path.join('..', 'src', 'scrapers', `${platform}.js`), { scrape });
}

function minimalResult() {
  return { profile: { username: 'x', followers: 0, verified: false }, recent_posts: [] };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function freshRunner() {
  installElectronStub();
  setModule('../electron/store', {
    isTombstoned: () => false,
    loadSettings: () => ({}),
    loadAccounts: () => ({
      accounts: [
        { id: 'acct1', name: 'One', platforms: {
          instagram: { enabled: true, username: 'one_ig' },
          tiktok: { enabled: true, username: 'one_tt' },
        } },
        { id: 'acct2', name: 'Two', platforms: {
          instagram: { enabled: true, username: 'two_ig' },
          tiktok: { enabled: true, username: 'two_tt' },
        } },
      ],
    }),
    saveAnalyticsData: async () => {},
  });
  setModule('../electron/usage-tracker', {
    COST_ESTIMATES: { instagram: { total: 0 }, tiktok: { total: 0 } },
    logScrapeRun: () => {},
  });
  setModule('../electron/v2/ingest/scrape-runs-mirror', {
    mirrorInsertRun: () => {},
    mirrorFinishRun: () => {},
    mirrorInsertRawResult: () => {},
    RUN_TYPE: { dashboard: 'dashboard', comments: 'comments', scheduled: 'scheduled', bulk: 'bulk' },
    STATUS: { success: 'success', failed: 'failed', cancelled: 'cancelled', running: 'running' },
  });
  setModule('../electron/comments-runner', { runCommentsScrape: async () => {} });
  const realSessions = require('../electron/sessions');
  setModule('../electron/sessions', { ...realSessions, sharedSessionStoragePath: () => os.tmpdir() });
  delete require.cache[require.resolve('../electron/scraper-runner')];
  return require('../electron/scraper-runner');
}

async function drain(n = 20) {
  for (let i = 0; i < n; i++) await Promise.resolve();
}

test('overlapping launch for one account/platform coalesces onto one scrape', async () => {
  const runner = freshRunner();
  const gate = deferred();
  let calls = 0;
  setScraper('instagram', async () => { calls += 1; await gate.promise; return minimalResult(); });

  try {
    // Both callers request the SAME depth — that is what makes them the same
    // launch. (An omitted maxPosts is NOT the same request as an explicit 20:
    // SA-009 pins the omitted case to the 'default' sentinel precisely so the
    // key names what the caller asked for rather than today's numeric default.)
    const first = runner.runScraper('acct1', 'instagram', null, { maxPosts: 20 });
    const second = runner.runScraper('acct1', 'instagram', null, { maxPosts: '20' });
    await drain();
    assert.equal(calls, 1, 'the second launch must join the live launch record');
    gate.resolve();
    const [firstResult, secondResult] = await Promise.all([first, second]);
    assert.equal(firstResult, secondResult, 'coalesced callers share the completed scrape result');
  } finally {
    uninstallElectronStub();
  }
});

test('different account/platform launch keys remain independent', async () => {
  const runner = freshRunner();
  const instagramGate = deferred();
  const tiktokGate = deferred();
  const started = [];
  setScraper('instagram', async () => { started.push('instagram'); await instagramGate.promise; return minimalResult(); });
  setScraper('tiktok', async () => { started.push('tiktok'); await tiktokGate.promise; return minimalResult(); });

  try {
    const instagram = runner.runScraper('acct1', 'instagram', null, { maxPosts: 5 });
    const tiktok = runner.runScraper('acct2', 'tiktok', null, { maxPosts: 5 });
    await drain();
    assert.deepEqual(started.sort(), ['instagram', 'tiktok']);
    instagramGate.resolve();
    tiktokGate.resolve();
    await Promise.all([instagram, tiktok]);
  } finally {
    uninstallElectronStub();
  }
});

test('launch guard releases after scraper error', async () => {
  const runner = freshRunner();
  let calls = 0;
  setScraper('instagram', async () => { calls += 1; throw new Error('expected scrape failure'); });

  try {
    await assert.rejects(
      runner.runScraper('acct1', 'instagram', null, { maxPosts: 5 }),
      /expected scrape failure/
    );
    await drain();
    setScraper('instagram', async () => { calls += 1; return minimalResult(); });
    await runner.runScraper('acct1', 'instagram', null, { maxPosts: 5 });
    assert.equal(calls, 2, 'a retry after error must create a new launch record');
  } finally {
    uninstallElectronStub();
  }
});

test('launch guard releases after cancellation', async () => {
  const runner = freshRunner();
  let calls = 0;
  setScraper('instagram', async ({ signal }) => {
    calls += 1;
    await new Promise((_, reject) => {
      signal.addEventListener('abort', () => {
        const err = new Error('Scrape cancelled');
        err.code = 'CANCELLED';
        reject(err);
      }, { once: true });
    });
    return minimalResult();
  });

  try {
    const controller = new AbortController();
    const cancelled = runner.runScraper('acct1', 'instagram', null, { maxPosts: 5 }, controller.signal);
    await drain();
    controller.abort();
    await assert.rejects(cancelled, (err) => err && err.code === 'CANCELLED');
    await drain();
    setScraper('instagram', async () => { calls += 1; return minimalResult(); });
    await runner.runScraper('acct1', 'instagram', null, { maxPosts: 5 });
    assert.equal(calls, 2, 'a retry after cancellation must create a new launch record');
  } finally {
    uninstallElectronStub();
  }
});
