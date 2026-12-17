'use strict';

// Migration 006 schema test: asserts the new tables/columns exist after
// bootstrap() and that the migration is recorded exactly once (idempotent).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'v2-migration-006-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  return bootstrap(path.join(TEST_BASE, `test-${_counter}.sqlite`));
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

function tableNames(db) {
  return db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r => r.name);
}

function tableColumns(db, table) {
  return db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name);
}

function tableIndexes(db, table) {
  return db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name = ?").all(table).map(r => r.name);
}

// ---------------------------------------------------------------------------
// Table existence
// ---------------------------------------------------------------------------

test('006: milestones and export_history tables exist after bootstrap', () => {
  freshDb();
  const names = tableNames(getDb());
  assert.ok(names.includes('milestones'), 'milestones table must exist');
  assert.ok(names.includes('export_history'), 'export_history table must exist');
});

test('006: milestones has correct columns', () => {
  freshDb();
  const cols = tableColumns(getDb(), 'milestones');
  for (const c of ['id', 'account_id', 'milestone_date', 'label', 'created_at']) {
    assert.ok(cols.includes(c), `milestones should have column ${c}`);
  }
  // Milestones are append-only (created_at only, no updated_at).
  assert.ok(!cols.includes('updated_at'), 'milestones must not have updated_at — it is append-only');
});

test('006: export_history has correct columns', () => {
  freshDb();
  const cols = tableColumns(getDb(), 'export_history');
  for (const c of ['id', 'account_id', 'kind', 'format', 'range_label', 'file_path', 'created_at']) {
    assert.ok(cols.includes(c), `export_history should have column ${c}`);
  }
  assert.ok(!cols.includes('updated_at'), 'export_history must not have updated_at — it is append-only');
});

// ---------------------------------------------------------------------------
// Indexes
// ---------------------------------------------------------------------------

test('006: milestones index on (account_id, milestone_date) exists', () => {
  freshDb();
  const idxs = tableIndexes(getDb(), 'milestones');
  assert.ok(idxs.includes('idx_milestones_account_date'), 'milestone date index must exist');
});

test('006: export_history indexes exist', () => {
  freshDb();
  const idxs = tableIndexes(getDb(), 'export_history');
  assert.ok(idxs.includes('idx_export_history_account_created'), 'per-account index must exist');
  assert.ok(idxs.includes('idx_export_history_created'), 'global created index must exist');
});

// ---------------------------------------------------------------------------
// FK / cascade behaviour
// ---------------------------------------------------------------------------

test('006: deleting an account CASCADEs milestone rows', () => {
  freshDb();
  const db = getDb();
  const now = new Date().toISOString();
  db.prepare('INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?,?,?,?)').run('acc-ms', 'A', now, now);
  db.prepare('INSERT INTO milestones (id, account_id, milestone_date, label, created_at) VALUES (?,?,?,?,?)').run('ms-1', 'acc-ms', '2026-01-01', 'Launch', now);
  db.prepare('DELETE FROM accounts WHERE id = ?').run('acc-ms');
  const n = db.prepare('SELECT COUNT(*) n FROM milestones WHERE account_id = ?').get('acc-ms').n;
  assert.equal(n, 0, 'milestones cascade-deleted with account');
});

test('006: deleting an account SET NULLs export_history.account_id (history survives)', () => {
  freshDb();
  const db = getDb();
  const now = new Date().toISOString();
  db.prepare('INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?,?,?,?)').run('acc-ex', 'A', now, now);
  db.prepare('INSERT INTO export_history (id, account_id, kind, format, created_at) VALUES (?,?,?,?,?)').run('ex-1', 'acc-ex', 'report', 'pdf', now);
  db.prepare('DELETE FROM accounts WHERE id = ?').run('acc-ex');
  const row = db.prepare('SELECT * FROM export_history WHERE id = ?').get('ex-1');
  assert.ok(row, 'export_history row survives account deletion');
  assert.equal(row.account_id, null, 'account_id nulled after account delete (SET NULL)');
});

// ---------------------------------------------------------------------------
// Migration idempotency (runs once, never re-applied)
// ---------------------------------------------------------------------------

test('006: migration recorded once; re-bootstrap on same file does not re-apply', () => {
  closeDatabase();
  _counter++;
  const dbFile = path.join(TEST_BASE, `reapply-${_counter}.sqlite`);
  bootstrap(dbFile);
  let rows = getDb().prepare("SELECT COUNT(*) n FROM schema_migrations WHERE name = ?")
    .get('006_milestones_export_history.sql');
  assert.equal(rows.n, 1, 'migration recorded once on first boot');
  closeDatabase();
  bootstrap(dbFile); // re-open same DB file
  rows = getDb().prepare("SELECT COUNT(*) n FROM schema_migrations WHERE name = ?")
    .get('006_milestones_export_history.sql');
  assert.equal(rows.n, 1, 're-bootstrap must NOT re-apply (idempotent at file level)');
});

// ---------------------------------------------------------------------------
// Prior migrations still applied (006 does not stomp 005)
// ---------------------------------------------------------------------------

test('006: 005 tables still exist alongside 006 tables', () => {
  freshDb();
  const names = tableNames(getDb());
  for (const t of ['personas', 'releases', 'release_metric_points', 'stream_imports', 'milestones', 'export_history']) {
    assert.ok(names.includes(t), `expected table ${t}`);
  }
});
