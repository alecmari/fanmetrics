'use strict';

// 1.5.4 item 154-1 — the TWO IPC paths that bypass electron/scraper-runner.js,
// driven through the real registered handlers.
//
//   CHANNELS.CAPTURE.OPEN          — opens a capture BaseWindow directly
//   CHANNELS.V2.POST_DETAIL_REFRESH — calls src/scrapers/post-refresh directly
//
// Neither passes through the runner funnel. The corrected 154-1 contract is
// deliberately asymmetric: CAPTURE.OPEN is the owner-driven For-Artists path
// and works with collection disabled; post-detail refresh remains automated
// scraping and refuses without the test/dev override.
//
// Harness follows tests/runner-call-site-wiring.test.js: stub electron and the
// heavy deps through require.cache, bootstrap a temp SQLite DB, register the
// real handlers into a mock ipcMain, invoke them directly.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'collection-switch-ipc-'));

// Seed a REAL account before anything loads the store: the runner's gate sits
// where the brief pinned it — beside the ToS assertion, after the tombstone and
// account-exists checks — so a nonexistent account would fail earlier with
// "Account not found" and prove nothing about collection.
const ACCOUNT_ID = 'cccccccc-0000-0000-0000-0000000000d1';
fs.writeFileSync(path.join(TEST_BASE, 'accounts.json'), JSON.stringify({
  accounts: [{
    id: ACCOUNT_ID,
    name: 'Gate Fixture',
    platforms: { instagram: { enabled: true, username: 'gate_fixture' } },
  }],
}));

function stubCacheEntry(specifier, exports) {
  try {
    const resolved = require.resolve(specifier);
    require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports };
  } catch (_) { /* optional dep */ }
}

stubCacheEntry('electron-log', {
  info: () => {}, warn: () => {}, error: () => {}, debug: () => {},
});

const registeredHandlers = new Map();
stubCacheEntry('electron', {
  ipcMain: {
    handle: (channel, fn) => registeredHandlers.set(channel, fn),
    on: () => {},
    removeAllListeners: () => {},
  },
  BrowserWindow: { getAllWindows: () => [], fromWebContents: () => null },
  shell: { openExternal: async () => {} },
  app: { getPath: () => TEST_BASE, getVersion: () => '0.0.0', isPackaged: false },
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

// The capture host is the thing the gate must prevent us from reaching. It is
// stubbed as a RECORDER, not silenced: "was openCapture called?" is the whole
// question this file answers, and a stub that returned nothing could not tell
// a blocked call from an allowed one.
const openCaptureCalls = [];
stubCacheEntry('../electron/capture/capture-host', {
  openCapture: (...args) => { openCaptureCalls.push(args); return { ok: true, stubbed: true }; },
  closeCapture: () => ({ ok: true }),
  getCaptureStatus: () => ({ state: 'closed' }),
});

const { bootstrap, closeDatabase } = require('../electron/v2/db/index');
bootstrap(path.join(TEST_BASE, 'collection-switch-ipc.sqlite'));

const { CHANNELS } = require('../electron/ipc-contract');
const { registerIpcHandlers } = require('../electron/ipc-handlers');
const collectionSwitch = require('../electron/collection-switch');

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

function invoke(channel, ...args) {
  const handler = registeredHandlers.get(channel);
  assert.ok(handler, `no handler registered for ${channel}`);
  return handler(MOCK_EVENT, ...args);
}

async function withCollection(value, fn) {
  const prior = Object.prototype.hasOwnProperty.call(process.env, 'SA_ENABLE_COLLECTION')
    ? process.env.SA_ENABLE_COLLECTION
    : undefined;
  if (value === null) delete process.env.SA_ENABLE_COLLECTION;
  else process.env.SA_ENABLE_COLLECTION = value;
  try {
    return await fn();
  } finally {
    if (prior === undefined) delete process.env.SA_ENABLE_COLLECTION;
    else process.env.SA_ENABLE_COLLECTION = prior;
  }
}

// ── CAPTURE.OPEN ─────────────────────────────────────────────────────────────

test('154-1 corrected: capture:open works when automated collection is disabled', async () => {
  await withCollection(null, async () => {
    openCaptureCalls.length = 0;
    const res = await invoke(CHANNELS.CAPTURE.OPEN, ACCOUNT_ID, 'spotify', null);
    assert.ok(!res || !res.error, `expected the capture path to run, got ${JSON.stringify(res)}`);
    assert.equal(openCaptureCalls.length, 1,
      'the owner-driven capture window must not share the automated-scraping gate');
    assert.equal(openCaptureCalls[0][1], 'spotify');
  });
});

test('154-1 corrected: capture:open also works with the test/dev override set', async () => {
  await withCollection('1', async () => {
    openCaptureCalls.length = 0;
    const res = await invoke(CHANNELS.CAPTURE.OPEN, ACCOUNT_ID, 'spotify', null);
    assert.ok(!res || !res.error, `expected the capture path to run, got ${JSON.stringify(res)}`);
    assert.equal(openCaptureCalls.length, 1, 'the gate must not be unconditional');
    assert.equal(openCaptureCalls[0][1], 'spotify');
  });
});

// ── SCRAPE.REFRESH · the runner funnel, surfaced through IPC ────────────────
//
// The gate itself lives in scraper-runner's _runScraperInternal, which every
// scrape entry point funnels through. This drives it through the handler the
// renderer actually calls, so the assertion covers the FULL path: the runner
// throws, ipc-handlers classifies, and the renderer receives the standard
// { success:false, code, plainCause } shape rather than a raw rejection.

test('154-1: scrape:refresh returns the coded failure shape when collection is disabled', async () => {
  await withCollection(null, async () => {
    const res = await invoke(CHANNELS.SCRAPE.REFRESH, ACCOUNT_ID, 'instagram', {});
    assert.ok(res && typeof res === 'object');
    assert.equal(res.success, false);
    assert.equal(res.code, 'COLLECTION_DISABLED');
    assert.equal(res.cancelled, false, 'a refusal is not a cancellation');
    assert.match(String(res.plainCause), /collector Mac/i);
    assert.match(String(res.error), /sweeps run on the team.s collector Mac/i);
  });
});

// ── V2.POST_DETAIL_REFRESH ───────────────────────────────────────────────────

test('154-1: v2:postDetail:refresh returns the coded error when collection is disabled', async () => {
  await withCollection(null, async () => {
    const res = await invoke(CHANNELS.V2.POST_DETAIL_REFRESH, ACCOUNT_ID, 1);
    assert.ok(res && typeof res === 'object');
    assert.equal(res.code, collectionSwitch.COLLECTION_DISABLED);
    assert.equal(res.code, 'COLLECTION_DISABLED');
    assert.match(String(res.error), /sweeps run on the team.s collector Mac/i);
  });
});

test('154-1: v2:postDetail:refresh gets PAST the gate with the override set', async () => {
  await withCollection('1', async () => {
    // No such post in this empty temp DB, so the honest outcome is the
    // handler's own "Post not found" — which is only reachable if the
    // collection gate let the call through. Asserting on WHICH refusal comes
    // back is what distinguishes a placed gate from a blanket one.
    const res = await invoke(CHANNELS.V2.POST_DETAIL_REFRESH, ACCOUNT_ID, 1);
    assert.ok(res && typeof res === 'object');
    assert.notEqual(res.code, 'COLLECTION_DISABLED');
    assert.ok(!/collector Mac/i.test(String(res.error || '')));
  });
});
