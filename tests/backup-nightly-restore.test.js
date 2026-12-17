'use strict';

// 1.6 B5 (owner 2026-09-30) — nightly automatic database backup (keep 14) and
// Restore from Status. Temp dirs only; never a real profile.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const bk = require('../electron/v2/db/backup');
const bs = require('../electron/backup-service');
const rm = require('../electron/v2/read-models/status-read-model');

const GB = 1024 * 1024 * 1024;
const HOUR = 3600000;
const DAY = 24 * HOUR;
const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
const at = (y, mo, d, h, mi = 0) => new Date(y, mo - 1, d, h, mi, 0, 0).getTime();

// A temp profile: a live WAL database carrying a schema_migrations ledger.
function profile({ head = '001_init.sql' } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-nightly-'));
  const dbPath = path.join(dir, 'fanmetrics.sqlite');
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode=WAL');
  db.exec('CREATE TABLE schema_migrations (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, applied_at TEXT NOT NULL)');
  db.prepare('INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)').run(head, '2026-09-01');
  db.exec('CREATE TABLE t (x INTEGER)');
  db.exec('CREATE TABLE daily_snapshots (scraped_at TEXT)');
  db.exec("INSERT INTO t VALUES (1), (2); INSERT INTO daily_snapshots VALUES ('2026-09-29T18:04:00.000Z')");
  return { dir, dbPath, db, backups: path.join(dir, 'backups') };
}

function service(p, over = {}) {
  const clock = { now: over.startAt || at(2026, 9, 30, 1) };
  const timers = { timeouts: [], intervals: [] };
  let open = true;
  const relaunches = [];
  const svc = bs.createBackupService({
    now: () => clock.now,
    setTimeout: (fn, ms) => { const t = { fn, ms, unref() {} }; timers.timeouts.push(t); return t; },
    setInterval: (fn, ms) => { const t = { fn, ms, unref() {} }; timers.intervals.push(t); return t; },
    clearTimeout: () => {},
    clearInterval: () => {},
    db: () => (open ? p.db : null),
    dbPath: () => (open ? p.dbPath : p.dbPath),
    settings: () => over.settings || {},
    statfs: over.statfs || (async () => ({ bavail: 500, bsize: GB })),
    appHead: () => (over.appHead === undefined ? 65 : over.appHead),
    checkpointDb: () => { try { p.db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } catch (_) {} },
    closeDb: () => { p.db.close(); open = false; },
    quiesce: async (fn) => fn(),
    log: { info() {}, warn() {}, error() {} },
    ...(over.verifyCopy ? { verifyCopy: over.verifyCopy } : {}),
  });
  return { svc, clock, timers, relaunches, isOpen: () => open };
}

const nightlies = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => bk.NIGHTLY_FILE_RE.test(f)).sort() : []);

// ── scheduling ──────────────────────────────────────────────────────────────

test('schedule: unref\'d timers; launch catch-up when no nightly exists; once per local day; 03:00 the next day', async () => {
  const p = profile();
  const { svc, clock, timers } = service(p, { startAt: at(2026, 9, 30, 1) });
  svc.start();
  assert.equal(timers.timeouts.length, 1, 'one launch timer');
  assert.equal(timers.intervals.length, 1, 'one tick');
  assert.equal(timers.intervals[0].ms, bs.TICK_MS);
  // Launch: nothing yet → catch up.
  clock.now += bs.LAUNCH_DELAY_MS;
  assert.equal(svc.isDue(clock.now, { launch: true }), true);
  await svc.tick({ launch: true });
  assert.equal(nightlies(p.backups).length, 1);
  // 03:05 the same local day: already done today.
  clock.now = at(2026, 9, 30, 3, 5);
  assert.equal(await svc.tick(), null);
  assert.equal(nightlies(p.backups).length, 1, 'never twice on one day');
  // 02:55 next day: not yet.
  clock.now = at(2026, 10, 1, 2, 55);
  await svc.tick();
  assert.equal(nightlies(p.backups).length, 1);
  // 03:00 next day, app running since before 03:00 → runs.
  clock.now = at(2026, 10, 1, 3, 0);
  const r = await svc.tick();
  assert.equal(r && r.ok, true);
  assert.equal(nightlies(p.backups).length, 2);
  // 03:10 again → nothing.
  clock.now = at(2026, 10, 1, 3, 10);
  await svc.tick();
  assert.equal(nightlies(p.backups).length, 2);
  svc.stop();
  p.db.close();
});

test('schedule: launched after 03:00 with a nightly under 24 h old → no catch-up; the next 03:00 runs', async () => {
  const p = profile();
  const first = service(p, { startAt: at(2026, 9, 29, 20) });
  assert.equal((await first.svc.runNightly()).ok, true); // 20:00 on the 29th
  const { svc, clock } = service(p, { startAt: at(2026, 9, 30, 14) });
  svc.start();
  assert.equal(svc.isDue(clock.now, { launch: true }), false, '18 h old: no catch-up');
  clock.now = at(2026, 9, 30, 23);
  assert.equal(svc.isDue(clock.now), false, 'the app started after today\'s 03:00');
  clock.now = at(2026, 10, 1, 3, 1);
  assert.equal(svc.isDue(clock.now), true);
  await svc.tick();
  assert.equal(nightlies(p.backups).length, 2);
  svc.stop();
  p.db.close();
});

test('schedule: launch catch-up when the newest nightly is over 24 h old; switched off → never', async () => {
  const p = profile();
  const first = service(p, { startAt: at(2026, 9, 28, 3) });
  await first.svc.runNightly();
  const { svc, clock } = service(p, { startAt: at(2026, 9, 30, 15) });
  svc.start();
  assert.equal(svc.isDue(clock.now, { launch: true }), true, '60 h old');
  const off = service(p, { startAt: at(2026, 9, 30, 15), settings: { nightlyBackups: false } });
  off.svc.start();
  assert.equal(off.svc.isDue(off.clock.now, { launch: true }), false);
  p.db.close();
});

// ── the copy ────────────────────────────────────────────────────────────────

test('a nightly copy is an online, verified, rollback-mode copy; no .partial or sidecars are left', async () => {
  const p = profile();
  const { svc } = service(p);
  const r = await svc.runNightly();
  assert.equal(r.ok, true);
  assert.match(path.basename(r.path), bk.NIGHTLY_FILE_RE);
  assert.deepEqual(fs.readdirSync(p.backups).filter((f) => f !== bs.STATE_FILE), [path.basename(r.path)]);
  const buf = fs.readFileSync(r.path);
  assert.equal(buf[18], 1, 'rollback-journal mode, not WAL');
  assert.deepEqual(bk.quickCheckFile(r.path), { ok: true, detail: 'ok' });
  const c = new DatabaseSync(r.path, { readOnly: true });
  assert.equal(c.prepare('SELECT COUNT(*) AS n FROM t').get().n, 2);
  c.close();
  assert.equal(bs.readNightlyState(p.backups).lastResult, 'ok');
  p.db.close();
});

test('a copy that fails quick_check is deleted and the failure recorded (row turns red)', async () => {
  const p = profile();
  const { svc } = service(p, { verifyCopy: () => ({ ok: false, detail: 'corrupt page' }) });
  const r = await svc.runNightly();
  assert.equal(r.ok, false);
  assert.equal(r.code, 'verify-failed');
  assert.deepEqual(fs.readdirSync(p.backups).filter((f) => f !== bs.STATE_FILE), [], 'no copy and no .partial left');
  const summary = bs.readNightlySummary(p.backups, { enabled: true });
  assert.equal(summary.lastResult, 'failed');
  const row = rm.buildBackupsRow({ backups: { newest: null, count: 0, nightly: summary }, nowMs: Date.now() });
  assert.equal(row.state, 'bad');
  assert.equal(row.problem.key, 'backups:nightly');
  p.db.close();
});

test('low disk: under 2x the database size the run is skipped (not failed) and Status says so', async () => {
  const p = profile();
  const { svc } = service(p, { statfs: async () => ({ bavail: 1, bsize: 1024 }) });
  const r = await svc.runNightly();
  assert.equal(r.code, 'low-disk');
  assert.deepEqual(nightlies(p.backups), []);
  const summary = bs.readNightlySummary(p.backups, { enabled: true });
  assert.equal(summary.lastResult, 'skipped_low_disk');
  const row = rm.buildBackupsRow({ backups: { newest: { at: new Date(Date.now() - HOUR).toISOString(), bytes: 1 }, count: 1, nightly: { ...summary, lastAt: Date.now() - HOUR } }, nowMs: Date.now() });
  assert.equal(row.state, 'warn');
  assert.equal(row.reason, 'low_disk');
  p.db.close();
});

// ── retention ───────────────────────────────────────────────────────────────

test('retention: 20 nightlies become 14; manual, pre-migration and pre-restore copies are untouched', async () => {
  const p = profile();
  fs.mkdirSync(p.backups, { recursive: true });
  const others = ['20260101-010101-manual.sqlite', '20260101-010102-pre-migration.sqlite', '20260101-010103-pre-restore.sqlite', '20250101-010101-data-fix.sqlite'];
  for (const f of others) fs.writeFileSync(path.join(p.backups, f), 'x');
  for (let i = 1; i <= 20; i += 1) fs.writeFileSync(path.join(p.backups, `202609${String(i).padStart(2, '0')}-030000-nightly.sqlite`), 'x');
  const out = bk.applyNightlyRetention(p.backups, bk.MAX_NIGHTLY_BACKUPS);
  assert.equal(out.deleted, 6);
  const left = nightlies(p.backups);
  assert.equal(left.length, 14);
  assert.equal(left[0], '20260907-030000-nightly.sqlite', 'the oldest six went');
  for (const f of others) assert.ok(fs.existsSync(path.join(p.backups, f)), `${f} kept`);
  // A real nightly run applies the same rule and keeps the fresh copy.
  const { svc } = service(p, { startAt: at(2026, 9, 30, 3) });
  await svc.runNightly();
  assert.equal(nightlies(p.backups).length, 14);
  for (const f of others) assert.ok(fs.existsSync(path.join(p.backups, f)));
  p.db.close();
});

test('the generic 10-file cap never evicts nightly or pre-restore copies', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-cap-'));
  for (let i = 1; i <= 14; i += 1) fs.writeFileSync(path.join(dir, `202609${String(i).padStart(2, '0')}-030000-nightly.sqlite`), 'x');
  fs.writeFileSync(path.join(dir, '20260920-120000-pre-restore.sqlite'), 'x');
  for (let i = 1; i <= 12; i += 1) fs.writeFileSync(path.join(dir, `202609${String(i + 10).padStart(2, '0')}-120000-manual.sqlite`), 'x');
  bk._pruneBackups(dir);
  const names = fs.readdirSync(dir);
  assert.equal(names.filter((f) => bk.NIGHTLY_FILE_RE.test(f)).length, 14);
  assert.equal(names.filter((f) => f.includes('pre-restore')).length, 1);
  assert.equal(names.filter((f) => f.includes('manual')).length, 10);
});

// ── restore ─────────────────────────────────────────────────────────────────

test('restore path validation: traversal, separators, absolute, symlinks, strangers and missing files are refused', async () => {
  const p = profile();
  fs.mkdirSync(p.backups, { recursive: true });
  const good = '20260929-030000-nightly.sqlite';
  fs.writeFileSync(path.join(p.backups, good), 'x');
  fs.writeFileSync(path.join(p.dir, '20260929-030000-manual.sqlite'), 'x'); // outside the backups dir
  fs.symlinkSync(path.join(p.dir, '20260929-030000-manual.sqlite'), path.join(p.backups, '20260929-040000-manual.sqlite'));
  fs.writeFileSync(path.join(p.backups, 'notes.sqlite'), 'x');
  assert.equal(bs.resolveBackupPath(p.backups, good), path.join(path.resolve(p.backups), good));
  for (const bad of [
    '../20260929-030000-manual.sqlite', '..', path.join(p.dir, '20260929-030000-manual.sqlite'),
    'sub/20260929-030000-nightly.sqlite', '..\\20260929-030000-manual.sqlite', '20260929-030000-nightly.sqlite\0',
    '20260929-040000-manual.sqlite', 'notes.sqlite', '20260101-000000-nightly.sqlite', '', null, 42, {},
  ]) {
    assert.equal(bs.resolveBackupPath(p.backups, bad), null, JSON.stringify(bad));
  }
  const { svc } = service(p);
  const r = await svc.restore({ name: '../20260929-030000-manual.sqlite', confirm: true });
  assert.equal(r.code, 'invalid-name');
  const nc = await svc.restore({ name: good });
  assert.equal(nc.code, 'not-confirmed');
  assert.equal(fs.readdirSync(p.backups).some((f) => f.includes('pre-restore')), false, 'nothing was touched');
  p.db.close();
});

test('restore refuses a copy from a newer schema, with a clear message, and touches nothing', async () => {
  const p = profile({ head: '099_future.sql' });
  const { svc } = service(p, { appHead: 65 });
  const made = await svc.runNightly();
  assert.equal(made.ok, true);
  const r = await svc.restore({ name: path.basename(made.path), confirm: true });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'newer-schema');
  assert.match(r.error, /newer version of Fanmetrics/);
  assert.equal(fs.readdirSync(p.backups).some((f) => f.includes('pre-restore')), false);
  assert.equal(fs.existsSync(path.join(p.dir, '.restore-staging.sqlite')), false);
  assert.equal(p.db.prepare('SELECT COUNT(*) AS n FROM t').get().n, 2, 'the live database is still open and unchanged');
  // list() marks it too.
  const listed = svc.list();
  assert.equal(listed.backups[0].newer, true);
  p.db.close();
});

test('restore on a temp profile: data returns to the backup state, a pre-restore copy holds the replaced data, the app relaunches', async () => {
  const p = profile();
  const { svc, isOpen } = service(p, { startAt: at(2026, 9, 29, 3) });
  const made = await svc.runNightly();
  assert.equal(made.ok, true);
  // Life goes on after the backup.
  p.db.exec('INSERT INTO t VALUES (3), (4), (5)');
  const listed = svc.list();
  assert.equal(listed.ok, true);
  assert.equal(listed.backups[0].kind, 'nightly');
  assert.equal(listed.backups[0].dataThrough, '2026-09-29T18:04:00.000Z');
  let relaunched = 0;
  const r = await svc.restore({ name: path.basename(made.path), confirm: true }, { scheduleRelaunch: () => { relaunched += 1; } });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(relaunched, 1);
  assert.equal(isOpen(), false, 'the live connection was closed before the swap');
  assert.equal(fs.existsSync(path.join(p.dir, '.restore-staging.sqlite')), false);
  assert.equal(fs.existsSync(`${p.dbPath}-wal`), false, 'no stale WAL left to replay');
  const now = new DatabaseSync(p.dbPath, { readOnly: true });
  assert.deepEqual(now.prepare('SELECT x FROM t ORDER BY x').all().map((o) => o.x), [1, 2]);
  now.close();
  const safety = fs.readdirSync(p.backups).filter((f) => bk.PRE_RESTORE_FILE_RE.test(f));
  assert.equal(safety.length, 1);
  assert.equal(r.safetyName, safety[0]);
  const s = new DatabaseSync(path.join(p.backups, safety[0]), { readOnly: true });
  assert.equal(s.prepare('SELECT COUNT(*) AS n FROM t').get().n, 5, 'the pre-restore copy holds how things were');
  s.close();
  assert.ok(fs.existsSync(made.path), 'the restored copy itself is kept');
});

// ── Status row + sheet ──────────────────────────────────────────────────────

test('Status Backups row: ok, amber past 36 h, red past 4 days or on failure, off when switched off', () => {
  const NOW = Date.parse('2026-09-30T18:00:00Z');
  const row = (nightly, newest = { at: new Date(NOW - HOUR).toISOString(), bytes: 5 }) => rm.buildBackupsRow({ backups: { newest, count: 3, nightly }, nowMs: NOW });
  const n = (ageMs, extra = {}) => ({ enabled: true, lastAt: NOW - ageMs, count: 14, totalBytes: 3 * GB, lastResult: 'ok', ...extra });
  assert.equal(row(n(10 * HOUR)).state, 'ok');
  assert.equal(row(n(10 * HOUR)).nightly.count, 14);
  assert.equal(row(n(37 * HOUR)).state, 'warn');
  assert.equal(row(n(37 * HOUR)).reason, 'nightly_late');
  assert.equal(row(n(5 * DAY)).state, 'bad');
  assert.equal(row(n(5 * DAY)).reason, 'nightly_old');
  assert.equal(row(n(2 * HOUR, { lastResult: 'failed' })).state, 'bad');
  assert.equal(row(n(5 * DAY, { enabled: false })).state, 'off', 'a switched-off job is off, never red');
  assert.equal(row({ enabled: true, lastAt: null, count: 0, totalBytes: 0, lastResult: null }).reason, 'nightly_pending');
  assert.equal(row({ enabled: true, lastAt: null, count: 0, totalBytes: 0, lastResult: null }, null).reason, 'none');
  assert.equal(rm.THRESHOLDS.BACKUP_OK_DAYS, undefined, 'the 30-day placeholder is gone');
});

test('Status service reads nightly facts from the folder and the switch', () => {
  const svc = require('../electron/status-service');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-bf-'));
  fs.writeFileSync(path.join(dir, '20260929-030000-nightly.sqlite'), 'abcd');
  fs.writeFileSync(path.join(dir, '20260930-030000-nightly.sqlite'), 'abcdef');
  fs.writeFileSync(path.join(dir, '20260930-120000-manual.sqlite'), 'ab');
  const f = svc.backupsFacts(dir, { nightlyBackups: false });
  assert.equal(f.count, 3);
  assert.equal(f.nightly.enabled, false);
  assert.equal(f.nightly.count, 2);
  assert.equal(f.nightly.totalBytes, 10);
  assert.equal(f.nightly.lastAt, new Date(2026, 8, 30, 3).getTime());
  assert.equal(svc.backupsFacts(dir, {}).nightly.enabled, true, 'absent = ON');
});

test('IPC trio: backup:list and backup:restore are declared, mirrored and validated', () => {
  const contract = require('../electron/ipc-contract');
  const C = contract.CHANNELS || contract;
  assert.equal(C.BACKUP.LIST, 'backup:list');
  assert.equal(C.BACKUP.RESTORE, 'backup:restore');
  const preload = read('electron/preload.js');
  const handlers = read('electron/ipc-handlers.js');
  assert.match(preload, /BACKUP: Object\.freeze\(\{\s*LIST: 'backup:list',\s*RESTORE: 'backup:restore',/);
  assert.match(preload, /backup: \{\s*list:\s*\(\) => ipcRenderer\.invoke\(C\.BACKUP\.LIST\),\s*restore: \(opts\) => ipcRenderer\.invoke\(C\.BACKUP\.RESTORE, opts\),/);
  const h = handlers.split('CHANNELS.BACKUP.RESTORE')[1].split('ipcMain.handle(')[0];
  assert.match(h, /validateSender\(event\);/);
  assert.match(h, /opts\.confirm !== true/);
  assert.match(h, /typeof opts\.name !== 'string'/);
  const { ALLOWED_SETTINGS_KEYS, validateSettingsPatch } = require('../electron/shared/validate');
  assert.ok(ALLOWED_SETTINGS_KEYS.has('nightlyBackups'));
  assert.deepEqual(validateSettingsPatch({ nightlyBackups: false }), { nightlyBackups: false });
  for (const bad of ['false', 0, null]) assert.throws(() => validateSettingsPatch({ nightlyBackups: bad }), /nightlyBackups must be a boolean/);
});

test('renderer: Backups row carries a quiet Restore… beside Back up now; the sheet confirms in plain English and escapes names', async () => {
  const base = 'file://' + path.join(__dirname, '..', 'renderer', 'social');
  const A = await import(`${base}/adapters/status-adapter.js`);
  const V = await import(`${base}/screens/status/view.js`);
  const NOW = Date.parse('2026-09-30T18:00:00Z');
  const raw = { ...rm.buildStatus({ nowMs: NOW, backups: { newest: { at: new Date(NOW - HOUR).toISOString(), bytes: GB }, count: 15, nightly: { enabled: true, lastAt: NOW - 15 * HOUR, count: 14, totalBytes: 3 * GB, lastResult: 'ok' } } }), notify: { enabled: true } };
  const vm = A.buildStatusVM({ raw, role: 'writer', nowMs: NOW });
  const b = vm.rows.find((r) => r.key === 'backups');
  assert.equal(b.fig.text, '14 kept · 3 GB');
  assert.equal(b.when, 'nightly 15 hours ago');
  const html = V.renderStatus(vm);
  const row = html.split('data-row="backups"')[1].split('data-row="')[0];
  assert.match(row, /data-action="status-backups-open"[^>]*>Restore…</);
  assert.match(row, /data-run="backup-now"/);
  const HOSTILE = '<img src=x onerror=alert(1)>';
  const list = { ok: true, nightly: { enabled: true }, backups: [
    { name: '20260929-030000-nightly.sqlite', kind: 'nightly', at: new Date(2026, 8, 29, 3).toISOString(), bytes: GB, dataThrough: '2026-09-29T18:04:00Z', newer: false },
    { name: HOSTILE, kind: HOSTILE, at: 'x', bytes: 1, dataThrough: null, newer: true },
  ] };
  const sheet = A.backupSheetVM({ open: true, list });
  const sh = V.renderBackupSheet(sheet);
  assert.match(sh, /role="dialog" aria-modal="true"/);
  assert.match(sh, /Tue 29 Sep, 03:00/);
  assert.match(sh, /Includes data through 29 Sep 2026/);
  assert.match(sh, /Made by a newer version/);
  assert.doesNotMatch(sh, /<img src=x/);
  assert.match(sh, /data-action="status-toggle-nightly"/);
  const confirm = V.renderBackupSheet(A.backupSheetVM({ open: true, list, confirm: '20260929-030000-nightly.sqlite' }));
  assert.match(confirm, /This replaces everything in Fanmetrics on this Mac with the copy from Tue 29 Sep, 03:00\. A copy of how things are now is saved first\./);
  assert.match(confirm, /data-action="status-backups-restore" data-name="20260929-030000-nightly\.sqlite"/);
  assert.equal(V.renderBackupSheet(A.backupSheetVM({ open: false })), '');
});
