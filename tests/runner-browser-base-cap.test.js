'use strict';

// U5 — the three-browser-base concurrency cap, proven behaviourally.
//
// electron/scraper-runner.js groups a run's platforms by BASE platform and
// runs at most MAX_CONCURRENT_BROWSER_BASES (3) browser-driven base groups at
// a time; non-browser (API) platforms are not capped. Every browser base owns
// a Chromium profile, so the cap is what keeps a bulk run from forking an
// unbounded number of collector browsers.
//
// The production browser-base set (BROWSER_SESSION_BASES) currently has
// exactly three members, so a cap change would be invisible if the test only
// used real bases: 3 groups can never exceed a cap of 3, 4, or 10. To make the
// cap actually load-bearing, this file stubs
// electron/shared/platform-constants with a SIX-member browser-base set and
// measures peak concurrency through the real scheduler.
//
// Adversarial properties:
//   - raise the cap  -> peak rises above 3   -> red
//   - lower the cap  -> peak drops below 3   -> red
//   - drop the cap   -> peak becomes 6       -> red
//
// The companion assertion (real constants) proves API platforms are NOT
// throttled by the browser cap, so a naive "just serialize everything" fix
// would also go red.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const os = require('os');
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
function uninstallElectronStub() {
  Module._resolveFilename = origResolve;
  Module._load = origLoad;
}

function stubModule(relPath, exports) {
  const resolved = require.resolve(path.join('..', relPath));
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports };
}

function stubCommonDeps() {
  stubModule('electron/store', {
    isTombstoned: () => false,
    loadSettings: () => ({}),
    loadAccounts: () => ({ accounts: [] }),
    getBasePlatform: (p) => String(p || '').replace(/_\d+$/, ''),
    loadLatestData: () => ({}),
    saveAnalyticsData: async () => {},
  });
  stubModule('electron/usage-tracker', { COST_ESTIMATES: {}, logScrapeRun: () => {} });
  stubModule('electron/v2/ingest/scrape-runs-mirror', {
    mirrorInsertRun: () => {}, mirrorFinishRun: () => {}, mirrorInsertRawResult: () => {},
    RUN_TYPE: { dashboard: 'dashboard', comments: 'comments', scheduled: 'scheduled', bulk: 'bulk' },
    STATUS: { success: 'success', failed: 'failed', cancelled: 'cancelled', running: 'running' },
  });
}

// Load scraper-runner with a chosen browser-base set.
function runnerWithBrowserBases(bases) {
  installElectronStub();
  stubCommonDeps();
  stubModule('electron/shared/platform-constants', {
    BROWSER_SESSION_BASES: new Set(bases),
  });
  delete require.cache[require.resolve('../electron/scraper-runner')];
  return require('../electron/scraper-runner');
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// Drive the real group scheduler and record peak concurrency, both overall and
// restricted to a chosen subset of platforms.
async function measure(runner, platforms, { holdMs = 25, watch = null } = {}) {
  const entries = platforms.map(p => [p, { enabled: true }]);
  let live = 0;
  let peak = 0;
  let watchedLive = 0;
  let watchedPeak = 0;
  const started = [];

  const runOne = async (platform) => {
    started.push(platform);
    live += 1;
    peak = Math.max(peak, live);
    const watched = !watch || watch.includes(platform);
    if (watched) { watchedLive += 1; watchedPeak = Math.max(watchedPeak, watchedLive); }
    await sleep(holdMs);
    if (watched) watchedLive -= 1;
    live -= 1;
  };

  await runner.__test._runPlatformEntriesConcurrently(entries, runOne, () => false);
  return { peak, watchedPeak, started };
}

// ---------------------------------------------------------------------------

test('at most three browser bases run concurrently, even with six browser bases available', async () => {
  const BASES = ['instagram', 'tiktok', 'facebook', 'youtube', 'twitter', 'soundcloud'];
  const runner = runnerWithBrowserBases(BASES);

  const { peak, started } = await measure(runner, BASES, { holdMs: 30 });

  assert.equal(started.length, 6, 'every platform must eventually run');
  assert.equal(
    peak, 3,
    `browser-base concurrency must be exactly the cap of 3 (saw ${peak}) — ` +
    'a higher value means the cap was raised or removed; a lower value means ' +
    'the run was needlessly serialized'
  );
  uninstallElectronStub();
});

test('compound keys on the same base never add concurrency (one browser per base)', async () => {
  const BASES = ['instagram', 'tiktok', 'facebook', 'youtube', 'twitter', 'soundcloud'];
  const runner = runnerWithBrowserBases(BASES);

  // instagram + instagram_2 + instagram_3 collapse into ONE base group and run
  // strictly one after another: three handles must not become three browsers.
  const platforms = [
    'instagram', 'instagram_2', 'instagram_3',
    'tiktok', 'facebook', 'youtube', 'twitter', 'soundcloud',
  ];
  const { peak, watchedPeak, started } = await measure(runner, platforms, {
    holdMs: 20,
    watch: ['instagram', 'instagram_2', 'instagram_3'],
  });

  assert.equal(started.length, 8);
  assert.equal(peak, 3, 'the base-group cap still holds with compound keys present');
  assert.equal(watchedPeak, 1, 'the three instagram handles must be strictly serialized');
  uninstallElectronStub();
});

test('API platforms are not throttled by the browser-base cap', async () => {
  // Real production membership: instagram / facebook / tiktok are browser
  // bases; everything else is an API platform and runs unbounded.
  const runner = runnerWithBrowserBases(['instagram', 'facebook', 'tiktok']);

  const apiPlatforms = ['youtube', 'twitter', 'spotify', 'soundcloud', 'bluesky', 'twitch'];
  const { watchedPeak, started } = await measure(
    runner,
    [...apiPlatforms, 'instagram', 'facebook', 'tiktok'],
    { holdMs: 30, watch: apiPlatforms },
  );

  assert.equal(started.length, 9);
  assert.equal(
    watchedPeak, apiPlatforms.length,
    'all six API platforms must run in parallel — the cap governs browsers only'
  );
  uninstallElectronStub();
});

test('a stop signal halts the browser workers without starting further bases', async () => {
  const BASES = ['instagram', 'tiktok', 'facebook', 'youtube', 'twitter', 'soundcloud'];
  const runner = runnerWithBrowserBases(BASES);

  const started = [];
  let stop = false;
  const entries = BASES.map(p => [p, { enabled: true }]);
  const runOne = async (platform) => {
    started.push(platform);
    await sleep(10);
    stop = true; // first completion cancels the rest of the run
  };

  await runner.__test._runPlatformEntriesConcurrently(entries, runOne, () => stop);

  assert.ok(started.length >= 1, 'at least the first wave started');
  assert.ok(
    started.length <= 3,
    `after the stop signal no further base group may be dequeued (started ${started.length})`
  );
  uninstallElectronStub();
});
