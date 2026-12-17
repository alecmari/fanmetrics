'use strict';

// fix16 wire-backup: the Restore sheet lists the edition host's before-reader /
// before-rejoin copies (kind 'demotion' / 'rejoin', damaged flag) and restoring
// them works; the storage census counts exactly what the pre-migration prune
// would free. Temp dirs only.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const bs = require('../electron/backup-service');
const bk = require('../electron/v2/db/backup');
const census = require('../electron/v2/storage/census');

function profile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fix16-wb-'));
  const dbPath = path.join(dir, 'fanmetrics.sqlite');
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode=DELETE');
  db.exec('CREATE TABLE schema_migrations (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, applied_at TEXT NOT NULL)');
  db.prepare('INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)').run('065_x.sql', 'x');
  db.exec('CREATE TABLE t (x INTEGER)');
  db.exec('INSERT INTO t VALUES (1)');
  db.exec('CREATE TABLE f (b BLOB)');
  const ins = db.prepare('INSERT INTO f VALUES (randomblob(4000))');
  for (let i = 0; i < 50; i++) ins.run();
  fs.mkdirSync(path.join(dir, 'backups'));
  fs.mkdirSync(path.join(dir, 'editions', 'demotion-backups'), { recursive: true });
  return { dir, dbPath, db, backups: path.join(dir, 'backups'), demo: path.join(dir, 'editions', 'demotion-backups') };
}
function service(p) {
  return bs.createBackupService({
    now: () => Date.now(),
    db: () => p.db,
    dbPath: () => p.dbPath,
    settings: () => ({}),
    statfs: async () => ({ bavail: 1e9, bsize: 4096 }),
    appHead: () => 65,
    checkpointDb: () => ({ ok: true }),
    closeDb: () => { p.db.close(); },
    quiesce: async (fn) => fn(),
    checkFile: null,
    onRestored: () => {},
    log: { info() {}, warn() {}, error() {} },
  });
}
const cleanup = (p) => { try { p.db.close(); } catch (_) {} fs.rmSync(p.dir, { recursive: true, force: true }); };

test('demotion and rejoin copies are listed with kind and damaged, and restorable', async () => {
  const p = profile();
  try {
    const good = 'before-reader-2026-10-01T10-00-00-000Z-art_1.sqlite';
    const rejoin = 'before-rejoin-2026-10-01T11-00-00-000Z.sqlite';
    const bad = 'before-reader-2026-10-01T09-00-00-000Z.sqlite';
    p.db.exec(`VACUUM INTO '${path.join(p.demo, good)}'`);
    p.db.exec(`VACUUM INTO '${path.join(p.demo, rejoin)}'`);
    fs.writeFileSync(path.join(p.demo, bad), 'not a database at all');
    const svc = service(p);
    const l = svc.list();
    assert.equal(l.ok, true);
    const by = Object.fromEntries(l.backups.map((b) => [b.name, b]));
    assert.equal(by[good].kind, 'demotion');
    assert.equal(by[good].damaged, false);
    assert.equal(by[rejoin].kind, 'rejoin');
    assert.equal(by[bad].damaged, true);
    // Damaged ones sort after the healthy ones.
    assert.ok(l.backups.findIndex((b) => b.name === bad) > l.backups.findIndex((b) => b.name === good));
    // Path resolution finds the demotion folder, refuses traversal.
    assert.equal(bs.resolveBackupPath(p.backups, good), path.join(p.demo, good));
    assert.equal(bs.resolveBackupPath(p.backups, '../' + good), null);
    // Restore works.
    p.db.exec('INSERT INTO t VALUES (2)');
    const r = await svc.restore({ name: good, confirm: true }, {});
    assert.equal(r.ok, true, JSON.stringify(r));
    const d = new DatabaseSync(p.dbPath, { readOnly: true });
    try { assert.deepEqual(d.prepare('SELECT x FROM t').all().map((x) => x.x), [1]); } finally { d.close(); }
    // The damaged one is refused.
    const p2 = profile();
    try {
      fs.writeFileSync(path.join(p2.demo, bad), 'not a database at all');
      const r2 = await service(p2).restore({ name: bad, confirm: true }, {});
      assert.equal(r2.ok, false);
    } finally { cleanup(p2); }
  } finally { cleanup(p); }
});

test('census counts exactly preMigrationPrunable', async () => {
  const p = profile();
  try {
    for (const n of ['20260101-000000', '20260102-000000', '20260103-000000', '20260104-000000', '20260105-000000']) {
      p.db.exec(`VACUUM INTO '${path.join(p.backups, n + '-pre-migration.sqlite')}'`);
    }
    const expected = bk.preMigrationPrunable(p.backups).length;
    assert.ok(expected > 0);
    const res = await census.buildStorageCensus({ userDataPath: p.dir, logDirPath: null });
    assert.equal(res.error, undefined);
    const cat = (res.categories || []).find ? res.categories.find((c) => c.key === 'backups') : res.categories.backups;
    assert.equal(cat.preMigrationCount, expected);
  } finally { cleanup(p); }
});

function corruptInterior(abs) {
  const buf = fs.readFileSync(abs);
  for (let i = 4096 * 20; i < Math.min(buf.length, 4096 * 45); i++) buf[i] = 0xab;
  fs.writeFileSync(abs, buf);
}
function serviceWithCheck(p, checkFile) {
  return bs.createBackupService({
    now: () => Date.now(), db: () => p.db, dbPath: () => p.dbPath, settings: () => ({}),
    statfs: async () => ({ bavail: 1e9, bsize: 4096 }), appHead: () => 65, checkpointDb: () => ({ ok: true }),
    closeDb: () => { p.db.close(); }, quiesce: async (fn) => fn(), checkFile, onRestored: () => {},
    log: { info() {}, warn() {}, error() {} },
  });
}

test('WB-1: a demotion copy that fails the integrity check is listed damaged, last, and stays so after relaunch', async () => {
  const p = profile();
  try {
    const bad = 'before-reader-2026-10-01T09-00-00-000Z.sqlite';
    const good = 'before-rejoin-2026-10-01T08-00-00-000Z.sqlite';
    p.db.exec(`VACUUM INTO '${path.join(p.demo, bad)}'`);
    p.db.exec(`VACUUM INTO '${path.join(p.demo, good)}'`);
    const svc = serviceWithCheck(p, async (abs) => (path.basename(abs) === bad ? { ok: false, detail: 'quick_check failed' } : { ok: true }));
    const l1 = svc.list();
    assert.equal(l1.backups.find((b) => b.name === bad).damaged, false, 'cheap peek cannot see it yet');
    await new Promise((r) => setTimeout(r, 150));
    const l2 = svc.list();
    assert.equal(l2.backups.find((b) => b.name === bad).damaged, true);
    assert.equal(l2.backups[l2.backups.length - 1].name, bad, 'damaged listed last');
    assert.equal(l2.backups.find((b) => b.name === good).damaged, false);
    const svc2 = serviceWithCheck(p, null);
    assert.equal(svc2.list().backups.find((b) => b.name === bad).damaged, true, 'verdict survives relaunch');
  } finally { cleanup(p); }
});

test('WB-1: a demotion copy refused as corrupt at restore is then listed damaged', async () => {
  const p = profile();
  try {
    const bad = 'before-reader-2026-10-01T09-00-00-000Z.sqlite';
    p.db.exec(`VACUUM INTO '${path.join(p.demo, bad)}'`);
    corruptInterior(path.join(p.demo, bad));
    const svc = service(p);
    assert.equal(svc.list().backups[0].damaged, false);
    const r = await svc.restore({ name: bad, confirm: true }, {});
    assert.equal(r.ok, false);
    assert.equal(svc.list().backups.find((b) => b.name === bad).damaged, true);
  } finally { cleanup(p); }
});

test('WB-2: census pre-migration count is pinned to concrete numbers', async () => {
  const names = ['20260101-000000', '20260102-000000', '20260103-000000', '20260104-000000', '20260105-000000'];
  const p = profile();
  try {
    // 5 copies at one schema head: only the newest survives its head -> 4 are prunable.
    names.forEach((n, i) => {
      const f = path.join(p.backups, n + '-pre-migration.sqlite');
      p.db.exec(`VACUUM INTO '${f}'`);
      const t = new Date(2026, 0, i + 1);
      fs.utimesSync(f, t, t);
    });
    const count = async () => {
      const res = await census.buildStorageCensus({ userDataPath: p.dir, logDirPath: null });
      return (res.categories.find ? res.categories.find((c) => c.key === 'backups') : res.categories.backups).preMigrationCount;
    };
    const got = bk.preMigrationPrunable(p.backups).length;
    assert.equal(got, await count());
    assert.equal(got, 4);
    // A header-invalid sixth copy is never counted.
    fs.writeFileSync(path.join(p.backups, '20260106-000000-pre-migration.sqlite'), 'x'.repeat(32));
    assert.equal(await count(), got);
    assert.ok(!bk.preMigrationPrunable(p.backups).includes('20260106-000000-pre-migration.sqlite'));
  } finally { cleanup(p); }
});
