'use strict';

// Migration 012 schema test: asserts scrape_runs.acknowledged_at exists after
// bootstrap(), is nullable (additive — legacy rows read as unacknowledged),
// and that the migration is recorded exactly once (idempotent by filename).
// Mirrors tests/v2-migration-007-schema.test.js conventions.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'v2-migration-012-'));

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

function columnInfo(db, table) {
  return db.prepare(`PRAGMA table_info(${table})`).all();
}

// ---------------------------------------------------------------------------
// Column existence + shape
// ---------------------------------------------------------------------------

test('012: scrape_runs has acknowledged_at after bootstrap', () => {
  freshDb();
  const cols = columnInfo(getDb(), 'scrape_runs');
  const col = cols.find((c) => c.name === 'acknowledged_at');
  assert.ok(col, 'scrape_runs should have column acknowledged_at');
  assert.equal(col.type, 'TEXT', 'acknowledged_at is TEXT (ISO timestamp)');
  assert.equal(col.notnull, 0, 'acknowledged_at is nullable (NULL = unacknowledged)');
  assert.equal(col.dflt_value, null, 'no default — pre-existing rows stay NULL');
});

test('012: new scrape_runs rows default to unacknowledged (NULL)', () => {
  freshDb();
  const db = getDb();
  db.prepare(`
    INSERT INTO scrape_runs (id, account_id, platform_key, base_platform, run_type, status, started_at, meta_json)
    VALUES ('run-012-a', NULL, 'tiktok', 'tiktok', 'dashboard', 'failed', '2026-06-10T10:00:00.000Z', '{}')
  `).run();
  const row = db.prepare('SELECT acknowledged_at FROM scrape_runs WHERE id = ?').get('run-012-a');
  assert.equal(row.acknowledged_at, null, 'fresh rows are unacknowledged');
});

// ---------------------------------------------------------------------------
// Migration idempotency (runs once, never re-applied)
// ---------------------------------------------------------------------------

test('012: migration recorded once; re-bootstrap on same file does not re-apply', () => {
  closeDatabase();
  _counter++;
  const dbFile = path.join(TEST_BASE, `reapply-${_counter}.sqlite`);
  bootstrap(dbFile);
  let rows = getDb().prepare('SELECT COUNT(*) n FROM schema_migrations WHERE name = ?')
    .get('012_scrape_runs_acknowledged.sql');
  assert.equal(rows.n, 1, 'migration recorded once on first boot');
  closeDatabase();
  bootstrap(dbFile); // re-open same DB file — ALTER TABLE must not run twice
  rows = getDb().prepare('SELECT COUNT(*) n FROM schema_migrations WHERE name = ?')
    .get('012_scrape_runs_acknowledged.sql');
  assert.equal(rows.n, 1, 're-bootstrap must NOT re-apply (idempotent at file level)');
});

// ---------------------------------------------------------------------------
// Prior migrations still applied (012 does not stomp earlier schema)
// ---------------------------------------------------------------------------

test('012: prior tables/columns still exist alongside acknowledged_at', () => {
  freshDb();
  const db = getDb();
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name);
  for (const t of ['scrape_runs', 'audience_demographics', 'pitch_submissions', 'audience_sources', 'stream_imports']) {
    assert.ok(tables.includes(t), `expected table ${t}`);
  }
  // 009's additive columns survive 012 (additive chain intact).
  const srcCols = columnInfo(db, 'audience_sources').map((c) => c.name);
  assert.ok(srcCols.includes('source_origin'), '009 column source_origin still present');
  const runCols = columnInfo(db, 'scrape_runs').map((c) => c.name);
  for (const c of ['id', 'account_id', 'platform_key', 'base_platform', 'run_type', 'status', 'started_at', 'finished_at', 'duration_ms', 'error_message', 'meta_json', 'acknowledged_at']) {
    assert.ok(runCols.includes(c), `scrape_runs should have column ${c}`);
  }
});
