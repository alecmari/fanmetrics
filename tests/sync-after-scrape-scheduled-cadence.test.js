'use strict';

// tests/sync-after-scrape-scheduled-cadence.test.js — P1b.
//
// The SCHEDULED daily sweep is a scrape completion exactly like SCRAPE.RUN_ALL
// and SCRAPE.REFRESH, and until this unit it was the only completion path that
// never fired the after-scrape sync cadence — the very path that matters most
// on the collector Mac, which nobody presses buttons on.
//
// What is pinned HERE is only the CALL SITE in main.js: that the scheduled
// sweep's promise chain ends in a trigger, on BOTH terminal outcomes, exactly
// once, without disturbing the scheduler-state accounting that already lives in
// `.then`/`.catch`.
//
// What is NOT pinned here, deliberately: the trigger's own settings gate
// (`inappSyncEnabled` first, then `syncAutoAfterScrape !== false`). There is
// ONE reader of that rule — `_triggerSyncAfterScrapeCompletion` — and it is
// pinned against the real settings store in tests/sync-after-scrape-cadence.test.js
// (absent fires, explicit false suppresses, a throwing store is contained) and
// in tests/fu-sy-6-sync-off-state.test.js. Re-deciding it here against a stub
// would be a second copy of the rule, which is the defect that comment blocks
// in ipc-handlers.js already warn about. The call site is unconditional BY
// DESIGN: all gating lives inside the trigger.
//
// Harness follows tests/scheduler-evidence-writer-gate.test.js PART 2: boot
// main.js in plain Node with its Electron-facing dependencies stubbed, seed the
// scheduler state so the daily target is due, and drive the tick through the
// `_runSchedulerCheck` seam main.js exports.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'sched-sync-cadence-'));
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
      // SD-60 is not what this file is about: always allow, so every tick
      // reaches the sweep and therefore the completion seam under test.
      _scheduledCaptureWriterGate: () => ({ allow: true, code: null, reason: 'test: writer' }),
      // The seam under test. Counting stub — the trigger's own behaviour is
      // pinned in tests/sync-after-scrape-cadence.test.js against the real one.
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

test('a SUCCESSFUL scheduled sweep fires the after-scrape cadence exactly once', async () => {
  armScheduler();

  main._runSchedulerCheck();
  await settle();

  assert.equal(scrapeCalls.length, 1, 'premise: the scheduled sweep ran');
  assert.equal(syncTriggerCalls, 1, 'exactly one trigger, never two');

  // The completion seam must not disturb the accounting that already lives in
  // the `.then` branch — it runs after it and touches none of it.
  const state = readState();
  assert.equal(state.lastAutoScrape.status, 'completed');
  assert.equal(typeof state.nextScheduledAtMs, 'number');
  assert.ok(state.nextScheduledAtMs > ARMED_TARGET, 'the schedule still advanced');
});

test('a FAILED scheduled sweep STILL fires the after-scrape cadence exactly once', async () => {
  armScheduler();
  scheduledImpl = async () => { throw new Error('every artist failed'); };

  main._runSchedulerCheck();
  await settle();

  assert.equal(scrapeCalls.length, 1, 'premise: the scheduled sweep ran');
  assert.equal(
    syncTriggerCalls, 1,
    'a failed sweep may still have landed observations worth syncing — the trigger must fire'
  );

  // The rejection is still handled by the existing `.catch`: the failure is
  // logged and the failed run marker is still written. The cadence tail must
  // not swallow the rejection nor pre-empt the bookkeeping.
  assert.ok(
    errors.some(e => e.includes('Auto-scrape failed')),
    `the failure must still be logged; saw: ${JSON.stringify(errors)}`
  );
  const state = readState();
  assert.equal(state.lastAutoScrape.status, 'failed');
  assert.equal(typeof state.lastAutoScrape.failedAtMs, 'number');
  assert.equal(state.lastRunDate, '2020-01-01', 'a failed run still does not consume the day');
});

test('a tick that never runs a sweep fires NO cadence trigger', async () => {
  // Nothing terminal happened, so there is nothing to sync. Mirrors the
  // debounce-refusal pins on the RUN_ALL and REFRESH seams.
  armScheduler();
  SETTINGS = { ...SETTINGS, autoScrapeEnabled: false };

  main._runSchedulerCheck();
  await settle();

  assert.equal(scrapeCalls.length, 0, 'premise: the scheduler declined to run');
  assert.equal(syncTriggerCalls, 0, 'no completion, no cadence');
});
