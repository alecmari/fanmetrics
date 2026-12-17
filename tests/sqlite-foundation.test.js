'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

// ---------------------------------------------------------------------------
// Stub electron before any DB imports — connection.js only requires it as a
// fallback when no explicit dbPath is passed, but stake it out proactively
// to match the project test pattern and avoid surprises.
// ---------------------------------------------------------------------------

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'sqlite-foundation-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: {
    app: { getPath: () => TEST_BASE },
  },
};

const { bootstrap, getDb, closeDatabase, withTransaction } =
  require('../electron/v2/db/index');
const { runMigrations } = require('../electron/v2/db/migrate');
const { jsonStringify, jsonParse } = require('../electron/v2/db/helpers/json');
const { nowIso, toIso, toDateKey } = require('../electron/v2/db/helpers/timestamps');

// ---------------------------------------------------------------------------
// Per-test DB helpers — each test that needs a DB gets an isolated file.
// ---------------------------------------------------------------------------

let _counter = 0;

function freshDb() {
  closeDatabase();
  _counter++;
  const dbPath = path.join(TEST_BASE, `test-${_counter}.sqlite`);
  return bootstrap(dbPath);
}

// ---------------------------------------------------------------------------
// Bootstrap
// ---------------------------------------------------------------------------

test('DB bootstraps into a temp location and creates the sqlite file', () => {
  closeDatabase();
  _counter++;
  const dbPath = path.join(TEST_BASE, `boot-${_counter}.sqlite`);
  bootstrap(dbPath);
  assert.ok(fs.existsSync(dbPath), 'sqlite file should exist after bootstrap');
  closeDatabase();
});

test('migration runner creates schema_migrations table', () => {
  freshDb();
  const db = getDb();
  const row = db.prepare(
    "SELECT name FROM sqlite_master WHERE type='table' AND name='schema_migrations'"
  ).get();
  assert.ok(row, 'schema_migrations table should exist');
  closeDatabase();
});

test('migration runner records 001_init.sql in schema_migrations', () => {
  freshDb();
  const db = getDb();
  const rows = db.prepare('SELECT name FROM schema_migrations ORDER BY id').all();
  assert.ok(rows.length >= 1, 'at least one migration should be recorded');
  assert.ok(
    rows.some(r => r.name === '001_init.sql'),
    '001_init.sql should appear in schema_migrations'
  );
  closeDatabase();
});

// ---------------------------------------------------------------------------
// Required tables
// ---------------------------------------------------------------------------

const REQUIRED_TABLES = [
  'organizations',
  'accounts',
  'account_platforms',
  'scrape_runs',
  'raw_scrape_results',
  'daily_snapshots',
  'posts',
  'post_metric_points',
  'comments',
];

for (const tableName of REQUIRED_TABLES) {
  test(`table exists after migration: ${tableName}`, () => {
    freshDb();
    const db = getDb();
    const row = db.prepare(
      'SELECT name FROM sqlite_master WHERE type=? AND name=?'
    ).get('table', tableName);
    assert.ok(row, `table ${tableName} should exist`);
    closeDatabase();
  });
}

// ---------------------------------------------------------------------------
// Idempotency
// ---------------------------------------------------------------------------

test('rerunning migrations is safe and idempotent', () => {
  freshDb();
  const db = getDb();
  assert.doesNotThrow(
    () => runMigrations(db),
    'second migration run should not throw'
  );
  const rows = db.prepare('SELECT name FROM schema_migrations').all();
  const names = rows.map(r => r.name);
  assert.equal(new Set(names).size, names.length, 'no duplicate migration records');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// Unique constraints
// ---------------------------------------------------------------------------

test('accounts: duplicate id is rejected', () => {
  freshDb();
  const db = getDb();
  const now = new Date().toISOString();
  db.prepare(
    'INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)'
  ).run('acc-1', 'Test', now, now);
  assert.throws(
    () => db.prepare(
      'INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)'
    ).run('acc-1', 'Dupe', now, now),
    /unique|constraint/i,
    'duplicate account id should throw'
  );
  closeDatabase();
});

test('account_platforms: duplicate (account_id, platform_key) is rejected', () => {
  freshDb();
  const db = getDb();
  const now = new Date().toISOString();
  db.prepare(
    'INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)'
  ).run('acc-ap', 'AP Test', now, now);
  db.prepare(
    'INSERT INTO account_platforms (account_id, platform_key, base_platform, created_at, updated_at) VALUES (?, ?, ?, ?, ?)'
  ).run('acc-ap', 'instagram', 'instagram', now, now);
  assert.throws(
    () => db.prepare(
      'INSERT INTO account_platforms (account_id, platform_key, base_platform, created_at, updated_at) VALUES (?, ?, ?, ?, ?)'
    ).run('acc-ap', 'instagram', 'instagram', now, now),
    /unique|constraint/i,
    'duplicate (account_id, platform_key) should throw'
  );
  closeDatabase();
});

test('daily_snapshots: duplicate (account_id, platform_key, snapshot_date) is rejected', () => {
  freshDb();
  const db = getDb();
  const now = new Date().toISOString();
  db.prepare(
    'INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)'
  ).run('acc-ds', 'DS Test', now, now);
  db.prepare(
    'INSERT INTO daily_snapshots (account_id, platform_key, base_platform, snapshot_date, scraped_at) VALUES (?, ?, ?, ?, ?)'
  ).run('acc-ds', 'instagram', 'instagram', '2026-04-01', now);
  assert.throws(
    () => db.prepare(
      'INSERT INTO daily_snapshots (account_id, platform_key, base_platform, snapshot_date, scraped_at) VALUES (?, ?, ?, ?, ?)'
    ).run('acc-ds', 'instagram', 'instagram', '2026-04-01', now),
    /unique|constraint/i,
    'duplicate daily snapshot should throw'
  );
  closeDatabase();
});

test('posts: duplicate canonical_key is rejected', () => {
  freshDb();
  const db = getDb();
  const now = new Date().toISOString();
  db.prepare(
    'INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)'
  ).run('acc-p', 'Post Test', now, now);
  db.prepare(
    'INSERT INTO posts (account_id, platform_key, base_platform, external_post_id, canonical_key, indexed_at) VALUES (?, ?, ?, ?, ?, ?)'
  ).run('acc-p', 'instagram', 'instagram', 'post-1', 'acc-p:instagram:post-1', now);
  assert.throws(
    () => db.prepare(
      'INSERT INTO posts (account_id, platform_key, base_platform, external_post_id, canonical_key, indexed_at) VALUES (?, ?, ?, ?, ?, ?)'
    ).run('acc-p', 'instagram', 'instagram', 'post-2', 'acc-p:instagram:post-1', now),
    /unique|constraint/i,
    'duplicate canonical_key should throw'
  );
  closeDatabase();
});

// ---------------------------------------------------------------------------
// Foreign key enforcement
// ---------------------------------------------------------------------------

test('foreign keys are active: account_platforms rejects unknown account_id', () => {
  freshDb();
  const db = getDb();
  const now = new Date().toISOString();
  assert.throws(
    () => db.prepare(
      'INSERT INTO account_platforms (account_id, platform_key, base_platform, created_at, updated_at) VALUES (?, ?, ?, ?, ?)'
    ).run('no-such-account', 'instagram', 'instagram', now, now),
    /foreign key|constraint/i,
    'FK violation should throw'
  );
  closeDatabase();
});

test('ON DELETE CASCADE removes account_platforms when parent account is deleted', () => {
  freshDb();
  const db = getDb();
  const now = new Date().toISOString();
  db.prepare(
    'INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)'
  ).run('acc-fk', 'FK Test', now, now);
  db.prepare(
    'INSERT INTO account_platforms (account_id, platform_key, base_platform, created_at, updated_at) VALUES (?, ?, ?, ?, ?)'
  ).run('acc-fk', 'instagram', 'instagram', now, now);
  db.prepare('DELETE FROM accounts WHERE id = ?').run('acc-fk');
  const rows = db.prepare(
    'SELECT * FROM account_platforms WHERE account_id = ?'
  ).all('acc-fk');
  assert.equal(rows.length, 0, 'account_platforms should cascade-delete when account is removed');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// Transaction helper
// ---------------------------------------------------------------------------

test('withTransaction: commits on success', () => {
  freshDb();
  const now = new Date().toISOString();
  withTransaction(db => {
    db.prepare(
      'INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)'
    ).run('acc-tx1', 'TX Test', now, now);
  });
  const db = getDb();
  const row = db.prepare('SELECT id FROM accounts WHERE id = ?').get('acc-tx1');
  assert.ok(row, 'insert inside committed transaction should be visible');
  closeDatabase();
});

test('withTransaction: rolls back on error', () => {
  freshDb();
  const now = new Date().toISOString();
  assert.throws(
    () => withTransaction(db => {
      db.prepare(
        'INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)'
      ).run('acc-tx2', 'TX Rollback', now, now);
      throw new Error('forced rollback');
    }),
    /forced rollback/
  );
  const db = getDb();
  const row = db.prepare('SELECT id FROM accounts WHERE id = ?').get('acc-tx2');
  assert.equal(row, undefined, 'insert from rolled-back transaction should not be visible');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// JSON helpers
// ---------------------------------------------------------------------------

test('jsonStringify: serializes plain object', () => {
  assert.equal(jsonStringify({ a: 1 }), '{"a":1}');
});

test('jsonStringify: undefined → {}', () => {
  assert.equal(jsonStringify(undefined), '{}');
});

test('jsonStringify: null → {}', () => {
  assert.equal(jsonStringify(null), '{}');
});

test('jsonParse: parses valid JSON', () => {
  assert.deepEqual(jsonParse('{"x":2}'), { x: 2 });
});

test('jsonParse: invalid JSON → {}', () => {
  assert.deepEqual(jsonParse('not json'), {});
});

test('jsonParse: empty string → {}', () => {
  assert.deepEqual(jsonParse(''), {});
});

test('jsonParse: null → {}', () => {
  assert.deepEqual(jsonParse(null), {});
});

// ---------------------------------------------------------------------------
// Timestamp helpers
// ---------------------------------------------------------------------------

test('nowIso: returns a valid ISO 8601 UTC string', () => {
  const ts = nowIso();
  assert.ok(typeof ts === 'string' && !isNaN(Date.parse(ts)), 'nowIso should return parseable ISO string');
});

test('toIso: converts Date instance to ISO string', () => {
  const d = new Date('2026-04-18T00:00:00.000Z');
  assert.equal(toIso(d), '2026-04-18T00:00:00.000Z');
});

test('toIso: passes through ISO string unchanged', () => {
  assert.equal(toIso('2026-04-18T00:00:00.000Z'), '2026-04-18T00:00:00.000Z');
});

test('toIso: returns null for null/undefined', () => {
  assert.equal(toIso(null), null);
  assert.equal(toIso(undefined), null);
});

test('toDateKey: returns YYYY-MM-DD from a Date', () => {
  const d = new Date('2026-04-18T12:00:00.000Z');
  const result = toDateKey(d);
  assert.match(result, /^\d{4}-\d{2}-\d{2}$/, 'toDateKey should match YYYY-MM-DD');
});

test('toDateKey: returns null for an unparseable string', () => {
  assert.equal(toDateKey('not a date'), null);
});

// ---------------------------------------------------------------------------
// Compound platform key support
// ---------------------------------------------------------------------------

test('account_platforms: stores compound platform key (instagram_2) with correct base_platform', () => {
  freshDb();
  const db = getDb();
  const now = new Date().toISOString();
  db.prepare(
    'INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)'
  ).run('acc-cmp', 'Compound', now, now);
  db.prepare(
    'INSERT INTO account_platforms (account_id, platform_key, base_platform, created_at, updated_at) VALUES (?, ?, ?, ?, ?)'
  ).run('acc-cmp', 'instagram_2', 'instagram', now, now);
  const row = db.prepare(
    'SELECT platform_key, base_platform FROM account_platforms WHERE account_id = ?'
  ).get('acc-cmp');
  assert.equal(row.platform_key, 'instagram_2');
  assert.equal(row.base_platform, 'instagram');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// Cleanup
// ---------------------------------------------------------------------------

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});
