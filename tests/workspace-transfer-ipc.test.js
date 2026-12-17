'use strict';

// Verifies that the WORKSPACE_TRANSFER channels are wired end-to-end:
//   - ipc-contract.js exposes the channel constants
//   - ipc-handlers.js registers both handlers
//   - preload.js exposes window.api.workspaceTransfer.{export,import}
//
// Mirrors tests/v2-ipc-wiring.test.js — same stub-electron-via-require-cache
// pattern so we can load the real ipc-handlers.js and preload.js without
// booting Electron.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'workspace-transfer-ipc-'));

function stub(specifier, exports) {
  try {
    const resolved = require.resolve(specifier);
    require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports };
  } catch (_) { /* ignore */ }
}

stub('electron-log', { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} });

const registered = new Map();
const mockIpcMain = {
  handle: (channel, fn) => registered.set(channel, fn),
  on: () => {},
  removeAllListeners: () => {},
};

stub('electron', {
  ipcMain: mockIpcMain,
  BrowserWindow: { getAllWindows: () => [], fromWebContents: () => null },
  shell: { openExternal: async () => {} },
  app: { getPath: () => TEST_BASE, getVersion: () => '0.0.0', isPackaged: false },
  dialog: {
    showOpenDialog: async () => ({ canceled: true }),
    showSaveDialog: async () => ({ canceled: true }),
    showMessageBox: async () => ({ response: 0 }),
  },
  contextBridge: { exposeInMainWorld: () => {} },
  ipcRenderer: { invoke: () => Promise.resolve(), on: () => {}, removeListener: () => {}, removeAllListeners: () => {} },
});

stub('../electron/store', {
  loadSettings: () => ({}), loadAccounts: () => ({ accounts: [], revision: 0 }),
  loadLatestData: () => ({}), loadHistory: () => [], getPostsByDate: () => ({ days: {} }),
  loadPostIndex: () => ({ posts: {} }), getBasePlatform: (p) => p,
  peekCorruptWarnings: () => [], drainCorruptWarnings: () => [], acknowledgeCorruptFile: () => {},
});
stub('../electron/scraper-runner', {
  runScraper: async () => {}, runAllScrapers: async () => {}, runAllAccounts: async () => {},
  runScheduledScrapes: async () => {}, cancelAllScrapes: () => {}, cancelScrapesForAccount: () => {},
  ALLOWED_PLATFORMS: [],
});
stub('../electron/usage-tracker', {
  logScrapeRun: () => {}, fetchApifyUsage: async () => ({}), getYouTubeQuotaEstimate: () => 0,
  estimateMonthlyCost: () => ({}), getFullUsageReport: () => ({}), loadUsageLog: () => [],
  COST_ESTIMATES: {},
});
stub('../electron/v2/ingest/scrape-runs-mirror', {
  mirrorInsertRun: () => {}, mirrorFinishRun: () => {}, mirrorInsertRawResult: () => {},
  RUN_TYPE: { scrape: 'scrape', history: 'history', comment: 'comment' },
  STATUS: { running: 'running', success: 'success', failed: 'failed' },
});

const { bootstrap, closeDatabase } = require('../electron/v2/db/index');
bootstrap(path.join(TEST_BASE, 'wt-ipc-test.sqlite'));

const { CHANNELS } = require('../electron/ipc-contract');
const { registerIpcHandlers } = require('../electron/ipc-handlers');
registerIpcHandlers();

// registerIpcHandlers pins the expected renderer URL to the real index.html
// path of this repo — replicate it exactly for the mock senderFrame below so
// validateSender(event) doesn't reject our fake events.
const EXPECTED_RENDERER_URL = new URL(
  'file://' + path.join(__dirname, '..', 'renderer', 'index.html').replace(/\\/g, '/'),
).href;
const MOCK_EVENT = { senderFrame: { url: EXPECTED_RENDERER_URL, isMainFrame: true }, sender: {} };

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  fs.rmSync(TEST_BASE, { recursive: true, force: true });
});

test('CHANNELS.WORKSPACE_TRANSFER contains EXPORT and IMPORT', () => {
  assert.equal(CHANNELS.WORKSPACE_TRANSFER.EXPORT, 'workspaceTransfer:export');
  assert.equal(CHANNELS.WORKSPACE_TRANSFER.IMPORT, 'workspaceTransfer:import');
});

test('registerIpcHandlers wires both WORKSPACE_TRANSFER channels', () => {
  assert.ok(registered.has(CHANNELS.WORKSPACE_TRANSFER.EXPORT), 'export handler not registered');
  assert.ok(registered.has(CHANNELS.WORKSPACE_TRANSFER.IMPORT), 'import handler not registered');
});

test('export handler cancels cleanly when user closes the save dialog', async () => {
  const handler = registered.get(CHANNELS.WORKSPACE_TRANSFER.EXPORT);
  const result = await handler(MOCK_EVENT);
  assert.deepEqual(result, { ok: false, canceled: true });
});

test('import handler cancels cleanly when user closes the open dialog', async () => {
  const handler = registered.get(CHANNELS.WORKSPACE_TRANSFER.IMPORT);
  const result = await handler(MOCK_EVENT);
  assert.deepEqual(result, { ok: false, canceled: true });
});

test('preload exposes window.api.workspaceTransfer.{export,import}', () => {
  const electronEntry = require.cache[require.resolve('electron')];
  let captured = null;
  const original = electronEntry.exports.contextBridge.exposeInMainWorld;
  electronEntry.exports.contextBridge.exposeInMainWorld = (name, api) => { if (name === 'api') captured = api; };
  delete require.cache[require.resolve('../electron/preload')];
  require('../electron/preload');
  electronEntry.exports.contextBridge.exposeInMainWorld = original;

  assert.ok(captured, 'preload never called exposeInMainWorld("api", …)');
  assert.ok(captured.workspaceTransfer, 'window.api.workspaceTransfer is missing');
  assert.equal(typeof captured.workspaceTransfer.export, 'function');
  assert.equal(typeof captured.workspaceTransfer.import, 'function');
});

test('preload workspaceTransfer wrappers invoke the exact channel strings', () => {
  const electronEntry = require.cache[require.resolve('electron')];
  const invokedWith = [];
  electronEntry.exports.ipcRenderer.invoke = (...args) => { invokedWith.push(args); return Promise.resolve(null); };
  let captured = null;
  const original = electronEntry.exports.contextBridge.exposeInMainWorld;
  electronEntry.exports.contextBridge.exposeInMainWorld = (name, api) => { if (name === 'api') captured = api; };
  delete require.cache[require.resolve('../electron/preload')];
  require('../electron/preload');
  electronEntry.exports.contextBridge.exposeInMainWorld = original;

  captured.workspaceTransfer.export();
  assert.deepEqual(invokedWith.at(-1), [CHANNELS.WORKSPACE_TRANSFER.EXPORT]);
  captured.workspaceTransfer.import();
  assert.deepEqual(invokedWith.at(-1), [CHANNELS.WORKSPACE_TRANSFER.IMPORT]);
});
