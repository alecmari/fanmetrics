'use strict';

// 1.7 remembered import mappings and undoable batches (migration 070,
// import-mappings.js).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'v17-imp-'));
require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'), filename: require.resolve('electron'), loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};
try {
  require.cache[require.resolve('electron-log')] = {
    id: require.resolve('electron-log'), filename: require.resolve('electron-log'), loaded: true,
    exports: { info: () => {}, warn: () => {}, error: () => {} },
  };
} catch (_) { /* ok */ }

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const M = require('../electron/v2/write-models/import-mappings');

const NOW = '2026-10-01T12:00:00.000Z';
let n = 0;
function fresh() {
  closeDatabase();
  n += 1;
  bootstrap(path.join(TEST_BASE, `i-${n}.sqlite`));
  const db = getDb();
  db.prepare('INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?,?,?,?)').run('a1', 'Artist', NOW, NOW);
  return db;
}
function importRow(db, id) {
  db.prepare("INSERT INTO stream_imports (id, account_id, service, row_count, created_at) VALUES (?, 'a1', 'spotify', 1, ?)").run(id, NOW);
}
const count = (db, t) => db.prepare(`SELECT COUNT(*) AS c FROM ${t}`).get().c;

test.after(() => { closeDatabase(); fs.rmSync(TEST_BASE, { recursive: true, force: true }); });

test('signature ignores column order, case, spacing and BOM; keeps duplicates and distinct names', () => {
  const a = M.headerSignature(['Date', 'Streams', 'Listeners']);
  assert.match(a, /^[0-9a-f]{64}$/);
  assert.equal(M.headerSignature(['Listeners', 'date ', 'STREAMS']), a, 'order and case do not matter');
  assert.equal(M.headerSignature(['﻿Date', 'Streams', '  Listeners', '']), a, 'BOM, padding and empty trailing cell');
  assert.equal(M.headerSignature(['Date', 'Streams', 'Listeners', 'Saves']) === a, false, 'an added column is a new file');
  assert.equal(M.headerSignature(['Date', 'Streams', 'Listener']) === a, false, 'a renamed column is a new file');
  assert.notEqual(M.headerSignature(['Date', 'Date', 'Streams']), M.headerSignature(['Date', 'Streams']), 'duplicates count');
  assert.throws(() => M.headerSignature([]), /required/);
  assert.throws(() => M.headerSignature(['', ' ']), /required/);
  assert.throws(() => M.headerSignature('Date'), /required/);
  assert.throws(() => M.headerSignature([1]), /text/);
});

test('mapping lookup by signature: a reordered file finds the same mapping; touch records last used', () => {
  const db = fresh();
  const mapping = { Date: 'date', Streams: 'streams' };
  const { signature } = M.saveMapping({ headers: ['Date', 'Streams'], mapping, accountId: 'a1' }, { db, now: NOW });
  const hit = M.lookupMapping({ headers: ['streams', 'DATE'] }, { db });
  assert.equal(hit.signature, signature);
  assert.deepEqual(hit.mapping, { date: 'date', streams: 'streams' }, 'keys are stored normalized');
  assert.equal(hit.lastUsedAt, null);
  assert.equal(hit.useCount, 0, 'a plain lookup is read-only');
  const used = M.lookupMapping({ headers: ['Date', 'Streams'], touch: true }, { db, now: '2026-10-02T00:00:00.000Z' });
  assert.equal(used.lastUsedAt, '2026-10-02T00:00:00.000Z');
  assert.equal(used.useCount, 1);
  assert.equal(M.lookupMapping({ headers: ['Date', 'Streams', 'Saves'] }, { db }), null);
  // Re-saving replaces the choice, keeps the use history.
  M.saveMapping({ headers: ['Date', 'Streams'], mapping: { Date: 'date', Streams: 'listeners' } }, { db, now: NOW });
  const again = M.lookupMapping({ headers: ['Date', 'Streams'] }, { db });
  assert.equal(again.mapping.streams, 'listeners');
  assert.equal(again.useCount, 1);
  assert.equal(count(db, 'import_mappings'), 1);
  assert.throws(() => M.saveMapping({ headers: ['Date'], mapping: null }, { db }), /Mapping/);
  assert.throws(() => M.saveMapping({ headers: ['Date'], mapping: { Date: 'date' }, accountId: 'ghost' }, { db }), /Artist not found/);
  assert.equal(M.deleteMapping({ headers: ['date', 'streams'] }, { db }).ok, true);
  assert.equal(M.lookupMapping({ headers: ['Date', 'Streams'] }, { db }), null);
});

test('F7: a remembered mapping RESOLVES against a reordered, re-cased file, column by column', () => {
  const db = fresh();
  M.saveMapping({ headers: ['Date', 'Streams', 'Listeners'], mapping: { Date: 'date', Streams: 'streams', Listeners: null } }, { db, now: NOW });
  const file = ['  LISTENERS', 'STREAMS', 'date', 'Notes'];
  // 'Notes' makes it a different file: not found, nothing guessed.
  assert.equal(M.lookupMapping({ headers: file }, { db }), null);
  const reordered = ['STREAMS', 'date', 'Listeners'];
  const hit = M.lookupMapping({ headers: reordered }, { db });
  assert.deepEqual(M.resolveColumns(reordered, hit.mapping).map((c) => [c.index, c.target]), [[0, 'streams'], [1, 'date'], [2, null]]);
  // An unmapped or empty column resolves to null.
  assert.deepEqual(M.resolveColumns(['x', ''], hit.mapping).map((c) => c.target), [null, null]);
  // Keys must be columns of the file; names are matched after normalizing.
  assert.throws(() => M.saveMapping({ headers: ['Date', 'Streams'], mapping: { Bogus: 'streams' } }, { db }), /does not have/);
  assert.throws(() => M.saveMapping({ headers: ['Date', 'Streams'], mapping: { Date: 'date', ' date ': 'date' } }, { db }), /twice/);
  // Two columns with one name cannot be told apart: refuse to remember, still computable.
  assert.throws(() => M.saveMapping({ headers: ['Date', 'Date', 'Streams'], mapping: { Date: 'date' } }, { db }), /same name/);
  assert.equal(M.lookupMapping({ headers: ['Date', 'Date', 'Streams'] }, { db }), null);
});

test('createBatch is idempotent by id and by live file fingerprint', () => {
  const db = fresh();
  const a = M.createBatch({ id: 'b1', kind: 'history', accountId: 'a1', fileSha: 'abc' }, { db, now: NOW });
  assert.deepEqual([a.id, a.existing], ['b1', false]);
  assert.deepEqual(M.createBatch({ id: 'b1', kind: 'history', accountId: 'a1' }, { db, now: NOW }), { ok: true, id: 'b1', existing: true, undone: false });
  const same = M.createBatch({ kind: 'history', accountId: 'a1', fileSha: 'abc' }, { db, now: NOW });
  assert.deepEqual([same.id, same.existing], ['b1', true]);
  assert.equal(M.createBatch({ kind: 'history', accountId: 'a1', fileSha: 'other' }, { db, now: NOW }).existing, false);
  assert.equal(count(db, 'import_batches'), 2);
  M.undoBatch({ batchId: 'b1' }, { db, now: NOW });
  assert.equal(M.createBatch({ kind: 'history', accountId: 'a1', fileSha: 'abc' }, { db, now: NOW }).existing, false, 'after undo the file can be imported again');
  assert.throws(() => M.createBatch({ kind: '' }, { db }), /required/);
  assert.throws(() => M.createBatch({ kind: 'x', mappingSignature: 'zz' }, { db }), /signature/);
});

test('F12/R12: reusing a batch id for a different kind or artist is refused, not silently "existing"', () => {
  const db = fresh();
  M.createBatch({ id: 'b1', kind: 'history', accountId: 'a1' }, { db, now: NOW });
  assert.throws(() => M.createBatch({ id: 'b1', kind: 'playlists', accountId: 'a1' }, { db }), /different import/);
  assert.throws(() => M.createBatch({ id: 'b1', kind: 'history' }, { db }), /different import/);
  assert.equal(count(db, 'import_batches'), 1);
});

test('insertAndRecord records only rows it created; bad rows and tables are refused', () => {
  const db = fresh();
  const { id } = M.createBatch({ kind: 'history', accountId: 'a1' }, { db, now: NOW });
  const row = (rid) => ({ id: rid, account_id: 'a1', service: 'spotify', row_count: 1, created_at: NOW });
  assert.deepEqual(M.insertAndRecord({ batchId: id, table: 'stream_imports', row: row('s1') }, { db }), { ok: true, inserted: true });
  assert.deepEqual(M.insertAndRecord({ batchId: id, table: 'stream_imports', row: row('s1') }, { db }), { ok: true, inserted: false }, 're-inserting adds nothing');
  const bulk = M.insertRowsAndRecord({ batchId: id, table: 'stream_imports', rows: [row('s1'), row('s2'), row('s3')] }, { db });
  assert.deepEqual([bulk.inserted, bulk.skipped, bulk.rowCount], [2, 1, 3]);
  assert.equal(M.getBatch({ batchId: id }, { db }).rowCount, 3);
  // Real errors are not swallowed as "already there".
  assert.throws(() => M.insertAndRecord({ batchId: id, table: 'stream_imports', row: { id: 'bad', account_id: 'a1' } }, { db }), /NOT NULL/);
  assert.throws(() => M.insertAndRecord({ batchId: id, table: 'stream_imports', row: { id: 'x', nope: 1 } }, { db }), /column the table does not have/);
  assert.equal(count(db, 'import_batch_rows'), 3);
  // Allowlist: events, accounts and injection are all refused; unknown allowlisted table is "Unknown".
  // journal_notes is a target ONLY for a history batch (a history file's Notes column, BG-3):
  // a stream-csv batch cannot write a Journal note (critic F5 repro E).
  assert.equal(M.IMPORT_TARGETS.includes('journal_notes'), false);
  assert.deepEqual(M.KIND_TARGETS.history, ['journal_notes']);
  const other = M.createBatch({ kind: 'stream-csv', accountId: 'a1' }, { db, now: NOW }).id;
  assert.throws(() => M.insertAndRecord({ batchId: other, table: 'journal_notes', row: { id: 'jn', account_id: 'a1', scope_type: 'artist', body: 'hi', created_at: NOW, updated_at: NOW } }, { db }), /cannot be part/);
  for (const t of ['events', 'accounts', 'import_batches', 'x"; DROP TABLE accounts;--']) {
    assert.throws(() => M.insertAndRecord({ batchId: id, table: t, row: { id: 'x' } }, { db }), /cannot be part/);
  }
  assert.throws(() => M.insertAndRecord({ batchId: id, table: 'nope', row: { id: 1 } }, { db, importTargets: ['nope'] }), /Unknown table/);
  assert.throws(() => M.insertAndRecord({ batchId: 'ghost', table: 'stream_imports', row: row('z') }, { db }), /Import not found/);
  assert.throws(() => M.insertRowsAndRecord({ batchId: id, table: 'stream_imports', rows: [] }, { db }), /No rows/);
  assert.equal(typeof M.recordRows, 'undefined', 'there is no way to record a row you did not insert');
});

test('F1/R9: undo never deletes a row another import made or one that existed before', () => {
  const db = fresh();
  const row = (rid) => ({ id: rid, account_id: 'a1', service: 'spotify', row_count: 1, created_at: NOW });
  importRow(db, 'pre'); // the owner's own row, before any import
  const A = M.createBatch({ kind: 'history', accountId: 'a1', fileSha: 'A' }, { db, now: NOW }).id;
  const B = M.createBatch({ kind: 'history', accountId: 'a1', fileSha: 'B' }, { db, now: NOW }).id;
  M.insertAndRecord({ batchId: A, table: 'stream_imports', row: row('s1') }, { db });
  // The overlapping second import tries s1 (from A) and pre (from the owner), and adds s2.
  const r = M.insertRowsAndRecord({ batchId: B, table: 'stream_imports', rows: [row('s1'), row('pre'), row('s2')] }, { db });
  assert.equal(r.inserted, 1);
  assert.equal(M.undoBatch({ batchId: B }, { db, now: NOW }).deleted, 1);
  assert.deepEqual(db.prepare('SELECT id FROM stream_imports ORDER BY id').all().map((x) => x.id), ['pre', 's1']);
  assert.equal(M.undoBatch({ batchId: A }, { db, now: NOW }).deleted, 1);
  assert.deepEqual(db.prepare('SELECT id FROM stream_imports').all().map((x) => x.id), ['pre']);
});

test('undo twice: first deletes exactly the recorded rows, second is a no-op', () => {
  const db = fresh();
  const { id } = M.createBatch({ kind: 'history', accountId: 'a1' }, { db, now: NOW });
  const row = (rid) => ({ id: rid, account_id: 'a1', service: 'spotify', row_count: 1, created_at: NOW });
  importRow(db, 'keep');
  M.insertRowsAndRecord({ batchId: id, table: 'stream_imports', rows: [row('s1'), row('s2')] }, { db });
  const first = M.undoBatch({ batchId: id }, { db, now: '2026-10-03T00:00:00.000Z' });
  assert.deepEqual({ ...first, plan: undefined }, { ok: true, alreadyUndone: false, deleted: 2, missing: 0, edited: 0, keptCaptured: 0, blockers: [], corrected: [], plan: undefined });
  assert.deepEqual(first.plan.map((p) => p.fate), ['removed', 'removed']);
  assert.deepEqual(db.prepare('SELECT id FROM stream_imports').all().map((r) => r.id), ['keep']);
  assert.equal(M.getBatch({ batchId: id }, { db }).undoneAt, '2026-10-03T00:00:00.000Z');
  // The owner re-creates a row with the same key after the undo: a second undo must not touch it.
  importRow(db, 's1');
  const second = M.undoBatch({ batchId: id }, { db, now: '2026-10-04T00:00:00.000Z' });
  assert.deepEqual(second, { ok: true, alreadyUndone: true, deleted: 0, missing: 0, edited: null, keptCaptured: null, blockers: [], corrected: [], plan: [] });
  assert.equal(count(db, 'stream_imports'), 2);
  assert.equal(M.getBatch({ batchId: id }, { db }).undoneAt, '2026-10-03T00:00:00.000Z', 'undone_at is not re-stamped');
  assert.throws(() => M.insertAndRecord({ batchId: id, table: 'stream_imports', row: row('s9') }, { db }), /already undone/);
  assert.throws(() => M.undoBatch({ batchId: 'ghost' }, { db }), /Import not found/);
});

test('undo counts rows that are already gone and handles composite keys and generated ids', () => {
  const db = fresh();
  db.exec('CREATE TABLE import_probe (a TEXT NOT NULL, b INTEGER NOT NULL, v TEXT, PRIMARY KEY (a, b))');
  db.exec('CREATE TABLE import_auto (id INTEGER PRIMARY KEY, v TEXT)');
  const ctx = { db, now: NOW, importTargets: ['import_probe', 'import_auto'] };
  const { id } = M.createBatch({ kind: 'probe' }, ctx);
  M.insertRowsAndRecord({ batchId: id, table: 'import_probe', rows: [{ a: 'x', b: 1, v: 'p' }, { a: 'x', b: 2, v: 'q' }, { a: 'x', b: 1, v: 'dup' }] }, ctx);
  M.insertAndRecord({ batchId: id, table: 'import_auto', row: { v: 'auto' } }, ctx);
  assert.equal(count(db, 'import_batch_rows'), 3, 'a duplicate key is not a second row');
  db.exec('DELETE FROM import_probe WHERE b = 2');
  const undone = M.undoBatch({ batchId: id }, ctx);
  assert.deepEqual([undone.deleted, undone.missing, undone.edited, undone.blockers], [2, 1, 0, []]);
  assert.equal(count(db, 'import_probe'), 0);
  assert.equal(count(db, 'import_auto'), 0, 'an INTEGER PRIMARY KEY assigned by SQLite is recorded by its value');
});

test('an undo blocked by a dependent row changes nothing and stays undoable', () => {
  const db = fresh();
  db.exec('CREATE TABLE import_child (id TEXT PRIMARY KEY, p TEXT NOT NULL REFERENCES stream_imports(id) ON DELETE RESTRICT)');
  const ctx = { db, now: NOW };
  const row = (rid) => ({ id: rid, account_id: 'a1', service: 'spotify', row_count: 1, created_at: NOW });
  const { id } = M.createBatch({ kind: 'probe' }, ctx);
  M.insertRowsAndRecord({ batchId: id, table: 'stream_imports', rows: [row('other'), row('parent')] }, ctx);
  db.exec("INSERT INTO import_child VALUES ('c', 'parent')");
  assert.throws(() => M.undoBatch({ batchId: id }, ctx), /cannot be undone/);
  assert.equal(count(db, 'stream_imports'), 2, 'nothing was deleted');
  assert.equal(M.getBatch({ batchId: id }, ctx).undone, false);
  db.exec('DELETE FROM import_child');
  assert.equal(M.undoBatch({ batchId: id }, ctx).deleted, 2);
});

test('F2/R10: undo refuses instead of cascading into or nulling rows outside the batch; preview says so', () => {
  const db = fresh();
  db.exec('CREATE TABLE import_cascade (id TEXT PRIMARY KEY, p TEXT NOT NULL REFERENCES stream_imports(id) ON DELETE CASCADE)');
  db.exec('CREATE TABLE import_nulls (id TEXT PRIMARY KEY, p TEXT REFERENCES stream_imports(id) ON DELETE SET NULL)');
  const ctx = { db, now: NOW };
  const row = (rid) => ({ id: rid, account_id: 'a1', service: 'spotify', row_count: 1, created_at: NOW });
  const { id } = M.createBatch({ kind: 'probe' }, ctx);
  M.insertAndRecord({ batchId: id, table: 'stream_imports', row: row('s1') }, ctx);
  db.exec("INSERT INTO import_cascade VALUES ('c1', 's1')");
  db.exec("INSERT INTO import_nulls VALUES ('n1', 's1')");
  const pre = M.undoPreview({ batchId: id }, ctx);
  assert.deepEqual(pre.blockers.map((b) => [b.dependentTable, b.count]).sort(), [['import_cascade', 1], ['import_nulls', 1]]);
  assert.equal(pre.deleted, 0);
  assert.equal(count(db, 'stream_imports'), 1, 'preview changes nothing');
  assert.throws(() => M.undoBatch({ batchId: id }, ctx), /cannot be undone/);
  assert.equal(count(db, 'import_cascade'), 1);
  assert.equal(db.prepare("SELECT p FROM import_nulls WHERE id = 'n1'").get().p, 's1');
  // Once the outside rows are gone, undo works; dependents recorded IN the batch go first.
  db.exec('DELETE FROM import_cascade; DELETE FROM import_nulls');
  const ctx2 = { ...ctx, importTargets: ['import_cascade'] };
  M.insertAndRecord({ batchId: id, table: 'import_cascade', row: { id: 'mine', p: 's1' } }, ctx2);
  const ok = M.undoPreview({ batchId: id }, ctx2);
  assert.deepEqual([ok.deleted, ok.blockers.length], [2, 0]);
  assert.equal(M.undoBatch({ batchId: id }, ctx2).deleted, 2);
  assert.equal(count(db, 'stream_imports') + count(db, 'import_cascade'), 0);
});

test('undo KEEPS a row changed after the import and reports it as edited', () => {
  const db = fresh();
  db.exec('CREATE TABLE import_edit (id TEXT PRIMARY KEY, v TEXT)');
  const ctx = { db, now: NOW, importTargets: ['import_edit'] };
  const { id } = M.createBatch({ kind: 'probe' }, ctx);
  M.insertRowsAndRecord({ batchId: id, table: 'import_edit', rows: [{ id: 'a', v: '1' }, { id: 'b', v: '2' }] }, ctx);
  db.exec("UPDATE import_edit SET v = 'owner typed this' WHERE id = 'b'");
  const pre = M.undoPreview({ batchId: id }, ctx);
  assert.deepEqual([pre.deleted, pre.edited], [1, 1]);
  assert.deepEqual(pre.plan.map((p) => [p.key.id, p.fate, p.row.v]).sort(), [['a', 'removed', '1'], ['b', 'kept-changed', '2']]);
  assert.equal(M.undoBatch({ batchId: id }, ctx).edited, 1);
  assert.deepEqual(db.prepare('SELECT id, v FROM import_edit').all().map((r) => ({ ...r })), [{ id: 'b', v: 'owner typed this' }]);
});

test('H1: a later scraper upsert into an imported daily_snapshots row survives Undo', () => {
  const db = fresh();
  const S = require('../electron/v2/write-models/snapshots');
  const { id } = M.createBatch({ kind: 'history', accountId: 'a1' }, { db, now: NOW });
  const snap = (followers) => ({ followers, followers_source: 'graph', payload_json: '{}' });
  M.insertAndRecord({ batchId: id, table: 'daily_snapshots', row: {
    account_id: 'a1', platform_key: 'instagram', base_platform: 'instagram', snapshot_date: '2026-10-01', scraped_at: NOW, followers: 1000, payload_json: '{}' } }, { db, now: NOW });
  S.upsertDailySnapshot({ accountId: 'a1', platformKey: 'instagram', snapshotDate: '2026-10-01', scrapedAt: '2026-10-01T20:00:00.000Z', snapshot: snap(1234) });
  assert.equal(db.prepare('SELECT followers FROM daily_snapshots').get().followers, 1234, 'the scraper really did merge into the row');
  const pre = M.undoPreview({ batchId: id }, { db });
  assert.deepEqual([pre.deleted, pre.edited], [0, 1]);
  const out = M.undoBatch({ batchId: id }, { db, now: NOW });
  assert.deepEqual([out.deleted, out.edited], [0, 1]);
  assert.equal(db.prepare('SELECT followers FROM daily_snapshots').get().followers, 1234, 'the real capture is still there');
  // BG-2/BG-8: a kept row means the import is only partly undone, and the plan says a capture kept it.
  assert.deepEqual([out.partial, out.code, out.kept, out.keptCaptured], [true, 'undo-partial', 1, 1]);
  assert.equal(pre.plan[0].fate, 'kept-captured');
  const b = M.getBatch({ batchId: id }, { db });
  assert.deepEqual([b.undone, b.undoneAt, b.partialUndoAt], [false, null, NOW]);
});

test('H1: a reused rowid never lets Undo delete somebody else\'s capture', () => {
  const db = fresh();
  const { id } = M.createBatch({ kind: 'history', accountId: 'a1' }, { db, now: NOW });
  M.insertAndRecord({ batchId: id, table: 'daily_snapshots', row: {
    account_id: 'a1', platform_key: 'instagram', base_platform: 'instagram', snapshot_date: '2026-10-01', scraped_at: NOW, followers: 1, payload_json: '{}' } }, { db, now: NOW });
  const rowid = db.prepare('SELECT id FROM daily_snapshots').get().id;
  db.exec('DELETE FROM daily_snapshots'); // deleted elsewhere; the rowid is free again
  db.prepare(`INSERT INTO daily_snapshots (id, account_id, platform_key, base_platform, snapshot_date, scraped_at, followers, payload_json)
              VALUES (?, 'a1', 'youtube', 'youtube', '2026-10-05', ?, 77, '{}')`).run(rowid, NOW);
  const out = M.undoBatch({ batchId: id }, { db, now: NOW });
  assert.deepEqual([out.deleted, out.edited], [0, 1]);
  assert.equal(db.prepare("SELECT followers FROM daily_snapshots WHERE platform_key = 'youtube'").get().followers, 77);
});

test('L4: undo works without the ctx.importTargets used at record time', () => {
  const db = fresh();
  db.exec('CREATE TABLE import_extra (id TEXT PRIMARY KEY, v TEXT)');
  const { id } = M.createBatch({ kind: 'probe' }, { db, now: NOW });
  M.insertAndRecord({ batchId: id, table: 'import_extra', row: { id: 'x', v: '1' } }, { db, now: NOW, importTargets: ['import_extra'] });
  assert.equal(M.undoBatch({ batchId: id }, { db, now: NOW }).deleted, 1);
  assert.equal(count(db, 'import_extra'), 0);
});

test('listBatches newest first, filtered by artist', () => {
  const db = fresh();
  M.createBatch({ id: 'old', kind: 'history', accountId: 'a1' }, { db, now: '2026-09-01T00:00:00.000Z' });
  M.createBatch({ id: 'new', kind: 'history', accountId: 'a1' }, { db, now: '2026-10-01T00:00:00.000Z' });
  M.createBatch({ id: 'none', kind: 'history' }, { db, now: '2026-10-02T00:00:00.000Z' });
  assert.deepEqual(M.listBatches({ accountId: 'a1' }, { db }).map((b) => b.id), ['new', 'old']);
  assert.equal(M.listBatches({}, { db }).length, 3);
});

test('N4/H1: edited is a known number for every table, and an already-undone batch reports it as unknown (L5)', () => {
  const db = fresh();
  const { id } = M.createBatch({ kind: 'streams', accountId: 'a1' }, { db, now: NOW });
  M.insertAndRecord({ batchId: id, table: 'stream_imports', row: { id: 'si1', account_id: 'a1', service: 'spotify', row_count: 1, created_at: NOW } }, { db, now: NOW });
  assert.equal(M.undoPreview({ batchId: id }, { db }).edited, 0);
  assert.equal(M.undoBatch({ batchId: id }, { db, now: NOW }).edited, 0);
  assert.equal(M.undoPreview({ batchId: id }, { db }).edited, null);
  assert.equal(M.undoBatch({ batchId: id }, { db, now: NOW }).edited, null);
});

test('N6: mapping values must be metric names (or null), at least one column mapped', () => {
  const db = fresh();
  const bad = (mapping) => assert.throws(() => M.saveMapping({ headers: ['Date', 'Streams'], mapping }, { db, now: NOW }), /maps to a metric|Map at least one|Mapping is required/);
  bad({ Date: { evil: [1, 2] } });
  bad({ Date: 3 });
  bad({ Date: '' });
  bad({ Date: 'x'.repeat(61) });
  bad({ Date: 'day' }); // BG-7: only MAPPING_TARGETS, never any short string
  bad({ Date: 'Followers' });
  bad({});
  bad({ Date: null, Streams: null });
  M.saveMapping({ headers: ['Date', 'Streams'], mapping: { Date: 'date', Streams: null } }, { db, now: NOW });
  assert.deepEqual(M.lookupMapping({ headers: ['Streams', 'Date'] }, { db }).mapping, { date: 'date', streams: null });
});

test('N6: createBatch says when the batch it returns is undone; resolveColumns marks duplicate names ambiguous', () => {
  const db = fresh();
  const { id } = M.createBatch({ id: 'u1', kind: 'streams', accountId: 'a1' }, { db, now: NOW });
  M.undoBatch({ batchId: id }, { db, now: NOW });
  const again = M.createBatch({ id: 'u1', kind: 'streams', accountId: 'a1' }, { db, now: NOW });
  assert.deepEqual([again.existing, again.undone], [true, true]);
  assert.throws(() => M.insertAndRecord({ batchId: id, table: 'stream_imports', row: { id: 'x', account_id: 'a1', service: 's', row_count: 1, created_at: NOW } }, { db, now: NOW }), /already undone/);
  const cols = M.resolveColumns(['Date', 'DATE', 'Streams'], { date: 'date', streams: 'streams' });
  assert.deepEqual(cols.map((c) => c.target), [null, null, 'streams']);
  assert.deepEqual(cols.map((c) => !!c.ambiguous), [true, true, false]);
});
