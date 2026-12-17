'use strict';

// ---------------------------------------------------------------------------
// Local migration 044 (sync_pull_cursor + sync_local_receipts +
// sync_pull_quarantine) — Stage 2.13's schema half.
//
// What is proven here:
//   1. the 044 SLOT is claimed exactly once, by this file, and 043 still
//      claims 043 (the reservation in STAGE-2.11-OUTBOX-CONTRACT-v1.md §0 is a
//      coordination device — this is the evidence);
//   2. the real migrate.js runner PICKS IT UP on a fresh database and FORWARD
//      from a 043 database;
//   3. the three tables have the shapes the transport depends on, including
//      the constraints that make D1 impossible to express (an INTEGER cursor
//      with no timestamp any pull decision reads);
//   4. re-applying the whole chain is clean and records nothing twice.
// ---------------------------------------------------------------------------

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const { runMigrations, _extractDeclaredTables } = require('../electron/v2/db/migrate');
const { applyPragmas } = require('../electron/v2/db/pragmas');

const SCHEMA_DIR = path.join(__dirname, '..', 'electron', 'v2', 'db', 'schema');
const MIGRATION_044 = '044_sync_pull.sql';
const MIGRATION_044_PATH = path.join(SCHEMA_DIR, MIGRATION_044);
const MIGRATION_044_SQL = fs.readFileSync(MIGRATION_044_PATH, 'utf8');

const TABLES = ['sync_pull_cursor', 'sync_local_receipts', 'sync_pull_quarantine'];

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'local-migration-044-'));
let dbCounter = 0;

function newDbPath() {
  dbCounter += 1;
  return path.join(TEST_BASE, `m044-${dbCounter}.sqlite`);
}

/** A fresh DB migrated through the REAL migrate.js path. */
function freshDb() {
  const db = new DatabaseSync(newDbPath());
  applyPragmas(db);
  runMigrations(db);
  return db;
}

/** A DB with every migration BUT 044 applied, 044 still pending. */
function dbAt043() {
  const db = new DatabaseSync(newDbPath());
  applyPragmas(db);
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, applied_at TEXT NOT NULL
    )
  `);
  const record = db.prepare('INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)');
  const files = fs.readdirSync(SCHEMA_DIR).filter((f) => f.endsWith('.sql')).sort()
    .filter((f) => f !== MIGRATION_044);
  for (const file of files) {
    db.exec('BEGIN');
    db.exec(fs.readFileSync(path.join(SCHEMA_DIR, file), 'utf8'));
    record.run(file, '2026-08-04T00:00:00.000Z');
    db.exec('COMMIT');
  }
  return db;
}

function tableNames(db) {
  return new Set(
    db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((row) => row.name),
  );
}

function columnsOf(db, table) {
  return db.prepare(`PRAGMA table_info(${table})`).all();
}

function columnNames(db, table) {
  return columnsOf(db, table).map((column) => column.name);
}

function indexNames(db, table) {
  return db.prepare(
    "SELECT name FROM sqlite_master WHERE type='index' AND tbl_name = ? AND name IS NOT NULL",
  ).all(table).map((row) => row.name);
}

// ===========================================================================
// 1. The slot and the runner
// ===========================================================================

test('044 is present on disk and exactly one file claims the 044 slot', () => {
  const files = fs.readdirSync(SCHEMA_DIR).filter((f) => f.endsWith('.sql')).sort();
  const claimants = files.filter((f) => Number(f.slice(0, 3)) === 44);
  assert.deepEqual(claimants, [MIGRATION_044], 'exactly one migration file claims the 044 slot');
  // The 043 reservation is untouched: this unit added a file, it did not
  // renumber the push half underneath it.
  const claimants043 = files.filter((f) => Number(f.slice(0, 3)) === 43);
  assert.deepEqual(claimants043, ['043_sync_outbox.sql']);
});

test('the migration runner picks 044 up on a FRESH database', () => {
  const db = freshDb();
  assert.equal(
    db.prepare('SELECT COUNT(*) AS n FROM schema_migrations WHERE name = ?').get(MIGRATION_044).n,
    1,
    '044 is recorded in the ledger by the real runner',
  );
  const names = tableNames(db);
  for (const table of TABLES) {
    assert.ok(names.has(table), `${table} should exist after 044`);
  }
  db.close();
});

test('044 applies FORWARD from a 043 database and adds exactly its three tables', () => {
  const db = dbAt043();
  assert.equal(
    db.prepare('SELECT COUNT(*) AS n FROM schema_migrations WHERE name = ?').get(MIGRATION_044).n,
    0,
    '044 must still be pending at this point',
  );
  const before = tableNames(db);
  for (const table of TABLES) {
    assert.ok(!before.has(table), `${table} must not exist before 044`);
  }
  assert.ok(before.has('sync_outbox'), '043 is already applied');

  runMigrations(db);

  const added = [...tableNames(db)].filter((name) => !before.has(name)).sort();
  assert.deepEqual(
    added,
    ['sync_local_receipts', 'sync_pull_cursor', 'sync_pull_quarantine'],
    '044 adds exactly the three device-local bookkeeping tables and nothing else',
  );
  db.close();
});

test('the runner post-apply table validation NOW covers 044 — and 043 the same way', () => {
  // PIN INVERTED (W2). This test used to record an honest NEGATIVE result: the
  // runner's post-apply "did the table materialize" assertion was a no-op for
  // 044, because `_extractDeclaredTables` matched `CREATE TABLE` only at a
  // statement boundary and its `\s*` could not step over the SQL line comment
  // this tree puts directly above every CREATE. That was a parser defect, not
  // a property worth preserving: 038, 041, 043, 044 and — far more seriously —
  // the 037/049/050 table REBUILDS all declared nothing, while 049's and 050's
  // own headers asserted the assertion covered them.
  //
  // _extractDeclaredTables now strips SQL comments before matching, so the
  // guard actually runs. The compensating control below is kept anyway: it
  // proves materialization directly, independent of the runner's own assertion.
  assert.deepEqual(
    _extractDeclaredTables(MIGRATION_044_SQL),
    ['sync_pull_cursor', 'sync_local_receipts', 'sync_pull_quarantine'],
    'the parser now sees every table 044 declares',
  );
  assert.deepEqual(
    _extractDeclaredTables(fs.readFileSync(path.join(SCHEMA_DIR, '043_sync_outbox.sql'), 'utf8')),
    ['sync_outbox', 'sync_outbox_watermark'],
    'and 043 too — this is the house shape, now actually covered',
  );

  // THE COMPENSATING CONTROL: the tables are proven to materialize through the
  // REAL runner, directly, rather than through the runner's own assertion.
  const db = freshDb();
  for (const table of TABLES) {
    assert.ok(
      db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name = ?").get(table),
      `${table} materialized under runMigrations`,
    );
  }
  db.close();
});

test('re-applying the full chain is clean: 044 is skipped, its rows survive', () => {
  const db = freshDb();
  db.prepare(
    'INSERT INTO sync_pull_cursor (org_key, last_seen_rev, updated_at) VALUES (?, ?, ?)',
  ).run('org-1', 12, '2026-08-04T00:00:00Z');
  db.prepare(
    'INSERT INTO sync_local_receipts (op_id, org_key, server_rev, row_id, acked_at) VALUES (?, ?, ?, ?, ?)',
  ).run('outop1:aaa', 'org-1', 12, 'row-1', '2026-08-04T00:00:00Z');

  const ledgerBefore = db.prepare('SELECT COUNT(*) AS n FROM schema_migrations').get().n;
  runMigrations(db);           // second pass — must be a no-op
  runMigrations(db);           // and a third, for good measure

  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM schema_migrations').get().n, ledgerBefore);
  assert.equal(db.prepare('SELECT last_seen_rev AS r FROM sync_pull_cursor WHERE org_key = ?').get('org-1').r, 12);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sync_local_receipts').get().n, 1);
  db.close();
});

test('044 uses IF NOT EXISTS on every CREATE and declares no transaction control', () => {
  // House style (001-043): the runner owns BEGIN/COMMIT, and re-running the
  // file's SQL directly must never throw.
  // Scanned over the STATEMENTS, not the prose: the header legitimately names
  // the runner's own BEGIN/COMMIT while explaining why this file has none.
  const statements = MIGRATION_044_SQL.split('\n').filter((line) => !/^\s*--/.test(line)).join('\n');
  const creates = statements.match(/CREATE\s+(?:UNIQUE\s+)?(?:TABLE|INDEX)/gi) || [];
  const guarded = statements.match(/CREATE\s+(?:UNIQUE\s+)?(?:TABLE|INDEX)\s+IF\s+NOT\s+EXISTS/gi) || [];
  assert.ok(creates.length >= 5, 'three tables plus their indexes');
  assert.equal(guarded.length, creates.length, 'every CREATE carries IF NOT EXISTS');
  assert.ok(!/\bBEGIN\b|\bCOMMIT\b|\bROLLBACK\b/i.test(statements), 'no transaction control in the file');

  const db = freshDb();
  db.exec(MIGRATION_044_SQL);  // direct re-apply is a no-op, not an error
  db.close();
});

// ===========================================================================
// 2. Shapes the transport depends on
// ===========================================================================

test('sync_pull_cursor is an INTEGER, server-assigned cursor — D1 is not expressible', () => {
  const db = freshDb();
  const columns = columnsOf(db, 'sync_pull_cursor');
  const byName = new Map(columns.map((column) => [column.name, column]));

  assert.deepEqual([...byName.keys()], ['org_key', 'last_seen_rev', 'updated_at']);
  assert.equal(byName.get('org_key').pk, 1, 'org_key is the primary key');
  assert.equal(byName.get('org_key').notnull, 1);
  assert.equal(byName.get('last_seen_rev').type, 'INTEGER',
    'an INTEGER column cannot silently hold an ISO instant — the D1 defect is a wall-clock cursor');
  assert.equal(byName.get('last_seen_rev').notnull, 1);
  assert.equal(byName.get('last_seen_rev').dflt_value, '0');

  // No singleton is seeded: the set of orgs is unknown at migration time, and a
  // missing row must read as "never pulled".
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sync_pull_cursor').get().n, 0);

  // D3: no column anywhere in 044 is named bare `rev`.
  for (const table of TABLES) {
    assert.ok(!columnNames(db, table).includes('rev'), `${table} must not carry a column named rev`);
  }
  db.close();
});

test('sync_pull_cursor refuses an empty org key and a negative revision', () => {
  const db = freshDb();
  assert.throws(
    () => db.prepare('INSERT INTO sync_pull_cursor (org_key, last_seen_rev) VALUES (?, ?)').run('', 1),
    /CHECK constraint failed/,
  );
  assert.throws(
    () => db.prepare('INSERT INTO sync_pull_cursor (org_key, last_seen_rev) VALUES (?, ?)').run('org-1', -1),
    /CHECK constraint failed/,
  );
  db.close();
});

test('sync_local_receipts is keyed by op_id and indexed for the echo probe', () => {
  const db = freshDb();
  assert.deepEqual(
    columnNames(db, 'sync_local_receipts'),
    ['op_id', 'org_key', 'server_rev', 'row_id', 'acked_at'],
    '§2.5 item 3 names (op_id, server_rev, acked_at); org_key scopes it and row_id carries the stamp target',
  );
  const byName = new Map(columnsOf(db, 'sync_local_receipts').map((c) => [c.name, c]));
  assert.equal(byName.get('op_id').pk, 1);
  assert.equal(byName.get('acked_at').notnull, 1);
  assert.equal(byName.get('server_rev').notnull, 0, 'a nullable revision keeps an ack honest when none was reported');

  assert.ok(
    indexNames(db, 'sync_local_receipts').includes('idx_sync_local_receipts_org_rev'),
    'the (org_key, server_rev) echo-suppression probe is index-covered',
  );

  // op_id is the idempotency key: a second insert for the same operation is
  // refused (the module uses INSERT OR IGNORE on exactly this constraint).
  const insert = db.prepare(
    'INSERT INTO sync_local_receipts (op_id, org_key, server_rev, row_id, acked_at) VALUES (?, ?, ?, ?, ?)',
  );
  insert.run('outop1:aaa', 'org-1', 1, 'row-1', '2026-08-04T00:00:00Z');
  assert.throws(() => insert.run('outop1:aaa', 'org-1', 2, 'row-1', '2026-08-04T00:00:01Z'),
    /UNIQUE constraint failed/);
  db.close();
});

test('sync_pull_quarantine carries an IPC-ready, self-explaining refusal row', () => {
  const db = freshDb();
  assert.deepEqual(
    columnNames(db, 'sync_pull_quarantine'),
    ['id', 'org_key', 'server_rev', 'reason_code', 'reason_detail', 'payload_json', 'quarantined_at'],
    'what arrived, why it was refused, where in the revision stream, and when — no second lookup needed',
  );
  const byName = new Map(columnsOf(db, 'sync_pull_quarantine').map((c) => [c.name, c]));
  assert.equal(byName.get('reason_code').notnull, 1, 'a refusal without a typed reason is not honest');
  assert.equal(byName.get('payload_json').notnull, 1, 'the refused row itself is always preserved');
  assert.equal(byName.get('quarantined_at').notnull, 1);
  assert.equal(byName.get('server_rev').notnull, 0, '"the row carried no usable revision" is itself a reason');

  const indexes = indexNames(db, 'sync_pull_quarantine');
  assert.ok(indexes.includes('idx_sync_pull_quarantine_org_at'));
  assert.ok(indexes.includes('idx_sync_pull_quarantine_org_rev'));

  assert.throws(
    () => db.prepare(
      'INSERT INTO sync_pull_quarantine (org_key, reason_code, payload_json, quarantined_at) VALUES (?, ?, ?, ?)',
    ).run('org-1', '', '{}', '2026-08-04T00:00:00Z'),
    /CHECK constraint failed/,
    'an empty reason code is refused',
  );
  db.close();
});

test('044 creates no cloud mirror and no second observations table', () => {
  // The pull lands rows in `observations` through the write model's cloud seam
  // and NOWHERE else. A mirror table here would be a second evidence store.
  const sql = MIGRATION_044_SQL;
  assert.ok(!/CREATE\s+TABLE[^;]*\bobservations\b/i.test(sql), '044 must not create an observations mirror');
  assert.ok(!/\bINSERT\s+INTO\s+observations\b/i.test(sql), '044 writes no observation row');
  assert.ok(!/CREATE\s+TRIGGER/i.test(sql), '044 installs no trigger');
  assert.ok(!/\bDROP\b/i.test(sql), '044 drops nothing — it is additive only');
});
