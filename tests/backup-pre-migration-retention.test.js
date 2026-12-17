'use strict';

// Pre-migration backup retention (perf 1.5.2, unit 3.7)
//
// Every boot with a pending migration writes a full VACUUM INTO copy of the
// database as <stamp>-pre-migration.sqlite. Ten of those is ten whole databases
// (2.0 GB on the owner's machine). backup.js now keeps only the newest
// MAX_PRE_MIGRATION_BACKUPS of them, applied at write time.
//
// These tests pin the guarantees that make that deletion safe:
//   - newest N kept, older ones removed;
//   - retention runs only AFTER a successful, verified backup write;
//   - only the app's own <stamp>-pre-migration.sqlite names are candidates —
//     hand-made files (*.bak), other tags, and other .sqlite files are untouched;
//   - a deletion failure is logged and swallowed, never fatal;
//   - symlinked entries are skipped, never followed or unlinked.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

// ---------------------------------------------------------------------------
// Hermetic temp base — electron stub FIRST, before any electron-adjacent require.
// ---------------------------------------------------------------------------
const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'premig-retention-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: {
    app: { getPath: () => TEST_BASE },
    BrowserWindow: { getAllWindows: () => [] },
  },
};

const { bootstrap, closeDatabase } = require('../electron/v2/db/index');
const {
  backupDatabase,
  MAX_PRE_MIGRATION_BACKUPS,
  PRE_MIGRATION_FILE_RE,
  _applyPreMigrationRetention,
} = require('../electron/v2/db/backup');

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
let _seq = 0;

// A bare scratch backups directory (no DB) for direct retention-pass tests.
function scratchBackupDir() {
  _seq++;
  const dir = path.join(TEST_BASE, 'scratch-' + _seq, 'backups');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

// Its own DB directory, so <dbDir>/backups is isolated from every other test.
function freshIsolatedDb() {
  closeDatabase();
  _seq++;
  const testDir = path.join(TEST_BASE, 'db-' + _seq);
  fs.mkdirSync(testDir, { recursive: true });
  const dbPath = path.join(testDir, 'main.sqlite');
  bootstrap(dbPath);
  return { dbPath, testDir, backupDir: path.join(testDir, 'backups') };
}

// The exact 16-byte SQLite header magic. Retention now requires a candidate
// to have this before it can occupy a keep slot (perf 1.5.2 hardening), so
// every dummy snapshot below carries it — these tests are about retention
// ranking/deletion, not about the header check itself (see the dedicated
// truncated-candidate tests further down).
const SQLITE_HEADER_MAGIC = 'SQLite format 3\0';

// Dummy pre-migration snapshot named exactly the way backup.js writes them.
function writeSnapshot(dir, stamp, body = 'x') {
  const name = `${stamp}-pre-migration.sqlite`;
  fs.writeFileSync(path.join(dir, name), SQLITE_HEADER_MAGIC + body);
  return name;
}

function listDir(dir) {
  return fs.readdirSync(dir).sort();
}

// ---------------------------------------------------------------------------
// 1. Keeps newest N, removes the rest
// ---------------------------------------------------------------------------

test('retention keeps the newest N pre-migration snapshots and deletes older ones', () => {
  const dir = scratchBackupDir();
  const stamps = [
    '20260101-010101', '20260102-010101', '20260103-010101',
    '20260104-010101', '20260105-010101', '20260106-010101',
    '20260107-010101', '20260108-010101', '20260109-010101',
    '20260110-010101',
  ];
  for (const s of stamps) writeSnapshot(dir, s);
  assert.equal(listDir(dir).length, 10, 'ten dummy snapshots staged');

  const summary = _applyPreMigrationRetention(dir, MAX_PRE_MIGRATION_BACKUPS);

  const left = listDir(dir);
  assert.equal(left.length, MAX_PRE_MIGRATION_BACKUPS, 'only N snapshots remain');
  assert.deepEqual(
    left,
    [
      '20260108-010101-pre-migration.sqlite',
      '20260109-010101-pre-migration.sqlite',
      '20260110-010101-pre-migration.sqlite',
    ],
    'the surviving snapshots are the newest N by timestamp'
  );
  assert.equal(summary.deleted, 10 - MAX_PRE_MIGRATION_BACKUPS);
  assert.equal(summary.kept, MAX_PRE_MIGRATION_BACKUPS);
  assert.equal(summary.failed, 0);
});

test('retention orders same-second snapshots by their sequence suffix', () => {
  const dir = scratchBackupDir();
  // The -NNNN suffix is what backup.js appends when two backups land in the
  // same second; unsuffixed is the first (oldest) of that second. Content
  // carries the SQLite header magic (see SQLITE_HEADER_MAGIC above) so these
  // dummy files count toward the keep budget under the header-validity check
  // — unrelated to what this test itself verifies (sequence-suffix ordering).
  fs.writeFileSync(path.join(dir, '20260201-120000-pre-migration.sqlite'), SQLITE_HEADER_MAGIC + 'a');
  for (const n of ['0002', '0003', '0004']) {
    fs.writeFileSync(path.join(dir, `20260201-120000-pre-migration-${n}.sqlite`), SQLITE_HEADER_MAGIC + 'a');
  }

  _applyPreMigrationRetention(dir, MAX_PRE_MIGRATION_BACKUPS);

  assert.deepEqual(listDir(dir), [
    '20260201-120000-pre-migration-0002.sqlite',
    '20260201-120000-pre-migration-0003.sqlite',
    '20260201-120000-pre-migration-0004.sqlite',
  ], 'the unsuffixed (oldest same-second) snapshot is the one dropped');
});

test('retention is a no-op when N or fewer snapshots exist', () => {
  const dir = scratchBackupDir();
  writeSnapshot(dir, '20260301-010101');
  writeSnapshot(dir, '20260302-010101');

  const summary = _applyPreMigrationRetention(dir, MAX_PRE_MIGRATION_BACKUPS);

  assert.equal(listDir(dir).length, 2, 'nothing removed below the retention floor');
  assert.equal(summary.deleted, 0);
});

// ---------------------------------------------------------------------------
// 2. Runs only after a successful backup write
// ---------------------------------------------------------------------------

test('retention runs at write time: a new pre-migration backup prunes older ones', async () => {
  const { backupDir } = freshIsolatedDb();
  fs.mkdirSync(backupDir, { recursive: true });
  for (const s of ['20200101-010101', '20200102-010101', '20200103-010101', '20200104-010101']) {
    writeSnapshot(backupDir, s);
  }

  const res = await backupDatabase('pre-migration');
  assert.equal(res.ok, true, 'the new backup was written');
  assert.ok(fs.existsSync(res.path), 'the new snapshot exists on disk');

  const left = listDir(backupDir).filter((f) => PRE_MIGRATION_FILE_RE.test(f));
  assert.equal(left.length, MAX_PRE_MIGRATION_BACKUPS, 'retention applied after the write');
  assert.ok(
    left.includes(path.basename(res.path)),
    'the snapshot just written is never the one deleted'
  );
  assert.ok(
    !left.includes('20200101-010101-pre-migration.sqlite'),
    'the oldest staged snapshot was removed'
  );
});

test('retention does not run when the backup write fails — old snapshots survive', async () => {
  // No open DB => backupDatabase returns { ok:false, code:'no-db' } before any
  // directory work. Nothing may be deleted on a path that produced no
  // replacement snapshot.
  const dir = scratchBackupDir();
  const dbDir = path.dirname(dir);
  for (const s of ['20200201-010101', '20200202-010101', '20200203-010101', '20200204-010101', '20200205-010101']) {
    writeSnapshot(dir, s);
  }

  closeDatabase();
  const res = await backupDatabase('pre-migration');

  assert.equal(res.ok, false, 'the backup failed');
  assert.equal(res.code, 'no-db');
  assert.equal(listDir(dir).length, 5, 'every pre-existing snapshot survives a failed run');
  assert.ok(fs.existsSync(dbDir), 'scratch dir untouched');
});

test('a non-pre-migration backup does not trigger pre-migration retention', async () => {
  const { backupDir } = freshIsolatedDb();
  fs.mkdirSync(backupDir, { recursive: true });
  for (const s of ['20200301-010101', '20200302-010101', '20200303-010101', '20200304-010101']) {
    writeSnapshot(backupDir, s);
  }

  const res = await backupDatabase('data-fix');
  assert.equal(res.ok, true);

  // 4 staged + the one bootstrap() itself wrote before applying migrations.
  const premig = listDir(backupDir).filter((f) => PRE_MIGRATION_FILE_RE.test(f));
  assert.equal(premig.length, 5, 'a data-fix backup leaves pre-migration snapshots alone');
});

// ---------------------------------------------------------------------------
// 3. Non-matching files are never touched
// ---------------------------------------------------------------------------

test('retention never touches non-matching files (hand-made .bak, other tags, stray .sqlite)', () => {
  const dir = scratchBackupDir();
  const bystanders = [
    'main.sqlite.bak',
    'my-hand-made-backup.bak',
    'pre-migration.sqlite',                       // no timestamp prefix
    '20260401-010101-manual.sqlite',              // different tag
    '20260401-010101-data-fix.sqlite',            // different tag
    '20260401-010101-pre-migration.sqlite.bak',   // wrong extension
    '20260401-010101-pre-migration-copy.sqlite',  // wrong suffix shape
    'notes.txt',
  ];
  for (const f of bystanders) fs.writeFileSync(path.join(dir, f), 'keep me');
  for (const s of ['20260501-010101', '20260502-010101', '20260503-010101', '20260504-010101', '20260505-010101']) {
    writeSnapshot(dir, s);
  }

  const summary = _applyPreMigrationRetention(dir, MAX_PRE_MIGRATION_BACKUPS);

  for (const f of bystanders) {
    assert.ok(fs.existsSync(path.join(dir, f)), `bystander preserved: ${f}`);
  }
  assert.equal(summary.scanned, 5, 'only the app-written snapshots were even considered');
  assert.equal(summary.deleted, 2);
});

test('retention ignores subdirectories that match the snapshot name pattern', () => {
  const dir = scratchBackupDir();
  fs.mkdirSync(path.join(dir, '20260601-010101-pre-migration.sqlite'));
  for (const s of ['20260602-010101', '20260603-010101', '20260604-010101', '20260605-010101']) {
    writeSnapshot(dir, s);
  }

  const summary = _applyPreMigrationRetention(dir, MAX_PRE_MIGRATION_BACKUPS);

  assert.ok(
    fs.existsSync(path.join(dir, '20260601-010101-pre-migration.sqlite')),
    'a directory is skipped, never unlinked'
  );
  assert.equal(summary.skipped, 1);
  assert.equal(summary.deleted, 1, 'only the oldest regular-file snapshot was removed');
});

// ---------------------------------------------------------------------------
// 4. Deletion failure is non-fatal
// ---------------------------------------------------------------------------

test('a deletion failure is logged and swallowed, never fatal', () => {
  const dir = scratchBackupDir();
  for (const s of ['20260701-010101', '20260702-010101', '20260703-010101', '20260704-010101', '20260705-010101']) {
    writeSnapshot(dir, s);
  }

  const realUnlink = fs.unlinkSync;
  let calls = 0;
  fs.unlinkSync = function patched(target) {
    calls++;
    if (String(target).includes('20260701-010101')) {
      const err = new Error('EPERM: operation not permitted');
      err.code = 'EPERM';
      throw err;
    }
    return realUnlink.apply(fs, arguments);
  };

  let summary;
  try {
    summary = _applyPreMigrationRetention(dir, MAX_PRE_MIGRATION_BACKUPS);
  } finally {
    fs.unlinkSync = realUnlink;
  }

  assert.ok(calls >= 2, 'deletion was attempted for both over-quota snapshots');
  assert.equal(summary.failed, 1, 'the failure was recorded, not thrown');
  assert.equal(summary.deleted, 1, 'the pass continued past the failure');
  assert.ok(
    fs.existsSync(path.join(dir, '20260701-010101-pre-migration.sqlite')),
    'the undeletable snapshot is simply left in place'
  );
});

test('a backup succeeds even when every retention deletion fails', async () => {
  const { backupDir } = freshIsolatedDb();
  fs.mkdirSync(backupDir, { recursive: true });
  for (const s of ['20200401-010101', '20200402-010101', '20200403-010101', '20200404-010101']) {
    writeSnapshot(backupDir, s);
  }

  const realUnlink = fs.unlinkSync;
  fs.unlinkSync = function patched() {
    throw new Error('EBUSY: resource busy or locked');
  };

  let res;
  try {
    res = await backupDatabase('pre-migration');
  } finally {
    fs.unlinkSync = realUnlink;
  }

  assert.equal(res.ok, true, 'the migration path still sees a successful backup');
  assert.ok(fs.existsSync(res.path), 'the new snapshot is intact');
});

test('an unreadable backups directory makes retention a silent no-op', () => {
  const missing = path.join(TEST_BASE, 'definitely-not-here', 'backups');
  const summary = _applyPreMigrationRetention(missing, MAX_PRE_MIGRATION_BACKUPS);
  assert.equal(summary.deleted, 0);
  assert.equal(summary.scanned, 0);
});

// ---------------------------------------------------------------------------
// 5. Symlinks are skipped, never followed
// ---------------------------------------------------------------------------

test('symlinked entries are skipped and their targets are never deleted', () => {
  const dir = scratchBackupDir();

  // A precious file outside the backups directory, and a symlink inside it
  // wearing a perfectly valid (and oldest) snapshot name.
  const outside = path.join(path.dirname(dir), 'precious-owner-file.sqlite');
  fs.writeFileSync(outside, 'owner data');
  const linkName = '20260801-010101-pre-migration.sqlite';
  fs.symlinkSync(outside, path.join(dir, linkName));

  for (const s of ['20260802-010101', '20260803-010101', '20260804-010101', '20260805-010101']) {
    writeSnapshot(dir, s);
  }

  const summary = _applyPreMigrationRetention(dir, MAX_PRE_MIGRATION_BACKUPS);

  assert.ok(fs.existsSync(outside), 'the symlink target is never deleted');
  assert.equal(fs.readFileSync(outside, 'utf8'), 'owner data', 'target contents untouched');
  assert.ok(
    fs.lstatSync(path.join(dir, linkName)).isSymbolicLink(),
    'the symlink itself is left in place, not unlinked'
  );
  assert.equal(summary.skipped, 1, 'the symlink was counted as skipped');
  assert.equal(summary.deleted, 1, 'only the oldest real snapshot was removed');
});

test('a dangling symlink named like a snapshot is skipped without error', () => {
  const dir = scratchBackupDir();
  fs.symlinkSync(
    path.join(TEST_BASE, 'nowhere', 'gone.sqlite'),
    path.join(dir, '20260901-010101-pre-migration.sqlite')
  );
  for (const s of ['20260902-010101', '20260903-010101', '20260904-010101']) {
    writeSnapshot(dir, s);
  }

  const summary = _applyPreMigrationRetention(dir, MAX_PRE_MIGRATION_BACKUPS);

  assert.equal(summary.skipped, 1);
  assert.equal(summary.deleted, 0, 'three real snapshots is exactly the retention floor');
  assert.ok(
    fs.lstatSync(path.join(dir, '20260901-010101-pre-migration.sqlite')).isSymbolicLink(),
    'the dangling link survives'
  );
});

// ---------------------------------------------------------------------------
// 6. Backwards clock step — store-integrity audit finding (commit e2eea51c),
//    HIGH: backup.js:172-180 / call site ~278.
//
//    Retention ranked candidates purely by the parsed local-time stamp, so a
//    backwards clock step (DST fall-back repeated hour, westward timezone
//    change, NTP step) could rank the JUST-WRITTEN snapshot last and delete
//    it — the only correct restore target for the migration about to run.
//    Fix: the just-written destPath is now passed into
//    _applyPreMigrationRetention and its basename is unconditionally excluded
//    from deletion, even when it sorts oldest. This can leave keep+1 files
//    after a run — that is fine and correct.
// ---------------------------------------------------------------------------

test('a backwards clock step never deletes the just-written snapshot, even when it sorts oldest', () => {
  const dir = scratchBackupDir();
  // Three snapshots already staged with "later" clock-time stamps than the
  // one about to be written — reproduces a clock that stepped backwards
  // between writing these and the new pre-migration backup.
  for (const s of ['20261101-014000', '20261101-015000', '20261101-015500']) {
    writeSnapshot(dir, s);
  }
  const justWrittenName = writeSnapshot(dir, '20261101-013500');
  const justWrittenPath = path.join(dir, justWrittenName);

  const summary = _applyPreMigrationRetention(dir, MAX_PRE_MIGRATION_BACKUPS, justWrittenPath);

  assert.ok(
    fs.existsSync(justWrittenPath),
    'the just-written snapshot survives even though its stamp sorts oldest'
  );
  const left = listDir(dir);
  assert.equal(left.length, 4, 'excluding the just-written file from deletion can leave keep+1 files');
  assert.equal(summary.deleted, 0, 'nothing was evicted because the only over-budget candidate was the protected one');
});

// ---------------------------------------------------------------------------
// 7. Truncated candidate — store-integrity audit finding (commit e2eea51c),
//    MEDIUM: backup.js:152-180.
//
//    Retained candidates were never validated, so a truncated snapshot from a
//    crash mid-VACUUM (matches the regex, could be newest) could occupy a
//    keep slot and evict a valid older snapshot. Fix: a candidate must have
//    the 16-byte SQLite header magic before it may consume a keep slot. Files
//    failing the check are never deleted, are not counted toward the keep
//    budget, and are simply left in place, logged at warn.
// ---------------------------------------------------------------------------

test('a truncated (garbage-header) newest candidate does not evict a valid older snapshot, and is itself left in place', () => {
  const dir = scratchBackupDir();
  // Four valid snapshots, oldest to newest.
  for (const s of ['20260601-010101', '20260602-010101', '20260603-010101', '20260604-010101']) {
    writeSnapshot(dir, s);
  }
  // A newest file that matches the naming pattern but is not a real SQLite
  // file — e.g. a crash truncated the VACUUM INTO output mid-write.
  const garbageName = '20260605-010101-pre-migration.sqlite';
  fs.writeFileSync(path.join(dir, garbageName), 'GARBAGE_NOT_A_SQLITE_HEADER');

  const summary = _applyPreMigrationRetention(dir, MAX_PRE_MIGRATION_BACKUPS);

  assert.equal(summary.invalid, 1, 'the garbage-header file was recognized as not countable');
  assert.ok(
    fs.existsSync(path.join(dir, garbageName)),
    'the truncated candidate is left in place, never deleted'
  );
  assert.ok(
    fs.existsSync(path.join(dir, '20260603-010101-pre-migration.sqlite')),
    'the third-newest VALID snapshot survives — the garbage file never occupied its keep slot'
  );
  assert.ok(
    fs.existsSync(path.join(dir, '20260604-010101-pre-migration.sqlite')),
    'the newest valid snapshot survives'
  );
  assert.ok(
    fs.existsSync(path.join(dir, '20260602-010101-pre-migration.sqlite')),
    'the second-newest valid snapshot survives'
  );
  assert.ok(
    !fs.existsSync(path.join(dir, '20260601-010101-pre-migration.sqlite')),
    'the oldest valid snapshot is the one evicted once garbage is excluded from the budget'
  );
  assert.equal(summary.deleted, 1, 'only the one truly over-budget valid snapshot was deleted');
});

// ---------------------------------------------------------------------------
// 8. Backwards clock step with NO just-written anchor — review 1.5.2 finding A1
//    (DATA LOSS): electron/ipc-handlers.js:919 → :929.
//
//    storage:pruneBackups runs the retention pass on demand, so it passes
//    justWrittenPath = null. That opted the whole pass out of the backwards-
//    clock guard added in commit 655d0a59: after a clock step back (DST
//    fall-back, NTP step) a manual prune would delete the file that is ACTUALLY
//    newest, because its name-stamp ranks oldest. Fix: with no anchor, the
//    candidate with the newest lstat mtime is exempted from deletion; stamp
//    ranking still orders everything else.
// ---------------------------------------------------------------------------

// Force unambiguous mtimes so the assertion cannot ride on filesystem
// timestamp resolution: `order[i]` is written i seconds before the last entry.
function setMtimes(dir, orderedOldestFirst) {
  const base = Math.floor(Date.now() / 1000) - 10_000;
  orderedOldestFirst.forEach((name, i) => {
    fs.utimesSync(path.join(dir, name), base + i, base + i);
  });
}

test('an on-demand prune (no just-written anchor) never deletes the mtime-newest snapshot, even when its name-stamp ranks oldest', () => {
  const dir = scratchBackupDir();
  // Staged with "later" clock-time stamps, then the clock stepped backwards and
  // the newest snapshot on disk got the OLDEST-looking name.
  const staged = ['20261201-014000', '20261201-015000', '20261201-015500']
    .map((s) => writeSnapshot(dir, s));
  const trulyNewest = writeSnapshot(dir, '20261201-013500');
  setMtimes(dir, [...staged, trulyNewest]);

  const summary = _applyPreMigrationRetention(dir, MAX_PRE_MIGRATION_BACKUPS, null);

  assert.ok(
    fs.existsSync(path.join(dir, trulyNewest)),
    'the snapshot that is newest on disk survives even though its stamp sorts oldest'
  );
  assert.equal(summary.deleted, 0, 'the only over-budget candidate was the protected one');
  assert.equal(listDir(dir).length, 4, 'exempting it can leave keep+1 files — fine and correct');
  assert.equal(summary.kept, 4);
});

test('the mtime exemption spares exactly one file — an on-demand prune still evicts every other over-budget snapshot', () => {
  const dir = scratchBackupDir();
  const stamps = [
    '20261210-010101', '20261211-010101', '20261212-010101',
    '20261213-010101', '20261214-010101',
  ];
  const names = stamps.map((s) => writeSnapshot(dir, s));
  // Disk order agrees with name order here: nothing extra should be spared.
  setMtimes(dir, names);

  const summary = _applyPreMigrationRetention(dir, MAX_PRE_MIGRATION_BACKUPS, null);

  assert.deepEqual(listDir(dir), [
    '20261212-010101-pre-migration.sqlite',
    '20261213-010101-pre-migration.sqlite',
    '20261214-010101-pre-migration.sqlite',
  ], 'the newest N by stamp survive when stamp order and disk order agree');
  assert.equal(summary.deleted, 2);
  assert.equal(summary.kept, MAX_PRE_MIGRATION_BACKUPS);
});

// ---------------------------------------------------------------------------
// 9. Generic 10-backup cap ordering — review 1.5.2 finding A2 (DATA LOSS):
//    electron/v2/db/backup.js:119 → :175.
//
//    _pruneBackups sorted raw filenames lexicographically. '-' < '.', so
//    "<stamp>-<tag>-0002.sqlite" sorts BEFORE "<stamp>-<tag>.sqlite" — which
//    ranked the first (oldest) write of a second as its newest, and made the
//    10-file cap evict the NEWER of two same-second snapshots. Fix: both prune
//    passes now share one parsed (stamp, seq) ordering helper. Only WHICH file
//    the existing cap deletes changes; the cap itself is untouched.
// ---------------------------------------------------------------------------

test('the generic 10-backup cap evicts the OLDER of two same-second snapshots, not the newer', async () => {
  const { backupDir } = freshIsolatedDb();
  // bootstrap() may itself have written a pre-migration snapshot here; this
  // test is about the cap's ordering, so start from an empty directory.
  fs.rmSync(backupDir, { recursive: true, force: true });
  fs.mkdirSync(backupDir, { recursive: true });

  // Unsuffixed is the FIRST write of that second; -0002 is the second (newer).
  const sameSecondOlder = '20200101-120000-manual.sqlite';
  const sameSecondNewer = '20200101-120000-manual-0002.sqlite';
  fs.writeFileSync(path.join(backupDir, sameSecondOlder), SQLITE_HEADER_MAGIC + 'a');
  fs.writeFileSync(path.join(backupDir, sameSecondNewer), SQLITE_HEADER_MAGIC + 'a');
  // Eight later fillers bring the directory to exactly the 10-file cap.
  for (let d = 2; d <= 9; d++) {
    fs.writeFileSync(path.join(backupDir, `2020010${d}-120000-manual.sqlite`), SQLITE_HEADER_MAGIC + 'a');
  }
  assert.equal(listDir(backupDir).length, 10, 'ten backups staged, exactly at the cap');

  // A non-pre-migration tag, so ONLY the generic cap runs (retention is
  // pre-migration-only) and this test isolates _pruneBackups.
  const res = await backupDatabase('manual');
  assert.equal(res.ok, true, 'the eleventh backup was written');

  const left = listDir(backupDir);
  assert.equal(left.length, 10, 'the 10-file cap still holds — exactly one file was evicted');
  assert.ok(
    !left.includes(sameSecondOlder),
    'the OLDER same-second snapshot is the one evicted'
  );
  assert.ok(
    left.includes(sameSecondNewer),
    'the NEWER same-second snapshot survives — a lexicographic sort deleted it instead'
  );
});

// ---------------------------------------------------------------------------
// 10. Backwards clock step vs the GENERIC 10-backup cap — store-integrity audit
//     finding (HIGH): electron/v2/db/backup.js:170-187, called from
//     backupDatabase at :410.
//
//     The pre-migration retention pass honours a just-written anchor (section 6
//     above), but the generic MAX_BACKUPS cap that runs one line earlier ran
//     with NO anchor at all. After a backwards clock step the fresh snapshot's
//     name-stamp ranks oldest of everything in the directory, so the cap could
//     delete the file backupDatabase() had just written and verified — and
//     backupDatabase() would still return { ok:true, path } naming a file that
//     no longer exists. migrate.js only logs that result, so the migration
//     would proceed believing it had a restore point.
//
//     Fix: destPath is passed into _pruneBackups and its basename is excluded
//     from deletion, mirroring the retention pass exactly.
// ---------------------------------------------------------------------------

test('the generic 10-backup cap never deletes the just-written snapshot after a backwards clock step, and still evicts the true oldest of the others', async () => {
  const { backupDir } = freshIsolatedDb();
  // bootstrap() may have written its own snapshot here; this test counts files.
  fs.rmSync(backupDir, { recursive: true, force: true });
  fs.mkdirSync(backupDir, { recursive: true });

  // Eleven backups written while the clock read far in the FUTURE — i.e. the
  // clock then stepped backwards, so the snapshot written next carries a
  // name-stamp that ranks oldest of all twelve. Eleven (not ten) so the cap
  // still has one genuinely over-budget victim once the fresh file is spared.
  const staged = [];
  for (let d = 1; d <= 11; d++) {
    const name = `209912${String(d).padStart(2, '0')}-120000-manual.sqlite`;
    fs.writeFileSync(path.join(backupDir, name), SQLITE_HEADER_MAGIC + 'a');
    staged.push(name);
  }
  staged.sort();
  assert.equal(listDir(backupDir).length, 11, 'eleven future-stamped backups staged');

  // A non-pre-migration tag, so ONLY the generic cap runs and this test
  // isolates _pruneBackups from the pre-migration retention pass.
  const res = await backupDatabase('manual');

  assert.equal(res.ok, true);
  assert.ok(
    fs.existsSync(res.path),
    'backupDatabase must never return ok:true with a path the prune pass just deleted'
  );
  const left = listDir(backupDir);
  assert.ok(
    left.includes(path.basename(res.path)),
    'the just-written snapshot survives the cap even though its stamp ranks oldest'
  );
  assert.equal(left.length, 11, 'exactly one file was evicted — the cap still ran');
  assert.ok(
    !left.includes(staged[0]),
    'the cap still evicted the true oldest of the OTHER backups'
  );
  assert.ok(
    left.includes(staged[1]),
    'nothing beyond the one over-budget file was touched'
  );
});
