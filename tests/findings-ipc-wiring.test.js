'use strict';

// ---------------------------------------------------------------------------
// U7 — `v2:findings:load` across the three layers, IN LOCKSTEP.
//
// electron/ipc-contract.js → electron/preload.js → electron/ipc-handlers.js.
// A channel that exists in two of the three is worse than a channel that exists
// in none: the renderer calls `ipcRenderer.invoke(undefined)` and Electron 41
// reports it as "conversion failure from undefined" rather than as a missing
// handler (see tests/preload-channels-mirror.test.js's header for the full
// account of that failure mode).
//
// ===========================================================================
// THE API SHAPE IS DERIVED FROM THE PRELOAD ITSELF, NOT RETYPED HERE
// ===========================================================================
// `electron/preload.js` requires only 'electron', so this file stubs that one
// module, LOADS THE REAL PRELOAD, captures the object it hands to
// `contextBridge.exposeInMainWorld('api', …)`, and walks it. Everything this
// file asserts about `window.api.v2.findings` is therefore read off the object
// the renderer will actually receive:
//
//   · that the method exists and is callable (a missing one is `undefined` at
//     runtime and passes every static check);
//   · that invoking it reaches `ipcRenderer.invoke` with the channel string the
//     CONTRACT declares — not a string this test typed out, which would pin the
//     bug rather than the wiring;
//   · that the handler registered on `ipcMain` under that same contract
//     constant answers with the read model's shape.
//
// The renderer's own call site (`adapters/findings-adapter.js` →
// `api.v2.findings.load`) is covered by tests/renderer-window-api-mirror.test.js,
// which walks every `window.api.*` path in renderer/social/**.
// ---------------------------------------------------------------------------

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'findings-ipc-wiring-'));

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

// Every `ipcRenderer.invoke` the preload's methods make, recorded.
const invocations = [];
// The object the preload hands to the contextBridge.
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
bootstrap(path.join(TEST_BASE, 'findings-ipc-wiring.sqlite'));

const { CHANNELS } = require('../electron/ipc-contract');
const { registerIpcHandlers } = require('../electron/ipc-handlers');
registerIpcHandlers();

// THE REAL PRELOAD. Loaded last so its `ipcRenderer.invoke` recorder is armed.
require('../electron/preload');

const RENDERER_URL = new URL(
  'file://' + path.join(__dirname, '..', 'renderer', 'index.html').replace(/\\/g, '/'),
).href;
const MOCK_EVENT = Object.freeze({ senderFrame: { url: RENDERER_URL, isMainFrame: true } });

// A REAL uuid — `validateAccountId` refuses anything else, which is itself
// pinned below.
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

test('contract: V2.FINDINGS_LOAD is declared as v2:findings:load', () => {
  assert.equal(CHANNELS.V2.FINDINGS_LOAD, 'v2:findings:load');
});

// ===========================================================================
// LAYER 2 · THE PRELOAD — the api shape is READ OFF the exposed object
// ===========================================================================

test('preload: exposed an api object at all (the walk below is only as good as this)', () => {
  assert.ok(exposedApi && typeof exposedApi === 'object', 'preload did not expose an api object');
  assert.ok(at(exposedApi, 'v2'), 'the v2 namespace is missing from the exposed api');
});

test('preload: window.api.v2.findings.load exists and is callable', () => {
  const fn = at(exposedApi, 'v2.findings.load');
  assert.equal(typeof fn, 'function',
    'window.api.v2.findings.load must be a function — a missing one is `undefined` at runtime '
    + 'and blows up only when that code path executes in production');
  assert.equal(fn.length, 1, 'the read takes exactly (accountId) — there is nothing to scope by');
});

test('preload: calling it invokes THE CONTRACT\'S channel, with the accountId passed through', async () => {
  invocations.length = 0;
  await at(exposedApi, 'v2.findings.load')(ACCOUNT_UUID);
  assert.equal(invocations.length, 1, 'exactly one invoke per call');
  // Compared against the CONTRACT constant, never against a string retyped in
  // this file — a literal here would pin the drift instead of catching it.
  assert.equal(invocations[0].channel, CHANNELS.V2.FINDINGS_LOAD);
  assert.deepEqual(invocations[0].args, [ACCOUNT_UUID]);
});

test('preload: the channel string is in the preload\'s own C table, not inlined at the call site', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'preload.js'), 'utf8');
  assert.match(src, /FINDINGS_LOAD:\s*'v2:findings:load'/, 'the C table must mirror the contract');
  assert.match(src, /ipcRenderer\.invoke\(C\.V2\.FINDINGS_LOAD/, 'the method reads the table, not a literal');
});

// ===========================================================================
// LAYER 3 · THE HANDLER
// ===========================================================================

test('handler: v2:findings:load is registered on ipcMain', () => {
  assert.ok(registeredHandlers.has(CHANNELS.V2.FINDINGS_LOAD),
    'the contract declares the channel but no handler answers it');
});

test('handler: answers with the read model\'s shape for an account with no roster', async () => {
  const handler = registeredHandlers.get(CHANNELS.V2.FINDINGS_LOAD);
  const out = await handler(MOCK_EVENT, ACCOUNT_UUID);

  // An account with nothing published was still READ. That distinction is the
  // whole contract of this channel, so it is asserted at the boundary and not
  // only in the read model's own unit test.
  assert.equal(out.read, true);
  assert.equal(out.accountId, ACCOUNT_UUID);
  assert.equal(out.generation, null, 'nothing live is null, never 0');
  assert.equal(out.findingsRoot, null);
  assert.deepEqual(out.findings, []);
  assert.deepEqual(out.counts, { notify: 0, badge: 0, log: 0, undecided: 0 });
});

test('handler: validates the accountId — a non-uuid is refused, not read for', async () => {
  const handler = registeredHandlers.get(CHANNELS.V2.FINDINGS_LOAD);
  for (const bad of ['', 'not-a-uuid', null, undefined, 42, { id: 1 }]) {
    await assert.rejects(
      async () => handler(MOCK_EVENT, bad),
      /Invalid account ID/,
      `${JSON.stringify(bad)} must be refused at the boundary`,
    );
  }
});

test('handler: validates the sender — a foreign frame cannot read a roster', async () => {
  const handler = registeredHandlers.get(CHANNELS.V2.FINDINGS_LOAD);
  await assert.rejects(
    async () => handler({ senderFrame: { url: 'https://evil.example/', isMainFrame: true } }, ACCOUNT_UUID),
    /./,
    'validateSender must reject a non-renderer frame',
  );
});

// ===========================================================================
// THE THREE LAYERS TOGETHER
// ===========================================================================

test('lockstep: every findings channel in the contract is mirrored in preload AND handled', () => {
  const contractSrc = fs.readFileSync(path.join(__dirname, '..', 'electron', 'ipc-contract.js'), 'utf8');
  const preloadSrc = fs.readFileSync(path.join(__dirname, '..', 'electron', 'preload.js'), 'utf8');
  const re = /'(v2:findings:[a-z0-9:_-]+)'/gi;

  const declared = new Set();
  let m;
  while ((m = re.exec(contractSrc)) !== null) declared.add(m[1]);
  assert.ok(declared.size >= 1, 'expected at least the U7 read channel');

  for (const ch of declared) {
    assert.ok(preloadSrc.includes(`'${ch}'`), `${ch} is declared but missing from preload.js`);
    assert.ok(registeredHandlers.has(ch), `${ch} is declared but no ipcMain handler answers it`);
  }
});

test('lockstep: the findings READ MODEL is reachable only through this one channel', () => {
  // A second channel returning the same rows would be a second contract to keep
  // honest. There is deliberately one.
  const handlersSrc = fs.readFileSync(path.join(__dirname, '..', 'electron', 'ipc-handlers.js'), 'utf8');
  const hits = handlersSrc.match(/read-models\/findings-read-model/g) || [];
  assert.equal(hits.length, 1, 'exactly one handler may require the findings read model');
});
