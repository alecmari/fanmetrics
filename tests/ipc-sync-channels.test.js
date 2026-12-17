'use strict';

// ---------------------------------------------------------------------------
// OS-P4.5 (D) — the sync engine IPC channel set.
//
// Triple pin, in the shape tests/health-ipc.test.js establishes:
//   1  CONTRACT  the channel strings in electron/ipc-contract.js
//   2  PRELOAD   the C-table mirror and the window.api bridge (source text)
//   3  HANDLER   the channels are really registered, and REFUSE arguments
//
// Plus the two properties this unit exists to guarantee:
//   * a renderer can supply NO configuration — no endpoint, key, token, org or
//     device identity — through either channel;
//   * a device with no cloud session gets a typed double-skip SUMMARY, never an
//     exception.
// ---------------------------------------------------------------------------

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'ipc-sync-'));

// ---------------------------------------------------------------------------
// Stubs — must run before any require of a stubbed module
// ---------------------------------------------------------------------------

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

stubCache('../electron/store', {
  // FU-SY-6: this file drives the LIVE sync channels, so it enables the master
// switch. The disabled envelopes are pinned in fu-sy-6-sync-off-state.test.js.
  loadSettings: () => ({ aiEnabled: false, inappSyncEnabled: true, observationDrain: true }),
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

// A secret store with NO stored auth session — the signed-out device.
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

// ---------------------------------------------------------------------------
// Bootstrap DB + register handlers
// ---------------------------------------------------------------------------

const { bootstrap, closeDatabase } = require('../electron/v2/db/index');
bootstrap(path.join(TEST_BASE, 'ipc-sync-test.sqlite'));

const { CHANNELS } = require('../electron/ipc-contract');
const { _registerV2Handlers } = require('../electron/ipc-handlers');
_registerV2Handlers();

const MOCK_EVENT = Object.freeze({
  senderFrame: { url: 'file:///app/renderer/index.html', isMainFrame: true },
});

const contractSrc = fs.readFileSync(path.resolve(__dirname, '../electron/ipc-contract.js'), 'utf8');
const preloadSrc = fs.readFileSync(path.resolve(__dirname, '../electron/preload.js'), 'utf8');
const handlersSrc = fs.readFileSync(path.resolve(__dirname, '../electron/ipc-handlers.js'), 'utf8');

process.on('exit', () => {
  try { closeDatabase(); } catch (_) { /* best effort */ }
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) { /* best effort */ }
});

// ---------------------------------------------------------------------------
// 1  CONTRACT
// ---------------------------------------------------------------------------

test('CHANNELS.V2.SYNC_STATUS equals v2:sync:status', () => {
  assert.strictEqual(CHANNELS.V2.SYNC_STATUS, 'v2:sync:status');
});

test('CHANNELS.V2.SYNC_RUN_ONCE equals v2:sync:runOnce', () => {
  assert.strictEqual(CHANNELS.V2.SYNC_RUN_ONCE, 'v2:sync:runOnce');
});

test('the sync channels do not collide with the existing v2:sync:load read model', () => {
  assert.strictEqual(CHANNELS.V2.SYNC_STATUS_LOAD, 'v2:sync:load');
  const all = [];
  for (const group of Object.values(CHANNELS)) all.push(...Object.values(group));
  assert.strictEqual(new Set(all).size, all.length, 'a channel string is declared twice');
});

test('the contract documents both sync channels', () => {
  assert.ok(contractSrc.includes('V2.SYNC_STATUS:'), 'contract missing the SYNC_STATUS doc block');
  assert.ok(contractSrc.includes('V2.SYNC_RUN_ONCE:'), 'contract missing the SYNC_RUN_ONCE doc block');
});

// ---------------------------------------------------------------------------
// 2  PRELOAD
// ---------------------------------------------------------------------------

test('preload C table mirrors both sync channel strings', () => {
  assert.ok(preloadSrc.includes("SYNC_STATUS:            'v2:sync:status'"), 'preload missing SYNC_STATUS entry');
  assert.ok(preloadSrc.includes("SYNC_RUN_ONCE:          'v2:sync:runOnce'"), 'preload missing SYNC_RUN_ONCE entry');
});

test('preload exposes window.api.v2.syncEngine.status / .runOnce', () => {
  assert.ok(preloadSrc.includes('ipcRenderer.invoke(C.V2.SYNC_STATUS)'), 'preload syncEngine.status does not invoke the channel');
  assert.ok(preloadSrc.includes('ipcRenderer.invoke(C.V2.SYNC_RUN_ONCE)'), 'preload syncEngine.runOnce does not invoke the channel');
});

// ── THE IDENTITY NAMESPACE'S PRELOAD PATH (FU-SY-6 verification round) ──────
//
// The blocking defect this pins: renderer/social/adapters/identity-adapter.js
// read `window.api.identity` while the preload exposes `window.api.v2.identity`,
// so every one of the nine channels was unreachable from the renderer and the
// Account section rendered a permanent "not available in this build" — even on
// a device where the feature was switched on. Nothing failed, because the
// adapter's own tests stubbed the shape the adapter expected.
//
// So the PATH is pinned here, against the preload source, exactly the way
// syncEngine's is above — a source-of-truth check no stub can satisfy for it.
test('preload exposes window.api.v2.identity with all nine channels', () => {
  // The namespace is declared INSIDE the `v2: {` block. Proven positionally:
  // the `identity: {` declaration must appear after `v2: {` opens and before
  // the exposeInMainWorld call that closes the bridge object.
  const v2At = preloadSrc.indexOf('\n  v2: {');
  assert.ok(v2At > 0, 'preload no longer opens a top-level `v2: {` block');
  const identityAt = preloadSrc.indexOf('\n    identity: {', v2At);
  assert.ok(identityAt > v2At, 'the identity namespace is not declared inside the v2 block');

  for (const [method, channel] of [
    ['describe', 'C.IDENTITY.DESCRIBE'],
    ['signIn', 'C.IDENTITY.SIGN_IN'],
    ['signOut', 'C.IDENTITY.SIGN_OUT'],
    ['memberships', 'C.IDENTITY.MEMBERSHIPS'],
    ['establish', 'C.IDENTITY.ESTABLISH'],
    ['devices', 'C.IDENTITY.DEVICES'],
    ['writerSet', 'C.IDENTITY.WRITER_SET'],
    ['writerRefresh', 'C.IDENTITY.WRITER_REFRESH'],
    ['migrate', 'C.IDENTITY.MIGRATE'],
  ]) {
    const at = preloadSrc.indexOf(`${method}:`, identityAt);
    assert.ok(at > identityAt, `preload does not expose v2.identity.${method}`);
    assert.ok(
      preloadSrc.slice(at, at + 200).includes(`ipcRenderer.invoke(${channel}`),
      `v2.identity.${method} does not invoke ${channel}`,
    );
  }
});

test('the identity ADAPTER reads the path the preload actually exposes', () => {
  // The other half of the same defect: a preload that is right and an adapter
  // that reads somewhere else is still a dead surface. Pinned against the
  // adapter source so the two can never drift apart again silently.
  const adapterSrc = fs.readFileSync(
    path.resolve(__dirname, '../renderer/social/adapters/identity-adapter.js'), 'utf8',
  );
  assert.match(
    adapterSrc,
    /api\s*&&\s*api\.v2\s*&&\s*api\.v2\.identity/,
    'identity-adapter must resolve window.api.v2.identity, matching the preload',
  );
  assert.doesNotMatch(
    adapterSrc,
    /=\s*api\s*&&\s*api\.identity\b/,
    'identity-adapter must not read the top-level window.api.identity — the preload has no such path',
  );
});

test('the preload bridges forward NO renderer argument', () => {
  // The bridge is `() => ipcRenderer.invoke(C.V2.SYNC_*)` with no parameter and
  // no second invoke argument. A renderer therefore has no channel through
  // which to name an endpoint, a key or an identity.
  assert.ok(preloadSrc.includes('status:  () => ipcRenderer.invoke(C.V2.SYNC_STATUS),'), 'the status bridge takes or forwards an argument');
  assert.ok(preloadSrc.includes('runOnce: () => ipcRenderer.invoke(C.V2.SYNC_RUN_ONCE),'), 'the runOnce bridge takes or forwards an argument');
});

// ---------------------------------------------------------------------------
// 3  HANDLER
// ---------------------------------------------------------------------------

test('both sync channels are registered on ipcMain', () => {
  assert.ok(registeredHandlers.has('v2:sync:status'), 'v2:sync:status has no handler');
  assert.ok(registeredHandlers.has('v2:sync:runOnce'), 'v2:sync:runOnce has no handler');
});

test('the handlers are registered through CHANNELS, not a bare string literal', () => {
  assert.ok(handlersSrc.includes('ipcMain.handle(CHANNELS.V2.SYNC_STATUS'), 'SYNC_STATUS handler is not wired through CHANNELS');
  assert.ok(handlersSrc.includes('ipcMain.handle(CHANNELS.V2.SYNC_RUN_ONCE'), 'SYNC_RUN_ONCE handler is not wired through CHANNELS');
});

test('v2:sync:status returns plain-data status on a signed-out device', async () => {
  const result = await registeredHandlers.get('v2:sync:status')(MOCK_EVENT);
  assert.equal(result.error, null);
  assert.equal(typeof result.role, 'string');
  assert.deepEqual(Object.keys(result.outbox).sort(), ['acked', 'dead_letter', 'in_flight', 'pending']);
  assert.equal(result.watermark, 0);
  assert.equal(result.lastRun, null);
});

test('v2:sync:status REFUSES any argument, fail-closed', async () => {
  const handler = registeredHandlers.get('v2:sync:status');
  for (const arg of [{}, null, undefined, 'x', 0, { limit: 5 }]) {
    // eslint-disable-next-line no-await-in-loop
    const result = await handler(MOCK_EVENT, arg);
    assert.equal(result.error, 'This channel accepts no arguments', `argument ${JSON.stringify(arg)} was accepted`);
  }
});

test('v2:sync:runOnce REFUSES a renderer-supplied config, fail-closed', async () => {
  const handler = registeredHandlers.get('v2:sync:runOnce');
  // The attack this refusal exists for: a renderer naming its own cloud.
  const hostile = { url: 'https://evil.example.com', anonKey: 'attacker', orgId: 'someone-elses-org' };
  const result = await handler(MOCK_EVENT, hostile);
  assert.equal(result.error, 'This channel accepts no arguments');

  for (const arg of [null, undefined, {}, 'x', ['a']]) {
    // eslint-disable-next-line no-await-in-loop
    const answer = await handler(MOCK_EVENT, arg);
    assert.equal(answer.error, 'This channel accepts no arguments', `argument ${JSON.stringify(arg)} was accepted`);
  }
});

test('v2:sync:runOnce on a device with no cloud session double-skips instead of throwing', async () => {
  const summary = await registeredHandlers.get('v2:sync:runOnce')(MOCK_EVENT);

  assert.equal(summary.error, undefined, 'a signed-out device must get a summary, not an error');
  assert.equal(summary.push.outcome, 'skipped');
  assert.equal(summary.pull.outcome, 'skipped');
  assert.equal(summary.push.skipped, 'E_SYNC_NO_SESSION');
  assert.equal(summary.pull.skipped, 'E_SYNC_NO_SESSION');
  assert.equal(typeof summary.startedAt, 'string');
  assert.equal(typeof summary.finishedAt, 'string');
});

test('a device with no admin-writer designation is pull-only through the IPC surface', async () => {
  const status = await registeredHandlers.get('v2:sync:status')(MOCK_EVENT);
  assert.equal(status.role, 'pull-only', 'an unset designation must promote nobody');
  assert.equal(status.adminWriterDeviceId, null);
});

test('the run summary carries no secret', async () => {
  const summary = await registeredHandlers.get('v2:sync:runOnce')(MOCK_EVENT);
  const text = JSON.stringify(summary);
  assert.ok(!/anonKey|apikey|Bearer |access_token/.test(text), `a secret-shaped field leaked into the summary: ${text}`);
});
