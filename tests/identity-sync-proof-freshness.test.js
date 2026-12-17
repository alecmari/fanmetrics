'use strict';

// ---------------------------------------------------------------------------
// U1 / terra r2 — THE SYNC PROOF MUST BE THE LATEST ATTEMPT, NOT THE BEST ONE.
//
// `finalizeLegacyMigration` deletes the legacy `('team','session')` entry, and
// that deletion is irreversible from inside the app. R6/R15 therefore pay for it
// with evidence: a sync cycle that genuinely completed a half. The evidence is
// held in the MAIN process — the renderer may not supply it, because a
// renderer-supplied summary is a renderer ASSERTING it synced.
//
// ── THE DEFECT THIS FILE PINS ────────────────────────────────────────────────
//
// The record used to be written on ONE path only: the success path of
// `v2:sync:runOnce`. A run that REJECTED left the previous record standing, so a
// green run followed by a failing one still presented a green proof, and a
// zero-argument `identity:migrate` deleted the legacy entry on the strength of a
// run that had since stopped working. "It worked an hour ago" is not "it works",
// and the entry is gone either way.
//
// The rule is LATEST-ATTEMPT-ONLY: every attempt overwrites the record, success
// or failure, and the record is written BEFORE the best-effort post-sync sweep so
// the sweep judges the attempt it just made. A failure record refuses exactly
// like an absent one.
//
// ── WHY THIS RUNS THROUGH THE REAL CHANNELS ──────────────────────────────────
//
// The defect lives in the seam BETWEEN two handlers — what `v2:sync:runOnce`
// records and what `identity:migrate` reads — so a test that called the
// orchestrator directly would step over the exact code that was wrong. Both
// channels are driven here as the renderer drives them: with no arguments.
// ---------------------------------------------------------------------------

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'identity-proof-'));

const REAL_ORG = 'aaaa1111-2222-4333-8444-555566667777';
const INSTALL_ID = 'bbbb2222-3333-4444-8555-666677778888';
const DEVICE_ROW_ID = 'device-row-1';
const OWNER_UID = '00000000-0000-4000-8000-00000000a11c';

// ---------------------------------------------------------------------------
// Stubs — installed before any require of a stubbed module.
// ---------------------------------------------------------------------------

function stubCache(specifier, exports) {
  try {
    const resolved = require.resolve(specifier);
    require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports };
  } catch (_) { /* optional dep */ }
}

stubCache('electron-log', { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} });

const registeredHandlers = new Map();
stubCache('electron', {
  ipcMain: {
    handle: (channel, fn) => registeredHandlers.set(channel, fn),
    on: () => {},
    removeAllListeners: () => {},
  },
  BrowserWindow: { getAllWindows: () => [], fromWebContents: () => null },
  shell: { openExternal: async () => {} },
  app: { getPath: () => TEST_BASE, getVersion: () => '0.0.0-test', isPackaged: false },
  dialog: { showOpenDialog: async () => ({ canceled: true }) },
  contextBridge: { exposeInMainWorld: () => {} },
  ipcRenderer: { invoke: () => Promise.resolve(), on: () => {}, removeListener: () => {}, removeAllListeners: () => {} },
});

// ── The three impure identity sources, in memory ────────────────────────────
//
// Shaped so `resolveSyncWiring` derives a COMPLETE 4-tuple and
// `verifyIdentityGreen()` passes: the local half of the gate is not what is
// under test here, and a profile that fails it would refuse for the wrong
// reason and prove nothing about freshness.

const settings = {
  // FU-SY-6: the identity + sync channels this file drives are gated OFF by
  // default; this file is about their ENABLED behaviour.
  inappSyncEnabled: true,
  observationDrain: true, // 1.7: the old observation push is opt-in
  syncInstallId: INSTALL_ID,
  syncAdminWriterDeviceId: 'mesh-device-1',
};

stubCache('../electron/store', {
  loadSettings: () => ({ ...settings }),
  async savePartialSettings(patch) { Object.assign(settings, patch); return { success: true }; },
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

const secretBlob = {
  team: {
    cloudIdentity: {
      schemaVersion: 1,
      orgId: REAL_ORG,
      uid: OWNER_UID,
      email: 'owner@example.test',
      installId: INSTALL_ID,
      deviceRowId: DEVICE_ROW_ID,
      signedInAt: '2026-08-05T12:00:00.000Z',
    },
    // The retired-relay payload the migration exists to sweep.
    session: { authState: 'paired', orgId: 'd07ee89e-0000-4000-8000-000000000000' },
  },
};

const deleteCalls = [];
const secretStore = {
  isAvailable: () => true,
  getNamespace: (ns) => ({ ...(secretBlob[ns] || {}) }),
  getEntry: (ns, key) => {
    const entry = secretBlob[ns] && secretBlob[ns][key];
    return entry ? JSON.parse(JSON.stringify(entry)) : null;
  },
  async setEntry(ns, key, value) {
    secretBlob[ns] = secretBlob[ns] || {};
    secretBlob[ns][key] = JSON.parse(JSON.stringify(value));
  },
  async deleteEntry(ns, key) {
    deleteCalls.push([ns, key]);
    if (secretBlob[ns]) delete secretBlob[ns][key];
  },
  listKeys: (ns) => Object.keys(secretBlob[ns] || {}),
};
stubCache('../electron/store/secret-store', { createSecretStore: () => secretStore });

stubCache('../electron/store/device-key-store', {
  isAvailable: () => true,
  getIdentity: () => ({ deviceId: 'mesh-device-1', deviceLabel: 'Mac A' }),
  async setIdentity() {},
  async clearAll() { throw new Error('clearAll must never be reached by the migration'); },
});

// The cloud session is never exercised by finalization; it exists only so the
// orchestrator can be constructed.
stubCache('../electron/cloud/cloud-session', {
  createCloudSession: () => ({
    describe: () => ({ hasSession: true, email: 'owner@example.test', userId: OWNER_UID, signedInAt: '2026-08-05T12:00:00.000Z', observing: false, disposed: false }),
    getClient: () => null,
    restore: async () => false,
  }),
});

// ── THE SCRIPTED SYNC DRIVER ────────────────────────────────────────────────
//
// `runOnce` is driven from a queue so a test can say "this attempt is green,
// the next one rejects" and exercise the real handler's real paths.

const runScript = [];
stubCache('../electron/v2/sync/sync-driver', {
  makeSyncDriver: () => ({
    getStatus: () => ({ error: null, role: 'admin-writer' }),
    async runOnce() {
      if (runScript.length === 0) throw new Error('the test script is empty');
      const next = runScript.shift();
      if (typeof next === 'function') return next();
      return next;
    },
  }),
});

stubCache('../electron/scraper-runner', {
  runScraper: async () => {}, runAllScrapers: async () => {}, runAllAccounts: async () => {},
  runScheduledScrapes: async () => {}, cancelAllScrapes: () => {}, cancelScrapesForAccount: () => {},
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

stubCache(
  path.resolve(__dirname, '../electron/connections/ipc-handlers'),
  { registerConnectionsHandlers: () => {}, listAllStatuses: () => [] },
);

stubCache(
  path.resolve(__dirname, '../electron/scrape-gate'),
  { withAccountQuiesced: async (_, fn) => fn() },
);

// ---------------------------------------------------------------------------
// Bootstrap + register
// ---------------------------------------------------------------------------

const { bootstrap, closeDatabase } = require('../electron/v2/db/index');
bootstrap(path.join(TEST_BASE, 'identity-proof.sqlite'));

const {
  _registerV2Handlers,
  _registerIdentityHandlers,
  _resetIdentityOrchestratorForTests,
} = require('../electron/ipc-handlers');

_registerV2Handlers();
_registerIdentityHandlers(null);

const MOCK_EVENT = Object.freeze({
  senderFrame: { url: 'file:///app/renderer/index.html', isMainFrame: true },
});

process.on('exit', () => {
  try { closeDatabase(); } catch (_) { /* best effort */ }
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) { /* best effort */ }
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function greenSummary() {
  return {
    startedAt: '2026-08-05T12:00:03.000Z',
    finishedAt: '2026-08-05T12:00:04.000Z',
    role: 'admin-writer',
    deviceId: 'mesh-device-1',
    orgId: REAL_ORG,
    push: { outcome: 'ran', acked: 1, sent: 1 },
    pull: { outcome: 'ran', applied: 0, received: 0 },
  };
}

function rejects(code) {
  return () => {
    const err = new Error('the sync cycle failed');
    if (code) err.code = code;
    throw err;
  };
}

const runOnce = () => registeredHandlers.get('v2:sync:runOnce')(MOCK_EVENT);
const migrate = () => registeredHandlers.get('identity:migrate')(MOCK_EVENT);
const describeIdentity = () => registeredHandlers.get('identity:describe')(MOCK_EVENT);

/** Put the profile back to "legacy entry present, nothing recorded yet". */
function resetProfile() {
  runScript.length = 0;
  deleteCalls.length = 0;
  secretBlob.team.session = { authState: 'paired', orgId: 'd07ee89e-0000-4000-8000-000000000000' };
  _resetIdentityOrchestratorForTests();
}

function legacyPresent() {
  return !!secretStore.getEntry('team', 'session');
}

// ---------------------------------------------------------------------------
// (a) THE REPRO — green, then a failing run, then migrate.
// ---------------------------------------------------------------------------

test('terra r2 (a) — a FAILED run after a green one invalidates the proof; migrate refuses and the legacy entry survives', async () => {
  resetProfile();

  // 1. A genuinely green cycle. The orchestrator does not exist yet, so the
  //    post-sync sweep does not run — exactly the ordinary case where the owner
  //    has not opened the identity surface in this session.
  runScript.push(greenSummary());
  const green = await runOnce();
  assert.equal(green.error, undefined, 'the green run must return a summary');
  assert.equal(green.push.acked, 1);
  assert.ok(legacyPresent(), 'nothing has swept the legacy entry yet');

  // 2. The owner opens the identity surface, which builds the orchestrator.
  const described = await describeIdentity();
  assert.equal(described.ok, true);
  assert.ok(legacyPresent(), 'merely describing the identity deletes nothing');

  // 3. The NEXT cycle fails outright — the driver rejects.
  runScript.push(rejects('E_LIVE_HTTP_401'));
  const failed = await runOnce();
  assert.equal(typeof failed.error, 'string', 'a rejecting driver surfaces as a typed error response');
  assert.ok(legacyPresent(), 'a failed run deletes nothing');

  // 4. And NOW migrate. The last thing this process observed is a FAILURE, so
  //    there is no live proof — the stale green must not be spendable.
  const result = await migrate();
  assert.equal(result.legacyDeleted, false, 'the legacy entry must NOT be deleted on the strength of a superseded green run');
  assert.equal(result.verified, false);
  assert.equal(result.legacyPresent, true);
  assert.ok(Array.isArray(result.syncReasons) && result.syncReasons.length > 0, 'the refusal must name what was missing');
  assert.ok(legacyPresent(), 'the legacy entry survives');
  assert.deepEqual(deleteCalls, [], 'deleteEntry was never called');
});

// ---------------------------------------------------------------------------
// (b) FRESHNESS WORKS BOTH WAYS — a green run after a failed one re-enables.
// ---------------------------------------------------------------------------

test('terra r2 (b) — a green run AFTER a failed one restores the proof; migrate proceeds', async () => {
  resetProfile();

  runScript.push(rejects('E_LIVE_HTTP_401'));
  const failed = await runOnce();
  assert.equal(typeof failed.error, 'string');

  runScript.push(greenSummary());
  const green = await runOnce();
  assert.equal(green.error, undefined);

  // The orchestrator is built only now, so the deletion below is migrate's own
  // and not the post-sync sweep's — the assertion is about the CHANNEL.
  const result = await migrate();
  assert.equal(result.legacyDeleted, true, 'a newly green run is spendable proof');
  assert.equal(result.verified, true);
  assert.equal(legacyPresent(), false);
  assert.deepEqual(deleteCalls, [['team', 'session']]);
});

// ---------------------------------------------------------------------------
// (c) THE HANDLER'S CATCH PATH RECORDS — a rejection is a typed failure record,
//     not "nothing happened".
// ---------------------------------------------------------------------------

test('terra r2 (c) — a rejecting runOnce RECORDS the failure; the refusal names the failed attempt, not a missing summary', async () => {
  resetProfile();

  runScript.push(rejects('E_LIVE_HTTP_401'));
  const failed = await runOnce();
  assert.equal(typeof failed.error, 'string');

  const result = await migrate();
  assert.equal(result.legacyDeleted, false);
  assert.equal(result.verified, false);

  const reasons = (result.syncReasons || []).join(' | ');
  assert.match(
    reasons,
    /most recent sync attempt/i,
    `the refusal must cite the FAILED attempt the process recorded, not treat it as an absent one — got: ${reasons}`,
  );
  assert.ok(legacyPresent());
  assert.deepEqual(deleteCalls, []);
});

// ---------------------------------------------------------------------------
// The post-sync sweep judges the attempt it just made, not the one before it.
// ---------------------------------------------------------------------------

test('terra r2 — the best-effort post-sync sweep never spends a superseded proof', async () => {
  resetProfile();

  runScript.push(greenSummary());
  await runOnce();
  await describeIdentity();           // build the orchestrator; the sweep is live from here
  assert.ok(legacyPresent());

  // A failing run now runs the sweep with a FAILURE freshly recorded. If the
  // record were written after the sweep — or not at all on this path — the
  // sweep would judge the previous green and delete.
  runScript.push(rejects());
  await runOnce();
  assert.ok(legacyPresent(), 'the sweep must judge the attempt that just failed');
  assert.deepEqual(deleteCalls, []);

  // And a green run through the same path DOES sweep, so the guard above is not
  // simply "the sweep never fires".
  runScript.push(greenSummary());
  await runOnce();
  assert.equal(legacyPresent(), false, 'a green cycle still sweeps the legacy entry');
  assert.deepEqual(deleteCalls, [['team', 'session']]);
});

// ---------------------------------------------------------------------------
// The channel still takes nothing from the renderer.
// ---------------------------------------------------------------------------

test('terra r2 — identity:migrate remains zero-argument: the renderer can supply no proof', async () => {
  resetProfile();
  runScript.push(greenSummary());
  await runOnce();

  const handler = registeredHandlers.get('identity:migrate');
  // A renderer-supplied "green summary" is ignored entirely: the handler reads
  // the main process's own record and passes nothing else through.
  const hostile = {
    syncSummary: { role: 'admin-writer', orgId: REAL_ORG, push: { outcome: 'ran', acked: 99 }, pull: {} },
  };
  const result = await handler(MOCK_EVENT, hostile);
  // It deletes because the MAIN PROCESS recorded a green run, not because the
  // renderer said so — the run above is the proof, and the payload is inert.
  assert.equal(result.legacyDeleted, true);
  assert.deepEqual(deleteCalls, [['team', 'session']]);
});
