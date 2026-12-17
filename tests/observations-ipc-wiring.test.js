'use strict';

// ---------------------------------------------------------------------------
// OBS-RM — `v2:observations:load` across the three layers, IN LOCKSTEP.
//
// electron/ipc-contract.js → electron/preload.js → electron/ipc-handlers.js.
// A channel that exists in two of the three is worse than a channel that exists
// in none: the renderer calls `ipcRenderer.invoke(undefined)` and Electron 41
// reports it as "conversion failure from undefined" rather than as a missing
// handler (see tests/preload-channels-mirror.test.js's header for the full
// account of that failure mode).
//
// THE API SHAPE IS DERIVED FROM THE PRELOAD ITSELF, NOT RETYPED HERE. This file
// stubs `electron`, LOADS THE REAL PRELOAD, captures the object it hands to
// `contextBridge.exposeInMainWorld('api', …)`, and walks it — so everything
// asserted about `window.api.v2.observations` is read off the object the
// renderer will actually receive. Same harness as tests/findings-ipc-wiring.test.js,
// which is the fresh precedent this channel follows.
//
// The ONE difference from that precedent, and it is the point of this channel:
// `accountId` is OPTIONAL here. Omitted, it reads the WHOLE DEVICE — because
// "did anything cross from another Mac" is a device question, and the Settings
// › Sync panel asking it is not scoped to an artist.
// ---------------------------------------------------------------------------

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'observations-ipc-wiring-'));

function stubCacheEntry(specifier, exports) {
  try {
    const resolved = require.resolve(specifier);
    require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports };
  } catch (_) { /* optional dep */ }
}

stubCacheEntry('electron-log', { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} });

const registeredHandlers = new Map();
const mockIpcMain = {
  handle: (channel, fn) => registeredHandlers.set(channel, fn),
  on: () => {},
  removeAllListeners: () => {},
};

const invocations = [];
let exposedApi = null;

stubCacheEntry('electron', {
  ipcMain: mockIpcMain,
  BrowserWindow: { getAllWindows: () => [], fromWebContents: () => null },
  shell: { openExternal: async () => {} },
  app: { getPath: () => TEST_BASE, getVersion: () => '0.0.0', isPackaged: false },
  dialog: { showOpenDialog: async () => ({ canceled: true }), showSaveDialog: async () => ({ canceled: true }) },
  contextBridge: {
    exposeInMainWorld: (key, value) => { if (key === 'api') exposedApi = value; },
  },
  ipcRenderer: {
    invoke: (channel, ...args) => { invocations.push({ channel, args }); return Promise.resolve(null); },
    on: () => {},
    removeListener: () => {},
    removeAllListeners: () => {},
  },
});

stubCacheEntry('../electron/store', {
  loadSettings: () => ({ aiEnabled: false, organizationMode: false }),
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

stubCacheEntry('../electron/scraper-runner', {
  runScraper: async () => {}, runAllScrapers: async () => {}, runAllAccounts: async () => {},
  runScheduledScrapes: async () => {}, cancelAllScrapes: () => {}, cancelScrapesForAccount: () => {},
  ALLOWED_PLATFORMS: [],
  withSharedSession: async (_base, fn) => fn(),
});

stubCacheEntry('../electron/usage-tracker', {
  logScrapeRun: () => {}, fetchApifyUsage: async () => ({}),
  getYouTubeQuotaEstimate: () => 0, estimateMonthlyCost: () => ({}),
  getFullUsageReport: () => ({}), loadUsageLog: () => [],
  COST_ESTIMATES: {},
});

stubCacheEntry('../electron/v2/ingest/scrape-runs-mirror', {
  mirrorInsertRun: () => {}, mirrorFinishRun: () => {}, mirrorInsertRawResult: () => {},
  RUN_TYPE: { scrape: 'scrape', history: 'history', comment: 'comment' },
  STATUS: { running: 'running', success: 'success', failed: 'failed' },
});

const { bootstrap, closeDatabase } = require('../electron/v2/db/index');
bootstrap(path.join(TEST_BASE, 'observations-ipc-wiring.sqlite'));

const { CHANNELS } = require('../electron/ipc-contract');
const { registerIpcHandlers } = require('../electron/ipc-handlers');
registerIpcHandlers();

// THE REAL PRELOAD. Loaded last so its `ipcRenderer.invoke` recorder is armed.
require('../electron/preload');

const RENDERER_URL = new URL(
  'file://' + path.join(__dirname, '..', 'renderer', 'index.html').replace(/\\/g, '/'),
).href;
const MOCK_EVENT = Object.freeze({ senderFrame: { url: RENDERER_URL, isMainFrame: true } });

const ACCOUNT_UUID = 'a1b2c3d4-e5f6-4890-abcd-ef1234567890';

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

/** Walk an object to the dotted path, or undefined. */
function at(obj, dotted) {
  return dotted.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
}

// ===========================================================================
// LAYER 1 · THE CONTRACT
// ===========================================================================

test('contract: V2.OBSERVATIONS_LOAD is declared as v2:observations:load', () => {
  assert.equal(CHANNELS.V2.OBSERVATIONS_LOAD, 'v2:observations:load');
});

// ===========================================================================
// LAYER 2 · THE PRELOAD — the api shape is READ OFF the exposed object
// ===========================================================================

test('preload: exposed an api object at all (the walk below is only as good as this)', () => {
  assert.ok(exposedApi && typeof exposedApi === 'object', 'preload did not expose an api object');
  assert.ok(at(exposedApi, 'v2'), 'the v2 namespace is missing from the exposed api');
});

test('preload: window.api.v2.observations.load exists and is callable', () => {
  const fn = at(exposedApi, 'v2.observations.load');
  assert.equal(typeof fn, 'function',
    'window.api.v2.observations.load must be a function — a missing one is `undefined` at runtime '
    + 'and blows up only when that code path executes in production');
});

test('preload: calling it invokes THE CONTRACT\'S channel', async () => {
  invocations.length = 0;
  await at(exposedApi, 'v2.observations.load')(ACCOUNT_UUID, { subjectLimit: 5 });
  assert.equal(invocations.length, 1, 'exactly one invoke per call');
  // Compared against the CONTRACT constant, never against a string retyped in
  // this file — a literal here would pin the drift instead of catching it.
  assert.equal(invocations[0].channel, CHANNELS.V2.OBSERVATIONS_LOAD);
  assert.deepEqual(invocations[0].args, [ACCOUNT_UUID, { subjectLimit: 5 }]);
});

test('preload: a bare call normalizes BOTH args to null — the device-wide read', () => {
  invocations.length = 0;
  at(exposedApi, 'v2.observations.load')();
  assert.deepEqual(invocations[0].args, [null, null],
    'undefined must never reach the channel: the device-wide read is an explicit null');
});

test('preload: the channel string is in the preload\'s own C table, not inlined at the call site', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'preload.js'), 'utf8');
  assert.match(src, /OBSERVATIONS_LOAD:\s*'v2:observations:load'/, 'the C table must mirror the contract');
  assert.match(src, /ipcRenderer\.invoke\(\s*\n?\s*C\.V2\.OBSERVATIONS_LOAD/, 'the method reads the table, not a literal');
});

// ===========================================================================
// LAYER 3 · THE HANDLER
// ===========================================================================

test('handler: v2:observations:load is registered on ipcMain', () => {
  assert.ok(registeredHandlers.has(CHANNELS.V2.OBSERVATIONS_LOAD),
    'the contract declares the channel but no handler answers it');
});

test('handler: a device-wide read of an empty store is READ, not failed', async () => {
  const handler = registeredHandlers.get(CHANNELS.V2.OBSERVATIONS_LOAD);
  const out = await handler(MOCK_EVENT, null, null);

  // "The store was read and holds nothing" is the WHOLE contract of this
  // channel on a device that has never pulled, so it is asserted at the
  // boundary and not only in the read model's own unit test.
  assert.equal(out.read, true, 'an empty store was still READ');
  assert.equal(out.accountId, null);
  assert.equal(out.reason, null);
  assert.equal(out.totals.cells, 0);
  assert.equal(out.latestArrival, null);
  assert.deepEqual(out.lanes, []);
  for (const phase of ['snapshots', 'postMetrics', 'comments']) {
    assert.equal(out.phases[phase].cells, 0, `${phase} must report 0, not be absent`);
  }
});

test('handler: accountId is OPTIONAL — omitted and null both read device-wide', async () => {
  const handler = registeredHandlers.get(CHANNELS.V2.OBSERVATIONS_LOAD);
  const omitted = await handler(MOCK_EVENT);
  const explicit = await handler(MOCK_EVENT, null, null);
  assert.equal(omitted.read, true);
  assert.equal(omitted.accountId, null);
  assert.equal(explicit.accountId, null);
});

test('handler: a NON-NULL accountId must still be a real uuid', async () => {
  const handler = registeredHandlers.get(CHANNELS.V2.OBSERVATIONS_LOAD);
  for (const bad of ['', 'not-a-uuid', 42, { id: 1 }]) {
    const out = await handler(MOCK_EVENT, bad, null);
    assert.ok(out && typeof out.error === 'string',
      `${JSON.stringify(bad)} must be refused at the boundary, not read for`);
  }
  // A valid uuid is accepted and scoped.
  const ok = await handler(MOCK_EVENT, ACCOUNT_UUID, null);
  assert.equal(ok.read, true);
  assert.equal(ok.accountId, ACCOUNT_UUID);
});

test('handler: opts are validated — an absurd subjectLimit is refused, not clamped silently', async () => {
  const handler = registeredHandlers.get(CHANNELS.V2.OBSERVATIONS_LOAD);
  for (const bad of [{ subjectLimit: 0 }, { subjectLimit: 5000 }, { subjectLimit: 1.5 }, [], 'x']) {
    const out = await handler(MOCK_EVENT, null, bad);
    assert.ok(out && typeof out.error === 'string',
      `${JSON.stringify(bad)} must be refused at the boundary`);
  }
  const ok = await handler(MOCK_EVENT, null, { subjectLimit: 5 });
  assert.equal(ok.read, true);
});

test('handler: validates the sender — a foreign frame cannot read the evidence store', async () => {
  const handler = registeredHandlers.get(CHANNELS.V2.OBSERVATIONS_LOAD);
  await assert.rejects(
    async () => handler({ senderFrame: { url: 'https://evil.example/', isMainFrame: true } }, null, null),
    /./,
    'validateSender must reject a non-renderer frame',
  );
});

// ===========================================================================
// THE THREE LAYERS TOGETHER
// ===========================================================================

test('lockstep: every observations channel in the contract is mirrored in preload AND handled', () => {
  const contractSrc = fs.readFileSync(path.join(__dirname, '..', 'electron', 'ipc-contract.js'), 'utf8');
  const preloadSrc = fs.readFileSync(path.join(__dirname, '..', 'electron', 'preload.js'), 'utf8');
  const re = /'(v2:observations:[a-z0-9:_-]+)'/gi;

  const declared = new Set();
  let m;
  while ((m = re.exec(contractSrc)) !== null) declared.add(m[1]);
  assert.ok(declared.size >= 1, 'expected at least the OBS-RM read channel');

  for (const ch of declared) {
    assert.ok(preloadSrc.includes(`'${ch}'`), `${ch} is declared but missing from preload.js`);
    assert.ok(registeredHandlers.has(ch), `${ch} is declared but no ipcMain handler answers it`);
  }
});

test('lockstep: the observations READ MODEL is reachable only through this one channel', () => {
  // A second channel returning the same rows would be a second contract to keep
  // honest. There is deliberately one.
  const handlersSrc = fs.readFileSync(path.join(__dirname, '..', 'electron', 'ipc-handlers.js'), 'utf8');
  const hits = handlersSrc.match(/read-models\/observations-read-model/g) || [];
  assert.equal(hits.length, 1, 'exactly one handler may require the observations read model');
});

test('lockstep: the channel is READ-ONLY — no observations WRITE channel exists', () => {
  // OBS-RM's scope is the read side. Sync transport, the outbox and the publish
  // path are owned elsewhere and this unit added no door into any of them.
  const contractSrc = fs.readFileSync(path.join(__dirname, '..', 'electron', 'ipc-contract.js'), 'utf8');
  const channels = contractSrc.match(/'v2:observations:[a-z0-9:_-]+'/gi) || [];
  assert.deepEqual(channels.map((c) => c.replace(/'/g, '')), ["v2:observations:load"],
    'the observations namespace declares exactly one channel, and it reads');
});
