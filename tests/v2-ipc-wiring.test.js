'use strict';

// Tests that the V2 channel constants are correct, that _registerV2Handlers()
// registers the V2 channels with ipcMain, and that each handler dispatches
// through to the right read model and returns a well-formed shape.
//
// Strategy: stub Electron and all heavy ipc-handlers dependencies via
// require.cache before requiring ipc-handlers.js, then call
// _registerV2Handlers() with a mockIpcMain. The read models call getDb()
// lazily, so we bootstrap a temp SQLite DB first.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

// ---------------------------------------------------------------------------
// Stub helpers — must run before any require of a stubbed module
// ---------------------------------------------------------------------------

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'v2-ipc-wiring-'));

function stubCacheEntry(specifier, exports) {
  try {
    const resolved = require.resolve(specifier);
    require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports };
  } catch (_) {
    // Ignore modules that aren't installed (e.g. optional native deps).
  }
}

// electron-log: required transitively by many electron/ modules
stubCacheEntry('electron-log', { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} });

// electron: ipc-handlers.js destructures ipcMain, BrowserWindow, shell, app, dialog
const registeredHandlers = new Map();
const mockIpcMain = {
  handle: (channel, fn) => registeredHandlers.set(channel, fn),
  on: () => {},
  removeAllListeners: () => {},
};

stubCacheEntry('electron', {
  ipcMain: mockIpcMain,
  BrowserWindow: { getAllWindows: () => [] },
  shell: { openExternal: async () => {} },
  app: {
    getPath: () => TEST_BASE,
    getVersion: () => '0.0.0',
    isPackaged: false,
  },
  dialog: { showOpenDialog: async () => ({ canceled: true }) },
  contextBridge: { exposeInMainWorld: () => {} },
  ipcRenderer: {
    invoke: () => Promise.resolve(),
    on: () => {},
    removeListener: () => {},
    removeAllListeners: () => {},
  },
});

// Stub heavy deps before ipc-handlers.js loads them at module scope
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
  // P4-3: v2:postDetail:refresh routes browser-based platforms through this
  // lock — stub it as a passthrough so this file's other tests (which never
  // exercise that channel) don't need a real per-base serialization.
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

// ---------------------------------------------------------------------------
// Bootstrap DB then register V2 handlers
// ---------------------------------------------------------------------------

const { bootstrap, closeDatabase } = require('../electron/v2/db/index');
bootstrap(path.join(TEST_BASE, 'wiring-test.sqlite'));

const { CHANNELS } = require('../electron/ipc-contract');
const { _registerV2Handlers } = require('../electron/ipc-handlers');

_registerV2Handlers();

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  fs.rmSync(TEST_BASE, { recursive: true, force: true });
});

// Mock event: file:// URL, main frame. validateSender passes when
// _expectedRendererUrl is null (not set by registerIpcHandlers in this test).
const MOCK_EVENT = Object.freeze({ senderFrame: { url: 'file:///app/renderer/index.html', isMainFrame: true } });

// ---------------------------------------------------------------------------
// Channel constant tests (no Electron needed, just ipc-contract.js)
// ---------------------------------------------------------------------------

test('CHANNELS.V2.WORKSPACE_LOAD equals v2:workspace:load', () => {
  assert.strictEqual(CHANNELS.V2.WORKSPACE_LOAD, 'v2:workspace:load');
});

test('CHANNELS.V2.DASHBOARD_LOAD equals v2:dashboard:load', () => {
  assert.strictEqual(CHANNELS.V2.DASHBOARD_LOAD, 'v2:dashboard:load');
});

// CHANNELS.V2.CALENDAR_LOAD test removed (P6-Z) — channel retired, zero
// renderer callers remained (Calendar screen retired at S3-T4).

test('CHANNELS.V2.POST_HISTORY_LOAD equals v2:postHistory:load', () => {
  assert.strictEqual(CHANNELS.V2.POST_HISTORY_LOAD, 'v2:postHistory:load');
});

test('CHANNELS.V2.POST_DETAIL_LOAD equals v2:postDetail:load', () => {
  assert.strictEqual(CHANNELS.V2.POST_DETAIL_LOAD, 'v2:postDetail:load');
});

test('CHANNELS.V2.POST_DETAIL_REFRESH equals v2:postDetail:refresh', () => {
  assert.strictEqual(CHANNELS.V2.POST_DETAIL_REFRESH, 'v2:postDetail:refresh');
});

test('CHANNELS.V2.COHORT_TRAJECTORIES_LOAD equals v2:content:cohortTrajectories', () => {
  assert.strictEqual(CHANNELS.V2.COHORT_TRAJECTORIES_LOAD, 'v2:content:cohortTrajectories');
});

// ---------------------------------------------------------------------------
// Handler registration tests
// ---------------------------------------------------------------------------

test('_registerV2Handlers registers the V2 channels', () => {
  assert.ok(registeredHandlers.has('v2:workspace:load'),   'v2:workspace:load not registered');
  assert.ok(registeredHandlers.has('v2:dashboard:load'),   'v2:dashboard:load not registered');
  assert.ok(registeredHandlers.has('v2:postHistory:load'), 'v2:postHistory:load not registered');
  assert.ok(registeredHandlers.has('v2:postDetail:load'),  'v2:postDetail:load not registered');
  assert.ok(registeredHandlers.has('v2:postDetail:refresh'), 'v2:postDetail:refresh not registered');
  assert.ok(registeredHandlers.has('v2:content:cohortTrajectories'), 'v2:content:cohortTrajectories not registered');
  // v2:calendar:load removed (P6-Z) — must NOT be registered.
  assert.ok(!registeredHandlers.has('v2:calendar:load'), 'v2:calendar:load should no longer be registered');
});

// ---------------------------------------------------------------------------
// Handler dispatch: call through to read models and assert shape
// ---------------------------------------------------------------------------

test('v2:workspace:load handler returns WorkspaceVM shape', () => {
  const handler = registeredHandlers.get('v2:workspace:load');
  assert.ok(typeof handler === 'function');
  const result = handler(MOCK_EVENT);
  assert.ok(Array.isArray(result.artists),       'artists must be an array');
  assert.ok(typeof result.orgMode === 'boolean', 'orgMode must be boolean');
  assert.ok(typeof result.aiEnabled === 'boolean','aiEnabled must be boolean');
  assert.ok(result.user && typeof result.user.name === 'string', 'user.name must be a string');
  assert.ok(typeof result.generatedAt === 'string', 'generatedAt must be a string');
  // activeArtistId is null or a string
  assert.ok(result.activeArtistId === null || typeof result.activeArtistId === 'string');
  // S8 D1: machine-readable role must be present and one of admin|member.
  assert.ok(result.role === 'admin' || result.role === 'member', 'role must be admin or member');
});

test('v2:dashboard:load handler returns DashboardVM shape for valid accountId', () => {
  const handler = registeredHandlers.get('v2:dashboard:load');
  assert.ok(typeof handler === 'function');
  const result = handler(MOCK_EVENT, 'aaaaaaaa-0000-0000-0000-000000000001');
  // account not in DB → artist: null with safe defaults
  assert.strictEqual(result.artist, null);
  assert.ok(Array.isArray(result.platformCards));
  assert.ok(Array.isArray(result.recentPosts));
  assert.strictEqual(result.anomalies, null);
  assert.strictEqual(result.postsIndexed, 0);
  assert.strictEqual(result.lastIndexedAt, null);
});

test('v2:dashboard:load handler rejects invalid accountId', () => {
  const handler = registeredHandlers.get('v2:dashboard:load');
  assert.throws(() => handler(MOCK_EVENT, 'not-a-uuid'), /Invalid account ID/);
  assert.throws(() => handler(MOCK_EVENT, null), /Invalid account ID/);
});

// v2:calendar:load handler dispatch tests removed (P6-Z) — channel retired,
// zero renderer callers remained (Calendar screen retired at S3-T4).

test('v2:postHistory:load handler returns PostHistoryVM shape for valid args', () => {
  const handler = registeredHandlers.get('v2:postHistory:load');
  assert.ok(typeof handler === 'function');
  const result = handler(MOCK_EVENT, 'aaaaaaaa-0000-0000-0000-000000000001');
  assert.strictEqual(result.total, 0);
  assert.ok(Array.isArray(result.posts));
  assert.strictEqual(result.accountId, 'aaaaaaaa-0000-0000-0000-000000000001');
});

test('v2:postHistory:load handler accepts valid opts', () => {
  const handler = registeredHandlers.get('v2:postHistory:load');
  const result = handler(MOCK_EVENT, 'aaaaaaaa-0000-0000-0000-000000000001', { limit: 10, sort: 'oldest' });
  assert.strictEqual(result.total, 0);
  assert.ok(Array.isArray(result.posts));
});

test('v2:postHistory:load handler rejects invalid opts', () => {
  const handler = registeredHandlers.get('v2:postHistory:load');
  assert.throws(
    () => handler(MOCK_EVENT, 'aaaaaaaa-0000-0000-0000-000000000001', { sort: 'invalid' }),
    /Invalid sort/
  );
  assert.throws(
    () => handler(MOCK_EVENT, 'aaaaaaaa-0000-0000-0000-000000000001', { limit: 0 }),
    /Invalid limit/
  );
});

test('v2:postDetail:load handler returns honest-empty PostDetailVM for an unknown post', () => {
  const handler = registeredHandlers.get('v2:postDetail:load');
  assert.ok(typeof handler === 'function');
  // Valid account id + a postId that does not exist → frozen-EMPTY spread.
  const result = handler(MOCK_EVENT, 'aaaaaaaa-0000-0000-0000-000000000001', 999999);
  assert.strictEqual(result.post, null);
  assert.ok(result.chart && Array.isArray(result.chart.series));
  assert.strictEqual(result.chart.hasData, false);
  assert.ok(Array.isArray(result.comments));
});

test('v2:postDetail:load handler rejects invalid accountId (throws) and invalid postId ({ error })', () => {
  const handler = registeredHandlers.get('v2:postDetail:load');
  // accountId is validated first and throws.
  assert.throws(() => handler(MOCK_EVENT, 'not-a-uuid', 1), /Invalid account ID/);
  // postId failures return { error } (do not throw), matching discography-detail.
  const r1 = handler(MOCK_EVENT, 'aaaaaaaa-0000-0000-0000-000000000001', 0);
  assert.ok(r1 && r1.error && /positive integer/.test(r1.error));
  const r2 = handler(MOCK_EVENT, 'aaaaaaaa-0000-0000-0000-000000000001', 'abc');
  assert.ok(r2 && r2.error && /positive integer/.test(r2.error));
});

// CMT-02: the handler accepts an optional 3rd opts arg carrying commentSort and
// forwards it through to the read model without throwing — additive, no
// contract break for callers that omit it (covered by the previous two tests).
test('v2:postDetail:load handler accepts opts.commentSort without throwing (CMT-02)', () => {
  const handler = registeredHandlers.get('v2:postDetail:load');
  const resTop = handler(MOCK_EVENT, 'aaaaaaaa-0000-0000-0000-000000000001', 999999, { commentSort: 'top' });
  assert.strictEqual(resTop.post, null, 'unknown post still yields honest-empty, regardless of commentSort');
  const resBad = handler(MOCK_EVENT, 'aaaaaaaa-0000-0000-0000-000000000001', 999999, { commentSort: 'not-a-real-sort' });
  assert.strictEqual(resBad.post, null, 'an unrecognized commentSort value does not throw (falls back to newest)');
});

test('v2:content:cohortTrajectories handler returns CohortTrajectoriesVM shape for an unknown account', () => {
  const handler = registeredHandlers.get('v2:content:cohortTrajectories');
  assert.ok(typeof handler === 'function');
  const result = handler(MOCK_EVENT, 'aaaaaaaa-0000-0000-0000-000000000001');
  assert.strictEqual(result.accountId, 'aaaaaaaa-0000-0000-0000-000000000001');
  assert.strictEqual(result.groupBy, 'week');
  assert.deepEqual(result.cohorts, []);
  assert.strictEqual(result.totalEligiblePosts, 0);
});

test('v2:content:cohortTrajectories handler rejects invalid accountId and invalid opts', () => {
  const handler = registeredHandlers.get('v2:content:cohortTrajectories');
  assert.throws(() => handler(MOCK_EVENT, 'not-a-uuid'), /Invalid account ID/);
  assert.throws(
    () => handler(MOCK_EVENT, 'aaaaaaaa-0000-0000-0000-000000000001', { groupBy: 'day' }),
    /Invalid cohortTrajectories groupBy/
  );
  assert.throws(
    () => handler(MOCK_EVENT, 'aaaaaaaa-0000-0000-0000-000000000001', { range: -5 }),
    /Invalid cohortTrajectories range/
  );
});

test('v2:content:cohortTrajectories handler accepts valid opts (groupBy=month, range)', () => {
  const handler = registeredHandlers.get('v2:content:cohortTrajectories');
  const result = handler(MOCK_EVENT, 'aaaaaaaa-0000-0000-0000-000000000001', { groupBy: 'month', range: 90 });
  assert.strictEqual(result.groupBy, 'month');
  assert.strictEqual(result.rangeDays, 90);
});

// ---------------------------------------------------------------------------
// Preload V2 namespace shape
// ---------------------------------------------------------------------------

test('preload exposes window.api.v2 with workspace/dashboard/postHistory', () => {
  const exposedApi = _loadPreloadApi();
  assert.ok(exposedApi, 'exposeInMainWorld was not called with "api"');
  assert.ok(exposedApi.v2, 'window.api.v2 is not exposed');
  assert.ok(typeof exposedApi.v2.workspace.load  === 'function', 'v2.workspace.load missing');
  assert.ok(typeof exposedApi.v2.dashboard.load  === 'function', 'v2.dashboard.load missing');
  assert.ok(typeof exposedApi.v2.postHistory.load === 'function', 'v2.postHistory.load missing');
  assert.ok(typeof exposedApi.v2.postDetail.load === 'function', 'v2.postDetail.load missing');
  assert.ok(typeof exposedApi.v2.cohortTrajectories.load === 'function', 'v2.cohortTrajectories.load missing');
  // v2.calendar removed (P6-Z) — the old post-calendar channel retired. 1.7
  // (UI-17 U0b) reuses the name for the event calendar on calendar:* channels;
  // the retired v2:calendar:* channel must not come back.
  assert.ok(exposedApi.v2.calendar && typeof exposedApi.v2.calendar.load === 'function', 'v2.calendar (1.7 event calendar) exposed');
  assert.ok(!Object.values(CHANNELS.V2).some((c) => /^v2:calendar/.test(c)), 'the retired v2:calendar channel stays retired');
});

// Guards the preload-side C table against drift from ipc-contract.js: every
// v2 wrapper must invoke the exact channel string the handler registered.
// Catches typos like 'v2:workspace:laod' before they reach the renderer.
test('preload v2 wrappers invoke the exact CHANNELS.V2.* channel strings', () => {
  const { api, invokedWith } = _instrumentPreloadInvoke();

  api.v2.workspace.load();
  assert.deepStrictEqual(invokedWith.at(-1), [CHANNELS.V2.WORKSPACE_LOAD]);

  api.v2.dashboard.load('aaaaaaaa-0000-0000-0000-000000000001');
  assert.deepStrictEqual(
    invokedWith.at(-1),
    [CHANNELS.V2.DASHBOARD_LOAD, 'aaaaaaaa-0000-0000-0000-000000000001'],
  );

  // api.v2.calendar.load invoke-shape assertion removed (P6-Z) — v2.calendar
  // no longer exposed, channel retired (zero renderer callers remained).

  api.v2.postHistory.load('aaaaaaaa-0000-0000-0000-000000000001', { limit: 25 });
  assert.deepStrictEqual(
    invokedWith.at(-1),
    [CHANNELS.V2.POST_HISTORY_LOAD, 'aaaaaaaa-0000-0000-0000-000000000001', { limit: 25 }],
  );

  api.v2.postDetail.load('aaaaaaaa-0000-0000-0000-000000000001', 42);
  assert.deepStrictEqual(
    invokedWith.at(-1),
    [CHANNELS.V2.POST_DETAIL_LOAD, 'aaaaaaaa-0000-0000-0000-000000000001', 42],
    'no-opts call shape stays byte-identical (back-compat)',
  );

  // CMT-02: opts is additive — passing { commentSort } forwards a 3rd arg.
  api.v2.postDetail.load('aaaaaaaa-0000-0000-0000-000000000001', 42, { commentSort: 'top' });
  assert.deepStrictEqual(
    invokedWith.at(-1),
    [CHANNELS.V2.POST_DETAIL_LOAD, 'aaaaaaaa-0000-0000-0000-000000000001', 42, { commentSort: 'top' }],
  );

  // P4-3: postDetail.refresh forwards exactly (accountId, postId), no opts.
  api.v2.postDetail.refresh('aaaaaaaa-0000-0000-0000-000000000001', 42);
  assert.deepStrictEqual(
    invokedWith.at(-1),
    [CHANNELS.V2.POST_DETAIL_REFRESH, 'aaaaaaaa-0000-0000-0000-000000000001', 42],
  );

  // S6-C1: cohortTrajectories.load always forwards opts (mirrors postHistory.load).
  api.v2.cohortTrajectories.load('aaaaaaaa-0000-0000-0000-000000000001', { groupBy: 'month' });
  assert.deepStrictEqual(
    invokedWith.at(-1),
    [CHANNELS.V2.COHORT_TRAJECTORIES_LOAD, 'aaaaaaaa-0000-0000-0000-000000000001', { groupBy: 'month' }],
  );

  // Guards against accidental handler-less channels showing up in preload.
  const registeredV2 = [...registeredHandlers.keys()].filter(c => c.startsWith('v2:'));
  for (const [, args] of invokedWith.entries()) {
    assert.ok(
      registeredV2.includes(args[0]),
      `preload invoked channel "${args[0]}" that is not registered on ipcMain`,
    );
  }
});

function _loadPreloadApi() {
  const electronEntry = require.cache[require.resolve('electron')];
  const original = electronEntry.exports.contextBridge.exposeInMainWorld;
  let captured = null;
  electronEntry.exports.contextBridge.exposeInMainWorld = (name, api) => {
    if (name === 'api') captured = api;
  };
  delete require.cache[require.resolve('../electron/preload')];
  require('../electron/preload');
  electronEntry.exports.contextBridge.exposeInMainWorld = original;
  return captured;
}

function _instrumentPreloadInvoke() {
  // The preload closes over the ipcRenderer reference from its electron
  // require at load time, so we must replace invoke BEFORE loading preload
  // and keep the replacement in place through the test assertions.
  const electronEntry = require.cache[require.resolve('electron')];
  const invokedWith = [];
  electronEntry.exports.ipcRenderer.invoke = (...args) => {
    invokedWith.push(args);
    return Promise.resolve(null);
  };
  const api = _loadPreloadApi();
  return { api, invokedWith };
}

// ---------------------------------------------------------------------------
// S9 backend units B4 / B2 — the two single-service reads.
//
// Three-point wiring (contract → preload mirror → handler) plus the validator
// boundary. The read-model honesty contracts themselves are pinned in
// tests/s9-b4-spotify-super-listeners-read-model.test.js and
// tests/s9-b2-twitch-presence-read-model.test.js.
// ---------------------------------------------------------------------------

test('CHANNELS.V2 B4/B2 channel strings are the documented ones', () => {
  assert.strictEqual(CHANNELS.V2.SPOTIFY_SUPER_LISTENERS_LOAD, 'v2:spotifySuperListeners:load');
  assert.strictEqual(CHANNELS.V2.TWITCH_PRESENCE_LOAD, 'v2:twitchPresence:load');
});

test('_registerV2Handlers registers the B4/B2 channels', () => {
  assert.ok(registeredHandlers.has('v2:spotifySuperListeners:load'), 'v2:spotifySuperListeners:load not registered');
  assert.ok(registeredHandlers.has('v2:twitchPresence:load'), 'v2:twitchPresence:load not registered');
});

test('v2:spotifySuperListeners:load returns the unavailable state for an unknown account', () => {
  const handler = registeredHandlers.get('v2:spotifySuperListeners:load');
  const result = handler(MOCK_EVENT, 'aaaaaaaa-0000-0000-0000-000000000001');
  assert.strictEqual(result.platform, 'spotify');
  assert.strictEqual(result.metric, 'superListeners');
  assert.strictEqual(result.connected, false);
  assert.deepStrictEqual(result.points, []);
  // Unknown account = the read could NOT run. generatedAt null says so.
  assert.strictEqual(result.generatedAt, null);
});

test('v2:spotifySuperListeners:load enforces the validator boundary', () => {
  const handler = registeredHandlers.get('v2:spotifySuperListeners:load');
  assert.throws(() => handler(MOCK_EVENT, 'not-a-uuid'), /Invalid account ID/);
  const bad = handler(MOCK_EVENT, 'aaaaaaaa-0000-0000-0000-000000000001', { rangeDays: -3 });
  assert.ok(bad && /rangeDays/.test(bad.error), 'malformed opts return { error }, not a throw');
  // A connectionKey for some OTHER platform must never reach the SQL.
  const wrongPlatform = handler(MOCK_EVENT, 'aaaaaaaa-0000-0000-0000-000000000001', { connectionKey: 'twitch' });
  assert.ok(wrongPlatform && /connectionKey/.test(wrongPlatform.error));
  const ok = handler(MOCK_EVENT, 'aaaaaaaa-0000-0000-0000-000000000001', { connectionKey: 'spotify_2', rangeDays: 'all' });
  assert.strictEqual(ok.error, undefined);
});

test('v2:twitchPresence:load returns the unavailable state for an unknown account', () => {
  const handler = registeredHandlers.get('v2:twitchPresence:load');
  const result = handler(MOCK_EVENT, 'aaaaaaaa-0000-0000-0000-000000000001');
  assert.strictEqual(result.platform, 'twitch');
  assert.strictEqual(result.connected, false);
  assert.deepStrictEqual(result.viewerPoints, []);
  assert.deepStrictEqual(result.liveDays, []);
  assert.strictEqual(result.generatedAt, null);
  // The §8 limit rides on every response, empty or not.
  assert.strictEqual(result.basis.benchmarkable, false);
});

test('v2:twitchPresence:load enforces the validator boundary', () => {
  const handler = registeredHandlers.get('v2:twitchPresence:load');
  assert.throws(() => handler(MOCK_EVENT, 'not-a-uuid'), /Invalid account ID/);
  const wrongPlatform = handler(MOCK_EVENT, 'aaaaaaaa-0000-0000-0000-000000000001', { connectionKey: 'spotify' });
  assert.ok(wrongPlatform && /connectionKey/.test(wrongPlatform.error));
  const ok = handler(MOCK_EVENT, 'aaaaaaaa-0000-0000-0000-000000000001', { connectionKey: 'twitch_2' });
  assert.strictEqual(ok.error, undefined);
});

test('preload exposes and correctly targets the B4/B2 channels', () => {
  const { api, invokedWith } = _instrumentPreloadInvoke();
  assert.ok(typeof api.v2.spotifySuperListeners.load === 'function', 'v2.spotifySuperListeners.load missing');
  assert.ok(typeof api.v2.twitchPresence.load === 'function', 'v2.twitchPresence.load missing');

  api.v2.spotifySuperListeners.load('aaaaaaaa-0000-0000-0000-000000000001', { rangeDays: 90 });
  assert.deepStrictEqual(
    invokedWith.at(-1),
    [CHANNELS.V2.SPOTIFY_SUPER_LISTENERS_LOAD, 'aaaaaaaa-0000-0000-0000-000000000001', { rangeDays: 90 }],
  );

  api.v2.twitchPresence.load('aaaaaaaa-0000-0000-0000-000000000001');
  assert.deepStrictEqual(
    invokedWith.at(-1),
    [CHANNELS.V2.TWITCH_PRESENCE_LOAD, 'aaaaaaaa-0000-0000-0000-000000000001', null],
  );
});
