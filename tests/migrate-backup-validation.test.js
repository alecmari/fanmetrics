'use strict';

// MIGRATION-SAFETY §4 hardening in electron/v2/db/migrate.js:
//   (1) auto-backup before the FIRST pending migration (a clean DB takes none);
//   (2) post-migration table validation — a file that declares a CREATE TABLE
//       which does not materialize fails LOUDLY (throws, rolling back) instead of
//       recording a half-applied migration.
//
// _extractDeclaredTables / _validateMigrationTables are unit-tested directly; the
// auto-backup is exercised through the real runMigrations via bootstrap().

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'migrate-backup-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};
try {
  require.cache[require.resolve('electron-log')] = {
    id: require.resolve('electron-log'),
    filename: require.resolve('electron-log'),
    loaded: true,
    exports: { info: () => {}, warn: () => {}, error: () => {} },
  };
} catch (_) {}

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { runMigrations, _extractDeclaredTables, _validateMigrationTables } = require('../electron/v2/db/migrate');

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

function backupFiles(dbDir) {
  const dir = path.join(dbDir, 'backups');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => f.endsWith('.sqlite'));
}

// ── _extractDeclaredTables ─────────────────────────────────────────────────

test('_extractDeclaredTables: matches bare, IF NOT EXISTS, and quoted identifiers', () => {
  assert.deepEqual(_extractDeclaredTables('CREATE TABLE foo (id INTEGER);'), ['foo']);
  assert.deepEqual(_extractDeclaredTables('CREATE TABLE IF NOT EXISTS bar (id INTEGER);'), ['bar']);
  assert.deepEqual(_extractDeclaredTables('CREATE TABLE "weird name" (id INTEGER);'), ['weird name']);
  assert.deepEqual(_extractDeclaredTables('CREATE TABLE `back` (id INTEGER);'), ['back']);
  assert.deepEqual(_extractDeclaredTables('CREATE TABLE [brack] (id INTEGER);'), ['brack']);
});

test('_extractDeclaredTables: multiple tables, de-duplicated, statement-boundary anchored', () => {
  const sql = `
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS a (id INTEGER);
    CREATE INDEX IF NOT EXISTS idx_a ON a (id);
    CREATE TABLE IF NOT EXISTS b (id INTEGER);
  `;
  assert.deepEqual(_extractDeclaredTables(sql), ['a', 'b']);
});

test('_extractDeclaredTables: index-only / data-fix migrations declare no tables', () => {
  assert.deepEqual(_extractDeclaredTables('CREATE INDEX IF NOT EXISTS idx ON t (c);'), []);
  assert.deepEqual(_extractDeclaredTables("UPDATE posts SET x = '' WHERE x IS NULL;"), []);
  assert.deepEqual(_extractDeclaredTables(''), []);
  assert.deepEqual(_extractDeclaredTables(null), []);
});

test('_extractDeclaredTables: does NOT treat "create table" inside a comment/string column name as a stray match', () => {
  // A column literally named create_table_at must not be mis-parsed as a CREATE TABLE.
  const sql = 'CREATE TABLE real_one (create_table_at TEXT);';
  assert.deepEqual(_extractDeclaredTables(sql), ['real_one']);
});

// ── _validateMigrationTables ───────────────────────────────────────────────

test('_validateMigrationTables: passes when the declared table actually exists', () => {
  const db = new DatabaseSync(path.join(TEST_BASE, 'val-pass.sqlite'));
  db.exec('CREATE TABLE present (id INTEGER)');
  assert.doesNotThrow(() => _validateMigrationTables(db, 'x.sql', 'CREATE TABLE IF NOT EXISTS present (id INTEGER);'));
  db.close();
});

test('_validateMigrationTables: throws (names file + table) when a declared table is missing', () => {
  const db = new DatabaseSync(path.join(TEST_BASE, 'val-fail.sqlite'));
  // We deliberately do NOT run the SQL — the table never materializes.
  assert.throws(
    () => _validateMigrationTables(db, '999_bad.sql', 'CREATE TABLE IF NOT EXISTS ghost (id INTEGER);'),
    /999_bad\.sql.*ghost/,
  );
  db.close();
});

test('_validateMigrationTables: no-op for index-only SQL (nothing to assert)', () => {
  const db = new DatabaseSync(path.join(TEST_BASE, 'val-idx.sqlite'));
  assert.doesNotThrow(() => _validateMigrationTables(db, 'idx.sql', 'CREATE INDEX IF NOT EXISTS i ON t (c);'));
  db.close();
});

// ── auto-backup (through the real runMigrations) ───────────────────────────

test('auto-backup: a fresh bootstrap (all migrations pending) writes one pre-migration backup', () => {
  closeDatabase();
  const dir = fs.mkdtempSync(path.join(TEST_BASE, 'boot-'));
  const dbFile = path.join(dir, 'sa.sqlite');
  bootstrap(dbFile);
  const files = backupFiles(dir);
  assert.ok(files.length >= 1, 'at least one pre-migration backup written on first boot');
  assert.ok(files.some((f) => /pre-migration/.test(f)), 'backup tagged pre-migration');
});

test('auto-backup: a clean DB (nothing pending) takes NO new backup', () => {
  closeDatabase();
  const dir = fs.mkdtempSync(path.join(TEST_BASE, 'clean-'));
  const dbFile = path.join(dir, 'sa.sqlite');
  bootstrap(dbFile); // applies everything, writes the one backup
  const before = backupFiles(dir).length;
  assert.ok(before >= 1, 'precondition: first boot backed up');

  // Re-run migrations on the already-migrated, open DB — nothing is pending.
  runMigrations(getDb());
  const after = backupFiles(dir).length;
  assert.equal(after, before, 'no new backup when there are no pending migrations');
});
