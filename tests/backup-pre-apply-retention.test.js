'use strict';

// 1.8 sync safety net, lane B — "Before team update" (pre-apply) copies: keep
// the newest 10, every other class keeps its own rule, the JSON sidecar lives
// and dies with its copy. Temp dirs only; never a real profile.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const bk = require('../electron/v2/db/backup');
const bs = require('../electron/backup-service');

const GB = 1024 * 1024 * 1024;
const at = (y, mo, d, h, mi = 0, s = 0) => new Date(y, mo - 1, d, h, mi, s, 0).getTime();
const tmp = (tag) => fs.mkdtempSync(path.join(os.tmpdir(), `sa-preapply-${tag}-`));
const HEADS = [{ serverKey: 'org1/main', localPartition: 'p1', seq: 7, sha256: 'a'.repeat(64) }];

function writePreApply(dir, name, heads = HEADS) {
  fs.writeFileSync(path.join(dir, name), 'x');
  fs.writeFileSync(path.join(dir, `${name}.json`), JSON.stringify({ heads, role: 'reader', appVersion: '1.8.2', at: '2026-10-01T00:00:00.000Z' }));
}
const preApplyName = (i) => `202610${String(i).padStart(2, '0')}-120000-pre-apply.sqlite`;
const ls = (dir) => fs.readdirSync(dir).sort();

test('constants: tag, shape, keep 10, UI label', () => {
  assert.equal(bk.PRE_APPLY_TAG, 'pre-apply');
  assert.equal(bk.MAX_PRE_APPLY_BACKUPS, 10);
  assert.match('20261027-120000-pre-apply.sqlite', bk.PRE_APPLY_FILE_RE);
  assert.match('20261027-120000-pre-apply-0003.sqlite', bk.PRE_APPLY_FILE_RE);
  for (const bad of ['20261027-120000-pre-apply.sqlite.json', '20261027-120000-pre-apply.sqlite.partial', 'x-pre-apply.sqlite', '20261027-120000-nightly.sqlite']) {
    assert.doesNotMatch(bad, bk.PRE_APPLY_FILE_RE, bad);
  }
  assert.equal(bk.BACKUP_KIND_LABELS['pre-apply'], 'Before team update');
  // Existing keep counts are unchanged.
  assert.equal(bk.MAX_NIGHTLY_BACKUPS, 14);
  assert.equal(bk.MAX_PRE_RESTORE_BACKUPS, 3);
  assert.equal(bk.PRE_RESTORE_KEEP_DAYS, 14);
  assert.equal(bk.MIN_PRE_FIX_BACKUPS, 30);
  assert.equal(bk.PRE_FIX_KEEP_DAYS, 90);
  assert.equal(bk.MAX_PRE_REPAIR_BACKUPS, 3);
  assert.equal(bk.MAX_PRE_MIGRATION_BACKUPS, 3);
});

test('retention keeps the newest 10 pre-apply copies; each removed copy takes its sidecar; orphans are swept', () => {
  const dir = tmp('keep');
  for (let i = 1; i <= 13; i += 1) writePreApply(dir, preApplyName(i));
  // An orphan sidecar (its copy removed by hand) and a stranger .json.
  fs.writeFileSync(path.join(dir, '20250101-000000-pre-apply.sqlite.json'), '{}');
  fs.writeFileSync(path.join(dir, 'notes.json'), '{}');
  const out = bk.applyPreApplyRetention(dir);
  assert.equal(out.deleted, 3);
  assert.equal(out.kept, 10);
  const names = ls(dir);
  const copies = names.filter((f) => bk.PRE_APPLY_FILE_RE.test(f));
  assert.equal(copies.length, 10);
  assert.equal(copies[0], preApplyName(4), 'the oldest three went');
  for (const c of copies) assert.ok(names.includes(`${c}.json`), `${c} keeps its sidecar`);
  for (let i = 1; i <= 3; i += 1) assert.equal(names.includes(`${preApplyName(i)}.json`), false, 'sidecar removed with its copy');
  assert.equal(names.includes('20250101-000000-pre-apply.sqlite.json'), false, 'orphan sidecar swept');
  assert.ok(names.includes('notes.json'), 'a stranger is never touched');
});

test('the just-written copy is never deleted, even when a clock step ranks it oldest', () => {
  const dir = tmp('just');
  for (let i = 10; i <= 20; i += 1) writePreApply(dir, preApplyName(i));
  const just = path.join(dir, '20200101-000000-pre-apply.sqlite');
  writePreApply(dir, path.basename(just));
  bk.applyPreApplyRetention(dir, bk.MAX_PRE_APPLY_BACKUPS, just);
  assert.ok(fs.existsSync(just));
  assert.ok(fs.existsSync(`${just}.json`));
});

test('no other class is ever evicted by pre-apply retention, and pre-apply is out of every other rule\'s reach', () => {
  const dir = path.join(tmp('mix'), 'backups'); // the demotion folder sits beside it
  fs.mkdirSync(dir);
  const others = [];
  const put = (name) => { fs.writeFileSync(path.join(dir, name), 'x'); others.push(name); };
  for (let i = 1; i <= 14; i += 1) put(`202609${String(i).padStart(2, '0')}-030000-nightly.sqlite`);
  put('20260920-120000-pre-restore.sqlite');
  put('20260921-120000-pre-fix.sqlite');
  for (let i = 1; i <= 3; i += 1) put(`2026092${i}-130000-pre-repair.sqlite`);
  put('20260922-120000-pre-migration.sqlite');
  for (let i = 1; i <= 10; i += 1) put(`202609${String(i + 10).padStart(2, '0')}-140000-manual.sqlite`);
  const demotion = bk.demotionBackupDir(dir);
  fs.mkdirSync(demotion, { recursive: true });
  const demo = 'before-reader-2026-09-30T10-00-00-000Z.sqlite';
  fs.writeFileSync(path.join(demotion, demo), 'x');
  for (let i = 1; i <= 12; i += 1) writePreApply(dir, preApplyName(i));

  bk.applyPreApplyRetention(dir);
  for (const f of others) assert.ok(fs.existsSync(path.join(dir, f)), `${f} kept by pre-apply retention`);
  assert.ok(fs.existsSync(path.join(demotion, demo)), 'demotion copy kept');

  // The generic 10-file cap never counts or evicts pre-apply copies.
  for (let i = 1; i <= 3; i += 1) fs.writeFileSync(path.join(dir, `202609${String(i + 25).padStart(2, '0')}-140000-manual.sqlite`), 'x');
  bk._pruneBackups(dir);
  assert.equal(ls(dir).filter((f) => bk.PRE_APPLY_FILE_RE.test(f)).length, 10);
  assert.equal(ls(dir).filter((f) => f.endsWith('-manual.sqlite')).length, 10, 'manual still capped at 10');

  // Each other class's own rule leaves pre-apply alone and keeps its own count.
  assert.equal(bk.applyNightlyRetention(dir).deleted, 0);
  assert.equal(bk.applyPreRepairRetention(dir).deleted, 0);
  bk.applyPreRestoreRetention(dir);
  bk._applyPreMigrationRetention(dir);
  assert.equal(ls(dir).filter((f) => bk.PRE_APPLY_FILE_RE.test(f)).length, 10);
  assert.equal(ls(dir).filter((f) => f.endsWith('.sqlite.json')).length, 10);
  assert.equal(ls(dir).filter((f) => bk.NIGHTLY_FILE_RE.test(f)).length, 14);
  assert.equal(ls(dir).filter((f) => bk.PRE_REPAIR_FILE_RE.test(f)).length, 3);
  assert.ok(fs.existsSync(path.join(dir, '20260921-120000-pre-fix.sqlite')));
});

test('nightly keep 14 and pre-repair keep 3 are unchanged with pre-apply copies present', () => {
  const dir = tmp('rules');
  for (let i = 1; i <= 20; i += 1) fs.writeFileSync(path.join(dir, `202609${String(i).padStart(2, '0')}-030000-nightly.sqlite`), 'x');
  for (let i = 1; i <= 5; i += 1) fs.writeFileSync(path.join(dir, `2026092${i}-130000-pre-repair.sqlite`), 'x');
  for (let i = 1; i <= 4; i += 1) writePreApply(dir, preApplyName(i));
  assert.equal(bk.applyNightlyRetention(dir).deleted, 6);
  assert.equal(bk.applyPreRepairRetention(dir).deleted, 2);
  assert.equal(ls(dir).filter((f) => bk.PRE_APPLY_FILE_RE.test(f)).length, 4);
});

test('listBackupFiles: kind pre-apply labelled "Before team update"; sidecars are never listed', () => {
  const dir = tmp('list');
  writePreApply(dir, '20261027-120000-pre-apply.sqlite');
  fs.writeFileSync(path.join(dir, '20261026-030000-nightly.sqlite'), 'x');
  const list = bk.listBackupFiles(dir);
  assert.deepEqual(list.map((f) => f.name), ['20261027-120000-pre-apply.sqlite', '20261026-030000-nightly.sqlite']);
  assert.equal(list[0].kind, 'pre-apply');
  assert.equal(list[0].label, 'Before team update');
  assert.equal('label' in list[1], false, 'other kinds keep their exact shape');
});

// A real snapshot through the service: the copy plus its sidecar.
function profile() {
  const dir = tmp('svc');
  const dbPath = path.join(dir, 'fanmetrics.sqlite');
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode=WAL');
  db.exec('CREATE TABLE schema_migrations (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, applied_at TEXT NOT NULL)');
  db.prepare('INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)').run('001_init.sql', '2026-09-01');
  db.exec('CREATE TABLE t (x INTEGER); INSERT INTO t VALUES (1)');
  return { dir, dbPath, db, backups: path.join(dir, 'backups') };
}

test('takePreApplySnapshot writes a verified copy with its sidecar and applies the keep-10 rule', async () => {
  const p = profile();
  const clock = { now: at(2026, 10, 27, 12) };
  const svc = bs.createBackupService({
    now: () => clock.now,
    db: () => p.db,
    dbPath: () => p.dbPath,
    settings: () => ({}),
    statfs: async () => ({ bavail: 500, bsize: GB }),
    appHead: () => 65,
    log: { info() {}, warn() {}, error() {} },
  });
  fs.mkdirSync(p.backups, { recursive: true });
  for (let i = 1; i <= 10; i += 1) writePreApply(p.backups, preApplyName(i));
  const r = await svc.takePreApplySnapshot({ heads: HEADS, role: 'reader', appVersion: '1.8.2' });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.match(r.name, bk.PRE_APPLY_FILE_RE);
  assert.deepEqual(bk.quickCheckFile(r.path), { ok: true, detail: 'ok' });
  const side = JSON.parse(fs.readFileSync(`${r.path}.json`, 'utf8'));
  assert.deepEqual(side, { heads: HEADS, role: 'reader', appVersion: '1.8.2', at: new Date(clock.now).toISOString() });
  const copies = ls(p.backups).filter((f) => bk.PRE_APPLY_FILE_RE.test(f));
  assert.equal(copies.length, 10, 'newest 10 kept');
  assert.ok(copies.includes(r.name));
  assert.equal(fs.existsSync(path.join(p.backups, `${preApplyName(1)}.json`)), false, 'the evicted copy\'s sidecar went with it');
  assert.equal(ls(p.backups).some((f) => f.endsWith('.partial')), false);
  p.db.close();
});
