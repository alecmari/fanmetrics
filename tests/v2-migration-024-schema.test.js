'use strict';

// Migration 024 schema test: asserts release_geo table/columns/indexes exist
// after bootstrap() and that the migration is recorded exactly once (idempotent).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'v2-migration-024-'));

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

test('024: release_geo table exists after bootstrap', () => {
  freshDb();
  const names = tableNames(getDb());
  assert.ok(names.includes('release_geo'), 'release_geo table must exist');
});

// ---------------------------------------------------------------------------
// Column checks (exact set)
// ---------------------------------------------------------------------------

test('024: release_geo has exactly the correct columns', () => {
  freshDb();
  const cols = tableColumns(getDb(), 'release_geo');
  const expected = [
    'id', 'account_id', 'release_id', 'platform_key', 'captured_at',
    'period', 'scope', 'code', 'name', 'region',
    'listeners', 'active_listeners', 'active_pct', 'source', 'payload_json',
    'sync_synced_at',
  ];
  assert.deepEqual(cols, expected, 'release_geo columns must match exactly');
});

// ---------------------------------------------------------------------------
// Indexes
// ---------------------------------------------------------------------------

test('024: idx_release_geo_release index exists on release_geo', () => {
  freshDb();
  const idxs = tableIndexes(getDb(), 'release_geo');
  assert.ok(idxs.includes('idx_release_geo_release'), 'idx_release_geo_release must exist');
});

test('024: idx_release_geo_account index exists on release_geo', () => {
  freshDb();
  const idxs = tableIndexes(getDb(), 'release_geo');
  assert.ok(idxs.includes('idx_release_geo_account'), 'idx_release_geo_account must exist');
});

// ---------------------------------------------------------------------------
// FK / cascade behaviour — DELETE FROM accounts CASCADEs release_geo
// ---------------------------------------------------------------------------

test('024: deleting an account CASCADEs release_geo rows', () => {
  freshDb();
  const db = getDb();
  // PRAGMA foreign_keys must be ON — verify it is active
  const fkOn = db.prepare('PRAGMA foreign_keys').get();
  assert.equal(fkOn.foreign_keys, 1, 'PRAGMA foreign_keys must be ON after bootstrap');

  const now = new Date().toISOString();
  // seed parent rows
  db.prepare('INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?,?,?,?)').run('acc-rg-a', 'Artist A', now, now);
  db.prepare('INSERT INTO releases (id, account_id, title, canonical_key, release_date, created_at, updated_at) VALUES (?,?,?,?,?,?,?)').run('rel-rg-a', 'acc-rg-a', 'Song A', 'title:song-a', '2026-01-01', now, now);
  // seed release_geo row
  db.prepare(`
    INSERT INTO release_geo
      (account_id, release_id, platform_key, captured_at, period, scope, code, name, source, payload_json)
    VALUES (?,?,?,?,?,?,?,?,?,?)
  `).run('acc-rg-a', 'rel-rg-a', 'applemusic', '2026-06-01', 'l28', 'country', 'US', 'United States', 'capture', '{}');

  db.prepare('DELETE FROM accounts WHERE id = ?').run('acc-rg-a');
  const n = db.prepare('SELECT COUNT(*) n FROM release_geo WHERE account_id = ?').get('acc-rg-a').n;
  assert.equal(n, 0, 'release_geo rows must cascade-delete when the account is deleted');
});

// ---------------------------------------------------------------------------
// FK / cascade behaviour — DELETE FROM releases CASCADEs release_geo
// ---------------------------------------------------------------------------

test('024: deleting a release CASCADEs release_geo rows (not SET NULL like pitch_submissions)', () => {
  freshDb();
  const db = getDb();
  const now = new Date().toISOString();
  // seed parent rows
  db.prepare('INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?,?,?,?)').run('acc-rg-b', 'Artist B', now, now);
  db.prepare('INSERT INTO releases (id, account_id, title, canonical_key, release_date, created_at, updated_at) VALUES (?,?,?,?,?,?,?)').run('rel-rg-b', 'acc-rg-b', 'Song B', 'title:song-b', '2026-01-01', now, now);
  // seed release_geo row
  db.prepare(`
    INSERT INTO release_geo
      (account_id, release_id, platform_key, captured_at, period, scope, code, name, source, payload_json)
    VALUES (?,?,?,?,?,?,?,?,?,?)
  `).run('acc-rg-b', 'rel-rg-b', 'applemusic', '2026-06-01', 'l84', 'city', '', 'New York', 'capture', '{}');

  db.prepare('DELETE FROM releases WHERE id = ?').run('rel-rg-b');
  const n = db.prepare('SELECT COUNT(*) n FROM release_geo WHERE release_id = ?').get('rel-rg-b').n;
  assert.equal(n, 0, 'release_geo rows must cascade-delete when the release is deleted');
});

// ---------------------------------------------------------------------------
// Migration idempotency (runs once, never re-applied on same file)
// ---------------------------------------------------------------------------

test('024: migration recorded exactly once; re-bootstrap on same file does not re-apply', () => {
  closeDatabase();
  _counter++;
  const dbFile = path.join(TEST_BASE, `reapply-${_counter}.sqlite`);
  bootstrap(dbFile);
  let rows = getDb().prepare("SELECT COUNT(*) n FROM schema_migrations WHERE name = ?")
    .get('024_release_geo.sql');
  assert.equal(rows.n, 1, 'migration recorded once on first boot');
  closeDatabase();
  bootstrap(dbFile); // re-open same DB file
  rows = getDb().prepare("SELECT COUNT(*) n FROM schema_migrations WHERE name = ?")
    .get('024_release_geo.sql');
  assert.equal(rows.n, 1, 're-bootstrap must NOT re-apply (idempotent at file level)');
});

// ---------------------------------------------------------------------------
// Prior migrations still applied (024 does not stomp 005/007/008)
// ---------------------------------------------------------------------------

test('024: 005, 007, and 008 tables still exist alongside 024 tables', () => {
  freshDb();
  const names = tableNames(getDb());
  // 005 tables
  assert.ok(names.includes('personas'), 'personas (005) must still exist');
  assert.ok(names.includes('releases'), 'releases (005) must still exist');
  assert.ok(names.includes('release_metric_points'), 'release_metric_points (005) must still exist');
  // 007 tables
  assert.ok(names.includes('audience_demographics'), 'audience_demographics (007) must still exist');
  assert.ok(names.includes('audience_geo'), 'audience_geo (007) must still exist');
  assert.ok(names.includes('pitch_submissions'), 'pitch_submissions (007) must still exist');
  // 008 table
  assert.ok(names.includes('audience_sources'), 'audience_sources (008) must still exist');
  // 024 table
  assert.ok(names.includes('release_geo'), 'release_geo (024) must exist');
});
