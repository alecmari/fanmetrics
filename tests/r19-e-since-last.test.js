'use strict';

// 1.9 Plan E, Task 8 — one since-last-time answer every screen can ask for
// (main-process half): electron/v2/read-models/since-last-read-model.js and the
// v2:sinceLast:load channel.
//
// Real temp SQLite database (every migration applied), real read models, the
// wave-1 read handlers registered with their test seams. The rows are SYNTHETIC
// round numbers ("Two Capture Artist" / "One Capture Artist"); nothing here is
// a product value.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'r19-e-since-last-'));

function stubCacheEntry(specifier, exports) {
  try {
    const resolved = require.resolve(specifier);
    require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports };
  } catch (_) { /* optional dep */ }
}

const registeredHandlers = new Map();
stubCacheEntry('electron-log', { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} });
stubCacheEntry('electron', {
  ipcMain: { handle: (ch, fn) => registeredHandlers.set(ch, fn), on: () => {}, removeAllListeners: () => {} },
  BrowserWindow: { getAllWindows: () => [], fromWebContents: () => null },
  shell: { openExternal: async () => {} },
  app: { getPath: () => TEST_BASE, getVersion: () => '0.0.0', isPackaged: false },
  dialog: { showOpenDialog: async () => ({ canceled: true }) },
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
const scraperCalls = [];
stubCacheEntry('../electron/scraper-runner', {
  runScraper: async () => { scraperCalls.push('runScraper'); },
  runAllScrapers: async () => { scraperCalls.push('runAllScrapers'); },
  runAllAccounts: async () => { scraperCalls.push('runAllAccounts'); },
  runScheduledScrapes: async () => { scraperCalls.push('runScheduledScrapes'); },
  cancelAllScrapes: () => {}, cancelScrapesForAccount: () => {},
  ALLOWED_PLATFORMS: [], withSharedSession: async (_b, fn) => fn(),
});
stubCacheEntry('../electron/usage-tracker', {
  logScrapeRun: () => {}, fetchApifyUsage: async () => ({}),
  getYouTubeQuotaEstimate: () => 0, estimateMonthlyCost: () => ({}),
  getFullUsageReport: () => ({}), loadUsageLog: () => [], COST_ESTIMATES: {},
});

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
bootstrap(path.join(TEST_BASE, 'since-last.sqlite'));

const { CHANNELS } = require('../electron/ipc-contract');
const H = require('../electron/ipc-handlers');
const { loadWeeklyBrief } = require('../electron/v2/read-models/weekly-brief-read-model');


// Required lazily, inside the tests that use it, so the pin test below runs on
// a tree exported from the base commit (f2e0e9a9), where this module does not
// exist yet.
const loadSinceLast = (...args) => require('../electron/v2/read-models/since-last-read-model').loadSinceLast(...args);
const SL = () => require('../electron/v2/read-models/since-last-read-model');
const { ctDay } = require('../electron/v2/read-models/presentation/collection/collector-status');

H._registerWave1ReadHandlers();

process.on('exit', () => {
  try { closeDatabase(); } catch (_) { /* already closed */ }
  fs.rmSync(TEST_BASE, { recursive: true, force: true });
});

const ROOT = path.resolve(__dirname, '..');
const EVENT = Object.freeze({ senderFrame: { url: 'file:///app/renderer/index.html', isMainFrame: true } });
const call = (ch, ...args) => registeredHandlers.get(ch)(EVENT, ...args);

// ── Fixture ─────────────────────────────────────────────────────────────────

const A = '0b4d2a8e-6c1f-4e7a-9d3b-2f5c8e1a7b40';      // the stats artist
const SOLO = '3a1f5e7c-2b4d-4c6e-8f0a-1b2c3d4e5f60';   // one connection, two sittings
const SWEEP = '5c7e9a1b-3d5f-4a7c-9e1b-2d4f6a8c0e21';  // two connections, two sweeps over minutes
const ONE = '7e3c9f12-4a5b-4c6d-8e7f-9a0b1c2d3e4f';    // one sweep only
const PART = '2d6b8f40-1e3a-4c5d-9f7b-6a8c0e2d4f13';   // some platforms not read since the last sitting
const NOBODY = '99999999-8888-4777-8666-555555555555';
// 1.9 Plan D, Task 14 (amended): the answer's two days and each stat's sides.
const LATE = '4b8d1f3a-6c2e-4d5f-8a7b-9c0d1e2f3a41';   // an evening capture in Central (the next UTC day)
const PAIR = '6e2a4c8f-1b3d-4e5f-9a7c-0b1d2e3f4a52';   // two platforms on both sides, one on one side
const DST = '8a1c3e5f-7b9d-4f1a-8c3e-5f7a9b1c3d63';    // the newest capture on the night clocks went back
const ROUND = '1c3e5a7b-9d1f-4a3c-8e5a-7b9d1f3a5c74';  // streams from a rounded service only
const BARE = '3d5f7a9c-1e3b-4d5f-8a1c-3e5f7a9c1e85';   // the newest capture on the evening before a given day
const SPRING = '5f7a9c1e-3b5d-4f7a-9c1e-3b5d7f9a1c96'; // captures around the night the clocks went forward
const TS = '2026-10-01T00:00:00.000Z';
const NOW = '2026-11-13T15:00:00.000Z';

function seed() {
  const db = getDb();
  const ins = (table, row) => {
    const keys = Object.keys(row);
    db.prepare(`INSERT INTO ${table} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`).run(...keys.map((k) => row[k]));
  };
  const artist = (id, name) => ins('accounts', { id, name, created_at: TS, updated_at: TS });
  artist(A, 'Two Capture Artist');
  artist(SOLO, 'Solo Connection Artist');
  artist(SWEEP, 'Sweep Artist');
  artist(ONE, 'One Sweep Artist');
  artist(PART, 'Part Read Artist');
  artist(LATE, 'Late Capture Artist');
  artist(PAIR, 'Pair Artist');
  artist(DST, 'Clock Change Artist');
  artist(ROUND, 'Rounded Only Artist');
  artist(BARE, 'Evening Before Artist');
  artist(SPRING, 'Spring Forward Artist');
  for (const [acct, pk] of [[A, 'instagram'], [A, 'tiktok'], [A, 'spotify'], [A, 'youtubemusic'],
    [SOLO, 'instagram'], [SWEEP, 'instagram'], [SWEEP, 'tiktok'], [ONE, 'instagram'], [ONE, 'tiktok'],
    [PART, 'instagram'], [PART, 'tiktok'], [PART, 'spotify'],
    [LATE, 'instagram'], [PAIR, 'instagram'], [PAIR, 'tiktok'], [PAIR, 'youtube'], [DST, 'instagram'], [ROUND, 'youtubemusic'],
    [BARE, 'instagram'], [SPRING, 'instagram']]) {
    ins('account_platforms', { account_id: acct, platform_key: pk, base_platform: pk, username: 'someartist', enabled: 1, created_at: TS, updated_at: TS });
  }
  let runN = 0;
  const run = (acct, pk, at) => ins('scrape_runs', {
    id: `r-${(runN += 1)}`, account_id: acct, platform_key: pk, base_platform: pk, run_type: 'scrape', status: 'success',
    started_at: at, finished_at: at,
  });
  const snap = (acct, pk, day, at, cols) => ins('daily_snapshots', {
    account_id: acct, platform_key: pk, base_platform: pk, snapshot_date: day, scraped_at: at, payload_json: '{}', ...cols,
  });
  const read = (acct, pk, at, followers) => { run(acct, pk, at); snap(acct, pk, at.slice(0, 10), at, { followers }); };

  // A — Instagram: 990 (Oct 27) → 1,000 (Nov 2) → 1,040 (Nov 10).
  read(A, 'instagram', '2026-10-27T18:00:00.000Z', 990);
  read(A, 'instagram', '2026-11-02T18:00:00.000Z', 1000);
  read(A, 'instagram', '2026-11-10T18:00:00.000Z', 1040);
  // A — TikTok: first read on Nov 10 only.
  read(A, 'tiktok', '2026-11-10T18:00:00.000Z', 5000);
  // A — Spotify monthly listeners: 7,000 (Nov 2) → 7,250 (Nov 10).
  snap(A, 'spotify', '2026-11-02', '2026-11-02T19:00:00.000Z', { monthly_listeners: 7000 });
  snap(A, 'spotify', '2026-11-10', '2026-11-10T19:00:00.000Z', { monthly_listeners: 7250 });

  const rel = (id, title) => ins('releases', {
    id, account_id: A, title, release_type: 'single', release_date: '2025-01-01', canonical_key: `ck-${id}`, created_at: TS, updated_at: TS,
  });
  rel('rel-a-1', 'First Song');
  rel('rel-a-2', 'Second Song');
  rel('rel-a-3', 'Third Song');
  const pt = (rid, pk, at, streams, payload = {}) => ins('release_metric_points', {
    account_id: A, release_id: rid, platform_key: pk, captured_at: at, streams, source: 'api', payload_json: JSON.stringify(payload),
  });
  // Spotify lifetime: 10,000 + 2,000 (Nov 2) → 10,500 + 2,100 (Nov 10). The
  // third song is first read on Nov 10; a window-only reading at Nov 10 19:30
  // (streams NULL) is not a zero.
  pt('rel-a-1', 'spotify', '2026-11-02T19:00:00.000Z', 10000);
  pt('rel-a-2', 'spotify', '2026-11-02T19:00:00.000Z', 2000);
  pt('rel-a-1', 'spotify', '2026-11-10T19:00:00.000Z', 10500);
  pt('rel-a-2', 'spotify', '2026-11-10T19:00:00.000Z', 2100);
  pt('rel-a-3', 'spotify', '2026-11-10T19:00:00.000Z', 1000);
  pt('rel-a-1', 'spotify', '2026-11-10T19:30:00.000Z', null, { last7dStreams: 300 });
  // Amazon is read on Nov 10 only.
  pt('rel-a-1', 'amazon', '2026-11-10T19:00:00.000Z', 400);
  // Pandora: the second song's counter resets on Nov 5 (500 → 30, still 35 on
  // Nov 10); the first song counts 100 → 150.
  pt('rel-a-1', 'pandora', '2026-11-02T19:10:00.000Z', 100);
  pt('rel-a-2', 'pandora', '2026-11-02T19:10:00.000Z', 500);
  pt('rel-a-1', 'pandora', '2026-11-05T19:10:00.000Z', 120);
  pt('rel-a-2', 'pandora', '2026-11-05T19:10:00.000Z', 30);
  pt('rel-a-1', 'pandora', '2026-11-10T19:10:00.000Z', 150);
  pt('rel-a-2', 'pandora', '2026-11-10T19:10:00.000Z', 35);
  // YouTube Music rounds its counts.
  pt('rel-a-1', 'youtubemusic', '2026-11-02T20:00:00.000Z', 5000);
  pt('rel-a-1', 'youtubemusic', '2026-11-10T20:00:00.000Z', 6000);

  // SOLO — one connection captured in two sittings.
  read(SOLO, 'instagram', '2026-11-02T18:00:00.000Z', 200);
  read(SOLO, 'instagram', '2026-11-10T18:00:00.000Z', 210);
  // SWEEP — two sweeps, each spread over minutes.
  read(SWEEP, 'instagram', '2026-11-02T18:00:00.000Z', 100);
  read(SWEEP, 'tiktok', '2026-11-02T18:20:00.000Z', 50);
  read(SWEEP, 'instagram', '2026-11-10T18:00:00.000Z', 110);
  read(SWEEP, 'tiktok', '2026-11-10T18:25:00.000Z', 60);
  // ONE — one sweep only (two connections, five minutes apart).
  read(ONE, 'instagram', '2026-11-10T18:00:00.000Z', 300);
  read(ONE, 'tiktok', '2026-11-10T18:05:00.000Z', 80);

  // PART — Instagram read on Nov 2 and Nov 10; TikTok and Spotify's listeners
  // read on Nov 2 only (not read since). Streams: Spotify read on both sides,
  // Amazon on Nov 2 only.
  read(PART, 'instagram', '2026-11-02T18:00:00.000Z', 400);
  read(PART, 'instagram', '2026-11-10T18:00:00.000Z', 420);
  read(PART, 'tiktok', '2026-11-02T18:05:00.000Z', 900);
  snap(PART, 'spotify', '2026-11-02', '2026-11-02T19:00:00.000Z', { monthly_listeners: 3000 });
  ins('releases', {
    id: 'rel-p-1', account_id: PART, title: 'Part Song', release_type: 'single', release_date: '2025-01-01', canonical_key: 'ck-rel-p-1', created_at: TS, updated_at: TS,
  });
  const ppt = (pk, at, streams) => ins('release_metric_points', {
    account_id: PART, release_id: 'rel-p-1', platform_key: pk, captured_at: at, streams, source: 'api', payload_json: '{}',
  });
  ppt('spotify', '2026-11-02T19:00:00.000Z', 8000);
  ppt('spotify', '2026-11-10T19:00:00.000Z', 8300);
  ppt('amazon', '2026-11-02T19:05:00.000Z', 700);

  // LATE — Instagram: 500 at 2026-11-05T18:00Z (Nov 5, 12:00 Central), 520 at
  // 2026-11-09T03:30Z (Sunday Nov 8, 21:30 Central: the UTC day is Monday Nov 9).
  read(LATE, 'instagram', '2026-11-05T18:00:00.000Z', 500);
  read(LATE, 'instagram', '2026-11-09T03:30:00.000Z', 520);
  // PAIR — Instagram 500 -> 520 and TikTok 1,000 -> 990 at LATE's two instants;
  // YouTube 40 at the first instant only.
  read(PAIR, 'instagram', '2026-11-05T18:00:00.000Z', 500);
  read(PAIR, 'tiktok', '2026-11-05T18:00:00.000Z', 1000);
  read(PAIR, 'youtube', '2026-11-05T18:00:00.000Z', 40);
  read(PAIR, 'instagram', '2026-11-09T03:30:00.000Z', 520);
  read(PAIR, 'tiktok', '2026-11-09T03:30:00.000Z', 990);
  // DST — stored newest first (out of order). 2026-11-02T05:30Z is Sunday Nov 1,
  // 23:30 CST (clocks went back at 2:00 that morning); at the summer offset it
  // would have been Nov 2.
  read(DST, 'instagram', '2026-11-02T05:30:00.000Z', 110);
  read(DST, 'instagram', '2026-10-30T18:00:00.000Z', 100);
  // BARE — Instagram 100 at 2026-11-01T18:00Z, 120 at 2026-11-03T02:00Z (Nov 2,
  // 20:00 CST: after Nov 3's UTC midnight, before its Central midnight).
  read(BARE, 'instagram', '2026-11-01T18:00:00.000Z', 100);
  read(BARE, 'instagram', '2026-11-03T02:00:00.000Z', 120);
  // SPRING — clocks went forward at 2:00 on Sunday 2026-03-08. 100 at
  // 2026-03-07T18:00Z; 105 at 2026-03-08T05:30Z (Mar 7, 23:30 CST); 110 at
  // 2026-03-09T04:30Z (Mar 8, 23:30 CDT).
  read(SPRING, 'instagram', '2026-03-07T18:00:00.000Z', 100);
  read(SPRING, 'instagram', '2026-03-08T05:30:00.000Z', 105);
  read(SPRING, 'instagram', '2026-03-09T04:30:00.000Z', 110);
  // ROUND — streams from YouTube Music only (a service that rounds its counts).
  ins('releases', {
    id: 'rel-r-1', account_id: ROUND, title: 'Round Song', release_type: 'single', release_date: '2025-01-01', canonical_key: 'ck-rel-r-1', created_at: TS, updated_at: TS,
  });
  for (const [at, streams] of [['2026-11-02T18:00:00.000Z', 5000], ['2026-11-10T18:00:00.000Z', 6000]]) {
    ins('release_metric_points', {
      account_id: ROUND, release_id: 'rel-r-1', platform_key: 'youtubemusic', captured_at: at, streams, source: 'api', payload_json: '{}',
    });
  }
}
seed();

// Every table's row count (a load must change none of them).
function rowCounts(db) {
  const out = {};
  for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all()) {
    try { out[name] = db.prepare(`SELECT COUNT(*) AS n FROM "${name}"`).get().n; } catch (_) { out[name] = 'unreadable'; }
  }
  return out;
}
const side = (platformKey, from, to) => ({ platformKey, from, to, change: to - from });

// masthead.sinceLastSeen recorded on THIS fixture at the task's base commit
// (f2e0e9a9, a scratch export of it), before weekly-brief-read-model.js was
// touched.
const SINCE_LAST_SEEN_BEFORE = {
  '2026-11-03': { since: '2026-11-03', newCaptures: 3, newChanges: 0, text: 'Since Nov 3: 3 new captures · 0 new changes' },
  '2026-11-03T12:00:00Z': { since: '2026-11-03T12:00:00Z', newCaptures: 3, newChanges: 0, text: 'Since Nov 3: 3 new captures · 0 new changes' },
};

// ── The pin (runs on the base tree too) ─────────────────────────────────────

test('PIN-T8 weekly brief masthead.sinceLastSeen equals the f2e0e9a9 recording', () => {
  for (const [lastSeen, before] of Object.entries(SINCE_LAST_SEEN_BEFORE)) {
    const b = loadWeeklyBrief(getDb(), { accountId: A, now: NOW, lastSeen });
    assert.deepEqual(b.masthead.sinceLastSeen, before, lastSeen);
  }
  assert.equal(loadWeeklyBrief(getDb(), { accountId: A, now: NOW }).masthead.sinceLastSeen, null);
});

// ── The read model ──────────────────────────────────────────────────────────

const LEFT_OUT_SINCE_NOV_3 = [
  { platformKey: 'tiktok', reason: 'one-side-only', stat: 'followers' },
  { platformKey: 'amazon', reason: 'one-side-only', stat: 'streams' },
  { platformKey: 'pandora', reason: 'counter-reset', stat: 'streams', songs: 1 },
  { platformKey: 'spotify', reason: 'one-side-only', stat: 'streams', songs: 1 },
  { platformKey: 'youtubemusic', reason: 'rounded-counts', stat: 'streams' },
];

test('three stats, in order, with from, to, change and the platforms in each', () => {
  const r = loadSinceLast(getDb(), { accountId: A, since: '2026-11-03', now: NOW });
  assert.equal(r.ok, true);
  assert.equal(r.accountId, A);
  assert.equal(r.since, '2026-11-03');
  assert.equal(r.sinceBasis, 'last-seen');
  assert.deepEqual(r.stats.map((s) => s.key), ['followers', 'streams', 'listeners']);
  assert.deepEqual(r.stats[0], { key: 'followers', from: 1000, to: 1040, change: 40, platforms: ['instagram'],
    byPlatform: [side('instagram', 1000, 1040)] });
  assert.deepEqual(r.stats[1], { key: 'streams', from: 12100, to: 12750, change: 650, platforms: ['pandora', 'spotify'],
    byPlatform: [side('pandora', 100, 150), side('spotify', 12000, 12600)] },
    'Spotify 12,000 → 12,600 (two songs on both sides) and Pandora 100 → 150 (the song without a reset)');
  assert.deepEqual(r.stats[2], { key: 'listeners', from: 7000, to: 7250, change: 250, platforms: ['spotify'],
    byPlatform: [side('spotify', 7000, 7250)] });
  // Spotify's connection has no capture instant of its own (its snapshots never
  // date it and it has no run), so three connections were captured after Nov 3.
  assert.equal(r.newCaptures, 3);
  assert.equal(r.text, 'Since Nov 3: 3 new captures');
});

test('no reading before since: from, to and change are null, never 0, and every platform is named', () => {
  const r = loadSinceLast(getDb(), { accountId: A, since: '2026-10-01', now: NOW });
  assert.equal(r.ok, true);
  for (const key of ['followers', 'streams', 'listeners']) {
    assert.deepEqual(r.stats.find((s) => s.key === key), { key, from: null, to: null, change: null, platforms: [], byPlatform: [] });
  }
  assert.deepEqual(r.leftOut, [
    { platformKey: 'instagram', reason: 'one-side-only', stat: 'followers' },
    { platformKey: 'tiktok', reason: 'one-side-only', stat: 'followers' },
    { platformKey: 'amazon', reason: 'one-side-only', stat: 'streams' },
    { platformKey: 'pandora', reason: 'one-side-only', stat: 'streams' },
    { platformKey: 'spotify', reason: 'one-side-only', stat: 'streams' },
    { platformKey: 'youtubemusic', reason: 'rounded-counts', stat: 'streams' },
    { platformKey: 'spotify', reason: 'one-side-only', stat: 'listeners' },
  ]);
});

test('leftOut names the one-side-only platform, the one-side-only service, a counter reset and YouTube Music', () => {
  const r = loadSinceLast(getDb(), { accountId: A, since: '2026-11-03', now: NOW });
  assert.deepEqual(r.leftOut, LEFT_OUT_SINCE_NOV_3);
});

test('same now, two since values: each to is the sum of exactly the platforms it lists', () => {
  const nov3 = loadSinceLast(getDb(), { accountId: A, since: '2026-11-03', now: NOW });
  const nov11 = loadSinceLast(getDb(), { accountId: A, since: '2026-11-11', now: NOW });
  // The newest reading now, per platform / service (every song on both sides).
  const NEWEST = {
    followers: { instagram: 1040, tiktok: 5000 },
    listeners: { spotify: 7250 },
  };
  for (const key of ['followers', 'listeners']) {
    const s = nov3.stats.find((x) => x.key === key);
    assert.equal(s.to, s.platforms.reduce((a, pk) => a + NEWEST[key][pk], 0), `${nov3.since} ${key}`);
  }
  assert.deepEqual(nov3.stats[0].platforms, ['instagram']);
  // Nothing was read after Nov 11: not read since is never "no change". Every
  // stat is null (never 0) and every platform is named, not summed.
  for (const key of ['followers', 'streams', 'listeners']) {
    assert.deepEqual(nov11.stats.find((s) => s.key === key), { key, from: null, to: null, change: null, platforms: [], byPlatform: [] }, key);
  }
  assert.deepEqual(nov11.leftOut, [
    { platformKey: 'instagram', reason: 'one-side-only', stat: 'followers' },
    { platformKey: 'tiktok', reason: 'one-side-only', stat: 'followers' },
    { platformKey: 'amazon', reason: 'one-side-only', stat: 'streams' },
    { platformKey: 'pandora', reason: 'one-side-only', stat: 'streams' },
    { platformKey: 'spotify', reason: 'one-side-only', stat: 'streams' },
    { platformKey: 'youtubemusic', reason: 'rounded-counts', stat: 'streams' },
    { platformKey: 'spotify', reason: 'one-side-only', stat: 'listeners' },
  ]);
});

test('a platform not read since is left out and named, never summed as no change', () => {
  const r = loadSinceLast(getDb(), { accountId: PART, since: '2026-11-03', now: NOW });
  assert.equal(r.ok, true);
  // Followers: Instagram 400 -> 420 only; TikTok (read on Nov 2 only) is not in the sum.
  assert.deepEqual(r.stats[0], { key: 'followers', from: 400, to: 420, change: 20, platforms: ['instagram'],
    byPlatform: [side('instagram', 400, 420)] });
  // Streams, two services: Spotify 8,000 -> 8,300 only; Amazon (Nov 2 only) is not in the sum.
  assert.deepEqual(r.stats[1], { key: 'streams', from: 8000, to: 8300, change: 300, platforms: ['spotify'],
    byPlatform: [side('spotify', 8000, 8300)] });
  // Listeners: Spotify read on Nov 2 only, so nothing is on both sides.
  assert.deepEqual(r.stats[2], { key: 'listeners', from: null, to: null, change: null, platforms: [], byPlatform: [] });
  assert.deepEqual(r.leftOut, [
    { platformKey: 'tiktok', reason: 'one-side-only', stat: 'followers' },
    { platformKey: 'amazon', reason: 'one-side-only', stat: 'streams' },
    { platformKey: 'spotify', reason: 'one-side-only', stat: 'listeners' },
  ]);
});

test('since omitted: one connection captured in two sittings answers', () => {
  const r = loadSinceLast(getDb(), { accountId: SOLO, now: NOW });
  assert.equal(r.ok, true);
  assert.equal(r.sinceBasis, 'last-capture');
  assert.equal(r.since, '2026-11-02T18:00:00.000Z');
  assert.equal(r.newCaptures, 1);
  assert.equal(r.text, 'Since Nov 2: 1 new capture');
  assert.deepEqual(r.stats[0], { key: 'followers', from: 200, to: 210, change: 10, platforms: ['instagram'],
    byPlatform: [side('instagram', 200, 210)] });
});

test('since omitted: a sweep spread over minutes is one sitting; the window starts at the sitting before it', () => {
  const r = loadSinceLast(getDb(), { accountId: SWEEP, now: NOW });
  assert.equal(r.ok, true);
  assert.equal(r.sinceBasis, 'last-capture');
  assert.equal(r.since, '2026-11-02T18:20:00.000Z', 'the newest instant of the Nov 2 sweep');
  assert.equal(r.newCaptures, 2);
  assert.equal(r.text, 'Since Nov 2: 2 new captures');
  assert.deepEqual(r.stats[0], { key: 'followers', from: 150, to: 170, change: 20, platforms: ['instagram', 'tiktok'],
    byPlatform: [side('instagram', 100, 110), side('tiktok', 50, 60)] });
  // A: sittings Oct 27, Nov 2 (18:00–20:00), Nov 5 (Pandora), Nov 10 (18:00–20:00).
  const a = loadSinceLast(getDb(), { accountId: A, now: NOW });
  assert.equal(a.since, '2026-11-05T19:10:00.000Z');
  assert.deepEqual(SL().sittings(getDb(), A).map((s) => [s.first, s.last]), [
    ['2026-10-27T18:00:00.000Z', '2026-10-27T18:00:00.000Z'],
    ['2026-11-02T18:00:00.000Z', '2026-11-02T20:00:00.000Z'],
    ['2026-11-05T19:10:00.000Z', '2026-11-05T19:10:00.000Z'],
    ['2026-11-10T18:00:00.000Z', '2026-11-10T20:00:00.000Z'],
  ]);
  assert.equal(SL().SITTING_GAP_HOURS, 6);
});

test('only one sitting: ok false, reason no-earlier-capture', () => {
  assert.deepEqual(loadSinceLast(getDb(), { accountId: ONE, now: NOW }), { ok: false, reason: 'no-earlier-capture' });
  // With a since the caller chose, one sitting is enough; nothing is on both sides.
  const r = loadSinceLast(getDb(), { accountId: ONE, since: '2026-11-03', now: NOW });
  assert.equal(r.ok, true);
  assert.deepEqual(r.stats[0], { key: 'followers', from: null, to: null, change: null, platforms: [], byPlatform: [] });
  assert.deepEqual(r.leftOut, [
    { platformKey: 'instagram', reason: 'one-side-only', stat: 'followers' },
    { platformKey: 'tiktok', reason: 'one-side-only', stat: 'followers' },
  ]);
});

test('capture instants are read through an index on account_id, never a table scan', () => {
  for (const q of SL().captureInstantQueries(getDb())) {
    const plan = getDb().prepare(`EXPLAIN QUERY PLAN ${q.sql}`).all(A).map((r) => r.detail);
    assert.ok(plan.some((d) => /^SEARCH \w+ USING (?:COVERING )?INDEX \w+ \(account_id=\?/.test(d)), `${q.source}: ${plan.join(' | ')}`);
    assert.ok(!plan.some((d) => /^SCAN /.test(d) && !/USE TEMP B-TREE/.test(d)), `${q.source}: ${plan.join(' | ')}`);
  }
});

test('the brief and the new answer count the same new captures', () => {
  for (const lastSeen of Object.keys(SINCE_LAST_SEEN_BEFORE)) {
    const b = loadWeeklyBrief(getDb(), { accountId: A, now: NOW, lastSeen });
    const s = loadSinceLast(getDb(), { accountId: A, since: lastSeen, now: NOW });
    assert.equal(s.newCaptures, b.masthead.sinceLastSeen.newCaptures, lastSeen);
    assert.ok(b.masthead.sinceLastSeen.text.startsWith(`${s.text} · `), lastSeen);
  }
});

// ── 1.9 Plan D, Task 14 (amended): the answer's two days ────────────────────
//
// Clock and zone: `since` and "after since" are the stored instants compared
// in UTC milliseconds, exactly as the stats compare them (a bare-day `since`
// is that day's UTC midnight). Only the two days are filed on a calendar:
// cs.ctDay, America/Chicago (an exact UTC midnight is read as that day).

test('since-last says its two days, on the Central calendar', () => {
  const r = loadSinceLast(getDb(), { accountId: LATE, now: NOW });
  assert.equal(r.sinceBasis, 'last-capture');
  assert.equal(r.fromDate, '2026-11-05');
  assert.equal(r.toDate, '2026-11-08', 'an evening capture in Central is that Central day, not the UTC day');
});

test('a given day: fromDate is that day, toDate the newest capture after it', () => {
  const r = loadSinceLast(getDb(), { accountId: A, since: '2026-11-03', now: NOW });
  const newest = SL().sittings(getDb(), A).at(-1).last;
  assert.equal(r.fromDate, '2026-11-03');
  assert.equal(r.toDate, ctDay(newest));
  assert.equal(r.toDate, '2026-11-10');
});

test('nothing captured after since: toDate is null, never a made-up day', () => {
  const r = loadSinceLast(getDb(), { accountId: A, since: '2026-11-12T23:00:00.000Z', now: NOW });
  assert.equal(r.newCaptures, 0);
  assert.equal(r.fromDate, '2026-11-12');
  assert.equal(r.toDate, null);
});

test('a capture exactly at since is on the from side: toDate is null until something is newer', () => {
  const newest = SL().sittings(getDb(), A).at(-1).last;
  assert.equal(newest, '2026-11-10T20:00:00.000Z');
  const at = loadSinceLast(getDb(), { accountId: A, since: newest, now: NOW });
  assert.equal(at.fromDate, '2026-11-10');
  assert.equal(at.toDate, null, 'not strictly after since');
  const before = loadSinceLast(getDb(), { accountId: A, since: '2026-11-10T19:59:59.999Z', now: NOW });
  assert.equal(before.toDate, '2026-11-10', 'one millisecond earlier, the same capture is after since');
});

test('the clocks going back: the newest capture is filed on its Central day, stored out of order', () => {
  const r = loadSinceLast(getDb(), { accountId: DST, now: NOW });
  assert.equal(r.sinceBasis, 'last-capture');
  assert.equal(r.since, '2026-10-30T18:00:00.000Z', 'the sitting before the newest, whatever order the rows were stored in');
  assert.equal(r.fromDate, '2026-10-30');
  assert.equal(r.toDate, '2026-11-01', '05:30Z on Nov 2 is 23:30 CST on Nov 1 (it would be Nov 2 at the summer offset)');
  assert.deepEqual(r.stats[0].byPlatform, [side('instagram', 100, 110)]);
});

test('no reading before since: the days still say the window, and every stat has no sides', () => {
  const r = loadSinceLast(getDb(), { accountId: A, since: '2026-10-01', now: NOW });
  assert.equal(r.fromDate, '2026-10-01');
  assert.equal(r.toDate, '2026-11-10');
  for (const s of r.stats) assert.deepEqual(s.byPlatform, [], s.key);
});

test('a failed answer is unchanged, and the channel carries the days', async () => {
  assert.deepEqual(loadSinceLast(getDb(), { accountId: ONE, now: NOW }), { ok: false, reason: 'no-earlier-capture' });
  assert.deepEqual(loadSinceLast(getDb(), { accountId: NOBODY, now: NOW }), { ok: false, reason: 'unknown-artist' });
  H._setWave1ReadSeamsForTests({ db: getDb(), now: NOW });
  try {
    const r = await call(CHANNELS.V2.SINCE_LAST_LOAD, LATE, null);
    assert.deepEqual([r.fromDate, r.toDate], ['2026-11-05', '2026-11-08']);
    const failed = await call(CHANNELS.V2.SINCE_LAST_LOAD, ONE, null);
    assert.deepEqual(failed, { ok: false, reason: 'no-earlier-capture' });
  } finally {
    H._setWave1ReadSeamsForTests(null);
  }
});

test('no capture is started and nothing is written by the load', () => {
  const before = rowCounts(getDb());
  const changes = getDb().prepare('SELECT total_changes() AS n').get().n;
  for (const accountId of [LATE, PAIR, DST, ROUND, A]) loadSinceLast(getDb(), { accountId, now: NOW });
  loadSinceLast(getDb(), { accountId: A, since: '2026-11-03', now: NOW });
  assert.deepEqual(rowCounts(getDb()), before);
  assert.equal(getDb().prepare('SELECT total_changes() AS n').get().n, changes, 'no write');
  assert.deepEqual(scraperCalls, []);
});

// ── Fix wave S8-F: a day given as since starts at its Central midnight ─────
//
// The since values cs.ctDay reads as a plain day (a bare day, and an exact UTC
// midnight in any of its spellings) start at that day's Central midnight for
// the stats, the capture count and toDate. since, fromDate and text keep the
// value as given.

test('a day given as since starts at its Central midnight: an evening-before capture is not after it', () => {
  for (const since of ['2026-11-03', '2026-11-03T00:00:00.000Z', '2026-11-03T00:00Z']) {
    const r = loadSinceLast(getDb(), { accountId: BARE, since, now: NOW });
    assert.equal(r.since, since, 'since is kept as given');
    assert.equal(r.fromDate, '2026-11-03', since);
    assert.equal(r.toDate, null, `${since}: 02:00Z on Nov 3 is 20:00 CST on Nov 2, before Nov 3 began in Central`);
    assert.equal(r.newCaptures, 0, since);
    assert.equal(r.text, 'Since Nov 3: 0 new captures', since);
    const f = r.stats.find((x) => x.key === 'followers');
    assert.deepEqual([f.from, f.to, f.change, f.byPlatform], [null, null, null, []], `${since}: the Nov 2 reading is not a "to" side`);
    assert.deepEqual(r.leftOut, [{ platformKey: 'instagram', reason: 'one-side-only', stat: 'followers' }], since);
  }
  // Since Nov 2: the Nov 1 reading is before Nov 2 began in Central, the
  // Nov 2 evening one (02:00Z Nov 3) after it.
  const prev = loadSinceLast(getDb(), { accountId: BARE, since: '2026-11-02', now: NOW });
  assert.deepEqual([prev.fromDate, prev.toDate], ['2026-11-02', '2026-11-02']);
  assert.deepEqual(prev.stats[0].byPlatform, [side('instagram', 100, 120)]);
});

test('the week the clocks went back: a day given as since starts at 06:00Z', () => {
  const r = loadSinceLast(getDb(), { accountId: DST, since: '2026-11-02', now: NOW });
  assert.equal(r.fromDate, '2026-11-02');
  assert.equal(r.toDate, null, '05:30Z on Nov 2 is 23:30 CST on Nov 1');
  assert.deepEqual(r.stats[0].byPlatform, []);
  const sun = loadSinceLast(getDb(), { accountId: DST, since: '2026-11-01', now: NOW });
  assert.deepEqual([sun.fromDate, sun.toDate], ['2026-11-01', '2026-11-01']);
  assert.deepEqual(sun.stats[0].byPlatform, [side('instagram', 100, 110)]);
});

test('the day the clocks went forward: Mar 8 starts at 06:00Z (CST), Mar 9 at 05:00Z (CDT)', () => {
  const mar8 = loadSinceLast(getDb(), { accountId: SPRING, since: '2026-03-08', now: NOW });
  assert.deepEqual([mar8.fromDate, mar8.toDate], ['2026-03-08', '2026-03-08']);
  assert.deepEqual(mar8.stats[0].byPlatform, [side('instagram', 105, 110)], '05:30Z on Mar 8 (23:30 CST Mar 7) is the from side');
  const mar9 = loadSinceLast(getDb(), { accountId: SPRING, since: '2026-03-09', now: NOW });
  assert.equal(mar9.fromDate, '2026-03-09');
  assert.equal(mar9.toDate, null, '04:30Z on Mar 9 is 23:30 CDT on Mar 8');
  assert.deepEqual(mar9.stats[0].byPlatform, []);
});

test('every since this file uses: toDate is null or never before fromDate', () => {
  const cases = [
    [A, '2026-11-03'], [A, '2026-11-03T12:00:00Z'], [A, '2026-10-01'], [A, '2026-11-11'],
    [A, '2026-11-12T23:00:00.000Z'], [A, '2026-11-10T20:00:00.000Z'], [A, '2026-11-10T19:59:59.999Z'],
    [PART, '2026-11-03'], [ONE, '2026-11-03'],
    [BARE, '2026-11-03'], [BARE, '2026-11-03T00:00:00.000Z'], [BARE, '2026-11-03T00:00Z'], [BARE, '2026-11-02'],
    [DST, '2026-11-02'], [DST, '2026-11-01'], [SPRING, '2026-03-08'], [SPRING, '2026-03-09'],
  ];
  for (const id of [A, SOLO, SWEEP, PART, LATE, PAIR, DST, ROUND, BARE, SPRING]) cases.push([id, null]);
  let checked = 0;
  for (const [accountId, since] of cases) {
    const r = loadSinceLast(getDb(), { accountId, since, now: NOW });
    assert.equal(r.ok, true, `${accountId} ${since}`);
    assert.ok(r.toDate === null || r.fromDate <= r.toDate, `${accountId} ${since}: ${r.fromDate} -> ${r.toDate}`);
    checked += 1;
  }
  assert.equal(checked, cases.length);
});

// ── 1.9 Plan D, Task 14 (amended): each stat names its platform sides ───────

test('each stat names its platform sides; the sum is unchanged', () => {
  const f = loadSinceLast(getDb(), { accountId: PAIR, now: NOW }).stats.find((s) => s.key === 'followers');
  assert.deepEqual(f.byPlatform, [
    { platformKey: 'instagram', from: 500, to: 520, change: 20 },
    { platformKey: 'tiktok', from: 1000, to: 990, change: -10 },
  ]);
  assert.deepEqual(f.byPlatform.map((p) => p.platformKey), f.platforms);
  assert.deepEqual([f.from, f.to, f.change], [1500, 1510, 10]);
});

test('a platform read on one side only is said in leftOut, never drawn as a side', () => {
  const r = loadSinceLast(getDb(), { accountId: PAIR, now: NOW });
  const f = r.stats.find((s) => s.key === 'followers');
  assert.equal(f.byPlatform.some((p) => p.platformKey === 'youtube'), false);
  assert.ok(r.leftOut.some((l) => l.platformKey === 'youtube' && l.reason === 'one-side-only' && l.stat === 'followers'));
});

test('a stat with nothing on both sides has no sides and no zero', () => {
  const l = loadSinceLast(getDb(), { accountId: PAIR, now: NOW }).stats.find((s) => s.key === 'listeners');
  assert.deepEqual([l.from, l.to, l.change, l.byPlatform], [null, null, null, []]);
});

test('a service whose only reading is rounded is never a side: said as rounded, with no number', () => {
  const r = loadSinceLast(getDb(), { accountId: ROUND, now: NOW });
  assert.equal(r.ok, true);
  assert.deepEqual([r.fromDate, r.toDate], ['2026-11-02', '2026-11-10']);
  assert.deepEqual(r.stats[1], { key: 'streams', from: null, to: null, change: null, platforms: [], byPlatform: [] });
  assert.deepEqual(r.leftOut, [{ platformKey: 'youtubemusic', reason: 'rounded-counts', stat: 'streams' }]);
  // On A, YouTube Music is rounded beside two counted services: never a side.
  const a = loadSinceLast(getDb(), { accountId: A, since: '2026-11-03', now: NOW });
  assert.equal(a.stats[1].byPlatform.some((p) => p.platformKey === 'youtubemusic'), false);
});

test('every stat: the sides add up to the sums, and name exactly its platforms', () => {
  for (const [accountId, since] of [[A, '2026-11-03'], [PART, '2026-11-03'], [SWEEP, null], [PAIR, null], [ROUND, null]]) {
    const r = loadSinceLast(getDb(), { accountId, since, now: NOW });
    for (const s of r.stats) {
      assert.deepEqual(s.byPlatform.map((p) => p.platformKey), s.platforms, `${accountId} ${s.key}`);
      for (const p of s.byPlatform) assert.equal(p.change, p.to - p.from, `${accountId} ${s.key} ${p.platformKey}`);
      if (!s.byPlatform.length) { assert.deepEqual([s.from, s.to, s.change], [null, null, null]); continue; }
      assert.equal(s.from, s.byPlatform.reduce((t, p) => t + p.from, 0), `${accountId} ${s.key} from`);
      assert.equal(s.to, s.byPlatform.reduce((t, p) => t + p.to, 0), `${accountId} ${s.key} to`);
    }
  }
});

test('the answer keeps every field it had, and adds only the two days', () => {
  const r = loadSinceLast(getDb(), { accountId: A, since: '2026-11-03', now: NOW });
  assert.deepEqual(Object.keys(r), ['ok', 'accountId', 'since', 'sinceBasis', 'fromDate', 'toDate', 'newCaptures', 'stats', 'leftOut', 'text']);
  for (const s of r.stats) assert.deepEqual(Object.keys(s), ['key', 'from', 'to', 'change', 'platforms', 'byPlatform']);
  assert.equal(r.text, 'Since Nov 3: 3 new captures');
});

// ── The channel ─────────────────────────────────────────────────────────────

test('the contract, preload constant and preload method name the channel', () => {
  assert.equal(CHANNELS.V2.SINCE_LAST_LOAD, 'v2:sinceLast:load');
  const preload = fs.readFileSync(path.join(ROOT, 'electron', 'preload.js'), 'utf8');
  assert.match(preload, /SINCE_LAST_LOAD:\s*'v2:sinceLast:load'/);
  assert.match(preload, /sinceLast:\s*\{\s*load:\s*\(accountId, opts\)\s*=>\s*ipcRenderer\.invoke\(C\.V2\.SINCE_LAST_LOAD, accountId, opts \|\| null\)/);
  assert.equal(typeof registeredHandlers.get(CHANNELS.V2.SINCE_LAST_LOAD), 'function');
});

test('the channel answers for an artist with two captures, and writes nothing', async () => {
  H._setWave1ReadSeamsForTests({ db: getDb(), now: NOW });
  const before = getDb().prepare('SELECT total_changes() AS n').get().n;
  const r = await call(CHANNELS.V2.SINCE_LAST_LOAD, A, { since: '2026-11-03' });
  assert.deepEqual(r, loadSinceLast(getDb(), { accountId: A, since: '2026-11-03', now: NOW }));
  const omitted = await call(CHANNELS.V2.SINCE_LAST_LOAD, A);
  assert.equal(omitted.sinceBasis, 'last-capture');
  assert.equal(getDb().prepare('SELECT total_changes() AS n').get().n, before, 'no write');
  assert.deepEqual(scraperCalls, [], 'no capture started');
  H._setWave1ReadSeamsForTests(null);
});

test('the channel refuses an unknown account and a malformed since', async () => {
  H._setWave1ReadSeamsForTests({ db: getDb(), now: NOW });
  const unknown = await call(CHANNELS.V2.SINCE_LAST_LOAD, NOBODY, null);
  assert.equal(unknown.code, 'E_UNKNOWN_ACCOUNT');
  assert.equal(typeof unknown.error, 'string');
  const bad = await call(CHANNELS.V2.SINCE_LAST_LOAD, 'not an id', null);
  assert.equal(bad.code, 'E_INVALID');
  for (const since of ['Nov 3', '2026-02-30', '2026-11-03T25:00Z', 42, {}]) {
    const r = await call(CHANNELS.V2.SINCE_LAST_LOAD, A, { since });
    assert.equal(r.code, 'E_INVALID', JSON.stringify(since));
  }
  const opts = await call(CHANNELS.V2.SINCE_LAST_LOAD, A, 'yesterday');
  assert.equal(opts.code, 'E_INVALID');
  H._setWave1ReadSeamsForTests(null);
});
