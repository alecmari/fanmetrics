'use strict';

// 1.8.4 (owner ruling 2026-11-20, collector mode) item 6 — a verified copy of
// the database before each scheduled sweep: tagged pre-sweep, labelled
// "Before a sweep", kept to the newest MAX_PRE_SWEEP_BACKUPS (7), exempt from
// the generic cap, reused for a same-day retry, skipped on low disk. Temp dirs
// only; never a real profile.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const bk = require('../electron/v2/db/backup');
const bs = require('../electron/backup-service');

const GB = 1024 * 1024 * 1024;
const at = (y, mo, d, h, mi = 0) => new Date(y, mo - 1, d, h, mi, 0, 0).getTime();

function profile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-presweep-'));
  const dbPath = path.join(dir, 'fanmetrics.sqlite');
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode=WAL');
  db.exec('CREATE TABLE t (x INTEGER); INSERT INTO t VALUES (1), (2)');
  return { dir, dbPath, db, backups: path.join(dir, 'backups') };
}

function service(p, over = {}) {
  const clock = { now: over.startAt || at(2026, 11, 20, 11) };
  const svc = bs.createBackupService({
    now: () => clock.now,
    db: () => p.db,
    dbPath: () => p.dbPath,
    settings: () => ({}),
    statfs: over.statfs || (async () => ({ bavail: 500, bsize: GB })),
    appHead: () => 1,
    log: { info() {}, warn() {}, error() {} },
  });
  return { svc, clock };
}

test('the kind: tag, label, keep count and generic-cap exemption', () => {
  assert.equal(bk.PRE_SWEEP_TAG, 'pre-sweep');
  assert.equal(bk.MAX_PRE_SWEEP_BACKUPS, 7);
  assert.equal(bk.BACKUP_KIND_LABELS['pre-sweep'], 'Before a sweep');
  assert.ok(bk.PRE_SWEEP_FILE_RE.test('20261120-110000-pre-sweep.sqlite'));
  assert.ok(bk.PRE_SWEEP_FILE_RE.test('20261120-110000-pre-sweep-0001.sqlite'));
  assert.ok(!bk.PRE_SWEEP_FILE_RE.test('20261120-110000-nightly.sqlite'));
});

test('takePreSweepSnapshot writes a verified copy the Restore list labels', async () => {
  const p = profile();
  const { svc } = service(p);
  const r = await svc.takePreSweepSnapshot();
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.match(r.name, bk.PRE_SWEEP_FILE_RE);
  const listed = bk.listBackupFiles(p.backups).find((f) => f.name === r.name);
  assert.equal(listed.label, 'Before a sweep');
  const copy = new DatabaseSync(path.join(p.backups, r.name), { readOnly: true });
  assert.equal(copy.prepare('SELECT COUNT(*) AS n FROM t').get().n, 2);
  copy.close();
});

test('a same-day retry reuses the copy; after 6 hours a new one is made', async () => {
  const p = profile();
  const { svc, clock } = service(p);
  const first = await svc.takePreSweepSnapshot();
  clock.now += 30 * 60 * 1000;
  const again = await svc.takePreSweepSnapshot();
  assert.deepEqual(again, { ok: true, reused: true, name: first.name });
  clock.now += 6 * 60 * 60 * 1000;
  const fresh = await svc.takePreSweepSnapshot();
  assert.equal(fresh.ok, true);
  assert.notEqual(fresh.name, first.name);
});

test('only the newest 7 pre-sweep copies are kept; other kinds are untouched', async () => {
  const p = profile();
  const { svc, clock } = service(p);
  const nightly = await bk.createVerifiedCopy({ db: p.db, backupDir: p.backups, tag: bk.NIGHTLY_TAG, nowMs: clock.now - 3600e3 });
  assert.equal(nightly.ok, true);
  const names = [];
  for (let i = 0; i < 9; i++) {
    const r = await svc.takePreSweepSnapshot();
    assert.equal(r.ok, true);
    assert.ok(!r.reused);
    names.push(r.name);
    clock.now += 24 * 3600e3;
  }
  const left = fs.readdirSync(p.backups).filter((n) => bk.PRE_SWEEP_FILE_RE.test(n)).sort();
  assert.equal(left.length, 7);
  assert.deepEqual(left, names.slice(2).sort(), 'the two oldest went');
  assert.ok(fs.existsSync(nightly.path), 'the nightly copy is not the pre-sweep rule’s to remove');
});

test('low disk or no database: skipped, never thrown', async () => {
  const p = profile();
  const low = service(p, { statfs: async () => ({ bavail: 0, bsize: 1 }) });
  assert.deepEqual(await low.svc.takePreSweepSnapshot(), { ok: false, code: 'E_SNAPSHOT_SKIPPED', reason: 'low-disk' });
  const none = bs.createBackupService({ now: () => Date.now(), db: () => null, dbPath: () => null, settings: () => ({}), log: { info() {}, warn() {}, error() {} } });
  assert.deepEqual(await none.takePreSweepSnapshot(), { ok: false, code: 'E_SNAPSHOT_SKIPPED', reason: 'no-db' });
});
