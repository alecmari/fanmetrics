'use strict';

// MIGRATION-SAFETY §4 / TEST-STRATEGY §3: the suite had NO test for the
// incremental upgrade path (a DB at migration N, then N+1 applied: new schema
// present, no rows lost). This harness fills that gap and is ready for 028/029 —
// when they land, add a targeted case (bootstrap at 027, apply 028, assert the
// new table/columns exist and existing rows survive).
//
// Faithful to electron/v2/db/migrate.js: each migration runs in its own
// BEGIN/COMMIT and is recorded in schema_migrations; foreign_keys is ON.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const SCHEMA_DIR = path.resolve(__dirname, '..', 'electron', 'v2', 'db', 'schema');
const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'mig-upgrade-'));
process.on('exit', () => { try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {} });

function listMigrations() {
  return fs.readdirSync(SCHEMA_DIR).filter((f) => f.endsWith('.sql')).sort();
}

// Mirror migrate.js runMigrations, limited to `files`, recording each in the
// ledger. Throws (with the file name) if any migration fails to apply.
function applyMigrations(db, files) {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, applied_at TEXT NOT NULL)`);
  const already = db.prepare('SELECT id FROM schema_migrations WHERE name = ?');
  const record = db.prepare('INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)');
  for (const f of files) {
    if (already.get(f)) continue;
    const sql = fs.readFileSync(path.join(SCHEMA_DIR, f), 'utf8');
    db.exec('BEGIN');
    try {
      db.exec(sql);
      record.run(f, '2026-01-01T00:00:00Z');
      db.exec('COMMIT');
    } catch (e) {
      try { db.exec('ROLLBACK'); } catch (_) {}
      throw new Error(`migration ${f} failed to apply: ${e.message}`);
    }
  }
}

let _n = 0;
function freshDb() {
  const db = new DatabaseSync(path.join(TEST_BASE, `mig-${++_n}.sqlite`));
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA foreign_keys = ON');
  return db;
}

function tableNames(db) {
  return new Set(db.prepare(`SELECT name FROM sqlite_master WHERE type='table'`).all().map((r) => r.name));
}

test('every migration applies cleanly one-at-a-time (incremental upgrade path)', () => {
  const all = listMigrations();
  assert.ok(all.length >= 2, 'expected a migration chain');
  const db = freshDb();
  for (const f of all) applyMigrations(db, [f]); // each in its own txn, in order
  const recorded = db.prepare('SELECT COUNT(*) c FROM schema_migrations').get().c;
  assert.equal(recorded, all.length, 'every migration recorded in the ledger');
  db.close();
});

test('bootstrap at N, apply the final migration: schema advances + no rows lost', () => {
  const all = listMigrations();
  const upTo = all.slice(0, -1);
  const last = all[all.length - 1];

  const db = freshDb();
  applyMigrations(db, upTo);

  // accounts exists from 001 — seed a row, then prove it survives the final step.
  assert.ok(tableNames(db).has('accounts'), 'accounts table present at N');
  db.prepare('INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?,?,?,?,?)')
    .run('keep-1', 'Keep Me', null, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
  const countBefore = db.prepare('SELECT COUNT(*) c FROM accounts').get().c;
  const tablesBefore = tableNames(db).size;

  applyMigrations(db, [last]);

  const countAfter = db.prepare('SELECT COUNT(*) c FROM accounts').get().c;
  assert.equal(countAfter, countBefore, 'no accounts rows lost applying the final migration');
  assert.ok(db.prepare('SELECT id FROM schema_migrations WHERE name=?').get(last), 'final migration recorded');
  assert.ok(tableNames(db).size >= tablesBefore, 'schema did not shrink');
  db.close();
});

test('re-applying the full chain is idempotent (ledger skips applied migrations)', () => {
  const all = listMigrations();
  const db = freshDb();
  applyMigrations(db, all);
  const firstCount = db.prepare('SELECT COUNT(*) c FROM schema_migrations').get().c;
  // Second pass must add nothing and must not throw.
  applyMigrations(db, all);
  const secondCount = db.prepare('SELECT COUNT(*) c FROM schema_migrations').get().c;
  assert.equal(secondCount, firstCount, 'no duplicate ledger rows on re-apply');
  db.close();
});
