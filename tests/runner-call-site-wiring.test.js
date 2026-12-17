'use strict';

// U5 — runner decoupling: the IPC call sites must INJECT a working sink.
//
// electron/ipc-handlers.js owns the two renderer-reachable runner call sites:
//
//   CHANNELS.SCRAPE.REFRESH  -> runScraper(accountId, platform, <sink>, { maxPosts })
//   CHANNELS.SCRAPE.RUN_ALL  -> runAllScrapers(accountId, <sink>)
//
// After the decoupling those handlers must build the sink from the sender's
// own BrowserWindow with makeWindowEmitter(win). This file drives the real
// registered handlers with a mock ipcMain and asserts, on the arguments the
// runner actually received, that:
//
//   (a) the third argument is a FUNCTION, not a window and not null — dropping
//       the sink at either call site turns these assertions red, which is the
//       whole point: a missing sink is silent event loss in production;
//   (b) invoking that function reaches the sender window's webContents.send
//       with the channel and payload untouched;
//   (c) the destroyed-window guard rides along inside the sink.
//
// Harness follows tests/w2-rounded-confirm.test.js: stub electron + heavy deps
// through require.cache, bootstrap a temp SQLite DB, register the real
// handlers into a mock ipcMain, then invoke them directly.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'runner-call-site-wiring-'));

function stubCacheEntry(specifier, exports) {
  try {
    const resolved = require.resolve(specifier);
    require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports };
  } catch (_) { /* optional dep */ }
}

stubCacheEntry('electron-log', {
  info: () => {}, warn: () => {}, error: () => {}, debug: () => {},
});

// ---------------------------------------------------------------------------
// The sender window. `BrowserWindow.fromWebContents(event.sender)` resolves to
// whichever window the current test installs here.
// ---------------------------------------------------------------------------
let CURRENT_WINDOW = null;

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

const registeredHandlers = new Map();
const mockIpcMain = {
  handle: (channel, fn) => registeredHandlers.set(channel, fn),
  on: () => {},
  removeAllListeners: () => {},
};

stubCacheEntry('electron', {
  ipcMain: mockIpcMain,
  BrowserWindow: {
    getAllWindows: () => [],
    fromWebContents: () => CURRENT_WINDOW,
  },
  shell: { openExternal: async () => {} },
  app: {
    getPath: () => TEST_BASE,
    getVersion: () => '0.0.0',
    isPackaged: false,
  },
  dialog: {
    showOpenDialog: async () => ({ canceled: true }),
    showSaveDialog: async () => ({ canceled: true }),
  },
  contextBridge: { exposeInMainWorld: () => {} },
  ipcRenderer: {
    invoke: () => Promise.resolve(), on: () => {},
    removeListener: () => {}, removeAllListeners: () => {},
  },
});

stubCacheEntry('../electron/usage-tracker', {
  logScrapeRun: () => {}, fetchApifyUsage: async () => ({}),
  getYouTubeQuotaEstimate: () => 0, estimateMonthlyCost: () => ({}),
  getFullUsageReport: () => ({}), loadUsageLog: () => [],
  COST_ESTIMATES: {},
});

stubCacheEntry('../electron/v2/ingest/scrape-runs-mirror', {
  mirrorInsertRun: () => {}, mirrorFinishRun: () => {}, mirrorInsertRawResult: () => {},
  RUN_TYPE: { dashboard: 'dashboard', comments: 'comments', scheduled: 'scheduled', bulk: 'bulk' },
  STATUS: { running: 'running', success: 'success', failed: 'failed', cancelled: 'cancelled' },
});

// ---------------------------------------------------------------------------
// Load the REAL scraper-runner (we need its real makeWindowEmitter — stubbing
// the factory would make this test prove nothing), then swap only the two
// entry points for recorders. ipc-handlers destructures these at load time, so
// the patch has to happen BEFORE it is required.
// ---------------------------------------------------------------------------
const runnerModule = require('../electron/scraper-runner');
const runnerCalls = [];

// ipc-handlers destructures the runner exports at LOAD time, so the recorder
// has to be installed before it is required and stays installed for the whole
// file. Per-test behaviour is swapped through this indirection instead.
let runScraperImpl = async () => ({ ok: true, via: 'runScraper' });

runnerModule.runScraper = async (...args) => {
  runnerCalls.push({ fn: 'runScraper', args });
  return runScraperImpl(...args);
};
runnerModule.runAllScrapers = async (...args) => {
  runnerCalls.push({ fn: 'runAllScrapers', args });
  return { results: {}, errors: {}, cancelled: false, status: 'success', runId: 'run_x' };
};

// ---------------------------------------------------------------------------
// Real DB + real handlers.
// ---------------------------------------------------------------------------
const { bootstrap, closeDatabase } = require('../electron/v2/db/index');
bootstrap(path.join(TEST_BASE, 'runner-call-site-wiring.sqlite'));

const { CHANNELS } = require('../electron/ipc-contract');
const { registerIpcHandlers } = require('../electron/ipc-handlers');

registerIpcHandlers();

const RENDERER_URL = new URL(
  'file://' + path.join(__dirname, '..', 'renderer', 'index.html').replace(/\\/g, '/'),
).href;
const MOCK_EVENT = Object.freeze({
  senderFrame: { url: RENDERER_URL, isMainFrame: true },
  sender: { id: 1 },
});

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const ACCOUNT_ID = 'cccccccc-0000-0000-0000-0000000000c1';

function invoke(channel, ...args) {
  const handler = registeredHandlers.get(channel);
  assert.ok(handler, `no handler registered for ${channel}`);
  return handler(MOCK_EVENT, ...args);
}

function lastCall(fn) {
  for (let i = runnerCalls.length - 1; i >= 0; i--) {
    if (runnerCalls[i].fn === fn) return runnerCalls[i];
  }
  return null;
}

// ---------------------------------------------------------------------------

test('SCRAPE.REFRESH injects a callable sink, not the window and not null', async () => {
  runnerCalls.length = 0;
  const win = fakeWindow();
  CURRENT_WINDOW = win;

  await invoke(CHANNELS.SCRAPE.REFRESH, ACCOUNT_ID, 'instagram', { maxPosts: 7 });

  const call = lastCall('runScraper');
  assert.ok(call, 'the handler must reach runScraper');
  assert.equal(call.args[0], ACCOUNT_ID);
  assert.equal(call.args[1], 'instagram');

  const sink = call.args[2];
  assert.equal(typeof sink, 'function', 'the runner must receive an emit(channel, payload) sink');
  assert.notEqual(sink, win, 'the raw window must no longer cross the runner boundary');

  // The sink is real: driving it reaches the sender window untouched.
  const payload = { accountId: ACCOUNT_ID, platform: 'instagram', message: 'x', runId: 'run_1' };
  sink('scrape:progress', payload);
  assert.deepEqual(win.sent, [{ channel: 'scrape:progress', payload }]);
  assert.equal(win.sent[0].payload, payload, 'payload identity is preserved end to end');

  // maxPosts still clamps exactly as before.
  assert.deepEqual(call.args[3], { maxPosts: 7 });
});

test('SCRAPE.RUN_ALL injects a callable sink, not the window and not null', async () => {
  runnerCalls.length = 0;
  const win = fakeWindow();
  CURRENT_WINDOW = win;

  await invoke(CHANNELS.SCRAPE.RUN_ALL, ACCOUNT_ID);

  const call = lastCall('runAllScrapers');
  assert.ok(call, 'the handler must reach runAllScrapers');
  assert.equal(call.args[0], ACCOUNT_ID);

  const sink = call.args[1];
  assert.equal(typeof sink, 'function', 'the runner must receive an emit(channel, payload) sink');
  assert.notEqual(sink, win, 'the raw window must no longer cross the runner boundary');

  sink('scrape:progress', { message: 'bulk' });
  assert.equal(win.sent.length, 1);
  assert.equal(win.sent[0].channel, 'scrape:progress');
});

test('the injected sink carries the destroyed-window guard with it', async () => {
  runnerCalls.length = 0;
  const win = fakeWindow();
  CURRENT_WINDOW = win;

  await invoke(CHANNELS.SCRAPE.REFRESH, ACCOUNT_ID, 'tiktok', { maxPosts: 5 });
  const sink = lastCall('runScraper').args[2];

  sink('scrape:progress', { n: 1 });
  assert.equal(win.sent.length, 1);

  win.destroy();
  sink('scrape:progress', { n: 2 });
  assert.equal(win.sent.length, 1, 'a destroyed sender window must stop receiving');
});

test('no sender window (background invocation) degrades to a null sink, not a crash', async () => {
  runnerCalls.length = 0;
  CURRENT_WINDOW = null;

  const out = await invoke(CHANNELS.SCRAPE.REFRESH, ACCOUNT_ID, 'bluesky', { maxPosts: 5 });
  assert.deepEqual(out, { ok: true, via: 'runScraper' });

  const call = lastCall('runScraper');
  assert.equal(call.args[2], null, 'with no window there is no sink — the runner no-ops it');
});

test('a rejecting runner still returns the classified refresh shape (sink change did not alter the contract)', async () => {
  runnerCalls.length = 0;
  CURRENT_WINDOW = fakeWindow();
  const saved = runScraperImpl;
  runScraperImpl = async () => {
    throw Object.assign(new Error('scrape blew up'), { code: 'BOOM' });
  };
  try {
    const out = await invoke(CHANNELS.SCRAPE.REFRESH, ACCOUNT_ID, 'instagram', { maxPosts: 5 });
    assert.equal(out.success, false);
    assert.equal(out.cancelled, false);
    assert.equal(out.error, 'scrape blew up');
    assert.equal(typeof out.code, 'string');
    // The sink was still injected on the failing path.
    assert.equal(typeof lastCall('runScraper').args[2], 'function');
  } finally {
    runScraperImpl = saved;
  }
});
