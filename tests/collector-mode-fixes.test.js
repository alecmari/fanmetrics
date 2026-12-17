'use strict';

// 1.8.4 collector mode — fixes for the defects an independent verifier found
// (2026-11-20). Driven through electron/main.js's scheduler seams with the
// clock mocked. Pinned to a timezone west of UTC, where the weekly catch-up's
// UTC-midnight reading of lastRunDate fired hours early.
//
// Harness follows tests/scheduler-collector-sweep.test.js.

process.env.TZ = 'America/Chicago';
process.env.SA_ENABLE_COLLECTION = '1';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'collector-mode-fixes-'));
const SCHEDULER_STATE = path.join(TEST_BASE, 'scheduler-state.json');
const ROLE_FILE = path.join(TEST_BASE, 'edition-last-role.json');

const origResolve = Module._resolveFilename;
const origLoad = Module._load;
const appStub = {
  getPath: () => TEST_BASE, getVersion: () => '0.0.0', getName: () => 'fanmetrics',
  isPackaged: false, setPath: () => {}, setName: () => {}, setAppUserModelId: () => {},
};
Module._resolveFilename = function patched(request, parent, ...rest) {
  if (request === 'electron') return request;
  return origResolve.call(this, request, parent, ...rest);
};
Module._load = function patched(request, parent, ...rest) {
  if (request === 'electron') return { app: appStub, BrowserWindow: { getAllWindows: () => [] } };
  return origLoad.call(this, request, parent, ...rest);
};
const realRunner = require('../electron/scraper-runner');
Module._resolveFilename = origResolve;
Module._load = origLoad;

const calls = [];
let sweepImpl = async () => ({});
let ONLINE = true;
let SETTINGS = {};
let ACCOUNTS = [];
let RESTORING = null; // null = the real backup service

Module._load = function stubLoader(request, ...rest) {
  if (request === 'electron') {
    return {
      app: { ...appStub, whenReady: () => ({ then: () => ({ catch: () => {} }) }), on: () => {}, quit: () => {}, requestSingleInstanceLock: () => true },
      BrowserWindow: class { static getAllWindows() { return []; } static fromWebContents() { return null; } },
      shell: { openExternal: async () => {} },
      ipcMain: { handle: () => {}, on: () => {} },
      dialog: {},
      Menu: { setApplicationMenu: () => {}, buildFromTemplate: () => ({}) },
      net: { isOnline: () => ONLINE },
    };
  }
  if (request === 'electron-log') return { warn() {}, info() {}, error() {}, debug() {}, transports: { file: { level: 'info' } }, hooks: [] };
  if (request === 'electron-updater') {
    return { autoUpdater: { on() {}, checkForUpdates: () => Promise.resolve(), setFeedURL() {}, quitAndInstall() {}, logger: null } };
  }
  if (request === './connections/refresh-job') return { runOnceSafe: async () => ({}) };
  if (request === './backup-service' && RESTORING !== null) {
    return { getBackupService: () => ({ _state: () => ({ restoring: RESTORING }), takePreSweepSnapshot: async () => null }) };
  }
  if (request === './store') {
    return { loadSettings: () => SETTINGS, loadAccounts: () => ({ accounts: ACCOUNTS }), getBasePlatform: (p) => String(p || '').replace(/_\d+$/, '') };
  }
  if (request === './scraper-runner') {
    return {
      ...realRunner,
      hasActiveScrapes: () => false,
      isScheduledSweepRunning: () => false,
      runScheduledScrapes: (e, s, opts) => { calls.push({ at: Date.now(), opts }); return sweepImpl(e, s, opts); },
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
const settle = async () => { for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r)); };
const L = (y, mo, d, h, mi = 0) => new Date(y, mo - 1, d, h, mi).getTime();
const A1 = { id: 'a1', name: 'A1', platforms: { instagram: { enabled: true, username: 'x' } } };
const WEEKLY = { autoScrapeEnabled: true, scrapingFrequency: 'weekly', scrapingDayOfWeek: 'sun', autoScrapeHour: 9 };
const okSweep = async (_e, _s, opts) => {
  const out = {};
  for (const a of ACCOUNTS) {
    if ((opts.skipAccountIds || []).includes(a.id)) { out[a.id] = { name: a.name, results: {}, errors: {}, skipped: 'done_this_period' }; continue; }
    const e = { name: a.name, results: { instagram: {} }, errors: {} };
    opts.onArtistDone(a.id, e);
    out[a.id] = e;
  }
  return out;
};
const sweptA1 = () => calls.filter((c) => !(c.opts.skipAccountIds || []).includes('a1'));

function reset() {
  calls.length = 0;
  ONLINE = true;
  SETTINGS = { ...WEEKLY };
  ACCOUNTS = [A1];
  sweepImpl = okSweep;
  main._setMainWindowForTests(null);
}

// ── 1. A sweep that owes nothing never closes the period ────────────────────

test('1: a Sunday-morning wake before the hour does not drop the Nov 22 period; it is swept at 09:00', async (t) => {
  reset();
  t.mock.timers.enable({ apis: ['Date'], now: L(2026, 11, 21, 23, 0) });
  writeState({
    nextScheduledAtMs: L(2026, 11, 22, 9), lastRunDate: '2026-11-15', lastRunMs: L(2026, 11, 15, 9, 5),
    cadence: 'weekly', dayOfWeek: 'sun', timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    lastAutoScrape: { date: '2026-11-15', status: 'completed' }, platformOk: { 'a1|instagram': L(2026, 11, 15, 9, 10) },
  });
  main._runSchedulerCheck(); await settle(); // Sat 23:00
  t.mock.timers.setTime(L(2026, 11, 22, 7, 0)); // slept 8 h, wakes Sun 07:00
  main._runSchedulerCheck(); await settle();
  let s = readState();
  assert.equal(sweptA1().length, 0, 'nothing is swept before the hour');
  assert.equal(s.lastRunDate, '2026-11-15', 'the period is not closed by a sweep that collected nothing');
  assert.equal(s.nextScheduledAtMs, L(2026, 11, 22, 9), 'the target is the Nov 22 09:00 occurrence');
  for (let ms = L(2026, 11, 22, 7, 1); ms <= L(2026, 11, 22, 9, 2); ms += 60000) {
    t.mock.timers.setTime(ms); main._runSchedulerCheck(); await settle();
  }
  assert.equal(sweptA1().length, 1, 'the Nov 22 period gets its one sweep');
  assert.ok(sweptA1()[0].at >= L(2026, 11, 22, 9) && sweptA1()[0].at < L(2026, 11, 22, 9, 5));
  s = readState();
  assert.equal(s.lastRunDate, '2026-11-22');
  assert.equal(s.nextScheduledAtMs, L(2026, 11, 29, 9));
});

test('1: a due tick that owes nothing re-aims the target without a sweep, and a settled failure stops retrying', async (t) => {
  reset();
  // Today's sweep failed, then "Run sweep now" collected everything owed.
  t.mock.timers.enable({ apis: ['Date'], now: L(2026, 11, 22, 11, 0) });
  writeState({
    nextScheduledAtMs: L(2026, 11, 22, 9), lastRunDate: '2026-11-15', lastRunMs: L(2026, 11, 22, 10, 0),
    cadence: 'weekly', dayOfWeek: 'sun', timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    lastAutoScrape: { date: '2026-11-22', status: 'failed', failedAtMs: L(2026, 11, 22, 9, 10) },
    platformOk: { 'a1|instagram': L(2026, 11, 22, 10, 5) },
  });
  main._runSchedulerCheck(); await settle();
  const s = readState();
  assert.equal(calls.length, 0, 'no sweep');
  assert.equal(s.lastAutoScrape.status, 'settled');
  assert.equal(s.lastRunDate, '2026-11-15');
  assert.equal(s.nextScheduledAtMs, L(2026, 11, 29, 9));
  t.mock.timers.setTime(L(2026, 11, 22, 12, 0));
  main._runSchedulerCheck(); await settle();
  assert.equal(calls.length, 0, 'no 30-minute retry loop');
});

test('1: the weekly catch-up reads lastRunDate as a local day and fires only for a missed occurrence', () => {
  const { computeNextScheduledAtMsForCadenceWithCatchup: f } = require('../electron/shared/scheduler');
  // Sun Nov 22 07:00 Chicago, last swept Sun Nov 15: no occurrence missed → this morning's 09:00.
  assert.equal(f(new Date(L(2026, 11, 22, 7)), 'weekly', 9, 'sun', null, '2026-11-15', '2026-11-22'), L(2026, 11, 22, 9));
  // Sun Nov 22 10:00, last swept Nov 15: the 09:00 occurrence was missed → now.
  assert.equal(f(new Date(L(2026, 11, 22, 10)), 'weekly', 9, 'sun', null, '2026-11-15', '2026-11-22'), L(2026, 11, 22, 10));
  // Two weeks idle → now.
  assert.equal(f(new Date(L(2026, 11, 25, 7)), 'weekly', 9, 'sun', null, '2026-11-08', '2026-11-25'), L(2026, 11, 25, 7));
});

// ── 2. The collector gate does not trust a remembered 'writer' forever ──────

const role = require('../electron/shared/edition-confirmed-role');
const DAY = 86400000;
const writeRole = (r, atMs) => fs.writeFileSync(ROLE_FILE, JSON.stringify(atMs === undefined ? { role: r } : { role: r, at: new Date(atMs).toISOString() }));
const dropRole = () => { try { fs.unlinkSync(ROLE_FILE); } catch (_) {} };

async function asSettingCollector(fn) {
  const savedEnv = process.env.SA_ENABLE_COLLECTION;
  delete process.env.SA_ENABLE_COLLECTION;
  collectionSwitch._setSettingReaderForTests(() => true);
  role._resetLiveRoleForTests();
  try { await fn(); } finally {
    dropRole();
    role._resetLiveRoleForTests();
    collectionSwitch._resetForTests();
    process.env.SA_ENABLE_COLLECTION = savedEnv;
  }
}

test('2: collectorWriterVerdict — live role wins; a file writer counts only while fresh (10 days)', () => {
  const now = Date.now();
  role._resetLiveRoleForTests();
  dropRole();
  assert.deepEqual(role.collectorWriterVerdict({ userDataDir: TEST_BASE, nowMs: now }), { ok: false, role: null, why: 'none' });
  writeRole('writer', now - 9 * DAY);
  assert.equal(role.collectorWriterVerdict({ userDataDir: TEST_BASE, nowMs: now }).ok, true, 'nine days offline still sweeps');
  writeRole('writer', now - 11 * DAY);
  assert.deepEqual(role.collectorWriterVerdict({ userDataDir: TEST_BASE, nowMs: now }), { ok: false, role: 'writer', why: 'stale' });
  writeRole('writer');
  assert.equal(role.collectorWriterVerdict({ userDataDir: TEST_BASE, nowMs: now }).why, 'stale', 'a file with no date is not fresh');
  role.noteLiveRole('writer');
  assert.equal(role.collectorWriterVerdict({ userDataDir: TEST_BASE, nowMs: now }).why, 'live', 'the live host confirming writer this launch wins');
  role.noteLiveRole('reader');
  writeRole('writer', now);
  assert.equal(role.collectorWriterVerdict({ userDataDir: TEST_BASE, nowMs: now }).ok, false, 'a live reader always refuses');
  role._resetLiveRoleForTests();
  dropRole();
});

test('2: a setting collector with a stale writer file does not sweep and records why', async (t) => {
  await asSettingCollector(async () => {
    reset();
    t.mock.timers.enable({ apis: ['Date'], now: L(2026, 12, 6, 9, 1) });
    writeState({ nextScheduledAtMs: L(2026, 12, 6, 9), lastRunDate: '2026-11-29', lastRunMs: L(2026, 11, 29, 9), cadence: 'weekly', dayOfWeek: 'sun', timezone: Intl.DateTimeFormat().resolvedOptions().timeZone });
    writeRole('writer', L(2026, 11, 20, 9));
    main._runSchedulerCheck(); await settle();
    assert.equal(calls.length, 0);
    assert.equal(readState().lastSkippedRun.code, main.SCHED_COLLECTOR_ROLE_STALE);
    assert.equal(main.requestSweepNow().code, main.SCHED_COLLECTOR_ROLE_STALE);
    writeRole('writer', L(2026, 12, 5, 9));
    main._runSchedulerCheck(); await settle();
    assert.equal(calls.length, 1, 'a fresh confirmation sweeps');
  });
});

test('2: the gate is re-checked between artists; losing the writer role stops the sweep and keeps the period open', async (t) => {
  await asSettingCollector(async () => {
    reset();
    ACCOUNTS = [A1, { id: 'a2', name: 'A2', platforms: { instagram: { enabled: true, username: 'y' } } }];
    t.mock.timers.enable({ apis: ['Date'], now: L(2026, 12, 13, 9, 1) });
    writeState({ nextScheduledAtMs: L(2026, 12, 13, 9), lastRunDate: '2026-12-06', lastRunMs: L(2026, 12, 6, 9), cadence: 'weekly', dayOfWeek: 'sun', timezone: Intl.DateTimeFormat().resolvedOptions().timeZone });
    writeRole('writer', L(2026, 12, 13, 8));
    const swept = [];
    sweepImpl = async (_e, _s, opts) => {
      const out = {};
      for (const a of ACCOUNTS) {
        if (!opts.beforeArtist(a.id)) { out[a.id] = { name: a.name, results: {}, errors: {}, skipped: 'gate_closed' }; continue; }
        swept.push(a.id);
        const e = { name: a.name, results: { instagram: {} }, errors: {} };
        opts.onArtistDone(a.id, e);
        out[a.id] = e;
        writeRole('reader', Date.now()); // the owner moves the writer mid-sweep
      }
      return out;
    };
    main._runSchedulerCheck(); await settle();
    assert.deepEqual(swept, ['a1'], 'a2 is not swept once this Mac is no longer the writer');
    const s = readState();
    assert.equal(s.lastAutoScrape.status, 'failed');
    // A confirmed reader is refused by the reader gate, ahead of the collector gate.
    assert.equal(s.lastAutoScrape.code, 'E_SCHED_READER');
    assert.equal(s.lastSkippedRun.code, 'E_SCHED_READER');
    assert.equal(s.lastRunDate, '2026-12-06', 'the period stays open');
  });
});

// ── 3b. Nothing can be running at boot ───────────────────────────────────────

test('3b: a persisted running sweep and a running top-up become interrupted failures at scheduler start', () => {
  const at = Date.now() - 3600e3;
  writeState({ lastAutoScrape: { date: '2026-11-22', status: 'running', startedAtMs: at }, manualSweep: { status: 'running', startedAtMs: at }, lastRunDate: '2026-11-15' });
  assert.equal(main._clearRunningMarkersAtBoot(), true);
  const s = readState();
  assert.equal(s.lastAutoScrape.status, 'failed');
  assert.equal(s.lastAutoScrape.code, 'E_SWEEP_INTERRUPTED');
  assert.equal(s.lastAutoScrape.date, '2026-11-22');
  assert.equal(s.manualSweep, undefined);
  assert.equal(s.lastManualSweep.status, 'failed');
  assert.equal(s.lastRunDate, '2026-11-15', 'the period stays open');
  assert.equal(main._clearRunningMarkersAtBoot(), false, 'nothing to do the second time');
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'main.js'), 'utf8');
  assert.match(src, /_clearRunningMarkersAtBoot\(\);\n\s*_runSchedulerCheckSafe\(\);\n\s*schedulerInterval = setInterval/, 'startScheduler clears the markers before its first tick');
});

// ── 4. Losing scheduler-state.json never re-sweeps the period ───────────────

test('4: with scheduler-state.json lost, Run sweep now reads this period\'s successes from the run ledger', async (t) => {
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE scrape_runs (id TEXT PRIMARY KEY, account_id TEXT, platform_key TEXT, base_platform TEXT,
    run_type TEXT NOT NULL, status TEXT NOT NULL, started_at TEXT NOT NULL, finished_at TEXT, duration_ms INTEGER,
    error_message TEXT, meta_json TEXT NOT NULL DEFAULT '{}')`);
  const ins = db.prepare('INSERT INTO scrape_runs (id, account_id, platform_key, run_type, status, started_at, finished_at) VALUES (?,?,?,?,?,?,?)');
  ins.run('p', null, null, 'scheduled', 'success', new Date(L(2026, 11, 22, 9)).toISOString(), new Date(L(2026, 11, 22, 9, 12)).toISOString());
  ins.run('c', 'a1', 'instagram', 'scheduled', 'success', new Date(L(2026, 11, 22, 9)).toISOString(), new Date(L(2026, 11, 22, 9, 10)).toISOString());
  main._setLedgerDbForTests(db);
  try {
    reset();
    t.mock.timers.enable({ apis: ['Date'], now: L(2026, 11, 22, 12, 0) });
    try { fs.unlinkSync(SCHEDULER_STATE); } catch (_) {}
    const r = main.requestSweepNow();
    await settle();
    assert.equal(r.code, 'E_SWEEP_NOTHING_OWED', 'a1 already succeeded this period per the ledger');
    assert.equal(calls.length, 0);
    // A success from the previous period does not count: a1 is owed again next week.
    t.mock.timers.setTime(L(2026, 11, 29, 12, 0));
    const r2 = main.requestSweepNow();
    await settle();
    assert.equal(r2.ok, true);
    assert.equal(sweptA1().length, 1);
  } finally {
    main._setLedgerDbForTests(undefined);
  }
});

// ── 11. Run sweep now on a setting collector without the writer role ────────

test('11: Run sweep now on a setting collector refuses with no role file and with a reader role', async (t) => {
  await asSettingCollector(async () => {
    reset();
    t.mock.timers.enable({ apis: ['Date'], now: L(2026, 12, 20, 12, 0) });
    writeState({ nextScheduledAtMs: L(2026, 12, 27, 9), lastRunDate: '2026-12-13', lastRunMs: L(2026, 12, 13, 9), cadence: 'weekly', dayOfWeek: 'sun' });
    dropRole();
    const none = main.requestSweepNow();
    assert.equal(none.ok, false);
    assert.equal(none.code, main.SCHED_COLLECTOR_NOT_WRITER);
    assert.match(none.error, /not the team’s writer/);
    writeRole('reader', L(2026, 12, 20, 11));
    const reader = main.requestSweepNow();
    assert.equal(reader.ok, false);
    assert.equal(reader.code, 'E_SCHED_READER');
    assert.equal(main.sweepNowAvailability().allowed, false);
    await settle();
    assert.equal(calls.length, 0, 'nothing swept');
  });
});

// ── 6. A top-up in its backup phase holds the scheduler back ────────────────

test('6: the scheduler does not start beside a Run sweep now top-up that is still running', async (t) => {
  reset();
  t.mock.timers.enable({ apis: ['Date'], now: L(2027, 1, 3, 9, 1) });
  writeState({
    nextScheduledAtMs: L(2027, 1, 3, 9), lastRunDate: '2026-12-27', lastRunMs: L(2027, 1, 3, 8, 59),
    cadence: 'weekly', dayOfWeek: 'sun', timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    lastAutoScrape: { date: '2026-12-27', status: 'completed' }, manualSweep: { status: 'running', startedAtMs: L(2027, 1, 3, 8, 59) },
  });
  main._runSchedulerCheck(); await settle();
  assert.equal(calls.length, 0);
  assert.equal(readState().lastSkippedRun.code, 'E_SCHED_BUSY');
  // A marker older than 6 hours is a crashed top-up, not a busy one.
  const s = readState();
  s.manualSweep.startedAtMs = L(2027, 1, 3, 2, 0);
  writeState(s);
  main._runSchedulerCheck(); await settle();
  assert.equal(calls.length, 1);
});

// ── 10. No scheduled sweep starts during a Restore ──────────────────────────

test('10: the scheduler tick and Run sweep now meet the restore gate', async (t) => {
  reset();
  t.mock.timers.enable({ apis: ['Date'], now: L(2027, 1, 10, 9, 1) });
  writeState({
    nextScheduledAtMs: L(2027, 1, 10, 9), lastRunDate: '2027-01-03', lastRunMs: L(2027, 1, 3, 9),
    cadence: 'weekly', dayOfWeek: 'sun', timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    lastAutoScrape: { date: '2027-01-03', status: 'completed' },
  });
  RESTORING = true;
  try {
    main._runSchedulerCheck(); await settle();
    assert.equal(calls.length, 0, 'no sweep during a restore');
    const s = readState();
    assert.equal(s.lastSkippedRun.code, 'E_RESTORE_IN_PROGRESS');
    assert.equal(s.lastRunDate, '2027-01-03', 'no day consumed');
    assert.equal(main.requestSweepNow().code, 'E_RESTORE_IN_PROGRESS');
    RESTORING = false;
    main._runSchedulerCheck(); await settle();
    assert.equal(calls.length, 1, 'after the restore the still-due sweep runs');
  } finally {
    RESTORING = null;
  }
});

// ── Round 2 (second verifier pass) ──────────────────────────────────────────

const A2 = { id: 'a2', name: 'A2', platforms: { instagram: { enabled: true, username: 'y' } } };
const DAILY = { autoScrapeEnabled: true, scrapingFrequency: 'daily', autoScrapeHour: 9 };
const sweptId = (id) => calls.filter((c) => !(c.opts.skipAccountIds || []).includes(id));
async function tickEvery(t, fromMs, toMs, stepMs) {
  for (let ms = fromMs; ms <= toMs; ms += stepMs) { t.mock.timers.setTime(ms); main._runSchedulerCheck(); await settle(); }
}

test('R1: a settle clears the done-list, so the next period sweeps every artist instead of skipping them all', async (t) => {
  reset();
  SETTINGS = { ...DAILY };
  ACCOUNTS = [A1, A2];
  // The app quit at 09:12 after both artists were recorded, before the
  // completion bookkeeping: the done-list is keyed on the OLD lastRunDate.
  t.mock.timers.enable({ apis: ['Date'], now: L(2026, 11, 22, 9, 20) });
  writeState({
    nextScheduledAtMs: L(2026, 11, 22, 9), lastRunDate: '2026-11-21', lastRunMs: L(2026, 11, 22, 9, 0),
    cadence: 'daily', dayOfWeek: 'sun', timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    lastAutoScrape: { date: '2026-11-22', status: 'running', startedAtMs: L(2026, 11, 22, 9, 0) },
    period: { key: 'since:2026-11-21', done: ['a1', 'a2'] },
    platformOk: { 'a1|instagram': L(2026, 11, 22, 9, 5), 'a2|instagram': L(2026, 11, 22, 9, 10) },
  });
  main._clearRunningMarkersAtBoot();
  await tickEvery(t, L(2026, 11, 22, 9, 20), L(2026, 11, 22, 23, 50), 30 * 60000);
  assert.equal(calls.length, 0, 'nothing owed on Nov 22: no sweep');
  assert.equal(readState().period, undefined, 'the settle dropped the stale done-list');
  await tickEvery(t, L(2026, 11, 23, 0, 0), L(2026, 11, 23, 15, 0), 10 * 60000);
  assert.equal(sweptId('a1').length, 1, 'a1 swept once in the Nov 23 period');
  assert.equal(sweptId('a2').length, 1, 'a2 swept once in the Nov 23 period');
  assert.ok(calls[0].at >= L(2026, 11, 23, 9) && calls[0].at < L(2026, 11, 23, 9, 15));
  assert.equal(readState().lastRunDate, '2026-11-23');
});

test('R5b: a weekly wake after a missed occurrence fires even when the last (late) run was under seven days ago', async (t) => {
  const { computeNextScheduledAtMsForCadenceWithCatchup: f, computeNextScheduledAtMsForCadence: nx } = require('../electron/shared/scheduler');
  // Mon 13:00 weekly; last week's sweep ran late on Wed Jun 24; the Mac slept
  // across Mon Jun 29 13:00 and wakes Tue Jun 30 21:45 (6 days after Jun 24).
  assert.equal(f(new Date(L(2026, 6, 30, 21, 45)), 'weekly', 13, 'mon', null, '2026-06-24', '2026-06-30'), L(2026, 6, 30, 21, 45));
  // Never early: swept on the occurrence day, now before the next occurrence.
  assert.equal(f(new Date(L(2026, 7, 6, 12, 0)), 'weekly', 13, 'mon', null, '2026-06-29', '2026-07-06'), L(2026, 7, 6, 13));
  assert.equal(f(new Date(L(2026, 7, 1, 9, 0)), 'weekly', 13, 'mon', null, '2026-06-30', '2026-07-01'), L(2026, 7, 6, 13));
  // A small seeded sweep of the grid: never early, never a dropped occurrence.
  let seed = 11; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const dows = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
  const day = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  for (let i = 0; i < 3000; i++) {
    const hour = Math.floor(rnd() * 24); const dow = dows[Math.floor(rnd() * 7)];
    const occ = nx(new Date(Date.UTC(2026, 0, 1) + Math.floor(rnd() * 360) * DAY), 'weekly', hour, dow, null);
    const occNext = nx(new Date(occ), 'weekly', hour, dow, null);
    const sweptAt = occ + Math.floor(rnd() * 3 * DAY);
    if (sweptAt >= occNext) continue;
    const now = sweptAt + 60000 + Math.floor(rnd() * 16 * DAY);
    const r = f(new Date(now), 'weekly', hour, dow, null, day(sweptAt), day(now));
    if (now < occNext) assert.notEqual(r, now, `early fire ${hour} ${dow} ${new Date(now)}`);
    else assert.ok(r <= now, `dropped occurrence ${hour} ${dow} ${new Date(now)}`);
  }
  // Through the scheduler: the wake sweeps once and the target moves to Jul 6.
  reset();
  SETTINGS = { autoScrapeEnabled: true, scrapingFrequency: 'weekly', scrapingDayOfWeek: 'mon', autoScrapeHour: 13 };
  t.mock.timers.enable({ apis: ['Date'], now: L(2026, 6, 29, 10, 0) });
  writeState({
    nextScheduledAtMs: L(2026, 6, 29, 13), lastRunDate: '2026-06-24', lastRunMs: L(2026, 6, 24, 6, 20),
    cadence: 'weekly', dayOfWeek: 'mon', timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    lastAutoScrape: { date: '2026-06-24', status: 'completed' }, platformOk: { 'a1|instagram': L(2026, 6, 24, 6, 25) },
  });
  main._runSchedulerCheck(); await settle();
  await tickEvery(t, L(2026, 6, 30, 21, 45), L(2026, 7, 1, 2, 0), 15 * 60000);
  assert.equal(calls.length, 1, 'the Jun 29 period is swept once, on wake');
  assert.equal(readState().nextScheduledAtMs, L(2026, 7, 6, 13));
});

test('R4: the clock set back two days right after a sweep does not re-sweep; the pinned success is owed again next period', async (t) => {
  reset();
  SETTINGS = { ...DAILY };
  t.mock.timers.enable({ apis: ['Date'], now: L(2026, 11, 22, 9, 59) });
  writeState({
    nextScheduledAtMs: L(2026, 11, 23, 9), lastRunDate: '2026-11-22', lastRunMs: L(2026, 11, 22, 9, 0),
    cadence: 'daily', dayOfWeek: 'sun', timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    lastAutoScrape: { date: '2026-11-22', status: 'completed' }, platformOk: { 'a1|instagram': L(2026, 11, 22, 9, 5) },
  });
  main._runSchedulerCheck(); await settle();
  await tickEvery(t, L(2026, 11, 20, 10, 0), L(2026, 11, 20, 12, 0), 5 * 60000);
  assert.equal(sweptA1().length, 0, 'no second sweep one real hour after the success');
  assert.equal(readState().platformOk['a1|instagram'], L(2026, 11, 20, 10, 0), 'the future success is pinned to the first tick after the jump');
  // The next period by the (corrected) clock owes it once.
  await tickEvery(t, L(2026, 11, 21, 8, 0), L(2026, 11, 21, 10, 0), 5 * 60000);
  assert.equal(sweptA1().length, 1, 'swept once in the Nov 21 period');
});

test('R3: after a nothing-owed settle the daily stale-target heal does not pull the target back every tick; tomorrow still sweeps', async (t) => {
  reset();
  SETTINGS = { ...DAILY };
  t.mock.timers.enable({ apis: ['Date'], now: L(2026, 11, 22, 9, 45) });
  // Today's sweep failed, then Run sweep now collected everything owed.
  writeState({
    nextScheduledAtMs: L(2026, 11, 22, 9), lastRunDate: '2026-11-21', lastRunMs: L(2026, 11, 22, 9, 0),
    cadence: 'daily', dayOfWeek: 'sun', timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    lastAutoScrape: { date: '2026-11-22', status: 'failed', failedAtMs: L(2026, 11, 22, 9, 10) },
    platformOk: { 'a1|instagram': L(2026, 11, 22, 9, 5) },
  });
  const seen = [];
  let writes = 0;
  const realRename = fs.renameSync;
  fs.renameSync = function countingRename(from, to, ...rest) {
    if (String(to) === SCHEDULER_STATE) writes += 1;
    return realRename.call(this, from, to, ...rest);
  };
  try {
    for (let ms = L(2026, 11, 22, 9, 45); ms <= L(2026, 11, 22, 23, 45); ms += 10 * 60000) {
      t.mock.timers.setTime(ms); main._runSchedulerCheck(); await settle();
      seen.push(readState().nextScheduledAtMs);
    }
  } finally {
    fs.renameSync = realRename;
  }
  assert.equal(calls.length, 0, 'nothing owed today: no sweep');
  // settle + the one-time record of the schedule hour (+1 slack): the heal/settle loop wrote twice per tick.
  assert.ok(writes <= 3, `scheduler-state.json written ${writes} times over 85 ticks (the heal/settle loop wrote twice per tick)`);
  assert.deepEqual([...new Set(seen)], [L(2026, 11, 23, 9)], 'the target rests at tomorrow 09:00 on every tick');
  let s = readState();
  assert.equal(s.lastSettled.date, '2026-11-22');
  assert.equal(s.lastAutoScrape.status, 'settled');
  assert.equal(s.lastRunDate, '2026-11-21', 'a settle is not a sweep: lastRunDate is untouched');
  // The settle stamp does not block the next period's owed sweep.
  await tickEvery(t, L(2026, 11, 23, 8, 50), L(2026, 11, 23, 9, 10), 60000);
  assert.equal(sweptA1().length, 1, 'swept once in the Nov 23 period');
  s = readState();
  assert.equal(s.lastRunDate, '2026-11-23');
});

function ledgerDb(rows) {
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE scrape_runs (id TEXT PRIMARY KEY, account_id TEXT, platform_key TEXT, base_platform TEXT,
    run_type TEXT NOT NULL, status TEXT NOT NULL, started_at TEXT NOT NULL, finished_at TEXT, duration_ms INTEGER,
    error_message TEXT, meta_json TEXT NOT NULL DEFAULT '{}')`);
  const ins = db.prepare('INSERT INTO scrape_runs (id, account_id, platform_key, run_type, status, started_at, finished_at) VALUES (?,?,?,?,?,?,?)');
  rows.forEach(([acct, plat, ms], i) => ins.run(`r${i}`, acct, plat, 'scheduled', 'success', new Date(ms).toISOString(), new Date(ms).toISOString()));
  return db;
}

test('R2: the run ledger is merged with a partial or older platformOk, per key, latest wins; an unreadable ledger leaves the state alone', async (t) => {
  const P = require('../electron/shared/sweep-plan');
  const now = L(2026, 11, 22, 12, 0);
  assert.deepEqual(P.mergeOk({ a: 5, b: 9 }, { a: 7, b: 3, c: 4 }, now), { a: 7, b: 9, c: 4 });
  // A future-dated ledger row: pinned to now only where the state has no entry.
  assert.deepEqual(P.mergeOk({ a: 5 }, { a: now + DAY, c: now + DAY }, now), { a: 5, c: now });
  const B1 = { id: 'b1', name: 'B1', platforms: { instagram: { enabled: true, username: 'x' }, tiktok: { enabled: true, username: 'x' } } };
  const weekly = { nextScheduledAtMs: L(2026, 11, 22, 9), lastRunDate: '2026-11-15', lastRunMs: L(2026, 11, 15, 9, 0), cadence: 'weekly', dayOfWeek: 'sun', timezone: Intl.DateTimeFormat().resolvedOptions().timeZone };
  try {
    // An older state copy (last week's entries) — the ledger has both artists this period.
    reset();
    ACCOUNTS = [A1, A2];
    main._setLedgerDbForTests(ledgerDb([['a1', 'instagram', L(2026, 11, 22, 9, 5)], ['a2', 'instagram', L(2026, 11, 22, 9, 8)]]));
    t.mock.timers.enable({ apis: ['Date'], now });
    writeState({ ...weekly, lastAutoScrape: { date: '2026-11-15', status: 'completed' }, platformOk: { 'a1|instagram': L(2026, 11, 15, 9, 5), 'a2|instagram': L(2026, 11, 15, 9, 8) } });
    main._runSchedulerCheck(); await settle();
    assert.equal(calls.length, 0, 'nobody is swept a second time in the Nov 22 period');
    assert.equal(readState().platformOk['a1|instagram'], L(2026, 11, 22, 9, 5), 'the merged record is kept');

    // A crash part-way through a two-platform artist: instagram is only in the ledger.
    reset();
    ACCOUNTS = [A1, B1];
    sweepImpl = async () => ({ b1: { name: 'B1', results: { tiktok: {} }, errors: {} } });
    main._setLedgerDbForTests(ledgerDb([['a1', 'instagram', L(2026, 11, 22, 9, 2)], ['b1', 'instagram', L(2026, 11, 22, 9, 6)]]));
    t.mock.timers.setTime(L(2026, 11, 22, 10, 0));
    writeState({ ...weekly, lastAutoScrape: { date: '2026-11-22', status: 'failed', failedAtMs: L(2026, 11, 22, 9, 30) }, lastRunMs: L(2026, 11, 22, 9, 0), platformOk: { 'a1|instagram': L(2026, 11, 22, 9, 3) } });
    main._runSchedulerCheck(); await settle();
    assert.equal(calls.length, 1, 'the retry runs for what is owed');
    assert.deepEqual(calls[0].opts.skipPlatforms.b1, ['instagram'], 'b1 instagram is not swept again');
    assert.ok(calls[0].opts.skipAccountIds.includes('a1'));

    // Unreadable database: the state file alone decides (no crash, no extra skip).
    reset();
    main._setLedgerDbForTests({ prepare() { throw new Error('database is locked'); } });
    t.mock.timers.setTime(L(2026, 11, 22, 12, 0));
    writeState({ ...weekly, lastAutoScrape: { date: '2026-11-15', status: 'completed' }, platformOk: { 'a1|instagram': L(2026, 11, 22, 9, 5) } });
    main._runSchedulerCheck(); await settle();
    assert.equal(calls.length, 0, 'the state entry still counts');
    assert.equal(main.requestSweepNow().code, 'E_SWEEP_NOTHING_OWED');
  } finally {
    main._setLedgerDbForTests(undefined);
  }
});

// ── Round 3 (third verifier pass) ───────────────────────────────────────────

const TZN = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
const sweepTimes = () => calls.map((c) => c.at);

test('round 3 #5: a catch-up before the hour on the occurrence day, then a sleep, does not drop that day\'s period', async (t) => {
  const { computeNextScheduledAtMsForCadenceWithCatchup: f } = require('../electron/shared/scheduler');
  // Completed 07:55 Mon, weekly Mon 09:00, now 10:00: the 09:00 occurrence came after it.
  assert.equal(f(new Date(L(2026, 11, 23, 10)), 'weekly', 9, 'mon', null, '2026-11-23', '2026-11-23', { lastRunMs: L(2026, 11, 23, 7, 56) }), L(2026, 11, 23, 10));
  // Without the time, the date reading is kept (no new catch-up).
  assert.equal(f(new Date(L(2026, 11, 23, 10)), 'weekly', 9, 'mon', null, '2026-11-23', '2026-11-23'), L(2026, 11, 30, 9));
  assert.equal(f(new Date(L(2026, 11, 23, 10)), 'daily', 9, null, null, '2026-11-23', '2026-11-23', { lastRunMs: L(2026, 11, 23, 7, 56) }), L(2026, 11, 23, 10));
  assert.equal(f(new Date(L(2026, 11, 23, 10)), 'daily', 9, null, null, '2026-11-23', '2026-11-23', { lastRunMs: L(2026, 11, 23, 9, 5) }), L(2026, 11, 24, 9));
  reset();
  SETTINGS = { autoScrapeEnabled: true, scrapingFrequency: 'weekly', scrapingDayOfWeek: 'mon', autoScrapeHour: 9 };
  t.mock.timers.enable({ apis: ['Date'], now: L(2026, 11, 23, 7, 55) });
  writeState({
    nextScheduledAtMs: L(2026, 11, 16, 9), lastRunDate: '2026-11-09', lastRunMs: L(2026, 11, 9, 9, 0),
    cadence: 'weekly', dayOfWeek: 'mon', timezone: TZN(),
    lastAutoScrape: { date: '2026-11-09', status: 'completed' }, platformOk: { 'a1|instagram': L(2026, 11, 9, 9, 5) },
  });
  await tickEvery(t, L(2026, 11, 23, 7, 55), L(2026, 11, 23, 8, 30), 60000);
  assert.equal(calls.length, 1, 'the boot catch-up for the Nov 16 period');
  // Sleeps 08:30 → 10:00, then awake all week.
  await tickEvery(t, L(2026, 11, 23, 10, 0), L(2026, 11, 30, 8, 59), 9 * 60000);
  const inPeriod = sweepTimes().filter((at) => at >= L(2026, 11, 23, 9) && at < L(2026, 11, 30, 9));
  assert.equal(inPeriod.length, 1, 'the Nov 23 period is swept exactly once');
});

test('round 4 #1+2: a schedule change never sweeps at once; the next sweep is the next time on the NEW schedule; two-step edits equal the direct edit; never twice in one new period', async (t) => {
  const base = (over) => ({
    lastRunDate: '2026-11-16', lastRunMs: L(2026, 11, 16, 9, 5), timezone: TZN(), hour: 9,
    lastAutoScrape: { date: '2026-11-16', status: 'completed' }, platformOk: { 'a1|instagram': L(2026, 11, 16, 9, 5) }, ...over,
  });
  const daily18 = (over) => base({ lastRunDate: '2026-11-18', lastRunMs: L(2026, 11, 18, 9, 5), lastAutoScrape: { date: '2026-11-18', status: 'completed' }, platformOk: { 'a1|instagram': L(2026, 11, 18, 9, 5) }, nextScheduledAtMs: L(2026, 11, 19, 9), cadence: 'daily', dayOfWeek: 'sun', ...over });
  const W = (dow) => ({ scrapingFrequency: 'weekly', scrapingDayOfWeek: dow, autoScrapeHour: 9 });
  const D = (h) => ({ scrapingFrequency: 'daily', autoScrapeHour: h });
  // Last sweep Mon Nov 16 09:05 (weekly) or Wed Nov 18 09:05 (daily); the change is made Wed Nov 18 09:59.
  // `uncovered`: the new period in force at the change holds no sweep. It is not
  // swept (no catch-up: never over-collect) and Status shows it, never OK.
  const cases = [
    { name: 'weekly mon → tue', from: W('mon'), to: [W('tue')], state: base({ nextScheduledAtMs: L(2026, 11, 23, 9), cadence: 'weekly', dayOfWeek: 'mon' }), first: L(2026, 11, 24, 9), uncovered: true },
    { name: 'weekly mon → tue → wed (two steps)', from: W('mon'), to: [W('tue'), W('wed')], state: base({ nextScheduledAtMs: L(2026, 11, 23, 9), cadence: 'weekly', dayOfWeek: 'mon' }), first: L(2026, 11, 25, 9), uncovered: true },
    { name: 'weekly mon → wed (direct)', from: W('mon'), to: [W('wed')], state: base({ nextScheduledAtMs: L(2026, 11, 23, 9), cadence: 'weekly', dayOfWeek: 'mon' }), first: L(2026, 11, 25, 9), uncovered: true },
    { name: 'weekly → daily', from: W('mon'), to: [D(9)], state: base({ nextScheduledAtMs: L(2026, 11, 23, 9), cadence: 'weekly', dayOfWeek: 'mon' }), first: L(2026, 11, 19, 9), uncovered: true },
    { name: 'daily → weekly', from: D(9), to: [W('tue')], state: daily18(), first: L(2026, 11, 24, 9) },
    { name: 'daily hour 09 → 08 after today\'s sweep', from: D(9), to: [D(8)], state: daily18(), first: L(2026, 11, 19, 8) },
    { name: 'daily hour 09 → 11 (direct)', from: D(9), to: [D(11)], state: daily18(), first: L(2026, 11, 18, 11) },
    { name: 'daily hour 09 → 10 → 11 (two steps)', from: D(9), to: [D(10), D(11)], state: daily18(), first: L(2026, 11, 18, 11) },
  ];
  const sp = require('../electron/shared/sweep-plan');
  const rm = require('../electron/v2/read-models/status-read-model');
  const { computeNextScheduledAtMsForCadence: cn } = require('../electron/shared/scheduler');
  for (const c of cases) {
    reset();
    SETTINGS = { autoScrapeEnabled: true, ...c.from };
    t.mock.timers.enable({ apis: ['Date'], now: L(2026, 11, 18, 9, 50) });
    writeState(c.state);
    await tickEvery(t, L(2026, 11, 18, 9, 50), L(2026, 11, 18, 9, 58), 60000);
    for (const [k, to] of c.to.entries()) {
      SETTINGS = { autoScrapeEnabled: true, ...to };
      await tickEvery(t, L(2026, 11, 18, 9, 59 + k), L(2026, 11, 18, 9, 59 + k), 60000);
      assert.equal(calls.length, 0, `${c.name}: no sweep at the moment of the change`);
    }
    const rowAt = () => rm.buildScheduleRow({ settings: SETTINGS, schedulerState: readState(), scheduledRuns: [], nowMs: Date.now(),
      collectorFacts: { source: 'setting', savedOn: true, writerRole: 'writer', artists: [{ id: 'a1', name: 'A1', included: true }], sweepNow: main.sweepNowAvailability() } });
    if (!c.uncovered) {
      // The new period in force holds the last sweep: nothing owed, Status calm.
      assert.deepEqual(main.sweepNowAvailability().owed, [], `${c.name}: nothing owed right after the change`);
      assert.equal(rowAt().state, 'ok', `${c.name}: Status calm right after the change`);
    }
    await tickEvery(t, L(2026, 11, 18, 10, 0), L(2026, 11, 18, 12, 30), 10 * 60000);
    if (c.uncovered) {
      const row = rowAt();
      assert.notEqual(row.state, 'ok', `${c.name}: the unswept new period is visible in Status (${row.reason})`);
    }
    const end = c.first + 8 * 86400000;
    await tickEvery(t, L(2026, 11, 18, 12, 40), end, 10 * 60000);
    t.mock.timers.reset();
    assert.ok(calls.length >= 1, `${c.name}: the new schedule sweeps`);
    assert.ok(calls[0].at >= c.first && calls[0].at < c.first + 15 * 60000, `${c.name}: first sweep at ${new Date(calls[0].at)}, want ${new Date(c.first)}`);
    // Never two successful sweeps of a platform in one NEW-schedule period.
    const x = c.to[c.to.length - 1];
    const startOf = (ms) => sp.periodStartMs({ nowMs: ms, cadence: x.scrapingFrequency, hour: x.autoScrapeHour, dayOfWeek: x.scrapingDayOfWeek, tz: null, computeNext: cn });
    const swept = [L(2026, 11, 16, 9, 5), L(2026, 11, 18, 9, 5)].filter((v) => v === c.state.lastRunMs).concat(sweptA1().map((v) => v.at));
    const periods = swept.map(startOf);
    assert.equal(new Set(periods).size, periods.length, `${c.name}: two sweeps in one new period: ${swept.map((v) => new Date(v)).join(', ')}`);
  }
});

test('round 4 #3: a clock set back an hour right after a sweep never re-sweeps (ledger and state agree)', async (t) => {
  const db = ledgerDb([['a1', 'instagram', L(2027, 3, 10, 9, 5)]]);
  try {
    reset();
    main._setLedgerDbForTests(db);
    SETTINGS = { autoScrapeEnabled: true, scrapingFrequency: 'daily', autoScrapeHour: 9 };
    t.mock.timers.enable({ apis: ['Date'], now: L(2027, 3, 10, 9, 6) });
    writeState({ nextScheduledAtMs: L(2027, 3, 11, 9), lastRunDate: '2027-03-10', lastRunMs: L(2027, 3, 10, 9, 5), cadence: 'daily', dayOfWeek: 'sun', hour: 9, timezone: TZN(),
      lastAutoScrape: { date: '2027-03-10', status: 'completed' }, platformOk: { 'a1|instagram': L(2027, 3, 10, 9, 5) } });
    for (let real = L(2027, 3, 10, 9, 6); real < L(2027, 3, 11, 8, 59); real += 60000) {
      const skew = real >= L(2027, 3, 10, 9, 30) && real < L(2027, 3, 10, 9, 40) ? -3600000 : 0;
      t.mock.timers.setTime(real + skew); main._runSchedulerCheck(); await settle();
    }
    assert.equal(calls.length, 0, 'no second sweep the same day');
  } finally {
    main._setLedgerDbForTests(undefined);
  }
});

test('round 4 #3: a clock briefly a day ahead is accepted as a possible lost period, but Status never reads OK for it', async (t) => {
  // Weekly Sun 09:00, last real sweep Sun Nov 15. On Sat Nov 21 12:00 the clock
  // reads Sun Nov 22 12:00 for ten minutes and a sweep runs (ledger row at the
  // wrong time). Corrected, then the Mac sleeps over the real Sun 09:00 and
  // wakes at 12:30: the fake row now reads as this period's success. Nothing
  // is swept again (never over-collect) — and Status says so.
  const rm = require('../electron/v2/read-models/status-read-model');
  const db = ledgerDb([['a1', 'instagram', L(2026, 11, 15, 9, 5)]]);
  const ins = db.prepare('INSERT INTO scrape_runs (id, account_id, platform_key, run_type, status, started_at, finished_at) VALUES (?,?,?,?,?,?,?)');
  let n = 0;
  try {
    reset();
    main._setLedgerDbForTests(db);
    sweepImpl = async (e, s, opts) => {
      if (!(opts.skipAccountIds || []).includes('a1')) { const iso = new Date().toISOString(); ins.run(`x${n++}`, 'a1', 'instagram', 'scheduled', 'success', iso, iso); }
      return okSweep(e, s, opts);
    };
    t.mock.timers.enable({ apis: ['Date'], now: L(2026, 11, 21, 11, 50) });
    writeState({ nextScheduledAtMs: L(2026, 11, 22, 9), lastRunDate: '2026-11-15', lastRunMs: L(2026, 11, 15, 9, 5), cadence: 'weekly', dayOfWeek: 'sun', timezone: TZN(),
      lastAutoScrape: { date: '2026-11-15', status: 'completed' }, platformOk: { 'a1|instagram': L(2026, 11, 15, 9, 5) } });
    await tickEvery(t, L(2026, 11, 21, 11, 50), L(2026, 11, 21, 11, 59), 60000);
    await tickEvery(t, L(2026, 11, 22, 12, 0), L(2026, 11, 22, 12, 9), 60000); // wrong clock, +1 day
    assert.equal(calls.length, 1, 'the wrong clock swept once');
    await tickEvery(t, L(2026, 11, 21, 12, 10), L(2026, 11, 22, 8, 50), 9 * 60000); // corrected
    await tickEvery(t, L(2026, 11, 22, 12, 30), L(2026, 11, 28, 23, 50), 9 * 60000); // asleep 08:50 → 12:30
    assert.equal(calls.length, 1, 'no further sweep in the real Nov 22 period');
    const row = rm.buildScheduleRow({ settings: SETTINGS, schedulerState: readState(), scheduledRuns: [], nowMs: Date.now(),
      collectorFacts: { source: 'setting', savedOn: true, writerRole: 'writer', artists: [{ id: 'a1', name: 'A1', included: true }], sweepNow: main.sweepNowAvailability() } });
    assert.notEqual(row.state, 'ok', 'Status shows the unconfirmed period');
    assert.equal(row.reason, 'period_unconfirmed');
    // The next period sweeps as usual.
    await tickEvery(t, L(2026, 11, 29, 8, 55), L(2026, 11, 29, 9, 30), 5 * 60000);
    assert.equal(calls.length, 2, 'the Nov 29 period sweeps');
  } finally {
    main._setLedgerDbForTests(undefined);
  }
});

test('round 3 fuzz find: "done" is judged by schedule period, not by the host calendar day (workspace zone ahead of the Mac)', async (t) => {
  // Mac in Chicago, workspace Pacific/Auckland, daily 01:00 NZ (13:00 UTC).
  // Last sweep completed Aug 1 09:06 UTC (Aug 1 in Chicago) for the Aug 1 NZ
  // period. The next period starts Aug 1 13:00 UTC — still Aug 1 in Chicago.
  // The old host-date guard held it until Chicago midnight (Aug 2 05:00 UTC);
  // a Mac asleep from 04:50 UTC lost the whole period while Status read OK.
  reset();
  SETTINGS = { autoScrapeEnabled: true, scrapingFrequency: 'daily', autoScrapeHour: 1, workspaceTimezone: 'Pacific/Auckland' };
  const done = Date.UTC(2026, 7, 1, 9, 6);
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 7, 1, 12, 50) });
  writeState({
    nextScheduledAtMs: Date.UTC(2026, 7, 1, 13), lastRunDate: '2026-08-01', lastRunMs: done, hour: 1,
    cadence: 'daily', dayOfWeek: 'sun', timezone: TZN(),
    lastAutoScrape: { date: '2026-08-01', status: 'completed' }, platformOk: { 'a1|instagram': done },
  });
  await tickEvery(t, Date.UTC(2026, 7, 1, 12, 50), Date.UTC(2026, 7, 2, 4, 50), 10 * 60000);
  const inPeriod = sweepTimes().filter((at) => at >= Date.UTC(2026, 7, 1, 13) && at < Date.UTC(2026, 7, 2, 13));
  assert.equal(inPeriod.length, 1, 'the Aug 2 NZ period is swept once, before host midnight');
  assert.ok(inPeriod[0] < Date.UTC(2026, 7, 1, 13, 15), 'at its hour, not at host midnight');
  // Still at most one per period: the rest of the period stays quiet.
  await tickEvery(t, Date.UTC(2026, 7, 2, 4, 50), Date.UTC(2026, 7, 2, 12, 59), 10 * 60000);
  assert.equal(sweepTimes().filter((at) => at >= Date.UTC(2026, 7, 1, 13) && at < Date.UTC(2026, 7, 2, 13)).length, 1);
});

test('round 4 #4: a sweep straddling the period start records each platform at its own finish time; the early one stays owed and visible', async (t) => {
  // Daily 09:00. Offline Mar 9 08:00 → Mar 10 08:50; the catch-up sweep starts
  // 08:50. A0's instagram finishes 08:58 (Mar 9 period), tiktok 09:02 (Mar 10).
  const rm = require('../electron/v2/read-models/status-read-model');
  reset();
  const A0 = { id: 'a0', name: 'A0', platforms: { instagram: { enabled: true, username: 'u' }, tiktok: { enabled: true, username: 'v' } } };
  ACCOUNTS = [A0];
  SETTINGS = { autoScrapeEnabled: true, scrapingFrequency: 'daily', autoScrapeHour: 9 };
  const fin = { instagram: L(2027, 3, 10, 8, 58), tiktok: L(2027, 3, 10, 9, 2) };
  sweepImpl = async (_e, _s, opts) => {
    const results = {}; const okAt = {};
    for (const p of Object.keys(A0.platforms)) {
      if (((opts.skipPlatforms || {}).a0 || []).includes(p)) continue;
      t.mock.timers.setTime(Math.max(Date.now() + 60000, fin[p])); results[p] = {}; okAt[p] = Date.now();
    }
    const e = { name: 'A0', results, errors: {}, okAt }; opts.onArtistDone('a0', e); return { a0: e };
  };
  t.mock.timers.enable({ apis: ['Date'], now: L(2027, 3, 9, 7, 50) });
  writeState({ nextScheduledAtMs: L(2027, 3, 9, 9), lastRunDate: '2027-03-08', lastRunMs: L(2027, 3, 8, 9, 5), cadence: 'daily', dayOfWeek: 'sun', hour: 9, timezone: TZN(),
    lastAutoScrape: { date: '2027-03-08', status: 'completed' }, platformOk: { 'a0|instagram': L(2027, 3, 8, 9, 5), 'a0|tiktok': L(2027, 3, 8, 9, 5) } });
  ONLINE = false; // a router outage, Mac awake
  await tickEvery(t, L(2027, 3, 9, 7, 50), L(2027, 3, 10, 8, 40), 10 * 60000);
  assert.equal(calls.length, 0, 'held while offline');
  ONLINE = true;
  t.mock.timers.setTime(L(2027, 3, 10, 8, 50)); main._runSchedulerCheck(); await settle();
  assert.equal(calls.length, 1, 'the Mar 9 catch-up starts 08:50');
  const ok = readState().platformOk;
  assert.equal(ok['a0|instagram'], L(2027, 3, 10, 8, 58), 'instagram at its own finish time');
  assert.equal(ok['a0|tiktok'], L(2027, 3, 10, 9, 2), 'tiktok at its own finish time');
  // No second sweep is added for it in the Mar 10 period …
  await tickEvery(t, L(2027, 3, 10, 9, 10), L(2027, 3, 11, 8, 50), 10 * 60000);
  assert.equal(calls.length, 1, 'no extra sweep');
  // … and Status shows it, with words that say what happened.
  const sn = main.sweepNowAvailability();
  assert.deepEqual(sn.owed, ['A0']);
  assert.deepEqual(sn.owedJustBefore, ['A0']);
  const row = rm.buildScheduleRow({ settings: SETTINGS, schedulerState: readState(), scheduledRuns: [], nowMs: Date.now(),
    collectorFacts: { source: 'setting', savedOn: true, writerRole: 'writer', artists: [{ id: 'a0', name: 'A0', included: true }], sweepNow: sn } });
  assert.equal(row.state, 'warn');
  assert.equal(row.reason, 'owed');
  const a = await import('file://' + require('path').join(__dirname, '..', 'renderer/social/adapters/status-adapter.js'));
  const line = a.buildStatusVM({ raw: { rows: [row], notify: {} }, nowMs: Date.now() }).rows.find((r) => r.key === 'schedule').line;
  assert.match(line, /A0 was swept just before this period began/);
  assert.doesNotMatch(line, /Reconnect/);
  // The next period sweeps both platforms as usual.
  await tickEvery(t, L(2027, 3, 11, 9, 0), L(2027, 3, 11, 9, 30), 5 * 60000);
  assert.equal(calls.length, 2);
});

test('round 4 fuzz find: a sweep still running across the Mac\'s midnight blocks a second one at 00:00', async (t) => {
  reset();
  SETTINGS = { autoScrapeEnabled: true, scrapingFrequency: 'daily', autoScrapeHour: 23 };
  t.mock.timers.enable({ apis: ['Date'], now: L(2026, 7, 23, 0, 0) });
  writeState({ nextScheduledAtMs: L(2026, 7, 22, 23), lastRunDate: '2026-07-20', lastRunMs: L(2026, 7, 22, 23, 58), hour: 23, cadence: 'daily', dayOfWeek: 'sun', timezone: TZN(),
    lastAutoScrape: { date: '2026-07-22', status: 'running', startedAtMs: L(2026, 7, 22, 23, 58) }, platformOk: { 'a1|instagram': L(2026, 7, 20, 23, 5) } });
  await tickEvery(t, L(2026, 7, 23, 0, 0), L(2026, 7, 23, 0, 30), 60000);
  assert.equal(calls.length, 0, 'no second sweep beside the running one');
  assert.equal(readState().lastAutoScrape.status, 'running');
});

test('round 5 D3: a clock set back 30 min across the scheduled time just after its sweep never sweeps that period again', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: L(2027, 4, 6, 7, 0) });
  for (const withLedger of [true, false]) {
    const db = ledgerDb([['a1', 'instagram', L(2027, 4, 5, 9, 5)]]);
    const ins = db.prepare('INSERT INTO scrape_runs (id, account_id, platform_key, run_type, status, started_at, finished_at) VALUES (?,?,?,?,?,?,?)');
    let n = 0;
    try {
      reset();
      if (withLedger) main._setLedgerDbForTests(db); else main._setLedgerDbForTests({ prepare() { throw new Error('no db'); } });
      SETTINGS = { ...DAILY };
      sweepImpl = async (e, s, opts) => {
        t.mock.timers.setTime(Date.now() + 5 * 60000);
        if (!(opts.skipAccountIds || []).includes('a1')) { const iso = new Date().toISOString(); ins.run(`x${n++}`, 'a1', 'instagram', 'scheduled', 'success', iso, iso); }
        return okSweep(e, s, opts);
      };
      t.mock.timers.setTime(L(2027, 4, 6, 7, 0));
      writeState({ nextScheduledAtMs: L(2027, 4, 6, 9), lastRunDate: '2027-04-05', lastRunMs: L(2027, 4, 5, 9, 5), cadence: 'daily', dayOfWeek: 'sun', hour: 9, timezone: TZN(),
        lastAutoScrape: { date: '2027-04-05', status: 'completed' }, platformOk: { 'a1|instagram': L(2027, 4, 5, 9, 5) } });
      await tickEvery(t, L(2027, 4, 6, 7, 0), L(2027, 4, 6, 9, 19), 60000);
      assert.equal(sweptA1().length, 1, 'the Apr 6 period is swept at 09:00');
      // A fast clock is corrected: 30 min back at 09:20, then on at the true pace.
      for (let real = L(2027, 4, 6, 9, 20); real < L(2027, 4, 6, 10, 20); real += 60000) {
        t.mock.timers.setTime(real - 30 * 60000); main._runSchedulerCheck(); await settle();
      }
      await tickEvery(t, L(2027, 4, 6, 9, 50), L(2027, 4, 7, 8, 50), 10 * 60000);
      assert.equal(sweptA1().length, 1, `${withLedger ? 'ledger' : 'state only'}: no second sweep when the clock crosses 09:00 again`);
      await tickEvery(t, L(2027, 4, 7, 8, 51), L(2027, 4, 7, 9, 30), 60000);
      assert.equal(sweptA1().length, 2, 'the Apr 7 period sweeps as usual');
    } finally {
      main._setLedgerDbForTests(undefined);
    }
  }
});

test('round 5 D4: a schedule change during a running sweep — the rest of the sweep and its completion follow the NEW schedule', async (t) => {
  const A2 = { id: 'a2', name: 'A2', platforms: { instagram: { enabled: true, username: 'y' } } };
  t.mock.timers.enable({ apis: ['Date'], now: L(2027, 4, 6, 8, 50) });
  for (const [label, next, expectTarget, expectHour, expectA2] of [
    ['daily 9 → weekly Mon 8', { scrapingFrequency: 'weekly', scrapingDayOfWeek: 'mon', autoScrapeHour: 8 }, L(2027, 4, 12, 8), 8, false],
    ['daily 9 → daily 20', { autoScrapeHour: 20 }, L(2027, 4, 6, 20), 20, true],
  ]) {
    reset();
    ACCOUNTS = [A1, A2];
    SETTINGS = { ...DAILY };
    const swept = [];
    sweepImpl = async (_e, _s, opts) => {
      const out = {};
      for (const a of ACCOUNTS) {
        if ((opts.skipAccountIds || []).includes(a.id)) { out[a.id] = { name: a.name, results: {}, errors: {}, skipped: 'done_this_period' }; continue; }
        if (opts.beforeArtist && !opts.beforeArtist(a.id)) { out[a.id] = { name: a.name, results: {}, errors: {}, skipped: 'gate_closed' }; continue; }
        const results = {};
        for (const p of Object.keys(a.platforms)) {
          if (((opts.skipPlatforms || {})[a.id] || []).includes(p)) continue;
          t.mock.timers.setTime(Date.now() + 5 * 60000);
          results[p] = {}; swept.push(a.id);
        }
        const e = { name: a.name, results, errors: {} };
        opts.onArtistDone(a.id, e); out[a.id] = e;
        if (a.id === 'a1') SETTINGS = { ...DAILY, ...next }; // the owner edits the schedule mid-sweep
      }
      return out;
    };
    t.mock.timers.setTime(L(2027, 4, 6, 8, 50));
    // a2 was swept Monday 09:05 — inside the new weekly period (Mon 08:00 onward), but not the new daily-20 one.
    writeState({ nextScheduledAtMs: L(2027, 4, 6, 9), lastRunDate: '2027-04-05', lastRunMs: L(2027, 4, 5, 9, 10), cadence: 'daily', dayOfWeek: 'sun', hour: 9, timezone: TZN(),
      lastAutoScrape: { date: '2027-04-05', status: 'completed' }, platformOk: { 'a1|instagram': L(2027, 4, 5, 9, 5), 'a2|instagram': L(2027, 4, 5, 9, 5) } });
    await tickEvery(t, L(2027, 4, 6, 8, 50), L(2027, 4, 6, 9, 0), 60000);
    assert.equal(calls.length, 1, `${label}: the 09:00 sweep ran`);
    assert.equal(swept.includes('a2'), expectA2, `${label}: a2 is swept only if the new schedule's period owes it`);
    const s = readState();
    assert.equal(s.nextScheduledAtMs, expectTarget, `${label}: the completion aims at the new schedule`);
    assert.equal(s.hour, expectHour);
    assert.equal(s.cadence, SETTINGS.scrapingFrequency);
  }
});

test('round 5 D1: a wake after a slept-through scheduled time catches it up once, for the current period only', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: L(2027, 4, 6, 7, 0) });
  for (const days of [1, 3]) {
    reset();
    SETTINGS = { ...DAILY };
    main._setLedgerDbForTests({ prepare() { throw new Error('no db'); } });
    try {
      t.mock.timers.setTime(L(2027, 4, 6, 7, 0));
      writeState({ nextScheduledAtMs: L(2027, 4, 6, 9), lastRunDate: '2027-04-05', lastRunMs: L(2027, 4, 5, 9, 5), cadence: 'daily', dayOfWeek: 'sun', hour: 9, timezone: TZN(),
        lastAutoScrape: { date: '2027-04-05', status: 'completed' }, platformOk: { 'a1|instagram': L(2027, 4, 5, 9, 5) } });
      await tickEvery(t, L(2027, 4, 6, 7, 0), L(2027, 4, 6, 8, 0), 60000);
      // Asleep Tue 08:00 → 07:00 `days` later: Tue 09:00 (and more) slept through.
      const wake = L(2027, 4, 6 + days, 7, 0);
      await tickEvery(t, wake, wake + 50 * 60000, 60000);
      assert.equal(sweptA1().length, 1, `asleep ${days} day(s): one catch-up sweep on wake, never one per missed period`);
      assert.ok(sweptA1()[0].at >= wake && sweptA1()[0].at < wake + 2 * 60000, 'at the wake');
      assert.equal(readState().nextScheduledAtMs, L(2027, 4, 6 + days, 9), 'then the next scheduled time');
      await tickEvery(t, wake + 51 * 60000, L(2027, 4, 6 + days, 9, 30), 60000);
      assert.equal(sweptA1().length, 2, 'the 09:00 period that starts after the wake is swept as usual');
    } finally {
      main._setLedgerDbForTests(undefined);
    }
  }
});

test('round 5 D1: a fresh collector asleep across its FIRST scheduled time sweeps on wake, and Status is never OK while it cannot', async (t) => {
  const rm = require('../electron/v2/read-models/status-read-model');
  t.mock.timers.enable({ apis: ['Date'], now: L(2027, 4, 11, 7, 0) });
  for (const online of [true, false]) {
    reset();
    SETTINGS = { ...WEEKLY }; // Sun 09:00
    main._setLedgerDbForTests({ prepare() { throw new Error('no db'); } });
    try {
      t.mock.timers.setTime(L(2027, 4, 11, 7, 0));
      writeState({}); // never swept: the first tick seeds the target
      await tickEvery(t, L(2027, 4, 11, 7, 0), L(2027, 4, 11, 8, 0), 60000);
      assert.equal(readState().nextScheduledAtMs, L(2027, 4, 11, 9), 'seeded at the first Sunday 09:00');
      ONLINE = online;
      await tickEvery(t, L(2027, 4, 11, 10, 0), L(2027, 4, 11, 14, 0), 10 * 60000); // asleep 08:00 → 10:00
      if (online) {
        assert.equal(sweptA1().length, 1, 'the first period is swept on wake');
        assert.equal(readState().nextScheduledAtMs, L(2027, 4, 18, 9));
      } else {
        assert.equal(sweptA1().length, 0, 'offline: nothing swept yet');
        const row = rm.buildScheduleRow({ settings: SETTINGS, schedulerState: readState(), scheduledRuns: [], nowMs: Date.now(),
          collectorFacts: { source: 'setting', savedOn: true, writerRole: 'writer', artists: [{ id: 'a1', name: 'A1', included: true }], sweepNow: main.sweepNowAvailability() } });
        assert.notEqual(row.state, 'ok', 'the owed first period is visible');
        assert.equal(readState().nextScheduledAtMs, L(2027, 4, 11, 9), 'the target is kept until it is swept');
        ONLINE = true;
        await tickEvery(t, L(2027, 4, 11, 14, 1), L(2027, 4, 11, 14, 5), 60000);
        assert.equal(sweptA1().length, 1, 'swept once back online');
      }
    } finally {
      main._setLedgerDbForTests(undefined);
    }
  }
});
