'use strict';

// 1.9 Plan F, Task 13 — the ten channels through which the screens call this
// plan's read models (and the one local write), wired in electron/ipc-contract.js,
// electron/preload.js and electron/ipc-handlers.js.
//
// Real temp SQLite database (every migration applied), real read models, the
// wave-1 read handlers registered. The preload is loaded with a stubbed
// contextBridge, and its ipcRenderer.invoke routes straight to the registered
// handler, so each case goes through the preload name a screen will use. The
// rows are SYNTHETIC; nothing here is a product value.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'r19-f-ipc-'));

function stubCacheEntry(specifier, exports) {
  try {
    const resolved = require.resolve(specifier);
    require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports };
  } catch (_) { /* optional dep */ }
}

const EVENT = Object.freeze({ senderFrame: { url: 'file:///app/renderer/index.html', isMainFrame: true } });
const registeredHandlers = new Map();
const invoked = [];
let exposedApi = null;
stubCacheEntry('electron-log', { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} });
stubCacheEntry('electron', {
  ipcMain: { handle: (ch, fn) => registeredHandlers.set(ch, fn), on: () => {}, removeAllListeners: () => {} },
  BrowserWindow: { getAllWindows: () => [], fromWebContents: () => null },
  shell: { openExternal: async () => {} },
  app: { getPath: () => TEST_BASE, getVersion: () => '0.0.0', isPackaged: false },
  dialog: { showOpenDialog: async () => ({ canceled: true }) },
  contextBridge: { exposeInMainWorld: (key, api) => { if (key === 'api') exposedApi = api; } },
  ipcRenderer: {
    invoke: (ch, ...args) => {
      invoked.push(ch);
      const fn = registeredHandlers.get(ch);
      return fn ? fn(EVENT, ...args) : Promise.reject(new Error(`no handler for ${ch}`));
    },
    on: () => {}, removeListener: () => {}, removeAllListeners: () => {}, send: () => {},
  },
  webUtils: { getPathForFile: () => '' },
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
  ALLOWED_PLATFORMS: [], withSharedSession: async (_b, fn) => fn(),
});
stubCacheEntry('../electron/usage-tracker', {
  logScrapeRun: () => {}, fetchApifyUsage: async () => ({}),
  getYouTubeQuotaEstimate: () => 0, estimateMonthlyCost: () => ({}),
  getFullUsageReport: () => ({}), loadUsageLog: () => [], COST_ESTIMATES: {},
});

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
bootstrap(path.join(TEST_BASE, 'cross-data.sqlite'));

const { CHANNELS } = require('../electron/ipc-contract');
const H = require('../electron/ipc-handlers');
const { classify } = require('../electron/v2/sync/edition-tables');
const { createEvent } = require('../electron/v2/write-models/events');

H._registerWave1ReadHandlers();
H._registerCrossDataReadHandlers();
require('../electron/preload');

process.on('exit', () => {
  try { closeDatabase(); } catch (_) { /* already closed */ }
  fs.rmSync(TEST_BASE, { recursive: true, force: true });
});

const call = (ch, ...args) => registeredHandlers.get(ch)(EVENT, ...args);
const LOCAL_ONLY = 'LOCAL_ONLY';
// TRAVEL_WRITE_CHANNELS is a frozen object keyed by channel (not a Set).
const TRAVEL_WRITE_CHANNELS = { has: (ch) => Object.hasOwn(H.TRAVEL_WRITE_CHANNELS, ch) };

// ── Fixture ─────────────────────────────────────────────────────────────────
// Account ids must be UUIDs (validateAccountId), so 'acc-mel' / 'acc-gone' are
// these two.
const ACC_MAX = '6d1f0c2a-4b3e-4a5d-8c7f-1e2d3c4b5a60';
const ACC_GONE = '8e2a1b3c-5d4f-4e6a-9b8c-7d6e5f4a3b21';
const NOW = '2026-11-15T15:00:00.000Z';

const db = getDb();
// Only the clock is pinned; the database is the bootstrapped one.
H._setWave1ReadSeamsForTests({ now: NOW });
db.prepare('INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)').run(ACC_MAX, 'Elias Thorne', NOW, NOW);
db.prepare('INSERT INTO accounts (id, name, created_at, updated_at, archived_at) VALUES (?, ?, ?, ?, ?)')
  .run(ACC_GONE, 'Gone Artist', NOW, NOW, NOW);
// Spotify's Denver, US: the place 'city:denver|US' the cases below name (the
// show city alone is 'city:denver|', with no code).
db.prepare(`INSERT INTO audience_geo (account_id, platform_key, captured_at, scope, period, name, code, region, listeners)
            VALUES (?, 'spotify', '2026-11-09', 'city', 'last_28_days', 'Denver', 'US', 'CO', 412)`).run(ACC_MAX);
const SHOW = createEvent({ accountId: ACC_MAX, type: 'show', title: 'Elias Thorne live', city: 'Denver, CO', allDay: true, startDay: '2026-12-03' }, { db, now: NOW }).event;

const api = () => exposedApi.v2.crossData;

// [channel, preload call, args after accountId]
const CASES = [
  ['v2:whatElse:load', (a, ...x) => api().whatElse.load(a, ...x), [{ from: '2026-10-01', to: '2026-11-09' }]],
  ['v2:places:list', (a) => api().places.list(a), []],
  ['v2:places:load', (a, ...x) => api().places.load(a, ...x), ['city:denver|US']],
  ['v2:showEcho:load', (a, ...x) => api().showEcho.load(a, ...x), [SHOW.id]],
  ['v2:showEcho:nextUp', (a) => api().showEcho.nextUp(a), []],
  ['v2:fanPlaces:load', (a, ...x) => api().fanPlaces.load(a, ...x), [{ days: 30 }]],
  ['v2:fanPlaces:answer', (a, ...x) => api().fanPlaces.answer(a, ...x), [{ name: 'Denver', answer: 'place', placeKey: 'city:denver|US' }]],
  ['v2:comments:view', (a) => api().comments.view(a), []],
  ['v2:accountWindowStats:load', (a, ...x) => api().accountWindowStats.load(a, ...x), [{ platformKey: 'spotify', history: true }]],
  ['v2:ageGender:load', (a) => api().ageGender.load(a), []],
];

test('each channel answers through the preload name it is given', async () => {
  assert.equal(CASES.length, 10);
  for (const [ch, viaPreload, args] of CASES) {
    const before = invoked.length;
    const r = await viaPreload(ACC_MAX, ...args);
    assert.deepEqual(invoked.slice(before), [ch], `${ch}: the preload invokes its own channel`);
    // nextUpStanding answers null when no show is next; null passes through.
    assert.equal(r && r.error, ch === 'v2:showEcho:nextUp' && r === null ? null : undefined, `${ch}: ${JSON.stringify(r && r.error)}`);
    const direct = await call(ch, ACC_MAX, ...args);
    assert.deepEqual(direct, r, `${ch}: the preload passes the handler's answer through`);
  }
});

test('final F6 / carried 10: the place channels answer for a place the fixture holds', async () => {
  const page = await call('v2:places:load', ACC_MAX, 'city:denver|US');
  assert.equal(page.available, true);
  assert.equal(page.place.placeKey, 'city:denver|US');
  const ok = await call('v2:fanPlaces:answer', ACC_MAX, { name: 'Denver', answer: 'place', placeKey: 'city:denver|US' });
  assert.deepEqual([ok.ok, ok.answer], [true, 'place']);
  for (const placeKey of ['city:atlantis|XX', 'city:', 'country:']) {
    const r = await call('v2:fanPlaces:answer', ACC_MAX, { name: 'atlantis', answer: 'place', placeKey });
    assert.equal(r.code, 'E_INVALID', placeKey);
  }
  const keys = (await call('v2:places:list', ACC_MAX)).map((p) => p.placeKey);
  assert.equal(keys.includes('city:atlantis|XX'), false);
});

test('the ten channels are in the contract under their keys', () => {
  const keys = {
    WHAT_ELSE_LOAD: 'v2:whatElse:load', PLACES_LIST: 'v2:places:list', PLACES_LOAD: 'v2:places:load',
    SHOW_ECHO_LOAD: 'v2:showEcho:load', SHOW_ECHO_NEXT_UP: 'v2:showEcho:nextUp', FAN_PLACES_LOAD: 'v2:fanPlaces:load',
    FAN_PLACES_ANSWER: 'v2:fanPlaces:answer', COMMENTS_VIEW_LOAD: 'v2:comments:view',
    ACCOUNT_WINDOW_STATS_LOAD: 'v2:accountWindowStats:load', AGE_GENDER_LOAD: 'v2:ageGender:load',
  };
  for (const [k, ch] of Object.entries(keys)) assert.equal(CHANNELS.V2[k], ch, k);
});

test('bad input resolves with a code, never rejects', async () => {
  // Wave-1 helpers answer bad input with code 'E_INVALID' (Wave1Refusal).
  assert.equal((await call('v2:whatElse:load', ACC_MAX, { from: '2026-01-01', to: '2026-11-09' })).code, 'E_INVALID');
  assert.equal((await call('v2:places:load', ACC_MAX, 'denver')).code, 'E_INVALID');
  assert.equal((await call('v2:fanPlaces:answer', ACC_MAX, { name: 'Paris', answer: 'place' })).code, 'E_INVALID');
  const more = [
    ['v2:whatElse:load', { from: '2026-11-09', to: '2026-11-01' }],
    ['v2:whatElse:load', { from: 'yesterday', to: '2026-11-01' }],
    ['v2:whatElse:load', { from: '2026-11-01', to: '2026-11-09', seriesKey: 7 }],
    ['v2:places:load', `city:${'x'.repeat(200)}`],
    ['v2:showEcho:load', 'e'.repeat(81)],
    ['v2:showEcho:load', 42],
    ['v2:fanPlaces:load', { days: 0 }],
    ['v2:fanPlaces:load', { days: 3651 }],
    ['v2:fanPlaces:load', { days: 1.5 }],
    ['v2:fanPlaces:answer', { name: 'x'.repeat(81), answer: 'not-place' }],
    ['v2:fanPlaces:answer', { name: 'Paris', answer: 'maybe' }],
    ['v2:fanPlaces:answer', { name: 'Paris', answer: 'place', placeKey: 'paris' }],
    ['v2:fanPlaces:answer', { name: '!!!', answer: 'not-place' }],
    ['v2:fanPlaces:answer', null],
    ['v2:accountWindowStats:load', { platformKey: 'Not A Key' }],
    ['v2:accountWindowStats:load', { history: 'yes' }],
  ];
  for (const [ch, arg] of more) {
    const r = await call(ch, ACC_MAX, arg);
    assert.equal(r.code, 'E_INVALID', `${ch} ${JSON.stringify(arg)} → ${JSON.stringify(r)}`);
  }
  for (const ch of CASES.map((c) => c[0])) {
    assert.equal((await call(ch, 'not-a-uuid')).code, 'E_INVALID', ch);
  }
  // 'not-place' and null need no placeKey.
  assert.equal((await call('v2:fanPlaces:answer', ACC_MAX, { name: 'Paris', answer: 'not-place' })).error, undefined);
  assert.equal((await call('v2:fanPlaces:answer', ACC_MAX, { name: 'Paris', answer: null })).error, undefined);
});

test('an answer is written on this Mac only', async () => {
  const r = await call('v2:fanPlaces:answer', ACC_MAX, { name: 'Reading', answer: 'not-place' });
  assert.equal(r.ok, true);
  const row = db.prepare('SELECT answer FROM place_name_answers WHERE account_id = ? AND folded_name = ?').get(ACC_MAX, r.folded);
  assert.equal(row.answer, 'not-place');
  assert.equal(classify('place_name_answers'), LOCAL_ONLY);
  assert.equal(TRAVEL_WRITE_CHANNELS.has('v2:fanPlaces:answer'), false);
});

test('a removed artist is refused', async () => {
  assert.ok((await call('v2:comments:view', ACC_GONE)).error);
  for (const [ch, , args] of CASES) {
    const r = await call(ch, ACC_GONE, ...args);
    assert.equal(r.code, 'E_UNKNOWN_ACCOUNT', ch);
  }
});
