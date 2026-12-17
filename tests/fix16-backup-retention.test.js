'use strict';

// fix16 backup team — retention classes never evict each other, a migration
// that keeps failing never rotates out the copy from before the upgrade, and
// backupDatabase() never leaves a half-written copy under a listed name.
// Findings: backup-migrate-r1-1, r2-1, r2-5, r1-3 (writer half). Temp dirs only.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const conn = require('../electron/v2/db/connection');
const bk = require('../electron/v2/db/backup');

function liveDb(head = '058_journal_tasks.sql') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fix16-bk-'));
  const db = conn.initDatabase(path.join(dir, 'fanmetrics.sqlite'));
  db.exec('CREATE TABLE schema_migrations (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, applied_at TEXT NOT NULL)');
  db.prepare('INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)').run(head, 'x');
  db.exec('CREATE TABLE t (x INTEGER)');
  db.exec('INSERT INTO t VALUES (1)');
  return { dir, db, backups: path.join(dir, 'backups') };
}
function done(p) {
  try { conn.closeDatabase(); } catch (_) {}
  fs.rmSync(p.dir, { recursive: true, force: true });
}
const names = (dir, re) => fs.readdirSync(dir).filter((f) => re.test(f)).sort();
const headOf = (file) => {
  const d = new DatabaseSync(file, { readOnly: true });
  try { return d.prepare('SELECT MAX(name) AS m FROM schema_migrations').get().m; } finally { d.close(); }
};

test('r1-1: ten manual / data-fix copies never delete the pre-migration copy', async () => {
  const p = liveDb();
  try {
    assert.equal((await bk.backupDatabase('pre-migration')).ok, true);
    for (let i = 0; i < 11; i++) assert.equal((await bk.backupDatabase(i % 2 ? 'manual' : 'data-fix')).ok, true);
    assert.equal(names(p.backups, bk.PRE_MIGRATION_FILE_RE).length, 1, 'the pre-upgrade restore point survives');
    const generic = fs.readdirSync(p.backups).filter((f) => /-(manual|data-fix)(-\d{4})?\.sqlite$/.test(f));
    assert.equal(generic.length, 10, 'the generic cap still keeps the newest 10 of its own class');
  } finally { done(p); }
});

test('r2-5: a repair that copies on every boot keeps its own small cap and never evicts pre-migration copies', async () => {
  const p = liveDb();
  try {
    assert.equal((await bk.backupDatabase('pre-migration')).ok, true);
    for (let i = 0; i < 12; i++) assert.equal((await bk.backupDatabase('pre-repair')).ok, true);
    assert.equal(names(p.backups, bk.PRE_MIGRATION_FILE_RE).length, 1);
    const repairs = names(p.backups, bk.PRE_REPAIR_FILE_RE);
    assert.equal(repairs.length, bk.MAX_PRE_REPAIR_BACKUPS);
  } finally { done(p); }
});

test('r2-1: a migration that keeps failing never rotates out the copy from before the upgrade', async () => {
  const p = liveDb('058_journal_tasks.sql');
  try {
    // Launch 1 of the new version: copy at head 058, then 059-061 commit and 062 fails.
    const first = await bk.backupDatabase('pre-migration');
    assert.equal(first.ok, true);
    for (const m of ['059_a.sql', '060_b.sql', '061_c.sql']) p.db.prepare('INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)').run(m, 'x');
    // Launches 2..6: each takes a copy at head 061 before retrying 062.
    for (let i = 0; i < 5; i++) {
      p.db.exec(`INSERT INTO t VALUES (${10 + i})`);
      assert.equal((await bk.backupDatabase('pre-migration')).ok, true);
    }
    const left = names(p.backups, bk.PRE_MIGRATION_FILE_RE);
    assert.ok(left.includes(path.basename(first.path)), 'the copy from before the upgrade is still there');
    const heads = left.map((f) => headOf(path.join(p.backups, f))).sort();
    assert.deepEqual(heads, ['058_journal_tasks.sql', '061_c.sql'], 'one copy per head; the newest at the failing head');
    // The 061 copy kept is the newest one (most recent data).
    const at061 = left.find((f) => headOf(path.join(p.backups, f)) === '061_c.sql');
    const d = new DatabaseSync(path.join(p.backups, at061), { readOnly: true });
    try { assert.equal(d.prepare('SELECT MAX(x) AS m FROM t').get().m, 14); } finally { d.close(); }
  } finally { done(p); }
});

test('r2-1: retention still keeps only the newest three distinct heads', async () => {
  const p = liveDb('050_a.sql');
  try {
    const ords = ['051_b.sql', '052_c.sql', '053_d.sql', '054_e.sql'];
    assert.equal((await bk.backupDatabase('pre-migration')).ok, true);
    for (const m of ords) {
      p.db.prepare('INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)').run(m, 'x');
      assert.equal((await bk.backupDatabase('pre-migration')).ok, true);
    }
    const heads = names(p.backups, bk.PRE_MIGRATION_FILE_RE).map((f) => headOf(path.join(p.backups, f))).sort();
    assert.deepEqual(heads, ['052_c.sql', '053_d.sql', '054_e.sql']);
  } finally { done(p); }
});

test('r1-3: backupDatabase writes via .partial, leaves none behind, and sweeps stale leftovers of a crash', async () => {
  const p = liveDb();
  try {
    fs.mkdirSync(p.backups, { recursive: true });
    const stale = path.join(p.backups, '20260101-000000-pre-migration.sqlite.partial');
    const fresh = path.join(p.backups, '20990101-000000-pre-migration.sqlite.partial');
    fs.writeFileSync(stale, 'half a copy');
    fs.writeFileSync(`${stale}-journal`, 'j');
    fs.writeFileSync(fresh, 'being written now');
    const old = (Date.now() - 2 * 3600 * 1000) / 1000;
    fs.utimesSync(stale, old, old);
    const r = await bk.backupDatabase('pre-migration');
    assert.equal(r.ok, true);
    assert.equal(fs.existsSync(r.path), true);
    assert.equal(fs.existsSync(`${r.path}.partial`), false, 'the finished copy was renamed into place');
    assert.equal(bk.quickCheckFile(r.path).ok, true);
    assert.equal(fs.existsSync(stale), false, 'an hour-old leftover is swept');
    assert.equal(fs.existsSync(`${stale}-journal`), false);
    assert.equal(fs.existsSync(fresh), true, 'a partial still being written is left alone');
    assert.deepEqual(bk.listBackupFiles(p.backups).map((f) => f.name), [path.basename(r.path)], 'a .partial is never listed');
  } finally { done(p); }
});

test('r1-3: a copy cut short is refused by quickCheckFile before it is opened', async () => {
  const p = liveDb();
  try {
    p.db.exec('CREATE TABLE f (b BLOB)');
    const ins = p.db.prepare('INSERT INTO f VALUES (randomblob(4000))');
    for (let i = 0; i < 100; i++) ins.run();
    const r = await bk.backupDatabase('manual');
    assert.equal(bk.quickCheckFile(r.path).ok, true);
    fs.truncateSync(r.path, Math.floor(fs.statSync(r.path).size / 2));
    const c = bk.quickCheckFile(r.path);
    assert.equal(c.ok, false);
    assert.match(c.detail, /truncated|malformed/);
  } finally { done(p); }
});
