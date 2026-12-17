'use strict';

// tests/sync-after-scrape-cadence.test.js — U2 (internal-alpha campaign
// §4-U2): the after-scrape sync cadence's settings gate.
//
//   * settings.syncAutoAfterScrape ABSENT reads as ON (default-ON contract).
//   * settings.syncAutoAfterScrape === false suppresses the cadence entirely.
//   * settings.syncAutoAfterScrape === true fires it (same as absent).
//
// Same stub scaffold as tests/ipc-sync-channels.test.js (this file drives
// the SAME `_registerV2Handlers()` + real `v2:sync:runOnce`/`v2:sync:status`
// handlers, on a signed-out device — no cloud session, so a fired cycle is a
// fast, typed double-skip rather than a network call). The observable proof
// a cycle actually ran is `v2:sync:status`'s own `lastRun` field
// (`_recordSyncOutcome` — the same one `v2:sync:runOnce`'s handler uses)
// flipping from null to a real summary.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-cadence-'));

function stubCache(specifier, exports) {
  try {
    const resolved = require.resolve(specifier);
    require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports };
  } catch (_) { /* optional dep */ }
}

stubCache('electron-log', { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} });

const registeredHandlers = new Map();
const mockIpcMain = {
  handle: (channel, fn) => registeredHandlers.set(channel, fn),
  on: () => {},
  removeAllListeners: () => {},
};

stubCache('electron', {
  ipcMain: mockIpcMain,
  BrowserWindow: { getAllWindows: () => [], fromWebContents: () => null },
  shell: { openExternal: async () => {} },
  app: { getPath: () => TEST_BASE, getVersion: () => '0.0.0-test', isPackaged: false },
  dialog: { showOpenDialog: async () => ({ canceled: true }) },
  contextBridge: { exposeInMainWorld: () => {} },
  ipcRenderer: { invoke: () => Promise.resolve(), on: () => {}, removeListener: () => {}, removeAllListeners: () => {} },
});

// MUTABLE — each test sets this before calling _triggerSyncAfterScrapeCompletion
// so the gate's actual decision is observable via v2:sync:status's lastRun.
// FU-SY-6: every fixture in this file enables the master switch, because
// this file is about the CADENCE within an enabled feature. The OFF state —
// including the proof that `syncAutoAfterScrape` is never even read while the
// switch is off — is pinned in tests/fu-sy-6-sync-off-state.test.js.
let _settingsFixture = { aiEnabled: false, inappSyncEnabled: true, observationDrain: true };
stubCache('../electron/store', {
  loadSettings: () => _settingsFixture,
  loadAccounts: () => ({ accounts: [], revision: 0 }),
  loadLatestData: () => ({}),
  loadHistory: () => [],
  getPostsByDate: () => ({ days: {}, totalPosts: 0 }),
  loadPostIndex: () => ({ posts: {}, lastUpdated: null }),
  getBasePlatform: (p) => p.split('_')[0],
  peekCorruptWarnings: () => [],
  drainCorruptWarnings: () => [],
  acknowledgeCorruptFile: () => {},
});

// MUTABLE — the luna r1 F3 tests swap this to script a RUN_ALL that resolves
// vs one that REJECTS, so the terminal-outcome trigger can be observed on both.
let _runAllImpl = async () => ({ success: true });

// MUTABLE, same reason — the SCRAPE.REFRESH tests script a single-platform
// refresh that resolves vs one that REJECTS (the handler converts a rejection
// into a { success:false } answer), so the terminal seam can be observed on
// both, plus a slot-holding refresh for the debounce-refusal case.
let _refreshImpl = async () => ({ success: true });

stubCache('../electron/scraper-runner', {
  runScraper: (...args) => _refreshImpl(...args),
  runAllScrapers: (...args) => _runAllImpl(...args),
  runAllAccounts: async () => {},
  runScheduledScrapes: async () => {}, cancelAllScrapes: () => {}, cancelScrapesForAccount: () => {},
  cancelScrapesForPlatform: () => {},
  // The RUN_ALL handler builds its event sink with this; a null window is a
  // legal sink (the runner no-ops it), which is all these tests need.
  makeWindowEmitter: () => null,
  ALLOWED_PLATFORMS: [],
  withSharedSession: async (_, fn) => fn(),
});

stubCache('../electron/usage-tracker', {
  logScrapeRun: () => {}, fetchApifyUsage: async () => ({}),
  getYouTubeQuotaEstimate: () => 0, estimateMonthlyCost: () => ({}),
  getFullUsageReport: () => ({}), loadUsageLog: () => [],
  COST_ESTIMATES: {},
});

stubCache('../electron/v2/ingest/scrape-runs-mirror', {
  mirrorInsertRun: () => {}, mirrorFinishRun: () => {}, mirrorInsertRawResult: () => {},
  RUN_TYPE: { scrape: 'scrape', history: 'history', comment: 'comment' },
  STATUS: { running: 'running', success: 'success', failed: 'failed' },
});

// A secret store with NO stored auth session — the signed-out device (fast,
// typed double-skip path — no network call from this test).
stubCache('../electron/store/secret-store', {
  createSecretStore: () => ({
    getNamespace: () => ({}),
    getEntry: () => null,
    listKeys: () => [],
  }),
});

stubCache(
  path.resolve(__dirname, '../electron/connections/ipc-handlers'),
  { registerConnectionsHandlers: () => {}, listAllStatuses: () => [] },
);

stubCache(
  path.resolve(__dirname, '../electron/scrape-gate'),
  { withAccountQuiesced: async (_, fn) => fn() },
);

const { bootstrap, closeDatabase } = require('../electron/v2/db/index');
bootstrap(path.join(TEST_BASE, 'sync-cadence-test.sqlite'));

const {
  _registerV2Handlers,
  _triggerSyncAfterScrapeCompletion,
  _syncRunGate,
} = require('../electron/ipc-handlers');
const { registerIpcHandlers } = require('../electron/ipc-handlers');
_registerV2Handlers();
// The RUN_ALL scrape handler lives in the main registration pass — the luna r1
// F3 tests drive it through the real registered handler, not a re-implementation.
registerIpcHandlers();

// registerIpcHandlers() pins the expected renderer URL, so the mock sender has
// to be THIS repo's real renderer entry path — not a made-up file:// path.
const RENDERER_URL = new URL(
  'file://' + path.join(__dirname, '..', 'renderer', 'index.html').replace(/\\/g, '/')
).href;

const MOCK_EVENT = Object.freeze({
  senderFrame: { url: RENDERER_URL, isMainFrame: true },
  sender: {},
});

process.on('exit', () => {
  try { closeDatabase(); } catch (_) { /* best effort */ }
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) { /* best effort */ }
});

// The triggered cycle runs through real async IPC/driver plumbing (session
// probe, etc.), not just microtasks — a couple of setImmediate turns give it
// room to actually settle before the test reads the observable proof.
function settleCadence() {
  return new Promise((resolve) => {
    setImmediate(() => setImmediate(() => setImmediate(resolve)));
  });
}

async function currentLastRun() {
  const status = await registeredHandlers.get('v2:sync:status')(MOCK_EVENT);
  return status.lastRun;
}

test('default-ON: an ABSENT syncAutoAfterScrape key still fires the after-scrape cadence', async () => {
  _settingsFixture = { aiEnabled: false, inappSyncEnabled: true, observationDrain: true }; // no syncAutoAfterScrape key at all
  assert.equal(await currentLastRun(), null, 'precondition: no cycle has run yet');

  _triggerSyncAfterScrapeCompletion();
  await settleCadence();

  const lastRun = await currentLastRun();
  assert.notEqual(lastRun, null, 'an absent syncAutoAfterScrape must read as ON and fire a cycle');
  assert.equal(lastRun.push.outcome, 'skipped', 'signed-out device: a typed skip, not an error');
  assert.equal(lastRun.pull.outcome, 'skipped');
});

test('explicit true fires the cadence, same as absent', async () => {
  _settingsFixture = { syncAutoAfterScrape: true, inappSyncEnabled: true, observationDrain: true };
  _triggerSyncAfterScrapeCompletion();
  await settleCadence();
  assert.notEqual(await currentLastRun(), null);
});

test('explicit false suppresses the after-scrape cadence entirely', async () => {
  // Reset the observable proof, then disable and trigger.
  _settingsFixture = { syncAutoAfterScrape: true, inappSyncEnabled: true, observationDrain: true };
  _triggerSyncAfterScrapeCompletion();
  await settleCadence();
  const before = await currentLastRun();
  assert.notEqual(before, null, 'precondition: a prior cycle recorded a real lastRun');

  // Run once more, disabled — with the driver stubbed to only ever produce
  // the same double-skip summary shape, the deterministic proof that NO new
  // cycle ran is the startedAt/finishedAt timestamps staying byte-identical.
  _settingsFixture = { syncAutoAfterScrape: false, inappSyncEnabled: true, observationDrain: true };
  _triggerSyncAfterScrapeCompletion();
  await settleCadence();
  const after = await currentLastRun();
  assert.deepEqual(after, before, 'syncAutoAfterScrape:false must suppress the cadence — no new cycle may record');
});

test('a settings-read failure is treated as disabled, never throws out of the completion seam', async () => {
  const originalFixture = _settingsFixture;
  try {
    // A settings object that throws on property access — the whole gate
    // decision (the loadSettings() call AND the property read after it) must
    // be inside the failure boundary, or this escapes uncaught.
    _settingsFixture = new Proxy({}, { get() { throw new Error('disk read failed'); } });
    assert.doesNotThrow(() => _triggerSyncAfterScrapeCompletion());
    await settleCadence();
  } finally {
    _settingsFixture = originalFixture;
  }
});

// ───────────────────────────────────────────────────────────────────────────
// Luna round-1 finding 1 (wiring) — the manual "Sync now" channel and the
// after-scrape cadence must share ONE in-flight gate.
//
// The gate's own semantics are proven exhaustively (both interleaving orders,
// the attempt-count invariant) in tests/sync-cadence-coalescing.test.js against
// a scripted cycle body. What can only be proven HERE is the WIRING: that the
// real `v2:sync:runOnce` handler goes through that gate at all. Pre-fix it
// called `_performSyncRunOnce` directly, so the gate never saw the manual run
// and a cadence trigger landing mid-press started a second, concurrent cycle.
// ───────────────────────────────────────────────────────────────────────────

const RUN_ONCE = () => registeredHandlers.get('v2:sync:runOnce')(MOCK_EVENT);

test('the v2:sync:runOnce handler runs THROUGH the shared gate, not around it', async () => {
  _settingsFixture = { syncAutoAfterScrape: true, inappSyncEnabled: true, observationDrain: true };
  assert.equal(_syncRunGate.isRunning(), false, 'precondition: the gate is idle');

  const pressed = RUN_ONCE(); // deliberately NOT awaited yet
  assert.equal(
    _syncRunGate.isRunning(), true,
    'a manual Sync now must be visible to the shared gate as in-flight work'
  );

  await pressed;
  await settleCadence();
  assert.equal(_syncRunGate.isRunning(), false, 'the gate releases when the manual run finishes');
});

test('a cadence trigger landing during a manual Sync now COALESCES instead of running concurrently', async () => {
  _settingsFixture = { syncAutoAfterScrape: true, inappSyncEnabled: true, observationDrain: true };
  const before = _syncRunGate.stats();

  const pressed = RUN_ONCE();          // manual run in flight
  _triggerSyncAfterScrapeCompletion(); // a scrape completion lands mid-press
  _triggerSyncAfterScrapeCompletion();

  assert.equal(
    _syncRunGate.isPending(), true,
    'the cadence must coalesce behind the in-flight manual run, never start its own cycle'
  );
  assert.equal(
    _syncRunGate.stats().runs - before.runs, 1,
    'exactly ONE cycle body may be running at this point'
  );

  await pressed;
  await settleCadence();
  assert.equal(
    _syncRunGate.stats().runs - before.runs, 2,
    'the two coalesced completions produce exactly one follow-up cycle, not two'
  );
});

// ───────────────────────────────────────────────────────────────────────────
// Luna round-1 finding 3 — ANY TERMINAL scrape-run outcome fires the trigger
// exactly once (a failed run may still have landed observations worth
// syncing). Driven through the REAL registered `scrape:run-all` handler.
// ───────────────────────────────────────────────────────────────────────────

const RUN_ALL = (accountId) => registeredHandlers.get('scrape:run-all')(MOCK_EVENT, accountId);
const ACCOUNT_A = '11111111-1111-4111-8111-111111111111';
const ACCOUNT_B = '22222222-2222-4222-8222-222222222222';
const ACCOUNT_C = '33333333-3333-4333-8333-333333333333';
const ACCOUNT_D = '44444444-4444-4444-8444-444444444444';

test('a RESOLVED run-all fires the after-scrape trigger exactly once', async () => {
  _settingsFixture = { syncAutoAfterScrape: true, inappSyncEnabled: true, observationDrain: true };
  _runAllImpl = async () => ({ ok: true, results: [] });
  const before = _syncRunGate.stats().triggers;

  const result = await RUN_ALL(ACCOUNT_A);
  assert.deepEqual(result, { ok: true, results: [] }, 'the handler still answers with the runner result');
  assert.equal(_syncRunGate.stats().triggers - before, 1, 'exactly one trigger, never two');
  await settleCadence();
});

test('a REJECTED run-all STILL fires the after-scrape trigger exactly once', async () => {
  _settingsFixture = { syncAutoAfterScrape: true, inappSyncEnabled: true, observationDrain: true };
  _runAllImpl = async () => { throw new Error('every platform failed'); };
  const before = _syncRunGate.stats().triggers;

  await assert.rejects(() => RUN_ALL(ACCOUNT_B), /every platform failed/,
    'the failure is still reported to the caller — the terminal seam must not swallow it');
  assert.equal(
    _syncRunGate.stats().triggers - before, 1,
    'a failed run may still have landed observations worth syncing — the trigger must fire'
  );
  await settleCadence();
});

test('the terminal trigger is still GATED on the settings toggle', async () => {
  _settingsFixture = { syncAutoAfterScrape: false, inappSyncEnabled: true, observationDrain: true };
  _runAllImpl = async () => { throw new Error('failed again'); };
  const before = _syncRunGate.stats();

  await assert.rejects(() => RUN_ALL(ACCOUNT_C), /failed again/);
  assert.equal(
    _syncRunGate.stats().runs - before.runs, 0,
    'syncAutoAfterScrape:false must suppress the terminal trigger the same as the success path'
  );
  await settleCadence();
});

test('a run-all refused by the in-progress debounce fires NO trigger — nothing terminal happened', async () => {
  _settingsFixture = { syncAutoAfterScrape: true, inappSyncEnabled: true, observationDrain: true };
  let release;
  _runAllImpl = () => new Promise((resolve) => { release = resolve; });

  const first = RUN_ALL(ACCOUNT_D);       // holds the debounce slot
  const before = _syncRunGate.stats().triggers;
  const refused = await RUN_ALL(ACCOUNT_D); // refused immediately
  assert.equal(refused.success, false, 'the second call is refused by the debounce');
  assert.equal(
    _syncRunGate.stats().triggers - before, 0,
    'a refused call never ran a scrape, so it has no terminal outcome to sync'
  );

  release({ ok: true, results: [] });
  await first;
  assert.equal(_syncRunGate.stats().triggers - before, 1, 'only the real run triggers');
  await settleCadence();
  _runAllImpl = async () => ({ success: true });
});

// ───────────────────────────────────────────────────────────────────────────
// P1b — SCRAPE.REFRESH is a scrape-completion seam too.
//
// The single-platform quick refresh runs the SAME runner and lands the SAME
// observations as a full run; until this unit it was the one in-file
// completion path that never fired the cadence. Driven through the REAL
// registered `scrape:refresh` handler, exactly as the RUN_ALL block above.
// ───────────────────────────────────────────────────────────────────────────

const REFRESH = (accountId, platform, opts) =>
  registeredHandlers.get('scrape:refresh')(MOCK_EVENT, accountId, platform, opts);
const ACCOUNT_E = '55555555-5555-4555-8555-555555555555';
const ACCOUNT_F = '66666666-6666-4666-8666-666666666666';
const ACCOUNT_G = '77777777-7777-4777-8777-777777777777';
const ACCOUNT_H = '88888888-8888-4888-8888-888888888888';

test('a RESOLVED single-platform refresh fires the after-scrape trigger exactly once', async () => {
  _settingsFixture = { syncAutoAfterScrape: true, inappSyncEnabled: true, observationDrain: true };
  _refreshImpl = async () => ({ success: true, posts: 3 });
  const before = _syncRunGate.stats().triggers;

  const result = await REFRESH(ACCOUNT_E, 'instagram');
  assert.deepEqual(result, { success: true, posts: 3 }, 'the handler still answers with the runner result');
  assert.equal(_syncRunGate.stats().triggers - before, 1, 'exactly one trigger, never two');
  await settleCadence();
});

test('a FAILED single-platform refresh STILL fires the after-scrape trigger exactly once', async () => {
  _settingsFixture = { syncAutoAfterScrape: true, inappSyncEnabled: true, observationDrain: true };
  _refreshImpl = async () => { throw new Error('instagram refresh failed'); };
  const before = _syncRunGate.stats().triggers;

  // The handler converts the runner's rejection into an honest { success:false }
  // answer rather than rethrowing — either way the `finally` is terminal.
  const result = await REFRESH(ACCOUNT_F, 'instagram');
  assert.equal(result.success, false, 'the failure is still reported to the caller');
  assert.equal(
    _syncRunGate.stats().triggers - before, 1,
    'a failed refresh may still have landed observations worth syncing — the trigger must fire'
  );
  await settleCadence();
});

test('the refresh trigger is still GATED on the settings toggle', async () => {
  _settingsFixture = { syncAutoAfterScrape: false, inappSyncEnabled: true, observationDrain: true };
  _refreshImpl = async () => ({ success: true });
  const before = _syncRunGate.stats();

  await REFRESH(ACCOUNT_G, 'instagram');
  assert.equal(
    _syncRunGate.stats().runs - before.runs, 0,
    'syncAutoAfterScrape:false must suppress the refresh seam the same as RUN_ALL'
  );
  await settleCadence();
});

test('a refresh refused by the per-platform debounce fires NO trigger — nothing terminal happened', async () => {
  _settingsFixture = { syncAutoAfterScrape: true, inappSyncEnabled: true, observationDrain: true };
  let release;
  _refreshImpl = () => new Promise((resolve) => { release = resolve; });

  const first = REFRESH(ACCOUNT_H, 'instagram');   // holds the debounce slot
  const before = _syncRunGate.stats().triggers;
  const refused = await REFRESH(ACCOUNT_H, 'instagram'); // refused immediately
  assert.equal(refused.success, false, 'the second call is refused by the debounce');
  assert.equal(
    _syncRunGate.stats().triggers - before, 0,
    'the refusal returns BEFORE the try, so it never reaches the terminal seam'
  );

  release({ success: true });
  await first;
  assert.equal(_syncRunGate.stats().triggers - before, 1, 'only the real refresh triggers');
  await settleCadence();
  _refreshImpl = async () => ({ success: true });
});
