'use strict';

// S1 / IMP-1 + IMP-31 — workspace-transfer must never produce or accept a
// bundle whose canonical SQLite DB is missing, unreadable, or empty.
//
//   IMP-1  (export): exportWorkspace() used to `continue` past a stat/read
//     failure on fanmetrics.sqlite and still return { ok: true } —
//     silently shipping a bundle with no database at all. It must now throw a
//     typed error (E_EXPORT_MISSING_DB) instead.
//
//   IMP-31 (import): importWorkspace() used to clear the destination BEFORE
//     checking whether the extracted bundle actually carries a DB. A
//     durable rollback zip protects against a MID-FLIGHT crash, but nothing
//     protected against a bundle that was simply born without a DB — that
//     bundle would clear + extract "successfully" and leave the destination
//     permanently empty. It must now verify the bundle has a non-empty
//     fanmetrics.sqlite BEFORE any destructive step and throw a typed
//     error (E_IMPORT_MISSING_DB) leaving the destination byte-for-byte
//     untouched — no clear, no backup, no dotfiles left behind.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

// Stub electron-log noise (matches tests/workspace-transfer.test.js).
try {
  const resolved = require.resolve('electron-log');
  require.cache[resolved] = {
    id: resolved,
    filename: resolved,
    loaded: true,
    exports: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
  };
} catch (_) { /* ok */ }

const { writeZip, readZipEntries } = require('../electron/shared/zip');
const workspaceTransfer = require('../electron/workspace-transfer');
const {
  MANIFEST_FILENAME,
  SANITIZED_SETTINGS_FILENAME,
  BUNDLE_SCHEMA,
  BUNDLE_SCHEMA_VERSION,
  exportWorkspace,
  importWorkspace,
  _hasUsableSqliteEntry,
} = workspaceTransfer;

const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'workspace-transfer-missing-db-'));
function mkTmp(name) { return fs.mkdtempSync(path.join(TMP_ROOT, `${name}-`)); }

function seedRealWorkspace(userData) {
  fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({ uiTheme: 'dark' }));
  fs.writeFileSync(path.join(userData, 'accounts.json'), JSON.stringify({
    accounts: [{ id: 'acc-real', name: 'Real Artist', platforms: {} }],
    revision: 1,
  }));
  fs.writeFileSync(path.join(userData, 'tombstones.json'), JSON.stringify({ accountIds: [], updatedAt: 0 }));
  fs.writeFileSync(path.join(userData, 'fanmetrics.sqlite'), Buffer.from('REAL-DEST-SQLITE-CONTENTS', 'utf8'));
}

// A hand-crafted, manifest-valid bundle whose fanmetrics.sqlite entry is
// either absent or present-but-empty — inspectBundle() alone does not catch
// either shape, since it only validates manifest structure.
function craftDbLessBundle(outPath, { includeEmptySqliteEntry = false } = {}) {
  const manifest = {
    schema: BUNDLE_SCHEMA,
    version: BUNDLE_SCHEMA_VERSION,
    exportedAt: new Date().toISOString(),
    appVersion: 'craft-test',
    includedSections: { files: ['accounts.json'], dirs: [] },
    excludedSections: { dirs: [], files: [], notes: [] },
    counts: { files: 2, bytes: 0 },
  };
  const entries = [
    { name: 'accounts.json', data: Buffer.from(JSON.stringify({ accounts: [{ id: 'acc-bad', name: 'Bad', platforms: {} }], revision: 1 })) },
    { name: SANITIZED_SETTINGS_FILENAME, data: Buffer.from('{}') },
    { name: MANIFEST_FILENAME, data: Buffer.from(JSON.stringify(manifest, null, 2)) },
  ];
  if (includeEmptySqliteEntry) {
    entries.unshift({ name: 'fanmetrics.sqlite', data: Buffer.alloc(0) });
  }
  writeZip(outPath, entries);
}

// ---------------------------------------------------------------------------
// _hasUsableSqliteEntry — the shared predicate both directions rely on.
// ---------------------------------------------------------------------------

test('_hasUsableSqliteEntry: false when entry absent, false when empty, true when non-empty', () => {
  assert.equal(_hasUsableSqliteEntry([{ name: 'accounts.json', data: Buffer.from('{}') }]), false);
  assert.equal(_hasUsableSqliteEntry([{ name: 'fanmetrics.sqlite', data: Buffer.alloc(0) }]), false);
  assert.equal(_hasUsableSqliteEntry([{ name: 'fanmetrics.sqlite', data: Buffer.from('x') }]), true);
});

// ---------------------------------------------------------------------------
// IMP-1 — export
// ---------------------------------------------------------------------------

test('IMP-1: exportWorkspace throws a typed error when the source has NO sqlite file', () => {
  const src = mkTmp('export-nodb-src');
  fs.writeFileSync(path.join(src, 'accounts.json'), JSON.stringify({ accounts: [], revision: 1 }));
  const outPath = path.join(mkTmp('export-nodb-out'), 'bundle.zip');

  assert.throws(
    () => exportWorkspace(src, outPath),
    (err) => {
      assert.equal(err.code, 'E_EXPORT_MISSING_DB');
      assert.match(err.message, /fanmetrics\.sqlite/);
      return true;
    },
  );
  // No partial bundle must be left behind by the failed export.
  assert.equal(fs.existsSync(outPath), false, 'a failed export must not leave a bundle file');
});

test('IMP-1: exportWorkspace throws a typed error when the sqlite file exists but is EMPTY', () => {
  const src = mkTmp('export-emptydb-src');
  fs.writeFileSync(path.join(src, 'accounts.json'), JSON.stringify({ accounts: [], revision: 1 }));
  fs.writeFileSync(path.join(src, 'fanmetrics.sqlite'), Buffer.alloc(0));
  const outPath = path.join(mkTmp('export-emptydb-out'), 'bundle.zip');

  assert.throws(
    () => exportWorkspace(src, outPath),
    (err) => err.code === 'E_EXPORT_MISSING_DB',
  );
});

test('IMP-1: exportWorkspace succeeds when the sqlite file is present and non-empty', () => {
  const src = mkTmp('export-gooddb-src');
  fs.writeFileSync(path.join(src, 'accounts.json'), JSON.stringify({ accounts: [], revision: 1 }));
  fs.writeFileSync(path.join(src, 'fanmetrics.sqlite'), Buffer.from('REAL-BYTES', 'utf8'));
  const outPath = path.join(mkTmp('export-gooddb-out'), 'bundle.zip');

  const result = exportWorkspace(src, outPath);
  assert.equal(result.ok, true);
  const entries = readZipEntries(outPath);
  const dbEntry = entries.find((e) => e.name === 'fanmetrics.sqlite');
  assert.equal(dbEntry.data.toString('utf8'), 'REAL-BYTES');
});

// ---------------------------------------------------------------------------
// IMP-31 — import
// ---------------------------------------------------------------------------

test('IMP-31: importWorkspace refuses a bundle with NO sqlite entry and leaves the destination untouched', () => {
  const dest = mkTmp('import-nodb-dest');
  seedRealWorkspace(dest);
  const settingsBefore = fs.readFileSync(path.join(dest, 'settings.json'), 'utf8');
  const accountsBefore = fs.readFileSync(path.join(dest, 'accounts.json'), 'utf8');
  const sqliteBefore = fs.readFileSync(path.join(dest, 'fanmetrics.sqlite'), 'utf8');

  const badBundle = path.join(mkTmp('import-nodb-bundle'), 'db-less.zip');
  craftDbLessBundle(badBundle, { includeEmptySqliteEntry: false });

  assert.throws(
    () => importWorkspace(badBundle, dest),
    (err) => {
      assert.equal(err.code, 'E_IMPORT_MISSING_DB');
      return true;
    },
  );

  // Nothing on the destination changed — not even a partial clear.
  assert.equal(fs.readFileSync(path.join(dest, 'settings.json'), 'utf8'), settingsBefore);
  assert.equal(fs.readFileSync(path.join(dest, 'accounts.json'), 'utf8'), accountsBefore);
  assert.equal(fs.readFileSync(path.join(dest, 'fanmetrics.sqlite'), 'utf8'), sqliteBefore);

  // The abort happens BEFORE the rollback-snapshot / marker step, so neither
  // durable dotfile should exist on the destination.
  assert.equal(fs.existsSync(path.join(dest, '.import-rollback.zip')), false, 'no rollback zip should be written');
  assert.equal(fs.existsSync(path.join(dest, '.import-in-progress.json')), false, 'no in-progress marker should be written');
});

test('IMP-31: importWorkspace refuses a bundle whose sqlite entry is present but EMPTY', () => {
  const dest = mkTmp('import-emptydb-dest');
  seedRealWorkspace(dest);
  const accountsBefore = fs.readFileSync(path.join(dest, 'accounts.json'), 'utf8');

  const badBundle = path.join(mkTmp('import-emptydb-bundle'), 'empty-db.zip');
  craftDbLessBundle(badBundle, { includeEmptySqliteEntry: true });

  assert.throws(
    () => importWorkspace(badBundle, dest),
    (err) => err.code === 'E_IMPORT_MISSING_DB',
  );
  assert.equal(fs.readFileSync(path.join(dest, 'accounts.json'), 'utf8'), accountsBefore, 'destination must be unchanged');
});

test('IMP-31: importWorkspace refuses a db-less bundle even when a safety backup was requested', () => {
  // The db-less check must run BEFORE Step 2 (the opt-in safety backup), so a
  // doomed import never even attempts to write a backup file.
  const dest = mkTmp('import-nodb-backup-dest');
  seedRealWorkspace(dest);

  const badBundle = path.join(mkTmp('import-nodb-backup-bundle'), 'db-less.zip');
  craftDbLessBundle(badBundle, { includeEmptySqliteEntry: false });

  const backupOut = path.join(mkTmp('import-nodb-backup-out'), 'would-be-backup.zip');
  assert.throws(
    () => importWorkspace(badBundle, dest, { backupPath: backupOut }),
    (err) => err.code === 'E_IMPORT_MISSING_DB',
  );
  assert.equal(fs.existsSync(backupOut), false, 'no backup should be attempted for a bundle refused up front');
});

test('IMP-31: a valid (non-empty sqlite) bundle still imports normally', () => {
  const src = mkTmp('import-gooddb-src');
  fs.writeFileSync(path.join(src, 'accounts.json'), JSON.stringify({ accounts: [{ id: 'acc-good', name: 'Good', platforms: {} }], revision: 1 }));
  fs.writeFileSync(path.join(src, 'tombstones.json'), JSON.stringify({ accountIds: [], updatedAt: 0 }));
  fs.writeFileSync(path.join(src, 'fanmetrics.sqlite'), Buffer.from('GOOD-BYTES', 'utf8'));
  const bundlePath = path.join(mkTmp('import-gooddb-bundle'), 'good.zip');
  exportWorkspace(src, bundlePath);

  const dest = mkTmp('import-gooddb-dest');
  seedRealWorkspace(dest);

  const result = importWorkspace(bundlePath, dest);
  assert.equal(result.ok, true);
  assert.equal(fs.readFileSync(path.join(dest, 'fanmetrics.sqlite'), 'utf8'), 'GOOD-BYTES');
});

// ---------------------------------------------------------------------------
// W1 — the corrupt-DB RESCUE scenario. IMP-1's missing-DB guard belongs on the
// user-facing EXPORT path: it stops a bundle shipping without a database. It
// does NOT belong on Step 2's opt-in safety backup, which snapshots what is
// about to be REPLACED. The headline reason to import a workspace at all is
// that the destination's DB is missing or corrupt, and requiring a usable DB
// there aborted the whole import — with "safety backup failed — workspace was
// NOT modified" — precisely in the rescue case, while the user had explicitly
// asked for the backup. Step 3.5's internal rollback snapshot already passed
// requireDb: false for the same reason.
// ---------------------------------------------------------------------------

test('W1: a user-requested safety backup still succeeds when the DESTINATION has no DB (corrupt-DB rescue)', () => {
  // A good bundle being imported into a destination that has everything EXCEPT
  // a database — the shape a user is trying to rescue.
  const src = mkTmp('w1-src');
  fs.writeFileSync(path.join(src, 'accounts.json'), JSON.stringify({ accounts: [{ id: 'acc-good', name: 'Good', platforms: {} }], revision: 1 }));
  fs.writeFileSync(path.join(src, 'tombstones.json'), JSON.stringify({ accountIds: [], updatedAt: 0 }));
  fs.writeFileSync(path.join(src, 'fanmetrics.sqlite'), Buffer.from('GOOD-BYTES', 'utf8'));
  const bundlePath = path.join(mkTmp('w1-bundle'), 'good.zip');
  exportWorkspace(src, bundlePath);

  const dest = mkTmp('w1-dest');
  seedRealWorkspace(dest);
  fs.rmSync(path.join(dest, 'fanmetrics.sqlite')); // the DB is gone — this is the rescue

  const backupOut = path.join(mkTmp('w1-backup-out'), 'safety.zip');
  const result = importWorkspace(bundlePath, dest, { backupPath: backupOut });

  assert.equal(result.ok, true, 'a db-less destination must not block the rescue import');
  assert.equal(result.backupPath, backupOut);
  assert.ok(fs.existsSync(backupOut), 'a backup of a broken workspace is still worth taking');
  const backedUp = readZipEntries(backupOut).map((e) => e.name);
  assert.ok(backedUp.includes('accounts.json'), 'the pre-replace state must actually be captured');
  assert.equal(fs.readFileSync(path.join(dest, 'fanmetrics.sqlite'), 'utf8'), 'GOOD-BYTES');
});

test('W1: an EMPTY (zero-byte, i.e. corrupt) destination DB also still backs up', () => {
  const src = mkTmp('w1b-src');
  fs.writeFileSync(path.join(src, 'accounts.json'), JSON.stringify({ accounts: [], revision: 1 }));
  fs.writeFileSync(path.join(src, 'tombstones.json'), JSON.stringify({ accountIds: [], updatedAt: 0 }));
  fs.writeFileSync(path.join(src, 'fanmetrics.sqlite'), Buffer.from('GOOD-BYTES', 'utf8'));
  const bundlePath = path.join(mkTmp('w1b-bundle'), 'good.zip');
  exportWorkspace(src, bundlePath);

  const dest = mkTmp('w1b-dest');
  seedRealWorkspace(dest);
  fs.writeFileSync(path.join(dest, 'fanmetrics.sqlite'), Buffer.alloc(0));

  const backupOut = path.join(mkTmp('w1b-backup-out'), 'safety.zip');
  assert.equal(importWorkspace(bundlePath, dest, { backupPath: backupOut }).ok, true);
  assert.ok(fs.existsSync(backupOut));
});

test('W1 does NOT weaken IMP-1: exportWorkspace still refuses a db-less source', () => {
  const src = mkTmp('w1c-src');
  fs.writeFileSync(path.join(src, 'accounts.json'), JSON.stringify({ accounts: [], revision: 1 }));
  assert.throws(
    () => exportWorkspace(src, path.join(mkTmp('w1c-out'), 'b.zip')),
    (err) => err.code === 'E_EXPORT_MISSING_DB',
  );
});

process.on('exit', () => {
  try { fs.rmSync(TMP_ROOT, { recursive: true, force: true }); } catch (_) {}
});
