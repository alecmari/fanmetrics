'use strict';

// ---------------------------------------------------------------------------
// SD-60 — the auto-scrape scheduler's evidence-writer gate.
//
// Owner ruling SD-60: exactly one evidence writer per org, and the
// capture-topology ruling puts the EXISTING scheduled-scrape mechanism on the
// mini rather than the laptop. This file proves the gate that implements it:
//
//   PART 1  the pure decision (electron/v2/sync/scheduled-capture-gate.js),
//           cross-checked against the app's OWN `resolveSyncWiring` and
//           `resolveDeviceRole` rather than against strings this file computed.
//   PART 2  the wiring: main.js's scheduler tick consults it, and a refusal is
//           loud, writes NO run marker, and leaves the next tick able to fire.
//
// SCHEDULED RUNS ONLY. Nothing here touches manual collection, and nothing in
// this unit can make a run happen that would not have happened before — the
// gate's only power is to subtract.
//
// ---------------------------------------------------------------------------
// THE SEMANTICS CHOSEN FOR "UNRESOLVED", AND WHY (brief item 6(d))
// ---------------------------------------------------------------------------
//
// UNRESOLVED FIRES (fail-open). If the settings store throws, the sync wiring
// cannot be derived, this device has no resolved mesh identity, or no writer
// designation is known locally, the scheduler behaves EXACTLY as it does today.
//
// This is GW-2's doctrine — a flaky probe must not cause a self-inflicted
// outage — and the asymmetry with `resolveDeviceRole`'s own fail-CLOSED default
// is deliberate, because the two answers cost different things:
//
//   · in the sync driver, unresolved means "do not PUBLISH", and the cost of
//     being wrong is another device's rows written under a bad identity. Refuse.
//   · here, unresolved means "do not COLLECT LOCALLY", and the cost of being
//     wrong is a permanent, silent hole in the owner's own history that nothing
//     ever backfills. Fire.
//
// Local collection is not cloud publication. A device that collects while
// unresolved still cannot publish while unresolved: RLS, `is_evidence_writer`
// and the driver's own pull-only skip are untouched by this unit. And it is the
// pre-enrollment requirement stated plainly — the owner's laptop must keep
// collecting until the mini actually takes the role.
// ---------------------------------------------------------------------------

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

const {
  resolveScheduledCaptureGate,
  SCHED_NOT_WRITER,
} = require('../electron/v2/sync/scheduled-capture-gate');
const { resolveSyncWiring } = require('../electron/v2/sync/sync-identity');
const { resolveDeviceRole, ROLE_ADMIN_WRITER } = require('../electron/v2/sync/outbox-preflight');

const ORG = 'aaaa1111-2222-4333-8444-555566667777';
const MINI = '0310b574-5fda-4f3c-8a89-eea34001ad8c';
const LAPTOP = '27f58af6-a944-4e15-9894-2ab29c68ee43';

// Wiring built through the APP'S derivation, never by hand — a hand-rolled
// object here would be a second definition of the thing under test.
function wiringFor({ deviceId, adminWriterDeviceId, orgId = ORG } = {}) {
  return resolveSyncWiring({
    settings: adminWriterDeviceId ? { syncAdminWriterDeviceId: adminWriterDeviceId } : {},
    session: orgId ? { orgId } : null,
    identity: deviceId ? { deviceId } : null,
  });
}

// ===========================================================================
// PART 1 — the pure decision
// ===========================================================================

// (a) NO IDENTITY — the pre-enrollment device fires exactly as today.
test('SD-60 (a): a device with in-app sync switched off is not governed at all', () => {
  const gate = resolveScheduledCaptureGate({ inappSyncEnabled: false, wiring: null });
  assert.equal(gate.allow, true);
  assert.equal(gate.code, null);
});

test('SD-60 (a): sync on but NO cloud identity fires — nothing has taken the role', () => {
  const gate = resolveScheduledCaptureGate({
    inappSyncEnabled: true,
    wiring: wiringFor({ deviceId: LAPTOP, adminWriterDeviceId: null, orgId: null }),
  });
  assert.equal(gate.allow, true, 'an unenrolled device must collect exactly as it does today');
  assert.equal(gate.code, null);
});

test('SD-60 (a): sync on, enrolled, but NO designation known — the laptop keeps collecting', () => {
  const wiring = wiringFor({ deviceId: LAPTOP, adminWriterDeviceId: null });
  // Pin the premise through the app's own resolver: this IS the state the sync
  // lane calls pull-only. The scheduler deliberately answers differently.
  assert.notEqual(resolveDeviceRole(wiring).role, ROLE_ADMIN_WRITER);
  const gate = resolveScheduledCaptureGate({ inappSyncEnabled: true, wiring });
  assert.equal(gate.allow, true, 'no designation is not a designation naming somebody else');
  assert.equal(gate.code, null);
});

// (b) RESOLVED AS WRITER — fires.
test('SD-60 (b): the designated evidence writer fires', () => {
  const wiring = wiringFor({ deviceId: MINI, adminWriterDeviceId: MINI });
  assert.equal(resolveDeviceRole(wiring).role, ROLE_ADMIN_WRITER, 'premise: the app resolves admin-writer');
  const gate = resolveScheduledCaptureGate({ inappSyncEnabled: true, wiring });
  assert.equal(gate.allow, true);
  assert.equal(gate.code, null);
});

// (c) RESOLVED AS NOT-WRITER — skips, with the named reason.
test('SD-60 (c): a device the designation does not name skips with E_SCHED_NOT_WRITER', () => {
  const wiring = wiringFor({ deviceId: LAPTOP, adminWriterDeviceId: MINI });
  assert.notEqual(resolveDeviceRole(wiring).role, ROLE_ADMIN_WRITER, 'premise: the app resolves pull-only');
  const gate = resolveScheduledCaptureGate({ inappSyncEnabled: true, wiring });
  assert.equal(gate.allow, false);
  assert.equal(gate.code, SCHED_NOT_WRITER);
  assert.match(gate.reason, /designated evidence writer/);
  assert.match(gate.reason, /Manual collection is unaffected/,
    'the reason must say out loud that manual capture is not governed by this gate');
});

// (d) UNRESOLVED — fires. See the header for why this is the safe direction.
test('SD-60 (d): a wiring that could not be derived at all fires, it does not skip', () => {
  const gate = resolveScheduledCaptureGate({ inappSyncEnabled: true, wiring: null });
  assert.equal(gate.allow, true);
  assert.equal(gate.code, null);
});

test('SD-60 (d): an unresolved DEVICE identity fires, it does not skip', () => {
  const wiring = wiringFor({ deviceId: null, adminWriterDeviceId: MINI });
  assert.equal(wiring.deviceId, null, 'premise: this device has no resolved mesh identity');
  const gate = resolveScheduledCaptureGate({ inappSyncEnabled: true, wiring });
  assert.equal(gate.allow, true, 'a flaky identity read must not cause a self-inflicted collection outage');
});

test('SD-60: the gate never disagrees with resolveDeviceRole about who the writer is', () => {
  // The single-definition property. Across the whole matrix, every ALLOW that
  // is a role decision (rather than an unresolved/pre-enrollment allowance)
  // must coincide with the app's own admin-writer answer, and every SKIP must
  // coincide with a pull-only answer over two KNOWN ids.
  for (const deviceId of [MINI, LAPTOP]) {
    for (const designated of [MINI, LAPTOP]) {
      const wiring = wiringFor({ deviceId, adminWriterDeviceId: designated });
      const role = resolveDeviceRole(wiring);
      const gate = resolveScheduledCaptureGate({ inappSyncEnabled: true, wiring });
      assert.equal(
        gate.allow, role.role === ROLE_ADMIN_WRITER,
        `device=${deviceId} designated=${designated}: the gate must reuse the sync lane's role, not a second copy`
      );
    }
  }
});

test('SD-60: the verdict is frozen — a caller cannot flip a refusal into permission', () => {
  const gate = resolveScheduledCaptureGate({
    inappSyncEnabled: true,
    wiring: wiringFor({ deviceId: LAPTOP, adminWriterDeviceId: MINI }),
  });
  assert.throws(() => { gate.allow = true; }, TypeError);
});

test('SD-60: a non-boolean master switch is not permission to be governed', () => {
  // `inappSyncEnabled` is strict-boolean at the settings validator, so only a
  // hand-edited file reaches here. Whatever it is, it is not `true`, and an
  // ungoverned device collects as today.
  for (const junk of ['true', 1, {}, null, undefined]) {
    const gate = resolveScheduledCaptureGate({ inappSyncEnabled: junk, wiring: null });
    assert.equal(gate.allow, true);
  }
});

// ===========================================================================
// PART 2 — main.js actually consults it
//
// Harness follows tests/runner-scheduler-call-site.test.js: boot main.js in
// plain Node with its Electron-facing dependencies stubbed, seed the scheduler
// state so the daily target is due, and drive `runSchedulerCheck` through the
// seam main.js exports.
// ===========================================================================

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'sched-writer-gate-'));
const SCHEDULER_STATE = path.join(TEST_BASE, 'scheduler-state.json');

const origLoad = Module._load;

let SETTINGS = {};
let GATE = { allow: true, code: null, reason: 'test default' };
let gateCalls = 0;
let gateThrows = false;
// P1b — the after-scrape sync cadence now hangs off the scheduled sweep's
// completion. Counted here so this file can prove the SD-60 invariant end to
// end: a refused tick consumes nothing, INCLUDING no sync cycle.
let syncTriggerCalls = 0;
const scrapeCalls = [];
const warnings = [];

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
        // ── V5 MERGE (2026-08-22): THE STUB HAD BECOME THE SPEC ─────────────
        // This stub was written against the `electron/main.js` on the branch
        // this test arrived from, whose module scope touched only the seven
        // members above. The V5 tree's main.js opens with the F-01 runtime
        // identity block — it reads `isPackaged`, derives a per-checkout
        // profile, and calls `setPath` / `setName` / `setAppUserModelId` before
        // anything else — so requiring main.js under the old stub threw
        // `app.setPath is not a function` at load and took the whole FILE down
        // (0 of its tests ran, and the failure looked like a scheduler defect
        // rather than a missing stub member).
        //
        // Widened to the surface main.js actually uses, not to a guess: these
        // are writes to OS-level identity, so they are no-ops here, and
        // `isPackaged: false` is the honest value for a node test process —
        // it is also the branch that exercises the dev-profile isolation this
        // test depends on for its own TEST_BASE sandbox.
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
      warn(...args) { warnings.push(args.join(' ')); },
      info() {}, error(...args) { warnings.push(args.join(' ')); }, debug() {},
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
  // The gate seam under test. Stubbed so this half can drive every verdict
  // without a keychain, a cloud session or a device-key store; PART 1 above is
  // what proves the verdicts themselves.
  if (request === './ipc-handlers') {
    return {
      registerIpcHandlers: () => {},
      _isAllowedExternalUrl: () => false,
      sweepCoverCache: () => {},
      _scheduledCaptureWriterGate: () => {
        gateCalls += 1;
        if (gateThrows) throw new Error('keychain is locked');
        return GATE;
      },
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
      runScheduledScrapes: (emit) => { scrapeCalls.push(emit); return Promise.resolve({ status: 'success' }); },
    };
  }
  return origLoad.call(this, request, ...rest);
};

const main = require('../electron/main');

process.on('exit', () => {
  Module._load = origLoad;
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const ARMED_TARGET = Date.now() - 60 * 1000;

function armScheduler() {
  SETTINGS = { autoScrapeEnabled: true, scrapingFrequency: 'daily', autoScrapeHour: 0 };
  fs.writeFileSync(SCHEDULER_STATE, JSON.stringify({
    nextScheduledAtMs: ARMED_TARGET,
    // A prior successful run on an earlier day keeps the "first-ever boot" and
    // "stale-past target" heals from firing, both of which return early.
    lastRunDate: '2020-01-01',
  }));
  scrapeCalls.length = 0;
  warnings.length = 0;
  gateCalls = 0;
  gateThrows = false;
  syncTriggerCalls = 0;
  main._setMainWindowForTests(null);
}

function readState() {
  return JSON.parse(fs.readFileSync(SCHEDULER_STATE, 'utf8'));
}

const settle = () => new Promise(r => setImmediate(() => setImmediate(r)));

test('wiring (b): an allowed tick reaches the scheduled runner, exactly as before', async () => {
  armScheduler();
  GATE = { allow: true, code: null, reason: 'this device is the designated evidence writer' };

  main._runSchedulerCheck();
  await settle();

  assert.equal(gateCalls, 1, 'the scheduler must consult the gate on a tick that would fire');
  assert.equal(scrapeCalls.length, 1, 'the writer device must still collect');
  assert.equal(readState().lastSkippedRun, undefined, 'an allowed run leaves no refusal on the state file');
});

test('wiring (c): a refused tick skips LOUDLY and calls no runner', async () => {
  armScheduler();
  GATE = { allow: false, code: SCHED_NOT_WRITER, reason: 'this device is not the designated evidence writer' };

  main._runSchedulerCheck();
  await settle();

  assert.equal(gateCalls, 1);
  assert.equal(scrapeCalls.length, 0, 'a non-writer must not run the scheduled sweep');

  // LOUD, part one: the log names the reason.
  assert.ok(
    warnings.some(w => w.includes(SCHED_NOT_WRITER)),
    `the skip must be logged with its named reason; saw: ${JSON.stringify(warnings)}`
  );

  // LOUD, part two: the surface scheduler state already occupies.
  const state = readState();
  assert.equal(state.lastSkippedRun.code, SCHED_NOT_WRITER);
  assert.ok(typeof state.lastSkippedRun.at === 'string' && state.lastSkippedRun.at.endsWith('Z'));
  assert.match(state.lastSkippedRun.reason, /not the designated evidence writer/);
});

test('wiring (c): repeated refusals write the state file ONCE per day+code, not per tick', async () => {
  // The target never advances on a skip, so the refused branch re-enters on
  // EVERY tick while another Mac holds the designation — ~1440 ticks/day. The
  // skip record must be idempotent within a (date, code): the first refusal
  // writes it, later identical refusals leave the file byte-stable.
  armScheduler();
  GATE = { allow: false, code: SCHED_NOT_WRITER, reason: 'not the writer' };

  main._runSchedulerCheck();
  await settle();
  const firstAt = readState().lastSkippedRun.at;
  const firstMtime = fs.statSync(SCHEDULER_STATE).mtimeMs;

  main._runSchedulerCheck();
  await settle();
  main._runSchedulerCheck();
  await settle();

  const state = readState();
  assert.equal(state.lastSkippedRun.at, firstAt, 'an identical refusal must not re-stamp the record');
  assert.equal(
    fs.statSync(SCHEDULER_STATE).mtimeMs, firstMtime,
    'an identical refusal must not rewrite scheduler-state.json at all'
  );
});

test('wiring (c): a refused tick consumes NOTHING — no run marker, no day, no target advance', async () => {
  armScheduler();
  GATE = { allow: false, code: SCHED_NOT_WRITER, reason: 'not the writer' };

  main._runSchedulerCheck();
  await settle();

  const state = readState();
  assert.equal(state.lastAutoScrape, undefined, 'a skip must not write a run marker of any status');
  assert.equal(state.lastRunDate, '2020-01-01', 'a skip must not consume the day');
  assert.equal(state.nextScheduledAtMs, ARMED_TARGET, 'a skip must not advance the schedule');
  // P1b: the after-scrape sync cadence hangs off the sweep's completion, and a
  // refused tick never starts a sweep — so there is no completion, and nothing
  // to sync. The refusal must stay a pure subtraction.
  assert.equal(syncTriggerCalls, 0, 'a refused tick must not fire the after-scrape sync cadence');
  assert.equal(scrapeCalls.length, 0, 'premise: no sweep ran at all');
});

test('P1b: an ALLOWED tick fires the after-scrape sync cadence exactly once on completion', async () => {
  armScheduler();
  GATE = { allow: true, code: null, reason: 'this device is the designated evidence writer' };

  main._runSchedulerCheck();
  await settle();

  assert.equal(scrapeCalls.length, 1, 'premise: the sweep ran');
  assert.equal(
    syncTriggerCalls, 1,
    'the scheduled sweep is a scrape completion — exactly one cadence trigger, never two'
  );
});

test('wiring (c): once the designation moves to this Mac, the very next tick fires', async () => {
  armScheduler();
  GATE = { allow: false, code: SCHED_NOT_WRITER, reason: 'not the writer' };
  main._runSchedulerCheck();
  await settle();
  assert.equal(scrapeCalls.length, 0);

  // The mini is retired / the owner re-designates this Mac. No restart, no
  // settings change, no waiting out a cadence: the target is still in the past
  // and the day was never marked, so the next 60s tick collects.
  GATE = { allow: true, code: null, reason: 'this device is the designated evidence writer' };
  main._runSchedulerCheck();
  await settle();

  assert.equal(scrapeCalls.length, 1, 'a suppressed run must not be lost once the designation arrives');
  assert.equal(
    readState().lastSkippedRun, undefined,
    'the stale refusal must be cleared so the state file never claims a skip that no longer applies'
  );
});

test('wiring (d): a gate that THROWS fires — an unresolved role is never an outage', async () => {
  armScheduler();
  GATE = { allow: false, code: SCHED_NOT_WRITER, reason: 'unreachable' };
  gateThrows = true;

  main._runSchedulerCheck();
  await settle();

  assert.equal(scrapeCalls.length, 1, 'a broken keychain must not silently stop the owner collecting');
});

test('wiring: a tick that was NOT going to run never consults the gate', async () => {
  // The gate is scoped to runs that would otherwise fire. A disabled scheduler,
  // a not-yet-due target or an already-completed day must reach no further, so
  // the gate can never be the thing that changes those decisions.
  armScheduler();
  SETTINGS = { ...SETTINGS, autoScrapeEnabled: false };
  main._runSchedulerCheck();
  await settle();
  assert.equal(gateCalls, 0);
  assert.equal(scrapeCalls.length, 0);

  armScheduler();
  const d = new Date();
  const todayStr = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  fs.writeFileSync(SCHEDULER_STATE, JSON.stringify({
    nextScheduledAtMs: ARMED_TARGET,
    lastRunDate: todayStr,
    lastAutoScrape: { date: todayStr, status: 'completed' },
  }));
  main._runSchedulerCheck();
  await settle();
  assert.equal(gateCalls, 0, 'a day that already ran must not even ask');
  assert.equal(scrapeCalls.length, 0);
});

// ===========================================================================
// PART 3 — the first-enable heal deadlock (mini, 2026-08-25)
//
// Two healing branches in runSchedulerCheck used to fight over the SAME state
// on every tick when auto-scrape was enabled for the first time AFTER the
// configured hour (no lastRunDate on disk):
//
//   · the daily stale heal recomputed WITH catch-up  → target ≈ now
//   · the SA-001 upgrade heal recomputed WITHOUT it  → target = tomorrow
//
// Next tick, repeat. Observed verbatim on the mini: alternating "healing
// stale nextScheduledAtMs … recomputing with catch-up" / "healing stale-past
// nextScheduledAtMs (lastRunDate=null) — recomputing without catch-up" every
// 60s from 11:38 to 12:04, and the scrape never fired.
//
// The fix makes the two heals mutually exclusive on `lastRunDate`. These pins
// hold the resulting contract from both sides: no oscillation and no sweep on
// a clean enable (SA-001), AND the vacation catch-up that the daily heal
// exists for still fires for a device that HAS run before.
//
// A pinned clock is required — the behaviour is entirely about where "now"
// sits relative to the configured hour and the calendar day.
// ===========================================================================

const RealDate = Date;
let FAKE_NOW = RealDate.now();

class FakeDate extends RealDate {
  constructor(...args) {
    if (args.length === 0) super(FAKE_NOW);
    else super(...args);
  }
  static now() { return FAKE_NOW; }
}

function installClock() { global.Date = FakeDate; }
function restoreClock() { global.Date = RealDate; }
process.on('exit', restoreClock);

function localDateStr(ms) {
  const d = new RealDate(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const at = (y, m0, d, h, min = 0) => new RealDate(y, m0, d, h, min, 0, 0).getTime();

// The scheduler's clock-jump heal compares each tick against the previous one,
// and this file has already ticked on the real clock above. A priming tick at
// the pinned time — on a state whose day is already completed, so it decides
// nothing — moves that cursor to the pinned clock. Every scenario tick after
// it is then a normal 60s-apart tick, exactly as in the live app, and the
// clock-jump branch stays out of what is being measured.
function primeTickAt(ms, settings) {
  FAKE_NOW = ms;
  SETTINGS = settings;
  const today = localDateStr(ms);
  fs.writeFileSync(SCHEDULER_STATE, JSON.stringify({
    nextScheduledAtMs: ms + 3600000,
    lastRunDate: today,
    lastAutoScrape: { date: today, status: 'completed' },
  }));
  main._runSchedulerCheck();
  scrapeCalls.length = 0;
  warnings.length = 0;
  gateCalls = 0;
  gateThrows = false;
  syncTriggerCalls = 0;
  GATE = { allow: true, code: null, reason: 'this device is the designated evidence writer' };
  main._setMainWindowForTests(null);
}

const DAILY_AT_9 = { autoScrapeEnabled: true, scrapingFrequency: 'daily', autoScrapeHour: 9 };

const healWarnings = () => warnings.filter(w => w.includes('healing'));

test('first-enable deadlock: two ticks after the hour rewrite nothing and fire nothing', async () => {
  installClock();
  try {
    // 2026-08-25 11:38 — the incident's wall clock. Configured hour is 09:00,
    // so the hour has already passed on the very first tick.
    const T1 = at(2026, 7, 25, 11, 38);
    primeTickAt(T1, DAILY_AT_9);
    // A genuinely fresh device: auto-scrape has just been switched on and the
    // scheduler has never written state.
    fs.rmSync(SCHEDULER_STATE, { force: true });

    main._runSchedulerCheck();
    await settle();

    const afterFirst = readState();
    const TOMORROW_AT_9 = at(2026, 7, 26, 9);
    assert.equal(
      afterFirst.nextScheduledAtMs, TOMORROW_AT_9,
      'SA-001: a clean enable after the configured hour seeds TOMORROW, not an immediate sweep'
    );
    assert.equal(afterFirst.lastRunDate, undefined, 'nothing has run, so no day is claimed');
    assert.equal(scrapeCalls.length, 0, 'SA-001: no immediate sweep without an explicit opt-in');
    assert.deepEqual(healWarnings(), [], 'a clean first enable is not a state to heal');

    const mtimeAfterFirst = fs.statSync(SCHEDULER_STATE).mtimeMs;

    // The next 60s tick. This is where the two heals used to start trading the
    // target back and forth, ~20ms apart, forever.
    FAKE_NOW = T1 + 60 * 1000;
    main._runSchedulerCheck();
    await settle();

    assert.equal(
      readState().nextScheduledAtMs, TOMORROW_AT_9,
      'the target must be STABLE across ticks — no heal may pull it back to now'
    );
    assert.equal(
      fs.statSync(SCHEDULER_STATE).mtimeMs, mtimeAfterFirst,
      'a settled tick must not rewrite scheduler-state.json at all'
    );
    assert.deepEqual(
      healWarnings(), [],
      `neither heal may fire on a first-enable device; saw: ${JSON.stringify(healWarnings())}`
    );
    assert.equal(scrapeCalls.length, 0, 'still no sweep');
  } finally {
    restoreClock();
  }
});

test('first-enable deadlock: the NEXT day at the configured hour fires exactly once', async () => {
  installClock();
  try {
    // Continuous from the test above: the seeded target is 2026-08-26 09:00 and
    // the device has still never run. It is now 09:00:30 on the 26th.
    const T2 = at(2026, 7, 26, 9, 0) + 30 * 1000;
    primeTickAt(T2, DAILY_AT_9);
    fs.writeFileSync(SCHEDULER_STATE, JSON.stringify({
      nextScheduledAtMs: at(2026, 7, 26, 9),
    }));

    main._runSchedulerCheck();
    await settle();

    assert.equal(scrapeCalls.length, 1, 'the seeded target must actually fire when it arrives');
    const state = readState();
    assert.equal(state.lastRunDate, '2026-08-26', 'the run consumes the day');
    assert.equal(state.lastAutoScrape.status, 'completed');
    assert.equal(
      state.nextScheduledAtMs, at(2026, 7, 27, 9),
      'completion advances one cadence step'
    );

    // And the following tick does not run it again.
    FAKE_NOW = T2 + 60 * 1000;
    main._runSchedulerCheck();
    await settle();
    assert.equal(scrapeCalls.length, 1, 'a completed day must not re-fire on the next tick');
  } finally {
    restoreClock();
  }
});

test('vacation catch-up survives: a device WITH a lastRunDate still heals with catch-up and fires', async () => {
  installClock();
  try {
    // The invariant the daily stale heal exists for. Three days missed (lid
    // closed / app quit), the hour has passed today, and the stored target sits
    // in the future — exactly the poisoned shape the heal must repair.
    const T = at(2026, 7, 25, 11, 38);
    primeTickAt(T, DAILY_AT_9);
    fs.writeFileSync(SCHEDULER_STATE, JSON.stringify({
      nextScheduledAtMs: at(2026, 7, 26, 9),
      lastRunDate: '2026-08-22',
    }));

    main._runSchedulerCheck();
    await settle();

    assert.ok(
      warnings.some(w => w.includes('healing stale nextScheduledAtMs') && w.includes('with catch-up')),
      `a missed day must still heal WITH catch-up; saw: ${JSON.stringify(warnings)}`
    );
    assert.ok(
      !warnings.some(w => w.includes('healing stale-past')),
      'the upgrade heal must not touch a device that has run before'
    );
    assert.equal(scrapeCalls.length, 1, 'the missed day must be caught up, not skipped again');
    assert.equal(readState().lastRunDate, '2026-08-25');
  } finally {
    restoreClock();
  }
});

test('clean enable BEFORE the configured hour: seeds today, then fires at the hour', async () => {
  installClock();
  try {
    // 07:00, hour is 09:00 — the enable is ahead of today's window, so SA-001's
    // "no immediate sweep" costs the user nothing: today still runs.
    const EARLY = at(2026, 7, 25, 7, 0);
    primeTickAt(EARLY, DAILY_AT_9);
    fs.rmSync(SCHEDULER_STATE, { force: true });

    main._runSchedulerCheck();
    await settle();

    const TODAY_AT_9 = at(2026, 7, 25, 9);
    assert.equal(readState().nextScheduledAtMs, TODAY_AT_9, 'seeded for TODAY at the hour');
    assert.equal(scrapeCalls.length, 0, 'nothing fires before the hour');
    assert.deepEqual(healWarnings(), [], 'a pending same-day target is not stale');

    // 09:00:30 the same day, carrying that state forward.
    const ONTIME = TODAY_AT_9 + 30 * 1000;
    primeTickAt(ONTIME, DAILY_AT_9);
    fs.writeFileSync(SCHEDULER_STATE, JSON.stringify({ nextScheduledAtMs: TODAY_AT_9 }));

    main._runSchedulerCheck();
    await settle();

    assert.equal(scrapeCalls.length, 1, 'the same-day target must fire at the hour');
    assert.equal(readState().lastRunDate, '2026-08-25');
  } finally {
    restoreClock();
  }
});

test('upgrade heal still fires for the legacy OFF-GRID stale-past seed it exists for', async () => {
  installClock();
  try {
    // The shape the upgrade heal was written for: a prior buggy build seeded
    // `now.getTime()` at enable time (11:31:22.145 — not a scheduled
    // occurrence) and the app was quit before the first tick fired. That target
    // must NOT be honoured as an immediate sweep; it is recomputed forward.
    const T = at(2026, 7, 25, 11, 38);
    primeTickAt(T, DAILY_AT_9);
    fs.writeFileSync(SCHEDULER_STATE, JSON.stringify({
      nextScheduledAtMs: at(2026, 7, 25, 11, 31) + 22145,
    }));

    main._runSchedulerCheck();
    await settle();

    assert.ok(
      warnings.some(w => w.includes('healing stale-past') && w.includes('without catch-up')),
      `an off-grid past seed must still be healed; saw: ${JSON.stringify(warnings)}`
    );
    assert.equal(scrapeCalls.length, 0, 'SA-001: the legacy seed must not become an immediate sweep');
    assert.equal(readState().nextScheduledAtMs, at(2026, 7, 26, 9), 'recomputed forward, without catch-up');

    // One-shot: the healed target is on-grid, so the next tick heals nothing.
    warnings.length = 0;
    FAKE_NOW = T + 60 * 1000;
    main._runSchedulerCheck();
    await settle();
    assert.deepEqual(healWarnings(), [], 'the heal must not re-enter on the following tick');
  } finally {
    restoreClock();
  }
});
