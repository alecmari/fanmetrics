'use strict';

// 1.8.4 (owner ruling 2026-11-20, collector mode) — the scheduled sweep covers
// EVERY included artist, strictly ONE ARTIST AT A TIME, and only one sweep runs
// at once. Also pins the two options main.js uses for once-per-period
// catch-up: `skipAccountIds` (already collected this period) and
// `onArtistDone` (progress recorded before the next artist starts).
//
// Harness copied from tests/scraper-runner-scheduled-cancel-syncs.test.js.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const os = require('os');
const fs = require('fs');
const Module = require('module');

let PER_ARTIST = {};
const acct = (id, tag) => ({
  id, name: `Artist ${id}`,
  platforms: {
    instagram: { enabled: true, username: `${tag}-ig` },
    instagram_2: { enabled: true, username: `${tag}-ig2` },
    tiktok: { enabled: true, username: `${tag}-tt` },
  },
});
let ACCOUNTS = [acct('acct1', 'one'), acct('acct2', 'two')];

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
        autoScrapePerArtist: PER_ARTIST,
      }),
      loadAccounts: () => ({ accounts: ACCOUNTS }),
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


const tick = (ms) => new Promise((r) => setTimeout(r, ms));

// A recorder: every scraper call notes which artist (by username prefix) is in
// flight, so overlap between two artists is visible.
function recorder() {
  const inFlight = new Map(); // artist tag -> count
  const log = { maxArtists: 0, maxSameBaseIg: 0, order: [] };
  let igInFlight = 0;
  const impl = (base) => async (cfg) => {
    const user = (cfg && cfg.platform && cfg.platform.username) || (cfg && cfg.username) || '';
    const tag = String(user).split('-')[0];
    inFlight.set(tag, (inFlight.get(tag) || 0) + 1);
    if (base === 'instagram') { igInFlight++; log.maxSameBaseIg = Math.max(log.maxSameBaseIg, igInFlight); }
    const artistsNow = [...inFlight.values()].filter((n) => n > 0).length;
    log.maxArtists = Math.max(log.maxArtists, artistsNow);
    log.order.push(`${tag}:${user}`);
    await tick(5);
    if (base === 'instagram') igInFlight--;
    inFlight.set(tag, inFlight.get(tag) - 1);
    return { profile: {}, recent_posts: [] };
  };
  return { log, impl };
}

test('all included artists are swept, never two artists at once, instagram sessions one at a time', async () => {
  PER_ARTIST = {};
  ACCOUNTS = [acct('acct1', 'one'), acct('acct2', 'two')];
  const runner = freshRunner({ sheetsSyncSpy: async () => ({ ok: true }) });
  const r = recorder();
  setScraper('instagram', r.impl('instagram'));
  setScraper('tiktok', r.impl('tiktok'));
  const summary = await runner.runScheduledScrapes(null);
  assert.deepEqual(Object.keys(summary).sort(), ['acct1', 'acct2'], 'both artists are in the sweep');
  assert.equal(r.log.maxArtists, 1, 'two artists were never in flight together');
  assert.equal(r.log.maxSameBaseIg, 1, 'instagram and instagram_2 never ran at once');
  const firstTwo = r.log.order.findIndex((x) => x.startsWith('two:'));
  assert.ok(r.log.order.slice(0, firstTwo).every((x) => x.startsWith('one:')), 'artist one finished before artist two began');
  assert.equal(r.log.order.length, 6, 'every enabled platform of both artists ran once');
});

test('an artist switched off in autoScrapePerArtist is not swept (the second-artist cause)', async () => {
  PER_ARTIST = { acct1: false };
  ACCOUNTS = [acct('acct1', 'one'), acct('acct2', 'two')];
  const runner = freshRunner({ sheetsSyncSpy: async () => ({ ok: true }) });
  const r = recorder();
  setScraper('instagram', r.impl('instagram'));
  setScraper('tiktok', r.impl('tiktok'));
  const summary = await runner.runScheduledScrapes(null);
  assert.deepEqual(Object.keys(summary), ['acct2']);
  assert.ok(r.log.order.every((x) => x.startsWith('two:')));
});

test('skipAccountIds skips artists already collected this period; onArtistDone fires per artist', async () => {
  PER_ARTIST = {};
  ACCOUNTS = [acct('acct1', 'one'), acct('acct2', 'two')];
  const runner = freshRunner({ sheetsSyncSpy: async () => ({ ok: true }) });
  const r = recorder();
  setScraper('instagram', r.impl('instagram'));
  setScraper('tiktok', r.impl('tiktok'));
  const done = [];
  const summary = await runner.runScheduledScrapes(null, null, {
    skipAccountIds: ['acct1'],
    onArtistDone: (id, entry) => done.push([id, Object.keys(entry.results).length]),
  });
  assert.equal(summary.acct1.skipped, 'done_this_period');
  assert.ok(r.log.order.every((x) => x.startsWith('two:')), 'the skipped artist was not swept again');
  assert.deepEqual(done, [['acct2', 3]]);
});

test('a second sweep while one runs is refused with E_SWEEP_BUSY; the flag clears after', async () => {
  PER_ARTIST = {};
  ACCOUNTS = [acct('acct1', 'one')];
  const runner = freshRunner({ sheetsSyncSpy: async () => ({ ok: true }) });
  const r = recorder();
  setScraper('instagram', r.impl('instagram'));
  setScraper('tiktok', r.impl('tiktok'));
  const first = runner.runScheduledScrapes(null);
  assert.equal(runner.isScheduledSweepRunning(), true);
  await assert.rejects(() => runner.runScheduledScrapes(null), (e) => e.code === 'E_SWEEP_BUSY');
  await first;
  assert.equal(runner.isScheduledSweepRunning(), false);
  await runner.runScheduledScrapes(null); // a later sweep is allowed again
});

test('skipPlatforms: a platform already successful this period is not swept again', async () => {
  PER_ARTIST = {};
  ACCOUNTS = [acct('acct1', 'one')];
  const runner = freshRunner({ sheetsSyncSpy: async () => ({ ok: true }) });
  const r = recorder();
  setScraper('instagram', r.impl('instagram'));
  setScraper('tiktok', r.impl('tiktok'));
  await runner.runScheduledScrapes(null, null, { skipPlatforms: { acct1: ['instagram', 'tiktok'] } });
  assert.deepEqual(r.log.order, ['one:one-ig2'], 'only the owed platform ran');
});

test('round 4: each successful platform reports its own finish time (okAt), for per-platform bookkeeping', async () => {
  PER_ARTIST = {};
  ACCOUNTS = [acct('acct1', 'one')];
  const runner = freshRunner({ sheetsSyncSpy: async () => ({ ok: true }) });
  const r = recorder();
  setScraper('instagram', r.impl('instagram'));
  setScraper('tiktok', r.impl('tiktok'));
  const before = Date.now();
  let seen = null;
  const summary = await runner.runScheduledScrapes(null, null, { onArtistDone: (_id, entry) => { seen = entry; } });
  const e = summary.acct1;
  assert.deepEqual(Object.keys(e.okAt).sort(), Object.keys(e.results).sort(), 'one time per successful platform');
  for (const v of Object.values(e.okAt)) assert.ok(Number.isFinite(v) && v >= before && v <= Date.now());
  assert.equal(seen, e, 'onArtistDone gets the same entry');
});

test('round 5 D5: a platform the guard dropped for good (twitter) is never attempted, so a healthy sweep has no errors', async () => {
  PER_ARTIST = {};
  const a = acct('acct1', 'one');
  a.platforms.twitter = { enabled: true, username: 'one-tw' };
  a.platforms.twitter_2 = { enabled: true, username: 'one-tw2' };
  ACCOUNTS = [a];
  const runner = freshRunner({ sheetsSyncSpy: async () => ({ ok: true }) });
  const r = recorder();
  setScraper('instagram', r.impl('instagram'));
  setScraper('tiktok', r.impl('tiktok'));
  const summary = await runner.runScheduledScrapes(null);
  assert.deepEqual(summary.acct1.errors, {}, 'no E_TOS_BLOCKED error from the dropped platform');
  assert.deepEqual(Object.keys(summary.acct1.results).sort(), ['instagram', 'instagram_2', 'tiktok']);
  assert.ok(r.log.order.every((x) => !x.includes('-tw')), 'twitter was never attempted');
});

test('beforeArtist: a gate that closes (or throws) stops the sweep before the next artist', async () => {
  PER_ARTIST = {};
  ACCOUNTS = [acct('acct1', 'one'), acct('acct2', 'two'), acct('acct3', 'three')];
  const runner = freshRunner({ sheetsSyncSpy: async () => ({ ok: true }) });
  const r = recorder();
  setScraper('instagram', r.impl('instagram'));
  setScraper('tiktok', r.impl('tiktok'));
  const asked = [];
  const summary = await runner.runScheduledScrapes(null, null, {
    beforeArtist: (id) => { asked.push(id); return id === 'acct1'; },
  });
  assert.ok(r.log.order.every((x) => x.startsWith('one:')), 'only the first artist was swept');
  assert.equal(summary.acct2.skipped, 'gate_closed');
  assert.equal(summary.acct3.skipped, 'gate_closed');
  assert.deepEqual(asked, ['acct1', 'acct2'], 'once closed, the gate is not asked again');

  const r2 = recorder();
  setScraper('instagram', r2.impl('instagram'));
  setScraper('tiktok', r2.impl('tiktok'));
  const s2 = await runner.runScheduledScrapes(null, null, { beforeArtist: () => { throw new Error('boom'); } });
  assert.equal(r2.log.order.length, 0, 'a throwing gate fails closed');
  assert.equal(s2.acct1.skipped, 'gate_closed');
});
