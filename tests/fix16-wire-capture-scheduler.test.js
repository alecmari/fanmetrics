'use strict';

// fix16 wiring w-capture, item 3: scheduled collection and the after-scrape
// sync do not run on a CONFIRMED edition reader. Only a clean, server-confirmed
// 'reader' in <userData>/edition-last-role.json skips; no file, a damaged file
// or an unknown role fires exactly as today, so the writer can never stop
// collecting by mistake. The gate only subtracts runs.
//
// Harness: tests/sync-after-scrape-scheduled-cadence.test.js (main.js booted in
// plain Node with its Electron-facing dependencies stubbed).

process.env.ALLOW_LEGACY_COLLECTION = '1';
process.env.SA_ENABLE_COLLECTION = '1';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'fix16-wire-capture-sched-'));
const SCHEDULER_STATE = path.join(TEST_BASE, 'scheduler-state.json');

const origLoad = Module._load;

let SETTINGS = {};
let syncTriggerCalls = 0;
let scheduledImpl = async () => ({ status: 'success' });
const scrapeCalls = [];
const errors = [];

Module._load = function stubLoader(request, ...rest) {
  if (request === 'electron') {
    return {
      app: {
        getVersion: () => '0.0.0',
        getPath: () => TEST_BASE,
        getName: () => 'fanmetrics',
        whenReady: () => ({ then: () => ({ catch: () => {} }) }),
        on: () => {},
        quit: () => {},
        requestSingleInstanceLock: () => true,
        // ── stage0 MERGE (2026-08-27): the stub had become the spec ─────────
        // This stub was written against the `electron/main.js` on the branch
        // this test arrived from, whose module scope touched only the seven
        // members above. The integration tree's main.js opens with the F-01
        // runtime-identity block — it reads `isPackaged`, derives a
        // per-checkout profile, and calls `setPath` / `setName` /
        // `setAppUserModelId` before anything else — so requiring main.js
        // under the narrow stub threw `app.setPath is not a function` at load
        // and took the whole FILE down (0 of its tests ran, and the failure
        // read as a cadence defect rather than a missing stub member).
        //
        // Widened to the surface main.js actually uses, not to a guess — the
        // identical widening `tests/scheduler-evidence-writer-gate.test.js`
        // already carries. These are writes to OS-level identity, so they are
        // no-ops here, and `isPackaged: false` is the honest value for a node
        // test process.
        isPackaged: false,
        setPath: () => {},
        setName: () => {},
        setAppUserModelId: () => {},
      },
      BrowserWindow: class {
        static getAllWindows() { return []; }
        static fromWebContents() { return null; }
      },
      shell: { openExternal: async () => {} },
      ipcMain: { handle: () => {}, on: () => {} },
      dialog: {},
      Menu: { setApplicationMenu: () => {}, buildFromTemplate: () => ({}) },
    };
  }
  if (request === 'electron-log') {
    return {
      warn() {}, info() {}, debug() {},
      error(...args) { errors.push(args.map(String).join(' ')); },
      transports: { file: { level: 'info' } },
      hooks: [],
    };
  }
  if (request === 'electron-updater') {
    return {
      autoUpdater: {
        on() {}, checkForUpdates: () => Promise.resolve(), setFeedURL() {},
        quitAndInstall() {}, logger: null, autoDownload: false,
        autoInstallOnAppQuit: false,
      },
    };
  }
  if (request === './ipc-handlers') {
    return {
      registerIpcHandlers: () => {},
      _isAllowedExternalUrl: () => false,
      sweepCoverCache: () => {},
      // SD-60 allows, so only the edition reader gate decides.
      _scheduledCaptureWriterGate: () => ({ allow: true, code: null, reason: 'test: writer' }),
      _triggerSyncAfterScrapeCompletion: () => { syncTriggerCalls += 1; },
    };
  }
  // RETIRED 2026-08-27 (U7): `./ai/auto-analysis` was stubbed here. The module
  // is gone (owner ruling — it retired once engine findings reached the Today
  // feed), so main.js no longer requests it and there is nothing to stand in
  // for. tests/runner-scheduler-call-site.test.js pins the absence.
  if (request === './connections/refresh-job') {
    return { runOnceSafe: async () => ({ walked: 0, refreshed: 0, transient: 0, revoked: 0, errored: 0 }) };
  }
  if (request === './store') {
    return {
      loadSettings: () => SETTINGS,
      loadAccounts: () => ({ accounts: [] }),
      getBasePlatform: (p) => String(p || '').replace(/_\d+$/, ''),
    };
  }
  if (request === './scraper-runner') {
    return {
      makeWindowEmitter: () => () => {},
      runScheduledScrapes: (emit) => { scrapeCalls.push(emit); return scheduledImpl(emit); },
    };
  }
  return origLoad.call(this, request, ...rest);
};

const main = require('../electron/main');

process.on('exit', () => {
  Module._load = origLoad;
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) { /* best effort */ }
});

const ARMED_TARGET = Date.now() - 60 * 1000;

function armScheduler() {
  SETTINGS = { autoScrapeEnabled: true, scrapingFrequency: 'daily', autoScrapeHour: 0 };
  fs.writeFileSync(SCHEDULER_STATE, JSON.stringify({
    nextScheduledAtMs: ARMED_TARGET,
    lastRunDate: '2020-01-01',
  }));
  scrapeCalls.length = 0;
  errors.length = 0;
  syncTriggerCalls = 0;
  scheduledImpl = async () => ({ status: 'success' });
  main._setMainWindowForTests(null);
}

function readState() {
  return JSON.parse(fs.readFileSync(SCHEDULER_STATE, 'utf8'));
}

const settle = () => new Promise(r => setImmediate(() => setImmediate(() => setImmediate(r))));


const ROLE_FILE = path.join(TEST_BASE, 'edition-last-role.json');
const role = (r) => fs.writeFileSync(ROLE_FILE, JSON.stringify({ role: r, at: new Date().toISOString() }));
const { isConfirmedReader, readConfirmedRole, EDITION_LAST_ROLE_FILE } = require('../electron/shared/edition-confirmed-role');

test('isConfirmedReader: only a clean reader file, or a live reader host role, is a confirmed reader', () => {
  fs.rmSync(ROLE_FILE, { force: true });
  assert.equal(EDITION_LAST_ROLE_FILE, 'edition-last-role.json');
  assert.equal(isConfirmedReader({ userDataDir: TEST_BASE }), false, 'no file');
  assert.equal(isConfirmedReader({}), false, 'no dir');
  role('writer');
  assert.equal(isConfirmedReader({ userDataDir: TEST_BASE }), false);
  role('reader');
  assert.equal(isConfirmedReader({ userDataDir: TEST_BASE }), true);
  assert.equal(isConfirmedReader({ userDataDir: TEST_BASE, hostRole: 'writer' }), false, 'a live writer role wins');
  fs.writeFileSync(ROLE_FILE, '﻿' + JSON.stringify({ role: 'reader' }));
  assert.equal(readConfirmedRole(TEST_BASE), 'reader', 'a BOM is tolerated');
  for (const junk of ['', '{"role":"rea', 'null', '{"role":"viewer"}', '[]']) {
    fs.writeFileSync(ROLE_FILE, junk);
    assert.equal(isConfirmedReader({ userDataDir: TEST_BASE }), false, `damaged/unknown ${JSON.stringify(junk)} keeps today's behaviour`);
  }
  fs.rmSync(ROLE_FILE, { force: true });
  assert.equal(isConfirmedReader({ hostRole: 'reader' }), true, 'a live reader role');
});

test('a confirmed reader: no scheduled sweep, no after-scrape sync, no day consumed', async () => {
  armScheduler();
  role('reader');
  main._runSchedulerCheck();
  await settle();
  assert.equal(scrapeCalls.length, 0, 'no sweep on a confirmed reader');
  assert.equal(syncTriggerCalls, 0, 'no after-scrape sync');
  const state = readState();
  assert.equal(state.lastSkippedRun.code, 'E_SCHED_READER');
  assert.equal(state.nextScheduledAtMs, ARMED_TARGET, 'the target does not advance');
  assert.equal(state.lastAutoScrape, undefined, 'no running marker');
  assert.equal(state.lastRunDate, '2020-01-01');

  // Once the Mac is the writer again, the very next tick fires and clears the skip.
  role('writer');
  main._runSchedulerCheck();
  await settle();
  assert.equal(scrapeCalls.length, 1);
  assert.equal(syncTriggerCalls, 1);
  assert.equal(readState().lastSkippedRun, undefined);
  fs.rmSync(ROLE_FILE, { force: true });
});

test('unknown role fires as today: no file, a damaged file, an unknown role', async () => {
  for (const setup of [
    () => fs.rmSync(ROLE_FILE, { force: true }),
    () => fs.writeFileSync(ROLE_FILE, '{"role":"rea'),
    () => fs.writeFileSync(ROLE_FILE, JSON.stringify({ role: 'viewer' })),
  ]) {
    armScheduler();
    setup();
    main._runSchedulerCheck();
    await settle();
    assert.equal(scrapeCalls.length, 1, 'the scheduled sweep fires');
    assert.equal(syncTriggerCalls, 1, 'and the after-scrape sync');
  }
  fs.rmSync(ROLE_FILE, { force: true });
});

test('a Mac confirmed as reader while the sweep ran does not fire the after-scrape sync', async () => {
  armScheduler();
  fs.rmSync(ROLE_FILE, { force: true });
  scheduledImpl = async () => { role('reader'); return { status: 'success' }; };
  main._runSchedulerCheck();
  await settle();
  assert.equal(scrapeCalls.length, 1, 'premise: the sweep started as writer');
  assert.equal(syncTriggerCalls, 0, 'no sync after the role turned reader');
  fs.rmSync(ROLE_FILE, { force: true });
});
