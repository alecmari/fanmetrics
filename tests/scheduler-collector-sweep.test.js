'use strict';

// 1.8.4 (owner ruling 2026-11-20, collector mode) — the scheduler side of the
// collector Mac, driven through electron/main.js's runSchedulerCheck seam:
//   · catch-up is once per period per artist: a sweep where an artist failed
//     only because the network was down stays open (target and lastRunDate
//     unchanged), and the retry passes the artists already collected as
//     skipAccountIds; a completed retry closes the period;
//   · no sweep starts while offline or while another scrape runs, and a skip
//     consumes no day;
//   · a Mac switched to collector by the SETTING sweeps only when its
//     server-confirmed edition role is 'writer' (fails closed without one);
//   · "Run sweep now" refuses when today's sweep already ran or within the
//     hour, and otherwise starts the same sweep.
//
// Harness follows tests/runner-scheduler-call-site.test.js.

process.env.SA_ENABLE_COLLECTION = '1';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'scheduler-collector-sweep-'));
const SCHEDULER_STATE = path.join(TEST_BASE, 'scheduler-state.json');
const ROLE_FILE = path.join(TEST_BASE, 'edition-last-role.json');

const origResolve = Module._resolveFilename;
const origLoad = Module._load;

const electronStubForRunner = {
  app: {
    getPath: () => TEST_BASE, getVersion: () => '0.0.0', getName: () => 'fanmetrics',
    isPackaged: false, setPath: () => {}, setName: () => {}, setAppUserModelId: () => {},
  },
  BrowserWindow: { getAllWindows: () => [] },
};
Module._resolveFilename = function patched(request, parent, ...rest) {
  if (request === 'electron') return request;
  return origResolve.call(this, request, parent, ...rest);
};
Module._load = function patched(request, parent, ...rest) {
  if (request === 'electron') return electronStubForRunner;
  return origLoad.call(this, request, parent, ...rest);
};
const realRunner = require('../electron/scraper-runner');
Module._resolveFilename = origResolve;
Module._load = origLoad;

const calls = [];
let sweepImpl = async () => ({});
let ONLINE = true;
let BUSY = false;
let SETTINGS = {};
let ACCOUNTS = [];

Module._load = function stubLoader(request, ...rest) {
  if (request === 'electron') {
    return {
      app: {
        getVersion: () => '0.0.0', getPath: () => TEST_BASE, getName: () => 'fanmetrics',
        isPackaged: false, setPath: () => {}, setName: () => {}, setAppUserModelId: () => {},
        whenReady: () => ({ then: () => ({ catch: () => {} }) }),
        on: () => {}, quit: () => {}, requestSingleInstanceLock: () => true,
      },
      BrowserWindow: class { static getAllWindows() { return []; } static fromWebContents() { return null; } },
      shell: { openExternal: async () => {} },
      ipcMain: { handle: () => {}, on: () => {} },
      dialog: {},
      Menu: { setApplicationMenu: () => {}, buildFromTemplate: () => ({}) },
      net: { isOnline: () => ONLINE },
    };
  }
  if (request === 'electron-log') {
    return { warn() {}, info() {}, error() {}, debug() {}, transports: { file: { level: 'info' } }, hooks: [] };
  }
  if (request === 'electron-updater') {
    return { autoUpdater: { on() {}, checkForUpdates: () => Promise.resolve(), setFeedURL() {}, quitAndInstall() {}, logger: null, autoDownload: false, autoInstallOnAppQuit: false } };
  }
  if (request === './connections/refresh-job') {
    return { runOnceSafe: async () => ({ walked: 0, refreshed: 0, transient: 0, revoked: 0, errored: 0 }) };
  }
  if (request === './store') {
    return { loadSettings: () => SETTINGS, loadAccounts: () => ({ accounts: ACCOUNTS }), getBasePlatform: (p) => String(p || '').replace(/_\d+$/, '') };
  }
  if (request === './scraper-runner') {
    return {
      ...realRunner,
      hasActiveScrapes: () => BUSY,
      isScheduledSweepRunning: () => false,
      runScheduledScrapes: (emit, signal, opts) => { calls.push({ opts }); return sweepImpl(emit, signal, opts); },
    };
  }
  return origLoad.call(this, request, ...rest);
};

const main = require('../electron/main');
const collectionSwitch = require('../electron/collection-switch');

process.on('exit', () => {
  Module._load = origLoad;
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const readState = () => JSON.parse(fs.readFileSync(SCHEDULER_STATE, 'utf8'));
const writeState = (s) => fs.writeFileSync(SCHEDULER_STATE, JSON.stringify(s));
const settle = async () => { for (let i = 0; i < 6; i++) await new Promise((r) => setImmediate(r)); };

function arm(extra = {}) {
  SETTINGS = { autoScrapeEnabled: true, scrapingFrequency: 'daily', autoScrapeHour: 0 };
  writeState({ nextScheduledAtMs: Date.now() - 60 * 1000, lastRunDate: '2020-01-01', ...extra });
  calls.length = 0;
  ACCOUNTS = [];
  ONLINE = true;
  BUSY = false;
  sweepImpl = async () => ({});
  main._setMainWindowForTests(null);
}

test('network-down artist: period stays open, retry skips the artist already collected, then completes', async () => {
  arm();
  const target = readState().nextScheduledAtMs;
  sweepImpl = async (_e, _s, opts) => {
    const a1 = { name: 'A1', results: { instagram: {} }, errors: {} };
    opts.onArtistDone('a1', a1);
    const a2 = { name: 'A2', results: {}, errors: { instagram: 'net::ERR_INTERNET_DISCONNECTED' } };
    opts.onArtistDone('a2', a2);
    return { a1, a2 };
  };
  main._runSchedulerCheck();
  await settle();
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].opts.skipAccountIds, []);
  let s = readState();
  assert.equal(s.lastAutoScrape.status, 'failed');
  assert.equal(s.lastAutoScrape.network, true);
  assert.equal(s.lastRunDate, '2020-01-01', 'no day consumed');
  assert.equal(s.nextScheduledAtMs, target, 'target unchanged');
  assert.deepEqual(s.period.done, ['a1'], 'only the collected artist is done');

  // Too soon: nothing.
  main._runSchedulerCheck();
  await settle();
  assert.equal(calls.length, 1, 'the network retry floor holds');

  // After the floor, the retry sweeps only what is owed.
  s.lastAutoScrape.failedAtMs = Date.now() - 11 * 60 * 1000;
  writeState(s);
  sweepImpl = async (_e, _sig, opts) => {
    const a2 = { name: 'A2', results: { instagram: {} }, errors: {} };
    opts.onArtistDone('a2', a2);
    return { a1: { skipped: 'done_this_period' }, a2 };
  };
  main._runSchedulerCheck();
  await settle();
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].opts.skipAccountIds, ['a1'], 'the retry never re-sweeps a1');
  s = readState();
  assert.equal(s.lastAutoScrape.status, 'completed');
  assert.notEqual(s.lastRunDate, '2020-01-01');
  assert.ok(s.nextScheduledAtMs > Date.now(), 'target advanced');
  assert.equal(s.period, undefined, 'a completed sweep closes the period');

  // Completed today: no further sweep.
  main._runSchedulerCheck();
  await settle();
  assert.equal(calls.length, 2, 'once per period');
});

test('a platform error that is not the network completes the period (no extra retries)', async () => {
  arm();
  sweepImpl = async () => ({ a1: { results: {}, errors: { instagram: 'Session expired — please log in again' } } });
  main._runSchedulerCheck();
  await settle();
  assert.equal(readState().lastAutoScrape.status, 'completed');
});

test('offline: no sweep starts and no day is consumed; back online it fires', async () => {
  arm();
  ONLINE = false;
  main._runSchedulerCheck();
  await settle();
  assert.equal(calls.length, 0);
  const s = readState();
  assert.equal(s.lastSkippedRun.code, 'E_SCHED_OFFLINE');
  assert.equal(s.lastRunDate, '2020-01-01');
  ONLINE = true;
  main._runSchedulerCheck();
  await settle();
  assert.equal(calls.length, 1);
  assert.equal(readState().lastSkippedRun, undefined, 'a run that proceeds clears the skip');
});

test('busy: a sweep never starts on top of another scrape', async () => {
  arm();
  BUSY = true;
  main._runSchedulerCheck();
  await settle();
  assert.equal(calls.length, 0);
  assert.equal(readState().lastSkippedRun.code, 'E_SCHED_BUSY');
});

test('setting-enabled collector: refused without a confirmed writer role, runs with one', async () => {
  const savedEnv = process.env.SA_ENABLE_COLLECTION;
  delete process.env.SA_ENABLE_COLLECTION;
  collectionSwitch._setSettingReaderForTests(() => true);
  try {
    assert.equal(collectionSwitch.collectionSource(), 'setting');
    arm();
    try { fs.unlinkSync(ROLE_FILE); } catch (_) {}
    main._runSchedulerCheck();
    await settle();
    assert.equal(calls.length, 0, 'no role file: fails closed');
    assert.equal(readState().lastSkippedRun.code, main.SCHED_COLLECTOR_NOT_WRITER);

    fs.writeFileSync(ROLE_FILE, JSON.stringify({ role: 'reader' }));
    assert.equal(main._collectorWriterGate().allow, false, 'a reader role refuses');

    fs.writeFileSync(ROLE_FILE, JSON.stringify({ role: 'writer', at: new Date().toISOString() }));
    arm();
    main._runSchedulerCheck();
    await settle();
    assert.equal(calls.length, 1, 'the confirmed writer sweeps');
  } finally {
    try { fs.unlinkSync(ROLE_FILE); } catch (_) {}
    collectionSwitch._resetForTests();
    process.env.SA_ENABLE_COLLECTION = savedEnv;
  }
});

test('collection off (env unset, setting off): no sweep and Run sweep now refuses', async () => {
  const savedEnv = process.env.SA_ENABLE_COLLECTION;
  delete process.env.SA_ENABLE_COLLECTION;
  collectionSwitch._setSettingReaderForTests(() => false);
  try {
    arm();
    main._runSchedulerCheck();
    await settle();
    assert.equal(calls.length, 0);
    const r = main.requestSweepNow();
    assert.equal(r.ok, false);
    assert.equal(r.code, 'COLLECTION_DISABLED');
  } finally {
    collectionSwitch._resetForTests();
    process.env.SA_ENABLE_COLLECTION = savedEnv;
  }
});

// ── "Run sweep now": at most one successful sweep per artist per period ──────
const DOW = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const todayStr = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const acct = (id, plats) => ({ id, name: `Artist ${id}`, platforms: Object.fromEntries(plats.map((p) => [p, { enabled: true, username: `${id}-${p}` }])) });
const okAll = (at) => ({ 'a1|instagram': at, 'a2|instagram': at, 'a2|tiktok': at });

test('Run sweep now: refused when every included artist succeeded this period (daily)', () => {
  arm();
  SETTINGS = { autoScrapeEnabled: true, scrapingFrequency: 'daily', autoScrapeHour: 0 };
  ACCOUNTS = [acct('a1', ['instagram']), acct('a2', ['instagram', 'tiktok'])];
  const next = Date.now() + 6 * 3600e3;
  writeState({ nextScheduledAtMs: next, lastRunDate: todayStr(), lastRunMs: Date.now() - 5 * 3600e3, platformOk: okAll(Date.now() - 1000) });
  const r = main.requestSweepNow();
  assert.equal(r.ok, false);
  assert.equal(r.code, 'E_SWEEP_NOTHING_OWED');
  assert.match(r.error, /already been swept this period\. The next sweep is \w{3} \d+ \w{3}, \d\d:\d\d\./);
  assert.equal(calls.length, 0);
  assert.equal(main.sweepNowAvailability().allowed, false);
});

test('Run sweep now: refused when every included artist succeeded this period (weekly, swept days ago)', () => {
  arm();
  const d = new Date();
  SETTINGS = { autoScrapeEnabled: true, scrapingFrequency: 'weekly', scrapingDayOfWeek: DOW[(d.getDay() + 4) % 7], autoScrapeHour: 0 };
  ACCOUNTS = [acct('a1', ['instagram']), acct('a2', ['instagram', 'tiktok'])];
  // The period began 3 days ago at 00:00; the sweep then succeeded for everyone.
  const sweptAt = new Date(d.getFullYear(), d.getMonth(), d.getDate() - 3, 0, 30).getTime();
  writeState({ nextScheduledAtMs: Date.now() + 4 * 86400e3, lastRunDate: '2020-01-01', lastRunMs: sweptAt, platformOk: okAll(sweptAt) });
  const r = main.requestSweepNow();
  assert.equal(r.code, 'E_SWEEP_NOTHING_OWED');
  assert.match(r.error, /The next sweep is/);
  // A success from BEFORE this period does not count: everything is owed again.
  const before = new Date(d.getFullYear(), d.getMonth(), d.getDate() - 5).getTime();
  writeState({ nextScheduledAtMs: Date.now() + 4 * 86400e3, lastRunDate: '2020-01-01', lastRunMs: before, platformOk: okAll(before) });
  assert.equal(main.sweepNowAvailability().allowed, true);
});

test('Run sweep now after a non-network failure: allowed, scoped to the owed artist and platform, schedule untouched', async () => {
  arm();
  SETTINGS = { autoScrapeEnabled: true, scrapingFrequency: 'daily', autoScrapeHour: 0 };
  ACCOUNTS = [acct('a1', ['instagram']), acct('a2', ['instagram', 'tiktok'])];
  // Today's scheduled sweep: a1 fine; a2's Instagram sign-in expired, its TikTok fine.
  writeState({ nextScheduledAtMs: Date.now() - 60e3, lastRunDate: '2020-01-01' });
  sweepImpl = async (_e, _s, opts) => {
    const a1 = { results: { instagram: {} }, errors: {} };
    const a2 = { results: { tiktok: {} }, errors: { instagram: 'Session expired — please log in again' } };
    opts.onArtistDone('a1', a1); opts.onArtistDone('a2', a2);
    return { a1, a2 };
  };
  main._runSchedulerCheck();
  await settle();
  let s = readState();
  assert.equal(s.lastAutoScrape.status, 'completed', 'a non-network failure is not retried automatically');
  const target = s.nextScheduledAtMs;
  const lastRunDate = s.lastRunDate;
  assert.ok(target > Date.now());

  // Within the hour: the floor holds.
  assert.equal(main.requestSweepNow().code, 'E_SWEEP_TOO_SOON');
  // The owner reconnects Instagram; an hour later Run sweep now is offered and runs only a2's Instagram.
  s.lastRunMs = Date.now() - 61 * 60e3; writeState(s);
  const avail = main.sweepNowAvailability();
  assert.deepEqual(avail.owed, ['Artist a2']);
  assert.equal(avail.allowed, true);
  assert.equal(avail.periodSwept, true);
  sweepImpl = async (_e, _s, opts) => {
    const a2 = { results: { instagram: {} }, errors: {} };
    opts.onArtistDone('a2', a2);
    return { a1: { skipped: 'done_this_period' }, a2 };
  };
  const r = main.requestSweepNow();
  assert.equal(r.ok, true);
  assert.equal(r.artists, 1);
  await settle();
  const o = calls[calls.length - 1].opts;
  assert.ok(o.skipAccountIds.includes('a1'), 'a1 already succeeded this period');
  assert.deepEqual(o.skipPlatforms, { a2: ['tiktok'] }, 'a2 TikTok already succeeded this period');
  s = readState();
  assert.equal(s.nextScheduledAtMs, target, 'the target is not moved');
  assert.equal(s.lastRunDate, lastRunDate, 'lastRunDate is not moved');
  assert.equal(s.lastAutoScrape.status, 'completed');
  assert.equal(s.lastAutoScrape.trigger, undefined, 'the scheduled record is untouched');
  assert.equal(s.lastManualSweep.status, 'completed');

  // Everything now succeeded this period: no further sweep is possible in it.
  s.lastRunMs = Date.now() - 2 * 3600e3; writeState(s);
  assert.equal(main.requestSweepNow().code, 'E_SWEEP_NOTHING_OWED');
  // And the next period still gets exactly its one scheduled sweep: the timer
  // does nothing until the unchanged target.
  const before = calls.length;
  main._runSchedulerCheck();
  await settle();
  assert.equal(calls.length, before, 'no extra sweep before the next scheduled time');
});

test('Run sweep now while the scheduled sweep is due IS that sweep: one sweep, target advanced once', async () => {
  arm();
  SETTINGS = { autoScrapeEnabled: true, scrapingFrequency: 'daily', autoScrapeHour: 0 };
  ACCOUNTS = [acct('a1', ['instagram'])];
  writeState({ nextScheduledAtMs: Date.now() - 60e3, lastRunDate: '2020-01-01', lastRunMs: Date.now() - 5 * 3600e3 });
  sweepImpl = async (_e, _s, opts) => { const a1 = { results: { instagram: {} }, errors: {} }; opts.onArtistDone('a1', a1); return { a1 }; };
  const r = main.requestSweepNow();
  assert.equal(r.ok, true);
  await settle();
  const s = readState();
  assert.equal(s.lastAutoScrape.status, 'completed');
  assert.equal(s.lastAutoScrape.trigger, 'manual');
  assert.equal(s.lastRunDate, todayStr());
  assert.ok(s.nextScheduledAtMs > Date.now(), 'advanced to the next occurrence, once');
  main._runSchedulerCheck();
  await settle();
  assert.equal(calls.length, 1, 'the timer does not sweep again in this period');
});

test('Run sweep now: refused while offline or with no artist included', () => {
  arm();
  SETTINGS = { autoScrapeEnabled: true, scrapingFrequency: 'daily', autoScrapeHour: 0, autoScrapePerArtist: { a1: false } };
  ACCOUNTS = [acct('a1', ['instagram'])];
  writeState({ nextScheduledAtMs: Date.now() + 3600e3, lastRunDate: '2020-01-01', lastRunMs: Date.now() - 5 * 3600e3 });
  assert.equal(main.requestSweepNow().code, 'E_SWEEP_NO_ARTISTS');
  ONLINE = false;
  assert.equal(main.requestSweepNow().code, 'E_SCHED_OFFLINE');
});

test('a pre-sweep backup is attempted before the runner and recorded; its failure never blocks the sweep', async () => {
  arm();
  main._runSchedulerCheck();
  await settle();
  assert.equal(calls.length, 1, 'the sweep ran');
  const s = readState();
  assert.ok(s.lastPreSweepBackup, 'the backup attempt is recorded');
  assert.equal(typeof s.lastPreSweepBackup.ok, 'boolean');
});
