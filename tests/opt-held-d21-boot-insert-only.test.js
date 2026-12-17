'use strict';

// 2026-09-27 optimize-16 held-writes — D21: the boot importer is INSERT-ONLY.
// Owner-approved (MORNING-DECISIONS §3). Pinned:
//   1. upsertPost({ insertOnly }) never rewrites an existing row, reports
//      removed rows, never merges into / revives a Facebook twin; the default
//      (live mirror) path still updates in place (byte-identical behaviour).
//   2. upsertDailySnapshot({ insertOnly }) never overwrites a stored day; the
//      default path still does.
//   3. importPostIndexForAccount end to end: an existing post keeps its stored
//      caption, a new entry is inserted, a REMOVED post gains no metric point.
//   4. importAnalyticsForAccount end to end: a stored day is not overwritten, a
//      missing day is added.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { installElectronStub, makeTempBase, freshDb, cleanup } = require('./helpers/concurrency');

const BASE = makeTempBase('opt-held-d21');
installElectronStub(BASE);
try {
  const resolved = require.resolve('electron-log');
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports: { info() {}, warn() {}, error() {}, debug() {} } };
} catch (_) { /* ok */ }

const { closeDatabase } = require('../electron/v2/db/index');
const { upsertPost, upsertMetricPoint } = require('../electron/v2/write-models/posts');
const { upsertDailySnapshot } = require('../electron/v2/write-models/snapshots');
const { importPostIndexForAccount } = require('../electron/v2/import/import-post-index');
const { importAnalyticsForAccount } = require('../electron/v2/import/import-analytics');

process.on('exit', () => { try { closeDatabase(); } catch (_) {} cleanup(BASE); });

const ACC = 'acct-d21';
const NOW = '2026-09-01T00:00:00.000Z';
let n = 0;
function newDb() {
  n += 1;
  const db = freshDb(BASE, `d21-${n}.sqlite`);
  db.prepare('INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)').run(ACC, 'Artist', NOW, NOW);
  return db;
}

test('upsertPost insertOnly: existing row untouched; default path still updates', () => {
  const db = newDb();
  const first = upsertPost({ accountId: ACC, platformKey: 'instagram', post: { id: 'p1', caption: 'fixed caption', date: '2026-08-01' } });
  assert.ok(first.id);
  const again = upsertPost({ accountId: ACC, platformKey: 'instagram', post: { id: 'p1', caption: 'legacy json caption', date: '2026-08-01' }, insertOnly: true });
  assert.equal(again.skipped, true);
  assert.equal(again.deleted, false);
  assert.equal(again.id, first.id);
  assert.equal(db.prepare('SELECT caption FROM posts WHERE id = ?').get(first.id).caption, 'fixed caption');
  // Live mirror path (no flag) is unchanged: it still overwrites.
  upsertPost({ accountId: ACC, platformKey: 'instagram', post: { id: 'p1', caption: 'fresh capture', date: '2026-08-01' } });
  assert.equal(db.prepare('SELECT caption FROM posts WHERE id = ?').get(first.id).caption, 'fresh capture');
  // A new post is inserted.
  const fresh = upsertPost({ accountId: ACC, platformKey: 'instagram', post: { id: 'p2', caption: 'new', date: '2026-08-02' }, insertOnly: true });
  assert.equal(fresh.inserted, true);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM posts').get().n, 2);
});

test('upsertPost insertOnly: a removed post is reported deleted and never revived', () => {
  const db = newDb();
  const r = upsertPost({ accountId: ACC, platformKey: 'facebook', post: { id: 'pfbid0AAA', caption: 'A long enough caption about the new single out now everywhere', date: '2026-08-01T12:00:00Z' } });
  db.prepare('UPDATE posts SET deleted_at = ? WHERE id = ?').run(NOW, r.id);
  const same = upsertPost({ accountId: ACC, platformKey: 'facebook', post: { id: 'pfbid0AAA', caption: 'A long enough caption about the new single out now everywhere', date: '2026-08-01T12:00:00Z' }, insertOnly: true });
  assert.equal(same.skipped, true);
  assert.equal(same.deleted, true);
  // A flip id with the same content signature must not revive the removed row.
  const flip = upsertPost({ accountId: ACC, platformKey: 'facebook', post: { id: 'fb_hash123', caption: 'A long enough caption about the new single out now everywhere', date: '2026-08-01T12:00:00Z' }, insertOnly: true });
  assert.equal(flip.skipped, true);
  const rows = db.prepare('SELECT id, deleted_at FROM posts').all();
  assert.equal(rows.length, 1);
  assert.ok(rows[0].deleted_at, 'still removed');
});

test('upsertDailySnapshot insertOnly: stored day kept, missing day added; default still updates', () => {
  const db = newDb();
  const base = { accountId: ACC, platformKey: 'instagram', snapshotDate: '2026-08-01', scrapedAt: '2026-08-01T12:00:00Z' };
  upsertDailySnapshot({ ...base, snapshot: { followers: 1000, following: 5 } });
  const r = upsertDailySnapshot({ ...base, snapshot: { followers: 999, following: 99 }, insertOnly: true });
  assert.equal(r.inserted, false);
  const row = db.prepare("SELECT followers, following FROM daily_snapshots WHERE snapshot_date = '2026-08-01'").get();
  assert.deepEqual({ ...row }, { followers: 1000, following: 5 });
  const r2 = upsertDailySnapshot({ ...base, snapshotDate: '2026-08-02', snapshot: { followers: 1001 }, insertOnly: true });
  assert.equal(r2.inserted, true);
  upsertDailySnapshot({ ...base, snapshot: { followers: 1000, following: 7 } });
  assert.equal(db.prepare("SELECT following FROM daily_snapshots WHERE snapshot_date = '2026-08-01'").get().following, 7);
});

test('importPostIndexForAccount: insert-only, and a removed post gets no metric point', () => {
  const db = newDb();
  const live = upsertPost({ accountId: ACC, platformKey: 'instagram', post: { id: 'live1', caption: 'repaired caption', date: '2026-08-01' } });
  const gone = upsertPost({ accountId: ACC, platformKey: 'instagram', post: { id: 'gone1', caption: 'removed', date: '2026-08-01' } });
  db.prepare('UPDATE posts SET deleted_at = ? WHERE id = ?').run('2026-08-05T00:00:00Z', gone.id);
  upsertMetricPoint({ postId: gone.id, capturedAt: '2026-08-04T00:00:00Z', likes: 3 });

  const dataDir = path.join(BASE, `data-${n}`);
  fs.mkdirSync(path.join(dataDir, ACC), { recursive: true });
  const index = {
    _formatVersion: 2,
    'instagram\u0000live1': { caption: 'stale json caption', date: '2026-08-01', likes: 10, lastRefreshed: '2026-08-10T00:00:00Z' },
    'instagram\u0000gone1': { caption: 'removed', date: '2026-08-01', likes: 9, lastRefreshed: '2026-08-10T00:00:00Z' },
    'instagram\u0000new1': { caption: 'brand new', date: '2026-08-09', likes: 1, lastRefreshed: '2026-08-10T00:00:00Z' },
  };
  fs.writeFileSync(path.join(dataDir, ACC, 'post-index.json'), JSON.stringify(index));

  const res = importPostIndexForAccount(ACC, dataDir);
  assert.deepEqual({ inserted: res.inserted, skippedExisting: res.skippedExisting, skippedRemoved: res.skippedRemoved }, { inserted: 1, skippedExisting: 1, skippedRemoved: 1 });
  assert.equal(db.prepare('SELECT caption FROM posts WHERE id = ?').get(live.id).caption, 'repaired caption');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM post_metric_points WHERE post_id = ?').get(gone.id).n, 1, 'no point added after removal');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM post_metric_points WHERE post_id = ?').get(live.id).n, 1, 'live post still gains its insert-only point');
  assert.equal(db.prepare("SELECT COUNT(*) n FROM posts WHERE external_post_id = 'new1'").get().n, 1);
  // Re-running is a no-op.
  const again = importPostIndexForAccount(ACC, dataDir);
  assert.equal(again.inserted, 0);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM post_metric_points').get().n, 3);
});

test('importAnalyticsForAccount: never overwrites a stored day, adds a missing one', () => {
  const db = newDb();
  upsertDailySnapshot({ accountId: ACC, platformKey: 'tiktok', snapshotDate: '2026-08-01', scrapedAt: '2026-08-01T12:00:00Z', snapshot: { followers: 500 } });
  const dataDir = path.join(BASE, `adata-${n}`);
  fs.mkdirSync(path.join(dataDir, ACC), { recursive: true });
  fs.writeFileSync(path.join(dataDir, ACC, 'tiktok-2026-08-01.json'), JSON.stringify({ followers: 1 }));
  fs.writeFileSync(path.join(dataDir, ACC, 'tiktok-2026-08-02.json'), JSON.stringify({ followers: 502 }));
  importAnalyticsForAccount(ACC, dataDir);
  const rows = db.prepare("SELECT snapshot_date d, followers f FROM daily_snapshots WHERE platform_key = 'tiktok' ORDER BY d").all().map((r) => ({ ...r }));
  assert.deepEqual(rows, [{ d: '2026-08-01', f: 500 }, { d: '2026-08-02', f: 502 }]);
});
