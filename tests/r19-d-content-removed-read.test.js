'use strict';

// 1.9 Plan D, Content Task 10 (HIGH RISK, electron/**, READ ONLY): the posts
// marked removed (`deleted_at` set) can be listed. The existing post-history
// read takes one new option, `removed: true`, that lists exactly those rows
// (same row shape plus `removedAt`). Nothing is written: no row, no column, no
// table, no migration, no capture. The default read is byte for byte what it
// was before (pinned below against a golden taken from the code before the
// change), and every table's row count and checksum are the same after the
// read as before it.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const { installElectronStub, makeTempBase } = require('./helpers/concurrency');
const BASE = makeTempBase('r19-d-content-removed-read');
installElectronStub(BASE);
test.after(() => { try { fs.rmSync(BASE, { recursive: true, force: true }); } catch (_) { /* best effort */ } });

const ROOT = path.join(__dirname, '..');
const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount, upsertPlatform } = require('../electron/v2/write-models/accounts');
const { upsertPost, upsertMetricPoint } = require('../electron/v2/write-models/posts');
const { loadPostHistory } = require('../electron/v2/read-models/post-history-read-model');
const { validatePostHistoryOpts } = require('../electron/shared/validate');

const ACC = 'acc-removed-read';
const OTHER = 'acc-removed-other';
const IDS = {};

function seed() {
  closeDatabase();
  bootstrap(path.join(BASE, 'fixture.db'));
  const db = getDb();
  upsertAccount({ id: ACC, name: 'Removed Read' });
  upsertAccount({ id: OTHER, name: 'Someone Else' });
  upsertPlatform({ accountId: ACC, platformKey: 'instagram', username: 'rr_instagram' });
  upsertPlatform({ accountId: ACC, platformKey: 'tiktok', username: 'rr_tiktok' });
  upsertPlatform({ accountId: OTHER, platformKey: 'instagram', username: 'other_instagram' });
  const post = (acc, pk, id, date, caption) => upsertPost({ accountId: acc, platformKey: pk,
    post: { id, type: 'reel', caption, date, url: `https://example.invalid/${pk}/${id}` } }).id;
  IDS.live1 = post(ACC, 'instagram', 'ig-live-1', '2026-11-10T12:00:00.000Z', 'Live reel one');
  IDS.live2 = post(ACC, 'tiktok', 'tt-live-2', '2026-11-08T12:00:00.000Z', 'Live clip two');
  IDS.gone1 = post(ACC, 'instagram', 'ig-gone-1', '2026-10-20T12:00:00.000Z', 'Gone reel <b>one</b>');
  IDS.gone2 = post(ACC, 'tiktok', 'tt-gone-2', '2026-10-25T12:00:00.000Z', 'Gone clip two');
  IDS.otherGone = post(OTHER, 'instagram', 'ig-other-gone', '2026-10-22T12:00:00.000Z', 'Other artist gone');
  upsertMetricPoint({ postId: IDS.live1, capturedAt: '2026-11-12T09:00:00.000Z', likes: 40, comments: 4, views: 900 });
  upsertMetricPoint({ postId: IDS.gone1, capturedAt: '2026-10-28T09:00:00.000Z', likes: 7, comments: 1, views: 120 });
  // Fixture only: the app marks a post removed when a capture no longer finds
  // it. The test sets the same column by hand.
  const mark = db.prepare('UPDATE posts SET deleted_at = ? WHERE id = ?');
  mark.run('2026-11-02T08:15:00.000Z', IDS.gone1);
  mark.run('2026-11-05T19:40:00.000Z', IDS.gone2);
  mark.run('2026-11-03T10:00:00.000Z', IDS.otherGone);
}
seed();

// Every table: its row count and a sha256 over every row, in rowid order.
function snapshotAllTables(db) {
  const names = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all().map((r) => r.name);
  const out = {};
  for (const name of names) {
    const q = `"${name.replace(/"/g, '""')}"`;
    let rows;
    try { rows = db.prepare(`SELECT * FROM ${q} ORDER BY rowid`).all(); } catch (_) {
      rows = db.prepare(`SELECT * FROM ${q}`).all().map((r) => JSON.stringify(r)).sort();
    }
    const h = crypto.createHash('sha256').update(JSON.stringify(rows, (k, v) => (typeof v === 'bigint' ? `${v}n` : v))).digest('hex');
    out[name] = { count: rows.length, sha: h };
  }
  return out;
}

const ROW_KEYS_BEFORE_TASK_10 = [
  'autoGroupKey', 'basePlatform', 'capturedAt', 'caption', 'captionMissing', 'comments', 'coverUrl',
  'engagementRate', 'externalPostId', 'groupId', 'handle', 'id', 'likes', 'platform', 'platformLabel',
  'postType', 'profileUrl', 'publishedAt', 'shares', 'saves', 'sourceFacts', 'typicalMultiple',
  'typicalRange', 'url', 'views',
].sort();

// ── the read model ──────────────────────────────────────────────────────────

test('removed: true lists only this artist\'s rows marked removed, each with removedAt', () => {
  const r = loadPostHistory(ACC, { removed: true, limit: 50, offset: 0 });
  assert.equal(r.total, 2);
  assert.deepEqual(r.posts.map((p) => p.id), [IDS.gone2, IDS.gone1], 'newest publish first, the default order');
  const byId = new Map(r.posts.map((p) => [p.id, p]));
  assert.equal(byId.get(IDS.gone1).removedAt, '2026-11-02T08:15:00.000Z');
  assert.equal(byId.get(IDS.gone2).removedAt, '2026-11-05T19:40:00.000Z');
  assert.equal(byId.get(IDS.gone1).caption, 'Gone reel <b>one</b>', 'the caption comes back as stored; escaping is the screen\'s');
  assert.equal(byId.get(IDS.gone1).platform, 'instagram');
  assert.equal(byId.get(IDS.gone1).publishedAt, '2026-10-20T12:00:00.000Z');
  assert.ok(!r.posts.some((p) => p.id === IDS.otherGone), 'never another artist\'s row');
  assert.ok(!r.posts.some((p) => p.id === IDS.live1 || p.id === IDS.live2), 'never a live row');
});

test('a removed row has the same shape as a live row plus removedAt', () => {
  const r = loadPostHistory(ACC, { removed: true, limit: 50, offset: 0 });
  for (const p of r.posts) assert.deepEqual(Object.keys(p).sort(), [...ROW_KEYS_BEFORE_TASK_10, 'removedAt'].sort());
  const measured = r.posts.find((p) => p.id === IDS.gone1);
  assert.equal(measured.views, 120);
  assert.equal(measured.capturedAt, '2026-10-28T09:00:00.000Z');
  const bare = r.posts.find((p) => p.id === IDS.gone2);
  assert.equal(bare.views, null, 'never read: a gap, not 0');
  assert.equal(bare.sourceFacts, null);
});

test('removed: true pages with limit and offset; total ignores them', () => {
  const first = loadPostHistory(ACC, { removed: true, limit: 1, offset: 0 });
  const second = loadPostHistory(ACC, { removed: true, limit: 1, offset: 1 });
  assert.equal(first.total, 2);
  assert.equal(second.total, 2);
  assert.deepEqual(first.posts.map((p) => p.id), [IDS.gone2]);
  assert.deepEqual(second.posts.map((p) => p.id), [IDS.gone1]);
});

test('removed: true has no aggregates (the live figures are not about these rows)', () => {
  const r = loadPostHistory(ACC, { removed: true, limit: 50 });
  assert.equal(r.aggregates, null);
  assert.equal(r.accountId, ACC);
});

test('the default read still leaves removed rows out, and carries no removedAt', () => {
  const r = loadPostHistory(ACC, { limit: 50, offset: 0 });
  assert.equal(r.total, 2);
  assert.deepEqual(r.posts.map((p) => p.id), [IDS.live1, IDS.live2]);
  for (const p of r.posts) {
    assert.ok(!Object.prototype.hasOwnProperty.call(p, 'removedAt'));
    assert.deepEqual(Object.keys(p).sort(), ROW_KEYS_BEFORE_TASK_10);
  }
  const off = loadPostHistory(ACC, { removed: false, limit: 50, offset: 0 });
  assert.deepEqual(off, r, 'removed: false is the default read');
});

// Taken from the read model BEFORE Task 10 (base efe955e9) over this same seed,
// stored in tests/fixtures/r19-d-content-removed-read.golden.json.
const GOLDEN_PATH = path.join(__dirname, 'fixtures', 'r19-d-content-removed-read.golden.json');

test('the default payload is unchanged from before Task 10 (golden)', () => {
  const now = loadPostHistory(ACC, { limit: 50, offset: 0, sort: 'recent' });
  // ids are assigned by the seed; the golden stores them by name.
  const named = JSON.parse(JSON.stringify(now, (k, v) => {
    if ((k === 'id') && typeof v === 'number') return Object.keys(IDS).find((n) => IDS[n] === v) || v;
    return v;
  }));
  const golden = JSON.parse(fs.readFileSync(GOLDEN_PATH, 'utf8'));
  assert.deepEqual(named, golden);
});

// ── read only ───────────────────────────────────────────────────────────────

test('the removed read writes nothing: every table\'s row count and checksum are the same after it', () => {
  const db = getDb();
  const before = snapshotAllTables(db);
  const changesBefore = db.prepare('SELECT total_changes() AS n').get().n;
  assert.ok(Object.keys(before).includes('posts'));
  loadPostHistory(ACC, { removed: true, limit: 50, offset: 0 });
  loadPostHistory(ACC, { removed: true, limit: 1, offset: 1, sort: 'oldest' });
  loadPostHistory(ACC, { removed: true, limit: 50, rangeDays: 28, withHistory: true, q: 'gone' });
  loadPostHistory(OTHER, { removed: true });
  loadPostHistory(ACC, { limit: 50 });
  const changesAfter = db.prepare('SELECT total_changes() AS n').get().n;
  assert.deepEqual(snapshotAllTables(db), before);
  assert.equal(changesAfter, changesBefore, 'no statement changed a row');
});

test('the read model\'s removed branch holds no write statement', () => {
  const src = fs.readFileSync(path.join(ROOT, 'electron', 'v2', 'read-models', 'post-history-read-model.js'), 'utf8');
  assert.doesNotMatch(src, /\b(INSERT|UPDATE|DELETE|REPLACE|ALTER|CREATE|DROP)\s+(INTO|OR|FROM|TABLE|INDEX|\w+\s+SET)\b/i);
});

// ── the IPC boundary ────────────────────────────────────────────────────────

test('validatePostHistoryOpts: removed true is forwarded; false, null and absent are the default', () => {
  assert.deepEqual(validatePostHistoryOpts({ removed: true }), { removed: true });
  assert.deepEqual(validatePostHistoryOpts({ removed: true, limit: 50, offset: 0 }), { limit: 50, offset: 0, removed: true });
  assert.deepEqual(validatePostHistoryOpts({ removed: false }), {});
  assert.deepEqual(validatePostHistoryOpts({ removed: null }), {});
  assert.ok(!('removed' in validatePostHistoryOpts({ limit: 10 })));
});

test('validatePostHistoryOpts: a non-boolean removed is refused', () => {
  for (const bad of [1, 0, 'true', 'yes', {}, [], [true]]) {
    assert.throws(() => validatePostHistoryOpts({ removed: bad }), /Invalid postHistory removed/, JSON.stringify(bad));
  }
});

// ── the renderer adapter ────────────────────────────────────────────────────

const adapterUrl = pathToFileURL(path.join(ROOT, 'renderer', 'social', 'adapters', 'content-removed-adapter.js')).href;

test('loadRemovedPosts(accountId, { limit, offset }) asks the read once and answers { posts, total }', async () => {
  const A = await import(adapterUrl);
  const calls = [];
  try {
    global.window = { api: { v2: { postHistory: { load: async (...args) => { calls.push(args); return loadPostHistory(...args); } } } } };
    const r = await A.loadRemovedPosts(ACC, { limit: 50, offset: 0 });
    assert.deepEqual(calls, [[ACC, { removed: true, limit: 50, offset: 0 }]]);
    assert.equal(r.total, 2);
    assert.deepEqual(r.posts, [
      { id: IDS.gone2, platform: 'tiktok', caption: 'Gone clip two', publishedAt: '2026-10-25T12:00:00.000Z', removedAt: '2026-11-05T19:40:00.000Z' },
      { id: IDS.gone1, platform: 'instagram', caption: 'Gone reel <b>one</b>', publishedAt: '2026-10-20T12:00:00.000Z', removedAt: '2026-11-02T08:15:00.000Z' },
    ]);
    calls.length = 0;
    await A.loadRemovedPosts(ACC);
    assert.deepEqual(calls, [[ACC, { removed: true, limit: 50, offset: 0 }]], 'limit 50, offset 0 by default');
  } finally { delete global.window; }
});

test('loadRemovedPosts: no artist, no channel, a refusal or a failed read is null, never 0', async () => {
  const A = await import(adapterUrl);
  const calls = [];
  try {
    global.window = { api: { v2: { postHistory: { load: async (...a) => { calls.push(a); return { total: 3, posts: [] }; } } } } };
    assert.equal(await A.loadRemovedPosts(null), null);
    assert.equal(await A.loadRemovedPosts(''), null);
    assert.equal(calls.length, 0, 'no artist, no call');
    global.window = { api: { v2: {} } };
    assert.equal(await A.loadRemovedPosts(ACC), null);
    global.window = { api: { v2: { postHistory: { load: async () => { throw new Error('Invalid postHistory removed'); } } } } };
    assert.equal(await A.loadRemovedPosts(ACC), null);
    global.window = { api: { v2: { postHistory: { load: async () => ({ error: 'nope' }) } } } };
    assert.equal(await A.loadRemovedPosts(ACC), null);
    global.window = { api: { v2: { postHistory: { load: async () => ({ total: 'x', posts: [] }) } } } };
    assert.equal(await A.loadRemovedPosts(ACC), null, 'a total that is not a number is not a count');
    // An old main process ignores `removed` and answers live rows (no removedAt): not a removed list.
    global.window = { api: { v2: { postHistory: { load: async () => ({ total: 1, posts: [{ id: 1, platform: 'instagram', caption: 'live', publishedAt: null }] }) } } } };
    assert.equal(await A.loadRemovedPosts(ACC), null);
  } finally { delete global.window; }
});

test('the adapter only reads: it calls postHistory.load and nothing else', () => {
  const src = fs.readFileSync(path.join(ROOT, 'renderer', 'social', 'adapters', 'content-removed-adapter.js'), 'utf8');
  const calls = [...src.matchAll(/window\.api[\w.]*/g)].map((m) => m[0]);
  assert.ok(calls.length > 0);
  for (const c of calls) assert.ok(/^window\.api(\.v2(\.postHistory)?)?$/.test(c), c);
  assert.doesNotMatch(src, /\bfetch\(|XMLHttpRequest|postGroups|\.save\(|\.write|\.delete\(/);
});
