'use strict';

// Attribution v1 — IPC three-point wiring test for the new channels:
//   ATTRIBUTION.{LINKED_POSTS,READOUT,OVERLAY,PROMO_PILLS,SCAN,LINK,UNDO}
//   (RELINK removed 2026-08-31 — consumer-less channel, reaped.)
//
// Strategy mirrors tests/stage2-ipc-wiring.test.js: stub Electron + heavy deps
// via require.cache, bootstrap a temp SQLite DB, register handlers with a mock
// ipcMain, then drive each handler end-to-end against real SQLite rows and
// assert validation + the write/read contract. Also proves the undo flow at
// the handler level (link → undo) and the manual-tag path.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'attribution-ipc-wiring-'));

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

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
bootstrap(path.join(TEST_BASE, 'attribution-wiring.sqlite'));

const { CHANNELS } = require('../electron/ipc-contract');
const { registerIpcHandlers } = require('../electron/ipc-handlers');

registerIpcHandlers();

const RENDERER_URL = new URL(
  'file://' + path.join(__dirname, '..', 'renderer', 'index.html').replace(/\\/g, '/'),
).href;
const MOCK_EVENT = Object.freeze({ senderFrame: { url: RENDERER_URL, isMainFrame: true } });

const ACCOUNT_ID = 'aaaaaaaa-0000-0000-0000-0000000000a1';
const RELEASE_ID = 'rrrrrrrr-0000-0000-0000-0000000000a1';
const NOW = new Date().toISOString();
let _pid = 0;

function addPost({ caption = 'hi', publishedAt = NOW } = {}) {
  _pid++;
  const db = getDb();
  db.prepare(`INSERT INTO posts
    (account_id, platform_key, base_platform, external_post_id, canonical_key, caption, published_at, indexed_at)
    VALUES (?,?,?,?,?,?,?,?)`)
    .run(ACCOUNT_ID, 'instagram', 'instagram', `ext-${_pid}`, `ck-${_pid}`, caption, publishedAt, NOW);
  return db.prepare('SELECT last_insert_rowid() AS id').get().id;
}

// Seed a real account + release so the FKs hold.
{
  const db = getDb();
  db.prepare('INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?,?,?,?)')
    .run(ACCOUNT_ID, 'Test Artist', NOW, NOW);
  db.prepare(`INSERT INTO releases (id, account_id, title, release_type, release_date, canonical_key, payload_json, created_at, updated_at)
    VALUES (?,?,?,'single','2026-03-01',?, '{}', ?, ?)`).run(RELEASE_ID, ACCOUNT_ID, 'Dreamcatcher', `title:${RELEASE_ID}`, NOW, NOW);
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  fs.rmSync(TEST_BASE, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// Registration
// ---------------------------------------------------------------------------

test('all ATTRIBUTION channels are registered on ipcMain', () => {
  for (const ch of [
    CHANNELS.ATTRIBUTION.LINKED_POSTS,
    CHANNELS.ATTRIBUTION.READOUT,
    CHANNELS.ATTRIBUTION.OVERLAY,
    CHANNELS.ATTRIBUTION.PROMO_PILLS,
    CHANNELS.ATTRIBUTION.SCAN,
    CHANNELS.ATTRIBUTION.LINK,
    CHANNELS.ATTRIBUTION.UNDO,
  ]) {
    assert.ok(registeredHandlers.has(ch), `${ch} not registered`);
  }
});

// ---------------------------------------------------------------------------
// Read channels — honest empty on a fresh release
// ---------------------------------------------------------------------------

test('attribution:linked-posts returns { links: [] } for a release with no links', () => {
  const res = registeredHandlers.get(CHANNELS.ATTRIBUTION.LINKED_POSTS)(MOCK_EVENT, ACCOUNT_ID, RELEASE_ID);
  assert.deepEqual(res.links, []);
});

test('attribution:readout gatePassed=false below D12 on a fresh release', () => {
  const res = registeredHandlers.get(CHANNELS.ATTRIBUTION.READOUT)(MOCK_EVENT, ACCOUNT_ID, RELEASE_ID);
  assert.equal(res.gatePassed, false);
  assert.equal(res.postCount, 0);
});

test('attribution:readout rejects a malformed releaseId', () => {
  const res = registeredHandlers.get(CHANNELS.ATTRIBUTION.READOUT)(MOCK_EVENT, ACCOUNT_ID, 'bad/id');
  assert.ok(res.error, 'path-unsafe release id rejected');
});

// ---------------------------------------------------------------------------
// attribution:scan (exact word-boundary marker scan + auto-link)
// ---------------------------------------------------------------------------

test('attribution:scan links exact word-bounded matches and is idempotent', async () => {
  addPost({ caption: 'new single out #dreamcatcher' });
  addPost({ caption: 'plural #dreamcatchers does not match' });
  addPost({ caption: 'unrelated caption' });

  const res1 = await registeredHandlers.get(CHANNELS.ATTRIBUTION.SCAN)(
    MOCK_EVENT, ACCOUNT_ID, { releaseId: RELEASE_ID, marker: '#dreamcatcher' },
  );
  assert.equal(res1.ok, true);
  assert.equal(res1.linked, 1, 'only the exact-match post links');

  const linked = registeredHandlers.get(CHANNELS.ATTRIBUTION.LINKED_POSTS)(MOCK_EVENT, ACCOUNT_ID, RELEASE_ID);
  assert.equal(linked.links.length, 1);
  assert.equal(linked.links[0].matchType, 'exact');

  // Re-scan is idempotent — reports the match again but does not duplicate.
  const res2 = await registeredHandlers.get(CHANNELS.ATTRIBUTION.SCAN)(
    MOCK_EVENT, ACCOUNT_ID, { releaseId: RELEASE_ID, marker: '#dreamcatcher' },
  );
  assert.equal(res2.linked, 1);
  const linked2 = registeredHandlers.get(CHANNELS.ATTRIBUTION.LINKED_POSTS)(MOCK_EVENT, ACCOUNT_ID, RELEASE_ID);
  assert.equal(linked2.links.length, 1, 'still exactly one live link — no duplicate row');
});

test('attribution:scan rejects an empty marker', async () => {
  const res = await registeredHandlers.get(CHANNELS.ATTRIBUTION.SCAN)(
    MOCK_EVENT, ACCOUNT_ID, { releaseId: RELEASE_ID, marker: '' },
  );
  assert.ok(res.error);
});

// ---------------------------------------------------------------------------
// attribution:link (manual tag) + attribution:undo
// (the relink leg was removed 2026-08-31 with the consumer-less channel)
// ---------------------------------------------------------------------------

test('manual tag → undo round-trips at the handler level', async () => {
  const postId = addPost({ caption: 'a manual tag candidate' });

  const linkRes = await registeredHandlers.get(CHANNELS.ATTRIBUTION.LINK)(
    MOCK_EVENT, ACCOUNT_ID, { postId, releaseId: RELEASE_ID },
  );
  assert.equal(linkRes.ok, true);
  assert.ok(linkRes.id > 0);

  let linked = registeredHandlers.get(CHANNELS.ATTRIBUTION.LINKED_POSTS)(MOCK_EVENT, ACCOUNT_ID, RELEASE_ID);
  const manualLink = linked.links.find((l) => l.postId === postId);
  assert.ok(manualLink, 'manual link is live');
  assert.equal(manualLink.matchType, 'manual');

  // Undo — the link disappears from the LIVE list (soft-delete, not a hard row delete).
  const undoRes = await registeredHandlers.get(CHANNELS.ATTRIBUTION.UNDO)(MOCK_EVENT, ACCOUNT_ID, manualLink.id);
  assert.equal(undoRes.ok, true);
  assert.equal(undoRes.undone, 1);
  linked = registeredHandlers.get(CHANNELS.ATTRIBUTION.LINKED_POSTS)(MOCK_EVENT, ACCOUNT_ID, RELEASE_ID);
  assert.ok(!linked.links.some((l) => l.postId === postId), 'undone link excluded from the live list');
});

test('attribution:link rejects a malformed payload', async () => {
  const res = await registeredHandlers.get(CHANNELS.ATTRIBUTION.LINK)(
    MOCK_EVENT, ACCOUNT_ID, { postId: 'not-a-number', releaseId: RELEASE_ID },
  );
  assert.ok(res.error);
});

test('attribution:undo rejects a malformed link id', async () => {
  const res = await registeredHandlers.get(CHANNELS.ATTRIBUTION.UNDO)(MOCK_EVENT, ACCOUNT_ID, 'not-an-id');
  assert.ok(res.error);
});

// ---------------------------------------------------------------------------
// attribution:promo-pills (batch lookup for the Posts list)
// ---------------------------------------------------------------------------

test('attribution:promo-pills returns a pills map keyed by post id for linked posts only', async () => {
  const linkedPostId = addPost({ caption: 'promoted post' });
  const unlinkedPostId = addPost({ caption: 'not promoted' });
  await registeredHandlers.get(CHANNELS.ATTRIBUTION.LINK)(
    MOCK_EVENT, ACCOUNT_ID, { postId: linkedPostId, releaseId: RELEASE_ID },
  );

  const res = registeredHandlers.get(CHANNELS.ATTRIBUTION.PROMO_PILLS)(
    MOCK_EVENT, ACCOUNT_ID, [linkedPostId, unlinkedPostId],
  );
  assert.ok(res.pills[linkedPostId], 'linked post has a pill entry');
  assert.equal(res.pills[linkedPostId].releaseTitle, 'Dreamcatcher');
  assert.ok(!res.pills[unlinkedPostId], 'unlinked post has no pill entry');
});

test('attribution:promo-pills caps and ignores malformed ids without throwing', () => {
  const res = registeredHandlers.get(CHANNELS.ATTRIBUTION.PROMO_PILLS)(
    MOCK_EVENT, ACCOUNT_ID, ['not-a-number', -1, 1.5],
  );
  assert.deepEqual(res.pills, {});
});

// ---------------------------------------------------------------------------
// attribution:overlay (Promo Timeline dots)
// ---------------------------------------------------------------------------

test('attribution:overlay returns dots within the requested window; rejects a malformed window', async () => {
  const postId = addPost({ caption: 'overlay candidate', publishedAt: '2026-03-10T00:00:00Z' });
  await registeredHandlers.get(CHANNELS.ATTRIBUTION.LINK)(
    MOCK_EVENT, ACCOUNT_ID, { postId, releaseId: RELEASE_ID },
  );
  const res = registeredHandlers.get(CHANNELS.ATTRIBUTION.OVERLAY)(
    MOCK_EVENT, ACCOUNT_ID, RELEASE_ID, { windowStart: '2026-03-01', windowEnd: '2026-03-31' },
  );
  assert.ok(Array.isArray(res.overlay));
  assert.ok(res.overlay.some((o) => o.postId === postId));

  const bad = registeredHandlers.get(CHANNELS.ATTRIBUTION.OVERLAY)(
    MOCK_EVENT, ACCOUNT_ID, RELEASE_ID, { windowStart: 'not-a-date', windowEnd: '2026-03-31' },
  );
  assert.ok(bad.error);
});
