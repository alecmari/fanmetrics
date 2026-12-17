'use strict';

// fix16 wiring team w-ipc, item 8 (backup-migrate r2-1): a failed migration
// must not leave the app running WRITABLE on a half-migrated schema. main.js
// decides once (decideDbBootFailure, pure) and either quits (forward-version
// database) or stays open READ-ONLY with a dialog that says what happened, that
// the data is safe, and that Status → Backups can restore it.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const Module = require('module');

const originalLoad = Module._load;
Module._load = function stubLoader(request, ...rest) {
  if (request === 'electron') {
    return {
      app: {
        getVersion: () => '0.0.0', getPath: () => '/tmp', getName: () => 'fanmetrics',
        isPackaged: false, setPath: () => {}, setName: () => {}, setAppUserModelId: () => {},
        whenReady: () => ({ then: () => ({ catch: () => {} }) }),
        on: () => {}, quit: () => {}, requestSingleInstanceLock: () => true,
      },
      BrowserWindow: class { static getAllWindows() { return []; } static fromWebContents() { return null; } },
      shell: { openExternal: () => {} },
      ipcMain: { handle: () => {} },
      dialog: {},
    };
  }
  if (request === 'electron-log') {
    return { warn() {}, info() {}, error() {}, debug() {}, transports: { file: { level: 'info' } }, hooks: [] };
  }
  if (request === 'electron-updater') {
    return { autoUpdater: { on() {}, checkForUpdates: () => Promise.resolve(), setFeedURL() {}, quitAndInstall() {}, logger: null, autoDownload: false, autoInstallOnAppQuit: false } };
  }
  return originalLoad.call(this, request, ...rest);
};

let main;
try { main = require('../electron/main'); } finally { Module._load = originalLoad; }
const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'main.js'), 'utf8');

test('a forward-version database still quits (unchanged)', () => {
  const err = Object.assign(new Error('made by 1.8'), { code: 'E_DB_FORWARD_VERSION' });
  const plan = main.decideDbBootFailure(err, { dbOpen: true });
  assert.equal(plan.action, 'quit');
  assert.equal(plan.title, 'This Workspace Needs a Newer App Version');
  assert.equal(plan.message, 'made by 1.8');
});

test('a failed migration with the database open: read-only, handle locked, no collection, no nightly copy', () => {
  const err = new Error('post-migration validation failed: 064_x.sql declares table "y" but it does not exist after apply');
  const plan = main.decideDbBootFailure(err, { dbOpen: true });
  assert.equal(plan.action, 'read-only');
  assert.equal(plan.code, 'E_DB_BOOT_FAILED');
  assert.equal(plan.lockHandle, true);
  assert.equal(plan.startScheduler, false);
  assert.equal(plan.startNightlyBackup, false);
  // The dialog: what happened, the data is safe, how to restore.
  assert.match(plan.message, /^Your data is safe\./);
  assert.match(plan.message, /read-only/);
  assert.match(plan.message, /Status, then Backups/);
  assert.match(plan.message, /064_x\.sql/);
  assert.doesNotMatch(plan.title + plan.message, /Green Door/);
});

// critic F4: the advice fits the failure. Only a migration that ran gets
// "restore the copy made before this update".
test('a migration failure says restore the pre-update copy', () => {
  const plan = main.decideDbBootFailure(new Error('no such column: x'), { dbOpen: true });
  assert.equal(plan.kind, 'migration');
  assert.match(plan.message, /restore the copy made before this update/);
});

test('a settings (GATE-REP-SYNC) refusal is read-only but never sends the owner to restore the database', () => {
  for (const code of ['E_REP_SYNC_SETTINGS_UNAVAILABLE', 'E_REP_SYNC_SETTINGS_UNREADABLE', 'E_REP_SYNC_SETTINGS_MARKER_INVALID', 'E_REP_SYNC_SETTINGS_MARKER_MISMATCH', 'E_REP_SYNC_SETTINGS_WRITE']) {
    const plan = main.decideDbBootFailure(Object.assign(new Error('GATE-REP-SYNC refused'), { code }), { dbOpen: true });
    assert.equal(plan.action, 'read-only', code);
    assert.equal(plan.kind, 'settings', code);
    assert.equal(plan.code, code);
    assert.match(plan.message, /^Your data is safe\./);
    assert.match(plan.message, /settings/);
    assert.match(plan.message, /does not need restoring/);
    assert.doesNotMatch(plan.message, /copy made before this update|Backups/, code);
  }
});

// FU-BOOT: Restore in the app needs the database open and takes a verified
// copy of it first, so it cannot succeed when the file would not open or is
// damaged. Those kinds never send the owner to Status → Backups.
test('an open failure says quit and reopen, then check the disk; never an in-app Restore that cannot run', () => {
  const plan = main.decideDbBootFailure(Object.assign(new Error('unable to open database file'), { code: 'ERR_SQLITE_ERROR', errcode: 14 }), { dbOpen: false });
  assert.equal(plan.kind, 'open');
  assert.match(plan.message, /Quit and reopen the app to try again/);
  assert.match(plan.message, /free space/);
  assert.doesNotMatch(plan.message, /copy made before this update|Status, then Backups|restore the newest copy/i);
});

test('a damaged or non-SQLite file is "damaged", not a failed migration, even with the handle pinned', () => {
  const cases = [
    Object.assign(new Error('file is not a database'), { code: 'ERR_SQLITE_ERROR', errcode: 26, errstr: 'file is not a database' }),
    Object.assign(new Error('database disk image is malformed'), { code: 'ERR_SQLITE_ERROR', errcode: 11 }),
    Object.assign(new Error('x'), { code: 'ERR_SQLITE_ERROR', errcode: 267 }), // SQLITE_CORRUPT_VTAB extended code
    new Error('malformed database schema (t) - near "x"'),
  ];
  for (const err of cases) {
    for (const dbOpen of [true, false]) {
      const plan = main.decideDbBootFailure(err, { dbOpen, dataFile: '/U/a/fanmetrics.sqlite', backupsDir: '/U/a/backups' });
      assert.equal(plan.action, 'read-only');
      assert.equal(plan.kind, 'damaged', err.message);
      assert.equal(plan.lockHandle, dbOpen);
      assert.match(plan.message, /damaged/);
      assert.match(plan.message, /Quit and reopen the app first/);
      assert.match(plan.message, /Restore inside the app cannot fix it/);
      assert.match(plan.message, /\/U\/a\/backups/);
      assert.match(plan.message, /\/U\/a\/fanmetrics\.sqlite/);
      assert.doesNotMatch(plan.message, /copy made before this update|Status, then Backups/);
    }
  }
  // A settings refusal stays a settings refusal even if its text mentions a database.
  assert.equal(main.decideDbBootFailure(Object.assign(new Error('file is not a database'), { code: 'E_REP_SYNC_SETTINGS_UNREADABLE' }), { dbOpen: true }).kind, 'settings');
  // A plain migration error is still a migration.
  assert.equal(main.decideDbBootFailure(new Error('no such column: x'), { dbOpen: true }).kind, 'migration');
});

test('a real non-SQLite file opened through node:sqlite classifies as damaged', () => {
  const sqlite = require('node:sqlite');
  const os = require('os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fu-boot-notadb-'));
  try {
    const f = path.join(dir, 'fanmetrics.sqlite');
    fs.writeFileSync(f, 'this is not a database '.repeat(40));
    let caught = null;
    try { const db = new sqlite.DatabaseSync(f); db.exec('PRAGMA journal_mode=WAL'); } catch (e) { caught = e; }
    assert.ok(caught, 'opening a text file as SQLite throws');
    assert.equal(main.decideDbBootFailure(caught, { dbOpen: true }).kind, 'damaged');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('only bootstrapDb() sits in the read-only try; later boot steps log and never make the app read-only', () => {
  const at = src.indexOf("  try {\n    bootstrapDb();\n    log.info('[main] SQLite foundation ready');\n  } catch (err) {\n    if (_handleDbBootError(err) === 'quit') return;\n  }\n  if (!_dbBootFailure) try {\n");
  assert.ok(at > 0, 'the try holds bootstrapDb() alone; the later steps run only over a good database');
  const tail = src.slice(at, at + 20000);
  const later = tail.indexOf('if (!_dbBootFailure) try {');
  for (const step of ['_recoverArtistToolIntentAtBoot();', 'void reconcileEditionSync();', 'bootstrapImport.init(']) {
    assert.ok(tail.indexOf(step) > later, `${step} is outside the read-only decision`);
  }
  const catchAt = tail.indexOf('a boot step after the database opened failed (the database itself is fine)');
  assert.ok(catchAt > tail.indexOf('bootstrapImport.init('), 'their failure is logged, not routed to _handleDbBootError');
  assert.equal(tail.slice(later).indexOf('_handleDbBootError'), -1);
});

test('a database that would not open at all is read-only too, with nothing to lock', () => {
  const plan = main.decideDbBootFailure(Object.assign(new Error('SQLITE_CANTOPEN'), { code: 'ERR_SQLITE_ERROR' }), { dbOpen: false });
  assert.equal(plan.action, 'read-only');
  assert.equal(plan.code, 'ERR_SQLITE_ERROR');
  assert.equal(plan.lockHandle, false);
  assert.equal(main.decideDbBootFailure(undefined).action, 'read-only');
  assert.match(main.decideDbBootFailure(undefined).message, /Unknown error/);
});

test('a very long error is cut in the dialog', () => {
  const plan = main.decideDbBootFailure(new Error('x'.repeat(5000)), { dbOpen: true });
  assert.ok(plan.message.length < 1200);
});

test('boot wiring: the catch goes through the decision, never back to a writable boot', () => {
  const at = src.indexOf('bootstrapDb();');
  assert.ok(at > 0);
  const tail = src.slice(at, at + 12000);
  assert.match(tail, /\} catch \(err\) \{\n {4}if \(_handleDbBootError\(err\) === 'quit'\) return;\n {2}\}/);
  const fn = src.slice(src.indexOf('function _handleDbBootError(err) {'));
  assert.match(fn.slice(0, 3000), /const plan = decideDbBootFailure\(err, \{ dbOpen, dataFile, backupsDir \}\);/);
  assert.match(fn.slice(0, 3000), /_enterDbReadOnly\(plan, err\);\n {2}return 'read-only';/);
  assert.doesNotMatch(tail, /log\.error\('\[main\] SQLite bootstrap failed:', err\.message\);\n {2}\}/, 'the old log-and-continue is gone');
  // read-only means query_only on the open handle, and no scheduler / nightly copy.
  assert.match(src, /PRAGMA query_only = ON/);
  assert.match(src, /function startScheduler\(\) \{\n {2}if \(_dbBootFailure\) \{/);
  assert.match(src, /if \(!_dbBootFailure\) \{\n {4}try \{ require\('\.\/backup-service'\)\.getBackupService\(\)\.start\(\); \}/);
  assert.equal(main.getDbBootFailure(), null, 'nothing failed in this process');
});

test('query_only refuses writes but still lets Restore take its safety copy and checkpoint', async () => {
  const sqlite = require('node:sqlite');
  const os = require('os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fix16-wire-ipc-ro-'));
  try {
    const db = new sqlite.DatabaseSync(path.join(dir, 'a.sqlite'));
    db.exec('PRAGMA journal_mode=WAL; CREATE TABLE t(x); INSERT INTO t VALUES (1)');
    db.exec('PRAGMA query_only = ON');
    assert.throws(() => db.exec('INSERT INTO t VALUES (2)'), /readonly/);
    db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get();
    if (typeof sqlite.backup === 'function') {
      await sqlite.backup(db, path.join(dir, 'copy.sqlite'));
      const c = new sqlite.DatabaseSync(path.join(dir, 'copy.sqlite'), { readOnly: true });
      assert.equal(c.prepare('SELECT COUNT(*) n FROM t').get().n, 1);
      c.close();
    }
    db.close();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
