'use strict';

// fix16 backup team — Restore: quiesce before the safety copy, never close over
// an unfolded WAL, never drop the original WAL before the swap, and never offer
// or accept a damaged copy. Findings: backup-migrate-r1-2, r2-3, r2-4, r1-3,
// r2-6. Temp dirs only; never a real profile.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const bs = require('../electron/backup-service');

function profile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fix16-restore-'));
  const dbPath = path.join(dir, 'fanmetrics.sqlite');
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode=WAL');
  db.exec('CREATE TABLE schema_migrations (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, applied_at TEXT NOT NULL)');
  db.prepare('INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)').run('065_x.sql', 'x');
  db.exec('CREATE TABLE t (x INTEGER)');
  db.exec('INSERT INTO t VALUES (1)');
  db.exec('CREATE TABLE f (b BLOB)');
  const ins = db.prepare('INSERT INTO f VALUES (randomblob(4000))');
  for (let i = 0; i < 100; i++) ins.run();
  return { dir, dbPath, db, backups: path.join(dir, 'backups') };
}

function service(p, over = {}) {
  const state = { open: true, closes: 0 };
  const svc = bs.createBackupService({
    now: () => Date.now(),
    db: () => (state.open ? p.db : null),
    dbPath: () => p.dbPath,
    settings: () => ({}),
    statfs: async () => ({ bavail: 1e9, bsize: 4096 }),
    appHead: () => 65,
    checkpointDb: over.checkpointDb || (() => {
      const row = p.db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get();
      return { ok: !row.busy, ...row };
    }),
    closeDb: () => { p.db.close(); state.open = false; state.closes += 1; },
    quiesce: over.quiesce || (async (fn) => fn()),
    onRestored: () => {},
    log: { info() {}, warn() {}, error() {} },
  });
  return { svc, state };
}
const rows = (file) => {
  const d = new DatabaseSync(file, { readOnly: true });
  try { return d.prepare('SELECT x FROM t ORDER BY x').all().map((r) => r.x); } finally { d.close(); }
};
const cleanup = (p) => { try { p.db.close(); } catch (_) {} fs.rmSync(p.dir, { recursive: true, force: true }); };

test('r1-2 / r2-3: a capture that commits during the drain is in the pre-restore safety copy', async () => {
  const p = profile();
  try {
    const { svc } = service(p, {
      // The drain: an in-flight capture commits while quiesce waits.
      quiesce: async (fn) => { p.db.exec('INSERT INTO t VALUES (999)'); return fn(); },
    });
    const nightly = await svc.runNightly();
    assert.equal(nightly.ok, true);
    p.db.exec('INSERT INTO t VALUES (2)');
    const out = await svc.restore({ name: path.basename(nightly.path), confirm: true }, { scheduleRelaunch() {} });
    assert.equal(out.ok, true);
    assert.deepEqual(rows(path.join(p.backups, out.safetyName)), [1, 2, 999], 'nothing committed before the close is missing from the safety copy');
    assert.deepEqual(rows(p.dbPath), [1], 'the live file is the restored copy');
  } finally { cleanup(p); }
});

test('r2-4: a checkpoint that cannot fold the WAL refuses the restore with the database still open', async () => {
  const p = profile();
  try {
    const { svc, state } = service(p, { checkpointDb: () => ({ ok: false, busy: 1, log: 80, checkpointed: 0 }) });
    const nightly = await svc.runNightly();
    p.db.exec('INSERT INTO t VALUES (2)');
    const out = await svc.restore({ name: path.basename(nightly.path), confirm: true }, { scheduleRelaunch() { throw new Error('must not relaunch'); } });
    assert.equal(out.ok, false);
    assert.equal(out.code, 'restore-failed');
    assert.equal(state.closes, 0, 'the database was never closed');
    assert.equal(fs.existsSync(`${p.dbPath}-wal`), true, 'the WAL with the newest rows is untouched');
    assert.deepEqual(p.db.prepare('SELECT x FROM t ORDER BY x').all().map((r) => r.x), [1, 2]);
    assert.equal(svc._state().restoring, false, 'the reservation is released');
    assert.equal(fs.existsSync(path.join(p.dir, '.restore-staging.sqlite')), false, 'staging cleaned up');
  } finally { cleanup(p); }
});

test('r2-4: a failed rename keeps the original WAL (sidecars are removed only after the swap)', async () => {
  const p = profile();
  const realRename = fs.renameSync;
  let reader = null;
  try {
    // Hold committed rows in the WAL: a checkpoint that reports success but
    // folds nothing stands in for "the -wal still matters".
    const { svc } = service(p, { checkpointDb: () => ({ ok: true }) });
    const nightly = await svc.runNightly();
    for (let i = 0; i < 20; i++) p.db.exec(`INSERT INTO t VALUES (${100 + i})`);
    // A second connection (a long-lived reader) keeps the WAL from being folded
    // and deleted when the app's connection closes.
    reader = new DatabaseSync(p.dbPath, { readOnly: true });
    reader.prepare('SELECT COUNT(*) AS c FROM t').get();
    fs.renameSync = (a, b) => {
      if (String(a).endsWith('.restore-staging.sqlite')) { const e = new Error('EACCES: permission denied, rename'); e.code = 'EACCES'; throw e; }
      return realRename(a, b);
    };
    const out = await svc.restore({ name: path.basename(nightly.path), confirm: true }, { scheduleRelaunch() {} });
    fs.renameSync = realRename;
    assert.equal(out.code, 'swap-failed');
    assert.equal(fs.existsSync(`${p.dbPath}-wal`), true, 'the original WAL survives the failed swap');
    reader.close(); reader = null;
    const reopened = new DatabaseSync(p.dbPath);
    try {
      assert.equal(reopened.prepare('SELECT COUNT(*) AS c FROM t').get().c, 21, 'every committed row is there after the relaunch');
    } finally { reopened.close(); }
  } finally {
    fs.renameSync = realRename;
    if (reader) { try { reader.close(); } catch (_) {} }
    fs.rmSync(p.dir, { recursive: true, force: true });
  }
});

test('r1-3 / r2-6: a truncated copy is listed as damaged, after the healthy ones, and restoring it says "corrupt"', async () => {
  const p = profile();
  try {
    const { svc, state } = service(p);
    const good = await svc.runNightly();
    // A second copy, then cut it short (a crash or a disk fault).
    const { svc: svc2 } = service(p);
    const bad = await svc2.runNightly();
    assert.equal(bad.ok, true);
    fs.truncateSync(bad.path, Math.floor(fs.statSync(bad.path).size / 2));
    const list = svc.list();
    assert.equal(list.ok, true);
    const byName = Object.fromEntries(list.backups.map((b) => [b.name, b]));
    assert.equal(byName[path.basename(good.path)].damaged, false);
    assert.equal(byName[path.basename(bad.path)].damaged, true);
    assert.equal(list.backups[list.backups.length - 1].name, path.basename(bad.path), 'never offered first');
    const out = await svc.restore({ name: path.basename(bad.path), confirm: true }, { scheduleRelaunch() {} });
    assert.equal(out.code, 'corrupt');
    assert.equal(out.error, 'That backup is damaged and cannot be restored.');
    assert.equal(state.closes, 0);
  } finally { cleanup(p); }
});

test('r2-6: the Restore sheet marks a damaged copy and never lets it be confirmed', async () => {
  const base = 'file://' + path.join(__dirname, '..', 'renderer', 'social');
  const A = await import(`${base}/adapters/status-adapter.js`);
  const V = await import(`${base}/screens/status/view.js`);
  const list = { ok: true, nightly: { enabled: true }, backups: [
    { name: '20260929-030000-nightly.sqlite', kind: 'nightly', at: new Date(2026, 8, 29, 3).toISOString(), bytes: 1e6, dataThrough: null, newer: false, damaged: false },
    { name: '20260930-120000-pre-migration.sqlite', kind: 'pre-migration', at: new Date(2026, 8, 30, 12).toISOString(), bytes: 1e6, dataThrough: null, newer: false, damaged: true },
  ] };
  const vm = A.backupSheetVM({ open: true, list });
  assert.deepEqual(vm.rows.map((r) => r.damaged), [false, true]);
  const html = V.renderBackupSheet(vm);
  assert.match(html, /Damaged copy/);
  assert.match(html, /data-name="20260930-120000-pre-migration\.sqlite" disabled/);
  assert.doesNotMatch(html, /data-name="20260929-030000-nightly\.sqlite" disabled/);
  assert.equal(A.backupSheetVM({ open: true, list, confirm: '20260930-120000-pre-migration.sqlite' }).confirm, null, 'a damaged copy is never confirmable');
  assert.notEqual(A.backupSheetVM({ open: true, list, confirm: '20260929-030000-nightly.sqlite' }).confirm, null);
});
