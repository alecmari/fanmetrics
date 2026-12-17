'use strict';

// post-refresh-ipc.test.js — P4-3 single-post refresh, end-to-end handler tests.
//
// v2:postDetail:refresh (electron/ipc-handlers.js, registered inside
// _registerV2Handlers) reuses src/scrapers/post-refresh.js's refreshPost()
// (previously fully implemented + tested but never reachable from any IPC
// channel — see docs/v5-redesign/ARCHAEOLOGY.md) plus the runner's
// per-base withSharedSession lock and a per-(account, platform_key) debounce
// Set (mirrors scrape:refresh's own _refreshDebounce). This file exercises
// the handler itself against a real seeded SQLite DB (mirrors the harness
// tests/v2-ipc-wiring.test.js and tests/health-ipc.test.js already use) with
// src/scrapers/post-refresh stubbed so no real browser/network call fires.
//
// Coverage:
//   1. Success path — refreshPost's metrics are written as a NEW
//      post_metric_points row (idempotent per capturedAt) and returned.
//   2. Facebook soft-skip — { ok:true, skipped:true, hint } surfaces, never
//      { error }, and writes NO metric point (mirrors post-refresh.js's own
//      B2 contract).
//   3. Unsupported platform (e.g. spotify) — refreshPost throws, handler
//      returns { error } (never crashes).
//   4. Unknown post id / wrong account — { error }, never a throw across IPC.
//   5. Disabled platform on the account — { error }, refreshPost never called.
//   6. Debounce — a second concurrent call for the SAME (account, platform)
//      while the first is still in flight is rejected with { error }; a
//      DIFFERENT platform on the same account is NOT blocked (this is the
//      rate-limit posture SUP-6..9 requires: no unbounded concurrent browser
//      launches for the SAME platform, but unrelated platforms stay parallel).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'post-refresh-ipc-'));

function stubCache(specifier, exports) {
  try {
    const resolved = require.resolve(specifier);
    require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports };
  } catch (_) { /* optional dep */ }
}

stubCache('electron-log', { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} });

const registeredHandlers = new Map();
const mockIpcMain = {
  handle: (channel, fn) => registeredHandlers.set(channel, fn),
  on: () => {},
  removeAllListeners: () => {},
};

stubCache('electron', {
  ipcMain: mockIpcMain,
  BrowserWindow: { getAllWindows: () => [], fromWebContents: () => null },
  shell: { openExternal: async () => {} },
  app: {
    getPath: () => TEST_BASE,
    getVersion: () => '0.0.0-test',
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

// Mutable accounts fixture — tests below set _accountsFixture before each
// scenario so the handler's store.loadAccounts() call resolves the platform
// config (username, enabled) it needs.
let _accountsFixture = { accounts: [], revision: 0 };

// P4-FIX-2: updatePostInIndex is a REAL (non-stubbed-away) read-modify-write
// against a real post-index.json under TEST_BASE, mirroring post-index-
// store.js's actual contract exactly (merge onto the existing entry, stamp
// lastRefreshed/lastSeen, return null if the key isn't present, then mirror
// into SQLite via the REAL — unstubbed — posts-mirror module). A no-op stub
// here would have hidden the exact bug this fix addresses: the handler
// previously never touched post-index.json at all.
const { KEY_SEP } = require(path.resolve(__dirname, '../electron/v2/db/helpers/canonical-key'));
function _postIndexPath(accountId) {
  const dir = path.join(TEST_BASE, 'analytics-data', accountId);
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, 'post-index.json');
}
function _readPostIndex(accountId) {
  const p = _postIndexPath(accountId);
  if (!fs.existsSync(p)) return {};
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (_) { return {}; }
}
function seedPostIndexEntry(accountId, platformKey, externalId, entry) {
  const index = _readPostIndex(accountId);
  index[`${platformKey}${KEY_SEP}${externalId}`] = entry;
  fs.writeFileSync(_postIndexPath(accountId), JSON.stringify(index, null, 2));
}
async function realUpdatePostInIndex(accountId, postKey, updates) {
  const index = _readPostIndex(accountId);
  if (!index[postKey]) return null;
  index[postKey] = {
    ...index[postKey],
    ...updates,
    lastRefreshed: new Date().toISOString(),
    lastSeen: new Date().toISOString(),
  };
  fs.writeFileSync(_postIndexPath(accountId), JSON.stringify(index, null, 2));
  const nulIdx = postKey.indexOf(KEY_SEP);
  if (nulIdx !== -1) {
    const platformFromKey = postKey.slice(0, nulIdx);
    const { mirrorPostUpdate } = require(path.resolve(__dirname, '../electron/v2/ingest/posts-mirror'));
    mirrorPostUpdate(accountId, platformFromKey, index[postKey]);
  }
  return index[postKey];
}

stubCache('../electron/store', {
  loadSettings: () => ({ aiEnabled: false, apifyToken: 'test-token', youtubeApiKey: 'test-key' }),
  loadAccounts: () => _accountsFixture,
  loadLatestData: () => ({}),
  loadHistory: () => [],
  getPostsByDate: () => ({ days: {}, totalPosts: 0 }),
  loadPostIndex: () => ({ posts: {}, lastUpdated: null }),
  updatePostInIndex: realUpdatePostInIndex,
  getBasePlatform: (p) => p.split('_')[0],
  peekCorruptWarnings: () => [],
  drainCorruptWarnings: () => [],
  acknowledgeCorruptFile: () => {},
});

// withSharedSession stubbed as a passthrough that also records calls, so the
// debounce test can assert whether the browser-platform lock path was taken.
const sharedSessionCalls = [];
stubCache('../electron/scraper-runner', {
  runScraper: async () => {}, runAllScrapers: async () => {}, runAllAccounts: async () => {},
  runScheduledScrapes: async () => {}, cancelAllScrapes: () => {}, cancelScrapesForAccount: () => {},
  ALLOWED_PLATFORMS: [],
  withSharedSession: async (base, fn) => {
    sharedSessionCalls.push(base);
    return fn();
  },
});

stubCache('../electron/usage-tracker', {
  logScrapeRun: () => {}, fetchApifyUsage: async () => ({}),
  getYouTubeQuotaEstimate: () => 0, estimateMonthlyCost: () => ({}),
  getFullUsageReport: () => ({}), loadUsageLog: () => [],
  COST_ESTIMATES: {},
});

stubCache('../electron/v2/ingest/scrape-runs-mirror', {
  mirrorInsertRun: () => {}, mirrorFinishRun: () => {}, mirrorInsertRawResult: () => {},
  RUN_TYPE: { scrape: 'scrape', history: 'history', comment: 'comment' },
  STATUS: { running: 'running', success: 'success', failed: 'failed' },
});

stubCache('../electron/store/secret-store', {
  createSecretStore: () => ({ getNamespace: () => ({}), getEntry: () => null, listKeys: () => [] }),
});

stubCache(
  path.resolve(__dirname, '../electron/connections/ipc-handlers'),
  { registerConnectionsHandlers: () => {}, listAllStatuses: () => [] }
);

stubCache(
  path.resolve(__dirname, '../electron/scrape-gate'),
  { withAccountQuiesced: async (_, fn) => fn() }
);

// src/scrapers/post-refresh — the ONE stub that matters for this file. A
// mutable per-test hook so each scenario can control the return/throw.
let _refreshPostImpl = async () => ({ likes: 100, comments: 5, views: 1000, shares: 2, saves: 1 });
const refreshPostCalls = [];
stubCache(path.resolve(__dirname, '../src/scrapers/post-refresh'), {
  refreshPost: async (platform, post, config) => {
    refreshPostCalls.push({ platform, post, config });
    return _refreshPostImpl(platform, post, config);
  },
});

// ---------------------------------------------------------------------------
// Bootstrap DB + register handlers
// ---------------------------------------------------------------------------

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
bootstrap(path.join(TEST_BASE, 'post-refresh-ipc-test.sqlite'));

const { CHANNELS } = require('../electron/ipc-contract');
const { _registerV2Handlers } = require('../electron/ipc-handlers');
_registerV2Handlers();

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  fs.rmSync(TEST_BASE, { recursive: true, force: true });
});

const MOCK_EVENT = Object.freeze({
  senderFrame: { url: 'file:///app/renderer/index.html', isMainFrame: true },
});

const NOW = new Date().toISOString();
const A1 = 'aaaaaaaa-0000-0000-0000-000000000001';
const A2 = 'aaaaaaaa-0000-0000-0000-000000000002';

function seedAccount(db, id, name) {
  db.prepare(
    'INSERT OR IGNORE INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?)'
  ).run(id, name, null, NOW, NOW);
}

// payload_json mirrors upsertPost's real write path (posts.js:248,
// `jsonStringify(post)` — the FULL original scraped post object, including
// `caption`/`date`/`type`, not just the derived columns) so this fixture
// exercises the SAME payload_json shape production data actually has, rather
// than an unrealistic {} that would mask a payload-merge bug.
function seedPost(db, accountId, platformKey, basePlatform, externalId, opts = {}) {
  const canonicalKey = `${platformKey}\x00${externalId}`;
  const url = opts.url || 'https://example.com/p/1';
  const caption = opts.caption || 'Test post';
  const payload = JSON.stringify({ id: externalId, caption, date: NOW, url, type: opts.type || 'video' });
  db.prepare(`
    INSERT OR IGNORE INTO posts
      (account_id, platform_key, base_platform, external_post_id, canonical_key,
       caption, url, published_at, indexed_at, deleted_at, payload_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(accountId, platformKey, basePlatform, externalId, canonicalKey,
    caption, url, NOW, NOW, opts.deletedAt || null, payload);
  const row = db.prepare('SELECT id FROM posts WHERE canonical_key = ?').get(canonicalKey);
  // Every real SQLite post row originates from a post-index.json entry (the
  // bootstrap-import path mirrors JSON -> SQLite, never the reverse — see
  // electron/v2/import/import-post-index.js). Seed the matching JSON entry
  // here so this fixture reflects that invariant; updatePostInIndex no-ops
  // for a postKey with no JSON entry, which would otherwise mask the very
  // JSON-write behavior these tests need to exercise.
  if (!opts.skipJsonIndex) {
    seedPostIndexEntry(accountId, platformKey, externalId, {
      id: externalId, platform: platformKey, caption, date: NOW, url,
      indexedAt: NOW, lastSeen: NOW,
    });
  }
  return row ? row.id : null;
}

function countMetricPoints(db, postId) {
  return db.prepare('SELECT COUNT(*) AS n FROM post_metric_points WHERE post_id = ?').get(postId).n;
}

const handler = registeredHandlers.get(CHANNELS.V2.POST_DETAIL_REFRESH);

test('v2:postDetail:refresh is registered', () => {
  assert.strictEqual(typeof handler, 'function');
});

test('success: writes a new metric point and returns the refreshed metrics', async () => {
  const db = getDb();
  seedAccount(db, A1, 'Artist One');
  const postId = seedPost(db, A1, 'youtube', 'youtube', 'yt-vid-1');
  _accountsFixture = {
    accounts: [{ id: A1, platforms: { youtube: { enabled: true, username: 'artistone' } } }],
    revision: 0,
  };
  _refreshPostImpl = async () => ({ likes: 42, comments: 3, views: 999, shares: null, saves: null });

  const before = countMetricPoints(db, postId);
  const beforeRow = db.prepare('SELECT caption, published_at, url FROM posts WHERE id = ?').get(postId);
  const res = await handler(MOCK_EVENT, A1, postId);

  assert.strictEqual(res.error, undefined, `expected no error, got ${JSON.stringify(res)}`);
  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.metrics.likes, 42);
  assert.strictEqual(res.metrics.comments, 3);
  assert.strictEqual(res.metrics.views, 999);
  assert.ok(res.metrics.capturedAt, 'capturedAt must be present');
  assert.strictEqual(countMetricPoints(db, postId), before + 1, 'exactly one new metric point written');

  // A single-post metrics refresh must NEVER null out the post's own
  // caption/date/url — upsertPost (inside mirrorPostUpdate) rewrites every
  // post column unconditionally from whatever object it's given, so the
  // handler must seed that object from the EXISTING payload_json rather than
  // a bare {id, metrics} shape (a real bug caught while building this unit).
  const afterRow = db.prepare('SELECT caption, published_at, url FROM posts WHERE id = ?').get(postId);
  assert.strictEqual(afterRow.caption, beforeRow.caption, 'caption must survive a metrics-only refresh');
  assert.strictEqual(afterRow.published_at, beforeRow.published_at, 'published_at must survive a metrics-only refresh');
  assert.strictEqual(afterRow.url, beforeRow.url, 'url must survive a metrics-only refresh');
});

// P4-FIX-2 (verify round 2): the handler previously called posts-mirror's
// mirrorPostUpdate directly, which writes SQLite only — post-index.json (the
// calendar/archive surfaces' data source, and this store's documented source
// of truth) was NEVER updated by a single-post refresh, so a refresh looked
// successful in the toast but reverted to stale data on next read. This test
// asserts the JSON side of the round-trip explicitly so a future edit can't
// silently reintroduce a SQLite-only write path.
test('success: post-index.json is updated with the refreshed metrics (not SQLite-only)', async () => {
  const db = getDb();
  seedAccount(db, A1, 'Artist One');
  const postId = seedPost(db, A1, 'youtube', 'youtube', 'yt-json-sync-check');
  _accountsFixture = {
    accounts: [{ id: A1, platforms: { youtube: { enabled: true, username: 'artistone' } } }],
    revision: 0,
  };
  _refreshPostImpl = async () => ({ likes: 777, comments: 12, views: 5000, shares: 3, saves: 9 });

  const before = _readPostIndex(A1)[`youtube${KEY_SEP}yt-json-sync-check`];
  assert.ok(before, 'fixture must seed a post-index.json entry');
  assert.notStrictEqual(before.likes, 777, 'sanity: seeded entry must not already have the refreshed value');

  const res = await handler(MOCK_EVENT, A1, postId);
  assert.strictEqual(res.error, undefined, `expected no error, got ${JSON.stringify(res)}`);

  const after = _readPostIndex(A1)[`youtube${KEY_SEP}yt-json-sync-check`];
  assert.strictEqual(after.likes, 777, 'post-index.json must reflect the refreshed likes');
  assert.strictEqual(after.comments, 12, 'post-index.json must reflect the refreshed comments');
  assert.strictEqual(after.views, 5000, 'post-index.json must reflect the refreshed views');
  assert.ok(after.lastRefreshed, 'post-index.json entry must carry a lastRefreshed stamp');
  assert.notStrictEqual(after.lastRefreshed, before.lastRefreshed, 'lastRefreshed must advance');
});

test('facebook: honest soft-skip, never an error, and writes NO metric point', async () => {
  const db = getDb();
  seedAccount(db, A1, 'Artist One');
  const postId = seedPost(db, A1, 'facebook', 'facebook', 'fb-post-1');
  _accountsFixture = {
    accounts: [{ id: A1, platforms: { facebook: { enabled: true, username: 'artistonepage' } } }],
    revision: 0,
  };
  // Mirrors src/scrapers/post-refresh.js's REAL facebook branch shape (B2) —
  // the stub above intercepts refreshPost entirely, so this test asserts the
  // HANDLER correctly forwards that exact shape rather than re-deriving it.
  _refreshPostImpl = async () => ({
    error: null,
    skipped: true,
    reason: 'facebook-full-collect-only',
    hint: 'Facebook posts refresh during a full collect — run Collect for this artist.',
  });

  const before = countMetricPoints(db, postId);
  const res = await handler(MOCK_EVENT, A1, postId);

  assert.strictEqual(res.error, undefined, 'facebook soft-skip must not carry an error key');
  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.skipped, true);
  assert.ok(res.hint, 'hint must be present so the UI can show it');
  assert.strictEqual(countMetricPoints(db, postId), before, 'no metric point written for a soft-skip');
});

test('unsupported platform: refreshPost throws, handler returns { error } (never crashes)', async () => {
  const db = getDb();
  seedAccount(db, A1, 'Artist One');
  const postId = seedPost(db, A1, 'spotify', 'spotify', 'sp-track-1');
  _accountsFixture = {
    accounts: [{ id: A1, platforms: { spotify: { enabled: true, username: 'artistone' } } }],
    revision: 0,
  };
  _refreshPostImpl = async () => { throw new Error('Single-post refresh not supported for spotify'); };

  const res = await handler(MOCK_EVENT, A1, postId);
  assert.ok(res.error, 'must return an error shape');
  assert.match(res.error, /not supported/i);
});

test('unknown post id returns { error }', async () => {
  _accountsFixture = { accounts: [{ id: A1, platforms: {} }], revision: 0 };
  const res = await handler(MOCK_EVENT, A1, 999999);
  assert.ok(res.error);
});

test('a post belonging to a DIFFERENT account is not reachable (account-scoped)', async () => {
  const db = getDb();
  seedAccount(db, A1, 'Artist One');
  seedAccount(db, A2, 'Artist Two');
  const postId = seedPost(db, A1, 'youtube', 'youtube', 'yt-vid-cross');
  _accountsFixture = {
    accounts: [
      { id: A1, platforms: { youtube: { enabled: true, username: 'artistone' } } },
      { id: A2, platforms: { youtube: { enabled: true, username: 'artisttwo' } } },
    ],
    revision: 0,
  };
  const res = await handler(MOCK_EVENT, A2, postId);
  assert.ok(res.error, 'a post scoped to A1 must not be refreshable via A2');
});

test('disabled platform on the account: { error }, refreshPost never called', async () => {
  const db = getDb();
  seedAccount(db, A1, 'Artist One');
  const postId = seedPost(db, A1, 'tiktok', 'tiktok', 'tt-vid-disabled');
  _accountsFixture = {
    accounts: [{ id: A1, platforms: { tiktok: { enabled: false, username: 'artistone' } } }],
    revision: 0,
  };
  const callsBefore = refreshPostCalls.length;
  const res = await handler(MOCK_EVENT, A1, postId);
  assert.ok(res.error);
  assert.strictEqual(refreshPostCalls.length, callsBefore, 'refreshPost must not be called for a disabled platform');
});

test('invalid postId (non-integer) returns { error } rather than throwing', async () => {
  _accountsFixture = { accounts: [{ id: A1, platforms: {} }], revision: 0 };
  const res = await handler(MOCK_EVENT, A1, 'not-a-number');
  assert.ok(res.error);
});

test('debounce: a second concurrent refresh for the SAME (account, platform) is rejected', async () => {
  const db = getDb();
  seedAccount(db, A1, 'Artist One');
  const postA = seedPost(db, A1, 'youtube', 'youtube', 'yt-debounce-a');
  const postB = seedPost(db, A1, 'youtube', 'youtube', 'yt-debounce-b');
  _accountsFixture = {
    accounts: [{ id: A1, platforms: { youtube: { enabled: true, username: 'artistone' } } }],
    revision: 0,
  };

  // A slow refreshPost so the second call has time to observe the debounce.
  let resolveFirst;
  const gate = new Promise((resolve) => { resolveFirst = resolve; });
  _refreshPostImpl = async () => { await gate; return { likes: 1, comments: 0, views: 10 }; };

  const firstPromise = handler(MOCK_EVENT, A1, postA);
  // Give the first call a microtask to register its debounce key.
  await new Promise((r) => setImmediate(r));
  const secondResult = await handler(MOCK_EVENT, A1, postB);

  assert.ok(secondResult.error, 'a second post refresh on the SAME platform while one is in flight must be rejected');

  resolveFirst();
  const firstResult = await firstPromise;
  assert.strictEqual(firstResult.ok, true, 'the original in-flight refresh still completes successfully');
});

test('debounce does not block a DIFFERENT platform on the same account', async () => {
  const db = getDb();
  seedAccount(db, A1, 'Artist One');
  const ytPost = seedPost(db, A1, 'youtube', 'youtube', 'yt-parallel');
  const ttPost = seedPost(db, A1, 'tiktok', 'tiktok', 'tt-parallel');
  _accountsFixture = {
    accounts: [{
      id: A1,
      platforms: {
        youtube: { enabled: true, username: 'artistone' },
        tiktok: { enabled: true, username: 'artistone' },
      },
    }],
    revision: 0,
  };

  let resolveFirst;
  const gate = new Promise((resolve) => { resolveFirst = resolve; });
  let gateHit = false;
  _refreshPostImpl = async (platform) => {
    if (platform === 'youtube' && !gateHit) { gateHit = true; await gate; }
    return { likes: 1, comments: 0, views: 10 };
  };

  const ytPromise = handler(MOCK_EVENT, A1, ytPost);
  await new Promise((r) => setImmediate(r));
  const ttResult = await handler(MOCK_EVENT, A1, ttPost);

  assert.strictEqual(ttResult.ok, true, 'a different platform must not be blocked by an in-flight refresh on another platform');
  resolveFirst();
  const ytResult = await ytPromise;
  assert.strictEqual(ytResult.ok, true);
});

test('browser-based platforms route through withSharedSession (per-base serialization)', async () => {
  const db = getDb();
  seedAccount(db, A1, 'Artist One');
  const postId = seedPost(db, A1, 'tiktok', 'tiktok', 'tt-shared-session');
  _accountsFixture = {
    accounts: [{ id: A1, platforms: { tiktok: { enabled: true, username: 'artistone' } } }],
    revision: 0,
  };
  _refreshPostImpl = async () => ({ likes: 1, comments: 0, views: 10 });

  const before = sharedSessionCalls.length;
  await handler(MOCK_EVENT, A1, postId);
  assert.strictEqual(sharedSessionCalls.length, before + 1, 'tiktok must route through withSharedSession');
  assert.strictEqual(sharedSessionCalls.at(-1), 'tiktok');
});

test('a non-browser platform (youtube) does NOT route through withSharedSession', async () => {
  const db = getDb();
  seedAccount(db, A1, 'Artist One');
  const postId = seedPost(db, A1, 'youtube', 'youtube', 'yt-no-shared-session');
  _accountsFixture = {
    accounts: [{ id: A1, platforms: { youtube: { enabled: true, username: 'artistone' } } }],
    revision: 0,
  };
  _refreshPostImpl = async () => ({ likes: 1, comments: 0, views: 10 });

  const before = sharedSessionCalls.length;
  await handler(MOCK_EVENT, A1, postId);
  assert.strictEqual(sharedSessionCalls.length, before, 'youtube (API-based) must not route through the browser-session lock');
});
