'use strict';

// tests/r19-d-content-restore-channel.test.js — 1.9 Plan D, Content Task 8
// (HIGH RISK: electron/**, stored rows, undo path): post-groups:restore, so an
// ungroup in Content can be undone.
//
// The ungroup (post-groups:undo) sets undone_at = ts on the group's override
// rows and now returns that ts as `undoneAt`. post-groups:restore puts back
// EXACTLY those rows: same artist, same group, same undone_at stamp, unchanged
// since (updated_at still equals the stamp). It clears undone_at and bumps
// updated_at, nothing else: source, reason and rules_version are never written,
// a solo row is never swept in, and any refusal changes nothing and says why in
// plain words. The handler holds LOCK_POST_GROUPS, refuses on a reader Mac like
// the other post-groups writes, and makes no publish call (no
// _notifyEditionDataChanged, as create/split/undo make none). Nothing here
// contacts a server: the database is a temp file and the edition host is never
// built.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('node:url');

const ROOT = path.join(__dirname, '..');
const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'r19-d-restore-'));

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
const H = require('../electron/ipc-handlers');
H._registerV2Handlers();
const model = require('../electron/v2/write-models/post-group-overrides');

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
const RESTORE = () => CHANNELS.POST_GROUPS.RESTORE;

const MAX = 'a622d8bb-ad69-45db-a80e-7bb7b7547ce7';
const DELIA = '5e92973e-6893-41d2-92bf-581659f7343e';
const TS = '2026-09-01T00:00:00.000Z';

function seed(db) {
  for (const id of [MAX, DELIA]) {
    db.prepare('INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?,?,?,?)').run(id, id.slice(0, 6), TS, TS);
  }
  const rows = [
    [1631, MAX, 'facebook'], [1644, MAX, 'tiktok'], [1646, MAX, 'youtube'], [1651, MAX, 'instagram'],
    [1660, MAX, 'instagram'], [1640, DELIA, 'instagram'], [1641, DELIA, 'tiktok'],
  ];
  for (const [id, acct, plat] of rows) {
    db.prepare(`INSERT INTO posts (id, account_id, platform_key, base_platform, external_post_id, canonical_key,
        post_type, caption, published_at, indexed_at) VALUES (?,?,?,?,?,?,?,?,?,?)`)
      .run(id, acct, plat, plat, `ext-${id}`, `ck-${id}`, 'video', `caption ${id}`, '2026-09-15T18:00:00.000Z', TS);
  }
}

const allRows = (db) => db.prepare('SELECT * FROM post_group_overrides ORDER BY post_id').all().map((r) => ({ ...r }));
const without = (r, ...keys) => { const o = { ...r }; for (const k of keys) delete o[k]; return o; };
const tick = () => new Promise((r) => setTimeout(r, 3)); // stamps are ms instants: keep writes apart

// Elias's three placements grouped by hand with every option set, then ungrouped.
async function groupedThenUngrouped(db) {
  const created = await call(CHANNELS.POST_GROUPS.CREATE, MAX, {
    postIds: [1631, 1646, 1651], source: 'suggestion-accepted', reason: 'same video', rulesVersion: 3,
  });
  assert.equal(created.ok, true, JSON.stringify(created));
  const before = allRows(db);
  await tick();
  const undone = await call(CHANNELS.POST_GROUPS.UNDO, MAX, { postIds: [1631, 1646, 1651] });
  assert.equal(undone.ok, true);
  assert.equal(undone.undone, 3);
  return { groupId: created.groupId, before, undoneAt: undone.undoneAt, afterUndo: allRows(db) };
}

function assertRefused(res, code, wordsRe) {
  assert.equal(res.ok, false, JSON.stringify(res));
  assert.equal(res.restored, 0);
  assert.equal(res.code, code);
  assert.equal(typeof res.error, 'string');
  assert.match(res.error, wordsRe);
  assert.doesNotMatch(res.error, /E_POST_GROUP|undone_at|SQLITE|—/, 'plain words, no codes or em dashes');
}

// ── contract, preload, handler ──────────────────────────────────────────────

test('the channel is in the contract, the preload table, the preload method and the handlers', () => {
  assert.equal(CHANNELS.POST_GROUPS.RESTORE, 'post-groups:restore');
  assert.equal(typeof registeredHandlers.get(CHANNELS.POST_GROUPS.RESTORE), 'function');
  const preload = fs.readFileSync(path.join(ROOT, 'electron', 'preload.js'), 'utf8');
  assert.match(preload, /RESTORE:\s*'post-groups:restore'/);
  assert.match(preload, /restore:\s*\(accountId, data\)\s*=>\s*ipcRenderer\.invoke\(C\.POST_GROUPS\.RESTORE, accountId, data\)/);
  assert.ok(Object.prototype.hasOwnProperty.call(H.TRAVEL_WRITE_CHANNELS, CHANNELS.POST_GROUPS.RESTORE), 'reader-guarded');
  assert.deepEqual(H.TRAVEL_WRITE_CHANNELS[CHANNELS.POST_GROUPS.RESTORE], ['post_group_overrides']);
});

test('the restore handler makes no publish call; the write model reaches no sync, team or network code', () => {
  const src = fs.readFileSync(path.join(ROOT, 'electron', 'ipc-handlers.js'), 'utf8');
  const at = src.indexOf('ipcMain.handle(CHANNELS.POST_GROUPS.RESTORE');
  assert.ok(at > 0, 'a handler');
  const end = src.indexOf('ipcMain.handle(', at + 10);
  const body = src.slice(at, end);
  assert.match(body, /_ownerToolReaderRefusal\(\)/, 'refuses on a reader Mac first');
  assert.match(body, /withLock\(LOCK_POST_GROUPS\(accountId\)/, 'serialized per artist');
  assert.match(body, /model\.reviveOverrides\(/);
  for (const re of [/_notifyEditionDataChanged/, /notifyDataChanged/, /notifyChange/, /publishNow/, /edition/i, /\bsync/i, /fetch\(/, /relay/i, /https?:/]) {
    assert.doesNotMatch(body, re, `no ${re} in the restore handler`);
  }
  // The existing post-groups writes make none either (the restore matches them).
  for (const key of ['CREATE', 'SPLIT', 'UNDO']) {
    const a = src.indexOf(`ipcMain.handle(CHANNELS.POST_GROUPS.${key}`);
    const b = src.indexOf('ipcMain.handle(', a + 10);
    assert.doesNotMatch(src.slice(a, b), /_notifyEditionDataChanged|publishNow/);
  }
  const wm = fs.readFileSync(path.join(ROOT, 'electron', 'v2', 'write-models', 'post-group-overrides.js'), 'utf8');
  const reqs = [...wm.matchAll(/require\('([^']+)'\)/g)].map((m) => m[1]).sort();
  assert.deepEqual(reqs, ['../db/helpers/db-safe', '../db/helpers/timestamps', '../db/index'], 'only the local database');
});

// ── the round trip ──────────────────────────────────────────────────────────

test('ungroup then restore gives back exactly the prior rows (source, reason, rules_version kept)', async () => {
  const db = freshDb();
  seed(db);
  const { before, undoneAt, afterUndo } = await groupedThenUngrouped(db);
  assert.equal(typeof undoneAt, 'string');
  assert.ok(afterUndo.every((r) => r.undone_at === undoneAt && r.updated_at === undoneAt), 'the ungroup stamped every row with undoneAt');
  await tick();
  const res = await call(RESTORE(), MAX, { postIds: [1651, 1631, 1646], undoneAt });
  assert.deepEqual(res, { ok: true, restored: 3 });
  const after = allRows(db);
  assert.equal(after.length, before.length);
  assert.deepEqual(after.map((r) => without(r, 'updated_at')), before.map((r) => without(r, 'updated_at')),
    'every column but updated_at is what it was before the ungroup');
  for (const r of after) {
    assert.equal(r.undone_at, null);
    assert.equal(r.source, 'suggestion-accepted');
    assert.equal(r.reason, 'same video');
    assert.equal(r.rules_version, 3);
    assert.ok(r.updated_at > undoneAt, 'updated_at is bumped');
  }
  // Content's read carries the group again.
  const page = await call(CHANNELS.V2.POST_HISTORY_LOAD, MAX, { limit: 50 });
  const g = Object.fromEntries(page.posts.map((p) => [p.id, p.groupId]));
  assert.deepEqual([g[1631], g[1646], g[1651]], Array(3).fill(before[0].group_id));
});

test('a second restore of the same ungroup refuses and changes nothing', async () => {
  const db = freshDb();
  seed(db);
  const { undoneAt } = await groupedThenUngrouped(db);
  assert.equal((await call(RESTORE(), MAX, { postIds: [1631, 1646, 1651], undoneAt })).restored, 3);
  const snap = allRows(db);
  assertRefused(await call(RESTORE(), MAX, { postIds: [1631, 1646, 1651], undoneAt }), 'E_POST_GROUP_RESTORE_STALE', /changed after they were ungrouped/);
  assert.deepEqual(allRows(db), snap);
});

// ── refusals change nothing ─────────────────────────────────────────────────

test('rows changed since the ungroup: the restore refuses and changes nothing', async () => {
  const db = freshDb();
  seed(db);
  const { undoneAt } = await groupedThenUngrouped(db);
  await tick();
  // One of them was grouped again with another upload after the ungroup.
  const regroup = await call(CHANNELS.POST_GROUPS.CREATE, MAX, { postIds: [1631, 1660] });
  assert.equal(regroup.ok, true);
  const snap = allRows(db);
  assertRefused(await call(RESTORE(), MAX, { postIds: [1631, 1646, 1651], undoneAt }), 'E_POST_GROUP_RESTORE_STALE', /changed after they were ungrouped/);
  assert.deepEqual(allRows(db), snap, 'nothing written');
});

test('a row edited since (same stamp, later updated_at) refuses and changes nothing', async () => {
  const db = freshDb();
  seed(db);
  const { undoneAt } = await groupedThenUngrouped(db);
  db.prepare('UPDATE post_group_overrides SET updated_at = ? WHERE post_id = 1646').run('2099-01-01T00:00:00.000Z');
  const snap = allRows(db);
  assertRefused(await call(RESTORE(), MAX, { postIds: [1631, 1646, 1651], undoneAt }), 'E_POST_GROUP_RESTORE_STALE', /changed after they were ungrouped/);
  assert.deepEqual(allRows(db), snap);
});

test('the group id in use again by other uploads: refuses and changes nothing', async () => {
  const db = freshDb();
  seed(db);
  const { groupId, undoneAt } = await groupedThenUngrouped(db);
  await tick();
  const other = await call(CHANNELS.POST_GROUPS.CREATE, MAX, { postIds: [1644, 1660], groupId });
  assert.equal(other.ok, true, JSON.stringify(other));
  const snap = allRows(db);
  assertRefused(await call(RESTORE(), MAX, { postIds: [1631, 1646, 1651], undoneAt }), 'E_POST_GROUP_RESTORE_STALE', /changed after they were ungrouped/);
  assert.deepEqual(allRows(db), snap);
});

test('a wrong stamp refuses and changes nothing; a missing or malformed stamp is refused before anything runs', async () => {
  const db = freshDb();
  seed(db);
  const { undoneAt } = await groupedThenUngrouped(db);
  const snap = allRows(db);
  assertRefused(await call(RESTORE(), MAX, { postIds: [1631, 1646, 1651], undoneAt: '1999-01-01T00:00:00.000Z' }),
    'E_POST_GROUP_RESTORE_STALE', /changed after they were ungrouped/);
  for (const payload of [
    { postIds: [1631, 1646, 1651] },
    { postIds: [1631, 1646, 1651], undoneAt: null },
    { postIds: [1631, 1646, 1651], undoneAt: '' },
    { postIds: [1631, 1646, 1651], undoneAt: '2026-09-21' },
    { postIds: [1631, 1646, 1651], undoneAt: 'yesterday' },
    { postIds: [1631, 1646, 1651], undoneAt: 1758000000000 },
    { postIds: [1631, 1646, 1651], undoneAt: `${undoneAt}' OR 1=1 --` },
  ]) {
    const res = await call(RESTORE(), MAX, payload);
    assert.equal(res.code, 'E_POST_GROUP_INVALID_OPTIONS', JSON.stringify(payload));
    assert.equal(typeof res.error, 'string');
  }
  for (const [payload, code] of [
    [null, 'E_POST_GROUP_INVALID_OPTIONS'],
    [[1631], 'E_POST_GROUP_INVALID_OPTIONS'],
    [{ postIds: [], undoneAt }, 'E_POST_GROUP_INVALID_POST_IDS'],
    [{ postIds: [1631, '1646'], undoneAt }, 'E_POST_GROUP_INVALID_POST_IDS'],
    [{ postIds: Array.from({ length: 51 }, (_, i) => i + 1), undoneAt }, 'E_POST_GROUP_INVALID_POST_IDS'],
  ]) {
    assert.equal((await call(RESTORE(), MAX, payload)).code, code, JSON.stringify(payload).slice(0, 60));
  }
  assert.deepEqual(allRows(db), snap, 'nothing written by any of them');
});

test('another artist cannot restore this group, and a mixed list refuses whole', async () => {
  const db = freshDb();
  seed(db);
  const { undoneAt } = await groupedThenUngrouped(db);
  const snap = allRows(db);
  assertRefused(await call(RESTORE(), DELIA, { postIds: [1631, 1646, 1651], undoneAt }), 'E_POST_GROUP_RESTORE_WRONG_ACCOUNT', /another artist/);
  assertRefused(await call(RESTORE(), MAX, { postIds: [1631, 1646, 1651, 1640], undoneAt }), 'E_POST_GROUP_RESTORE_WRONG_ACCOUNT', /another artist/);
  assert.deepEqual(allRows(db), snap);
});

test('a solo row set aside by the same ungroup is never swept in', async () => {
  const db = freshDb();
  seed(db);
  const created = await call(CHANNELS.POST_GROUPS.CREATE, MAX, { postIds: [1631, 1644, 1646, 1651], reason: 'same video' });
  assert.equal(created.ok, true);
  await tick();
  assert.equal((await call(CHANNELS.POST_GROUPS.SPLIT, MAX, { postId: 1644 })).groupId, 'solo:1644');
  const soloBefore = allRows(db).find((r) => r.post_id === 1644);
  await tick();
  const undone = await call(CHANNELS.POST_GROUPS.UNDO, MAX, { postIds: [1631, 1644, 1646, 1651] });
  assert.equal(undone.undone, 4, 'the solo row shares the stamp');
  const snap = allRows(db);
  // Naming the solo row: refused whole.
  assertRefused(await call(RESTORE(), MAX, { postIds: [1631, 1644, 1646, 1651], undoneAt: undone.undoneAt }),
    'E_POST_GROUP_RESTORE_MISMATCH', /not ungrouped together/);
  assert.deepEqual(allRows(db), snap);
  // The group alone: restored; the solo row stays set aside.
  await tick();
  assert.deepEqual(await call(RESTORE(), MAX, { postIds: [1631, 1646, 1651], undoneAt: undone.undoneAt }), { ok: true, restored: 3 });
  const solo = allRows(db).find((r) => r.post_id === 1644);
  assert.equal(solo.undone_at, undone.undoneAt, 'the solo row is still set aside');
  assert.deepEqual(without(solo, 'undone_at', 'updated_at'), without(soloBefore, 'undone_at', 'updated_at'));
  // A solo row on its own is not a group to put back.
  assertRefused(await call(RESTORE(), MAX, { postIds: [1644], undoneAt: undone.undoneAt }), 'E_POST_GROUP_RESTORE_MISMATCH', /not ungrouped together/);
});

test('only part of the group named: refuses whole (no smaller group is made)', async () => {
  const db = freshDb();
  seed(db);
  const { undoneAt } = await groupedThenUngrouped(db);
  const snap = allRows(db);
  assertRefused(await call(RESTORE(), MAX, { postIds: [1631, 1646], undoneAt }), 'E_POST_GROUP_RESTORE_MISMATCH', /not ungrouped together/);
  assert.deepEqual(allRows(db), snap);
});

test('two groups set aside by ONE ungroup share a stamp: a cross pair or both groups refuse; one group alone comes back', async () => {
  // The same-group check is what refuses a cross pair: the exact-set count of
  // A's rows at the shared stamp is 2, which equals a two-id list, so only the
  // same-group check (backed by the UPDATE's group_id predicate and the row
  // count throw) keeps two half-groups from being revived.
  const db = freshDb();
  seed(db);
  const a = await call(CHANNELS.POST_GROUPS.CREATE, MAX, { postIds: [1631, 1646], reason: 'same video' });
  const b = await call(CHANNELS.POST_GROUPS.CREATE, MAX, { postIds: [1651, 1660], reason: 'same video' });
  assert.equal(a.ok, true);
  assert.equal(b.ok, true);
  assert.notEqual(a.groupId, b.groupId);
  await tick();
  const undone = await call(CHANNELS.POST_GROUPS.UNDO, MAX, { postIds: [1631, 1646, 1651, 1660] });
  assert.equal(undone.undone, 4, 'one call set all four aside');
  const { undoneAt } = undone;
  assert.ok(allRows(db).every((r) => r.undone_at === undoneAt), 'one stamp for both groups');
  const snap = allRows(db);
  assertRefused(await call(RESTORE(), MAX, { postIds: [1631, 1651], undoneAt }), 'E_POST_GROUP_RESTORE_MISMATCH', /not ungrouped together/);
  assert.deepEqual(allRows(db), snap, 'the cross pair wrote nothing');
  assertRefused(await call(RESTORE(), MAX, { postIds: [1631, 1646, 1651, 1660], undoneAt }), 'E_POST_GROUP_RESTORE_MISMATCH', /not ungrouped together/);
  assert.deepEqual(allRows(db), snap, 'both groups at once wrote nothing');
  await tick();
  assert.deepEqual(await call(RESTORE(), MAX, { postIds: [1631, 1646], undoneAt }), { ok: true, restored: 2 });
  const after = allRows(db);
  for (const id of [1631, 1646]) {
    const r = after.find((x) => x.post_id === id);
    assert.equal(r.undone_at, null);
    assert.equal(r.group_id, a.groupId);
  }
  for (const id of [1651, 1660]) {
    const r = after.find((x) => x.post_id === id);
    assert.deepEqual(r, snap.find((x) => x.post_id === id), 'B keeps its stamp, every column unchanged');
  }
});

test('an id with no override row (never grouped) refuses and changes nothing', async () => {
  const db = freshDb();
  seed(db);
  const { undoneAt } = await groupedThenUngrouped(db);
  const snap = allRows(db);
  assertRefused(await call(RESTORE(), MAX, { postIds: [1631, 1646, 1651, 1660], undoneAt }), 'E_POST_GROUP_RESTORE_STALE', /changed after they were ungrouped/);
  assertRefused(await call(RESTORE(), MAX, { postIds: [999999], undoneAt }), 'E_POST_GROUP_RESTORE_STALE', /changed after they were ungrouped/);
  assert.deepEqual(allRows(db), snap);
});

test('the write model: reviveOverrides is all or nothing and null without SQLite', async () => {
  const db = freshDb();
  seed(db);
  const { undoneAt } = await groupedThenUngrouped(db);
  const snap = allRows(db);
  assert.deepEqual(model.reviveOverrides(MAX, [1631, 1646, 1651], '1999-01-01T00:00:00.000Z').restored, 0);
  assert.deepEqual(allRows(db), snap);
  assert.throws(() => model.reviveOverrides(MAX, [1631], undefined), (e) => e.code === model.CODES.INVALID_OPTIONS);
  assert.throws(() => model.reviveOverrides('', [1631], undoneAt), (e) => e.code === model.CODES.INVALID_ACCOUNT);
  assert.deepEqual(model.reviveOverrides(MAX, [1631, 1646, 1651], undoneAt), { ok: true, restored: 3 });
  closeDatabase();
  assert.equal(model.reviveOverrides(MAX, [1631], undoneAt), null);
});

test('undo with nothing set aside returns undoneAt null (nothing to restore)', async () => {
  const db = freshDb();
  seed(db);
  const r = await call(CHANNELS.POST_GROUPS.UNDO, MAX, { postIds: [1631] });
  assert.deepEqual(r, { ok: true, undone: 0, undoneAt: null });
  assert.equal(allRows(db).length, 0);
});

// ── the renderer adapter ────────────────────────────────────────────────────

test('restoreGrouping(accountId, postIds, undoneAt) calls the channel once and answers { ok }', async () => {
  const A = await import(pathToFileURL(path.join(ROOT, 'renderer', 'social', 'adapters', 'content-groups-adapter.js')).href);
  const calls = [];
  const api = (answer) => ({
    api: { v2: { postGroups: {
      create: async () => ({}), split: async () => ({}), undo: async () => ({}),
      restore: async (...args) => { calls.push(args); if (answer instanceof Error) throw answer; return answer; },
    } } },
  });
  try {
    global.window = api({ ok: true, restored: 2 });
    assert.deepEqual(await A.restoreGrouping(MAX, [1631, 1646], '2026-09-21T18:05:00.000Z'), { ok: true });
    assert.deepEqual(calls, [[MAX, { postIds: [1631, 1646], undoneAt: '2026-09-21T18:05:00.000Z' }]]);
    global.window = api({ ok: false, restored: 0, code: 'E_POST_GROUP_RESTORE_STALE', error: 'These uploads changed after they were ungrouped, so the grouping was not put back.' });
    assert.deepEqual(await A.restoreGrouping(MAX, [1631], '2026-09-21T18:05:00.000Z'),
      { ok: false, error: 'These uploads changed after they were ungrouped, so the grouping was not put back.' });
    global.window = api({ error: 'This Mac receives the team’s data from the writer Mac. Posts are grouped on the writer Mac.', code: 'E_READER_READ_ONLY', ok: false });
    assert.match((await A.restoreGrouping(MAX, [1631], '2026-09-21T18:05:00.000Z')).error, /writer Mac/);
    global.window = api(new Error('bridge gone'));
    const thrown = await A.restoreGrouping(MAX, [1631], '2026-09-21T18:05:00.000Z');
    assert.equal(thrown.ok, false);
    assert.equal(typeof thrown.error, 'string');
    global.window = { api: { v2: { postGroups: { create() {}, split() {}, undo() {} } } } };
    const none = await A.restoreGrouping(MAX, [1631], '2026-09-21T18:05:00.000Z');
    assert.equal(none.ok, false, 'no restore channel in this build: nothing to call');
    calls.length = 0;
    global.window = api({ ok: true, restored: 1 });
    assert.equal((await A.restoreGrouping(MAX, [1631], null)).ok, false, 'no stamp, no call');
    assert.equal(calls.length, 0);
  } finally {
    delete global.window;
  }
});
