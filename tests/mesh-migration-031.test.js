'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'mesh-migration-031-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { runMigrations } = require('../electron/v2/db/migrate');
const { applyPragmas } = require('../electron/v2/db/pragmas');
// These three lists used to be imported from electron/mesh/allowlist.js, which
// FU-SY-4 deleted with the legacy device-mesh engine. The 031/032/033 SCHEMA
// survives untouched (owner rulings SD-61/SD-53 forbid any destructive DB step),
// so the lists are inlined verbatim here. Pinning them as literals is strictly
// stronger than the old import: the test now asserts the columns the shipped
// migration actually creates instead of re-deriving them from the same constant
// the (now-deleted) engine used.
const ATTRIBUTED_TABLES = [
  'pitch_submissions', 'personas', 'releases', 'release_tracks', 'goals',
  'pitch_status_events',
];
const MUTABLE_CLOCK_TABLES = [
  'pitch_submissions', 'personas', 'releases', 'release_tracks', 'goals', 'posts',
  'amazon_album_pitches', 'pitch_song_stats', 'pitch_artist_stats',
  'post_release_links',
];
const SYNC_WATERMARK_TABLES = [
  'daily_snapshots', 'post_metric_points', 'release_metric_points',
  'audience_demographics', 'audience_geo', 'audience_sources', 'release_insights',
  'release_sources', 'release_geo', 'pitch_band_stats', 'pitch_status_events',
  'stream_imports', 'milestones', 'pitch_submissions', 'personas', 'releases',
  'release_tracks', 'goals', 'posts', 'amazon_album_pitches', 'pitch_song_stats',
  'pitch_artist_stats', 'post_release_links', 'deleted_releases',
];

const SCHEMA_DIR = path.join(__dirname, '..', 'electron', 'v2', 'db', 'schema');

let counter = 0;

function freshDb() {
  closeDatabase();
  counter++;
  return bootstrap(path.join(TEST_BASE, `mesh-${counter}.sqlite`));
}

function tableColumns(db, tableName) {
  return db.prepare(`PRAGMA table_info(${tableName})`).all().map((row) => row.name);
}

function assertHasColumns(db, tableName, expectedColumns) {
  const cols = tableColumns(db, tableName);
  for (const column of expectedColumns) {
    assert.ok(cols.includes(column), `${tableName} should include ${column}`);
  }
}

function migrationCount(db, name) {
  return db.prepare('SELECT COUNT(*) AS n FROM schema_migrations WHERE name = ?').get(name).n;
}

function applyMigrationsBefore031(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      applied_at TEXT NOT NULL
    )
  `);
  const record = db.prepare('INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)');
  const files = fs.readdirSync(SCHEMA_DIR)
    .filter((file) => file.endsWith('.sql') && Number(file.slice(0, 3)) < 31)
    .sort();

  for (const file of files) {
    const sql = fs.readFileSync(path.join(SCHEMA_DIR, file), 'utf8');
    db.exec('BEGIN');
    try {
      db.exec(sql);
      record.run(file, new Date().toISOString());
      db.exec('COMMIT');
    } catch (err) {
      try { db.exec('ROLLBACK'); } catch (_) {}
      throw err;
    }
  }
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

test('031-033 mesh migrations apply and record once on a fresh DB', () => {
  freshDb();
  const db = getDb();

  assert.equal(migrationCount(db, '031_mesh_provenance.sql'), 1);
  assert.equal(migrationCount(db, '032_mesh_meta.sql'), 1);
  assert.equal(migrationCount(db, '033_mesh_tombstones.sql'), 1);

  assert.doesNotThrow(() => runMigrations(db), 'ledger-level re-run should be a no-op');
  assert.equal(migrationCount(db, '031_mesh_provenance.sql'), 1);
  assert.equal(migrationCount(db, '032_mesh_meta.sql'), 1);
  assert.equal(migrationCount(db, '033_mesh_tombstones.sql'), 1);
});

test('031 adds attribution, arbitration, and watermark columns to the expected tables', () => {
  freshDb();
  const db = getDb();

  for (const table of ATTRIBUTED_TABLES) {
    assertHasColumns(db, table, ['origin_peer_id']);
  }
  for (const table of MUTABLE_CLOCK_TABLES) {
    assertHasColumns(db, table, ['sync_updated_at']);
  }
  for (const table of SYNC_WATERMARK_TABLES) {
    assertHasColumns(db, table, ['sync_synced_at']);
  }
  assertHasColumns(db, 'deleted_releases', ['lww_clock']);

  assert.ok(!tableColumns(db, 'comments').includes('origin_peer_id'), 'comments stays local-only');
  assert.ok(!tableColumns(db, 'comments').includes('sync_synced_at'), 'comments has no mesh watermark');
  assert.ok(!tableColumns(db, 'account_platforms').includes('origin_peer_id'), 'account_platforms provenance stays in accounts.json layer');
  assert.ok(!tableColumns(db, 'account_platforms').includes('sync_updated_at'), 'account_platforms sqlite mirror has no mesh arbitration clock');
});

test('032-033 create local mesh metadata and tombstone tables', () => {
  freshDb();
  const db = getDb();
  const names = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((row) => row.name);
  for (const table of [
    'mesh_org',
    'sync_local_identity',
    'sync_peers',
    'sync_watermarks',
    'sync_applied_blobs',
    'sync_connection_freshness',
    'sync_deferred_ops',
    'sync_oplog',
    'sync_tombstones',
  ]) {
    assert.ok(names.includes(table), `${table} should exist`);
  }
});

test('031 direct SQL re-exec throws duplicate column while ledger re-run is safe', () => {
  freshDb();
  const db = getDb();
  assert.doesNotThrow(() => runMigrations(db));

  const sql = fs.readFileSync(path.join(SCHEMA_DIR, '031_mesh_provenance.sql'), 'utf8');
  assert.throws(
    () => db.exec(sql),
    /duplicate column/i,
    'raw migration re-exec should document the bare-ALTER house pattern'
  );
});

test('partial mesh column without a ledger record fails loudly', () => {
  const dbPath = path.join(TEST_BASE, `partial-${++counter}.sqlite`);
  const db = new DatabaseSync(dbPath);
  applyPragmas(db);
  try {
    applyMigrationsBefore031(db);
    db.exec('ALTER TABLE pitch_submissions ADD COLUMN origin_peer_id TEXT');
    assert.throws(
      () => runMigrations(db),
      /duplicate column/i,
      'a half-applied unrecorded mesh migration must not silently self-heal'
    );
  } finally {
    db.close();
  }
});

test('mesh migrations preserve foreign-key health and pitch-event logical uniqueness', () => {
  freshDb();
  const db = getDb();
  const fkRows = db.prepare('PRAGMA foreign_key_check').all();
  assert.deepEqual(fkRows, []);

  const indexes = db.prepare('PRAGMA index_list(pitch_status_events)').all();
  const logical = indexes.find((row) => row.name === 'idx_pitch_status_events_logical_unique');
  assert.ok(logical, 'pitch_status_events logical unique index should exist');
  assert.equal(logical.unique, 1, 'pitch event logical index should be unique');
});
