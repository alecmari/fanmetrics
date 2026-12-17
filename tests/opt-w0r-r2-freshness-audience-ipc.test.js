'use strict';

// tests/opt-w0r-r2-freshness-audience-ipc.test.js — optimize-16 wave 0 repair
// round (w0r), unit r2-freshness (2026-09-25).
//
// VERIFIER BLOCKER: the per-kind "last arrived" note never ran in the live
// app. connections-adapter.js required a top-level `platforms` on the
// v2.audience.load response, but the real handler (electron/ipc-handlers.js,
// CHANNELS.V2.AUDIENCE_LOAD) answers `{ demographics: {available, platforms},
// geo: {available, platforms} }`. The builder's test stubbed the wrong shape,
// so it passed while every artist was skipped.
//
// THIS TEST NEVER STUBS THE AUDIENCE SHAPE. It registers the REAL IPC handlers
// on a mock ipcMain over a temp SQLite DB (the tests/attribution-ipc-wiring
// pattern), seeds audience rows with the clone DB's real dates, and wires the
// REAL registered AUDIENCE_LOAD handler in as window.api.v2.audience.load.
//
// Real dates (sqlite3 -readonly scratchpad/profile/fanmetrics.sqlite):
//   audience_demographics, apple, age+gender:
//     Elias Thorne  8 windows 2026-06-10 … 2026-08-04 (latest 2026-08-04)
//     Delia Marsh 3 windows 2026-07-04, 07-11, 07-18 (latest 2026-07-18)
//   audience_geo, apple, country+city: latest 2026-09-19 (both artists)
//   connection_freshness apple heartbeat: 2026-09-21 (both), status fresh.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'w0r-r2-freshness-aud-'));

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

stubCacheEntry('electron', {
  ipcMain: mockIpcMain,
  BrowserWindow: { getAllWindows: () => [], fromWebContents: () => null },
  shell: { openExternal: async () => {} },
  app: { getPath: () => TEST_BASE, getVersion: () => '0.0.0', isPackaged: false },
  dialog: { showOpenDialog: async () => ({ canceled: true }), showSaveDialog: async () => ({ canceled: true }) },
  contextBridge: { exposeInMainWorld: () => {} },
  ipcRenderer: { invoke: () => Promise.resolve(), on: () => {}, removeListener: () => {}, removeAllListeners: () => {} },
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
bootstrap(path.join(TEST_BASE, 'r2-freshness-audience.sqlite'));

const { CHANNELS } = require('../electron/ipc-contract');
const { registerIpcHandlers } = require('../electron/ipc-handlers');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const { upsertAudienceDemographic, upsertAudienceGeo } = require('../electron/v2/write-models/audience');

registerIpcHandlers();

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const RENDERER_URL = new URL(
  'file://' + path.join(__dirname, '..', 'renderer', 'index.html').replace(/\\/g, '/'),
).href;
const MOCK_EVENT = Object.freeze({ senderFrame: { url: RENDERER_URL, isMainFrame: true } });

const MAX = { id: 'a622d8bb-ad69-45db-a80e-7bb7b7547ce7', name: 'Elias Thorne' };
const DELIA = { id: '5e92973e-6893-41d2-92bf-581659f7343e', name: 'Delia Marsh' };

const MAX_APPLE_DEMO = ['2026-06-10', '2026-07-04', '2026-07-11', '2026-07-13', '2026-07-18', '2026-07-25', '2026-07-31', '2026-08-04'];
const DELIA_APPLE_DEMO = ['2026-07-04', '2026-07-11', '2026-07-18'];
const APPLE_GEO = ['2026-09-12', '2026-09-19'];

function seed() {
  upsertAccount({ id: MAX.id, name: MAX.name });
  upsertAccount({ id: DELIA.id, name: DELIA.name });
  const demo = (acct, dates) => {
    for (const d of dates) {
      const capturedAt = d + 'T12:00:00.000Z';
      upsertAudienceDemographic({ accountId: acct, platformKey: 'apple', capturedAt, dimension: 'age', bucket: '25-34', pct: 30, listeners: null, source: 'extension' });
      upsertAudienceDemographic({ accountId: acct, platformKey: 'apple', capturedAt, dimension: 'gender', bucket: 'female', pct: 40, listeners: null, source: 'extension' });
    }
  };
  demo(MAX.id, MAX_APPLE_DEMO);
  demo(DELIA.id, DELIA_APPLE_DEMO);
  for (const acct of [MAX.id, DELIA.id]) {
    for (const d of APPLE_GEO) {
      const capturedAt = d + 'T12:00:00.000Z';
      upsertAudienceGeo({ accountId: acct, platformKey: 'apple', capturedAt, scope: 'country', code: 'US', name: 'United States', listeners: 100, source: 'extension' });
      upsertAudienceGeo({ accountId: acct, platformKey: 'apple', capturedAt, scope: 'city', name: 'Kansas City', listeners: 10, source: 'extension' });
    }
  }
}
seed();

const GRADED_AT = Date.UTC(2026, 8, 25, 12, 0, 0);

function stubWindow(audienceLoad) {
  const fresh = (acct, name, iso) => ({
    accountId: acct, platformKey: 'apple', artistName: name, status: 'fresh',
    lastSyncedAt: Date.parse(iso), rowCount: 5, captureOutcome: 'ok', lane: 'streaming',
  });
  return {
    api: {
      team: { coordLoad: async () => ({ freshness: [
        fresh(MAX.id, MAX.name, '2026-09-21T18:25:27.564Z'),
        fresh(DELIA.id, DELIA.name, '2026-09-21T18:31:01.569Z'),
      ], generatedAt: GRADED_AT }) },
      accounts: { list: async () => ({ accounts: [{ id: MAX.id, name: MAX.name }, { id: DELIA.id, name: DELIA.name }] }) },
      activity: { load: async () => ({ runs: [] }) },
      v2: {
        coverage: { load: async () => ({ accounts: [
          { accountId: MAX.id, name: MAX.name, platforms: [{ platformKey: 'apple', lastSnapshotDate: '2026-09-19' }] },
          { accountId: DELIA.id, name: DELIA.name, platforms: [{ platformKey: 'apple', lastSnapshotDate: '2026-09-19' }] },
        ] }) },
        workspace: { load: async () => ({ artists: [{ id: MAX.id, name: MAX.name }, { id: DELIA.id, name: DELIA.name }] }) },
        health: { load: async () => null },
        personas: { list: async () => ({ personas: [] }) },
        audience: { load: audienceLoad },
      },
    },
  };
}

test('r2-freshness: the REAL AUDIENCE_LOAD handler answers { demographics, geo } with no top-level platforms', async () => {
  const handler = registeredHandlers.get(CHANNELS.V2.AUDIENCE_LOAD);
  assert.equal(typeof handler, 'function', 'V2.AUDIENCE_LOAD is registered');
  const res = await handler(MOCK_EVENT, MAX.id, { includeWindows: true });
  assert.deepEqual(Object.keys(res).sort(), ['demographics', 'geo']);
  assert.equal(Array.isArray(res.platforms), false, 'no top-level platforms — the shape the first build read');
  assert.equal(res.demographics.platforms[0].platformKey, 'apple');
  assert.equal(res.demographics.platforms[0].windows.length, MAX_APPLE_DEMO.length);
});

test('r2-freshness: through the REAL handler, Apple names age & gender last arrived Aug 4 (Elias) / Jul 18 (Delia)', async () => {
  const handler = registeredHandlers.get(CHANNELS.V2.AUDIENCE_LOAD);
  const calls = [];
  const had = Object.prototype.hasOwnProperty.call(globalThis, 'window');
  const prev = globalThis.window;
  globalThis.window = stubWindow(async (accountId, opts) => {
    calls.push({ accountId, opts });
    // exactly what preload.js forwards: ipcRenderer.invoke(C.V2.AUDIENCE_LOAD, accountId, opts || null)
    return handler(MOCK_EVENT, accountId, opts || null);
  });
  try {
    const { loadConnectionsBoardVM } = await import('../renderer/social/adapters/connections-adapter.js');
    const vm = await loadConnectionsBoardVM({});
    const apple = (name) => vm.connections.find((c) => c.accountName === name && c.platformKey === 'apple');

    const m = apple(MAX.name);
    assert.ok(m, 'Elias apple row');
    assert.equal(m.lastCaptureDate, '2026-09-21', 'the platform itself is current');
    assert.deepEqual(m.kindFreshness.age, { date: '2026-08-04', ageDays: 52 });
    assert.deepEqual(m.kindFreshness.gender, { date: '2026-08-04', ageDays: 52 });
    // Geo scopes are kinds too, and they are current — so they are not flagged.
    assert.deepEqual(m.kindFreshness.country, { date: '2026-09-19', ageDays: 6 });
    assert.deepEqual(m.kindFreshness.city, { date: '2026-09-19', ageDays: 6 });
    assert.deepEqual(m.staleKinds.map((k) => k.kind), ['age', 'gender']);
    assert.equal(m.staleKindsNote, 'Age and gender last arrived Aug 4.');

    const k = apple(DELIA.name);
    assert.ok(k, 'Delia apple row');
    assert.equal(k.kindFreshness.age.date, '2026-07-18', 'Delia\'s own date, never Elias\'s Aug 4');
    assert.equal(k.kindFreshness.gender.ageDays, 69);
    assert.equal(k.staleKindsNote, 'Age and gender last arrived Jul 18.');

    assert.deepEqual(calls.map((c) => c.accountId).sort(), [MAX.id, DELIA.id].sort(), 'one local read per artist');
    for (const c of calls) assert.deepEqual(c.opts, { includeWindows: true });
  } finally {
    if (had) globalThis.window = prev; else delete globalThis.window;
  }
});

test('r2-freshness: audienceLoadKindRows reads both halves and refuses a shape it does not know', async () => {
  const f = await import('../renderer/social/adapters/_shared/freshness.js');
  const handler = registeredHandlers.get(CHANNELS.V2.AUDIENCE_LOAD);
  const res = await handler(MOCK_EVENT, DELIA.id, { includeWindows: true });
  const rows = f.audienceLoadKindRows(res, 'apple');
  const kinds = new Set(rows.map((r) => r.kind));
  assert.deepEqual([...kinds].sort(), ['age', 'city', 'country', 'gender']);
  assert.equal(f.audienceLoadKindRows(res, 'spotify'), null, 'no entry for the platform → null, not []');
  // The first build's assumed shape (top-level platforms) is NOT the IPC shape
  // and reads as "not answered", never as a real, empty answer.
  assert.equal(f.audienceLoadKindRows({ available: true, platforms: res.demographics.platforms }, 'apple'), null);
  assert.equal(f.audienceLoadKindRows(null, 'apple'), null);
  // Geo without windows carries no per-scope date: nothing is borrowed.
  const noWin = await handler(MOCK_EVENT, DELIA.id, null);
  const geoOnly = f.audienceLoadKindRows({ geo: noWin.geo }, 'apple');
  assert.deepEqual(geoOnly, [], 'a scope with no dated window is absent, never the platform\'s newer date');
});
