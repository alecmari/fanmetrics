'use strict';

// U5 round-1 F3 — the SCHEDULED-SCRAPE runner call site.
//
// electron/main.js:1029 is the third and last runner call site:
//
//     runScheduledScrapes(makeWindowEmitter(mainWindow))
//
// The other two live in ipc-handlers and are covered by
// tests/runner-call-site-wiring.test.js by invoking the registered IPC
// handlers. This one is unreachable from the renderer — it fires off the daily
// scheduler timer — so before this file a mutant that passed the raw
// `mainWindow` here survived the entire runner suite. Reverting that one
// argument is a production event-loss bug (`E_RUNNER_SINK`, every scheduled
// run's progress lost) that no test objected to.
//
// This file boots main.js in plain Node with its Electron-facing dependencies
// stubbed (harness follows tests/main-window-open.test.js), seeds the scheduler
// state so the daily target is due, installs a window, and drives
// `runSchedulerCheck` directly through the seam main.js exports for tests.
//
// Asserted on the arguments the RUNNER actually received:
//   (a) the sink is a FUNCTION — a raw BrowserWindow here is rejected by the
//       real `_normalizeEmit` with code E_RUNNER_SINK, which this file surfaces
//       rather than swallowing;
//   (b) driving that sink reaches the window's webContents.send with channel
//       and payload untouched;
//   (c) the destroyed-window guard rides along inside the sink;
//   (d) with no window at all the site passes null, not a crash.

// 154-1: this file drives a REAL scheduled run, which is collection. The
// desktop app is collection-off by default, so the test/dev override is set
// here rather than left to the `npm test` script — a file that only passes
// under one runner invocation is a fragile pin. The 154-1 tests at the foot
// clear it deliberately and restore it.
process.env.SA_ENABLE_COLLECTION = '1';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'runner-scheduler-call-site-'));
const SCHEDULER_STATE = path.join(TEST_BASE, 'scheduler-state.json');

// ---------------------------------------------------------------------------
// The REAL sink factory and the REAL normalizer. Stubbing either would make
// this file prove nothing: the whole question is whether the call site builds a
// sink the runner accepts.
// ---------------------------------------------------------------------------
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

// ---------------------------------------------------------------------------
// Recorder standing in for runScheduledScrapes. It runs the REAL
// `_normalizeEmit` first, so passing a BrowserWindow fails here exactly as it
// would in production — with code E_RUNNER_SINK — instead of being quietly
// recorded as "some object".
// ---------------------------------------------------------------------------
const schedulerCalls = [];
let scheduledScrapesImpl = async () => ({ status: 'success' });

function recordingRunScheduledScrapes(emit, ...rest) {
  const call = { emit, normalizeError: null };
  schedulerCalls.push(call);
  try {
    realRunner.__test._normalizeEmit(emit, 'runScheduledScrapes');
  } catch (err) {
    call.normalizeError = err;
    return Promise.reject(err);
  }
  return scheduledScrapesImpl(emit, ...rest);
}

// ---------------------------------------------------------------------------
// Window double.
// ---------------------------------------------------------------------------
function fakeWindow() {
  const sent = [];
  let destroyed = false;
  return {
    sent,
    isDestroyed: () => destroyed,
    destroy() { destroyed = true; },
    webContents: { send: (channel, payload) => { sent.push({ channel, payload }); } },
  };
}

// ---------------------------------------------------------------------------
// main.js under stubbed Electron. The hook stays installed for the whole file
// because runSchedulerCheck does its requires at call time, not load time.
// ---------------------------------------------------------------------------
let SETTINGS = {};

// U7 RETIREMENT PIN (2026-08-27). This used to stub `./ai/auto-analysis` and
// record the window main.js handed it. The module is GONE — retired under the
// owner's U7 ruling once engine findings reached the Today feed — so the stub
// became the pin: every request main.js makes is recorded, and the test below
// asserts the retired specifier is never among them. If the loader is not asked
// for it, the call site cannot exist.
const requestedModules = [];

Module._load = function stubLoader(request, ...rest) {
  requestedModules.push(request);
  if (request === 'electron') {
    return {
      app: {
        getVersion: () => '0.0.0',
        getPath: () => TEST_BASE,
        getName: () => 'fanmetrics',
        // F-01 (runtime identity): main.js derives a dev app id + userData
        // profile at module load, so the stub must model the real app's
        // setters too — a stub thinner than the object it stands in for is
        // how a boot-time call goes untested.
        isPackaged: false,
        setPath: () => {},
        setName: () => {},
        setAppUserModelId: () => {},
        // whenReady's callback must never run — the boot sequence (createWindow,
        // handler registration) is not what this file is testing.
        whenReady: () => ({ then: () => ({ catch: () => {} }) }),
        on: () => {},
        quit: () => {},
        requestSingleInstanceLock: () => true,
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
      warn() {}, info() {}, error() {}, debug() {},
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
  if (request === './connections/refresh-job') {
    return {
      runOnceSafe: async () => ({ walked: 0, refreshed: 0, transient: 0, revoked: 0, errored: 0 }),
    };
  }
  if (request === './store') {
    return {
      loadSettings: () => SETTINGS,
      loadAccounts: () => ({ accounts: [] }),
      getBasePlatform: (p) => String(p || '').replace(/_\d+$/, ''),
    };
  }
  // The runner module main.js destructures at the call site: real
  // makeWindowEmitter (the thing under test), recorded runScheduledScrapes.
  if (request === './scraper-runner') {
    return {
      ...realRunner,
      runScheduledScrapes: recordingRunScheduledScrapes,
    };
  }
  return origLoad.call(this, request, ...rest);
};

const main = require('../electron/main');

process.on('exit', () => {
  Module._load = origLoad;
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

// ---------------------------------------------------------------------------
// Put the scheduler in the one state where it fires: daily cadence, target
// already met, today not yet run, nothing in flight.
// ---------------------------------------------------------------------------
function armScheduler() {
  SETTINGS = { autoScrapeEnabled: true, scrapingFrequency: 'daily', autoScrapeHour: 0 };
  fs.writeFileSync(SCHEDULER_STATE, JSON.stringify({
    nextScheduledAtMs: Date.now() - 60 * 1000,
    // A prior successful run on some earlier day: keeps the "first-ever boot"
    // and "stale-past target" heals from firing, both of which return early.
    lastRunDate: '2020-01-01',
  }));
  schedulerCalls.length = 0;
  requestedModules.length = 0;
}

// The scheduler's completion handler is async; let its microtasks drain.
const settle = () => new Promise(r => setImmediate(() => setImmediate(r)));

// ---------------------------------------------------------------------------

test('the scheduled-scrape call site hands the runner a callable sink, not the window', async () => {
  armScheduler();
  const win = fakeWindow();
  main._setMainWindowForTests(win);

  main._runSchedulerCheck();
  await settle();

  assert.equal(schedulerCalls.length, 1, 'the scheduler tick must reach runScheduledScrapes');
  const call = schedulerCalls[0];
  assert.equal(
    call.normalizeError, null,
    `the scheduled call site must build its sink with makeWindowEmitter(mainWindow) — the runner ` +
    `rejected what it was given: ${call.normalizeError && call.normalizeError.code} ` +
    `${call.normalizeError && call.normalizeError.message}`
  );
  assert.equal(typeof call.emit, 'function', 'the runner must receive an emit(channel, payload) sink');
  assert.notEqual(call.emit, win, 'the raw window must not cross the runner boundary');

  // The sink is real: driving it reaches the window untouched.
  const payload = { accountId: 'a1', platform: 'instagram', message: 'x', runId: 'run_1' };
  call.emit('scrape:progress', payload);
  const progress = win.sent.filter(e => e.channel === 'scrape:progress');
  assert.equal(progress.length, 1);
  assert.equal(progress[0].payload, payload, 'payload identity is preserved end to end');
});

test('a raw BrowserWindow at the scheduled call site is rejected with E_RUNNER_SINK', async () => {
  armScheduler();
  const win = fakeWindow();
  main._setMainWindowForTests(win);

  // This is the mutant, applied at the boundary rather than to the source: it
  // pins WHAT would happen if main.js reverted to the positional window, so the
  // test above is a real gate and not a shape assertion.
  await assert.rejects(
    () => recordingRunScheduledScrapes(win),
    (err) => {
      assert.equal(err.code, 'E_RUNNER_SINK');
      assert.match(err.message, /makeWindowEmitter/);
      return true;
    },
    'a window in the sink slot must fail loudly, never degrade to silent event loss'
  );
});

test('the scheduled sink carries the destroyed-window guard with it', async () => {
  armScheduler();
  const win = fakeWindow();
  main._setMainWindowForTests(win);

  main._runSchedulerCheck();
  await settle();

  const emit = schedulerCalls[0].emit;
  emit('scrape:progress', { n: 1 });
  const before = win.sent.filter(e => e.channel === 'scrape:progress').length;
  assert.equal(before, 1);

  win.destroy();
  emit('scrape:progress', { n: 2 });
  assert.equal(
    win.sent.filter(e => e.channel === 'scrape:progress').length, 1,
    'a destroyed window must stop receiving scheduled-run progress'
  );
});

test('a scheduled run with no window passes a null sink, not a crash', async () => {
  armScheduler();
  main._setMainWindowForTests(null);

  main._runSchedulerCheck();
  await settle();

  assert.equal(schedulerCalls.length, 1);
  assert.equal(schedulerCalls[0].emit, null, 'with no window there is no sink — the runner no-ops it');
  assert.equal(schedulerCalls[0].normalizeError, null, 'null is a legal sink');
});

test('a scheduled run that rejects is contained by the scheduler, not thrown at the timer', async () => {
  armScheduler();
  main._setMainWindowForTests(fakeWindow());
  const saved = scheduledScrapesImpl;
  scheduledScrapesImpl = async () => { throw new Error('scheduled sweep blew up'); };
  try {
    main._runSchedulerCheck();
    await settle();
    assert.equal(typeof schedulerCalls[0].emit, 'function', 'the sink was injected on the failing path too');
    const state = JSON.parse(fs.readFileSync(SCHEDULER_STATE, 'utf8'));
    assert.equal(state.lastAutoScrape.status, 'failed', 'the failure is recorded, not rethrown');
  } finally {
    scheduledScrapesImpl = saved;
  }
});

// ---------------------------------------------------------------------------
// U7 RETIREMENT PIN (2026-08-27) — auto-analysis is absent from the boot path.
//
// `electron/ai/auto-analysis.js` used to be required and invoked in the
// scheduled-scrape completion handler, immediately after the scheduler-state
// bookkeeping. It retired under the owner's U7 ruling once engine findings
// reached the Today feed (PROGRESS.md:143;
// HANDOFF-TRIPLE-CAMPAIGN-20260825.md §2.7; the precondition named in
// electron/v2/findings/runner.js's header).
//
// The pin is on the MODULE LOADER, not on a stub's call count, because that is
// the only assertion a deleted file cannot satisfy by accident: main.js does its
// requires at call time, so if the specifier is never requested during a
// completed scheduled run, the call site is genuinely gone. A `require` of a
// deleted module would also throw — which is exactly why the surviving sibling
// assertions below (the run completed, the state was written) matter: they prove
// the completion handler RAN, so "never requested" is not "never reached".
// ---------------------------------------------------------------------------

test('U7: a completed scheduled run never requires ./ai/auto-analysis', async () => {
  armScheduler();
  main._setMainWindowForTests(fakeWindow());

  main._runSchedulerCheck();
  await settle();

  // The completion handler REACHED its end: the run happened and the scheduler
  // wrote its terminal bookkeeping. Without this, "not requested" would also be
  // true of a handler that never ran at all.
  assert.equal(schedulerCalls.length, 1, 'the scheduled run fired');
  const state = JSON.parse(fs.readFileSync(SCHEDULER_STATE, 'utf8'));
  assert.equal(state.lastAutoScrape.status, 'completed', 'the completion handler ran to its end');

  const retired = requestedModules.filter((r) => String(r).indexOf('auto-analysis') !== -1);
  assert.deepEqual(
    retired, [],
    'main.js must not require the retired auto-analysis module on the scheduled-scrape path',
  );
});

test('U7: the retired module is gone from the tree, so no other call site can revive it', () => {
  assert.throws(
    () => require.resolve('../electron/ai/auto-analysis'),
    /Cannot find module/,
    'electron/ai/auto-analysis.js must not exist',
  );
});

// ---------------------------------------------------------------------------
// 1.5.4 item 154-1 — the scheduler tick is a collection choke point.
//
// v1.5.1 shipped a scheduler that auto-started a capture on the owner's own
// machine. Collection has since moved to the scraper app, and this file already
// owns the one harness that can drive `runSchedulerCheck` for real — so the
// disable is pinned here, on the same armed-and-due state every test above uses.
//
// The gate is a SIBLING of the autoScrapeEnabled check, not a replacement:
// autoScrapeEnabled:true is exactly the configuration that used to fire, and it
// is the configuration under which "nothing starts" is a meaningful claim.
// ---------------------------------------------------------------------------

function withCollectionDisabled(fn) {
  const prior = Object.prototype.hasOwnProperty.call(process.env, 'SA_ENABLE_COLLECTION')
    ? process.env.SA_ENABLE_COLLECTION
    : undefined;
  delete process.env.SA_ENABLE_COLLECTION;
  try {
    return fn();
  } finally {
    if (prior === undefined) delete process.env.SA_ENABLE_COLLECTION;
    else process.env.SA_ENABLE_COLLECTION = prior;
  }
}

test('154-1: with autoScrapeEnabled ON but collection disabled, the tick starts NOTHING', async () => {
  armScheduler();
  main._setMainWindowForTests(fakeWindow());
  const stateBefore = fs.readFileSync(SCHEDULER_STATE, 'utf8');

  await withCollectionDisabled(async () => {
    main._runSchedulerCheck();
    await settle();
  });

  assert.equal(
    schedulerCalls.length, 0,
    'a build that cannot collect must never reach runScheduledScrapes — this is the v1.5.1 bug',
  );
  // The refusal is inert: it must not rewrite the schedule as though a run had
  // happened, because the stored schedule is kept, not consumed.
  assert.equal(
    fs.readFileSync(SCHEDULER_STATE, 'utf8'), stateBefore,
    'refusing to collect must not mutate the scheduler state',
  );
});

test('154-1: the same armed state DOES fire when the test/dev override is set', async () => {
  // The mirror assertion. Without it the test above would also pass against a
  // scheduler that had simply been broken.
  armScheduler();
  main._setMainWindowForTests(fakeWindow());

  main._runSchedulerCheck();
  await settle();

  assert.equal(schedulerCalls.length, 1, 'the gate must not be unconditional');
});
