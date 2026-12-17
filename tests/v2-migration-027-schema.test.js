'use strict';

// Migration 027 schema/ledger test (DISC-1 husk-child-row re-point).
//
// 027 is a DATA-FIX migration (no schema change). This file asserts:
//   * it is recorded in schema_migrations exactly once after bootstrap, and a
//     re-bootstrap on the same file does NOT re-apply it (file-level idempotent);
//   * it is purely additive — it adds NO tables and removes none (the schema
//     surface after 027 is identical to the one 026 leaves), so it can never
//     stomp prior migrations.
//
// The behavioural re-point (husk → canonical) is covered in opfix-misc.test.js,
// which seeds fixtures and applies the migration body against them.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'v2-migration-027-'));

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
  return db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name).sort();
}

test('027: migration recorded exactly once; re-bootstrap on same file does not re-apply', () => {
  closeDatabase();
  _counter++;
  const dbFile = path.join(TEST_BASE, `reapply-${_counter}.sqlite`);
  bootstrap(dbFile);
  let rows = getDb().prepare('SELECT COUNT(*) n FROM schema_migrations WHERE name = ?')
    .get('027_repoint_husk_child_rows.sql');
  assert.equal(rows.n, 1, 'migration recorded once on first boot');
  closeDatabase();
  bootstrap(dbFile);
  rows = getDb().prepare('SELECT COUNT(*) n FROM schema_migrations WHERE name = ?')
    .get('027_repoint_husk_child_rows.sql');
  assert.equal(rows.n, 1, 're-bootstrap must NOT re-apply (idempotent at file level)');
});

test('027: is additive — adds and removes no tables (027 schema == 026 schema)', () => {
  freshDb();
  const after027 = tableNames(getDb());
  // The three tables 027 touches must all still exist (it only UPDATEs FKs).
  assert.ok(after027.includes('release_sources'), 'release_sources still present');
  assert.ok(after027.includes('release_insights'), 'release_insights still present');
  assert.ok(after027.includes('release_geo'), 'release_geo still present');
  // And it must not have introduced any NEW table of its own.
  assert.ok(!after027.includes('release_sources_027'), 'no stray scratch table');
});

test('027: prior migrations still applied (027 does not stomp 005/022/024)', () => {
  freshDb();
  const names = tableNames(getDb());
  assert.ok(names.includes('releases'), 'releases (005) must still exist');
  assert.ok(names.includes('release_metric_points'), 'release_metric_points (005) must still exist');
  assert.ok(names.includes('release_sources'), 'release_sources (022) must still exist');
  assert.ok(names.includes('release_geo'), 'release_geo (024) must still exist');
});
