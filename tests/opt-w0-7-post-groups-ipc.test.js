'use strict';

// optimize-16 w0-7 (2026-09-25) — the post-groups:* IPC channels.
//
// Finding content-cross-post-fragmented / gap3-inventory: post_group_overrides
// (migration 055) had storage and a write model but NO way to write — no IPC
// channel, no preload method — so 0 rows existed and Content's "grouped
// manually" branch could never run. These four channels close that gap:
// suggest (read-only), create, split, undo.
//
// Pins:
//   1 · contract, preload constants, preload methods and registered handlers
//       are in lock-step;
//   2 · every write validates first and answers { error, code } (never throws
//       across the bridge) — too few posts, a reserved 'solo:' id, another
//       artist's post, unknown sender;
//   3 · create → postHistory rows carry the groupId, suggestions drop the posts
//       and list the manual group; split forces 'solo:<id>'; undo returns the
//       posts to automatic grouping without deleting the rows.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'opt-w0-7-ipc-'));

function stubCacheEntry(specifier, exports) {
  try {
    const resolved = require.resolve(specifier);
    require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports };
  } catch (_) { /* optional dep not installed */ }
}

stubCacheEntry('electron-log', { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} });
const registeredHandlers = new Map();
stubCacheEntry('electron', {
  ipcMain: { handle: (ch, fn) => registeredHandlers.set(ch, fn), on: () => {}, removeAllListeners: () => {} },
  BrowserWindow: { getAllWindows: () => [] },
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
stubCacheEntry('../electron/v2/ingest/scrape-runs-mirror', {
  mirrorInsertRun: () => {}, mirrorFinishRun: () => {}, mirrorInsertRawResult: () => {},
  RUN_TYPE: { scrape: 'scrape', history: 'history', comment: 'comment' },
  STATUS: { running: 'running', success: 'success', failed: 'failed' },
});

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { CHANNELS } = require('../electron/ipc-contract');
const { _registerV2Handlers } = require('../electron/ipc-handlers');
_registerV2Handlers();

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

const EVENT = Object.freeze({ senderFrame: { url: 'file:///app/renderer/index.html', isMainFrame: true } });
const call = (ch, ...args) => registeredHandlers.get(ch)(EVENT, ...args);

const MAX = 'a622d8bb-ad69-45db-a80e-7bb7b7547ce7';
const DELIA = '5e92973e-6893-41d2-92bf-581659f7343e';
const TS = '2026-09-01T00:00:00.000Z';

function seed(db) {
  for (const id of [MAX, DELIA]) {
    db.prepare('INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?,?,?,?)').run(id, id.slice(0, 6), TS, TS);
  }
  // Real clone rows (Elias's Voice/Dubré clip, Delia's 9/11 IG reel).
  const rows = [
    [1631, MAX, 'facebook', 'video', '2026-09-14T05:00:00.000Z', 'singing with raphael dubré on the stage❤️ The\nVoice Raphael Dubré... See more', 492630],
    [1644, MAX, 'tiktok', 'short', '2026-09-19T19:27:06.000Z', "singing with raphael dubré on the stage❤️ @BTV's The Stage #thestage #raphaeldubré #blindaudition ", 69274],
    [1646, MAX, 'youtube', 'short', '2026-09-16T03:01:11Z', 'singing with raphael dubré on The Stage #thestage #raphaeldubre #blindauditions', 627007],
    [1651, MAX, 'instagram', 'reel', '2026-09-15T18:06:30.000Z', 'singing with raphael dubré on the stage❤️ @btvthestage @raphaeldubre \n\n#thestage #raphaeldubré #eliasthorne', 4221780],
    [1640, DELIA, 'instagram', 'reel', '2026-09-11T17:13:55.000Z', 'Remembering 9/11 in the Heartland. Love, Peace and Mercy to you all.', 215],
  ];
  for (const [id, acct, plat, type, pub, caption, views] of rows) {
    db.prepare(`INSERT INTO posts (id, account_id, platform_key, base_platform, external_post_id, canonical_key,
        post_type, caption, published_at, indexed_at) VALUES (?,?,?,?,?,?,?,?,?,?)`)
      .run(id, acct, plat, plat, `ext-${id}`, `ck-${id}`, type, caption, pub, TS);
    db.prepare(`INSERT INTO post_metric_points (post_id, account_id, captured_at, views) VALUES (?,?,?,?)`)
      .run(id, acct, '2026-09-21T18:05:00.000Z', views);
  }
}

test('1 · contract, preload and handlers are in lock-step', () => {
  assert.deepEqual(CHANNELS.POST_GROUPS, {
    SUGGEST: 'post-groups:suggest', CREATE: 'post-groups:create', SPLIT: 'post-groups:split', UNDO: 'post-groups:undo',
    RESTORE: 'post-groups:restore', // 1.9 D Content Task 8: an ungroup can be undone
  });
  for (const ch of Object.values(CHANNELS.POST_GROUPS)) {
    assert.equal(typeof registeredHandlers.get(ch), 'function', `handler for ${ch}`);
  }
  const preload = fs.readFileSync(path.resolve(__dirname, '..', 'electron', 'preload.js'), 'utf8');
  for (const [key, ch] of Object.entries(CHANNELS.POST_GROUPS)) {
    assert.match(preload, new RegExp(`${key}:\\s*'${ch}'`), `preload constant ${key}`);
    assert.match(preload, new RegExp(`C\\.POST_GROUPS\\.${key}\\b`), `preload method uses ${key}`);
  }
  assert.match(preload, /postGroups:\s*\{/);
});

test('2 · a non-app sender or a bad account id is refused before anything runs', async () => {
  freshDb();
  await assert.rejects(async () => call(CHANNELS.POST_GROUPS.CREATE, '../../etc', { postIds: [1, 2] }), /account/i);
  await assert.rejects(async () => registeredHandlers.get(CHANNELS.POST_GROUPS.SUGGEST)(
    { senderFrame: { url: 'https://evil.example', isMainFrame: true } }, MAX));
});

test('2 · invalid payloads come back as { error, code } and write nothing', async () => {
  const db = freshDb();
  seed(db);
  const cases = [
    [CHANNELS.POST_GROUPS.CREATE, null, 'E_POST_GROUP_INVALID_OPTIONS'],
    [CHANNELS.POST_GROUPS.CREATE, { postIds: [1651] }, 'E_POST_GROUP_INVALID_POST_IDS'],
    [CHANNELS.POST_GROUPS.CREATE, { postIds: [1651, 1651] }, 'E_POST_GROUP_INVALID_POST_IDS'],
    [CHANNELS.POST_GROUPS.CREATE, { postIds: [1651, '1646'] }, 'E_POST_GROUP_INVALID_POST_IDS'],
    [CHANNELS.POST_GROUPS.CREATE, { postIds: Array.from({ length: 51 }, (_, i) => i + 1) }, 'E_POST_GROUP_INVALID_POST_IDS'],
    [CHANNELS.POST_GROUPS.CREATE, { postIds: [1651, 1646], groupId: 'solo:1651' }, 'E_POST_GROUP_RESERVED_GROUP_ID'],
    [CHANNELS.POST_GROUPS.CREATE, { postIds: [1651, 1646], groupId: 'has space' }, 'E_POST_GROUP_INVALID_GROUP_ID'],
    [CHANNELS.POST_GROUPS.CREATE, { postIds: [1651, 1646], source: 'robot' }, 'E_POST_GROUP_INVALID_OPTIONS'],
    [CHANNELS.POST_GROUPS.CREATE, { postIds: [1651, 1640] }, 'E_POST_GROUP_POST_WRONG_ACCOUNT'],
    [CHANNELS.POST_GROUPS.CREATE, { postIds: [1651, 999999] }, 'E_POST_GROUP_POST_NOT_FOUND'],
    [CHANNELS.POST_GROUPS.SPLIT, { postId: 0 }, 'E_POST_GROUP_INVALID_POST_IDS'],
    [CHANNELS.POST_GROUPS.SPLIT, { postId: 1640 }, 'E_POST_GROUP_POST_WRONG_ACCOUNT'],
    [CHANNELS.POST_GROUPS.UNDO, { postIds: [] }, 'E_POST_GROUP_INVALID_POST_IDS'],
    [CHANNELS.POST_GROUPS.UNDO, [1651], 'E_POST_GROUP_INVALID_OPTIONS'],
    [CHANNELS.POST_GROUPS.RESTORE, { postIds: [1651] }, 'E_POST_GROUP_INVALID_OPTIONS'],
    [CHANNELS.POST_GROUPS.RESTORE, { postIds: [], undoneAt: TS }, 'E_POST_GROUP_INVALID_POST_IDS'],
  ];
  for (const [ch, payload, code] of cases) {
    const res = await call(ch, MAX, payload);
    assert.equal(res.code, code, `${ch} ${JSON.stringify(payload).slice(0, 60)} → ${JSON.stringify(res)}`);
    assert.equal(typeof res.error, 'string');
  }
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM post_group_overrides').get().n, 0);
  const badOpts = await call(CHANNELS.POST_GROUPS.SUGGEST, MAX, { postId: -1 });
  assert.match(badOpts.error, /postId/);
});

test('3 · suggest → create → split → undo round trip on the real Dubré rows', async () => {
  const db = freshDb();
  seed(db);

  const suggested = await call(CHANNELS.POST_GROUPS.SUGGEST, MAX, { postId: 1644 });
  assert.equal(suggested.ok, true);
  assert.equal(suggested.groups.length, 1);
  const s = suggested.groups[0];
  assert.deepEqual(s.postIds, [1631, 1644, 1646, 1651]);

  const created = await call(CHANNELS.POST_GROUPS.CREATE, MAX, {
    postIds: s.postIds, source: 'suggestion-accepted', rulesVersion: suggested.rulesVersion,
    reason: s.reason, ignoredExtraKey: 'dropped',
  });
  assert.deepEqual(created, { ok: true, groupId: 'cr-1631-1644-1646-1651', postIds: [1631, 1644, 1646, 1651], written: 4, unchanged: 0 });
  const again = await call(CHANNELS.POST_GROUPS.CREATE, MAX, {
    postIds: [1651, 1646, 1644, 1631], source: 'suggestion-accepted', rulesVersion: suggested.rulesVersion, reason: s.reason,
  });
  assert.equal(again.written, 0, 'confirming the same suggestion twice is a no-op');

  // Content's read now carries the group on every placement.
  const page = await call(CHANNELS.V2.POST_HISTORY_LOAD, MAX, { limit: 50 });
  const groupIds = Object.fromEntries(page.posts.map((p) => [p.id, p.groupId]));
  assert.deepEqual([groupIds[1631], groupIds[1644], groupIds[1646], groupIds[1651]],
    Array(4).fill('cr-1631-1644-1646-1651'));
  const afterCreate = await call(CHANNELS.POST_GROUPS.SUGGEST, MAX, null);
  assert.deepEqual(afterCreate.groups, []);
  assert.deepEqual(afterCreate.manualGroups, [{ groupId: 'cr-1631-1644-1646-1651', postIds: [1631, 1644, 1646, 1651], source: 'suggestion-accepted' }]);

  const split = await call(CHANNELS.POST_GROUPS.SPLIT, MAX, { postId: 1644 });
  assert.deepEqual(split, { ok: true, groupId: 'solo:1644', postIds: [1644], written: 1, unchanged: 0 });

  const undone = await call(CHANNELS.POST_GROUPS.UNDO, MAX, { postIds: [1631, 1644, 1646, 1651] });
  assert.equal(typeof undone.undoneAt, 'string', 'the ungroup says when it set the rows aside (Task 8)');
  assert.deepEqual(undone, { ok: true, undone: 4, undoneAt: undone.undoneAt });
  // Non-destructive: the rows stay, marked undone.
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM post_group_overrides WHERE undone_at IS NOT NULL').get().n, 4);
  const back = await call(CHANNELS.POST_GROUPS.SUGGEST, MAX, null);
  assert.deepEqual(back.groups.map((g) => g.postIds), [[1631, 1644, 1646, 1651]]);
  // Delia's posts were never touched.
  const delia = await call(CHANNELS.POST_GROUPS.SUGGEST, DELIA, null);
  assert.deepEqual(delia.manualGroups, []);
});
