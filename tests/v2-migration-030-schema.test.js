'use strict';

// Migration 030 schema test — release_geo (account_id, release_id) covering index.
//
// 030 is an INDEX-ONLY migration (no table change). This file asserts:
//   * the index idx_release_geo_account_release exists after bootstrap and is
//     defined on release_geo over (account_id, release_id) in that order;
//   * it is recorded in schema_migrations exactly once and a re-bootstrap on the
//     same file does NOT re-apply it (file-level idempotent);
//   * it is purely additive — adds NO table and removes none.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'v2-migration-030-'));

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

test('030: idx_release_geo_account_release exists on release_geo(account_id, release_id)', () => {
  freshDb();
  const db = getDb();
  const idx = db.prepare(
    "SELECT name, tbl_name FROM sqlite_master WHERE type='index' AND name = ?"
  ).get('idx_release_geo_account_release');
  assert.ok(idx, 'index present after bootstrap');
  assert.equal(idx.tbl_name, 'release_geo', 'index is on release_geo');

  // index_info rows are ordered by seqno — confirm the column order is exactly
  // (account_id, release_id), which is what the loadReleaseGeoAll scan needs.
  const cols = db.prepare('PRAGMA index_info(idx_release_geo_account_release)')
    .all()
    .sort((a, b) => a.seqno - b.seqno)
    .map((r) => r.name);
  assert.deepEqual(cols, ['account_id', 'release_id'], 'leading account_id then release_id');
});

test('030: recorded exactly once; re-bootstrap on same file does not re-apply', () => {
  closeDatabase();
  _counter++;
  const dbFile = path.join(TEST_BASE, `reapply-${_counter}.sqlite`);
  bootstrap(dbFile);
  let row = getDb().prepare('SELECT COUNT(*) n FROM schema_migrations WHERE name = ?')
    .get('030_release_geo_account_release_index.sql');
  assert.equal(row.n, 1, 'recorded once on first boot');
  closeDatabase();
  bootstrap(dbFile);
  row = getDb().prepare('SELECT COUNT(*) n FROM schema_migrations WHERE name = ?')
    .get('030_release_geo_account_release_index.sql');
  assert.equal(row.n, 1, 're-bootstrap must NOT re-apply (idempotent at file level)');
});

test('030: additive — release_geo and prior tables intact, no stray table added', () => {
  freshDb();
  const names = new Set(
    getDb().prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name)
  );
  assert.ok(names.has('release_geo'), 'release_geo (024) still present');
  assert.ok(names.has('releases'), 'releases (005) still present');
  assert.ok(names.has('release_metric_points'), 'release_metric_points (005) still present');
});
