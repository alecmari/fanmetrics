'use strict';

// ---------------------------------------------------------------------------
// ONB-12 — the two Stage 2A JSON→SQLite backfill IPC surfaces across all
// three layers, IN LOCKSTEP:
//
//   V2.IMPORT_BOOTSTRAP_STATUS ('v2:import:bootstrapStatus') — synchronous
//     read of bootstrap-import.js's in-memory status, for a renderer that
//     boots (or re-focuses) mid-backfill before any push has arrived.
//   IMPORT.BOOTSTRAP_UPDATE ('import:bootstrap:update') — main → renderer
//     push, fired once on backfill start and once on finish.
//
// Mirrors the shape of tests/findings-ipc-wiring.test.js: the preload is
// LOADED FOR REAL and its exposed api object is walked, so what's asserted
// here is what the renderer will actually receive — not a re-typed guess.
// ---------------------------------------------------------------------------

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'import-bootstrap-ipc-wiring-'));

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
bootstrap(path.join(TEST_BASE, 'import-bootstrap-ipc-wiring.sqlite'));

const { CHANNELS } = require('../electron/ipc-contract');
const { registerIpcHandlers } = require('../electron/ipc-handlers');
registerIpcHandlers();

// THE REAL PRELOAD. Loaded last so its `ipcRenderer.invoke` recorder is armed.
require('../electron/preload');

const RENDERER_URL = new URL(
  'file://' + path.join(__dirname, '..', 'renderer', 'index.html').replace(/\\/g, '/'),
).href;
const MOCK_EVENT = Object.freeze({ senderFrame: { url: RENDERER_URL, isMainFrame: true } });

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

function at(obj, dotted) {
  return dotted.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
}

// ===========================================================================
// LAYER 1 · THE CONTRACT
// ===========================================================================

test('contract: V2.IMPORT_BOOTSTRAP_STATUS is declared as v2:import:bootstrapStatus', () => {
  assert.equal(CHANNELS.V2.IMPORT_BOOTSTRAP_STATUS, 'v2:import:bootstrapStatus');
});

test('contract: IMPORT.BOOTSTRAP_UPDATE is declared as import:bootstrap:update', () => {
  assert.equal(CHANNELS.IMPORT.BOOTSTRAP_UPDATE, 'import:bootstrap:update');
});

// ===========================================================================
// LAYER 2 · THE PRELOAD
// ===========================================================================

test('preload: window.api.v2.import.bootstrapStatus exists and is callable', () => {
  const fn = at(exposedApi, 'v2.import.bootstrapStatus');
  assert.equal(typeof fn, 'function', 'window.api.v2.import.bootstrapStatus must be a function');
});

test('preload: calling it invokes the contract channel with no args', async () => {
  invocations.length = 0;
  await at(exposedApi, 'v2.import.bootstrapStatus')();
  assert.equal(invocations.length, 1, 'exactly one invoke per call');
  assert.equal(invocations[0].channel, CHANNELS.V2.IMPORT_BOOTSTRAP_STATUS);
  assert.deepEqual(invocations[0].args, [], 'the read is workspace-wide — no accountId to pass');
});

test('preload: window.api.importBootstrap.onUpdate exists and subscribes to the push channel', () => {
  const fn = at(exposedApi, 'importBootstrap.onUpdate');
  assert.equal(typeof fn, 'function', 'window.api.importBootstrap.onUpdate must be a function');
});

test('preload: the channel strings are in the preload\'s own C table, not inlined at the call site', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'preload.js'), 'utf8');
  assert.match(src, /IMPORT_BOOTSTRAP_STATUS:\s*'v2:import:bootstrapStatus'/);
  assert.match(src, /BOOTSTRAP_UPDATE:\s*'import:bootstrap:update'/);
  assert.match(src, /ipcRenderer\.invoke\(C\.V2\.IMPORT_BOOTSTRAP_STATUS\)/);
  assert.match(src, /_subscribe\(C\.IMPORT\.BOOTSTRAP_UPDATE, cb\)/);
});

// ===========================================================================
// LAYER 3 · THE HANDLER
// ===========================================================================

test('handler: v2:import:bootstrapStatus is registered on ipcMain', () => {
  assert.ok(registeredHandlers.has(CHANNELS.V2.IMPORT_BOOTSTRAP_STATUS),
    'the contract declares the channel but no handler answers it');
});

test('handler: answers with bootstrap-import.js\'s own getBootstrapStatus() shape', async () => {
  const bootstrapImport = require('../electron/v2/import/bootstrap-import');
  const handler = registeredHandlers.get(CHANNELS.V2.IMPORT_BOOTSTRAP_STATUS);
  const out = await handler(MOCK_EVENT);
  assert.deepEqual(out, bootstrapImport.getBootstrapStatus());
  assert.equal(typeof out.running, 'boolean');
});

test('handler: validates the sender — a foreign frame cannot read backfill status', async () => {
  const handler = registeredHandlers.get(CHANNELS.V2.IMPORT_BOOTSTRAP_STATUS);
  await assert.rejects(
    async () => handler({ senderFrame: { url: 'https://evil.example/', isMainFrame: true } }),
    /./,
    'validateSender must reject a non-renderer frame',
  );
});

// ===========================================================================
// IMPORT.BOOTSTRAP_UPDATE is push-only — no ipcMain.handle by design. Pinned
// in tests/ipc-contract-handler-coverage.test.js's PUSH_ONLY_CHANNELS list.
// ===========================================================================

test('push-only: import:bootstrap:update has no ipcMain.handle registered', () => {
  assert.equal(registeredHandlers.has(CHANNELS.IMPORT.BOOTSTRAP_UPDATE), false,
    'this is a main -> renderer push; a handler here would mean it was wired as a request/response channel by mistake');
});

// ===========================================================================
// THE THREE LAYERS TOGETHER
// ===========================================================================

test('lockstep: v2:import:bootstrapStatus is declared, mirrored in preload, and handled', () => {
  const contractSrc = fs.readFileSync(path.join(__dirname, '..', 'electron', 'ipc-contract.js'), 'utf8');
  const preloadSrc = fs.readFileSync(path.join(__dirname, '..', 'electron', 'preload.js'), 'utf8');
  assert.ok(contractSrc.includes(`'${CHANNELS.V2.IMPORT_BOOTSTRAP_STATUS}'`));
  assert.ok(preloadSrc.includes(`'${CHANNELS.V2.IMPORT_BOOTSTRAP_STATUS}'`));
  assert.ok(registeredHandlers.has(CHANNELS.V2.IMPORT_BOOTSTRAP_STATUS));
});

test('lockstep: import:bootstrap:update is declared and mirrored in preload', () => {
  const contractSrc = fs.readFileSync(path.join(__dirname, '..', 'electron', 'ipc-contract.js'), 'utf8');
  const preloadSrc = fs.readFileSync(path.join(__dirname, '..', 'electron', 'preload.js'), 'utf8');
  assert.ok(contractSrc.includes(`'${CHANNELS.IMPORT.BOOTSTRAP_UPDATE}'`));
  assert.ok(preloadSrc.includes(`'${CHANNELS.IMPORT.BOOTSTRAP_UPDATE}'`));
});
