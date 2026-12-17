'use strict';

// 1.8 sync safety net, lane B — taking a "Before team update" copy and
// restoring it: the undone team heads are written to
// <userData>/editions/declined-heads.json before the relaunch; a nightly
// restore writes nothing; low disk skips with E_SNAPSHOT_SKIPPED; the same
// heads within 60 s reuse the copy. Temp dirs only; never a real profile.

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
const HEADS = [
  { serverKey: 'org1/main', localPartition: 'p1', seq: 7, sha256: 'a'.repeat(64) },
  { serverKey: 'org1/notes', localPartition: null, seq: 3, sha256: 'b'.repeat(64) },
];

function profile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-preapply-restore-'));
  const dbPath = path.join(dir, 'fanmetrics.sqlite');
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode=WAL');
  db.exec('CREATE TABLE schema_migrations (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, applied_at TEXT NOT NULL)');
  db.prepare('INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)').run('001_init.sql', '2026-09-01');
  db.exec('CREATE TABLE t (x INTEGER); INSERT INTO t VALUES (1), (2)');
  const userData = path.join(dir, 'userData');
  return { dir, dbPath, db, userData, backups: path.join(dir, 'backups') };
}

function service(p, over = {}) {
  const clock = { now: over.startAt || at(2026, 10, 27, 12) };
  let open = true;
  const svc = bs.createBackupService({
    now: () => clock.now,
    db: () => (open ? p.db : null),
    dbPath: () => p.dbPath,
    settings: () => ({}),
    statfs: over.statfs || (async () => ({ bavail: 500, bsize: GB })),
    appHead: () => 65,
    checkpointDb: () => { try { p.db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } catch (_) {} },
    closeDb: () => { p.db.close(); open = false; },
    quiesce: async (fn) => fn(),
    onRestored: () => {},
    userDataDir: () => p.userData,
    log: { info() {}, warn() {}, error() {} },
  });
  return { svc, clock, isOpen: () => open };
}

const declinedFile = (p) => path.join(p.userData, 'editions', bs.DECLINED_HEADS_FILE);

test('restoring a pre-apply copy writes declined-heads.json (merged) before the relaunch', async () => {
  const p = profile();
  const { svc, clock } = service(p);
  // An earlier decline for another server key must survive the merge.
  fs.mkdirSync(path.join(p.userData, 'editions'), { recursive: true });
  fs.writeFileSync(declinedFile(p), JSON.stringify({ 'org9/old': { seq: 1, sha256: 'c', at: '2026-10-01T00:00:00.000Z', snapshot: 'x.sqlite' } }));
  const snap = await svc.takePreApplySnapshot({ heads: HEADS, role: 'reader', appVersion: '1.8.2' });
  assert.equal(snap.ok, true, JSON.stringify(snap));
  // The team update is applied after the copy.
  p.db.exec('INSERT INTO t VALUES (3)');
  clock.now += 5 * 60 * 1000;
  let declinedAtRelaunch = null;
  const r = await svc.restore({ name: snap.name, confirm: true }, {
    scheduleRelaunch: () => { declinedAtRelaunch = bs.readDeclinedHeads(p.userData); },
  });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(r.declined, ['org1/main', 'org1/notes']);
  const iso = new Date(clock.now).toISOString();
  const expected = {
    'org9/old': { seq: 1, sha256: 'c', at: '2026-10-01T00:00:00.000Z', snapshot: 'x.sqlite' },
    'org1/main': { seq: 7, sha256: 'a'.repeat(64), at: iso, snapshot: snap.name },
    'org1/notes': { seq: 3, sha256: 'b'.repeat(64), at: iso, snapshot: snap.name },
  };
  assert.deepEqual(declinedAtRelaunch, expected, 'written before scheduleRelaunch ran');
  assert.deepEqual(bs.readDeclinedHeads(p.userData), expected);
  const now = new DatabaseSync(p.dbPath, { readOnly: true });
  assert.deepEqual(now.prepare('SELECT x FROM t ORDER BY x').all().map((o) => o.x), [1, 2], 'data is back to before the team update');
  now.close();
  // The restored copy and its sidecar are kept.
  assert.ok(fs.existsSync(snap.path));
  assert.ok(fs.existsSync(`${snap.path}.json`));

  // clearDeclinedHead: one at a time; the file goes once empty.
  assert.equal(bs.clearDeclinedHead(p.userData, 'org1/main'), true);
  assert.equal(bs.clearDeclinedHead(p.userData, 'org1/main'), false);
  assert.deepEqual(Object.keys(bs.readDeclinedHeads(p.userData)).sort(), ['org1/notes', 'org9/old']);
  bs.clearDeclinedHead(p.userData, 'org1/notes');
  bs.clearDeclinedHead(p.userData, 'org9/old');
  assert.equal(fs.existsSync(declinedFile(p)), false);
  assert.deepEqual(bs.readDeclinedHeads(p.userData), {});
});

test('restoring a nightly copy writes no declined heads', async () => {
  const p = profile();
  const { svc } = service(p, { startAt: at(2026, 10, 27, 3) });
  const made = await svc.runNightly();
  assert.equal(made.ok, true);
  const r = await svc.restore({ name: path.basename(made.path), confirm: true }, { scheduleRelaunch: () => {} });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal('declined' in r, false);
  assert.equal(fs.existsSync(declinedFile(p)), false);
});

test('a pre-apply copy whose sidecar is missing still restores; nothing is recorded', async () => {
  const p = profile();
  const { svc } = service(p);
  const snap = await svc.takePreApplySnapshot({ heads: HEADS });
  fs.unlinkSync(`${snap.path}.json`);
  const r = await svc.restore({ name: snap.name, confirm: true }, { scheduleRelaunch: () => {} });
  assert.equal(r.ok, true);
  assert.deepEqual(r.declined, []);
  assert.equal(fs.existsSync(declinedFile(p)), false);
});

test('low disk: the snapshot is skipped with E_SNAPSHOT_SKIPPED and nothing is written', async () => {
  const p = profile();
  const { svc } = service(p, { statfs: async () => ({ bavail: 1, bsize: 1024 }) });
  const r = await svc.takePreApplySnapshot({ heads: HEADS, role: 'reader', appVersion: '1.8.2' });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'E_SNAPSHOT_SKIPPED');
  assert.equal(r.reason, 'low-disk');
  const files = fs.existsSync(p.backups) ? fs.readdirSync(p.backups) : [];
  assert.equal(files.some((f) => bk.PRE_APPLY_FILE_RE.test(f) || f.endsWith('.json')), false);
  p.db.close();
});

test('duplicate guard: same heads within 60 s reuse the copy; new heads or 60 s later take a new one', async () => {
  const p = profile();
  const { svc, clock } = service(p);
  const count = () => fs.readdirSync(p.backups).filter((f) => bk.PRE_APPLY_FILE_RE.test(f)).length;
  const first = await svc.takePreApplySnapshot({ heads: HEADS });
  assert.equal(first.ok, true);
  clock.now += 30 * 1000;
  // Same heads, different order: still the same update.
  const again = await svc.takePreApplySnapshot({ heads: [HEADS[1], HEADS[0]] });
  assert.equal(again.ok, true);
  assert.equal(again.reused, true);
  assert.equal(again.name, first.name);
  assert.equal(count(), 1);
  // Different heads inside the window → a new copy.
  const moved = [{ ...HEADS[0], seq: 8, sha256: 'd'.repeat(64) }];
  const other = await svc.takePreApplySnapshot({ heads: moved });
  assert.equal(other.ok, true);
  assert.equal(other.reused, undefined);
  assert.equal(count(), 2);
  // Same heads as the newest, but 60 s later → a new copy.
  clock.now += bs.PRE_APPLY_DEDUPE_MS;
  const later = await svc.takePreApplySnapshot({ heads: moved });
  assert.equal(later.ok, true);
  assert.equal(later.reused, undefined);
  assert.equal(count(), 3);
  p.db.close();
});

test('bad heads are refused before any copy is taken', async () => {
  const p = profile();
  const { svc } = service(p);
  for (const heads of [undefined, [], [{}], [{ serverKey: '', seq: 1, sha256: 'a' }], [{ serverKey: 'k', seq: 'x', sha256: 'a' }]]) {
    const r = await svc.takePreApplySnapshot({ heads });
    assert.equal(r.code, 'E_SNAPSHOT_BAD_HEADS', JSON.stringify(heads));
  }
  assert.equal(fs.existsSync(p.backups), false);
  p.db.close();
});

test('list() shows a pre-apply copy with its "Before team update" label', async () => {
  const p = profile();
  const { svc } = service(p);
  const snap = await svc.takePreApplySnapshot({ heads: HEADS });
  const listed = svc.list();
  assert.equal(listed.ok, true);
  const row = listed.backups.find((b) => b.name === snap.name);
  assert.equal(row.kind, 'pre-apply');
  assert.equal(row.label, 'Before team update');
  assert.equal(listed.backups.some((b) => b.name.endsWith('.json')), false);
  await svc._checksIdle();
  p.db.close();
});
