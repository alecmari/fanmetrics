'use strict';

// fix16 backup team, revision 3 — the critic's findings on revision 2:
//   C5b pre-restore retention counted the copy just made, so four restores in
//       a row (hunting for the right restore point) deleted the only copy of
//       the data that was live before the first one. Now age-aware: every
//       safety copy from the last 14 days is kept, the cap applies to older ones.
//   C6  damage a restore attempt found was forgotten on relaunch. Verdicts are
//       now persisted in <backups>/backup-checks.json.
// Plus the excellence items: a background quick_check pass in a worker thread,
// a distinct 'busy' message for the safety-copy retake, a dry-run of the
// pre-migration prune for the storage census, and the pre-restore row label.
// Temp dirs only; never a real profile.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const bk = require('../electron/v2/db/backup');
const bs = require('../electron/backup-service');

const ROOT = path.resolve(__dirname, '..');
const url = (rel) => 'file://' + path.join(ROOT, 'renderer', 'social', rel);

function profile(blobs = 60) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fix16-rev3-'));
  const dbPath = path.join(dir, 'fanmetrics.sqlite');
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode=WAL');
  db.exec('CREATE TABLE schema_migrations (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, applied_at TEXT NOT NULL)');
  db.prepare('INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)').run('065_x.sql', 'x');
  db.exec('CREATE TABLE t (x INTEGER)');
  db.exec('INSERT INTO t VALUES (1)');
  db.exec('CREATE TABLE f (b BLOB)');
  db.exec('CREATE INDEX f_b ON f(b)');
  const ins = db.prepare('INSERT INTO f VALUES (randomblob(400))');
  for (let i = 0; i < blobs; i++) ins.run();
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
    checkpointDb: () => {
      const row = p.db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get();
      return { ok: !row.busy, ...row };
    },
    closeDb: () => { p.db.close(); state.open = false; state.closes += 1; },
    quiesce: async (fn) => fn(),
    onRestored: () => {},
    log: { info() {}, warn() {}, error() {} },
    ...over,
  });
  return { svc, state };
}
const rows = (file) => {
  const d = new DatabaseSync(file, { readOnly: true });
  try { return d.prepare('SELECT x FROM t ORDER BY x').all().map((r) => r.x); } finally { d.close(); }
};
const cleanup = (p) => { try { p.db.close(); } catch (_) {} fs.rmSync(p.dir, { recursive: true, force: true }); };
const preRestore = (dir) => fs.readdirSync(dir).filter((f) => bk.PRE_RESTORE_FILE_RE.test(f));

function cloneAs(src, dir, stamp, tag) {
  const dest = path.join(dir, `${stamp}-${tag}.sqlite`);
  fs.copyFileSync(src, dest);
  return dest;
}

// Damage a copy INSIDE: the header, page count and size stay right (so the
// cheap list checks pass) but a b-tree page in the middle is garbage, which
// only the full quick_check sees.
function damageInside(file) {
  const buf = fs.readFileSync(file);
  const pageSize = buf.readUInt16BE(16) === 1 ? 65536 : buf.readUInt16BE(16);
  const pages = buf.length / pageSize;
  const victim = Math.floor(pages / 2);
  for (let i = 0; i < pageSize; i++) buf[victim * pageSize + i] = (i * 37 + 11) & 0xff;
  fs.writeFileSync(file, buf);
  assert.equal(bk._headerSizeOk(file), true);
  assert.equal(bk._looksLikeValidSqlite(file), true);
  assert.equal(bk.quickCheckFile(file).ok, false, 'fixture: quick_check sees the damage');
}

const stampOf = (ms) => {
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
};

test('C5b: four restores in a row never delete the safety copy holding the data live before the first', async () => {
  const p = profile();
  try {
    let { svc } = service(p);
    const n = await svc.runNightly();
    assert.equal(n.ok, true);
    for (let i = 1; i <= 4; i++) fs.copyFileSync(n.path, path.join(p.backups, `2026090${i}-030000-nightly.sqlite`));
    p.db.exec('INSERT INTO t VALUES (424242)'); // today's work, after the last nightly
    const safeties = [];
    for (let i = 1; i <= 4; i++) {
      const out = await svc.restore({ name: `2026090${i}-030000-nightly.sqlite`, confirm: true }, { scheduleRelaunch() {} });
      assert.equal(out.ok, true, `restore ${i}`);
      safeties.push(out.safetyName);
      p.db = new DatabaseSync(p.dbPath); // the relaunch
      ({ svc } = service(p));
    }
    const left = preRestore(p.backups);
    assert.ok(left.includes(safeties[0]), 'the first safety copy survives the hunt');
    assert.ok(rows(path.join(p.backups, safeties[0])).includes(424242), 'and it holds the pre-restore work');
    assert.equal(left.length, 4, 'every safety copy from the last 14 days is kept');
  } finally { cleanup(p); }
});

test('C5b: pre-restore cap applies only to copies older than the keep window', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fix16-rev3-pr-'));
  try {
    const now = Date.parse('2026-10-01T12:00:00');
    const day = 86400000;
    const make = (ms, seq = '') => {
      const f = path.join(dir, `${stampOf(ms)}-pre-restore${seq}.sqlite`);
      fs.writeFileSync(f, 'x');
      return path.basename(f);
    };
    const recent = [1, 2, 3, 5, 13].map((d) => make(now - d * day));
    const old = [20, 30, 40, 50, 60].map((d) => make(now - d * day));
    const other = path.join(dir, `${stampOf(now - 90 * day)}-manual.sqlite`);
    fs.writeFileSync(other, 'x');
    const out = bk.applyPreRestoreRetention(dir, 3, null, { nowMs: now });
    const left = preRestore(dir);
    for (const r of recent) assert.ok(left.includes(r), `recent ${r} kept`);
    assert.deepEqual(old.filter((o) => left.includes(o)), old.slice(0, 3), 'the newest three older copies are kept');
    assert.equal(out.deleted, 2);
    assert.equal(fs.existsSync(other), true, 'other classes untouched');
    // The just-written copy is never a candidate, even when it is the oldest.
    const ancient = make(now - 400 * day);
    bk.applyPreRestoreRetention(dir, 3, path.join(dir, ancient), { nowMs: now });
    assert.ok(preRestore(dir).includes(ancient));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('C6: damage a restore attempt found is remembered after a relaunch', async () => {
  const p = profile(400);
  try {
    const { svc } = service(p, { checkFile: null });
    const n = await svc.runNightly();
    const bad = cloneAs(n.path, p.backups, '20260901-030000', 'nightly');
    damageInside(bad);
    const name = path.basename(bad);
    assert.equal(svc.list().backups.find((b) => b.name === name).damaged, false, 'cheap checks cannot see it');
    const out = await svc.restore({ name, confirm: true }, { scheduleRelaunch() {} });
    assert.equal(out.code, 'corrupt');
    assert.equal(svc.list().backups.find((b) => b.name === name).damaged, true);
    // Relaunch: a fresh service over the same folder.
    const { svc: again } = service(p, { checkFile: null });
    const l = again.list();
    const row = l.backups.find((b) => b.name === name);
    assert.equal(row.damaged, true, 'still damaged after the relaunch');
    assert.equal(l.backups[l.backups.length - 1].name, name, 'and listed last');
    assert.ok(fs.existsSync(path.join(p.backups, bs.CHECKS_FILE)));
  } finally { cleanup(p); }
});

test('background pass: quick_check runs in a worker, never on the main process, and its verdicts persist', async () => {
  const p = profile(400);
  const realQuick = bk.quickCheckFile;
  let mainChecks = 0;
  try {
    const { svc } = service(p, { checkFile: null });
    const n = await svc.runNightly();
    const bad = cloneAs(n.path, p.backups, '20260901-030000', 'nightly');
    damageInside(bad);
    bk.quickCheckFile = (f) => { mainChecks += 1; return realQuick(f); };
    let workerChecks = 0;
    const counting = (f) => { workerChecks += 1; return bs.checkFileInWorker(f); };
    const { svc: s1 } = service(p, { checkFile: counting });
    const first = s1.list();
    assert.equal(first.checking, true, 'the sheet is told checks are still running');
    assert.equal(first.backups.find((b) => b.name === path.basename(bad)).damaged, false);
    await s1._checksIdle();
    assert.equal(mainChecks, 0, 'no quick_check on the main process');
    assert.equal(workerChecks, 2);
    const second = s1.list();
    assert.equal(second.checking, false);
    assert.equal(second.backups.find((b) => b.name === path.basename(bad)).damaged, true, 'the worker found the damage');
    assert.equal(second.backups.find((b) => b.name === path.basename(n.path)).damaged, false);
    assert.equal(second.backups[second.backups.length - 1].name, path.basename(bad));
    // Relaunch: both verdicts are on disk, nothing is re-read.
    const { svc: s2 } = service(p, { checkFile: counting });
    const third = s2.list();
    assert.equal(third.checking, false);
    assert.equal(workerChecks, 2, 'verified and damaged copies are not checked again');
    assert.equal(third.backups.find((b) => b.name === path.basename(bad)).damaged, true);
    // A changed copy (same name, new bytes) loses its old verdict.
    fs.copyFileSync(n.path, bad);
    const { svc: s3 } = service(p, { checkFile: counting });
    assert.equal(s3.list().checking, true);
    await s3._checksIdle();
    assert.equal(s3.list().backups.find((b) => b.name === path.basename(bad)).damaged, false);
  } finally { bk.quickCheckFile = realQuick; cleanup(p); }
});

test('background pass: an unknown verdict (no worker, no node:sqlite) records nothing', async () => {
  const p = profile();
  try {
    const { svc } = service(p, { checkFile: null });
    const n = await svc.runNightly();
    for (let i = 1; i <= 3; i++) cloneAs(n.path, p.backups, `2026090${i}-030000`, 'nightly');
    let calls = 0;
    const { svc: s1 } = service(p, { checkFile: async () => { calls += 1; return { unknown: true }; } });
    assert.equal(s1.list().checking, true);
    await s1._checksIdle();
    assert.equal(calls, 4);
    const f = path.join(p.backups, bs.CHECKS_FILE);
    const saved = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : { damaged: [], verified: [] };
    assert.deepEqual(saved.damaged, []);
    assert.deepEqual(saved.verified, []);
    assert.equal(s1.list().backups.every((b) => !b.damaged), true, 'nothing is called damaged without proof');
  } finally { cleanup(p); }
});

test('the safety-copy retake has its own busy message', async () => {
  const p = profile();
  const realCopy = bk.createVerifiedCopy;
  const warns = [];
  try {
    const { svc } = service(p, { checkFile: null, log: { info() {}, warn: (m) => warns.push(String(m)), error() {} } });
    const nightly = await svc.runNightly();
    let k = 0;
    bk.createVerifiedCopy = async (opts) => { const r = await realCopy(opts); p.db.exec(`INSERT INTO t VALUES (${700 + k++})`); return r; };
    const out = await svc.restore({ name: path.basename(nightly.path), confirm: true }, { scheduleRelaunch() {} });
    assert.equal(out.code, 'busy');
    assert.match(out.error, /still being written right now/);
    assert.ok(warns.some((w) => /3 safety copies/.test(w)), 'the attempt count is logged');
  } finally { bk.createVerifiedCopy = realCopy; cleanup(p); }
});

test('preMigrationPrunable names exactly what the prune deletes, and deletes nothing itself', async () => {
  const p = profile();
  try {
    const { svc } = service(p, { checkFile: null });
    const n = await svc.runNightly();
    for (let i = 1; i <= 6; i++) cloneAs(n.path, p.backups, `2026080${i}-030000`, 'pre-migration');
    const before = fs.readdirSync(p.backups).sort();
    const would = bk.preMigrationPrunable(p.backups).sort();
    assert.deepEqual(fs.readdirSync(p.backups).sort(), before, 'a dry run touches nothing');
    assert.ok(would.length > 0);
    bk._applyPreMigrationRetention(p.backups);
    const gone = before.filter((f) => !fs.existsSync(path.join(p.backups, f))).sort();
    assert.deepEqual(would, gone);
  } finally { cleanup(p); }
});

test('Backups sheet: a pre-restore row says it is the data from just before that restore; checking shows', async () => {
  const A = await import(url('adapters/status-adapter.js'));
  const V = await import(url('screens/status/view.js'));
  const at = new Date(2026, 8, 30, 14, 5).toISOString();
  const vm = A.backupSheetVM({
    open: true,
    list: { ok: true, checking: true, backups: [
      { name: '20260930-140500-pre-restore.sqlite', kind: 'pre-restore', at, bytes: 1000 },
      { name: '20260930-030000-nightly.sqlite', kind: 'nightly', at, bytes: 1000 },
    ] },
  });
  assert.equal(vm.rows[0].note, `Your data just before the restore on ${A.backupDateLabel(at)}`);
  assert.equal(vm.rows[1].note, null);
  assert.equal(vm.checking, true);
  const html = V.renderBackupSheet(vm);
  assert.ok(html.includes('Your data just before the restore on'));
  assert.ok(html.includes('Checking each copy is whole'));
});
