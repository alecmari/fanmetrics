'use strict';

// Stage 2 (hardening, fix #3) — workspace export must fold the live SQLite WAL
// into the main .sqlite BEFORE bundling. The bundle carries only the main file
// (never the -wal sidecar), so a committed-but-uncheckpointed write would be
// silently lost from a handoff bundle without a pre-export checkpoint.
//
// The existing workspace-transfer.test.js uses placeholder strings and never
// opens a real WAL DB — that gap IS the bug. This test exercises the real path:
// open WAL DB -> commit a row in a txn -> export -> import into a fresh dir ->
// the row survives.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

// Silence electron-log before requiring modules that use it.
try {
  const resolved = require.resolve('electron-log');
  require.cache[resolved] = {
    id: resolved, filename: resolved, loaded: true,
    exports: { info() {}, warn() {}, error() {}, debug() {} },
  };
} catch (_) { /* ok */ }

const conn = require('../electron/v2/db/connection');
const { exportWorkspace, importWorkspace } = require('../electron/workspace-transfer');
const { readZipEntries } = require('../electron/shared/zip');

const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'wal-export-'));
function mkTmp(name) { return fs.mkdtempSync(path.join(TMP_ROOT, `${name}-`)); }

// Query the probe row from a db file, returning the note or null if the table /
// row is not present (the table itself may live only in an un-folded WAL).
function probeNote(dbPath) {
  const db = new DatabaseSync(dbPath);
  try {
    const row = db.prepare('SELECT note FROM probe WHERE id = 1').get();
    return row ? row.note : null;
  } catch (_) {
    return null;
  } finally {
    db.close();
  }
}

test('export folds the live WAL into the bundle — a committed row survives a round-trip', () => {
  const src = mkTmp('src');
  const srcDb = path.join(src, 'fanmetrics.sqlite');

  // Minimal companion files so the bundle resembles a real workspace.
  fs.writeFileSync(path.join(src, 'accounts.json'), JSON.stringify({ accounts: [], revision: 1 }));
  fs.writeFileSync(path.join(src, 'tombstones.json'), JSON.stringify({ accountIds: [], updatedAt: 0 }));

  // 1. Open a REAL WAL-mode connection and commit a row inside a transaction.
  conn.initDatabase(srcDb);
  try {
    const db = conn.getDb();
    db.exec('CREATE TABLE probe (id INTEGER PRIMARY KEY, note TEXT)');
    db.exec('BEGIN');
    db.exec("INSERT INTO probe (id, note) VALUES (1, 'survives-the-wal')");
    db.exec('COMMIT');

    // Precondition (this IS the bug): the committed row lives in the -wal
    // sidecar, not yet in the main file. Copy ONLY the main file and confirm the
    // row is absent when opened without its WAL.
    assert.ok(fs.existsSync(srcDb + '-wal'), '-wal sidecar should exist while uncheckpointed');
    const mainOnly = path.join(src, 'main-only-before-checkpoint.sqlite');
    fs.writeFileSync(mainOnly, fs.readFileSync(srcDb));
    assert.equal(
      probeNote(mainOnly), null,
      'main file alone must lack the row before checkpoint (demonstrates the gap)',
    );

    // 2. Export — must checkpoint(TRUNCATE) before reading the sqlite bytes.
    const bundlePath = path.join(mkTmp('bundle'), 'ws.zip');
    const result = exportWorkspace(src, bundlePath, { appVersion: 'wal-test' });
    assert.equal(result.ok, true);

    // The checkpoint truncated the WAL sidecar to empty.
    const walSize = fs.existsSync(srcDb + '-wal') ? fs.statSync(srcDb + '-wal').size : 0;
    assert.equal(walSize, 0, 'WAL must be truncated to 0 bytes by the pre-export checkpoint');

    // The bundle carries the (now-complete) main file and NO -wal sidecar.
    const entries = readZipEntries(bundlePath);
    assert.ok(entries.find((e) => e.name === 'fanmetrics.sqlite'), 'bundle must contain the sqlite file');
    assert.ok(!entries.find((e) => e.name.endsWith('.sqlite-wal')), 'bundle must NOT carry a -wal sidecar');

    // 3. Import into a fresh destination; the committed row must be present.
    const dest = mkTmp('dest');
    importWorkspace(bundlePath, dest);
    assert.equal(
      probeNote(path.join(dest, 'fanmetrics.sqlite')),
      'survives-the-wal',
      'the committed row must survive export + import',
    );
  } finally {
    conn.closeDatabase();
  }
});

test('export is a safe no-op for the checkpoint when no live DB is open (placeholder export)', () => {
  // Mirrors the existing placeholder-string tests: exporting a directory whose
  // sqlite is just bytes, with no initialized connection, must not throw.
  const src = mkTmp('placeholder-src');
  fs.writeFileSync(path.join(src, 'fanmetrics.sqlite'), Buffer.from('NOT-A-REAL-DB', 'utf8'));
  fs.writeFileSync(path.join(src, 'accounts.json'), JSON.stringify({ accounts: [], revision: 1 }));
  const bundlePath = path.join(mkTmp('placeholder-bundle'), 'ws.zip');
  const result = exportWorkspace(src, bundlePath);
  assert.equal(result.ok, true);
  const entries = readZipEntries(bundlePath);
  const sqliteEntry = entries.find((e) => e.name === 'fanmetrics.sqlite');
  assert.equal(sqliteEntry.data.toString('utf8'), 'NOT-A-REAL-DB', 'placeholder bytes copied verbatim, untouched');
});

process.on('exit', () => { try { fs.rmSync(TMP_ROOT, { recursive: true, force: true }); } catch (_) {} });
