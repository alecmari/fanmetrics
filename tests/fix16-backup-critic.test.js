'use strict';

// fix16 backup team, revision 2 — the critic's findings on the first fix:
//   C1 list() never runs the full quick_check (it froze the main process for
//      tens of seconds on a real profile); cheap checks only, plus whatever a
//      restore attempt found;
//   C2 a pre-migration copy whose head cannot be read ranks after every
//      readable head, so it can never evict one;
//   C3 list() and restore() agree on a WAL-header copy;
//   C4 a write that lands while the safety copy is made is never lost;
//   C5 pre-restore copies have their own keep rule and a refused restore
//      leaves no orphan safety copy.
// Temp dirs only; never a real profile.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const bk = require('../electron/v2/db/backup');
const bs = require('../electron/backup-service');

function profile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fix16-critic-'));
  const dbPath = path.join(dir, 'fanmetrics.sqlite');
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode=WAL');
  db.exec('CREATE TABLE schema_migrations (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, applied_at TEXT NOT NULL)');
  db.prepare('INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)').run('065_x.sql', 'x');
  db.exec('CREATE TABLE t (x INTEGER)');
  db.exec('INSERT INTO t VALUES (1)');
  db.exec('CREATE TABLE f (b BLOB)');
  const ins = db.prepare('INSERT INTO f VALUES (randomblob(4000))');
  for (let i = 0; i < 60; i++) ins.run();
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
    quiesce: async (fn) => fn(),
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
const preRestore = (dir) => fs.readdirSync(dir).filter((f) => bk.PRE_RESTORE_FILE_RE.test(f));

// Copy a backup under another stamp/tag (the copies are closed rollback files).
function cloneAs(src, dir, stamp, tag) {
  const dest = path.join(dir, `${stamp}-${tag}.sqlite`);
  fs.copyFileSync(src, dest);
  return dest;
}

test('C1: list() never runs the full quick_check, yet a truncated copy is still flagged damaged', async () => {
  const p = profile();
  const realQuick = bk.quickCheckFile;
  try {
    const { svc } = service(p);
    const good = await svc.runNightly();
    assert.equal(good.ok, true);
    for (let i = 1; i <= 8; i++) cloneAs(good.path, p.backups, `2026010${i}-030000`, 'nightly');
    const cut = cloneAs(good.path, p.backups, '20260109-030000', 'manual');
    fs.truncateSync(cut, Math.floor(fs.statSync(cut).size / 2));
    let calls = 0;
    bk.quickCheckFile = (...a) => { calls += 1; return realQuick(...a); };
    const list = svc.list();
    assert.equal(list.ok, true);
    assert.equal(calls, 0, 'listing copies opens no full integrity check on the main process');
    const byName = Object.fromEntries(list.backups.map((b) => [b.name, b]));
    assert.equal(byName[path.basename(cut)].damaged, true, 'the cheap header-size check still catches the truncation');
    assert.equal(byName[path.basename(good.path)].damaged, false);
    assert.equal(list.backups[list.backups.length - 1].name, path.basename(cut), 'damaged copies are listed last');
  } finally { bk.quickCheckFile = realQuick; cleanup(p); }
});

test('C1: a copy the restore-time quick_check finds damaged is listed as damaged from then on', async () => {
  const p = profile();
  const realQuick = bk.quickCheckFile;
  try {
    const { svc, state } = service(p);
    const good = await svc.runNightly();
    const name = path.basename(good.path);
    assert.equal(svc.list().backups.find((b) => b.name === name).damaged, false, 'passes the cheap checks');
    // Internal damage the header checks cannot see: the staged copy fails quick_check.
    bk.quickCheckFile = (file) => (String(file).endsWith('.restore-staging.sqlite') ? { ok: false, detail: 'page 7: btree corrupt' } : realQuick(file));
    const out = await svc.restore({ name, confirm: true }, { scheduleRelaunch() { throw new Error('must not relaunch'); } });
    assert.equal(out.code, 'corrupt');
    assert.equal(state.closes, 0);
    const after = svc.list().backups.find((b) => b.name === name);
    assert.equal(after.damaged, true, 'the sheet no longer offers the copy that failed');
  } finally { bk.quickCheckFile = realQuick; cleanup(p); }
});

test('C2: a pre-migration copy whose head cannot be read never evicts the copy from before the upgrade', async () => {
  const p = profile();
  try {
    const { svc } = service(p);
    const base = (await svc.runNightly()).path;
    const setHead = (file, head) => {
      const d = new DatabaseSync(file);
      try { d.exec('DELETE FROM schema_migrations'); d.prepare('INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)').run(head, 'x'); } finally { d.close(); }
    };
    const h1 = cloneAs(base, p.backups, '20260101-000000', 'pre-migration'); setHead(h1, '050_a.sql');
    const h2 = cloneAs(base, p.backups, '20260102-000000', 'pre-migration'); setHead(h2, '051_b.sql');
    const h3 = cloneAs(base, p.backups, '20260103-000000', 'pre-migration'); setHead(h3, '052_c.sql');
    // Newest: an older version's crash-truncated copy (valid magic, unreadable schema).
    const bad = cloneAs(base, p.backups, '20260104-000000', 'pre-migration');
    fs.truncateSync(bad, 4096);
    // Written long ago by the older version (the on-demand prune spares the
    // mtime-newest file against clock steps; this one is not it).
    fs.utimesSync(bad, new Date('2026-01-04T00:00:00'), new Date('2026-01-04T00:00:00'));
    assert.equal(bk.peekBackupFile(bad).ok, false, 'fixture: the head cannot be read');
    bk._applyPreMigrationRetention(p.backups, 3, null);
    for (const f of [h1, h2, h3]) assert.equal(fs.existsSync(f), true, `${path.basename(f)} survives`);
    assert.equal(fs.existsSync(bad), false, 'the unreadable copy ranks after every readable head, so it is the one over budget');
  } finally { cleanup(p); }
});

test('C3: a WAL-header copy is offered by list() and accepted by restore() — one rule for both', async () => {
  const p = profile();
  try {
    fs.mkdirSync(p.backups, { recursive: true });
    const walCopy = path.join(p.backups, '20260101-030000-nightly.sqlite');
    const d = new DatabaseSync(walCopy);
    d.exec('PRAGMA journal_mode=WAL');
    d.exec('CREATE TABLE schema_migrations (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, applied_at TEXT NOT NULL)');
    d.prepare('INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)').run('064_y.sql', 'x');
    d.exec('CREATE TABLE t (x INTEGER)');
    d.exec('INSERT INTO t VALUES (7)');
    d.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    d.close();
    assert.equal(bk._isWalHeaderFile(walCopy), true, 'fixture: WAL header bytes');
    const { svc } = service(p);
    const entry = svc.list().backups.find((b) => b.name === path.basename(walCopy));
    assert.equal(entry.damaged, false, 'list() does not call a copy damaged that restore() accepts');
    const out = await svc.restore({ name: path.basename(walCopy), confirm: true }, { scheduleRelaunch() {} });
    assert.equal(out.ok, true);
    assert.deepEqual(rows(p.dbPath), [7]);
  } finally { cleanup(p); }
});

test('C4: a write that lands while the safety copy is made is retaken into it, never lost', async () => {
  const p = profile();
  const realCopy = bk.createVerifiedCopy;
  try {
    const { svc } = service(p);
    const nightly = await svc.runNightly();
    let copies = 0;
    // An ungated IPC write runs on the event loop after the online backup's
    // last step, before the restore continues.
    bk.createVerifiedCopy = async (opts) => {
      const r = await realCopy(opts);
      copies += 1;
      if (copies === 1) p.db.exec('INSERT INTO t VALUES (555)');
      return r;
    };
    const out = await svc.restore({ name: path.basename(nightly.path), confirm: true }, { scheduleRelaunch() {} });
    assert.equal(out.ok, true);
    assert.equal(copies, 2, 'the stale safety copy was retaken');
    assert.deepEqual(rows(path.join(p.backups, out.safetyName)), [1, 555], 'the late write is in the safety copy');
    assert.equal(preRestore(p.backups).length, 1, 'the stale copy was removed');
  } finally { bk.createVerifiedCopy = realCopy; cleanup(p); }
});

test('C4: writes that never stop refuse the restore as busy with the database open and nothing left behind', async () => {
  const p = profile();
  const realCopy = bk.createVerifiedCopy;
  try {
    const { svc, state } = service(p);
    const nightly = await svc.runNightly();
    let n = 0;
    bk.createVerifiedCopy = async (opts) => { const r = await realCopy(opts); p.db.exec(`INSERT INTO t VALUES (${600 + n++})`); return r; };
    const out = await svc.restore({ name: path.basename(nightly.path), confirm: true }, { scheduleRelaunch() { throw new Error('must not relaunch'); } });
    assert.equal(out.ok, false);
    assert.equal(out.code, 'busy');
    assert.equal(state.closes, 0, 'the database was never closed');
    assert.equal(preRestore(p.backups).length, 0, 'no stale safety copy is left');
    assert.equal(fs.existsSync(path.join(p.dir, '.restore-staging.sqlite')), false);
    assert.equal(svc._state().restoring, false);
  } finally { bk.createVerifiedCopy = realCopy; cleanup(p); }
});

test('C5: a restore refused at the checkpoint leaves no orphan safety copy and says why', async () => {
  const p = profile();
  try {
    const { svc } = service(p, { checkpointDb: () => ({ ok: false, busy: 1, log: 10, checkpointed: 0 }) });
    const nightly = await svc.runNightly();
    for (let i = 0; i < 3; i++) {
      const out = await svc.restore({ name: path.basename(nightly.path), confirm: true }, { scheduleRelaunch() {} });
      assert.equal(out.code, 'restore-failed');
      assert.match(out.error, /Another process is reading the data/);
    }
    assert.equal(preRestore(p.backups).length, 0, 'retrying a refused restore does not pile up full-size copies');
  } finally { cleanup(p); }
});

test('C5: pre-restore copies keep their own newest three; the one just made is always kept', async () => {
  const p = profile();
  try {
    const { svc } = service(p);
    const nightly = await svc.runNightly();
    // Older safety copies from earlier restores, plus three stamped in the
    // future (a clock step) that must not push out the copy just made.
    for (let i = 1; i <= 4; i++) cloneAs(nightly.path, p.backups, `2026010${i}-000000`, 'pre-restore');
    for (const d of ['29991229', '29991230', '29991231']) cloneAs(nightly.path, p.backups, `${d}-000000`, 'pre-restore');
    cloneAs(nightly.path, p.backups, '20260101-000000', 'manual');
    const out = await svc.restore({ name: path.basename(nightly.path), confirm: true }, { scheduleRelaunch() {} });
    assert.equal(out.ok, true);
    const left = preRestore(p.backups);
    assert.ok(left.includes(out.safetyName), 'the safety copy just made survives');
    assert.equal(left.length, bk.MAX_PRE_RESTORE_BACKUPS + 1, 'newest three by stamp plus the just-made copy');
    assert.equal(left.filter((f) => f.startsWith('202601')).length, 0, 'the old ones are pruned');
    assert.equal(fs.existsSync(path.join(p.backups, '20260101-000000-manual.sqlite')), true, 'other classes untouched');
    assert.equal(fs.existsSync(nightly.path), true);
  } finally { cleanup(p); }
});
