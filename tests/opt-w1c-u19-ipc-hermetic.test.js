'use strict';

// tests/opt-w1c-u19-ipc-hermetic.test.js — optimize-16 wave 1c, unit 1.9
// (2026-09-25). The read-only 1.6 wave-1 IPC channels on a seeded temp DB:
//
//   briefing:weekly · collection:{status,queue,coverage,ledger,schedule} ·
//   posts:performance · theme:a11y (+ theme:a11y:changed push, G-RT) ·
//   cover:wells (G-AMB).
//
// Pins:
//   1 · contract, preload constants, preload methods and registered handlers
//       are in lock-step (the push channel has a subscription, no handler);
//   2 · every refusal is an ANSWER ({ error, code }), never a rejection —
//       wrong sender, malformed or unknown account, bounded options, no DB;
//   3 · no write path: every channel run on the seeded DB leaves
//       total_changes() untouched, and the handler block has no write verb;
//   4 · the clock is main's: a renderer `now` is ignored;
//   5 · only the five schedule settings reach the read models (no secret);
//   6 · posts:performance names ids that are not this artist's (missing),
//       never judges "everything" for an empty list, answers groups;
//   7 · theme:a11y reads nativeTheme (null when unreported, never false) and
//       pushes only when a value changed;
//   8 · cover:wells reproduces SP/design/glass/wells.py exactly on the real
//       Paper Lanterns cover, never fetches, and says why when it has none;
//   9 · the PNG reader handles every filter type and refuses what it can't read;
//  10 · G-TL: the macOS traffic lights centre on the y = 35 toolbar line.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'opt-w1c-u19-'));

function stubCacheEntry(specifier, exports) {
  try {
    const resolved = require.resolve(specifier);
    require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports };
  } catch (_) { /* optional dep not installed */ }
}

const sent = [];
let liveWindows = [];
const registeredHandlers = new Map();
stubCacheEntry('electron-log', { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} });
stubCacheEntry('electron', {
  ipcMain: { handle: (ch, fn) => registeredHandlers.set(ch, fn), on: () => {}, removeAllListeners: () => {} },
  BrowserWindow: { getAllWindows: () => liveWindows },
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
const { CHANNELS } = require('../electron/ipc-contract');
const H = require('../electron/ipc-handlers');

H._setWave1ReadSeamsForTests({ nativeTheme: null });
H._registerWave1ReadHandlers();

const ROOT = path.resolve(__dirname, '..');
const EVENT = Object.freeze({ senderFrame: { url: 'file:///app/renderer/index.html', isMainFrame: true } });
const EVIL = Object.freeze({ senderFrame: { url: 'https://evil.example/', isMainFrame: true } });
const call = (ch, ...args) => registeredHandlers.get(ch)(EVENT, ...args);

const MAX = 'a622d8bb-ad69-45db-a80e-7bb7b7547ce7';
const DELIA = '5e92973e-6893-41d2-92bf-581659f7343e';
const GONE = '11111111-2222-4333-8444-555555555555';
const NOBODY = '99999999-8888-4777-8666-555555555555';
const TS = '2026-09-01T00:00:00.000Z';
const NOW = '2026-09-25T15:00:00.000Z';
const COOLER_ART = 'https://is1-ssl.mzstatic.com/image/thumb/Music221/v4/df/9a/61/df9a6112-181b-a6a5-49d2-564dae0aea8c/142620235743.jpg/600x600bb.jpg';

// The real Paper Lanterns cover (clone cover-cache-small/94c890aa…), resized to
// 48×48 by PIL — the exact input SP/design/glass/wells.py reads, which gives
// [(248.3, 0.129, 0.44), (353.7, 0.17, 0.22)].
const COOLER_48_PNG = Buffer.from([
  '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',
  'SuQmCC'
].join(''), 'base64');

const WAVE1 = {
  BRIEFING: ['WEEKLY'],
  COLLECTION: ['STATUS', 'QUEUE', 'COVERAGE', 'LEDGER', 'SCHEDULE'],
  POSTS: ['PERFORMANCE'],
  THEME: ['A11Y'],
  COVER: ['WELLS'],
};
const INVOKE = [];
for (const [ns, keys] of Object.entries(WAVE1)) for (const k of keys) INVOKE.push(CHANNELS[ns][k]);

let _n = 0;
function freshDb() {
  closeDatabase();
  _n += 1;
  bootstrap(path.join(TEST_BASE, `t-${_n}.sqlite`));
  return getDb();
}
process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

function seed(db) {
  const acct = db.prepare('INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?,?,?,?,?)');
  acct.run(MAX, 'Elias Thorne', null, TS, TS);
  acct.run(DELIA, 'Delia Marsh', null, TS, TS);
  acct.run(GONE, 'Archived shell', TS, TS, TS);
  const plat = db.prepare(`INSERT INTO account_platforms (account_id, platform_key, base_platform, username, enabled, created_at, updated_at)
      VALUES (?,?,?,?,1,?,?)`);
  for (const p of ['instagram', 'facebook', 'tiktok', 'youtube']) plat.run(MAX, p, p, 'eliasthorne', TS, TS);
  plat.run(DELIA, 'instagram', 'instagram', 'deliamarsh', TS, TS);
  const run = db.prepare(`INSERT INTO scrape_runs (id, account_id, platform_key, base_platform, run_type, status, started_at, finished_at)
      VALUES (?,?,?,?,?,?,?,?)`);
  run.run('r1', MAX, 'instagram', 'instagram', 'scrape', 'success', '2026-09-21T16:00:00.000Z', '2026-09-21T16:02:00.000Z');
  run.run('r2', DELIA, 'instagram', 'instagram', 'scheduled', 'success', '2026-09-24T16:00:00.000Z', '2026-09-24T16:01:00.000Z');
  // Real clone rows (Elias's Voice/Dubré clip, Delia's 9/11 IG reel).
  const rows = [
    [1631, MAX, 'facebook', 'video', '2026-09-14T05:00:00.000Z', 492630],
    [1644, MAX, 'tiktok', 'short', '2026-09-19T19:27:06.000Z', 69274],
    [1646, MAX, 'youtube', 'short', '2026-09-16T03:01:11Z', 627007],
    [1651, MAX, 'instagram', 'reel', '2026-09-15T18:06:30.000Z', 4221780],
    [1640, DELIA, 'instagram', 'reel', '2026-09-11T17:13:55.000Z', 215],
  ];
  for (const [id, acctId, p, type, pub, views] of rows) {
    db.prepare(`INSERT INTO posts (id, account_id, platform_key, base_platform, external_post_id, canonical_key,
        post_type, caption, published_at, indexed_at) VALUES (?,?,?,?,?,?,?,?,?,?)`)
      .run(id, acctId, p, p, `ext-${id}`, `ck-${id}`, type, 'singing with raphael dubré', pub, TS);
    db.prepare('INSERT INTO post_metric_points (post_id, account_id, captured_at, views) VALUES (?,?,?,?)')
      .run(id, acctId, '2026-09-21T18:05:00.000Z', views);
  }
  const rel = db.prepare(`INSERT INTO releases (id, account_id, title, release_type, release_date, canonical_key, payload_json, created_at, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?)`);
  rel.run('a5d9e8ea-b200-4c31-bb1b-4686176d515c', MAX, 'Paper Lanterns', 'single', '2025-12-05T00:00:00Z', 'ck-cooler',
    JSON.stringify({ artworkUrl: COOLER_ART }), TS, TS);
  rel.run('23de115c-cc0f-4b98-a05b-c5016c84955b', MAX, 'Paper Lanterns - Single', 'single', '2025-12-05T00:00:00Z', 'ck-cooler-single',
    JSON.stringify({ source: 'extension' }), TS, TS);
  rel.run('rel-gone', GONE, 'Archived song', 'single', null, 'ck-gone', JSON.stringify({ artworkUrl: COOLER_ART }), TS, TS);
  rel.run('rel-broken', MAX, 'Broken cover', 'single', null, 'ck-broken', JSON.stringify({ artworkUrl: 'https://example.invalid/broken.jpg' }), TS, TS);
}

const changes = (db) => db.prepare('SELECT total_changes() AS n').get().n;

function seams(db, extra = {}) {
  H._setWave1ReadSeamsForTests({ db, now: NOW, userDataDir: TEST_BASE, nativeTheme: null, ...extra });
}

// ── 1 · lock-step ──────────────────────────────────────────────────────────

test('1 · contract, preload constants, preload methods and handlers are in lock-step', () => {
  assert.deepEqual(CHANNELS.BRIEFING, { WEEKLY: 'briefing:weekly' });
  assert.deepEqual(CHANNELS.COLLECTION, {
    STATUS: 'collection:status', QUEUE: 'collection:queue', COVERAGE: 'collection:coverage',
    LEDGER: 'collection:ledger', SCHEDULE: 'collection:schedule',
  });
  assert.deepEqual(CHANNELS.POSTS, { PERFORMANCE: 'posts:performance' });
  assert.deepEqual(CHANNELS.THEME, { A11Y: 'theme:a11y', A11Y_CHANGED: 'theme:a11y:changed' });
  assert.deepEqual(CHANNELS.COVER, { WELLS: 'cover:wells' });
  const preload = fs.readFileSync(path.join(ROOT, 'electron', 'preload.js'), 'utf8');
  for (const ns of [...Object.keys(WAVE1)]) {
    for (const [key, ch] of Object.entries(CHANNELS[ns])) {
      assert.match(preload, new RegExp(`${key}:\\s*'${ch}'`), `preload constant ${ns}.${key}`);
      assert.match(preload, new RegExp(`C\\.${ns}\\.${key}\\b`), `a preload method uses ${ns}.${key}`);
    }
  }
  for (const ch of INVOKE) assert.equal(typeof registeredHandlers.get(ch), 'function', `handler for ${ch}`);
  assert.equal(registeredHandlers.has(CHANNELS.THEME.A11Y_CHANGED), false, 'the push channel has no handler');
  assert.match(preload, /onA11y:\s*\(cb\)\s*=>\s*_subscribe\(C\.THEME\.A11Y_CHANGED, cb\)/);
  for (const ns of ['briefing', 'collection', 'posts', 'theme', 'cover']) {
    assert.match(preload, new RegExp(`\\n  ${ns}: \\{`), `window.api.${ns}`);
  }
  // The renderer's feature-detected bridges (theme.js, components/ambient.js)
  // resolve against exactly these names.
  assert.match(preload, /a11y:\s*\(\)\s*=>\s*ipcRenderer\.invoke\(C\.THEME\.A11Y\)/);
  assert.match(preload, /wells:\s*\(releaseId\)\s*=>\s*ipcRenderer\.invoke\(C\.COVER\.WELLS, releaseId\)/);
});

// ── 2 · refusals are answers ───────────────────────────────────────────────

test('2 · a non-app sender is refused with { code: E_SENDER } on every channel, nothing thrown', async () => {
  const db = freshDb(); seed(db); seams(db);
  for (const ch of INVOKE) {
    const res = await registeredHandlers.get(ch)(EVIL, MAX);
    assert.equal(res.code, 'E_SENDER', ch);
    assert.equal(typeof res.error, 'string');
  }
  const sub = await registeredHandlers.get(CHANNELS.BRIEFING.WEEKLY)({ senderFrame: { url: 'file:///x/index.html', isMainFrame: false } }, MAX);
  assert.equal(sub.code, 'E_SENDER');
});

test('2 · malformed and unknown accounts are refused before any read', async () => {
  const db = freshDb(); seed(db); seams(db);
  const acctChannels = [CHANNELS.BRIEFING.WEEKLY, CHANNELS.POSTS.PERFORMANCE];
  const optionalChannels = Object.values(CHANNELS.COLLECTION);
  for (const ch of [...acctChannels, ...optionalChannels]) {
    for (const bad of ['../../etc', 'not-a-uuid', 42, {}, '']) {
      const res = await call(ch, bad);
      assert.equal(res.code, 'E_INVALID', `${ch} ${JSON.stringify(bad)}`);
    }
    assert.equal((await call(ch, NOBODY)).code, 'E_UNKNOWN_ACCOUNT', `${ch} unknown`);
    assert.equal((await call(ch, GONE)).code, 'E_UNKNOWN_ACCOUNT', `${ch} archived`);
  }
  for (const ch of acctChannels) {
    assert.equal((await call(ch, null)).code, 'E_INVALID', `${ch} needs an artist`);
  }
});

test('2 · bounded options: every out-of-range option is E_INVALID', async () => {
  const db = freshDb(); seed(db); seams(db);
  const cases = [
    [CHANNELS.BRIEFING.WEEKLY, MAX, []],
    [CHANNELS.BRIEFING.WEEKLY, MAX, 'x'],
    [CHANNELS.BRIEFING.WEEKLY, MAX, { role: 'admin' }],
    [CHANNELS.BRIEFING.WEEKLY, MAX, { lastSeen: 'yesterday' }],
    [CHANNELS.BRIEFING.WEEKLY, MAX, { lastSeen: '2026-02-30' }],
    [CHANNELS.BRIEFING.WEEKLY, MAX, { lastSeen: 1727222400000 }],
    [CHANNELS.COLLECTION.STATUS, null, { appleDemographicsRequired: 'yes' }],
    [CHANNELS.COLLECTION.QUEUE, MAX, [1]],
    [CHANNELS.COLLECTION.COVERAGE, null, { weeks: 0 }],
    [CHANNELS.COLLECTION.COVERAGE, null, { weeks: 27 }],
    [CHANNELS.COLLECTION.COVERAGE, null, { weeks: 2.5 }],
    [CHANNELS.COLLECTION.COVERAGE, null, { width: 100 }],
    [CHANNELS.COLLECTION.COVERAGE, null, { width: 1e9 }],
    [CHANNELS.COLLECTION.COVERAGE, null, { weeks: 12, width: 1600 }],
    [CHANNELS.COLLECTION.LEDGER, null, { weeks: 53 }],
    [CHANNELS.COLLECTION.LEDGER, null, { from: '2026-09-20', to: '2026-09-01' }],
    [CHANNELS.COLLECTION.LEDGER, null, { from: '2024-01-01', to: '2026-09-01' }],
    [CHANNELS.COLLECTION.LEDGER, null, { from: '09/01/2026' }],
    [CHANNELS.POSTS.PERFORMANCE, MAX, { postIds: [] }],
    [CHANNELS.POSTS.PERFORMANCE, MAX, { postIds: [0] }],
    [CHANNELS.POSTS.PERFORMANCE, MAX, { postIds: ['1651'] }],
    [CHANNELS.POSTS.PERFORMANCE, MAX, { postIds: Array.from({ length: 201 }, (_, i) => i + 1) }],
    [CHANNELS.POSTS.PERFORMANCE, MAX, { groups: [] }],
    [CHANNELS.POSTS.PERFORMANCE, MAX, { groups: [[1651], 7] }],
    [CHANNELS.POSTS.PERFORMANCE, MAX, { groups: Array.from({ length: 101 }, (_, i) => [i + 1]) }],
    [CHANNELS.POSTS.PERFORMANCE, MAX, { groups: Array.from({ length: 11 }, (_, g) => Array.from({ length: 50 }, (_, i) => g * 50 + i + 1)) }],
    [CHANNELS.POSTS.PERFORMANCE, MAX, { postIds: [1651], recent: 5 }],
    [CHANNELS.POSTS.PERFORMANCE, MAX, { recent: 0 }],
    [CHANNELS.POSTS.PERFORMANCE, MAX, { recent: 201 }],
    [CHANNELS.POSTS.PERFORMANCE, MAX, { platform: 'instagram' }],
    [CHANNELS.POSTS.PERFORMANCE, MAX, { platform: ['Instagram; DROP'] }],
    [CHANNELS.POSTS.PERFORMANCE, MAX, { asOf: 'last week' }],
    [CHANNELS.COVER.WELLS, '../../etc/passwd'],
    [CHANNELS.COVER.WELLS, 42],
    [CHANNELS.COVER.WELLS, ''],
  ];
  for (const [ch, ...args] of cases) {
    const res = await call(ch, ...args);
    assert.equal(res.code, 'E_INVALID', `${ch} ${JSON.stringify(args).slice(0, 80)} → ${JSON.stringify(res).slice(0, 120)}`);
    assert.equal(typeof res.error, 'string');
  }
  assert.equal((await call(CHANNELS.COVER.WELLS, 'no-such-release')).code, 'E_UNKNOWN_RELEASE');
  assert.equal((await call(CHANNELS.COVER.WELLS, 'rel-gone')).code, 'E_UNKNOWN_RELEASE', 'an archived artist\'s release');
});

test('2 · no database: E_NO_DB, still an answer', async () => {
  H._setWave1ReadSeamsForTests({ db: null, now: NOW, nativeTheme: null });
  for (const [ch, ...args] of [
    [CHANNELS.BRIEFING.WEEKLY, MAX], [CHANNELS.COLLECTION.STATUS, null], [CHANNELS.COLLECTION.SCHEDULE, MAX],
    [CHANNELS.POSTS.PERFORMANCE, MAX], [CHANNELS.COVER.WELLS, 'a5d9e8ea-b200-4c31-bb1b-4686176d515c'],
  ]) {
    const res = await call(ch, ...args);
    assert.equal(res.code, 'E_NO_DB', ch);
  }
  // A malformed request is refused as malformed even with no database.
  assert.equal((await call(CHANNELS.POSTS.PERFORMANCE, MAX, { recent: -1 })).code, 'E_INVALID');
});

// ── 3 · no write path ──────────────────────────────────────────────────────

test('3 · every channel, run for real, writes nothing', async () => {
  const db = freshDb(); seed(db);
  fs.mkdirSync(path.join(TEST_BASE, 'cover-cache-small'), { recursive: true });
  const key = crypto.createHash('sha1').update(COOLER_ART).digest('hex');
  fs.writeFileSync(path.join(TEST_BASE, 'cover-cache-small', `${key}.png`), COOLER_48_PNG);
  seams(db, { decodeCover: (file) => H._decodePngRgba(fs.readFileSync(file)), settings: { autoScrapeEnabled: false } });
  const before = changes(db);
  const answers = [
    await call(CHANNELS.BRIEFING.WEEKLY, MAX, { role: 'reader', lastSeen: '2026-09-20T12:00:00Z' }),
    await call(CHANNELS.BRIEFING.WEEKLY, DELIA),
    await call(CHANNELS.COLLECTION.STATUS, null),
    await call(CHANNELS.COLLECTION.STATUS, MAX, { appleDemographicsRequired: false }),
    await call(CHANNELS.COLLECTION.QUEUE, null),
    await call(CHANNELS.COLLECTION.COVERAGE, MAX, { width: 1600 }),
    await call(CHANNELS.COLLECTION.COVERAGE, null, { weeks: 8 }),
    await call(CHANNELS.COLLECTION.LEDGER, null, { weeks: 4 }),
    await call(CHANNELS.COLLECTION.LEDGER, DELIA, { from: '2026-09-01', to: '2026-09-25' }),
    await call(CHANNELS.COLLECTION.SCHEDULE, null),
    await call(CHANNELS.POSTS.PERFORMANCE, MAX),
    await call(CHANNELS.POSTS.PERFORMANCE, MAX, { groups: [[1631, 1644, 1646, 1651]], asOf: '2026-09-22' }),
    await call(CHANNELS.THEME.A11Y),
    await call(CHANNELS.COVER.WELLS, 'a5d9e8ea-b200-4c31-bb1b-4686176d515c'),
  ];
  for (const a of answers) assert.equal(a && a.error, undefined, JSON.stringify(a).slice(0, 200));
  assert.equal(changes(db), before, 'total_changes() moved: a wave-1 read wrote to the database');
  const brief = answers[0];
  assert.equal(brief.ok, true);
  assert.equal(brief.artist.name, 'Elias Thorne');
  assert.equal(answers[2].artists.length, 2, 'all live artists, never the archived shell');
  assert.equal(answers[3].artists.length, 1);
  assert.equal(answers[5].weeks.length, Math.min(26, Math.floor((1600 - 250 - 130) / 44)), 'DESIGN-1.6 §5.8 weeks-for-width, capped at 26');
  assert.equal(answers[6].weeks.length, 8);
  assert.deepEqual(answers[8].window, { from: '2026-09-01', to: '2026-09-25', weeks: 12 });
});

test('3 · the wave-1 handler block has no write verb, no fetch and no collection call', () => {
  const src = fs.readFileSync(path.join(ROOT, 'electron', 'ipc-handlers.js'), 'utf8');
  const start = src.indexOf('// 1.6 WAVE-1 READS (optimize-16 w1c, unit 1.9');
  const end = src.indexOf('function registerIpcHandlers()');
  assert.ok(start > 0 && end > start, 'wave-1 block found');
  const block = src.slice(start, end).replace(/^\s*\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
  for (const re of [/\bINSERT\b/i, /\bUPDATE\s+\w+\s+SET\b/i, /\bDELETE\s+FROM\b/i, /\bREPLACE\s+INTO\b/i,
    /\.run\(/, /\.exec\(/, /writeFile|appendFile|mkdirSync|renameSync|unlinkSync|rmSync/, /\bfetch\(/,
    /require\(['"](?:https?|net)['"]\)/, /scraper-runner|runScraper|scrape-gate|withLock\(/, /\.send\((?!CHANNELS\.THEME\.A11Y_CHANGED)/]) {
    assert.doesNotMatch(block, re, `wave-1 block matches ${re}`);
  }
});

// ── 4 · the clock ──────────────────────────────────────────────────────────

test('4 · the clock is the main process\'s: a renderer `now` is ignored', async () => {
  const db = freshDb(); seed(db); seams(db);
  const status = await call(CHANNELS.COLLECTION.STATUS, null, { now: '2020-01-01' });
  assert.equal(status.now, '2026-09-25');
  assert.equal(status.nowBasis, 'caller');
  const brief = await call(CHANNELS.BRIEFING.WEEKLY, MAX, { now: '2020-01-01' });
  assert.equal(brief.now, '2026-09-25');
  const src = fs.readFileSync(path.join(ROOT, 'electron', 'ipc-handlers.js'), 'utf8');
  assert.match(src, /function _w1Now\(\) \{[\s\S]*?return new Date\(\)\.toISOString\(\);/);
});

// ── 5 · settings subset ────────────────────────────────────────────────────

test('5 · only the five schedule settings reach the collection read models', async () => {
  const db = freshDb(); seed(db);
  const SECRET = 'sk-live-THIS-MUST-NEVER-CROSS';
  seams(db, { settings: { autoScrapeEnabled: false, autoScrapeHour: 11, autoScrapePerArtist: { [MAX]: false },
    apifyToken: SECRET, youtubeApiKey: SECRET, updateToken: SECRET } });
  for (const ch of [CHANNELS.COLLECTION.SCHEDULE, CHANNELS.COLLECTION.STATUS, CHANNELS.COLLECTION.QUEUE]) {
    const res = await call(ch, null);
    assert.equal(res.error, undefined, ch);
    assert.equal(JSON.stringify(res).includes(SECRET), false, `${ch} leaked a secret`);
  }
  const src = fs.readFileSync(path.join(ROOT, 'electron', 'ipc-handlers.js'), 'utf8');
  assert.match(src, /WAVE1_SCHEDULE_SETTING_KEYS = Object\.freeze\(\[\s*'autoScrapeEnabled', 'autoScrapeHour', 'autoScrapePerArtist', 'teamSyncEnabled', 'workspaceTimezone',\s*\]\)/);
  // Elias is excluded by the per-artist switch: his collectors say so.
  const status = await call(CHANNELS.COLLECTION.STATUS, MAX);
  assert.equal(status.artists[0].accountId, MAX);
});

// ── 6 · posts:performance ──────────────────────────────────────────────────

test('6 · posts:performance: another artist\'s post is missing, never judged; groups answer lead and best', async () => {
  const db = freshDb(); seed(db); seams(db);
  const res = await call(CHANNELS.POSTS.PERFORMANCE, MAX, { postIds: [1651, 1640, 999999] });
  assert.equal(res.ok, true);
  assert.deepEqual(res.missing.sort(), [1640, 999999]);
  assert.deepEqual(res.results.map((r) => r.postId), [1651]);
  assert.equal(res.groups, null);
  const grouped = await call(CHANNELS.POSTS.PERFORMANCE, MAX, { groups: [[1631, 1644, 1646, 1651]] });
  assert.equal(grouped.results.length, 4);
  assert.equal(grouped.groups.length, 1);
  assert.equal(grouped.groups[0].lead.postId, 1651, 'lead = the largest single-platform figure (Instagram)');
  assert.equal(grouped.rule.windowDays, 90);
});

test('6 · an artist with no uploads gets an empty answer, not every upload', async () => {
  const db = freshDb(); seed(db); seams(db);
  db.prepare('UPDATE posts SET deleted_at = ? WHERE account_id = ?').run(TS, DELIA);
  const res = await call(CHANNELS.POSTS.PERFORMANCE, DELIA);
  assert.deepEqual(res.results, []);
  const onlyForeign = await call(CHANNELS.POSTS.PERFORMANCE, DELIA, { postIds: [1651] });
  assert.deepEqual(onlyForeign.results, [], 'Elias\'s post is not judged for Delia');
  assert.deepEqual(onlyForeign.missing, [1651]);
  const recent = await call(CHANNELS.POSTS.PERFORMANCE, MAX, { recent: 2 });
  assert.deepEqual(recent.results.map((r) => r.postId), [1644, 1646], 'the two most recently published');
  const ig = await call(CHANNELS.POSTS.PERFORMANCE, MAX, { recent: 5, platform: ['instagram'] });
  assert.deepEqual(ig.results.map((r) => r.postId), [1651]);
});

// ── 7 · theme:a11y ─────────────────────────────────────────────────────────

test('7 · theme:a11y reads nativeTheme; an unreported value is null, never false', async () => {
  const db = freshDb(); seams(db, { nativeTheme: { prefersReducedTransparency: true, shouldUseHighContrastColors: false } });
  assert.deepEqual(await call(CHANNELS.THEME.A11Y), {
    reducedTransparency: true, increasedContrast: false, reduceTransparency: true, increaseContrast: false,
  });
  seams(db, { nativeTheme: {} });
  assert.deepEqual(await call(CHANNELS.THEME.A11Y), {
    reducedTransparency: null, increasedContrast: null, reduceTransparency: null, increaseContrast: null,
  });
  seams(db, { nativeTheme: null });
  assert.equal((await call(CHANNELS.THEME.A11Y)).reducedTransparency, null);
});

test('7 · the push fires only when Reduce Transparency or Increase Contrast changed', () => {
  const nt = { prefersReducedTransparency: false, shouldUseHighContrastColors: false, shouldUseDarkColors: false };
  H._setWave1ReadSeamsForTests({ nativeTheme: nt });
  sent.length = 0;
  const win = (destroyed) => ({ isDestroyed: () => destroyed, webContents: { send: (ch, v) => sent.push([ch, v, destroyed]) } });
  liveWindows = [win(false), win(true)];
  assert.equal(H._onNativeThemeUpdated(), true, 'first reading after a reset is new');
  nt.shouldUseDarkColors = true; // dark mode alone is not an a11y change
  assert.equal(H._onNativeThemeUpdated(), false);
  nt.prefersReducedTransparency = true;
  assert.equal(H._onNativeThemeUpdated(), true);
  assert.equal(H._onNativeThemeUpdated(), false);
  assert.equal(sent.length, 2, 'one send per change, destroyed windows skipped');
  assert.deepEqual(sent.map(([ch]) => ch), ['theme:a11y:changed', 'theme:a11y:changed']);
  assert.equal(sent[1][1].reducedTransparency, true);
  assert.equal(sent.every(([, , d]) => d === false), true);
  liveWindows = [];
});

// ── 8 · cover:wells ────────────────────────────────────────────────────────

test('8 · cover:wells reproduces wells.py on the real Paper Lanterns cover, from the local cache only', async () => {
  const db = freshDb(); seed(db);
  const dir = path.join(TEST_BASE, 'wells-cache');
  const key = crypto.createHash('sha1').update(COOLER_ART).digest('hex');
  let decodes = 0;
  seams(db, { userDataDir: dir, decodeCover: (file) => { decodes += 1; return H._decodePngRgba(fs.readFileSync(file)); } });
  const cooler = 'a5d9e8ea-b200-4c31-bb1b-4686176d515c';
  const miss = await call(CHANNELS.COVER.WELLS, cooler);
  assert.deepEqual(miss, { ok: true, releaseId: cooler, key, wells: null, candidates: [], reason: 'no_cached_cover' });
  fs.mkdirSync(path.join(dir, 'cover-cache-small'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'cover-cache-small', `${key}.png`), COOLER_48_PNG);
  const hit = await call(CHANNELS.COVER.WELLS, cooler);
  assert.equal(hit.reason, null);
  assert.deepEqual(hit.wells, [{ h: 248.3, c: 0.129, share: 0.44 }, { h: 353.7, c: 0.17, share: 0.22 }]);
  assert.deepEqual(hit.candidates.slice(0, 2), hit.wells);
  assert.ok(hit.candidates.length > 2 && hit.candidates.length <= 8, 'further bins for the olive replacement');
  assert.equal(decodes, 1);
  await call(CHANNELS.COVER.WELLS, cooler);
  assert.equal(decodes, 1, 'cached by cover sha1');
  const twin = await call(CHANNELS.COVER.WELLS, '23de115c-cc0f-4b98-a05b-c5016c84955b');
  assert.deepEqual([twin.reason, twin.wells, twin.key], ['no_artwork', null, null]);
  const brokenKey = crypto.createHash('sha1').update('https://example.invalid/broken.jpg').digest('hex');
  fs.writeFileSync(path.join(dir, 'cover-cache-small', `${brokenKey}.jpg`), Buffer.from('not an image'));
  const broken = await call(CHANNELS.COVER.WELLS, 'rel-broken');
  assert.deepEqual([broken.reason, broken.wells], ['undecodable', null]);
});

test('8 · cover:wells never fetches: the handler has no network path', () => {
  const src = fs.readFileSync(path.join(ROOT, 'electron', 'ipc-handlers.js'), 'utf8');
  const body = src.slice(src.indexOf('function _coverWellsForRelease'), src.indexOf('// ── posts:performance'))
    .replace(/^\s*\/\/.*$/gm, '');
  assert.doesNotMatch(body, /fetch|https?\.get|net\.request|MEDIA\.COVER/);
});

// ── 9 · the PNG reader ─────────────────────────────────────────────────────

function crc32(buf) {
  let c = ~0;
  for (const b of buf) { c ^= b; for (let k = 0; k < 8; k += 1) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); }
  return (~c) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(width, height, ctype, rows, { depth = 8, interlace = 0 } = {}) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = depth; ihdr[9] = ctype; ihdr[12] = interlace;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))]);
}
function paeth(a, b, c) {
  const p = a + b - c; const pa = Math.abs(p - a); const pb = Math.abs(p - b); const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : (pb <= pc ? b : c);
}
function encodeRows(pixels, width, height, ch) {
  const stride = width * ch;
  const rows = [];
  for (let y = 0; y < height; y += 1) {
    const f = y % 5; // every filter type in turn
    const row = Buffer.alloc(stride + 1); row[0] = f;
    for (let x = 0; x < stride; x += 1) {
      const cur = pixels[y * stride + x];
      const left = x >= ch ? pixels[y * stride + x - ch] : 0;
      const up = y > 0 ? pixels[(y - 1) * stride + x] : 0;
      const ul = y > 0 && x >= ch ? pixels[(y - 1) * stride + x - ch] : 0;
      const pred = [0, left, up, (left + up) >> 1, paeth(left, up, ul)][f];
      row[x + 1] = (cur - pred) & 0xff;
    }
    rows.push(row);
  }
  return rows;
}

test('9 · the PNG reader undoes every filter type exactly, RGBA and RGB', () => {
  const w = 7; const h = 10;
  for (const ch of [4, 3]) {
    const pixels = Buffer.alloc(w * h * ch);
    for (let i = 0; i < pixels.length; i += 1) pixels[i] = (i * 73 + (i >> 3) * 29) & 0xff;
    const out = H._decodePngRgba(png(w, h, ch === 4 ? 6 : 2, encodeRows(pixels, w, h, ch)));
    assert.deepEqual([out.width, out.height, out.channels], [w, h, ch]);
    assert.equal(Buffer.compare(out.data, pixels), 0, `channels ${ch}`);
  }
  const rows = [Buffer.from([0, 1, 2, 3])];
  assert.equal(H._decodePngRgba(png(1, 1, 2, rows, { depth: 16 })), null, '16-bit refused');
  assert.equal(H._decodePngRgba(png(1, 1, 3, rows)), null, 'palette refused');
  assert.equal(H._decodePngRgba(png(1, 1, 2, rows, { interlace: 1 })), null, 'interlaced refused');
  assert.equal(H._decodePngRgba(Buffer.from('GIF89a…not a png at all, long enough to read')), null);
  assert.equal(H._decodePngRgba(null), null);
});

test('9 · wells: a transparent or colourless image has no wells; two hues ≥45° apart are both found', () => {
  const grey = Buffer.alloc(4 * 4 * 4, 128);
  assert.deepEqual(H._coverWellsFromPixels(grey, 4, 4, 4), { wells: [], candidates: [] });
  const clear = Buffer.alloc(4 * 4 * 4, 0);
  for (let i = 0; i < 16; i += 1) { clear[i * 4] = 255; clear[i * 4 + 3] = 0; }
  assert.deepEqual(H._coverWellsFromPixels(clear, 4, 4, 4).wells, [], 'alpha 0 pixels are skipped');
  const two = Buffer.alloc(4 * 4 * 3);
  for (let i = 0; i < 16; i += 1) {
    const [r, g, b] = i < 10 ? [40, 90, 220] : [220, 40, 60];
    two[i * 3] = r; two[i * 3 + 1] = g; two[i * 3 + 2] = b;
  }
  const r = H._coverWellsFromPixels(two, 4, 4, 3);
  assert.equal(r.wells.length, 2);
  assert.ok(r.wells[0].share > r.wells[1].share, 'the heavier bin first');
  const d = Math.abs(r.wells[0].h - r.wells[1].h) % 360;
  assert.ok(Math.min(d, 360 - d) >= 45);
});

// ── 10 · G-TL ──────────────────────────────────────────────────────────────

test('10 · G-TL: the macOS traffic lights sit on the y = 35 centreline; nothing else in the window options moved', () => {
  const src = fs.readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8');
  assert.match(src, /\? \{ titleBarStyle: 'hiddenInset', trafficLightPosition: \{ x: 10, y: 28 \} \}\n\s*: \{ roundedCorners: false \}/);
  const code = src.replace(/^\s*\/\/.*$/gm, '');
  assert.equal((code.match(/trafficLightPosition/g) || []).length, 1, 'one placement, macOS branch only');
  assert.match(src, /const isMac = process\.platform === 'darwin';/);
  for (const keep of ['width: 1440,', 'height: 900,', 'minWidth: 900,', 'minHeight: 600,',
    // release-18 (shell unit): the launch ground follows the appearance
    // (tests/r18-shell-menu.test.js pins the choice), '#0d1117' only on failure.
    'backgroundColor: (() => {', "return '#0d1117'; }",
    'nodeIntegration: false,', 'contextIsolation: true,', 'sandbox: true,']) {
    assert.ok(src.includes(keep), `window option kept: ${keep}`);
  }
});

// ── 11 · verifier minors (2026-09-25 optimize-16 w1c fix round) ─────────────

test('11 · posts:performance: every requested id is judged or named in missing with its reason (a catalog row is "not a live upload")', async () => {
  const db = freshDb(); seed(db);
  // Elias's Spotify "post" 138 on the clone is a catalog row (a release), not an upload.
  db.prepare(`INSERT INTO posts (id, account_id, platform_key, base_platform, external_post_id, canonical_key,
      post_type, caption, published_at, indexed_at) VALUES (?,?,?,?,?,?,?,?,?,?)`)
    .run(138, MAX, 'spotify', 'spotify', 'ext-138', 'ck-138', null, 'Paper Lanterns', '2025-12-05T00:00:00.000Z', TS);
  db.prepare('UPDATE posts SET deleted_at = ? WHERE id = ?').run(TS, 1644);
  seams(db);
  const res = await call(CHANNELS.POSTS.PERFORMANCE, MAX, { postIds: [138, 1651, 1644, 1640, 999999] });
  assert.deepEqual(res.results.map((r) => r.postId), [1651]);
  assert.deepEqual(res.missing, [138, 1644, 1640, 999999]);
  assert.deepEqual(res.missingReasons, [
    { postId: 138, reason: 'not a live upload' },
    { postId: 1644, reason: 'deleted' },
    { postId: 1640, reason: 'not found for this artist' },
    { postId: 999999, reason: 'not found for this artist' },
  ]);
  // Nothing requested is silently dropped: results + missing cover the request exactly once.
  const answered = res.results.map((r) => r.postId).concat(res.missing).sort((a, b) => a - b);
  assert.deepEqual(answered, [138, 1640, 1644, 1651, 999999]);
  // A group naming the catalog row: it is named, never a member.
  const g = await call(CHANNELS.POSTS.PERFORMANCE, MAX, { groups: [[138, 1651]] });
  assert.deepEqual(g.missingReasons, [{ postId: 138, reason: 'not a live upload' }]);
  assert.equal(g.groups[0].lead.postId, 1651);
  assert.equal(g.groups[0].uploads.length, 1);
  // The platform filter narrows what is judged; a requested id it leaves out is named too.
  const p = await call(CHANNELS.POSTS.PERFORMANCE, MAX, { postIds: [1651, 1646], platform: ['instagram'] });
  assert.deepEqual(p.results.map((r) => r.postId), [1651]);
  assert.deepEqual(p.missingReasons, [{ postId: 1646, reason: 'not on the requested platforms' }]);
  // The recent list never had catalog rows and names nothing missing.
  const recent = await call(CHANNELS.POSTS.PERFORMANCE, MAX, { recent: 10 });
  assert.ok(!recent.results.some((r) => r.postId === 138));
  assert.deepEqual([recent.missing, recent.missingReasons], [[], []]);
});

test('11 · cover:wells: "undecodable" is never cached (the next call decodes again); decoded results are', async () => {
  const db = freshDb(); seed(db);
  const dir = path.join(TEST_BASE, 'wells-undecodable');
  const key = crypto.createHash('sha1').update(COOLER_ART).digest('hex');
  fs.mkdirSync(path.join(dir, 'cover-cache-small'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'cover-cache-small', `${key}.png`), COOLER_48_PNG);
  let decodes = 0;
  let broken = true;
  seams(db, { userDataDir: dir, decodeCover: (file) => { decodes += 1; return broken ? null : H._decodePngRgba(fs.readFileSync(file)); } });
  const cooler = 'a5d9e8ea-b200-4c31-bb1b-4686176d515c';
  assert.equal((await call(CHANNELS.COVER.WELLS, cooler)).reason, 'undecodable');
  assert.equal((await call(CHANNELS.COVER.WELLS, cooler)).reason, 'undecodable');
  assert.equal(decodes, 2, 'an undecodable answer is not served from the cache');
  broken = false; // e.g. the half-written file was completed by the next paint
  const hit = await call(CHANNELS.COVER.WELLS, cooler);
  assert.equal(hit.reason, null);
  assert.deepEqual(hit.wells, [{ h: 248.3, c: 0.129, share: 0.44 }, { h: 353.7, c: 0.17, share: 0.22 }]);
  assert.equal(decodes, 3);
  await call(CHANNELS.COVER.WELLS, cooler);
  assert.equal(decodes, 3, 'a decoded result is cached by cover sha1');
  // A decoded cover with no colour is a property of those bytes: cached too.
  const greyKey = crypto.createHash('sha1').update('https://example.invalid/broken.jpg').digest('hex');
  fs.writeFileSync(path.join(dir, 'cover-cache-small', `${greyKey}.png`), Buffer.from('grey'));
  let greyDecodes = 0;
  seams(db, { userDataDir: dir, decodeCover: () => { greyDecodes += 1; return { data: Buffer.alloc(4 * 4 * 4, 128), width: 4, height: 4, channels: 4 }; } });
  assert.equal((await call(CHANNELS.COVER.WELLS, 'rel-broken')).reason, 'no_colour');
  assert.equal((await call(CHANNELS.COVER.WELLS, 'rel-broken')).reason, 'no_colour');
  assert.equal(greyDecodes, 1);
});

test('11 · collection:ledger: `to` is at most today (Central day); one day ahead is clamped, later is E_INVALID', async () => {
  const db = freshDb(); seed(db); seams(db); // NOW 2026-09-25T15:00Z = Sep 25 in Central
  const today = await call(CHANNELS.COLLECTION.LEDGER, null, { from: '2026-09-01', to: '2026-09-25' });
  assert.equal(today.error, undefined, JSON.stringify(today).slice(0, 160));
  assert.equal(today.window.to, '2026-09-25');
  const ahead = await call(CHANNELS.COLLECTION.LEDGER, null, { from: '2026-09-01', to: '2026-09-26' });
  assert.equal(ahead.error, undefined);
  assert.equal(ahead.window.to, '2026-09-25', 'a renderer day already turned is clamped to today');
  for (const bad of [{ to: '2026-09-27' }, { to: '2027-01-01' }, { from: '2026-09-01', to: '2099-12-31' }, { from: '2026-10-01' }]) {
    const res = await call(CHANNELS.COLLECTION.LEDGER, null, bad);
    assert.equal(res.code, 'E_INVALID', JSON.stringify(bad));
    assert.equal(typeof res.error, 'string');
  }
  // Today is the CENTRAL day: at 03:00Z on Sep 26 it is still Sep 25 in Kansas City.
  seams(db, { now: '2026-09-26T03:00:00.000Z' });
  assert.equal((await call(CHANNELS.COLLECTION.LEDGER, null, { to: '2026-09-27' })).code, 'E_INVALID');
  const late = await call(CHANNELS.COLLECTION.LEDGER, null, { from: '2026-09-01', to: '2026-09-26' });
  assert.equal(late.window.to, '2026-09-25');
});
