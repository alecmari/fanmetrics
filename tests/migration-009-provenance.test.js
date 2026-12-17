'use strict';

// Migration 009 — provenance origins.
//
// Tests that:
//  1. Migration 009 applies cleanly on a POPULATED database that already has
//     audience_sources and stream_imports rows (built from pre-009 schema).
//  2. The two new columns exist and are nullable after migration.
//  3. Legacy rows (pre-009) read back NULL for source_origin — and the
//     application convention is to treat NULL as 'extension' for audience_sources
//     and as 'imported' for stream_imports.
//  4. upsertAudienceSource() accepts the new sourceOrigin param and writes it.
//  5. Omitting sourceOrigin (or passing null) leaves the column NULL (backward
//     compat: every existing call site is unchanged).
//  6. insertStreamImport() accepts the new sourceOrigin param and writes it.
//  7. Omitting sourceOrigin on insertStreamImport() leaves the column NULL.
//  8. Migration is recorded exactly once; re-running bootstrap on the same file
//     does not re-apply (idempotent).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'migration-009-'));

// Stub electron before any project require.
require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { applyPragmas } = require('../electron/v2/db/pragmas');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const { upsertAudienceSource } = require('../electron/v2/write-models/audience');
const { insertStreamImport } = require('../electron/v2/write-models/releases');

const SCHEMA_DIR = path.join(__dirname, '..', 'electron', 'v2', 'db', 'schema');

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

// ---------------------------------------------------------------------------
// Helper: build a pre-009 database from scratch using a raw DatabaseSync
// connection (bypassing bootstrap so the global singleton is not affected).
// Runs migrations 001-008, inserts rows, then returns the raw db handle.
// ---------------------------------------------------------------------------
function buildPre009Db(dbPath) {
  const db = new DatabaseSync(dbPath);
  applyPragmas(db);

  // Bootstrap the migrations tracking table.
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id         INTEGER PRIMARY KEY,
      name       TEXT    NOT NULL UNIQUE,
      applied_at TEXT    NOT NULL
    )
  `);

  const migrationFiles = fs.readdirSync(SCHEMA_DIR)
    .filter(f => f.endsWith('.sql') && f < '009')
    .sort();

  const recordApplied = db.prepare(
    'INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)'
  );

  for (const file of migrationFiles) {
    const sql = fs.readFileSync(path.join(SCHEMA_DIR, file), 'utf8');
    db.exec('BEGIN');
    db.exec(sql);
    recordApplied.run(file, new Date().toISOString());
    db.exec('COMMIT');
  }

  return db;
}

// ---------------------------------------------------------------------------
// Test 1: migration 009 applies cleanly on a POPULATED pre-009 database.
// This is the key regression: ALTER TABLE on a table that already has rows.
// ---------------------------------------------------------------------------
test('009: applies cleanly on a populated pre-009 database with existing rows', () => {
  const dbPath = path.join(TEST_BASE, `pre009-populated.sqlite`);
  const db = buildPre009Db(dbPath);

  // Verify audience_sources and stream_imports exist (from 008 and 005).
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r => r.name);
  assert.ok(tables.includes('audience_sources'), 'audience_sources must exist before 009');
  assert.ok(tables.includes('stream_imports'), 'stream_imports must exist before 009');

  // Insert legacy rows (no source_origin column yet).
  const now = new Date().toISOString();
  db.prepare('INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?,?,?,?)')
    .run('acc-legacy', 'Legacy Artist', now, now);

  db.prepare(`
    INSERT INTO audience_sources
      (account_id, platform_key, captured_at, source, percentage, payload_json)
    VALUES (?,?,?,?,?,?)
  `).run('acc-legacy', 'amazon', '2026-01-01', 'Library', 55, '{}');

  db.prepare(`
    INSERT INTO stream_imports
      (id, account_id, service, row_count, error_count, payload_json, created_at)
    VALUES (?,?,?,?,?,?,?)
  `).run('imp-legacy-1', 'acc-legacy', 'amazon', 10, 0, '{}', now);

  // Verify source_origin column does NOT exist before 009.
  const colsBefore = db.prepare('PRAGMA table_info(audience_sources)').all().map(c => c.name);
  assert.ok(!colsBefore.includes('source_origin'), 'source_origin must NOT exist before 009');

  // Now apply migration 009.
  const sql009 = fs.readFileSync(path.join(SCHEMA_DIR, '009_provenance_origins.sql'), 'utf8');
  db.exec('BEGIN');
  db.exec(sql009);
  db.prepare('INSERT INTO schema_migrations (name, applied_at) VALUES (?,?)')
    .run('009_provenance_origins.sql', new Date().toISOString());
  db.exec('COMMIT');

  // Columns must exist now.
  const colsAudienceSources = db.prepare('PRAGMA table_info(audience_sources)').all().map(c => c.name);
  const colsStreamImports = db.prepare('PRAGMA table_info(stream_imports)').all().map(c => c.name);
  assert.ok(colsAudienceSources.includes('source_origin'), 'audience_sources.source_origin must exist after 009');
  assert.ok(colsStreamImports.includes('source_origin'), 'stream_imports.source_origin must exist after 009');

  // Legacy rows that existed BEFORE 009 must read back NULL for source_origin.
  const legacyAudienceRow = db.prepare(
    'SELECT source_origin FROM audience_sources WHERE account_id = ?'
  ).get('acc-legacy');
  assert.ok(legacyAudienceRow, 'legacy audience_sources row must still exist');
  assert.equal(legacyAudienceRow.source_origin, null,
    'legacy audience_sources row: source_origin must be NULL (read as extension by app layer)');

  const legacyImportRow = db.prepare(
    'SELECT source_origin FROM stream_imports WHERE id = ?'
  ).get('imp-legacy-1');
  assert.ok(legacyImportRow, 'legacy stream_imports row must still exist');
  assert.equal(legacyImportRow.source_origin, null,
    'legacy stream_imports row: source_origin must be NULL (read as imported by app layer)');

  db.close();
});

// ---------------------------------------------------------------------------
// Test 2: after bootstrap (all migrations including 009), columns exist and
// are nullable.
// ---------------------------------------------------------------------------
test('009: audience_sources.source_origin column is nullable after full bootstrap', () => {
  freshDb();
  const db = getDb();
  const colInfo = db.prepare('PRAGMA table_info(audience_sources)').all();
  const col = colInfo.find(c => c.name === 'source_origin');
  assert.ok(col, 'source_origin column must exist on audience_sources');
  // SQLite PRAGMA: notnull=0 means nullable.
  assert.equal(col.notnull, 0, 'source_origin must be nullable (notnull=0)');
  assert.equal(col.dflt_value, null, 'source_origin must have no DEFAULT (NULL default)');
});

test('009: stream_imports.source_origin column is nullable after full bootstrap', () => {
  freshDb();
  const db = getDb();
  const colInfo = db.prepare('PRAGMA table_info(stream_imports)').all();
  const col = colInfo.find(c => c.name === 'source_origin');
  assert.ok(col, 'source_origin column must exist on stream_imports');
  assert.equal(col.notnull, 0, 'source_origin must be nullable (notnull=0)');
  assert.equal(col.dflt_value, null, 'source_origin must have no DEFAULT (NULL default)');
});

// ---------------------------------------------------------------------------
// Test 3: upsertAudienceSource writes sourceOrigin when provided.
// ---------------------------------------------------------------------------
test('009: upsertAudienceSource writes sourceOrigin when provided', () => {
  freshDb();
  upsertAccount({ id: 'acc-src-api', name: 'API Artist' });

  upsertAudienceSource({
    accountId: 'acc-src-api',
    platformKey: 'spotify',
    capturedAt: '2026-06-01',
    source: 'Playlist',
    percentage: 42,
    sourceOrigin: 'api',
  });

  const row = getDb().prepare(
    'SELECT source_origin FROM audience_sources WHERE account_id=? AND source=?'
  ).get('acc-src-api', 'Playlist');
  assert.ok(row, 'audience_sources row must exist');
  assert.equal(row.source_origin, 'api', 'source_origin must be "api"');
});

test('009: upsertAudienceSource writes sourceOrigin passive', () => {
  freshDb();
  upsertAccount({ id: 'acc-src-passive', name: 'Passive Artist' });

  upsertAudienceSource({
    accountId: 'acc-src-passive',
    platformKey: 'amazon',
    capturedAt: '2026-06-01',
    source: 'Library',
    percentage: 60,
    sourceOrigin: 'passive',
  });

  const row = getDb().prepare(
    'SELECT source_origin FROM audience_sources WHERE account_id=? AND source=?'
  ).get('acc-src-passive', 'Library');
  assert.ok(row, 'audience_sources row must exist');
  assert.equal(row.source_origin, 'passive', 'source_origin must be "passive"');
});

// ---------------------------------------------------------------------------
// Test 4: omitting sourceOrigin (or passing null) leaves the column NULL.
//         This is the backward-compat test: every existing call site unchanged.
// ---------------------------------------------------------------------------
test('009: upsertAudienceSource without sourceOrigin leaves column NULL (backward compat)', () => {
  freshDb();
  upsertAccount({ id: 'acc-src-compat', name: 'Compat Artist' });

  // Call WITHOUT sourceOrigin — mirrors every pre-009 call site.
  upsertAudienceSource({
    accountId: 'acc-src-compat',
    platformKey: 'apple',
    capturedAt: '2026-06-01',
    source: 'Browse',
    percentage: 30,
    // sourceOrigin intentionally omitted
  });

  const row = getDb().prepare(
    'SELECT source_origin FROM audience_sources WHERE account_id=? AND source=?'
  ).get('acc-src-compat', 'Browse');
  assert.ok(row, 'audience_sources row must exist');
  assert.equal(row.source_origin, null,
    'omitting sourceOrigin must leave column NULL (read as extension by app layer)');
});

test('009: upsertAudienceSource with sourceOrigin=null leaves column NULL', () => {
  freshDb();
  upsertAccount({ id: 'acc-src-null', name: 'Null Artist' });

  upsertAudienceSource({
    accountId: 'acc-src-null',
    platformKey: 'pandora',
    capturedAt: '2026-06-01',
    source: 'Station',
    percentage: 20,
    sourceOrigin: null,
  });

  const row = getDb().prepare(
    'SELECT source_origin FROM audience_sources WHERE account_id=? AND source=?'
  ).get('acc-src-null', 'Station');
  assert.ok(row, 'audience_sources row must exist');
  assert.equal(row.source_origin, null, 'explicit null sourceOrigin must store NULL');
});

// ---------------------------------------------------------------------------
// Test 5: insertStreamImport writes sourceOrigin when provided.
// ---------------------------------------------------------------------------
test('009: insertStreamImport writes sourceOrigin when provided', () => {
  freshDb();
  upsertAccount({ id: 'acc-imp-api', name: 'API Import Artist' });

  const result = insertStreamImport({
    accountId: 'acc-imp-api',
    service: 'youtube',
    rowCount: 50,
    sourceOrigin: 'api',
  });
  assert.ok(result && result.ok, 'insertStreamImport must return ok');

  const row = getDb().prepare(
    'SELECT source_origin FROM stream_imports WHERE id=?'
  ).get(result.id);
  assert.ok(row, 'stream_imports row must exist');
  assert.equal(row.source_origin, 'api', 'source_origin must be "api"');
});

test('009: insertStreamImport without sourceOrigin leaves column NULL (backward compat)', () => {
  freshDb();
  upsertAccount({ id: 'acc-imp-compat', name: 'Compat Import Artist' });

  // Call WITHOUT sourceOrigin — mirrors every pre-009 call site.
  const result = insertStreamImport({
    accountId: 'acc-imp-compat',
    service: 'spotify',
    rowCount: 100,
    // sourceOrigin intentionally omitted
  });
  assert.ok(result && result.ok, 'insertStreamImport must return ok');

  const row = getDb().prepare(
    'SELECT source_origin FROM stream_imports WHERE id=?'
  ).get(result.id);
  assert.ok(row, 'stream_imports row must exist');
  assert.equal(row.source_origin, null,
    'omitting sourceOrigin must leave column NULL (read as imported by app layer)');
});

// ---------------------------------------------------------------------------
// Test 6: legacy NULL convention is documented.
//         NULL in audience_sources.source_origin = read as 'extension'.
//         NULL in stream_imports.source_origin   = read as 'imported'.
//         (Application-layer convention; no DB DEFAULT needed.)
// ---------------------------------------------------------------------------
test('009: NULL source_origin convention — audience_sources NULL reads as extension', () => {
  freshDb();
  upsertAccount({ id: 'acc-conv-1', name: 'Convention Artist' });

  // Insert with no sourceOrigin (NULL in DB).
  upsertAudienceSource({
    accountId: 'acc-conv-1',
    platformKey: 'spotify',
    capturedAt: '2026-06-01',
    source: 'Playlist',
    percentage: 55,
  });

  const row = getDb().prepare(
    'SELECT source_origin FROM audience_sources WHERE account_id=?'
  ).get('acc-conv-1');
  assert.equal(row.source_origin, null, 'stored value is NULL');
  // Application convention: IFNULL(source_origin, 'extension').
  const conventionValue = row.source_origin ?? 'extension';
  assert.equal(conventionValue, 'extension',
    'NULL source_origin on audience_sources reads as extension (application-layer convention)');
});

test('009: NULL source_origin convention — stream_imports NULL reads as imported', () => {
  freshDb();
  upsertAccount({ id: 'acc-conv-2', name: 'Convention Import Artist' });

  const result = insertStreamImport({
    accountId: 'acc-conv-2',
    service: 'amazon',
    rowCount: 20,
    // sourceOrigin not set → NULL
  });

  const row = getDb().prepare(
    'SELECT source_origin FROM stream_imports WHERE id=?'
  ).get(result.id);
  assert.equal(row.source_origin, null, 'stored value is NULL');
  // Application convention: IFNULL(source_origin, 'imported').
  const conventionValue = row.source_origin ?? 'imported';
  assert.equal(conventionValue, 'imported',
    'NULL source_origin on stream_imports reads as imported (application-layer convention)');
});

// ---------------------------------------------------------------------------
// Test 7: migration is recorded exactly once — idempotent re-bootstrap.
// ---------------------------------------------------------------------------
test('009: migration recorded once; re-bootstrap on same file does not re-apply', () => {
  closeDatabase();
  _counter++;
  const dbFile = path.join(TEST_BASE, `reapply-${_counter}.sqlite`);
  bootstrap(dbFile);
  let rows = getDb().prepare(
    'SELECT COUNT(*) n FROM schema_migrations WHERE name = ?'
  ).get('009_provenance_origins.sql');
  assert.equal(rows.n, 1, 'migration recorded once on first boot');
  closeDatabase();
  bootstrap(dbFile); // re-open same DB file
  rows = getDb().prepare(
    'SELECT COUNT(*) n FROM schema_migrations WHERE name = ?'
  ).get('009_provenance_origins.sql');
  assert.equal(rows.n, 1, 're-bootstrap must NOT re-apply (idempotent)');
});

// ---------------------------------------------------------------------------
// Test 8: prior migrations (001-008) still applied alongside 009.
// ---------------------------------------------------------------------------
test('009: all prior migration tables still exist alongside 009 columns', () => {
  freshDb();
  const names = getDb().prepare(
    "SELECT name FROM sqlite_master WHERE type='table'"
  ).all().map(r => r.name);
  for (const t of [
    'accounts', 'personas', 'releases', 'release_metric_points', 'release_tracks',
    'stream_imports', 'milestones', 'export_history',
    'audience_demographics', 'audience_geo', 'pitch_submissions', 'audience_sources',
  ]) {
    assert.ok(names.includes(t), `expected table ${t} to exist`);
  }
});

// ---------------------------------------------------------------------------
// Test 9: upsert update-path also persists sourceOrigin (ON CONFLICT DO UPDATE).
// ---------------------------------------------------------------------------
test('009: upsertAudienceSource ON CONFLICT path updates source_origin', () => {
  freshDb();
  upsertAccount({ id: 'acc-upsert-1', name: 'Upsert Artist' });

  // First insert without sourceOrigin.
  upsertAudienceSource({
    accountId: 'acc-upsert-1',
    platformKey: 'spotify',
    capturedAt: '2026-06-01',
    source: 'Radio',
    percentage: 15,
  });

  let row = getDb().prepare(
    'SELECT source_origin FROM audience_sources WHERE account_id=? AND source=?'
  ).get('acc-upsert-1', 'Radio');
  assert.equal(row.source_origin, null, 'initial insert without sourceOrigin is NULL');

  // Second upsert (same identity key) WITH sourceOrigin — must update the column.
  upsertAudienceSource({
    accountId: 'acc-upsert-1',
    platformKey: 'spotify',
    capturedAt: '2026-06-01',
    source: 'Radio',
    percentage: 18,
    sourceOrigin: 'api',
  });

  row = getDb().prepare(
    'SELECT source_origin, percentage FROM audience_sources WHERE account_id=? AND source=?'
  ).get('acc-upsert-1', 'Radio');
  assert.equal(row.source_origin, 'api', 'ON CONFLICT path must update source_origin');
  assert.equal(row.percentage, 18, 'ON CONFLICT path must also update percentage');

  // Count: still only ONE row (true upsert, no dup).
  const count = getDb().prepare(
    'SELECT COUNT(*) n FROM audience_sources WHERE account_id=?'
  ).get('acc-upsert-1').n;
  assert.equal(count, 1, 'upsert must not duplicate the row');
});
