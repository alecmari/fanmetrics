'use strict';

// fix16 ipc-guard (break-it sweep ipc-surface-r2-1): a workspace import kept
// the replaced database's -wal / -shm, so SQLite replayed the OLD rows onto the
// imported file at the next open while the import reported success (the
// rescue case: the DB was closed or never opened). The import, its rollback and
// boot recovery all clear through _clearTransferablePaths, which now removes
// the sidecars. Because of that, a closed database's WAL is folded in before
// the snapshots are taken, so a ROLLBACK still brings back every committed row.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

function stub(specifier, exports) {
  const resolved = require.resolve(specifier);
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports };
}
stub('electron-log', { info() {}, warn() {}, error() {}, debug() {} });

const wt = require('../electron/workspace-transfer');
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'fix16-wal-'));
process.on('exit', () => { try { fs.rmSync(ROOT, { recursive: true, force: true }); } catch (_) {} });

const DB = 'fanmetrics.sqlite';

function bundle(dir) {
  const src = path.join(dir, 'src');
  fs.mkdirSync(src, { recursive: true });
  const b = new DatabaseSync(path.join(src, DB));
  b.exec("PRAGMA journal_mode=WAL; CREATE TABLE t(id INTEGER PRIMARY KEY, v TEXT); INSERT INTO t VALUES(1,'from-bundle');");
  b.close();
  fs.writeFileSync(path.join(src, 'accounts.json'), '[]');
  const zip = path.join(dir, 'bundle.zip');
  wt.exportWorkspace(src, zip, {});
  return zip;
}

// A destination whose last committed rows live only in its -wal: the app
// died before a checkpoint, so the files on disk are main + -wal + -shm.
function crashedDestination(dir) {
  const dst = path.join(dir, 'dst');
  fs.mkdirSync(dst, { recursive: true });
  const a = new DatabaseSync(path.join(dst, DB));
  a.exec("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE t(id INTEGER PRIMARY KEY, v TEXT);");
  a.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  a.exec("INSERT INTO t VALUES(1,'OLD-DESTINATION-ROW'); INSERT INTO t VALUES(2,'old-2');");
  const snap = path.join(dir, 'crash');
  for (const s of ['', '-wal', '-shm']) fs.copyFileSync(path.join(dst, DB + s), snap + s);
  a.close();
  for (const s of ['', '-wal', '-shm']) fs.copyFileSync(snap + s, path.join(dst, DB + s));
  assert.ok(fs.statSync(path.join(dst, DB + '-wal')).size > 0, 'precondition: rows only in the -wal');
  return dst;
}

const rows = (dst) => {
  const c = new DatabaseSync(path.join(dst, DB));
  try { return c.prepare('SELECT id, v FROM t ORDER BY id').all().map((r) => `${r.id}:${r.v}`); } finally { c.close(); }
};

test('import: the replaced database\'s -wal is not replayed onto the imported file', () => {
  const dir = fs.mkdtempSync(path.join(ROOT, 'imp-'));
  const zip = bundle(dir);
  const dst = crashedDestination(dir);
  const r = wt.importWorkspace(zip, dst, { onBeforeReplace() {} });
  assert.equal(r.ok, true);
  for (const s of ['-wal', '-shm', '-journal']) assert.equal(fs.existsSync(path.join(dst, DB + s)), false, `${s} removed`);
  assert.deepEqual(rows(dst), ['1:from-bundle']);
});

test('rollback: a failed import restores every committed row, including the ones only in the -wal', () => {
  const dir = fs.mkdtempSync(path.join(ROOT, 'rb-'));
  const zip = bundle(dir);
  const dst = crashedDestination(dir);
  assert.throws(() => wt.importWorkspace(zip, dst, {
    onBeforeReplace() {},
    onAfterClear() { throw new Error('boom'); },
  }), /boom/);
  assert.deepEqual(rows(dst), ['1:OLD-DESTINATION-ROW', '2:old-2']);
});

// Critic C4: the sidecars used to be removed AFTER the database file, and the
// removal throws. One rm failure then left no database, and the rollback and
// boot recovery (which clear the same way) failed too.
function healthyDestinationWithStuckWal(dir) {
  const dst = path.join(dir, 'dst');
  fs.mkdirSync(dst, { recursive: true });
  const a = new DatabaseSync(path.join(dst, DB));
  a.exec("CREATE TABLE t(id INTEGER PRIMARY KEY, v TEXT); INSERT INTO t VALUES(1,'KEEP-ME');");
  a.close();
  fs.writeFileSync(path.join(dst, 'accounts.json'), '[{"id":"keep"}]');
  // A -wal that cannot be removed: a non-empty directory (rmSync without
  // recursive refuses it, as it would an EACCES / EBUSY file).
  fs.mkdirSync(path.join(dst, DB + '-wal'));
  fs.writeFileSync(path.join(dst, DB + '-wal', 'x'), 'x');
  return dst;
}
const mainFileRows = (dst, dir) => {
  const copy = path.join(dir, 'main-only.sqlite');
  fs.copyFileSync(path.join(dst, DB), copy);
  const c = new DatabaseSync(copy);
  try { return c.prepare('SELECT id, v FROM t ORDER BY id').all().map((r) => `${r.id}:${r.v}`); } finally { c.close(); }
};

test('a sidecar that cannot be removed aborts the import with the workspace whole', () => {
  const dir = fs.mkdtempSync(path.join(ROOT, 'stuck-'));
  const zip = bundle(dir);
  const dst = healthyDestinationWithStuckWal(dir);
  assert.throws(() => wt.importWorkspace(zip, dst, { onBeforeReplace() {} }), /workspace was NOT modified/);
  assert.ok(fs.existsSync(path.join(dst, DB)), 'the database is still there');
  assert.deepEqual(mainFileRows(dst, dir), ['1:KEEP-ME']);
  assert.equal(fs.readFileSync(path.join(dst, 'accounts.json'), 'utf8'), '[{"id":"keep"}]');
  const left = fs.readdirSync(dst).filter((n) => n.startsWith('.'));
  assert.deepEqual(left, [], 'no interrupted-import marker or rollback bundle left behind');
});

test('boot recovery that cannot remove a sidecar leaves the database in place', () => {
  const dir = fs.mkdtempSync(path.join(ROOT, 'rec-'));
  const zip = bundle(dir);
  const dst = healthyDestinationWithStuckWal(dir);
  const rollbackPath = path.join(dst, '.rollback-test.zip');
  fs.copyFileSync(zip, rollbackPath);
  fs.writeFileSync(path.join(dst, '.import-in-progress.json'), JSON.stringify({ rollbackPath, startedAt: Date.now() }));
  const r = wt.recoverInterruptedImport(dst);
  assert.equal(r.recovered, false);
  assert.ok(fs.existsSync(path.join(dst, DB)), 'the database was not deleted before the failing sidecar');
  assert.deepEqual(mainFileRows(dst, dir), ['1:KEEP-ME']);
});
