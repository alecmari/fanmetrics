'use strict';

// ST-21 (HIGH) / ST-22 (MED) — 1.0.2 register, Tier-1 corruption stoppers —
// electron/v2/write-models/audience.js + migration 052.
//
// ST-21: audience_geo's 007 UNIQUE constraint (account_id, platform_key,
// captured_at, scope, code, name) omitted `period`, even though the table
// carries a `period` column the write model has always populated. Two
// different analytics windows captured the same day for the same place (e.g.
// Amazon geo under `last_7_days` and then `last_28_days`) collided on the old
// key and silently overwrote each other via ON CONFLICT DO UPDATE.
//
// ST-22: audience_demographics carried the exact same period-blind UNIQUE
// (account_id, platform_key, captured_at, dimension, bucket) — a second
// window's age/gender capture (e.g. '28day' after '12month') replaced the
// first instead of coexisting.
//
// Migration 052 rebuilds both tables with `period` added to the UNIQUE
// constraint (the SAME rebuild shape as 037/049/050 — SQLite cannot add a
// column to a table-level UNIQUE constraint in place). Because `period` is
// nullable and real callers (youtube/analytics-client.js, the generic
// instagram-demographics.js ingest) never pass one, `write-models/audience.js`
// normalizes a missing period to '' before it reaches the key — identical to
// this same file's existing `code` NULL->'' normalization — so SQLite's
// NULL-is-DISTINCT semantics can't turn every no-period caller's re-capture
// into a duplicate row instead of an update.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'audience-period-scoped-'));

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
    exports: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
  };
} catch (_) { /* not installed — fine */ }

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { applyPragmas } = require('../electron/v2/db/pragmas');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const { upsertAudienceDemographic, upsertAudienceGeo } = require('../electron/v2/write-models/audience');

const SCHEMA_DIR = path.join(__dirname, '..', 'electron', 'v2', 'db', 'schema');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  return bootstrap(path.join(TEST_BASE, `test-${_counter}.sqlite`));
}

// W5 fixture helper: builds the PRE-052 schema (period column present on both
// tables since 007, but NOT part of either UNIQUE constraint) by applying every
// migration file with ordinal < 52 directly against a raw connection, exactly
// the same mechanism tests/mesh-migration-031.test.js uses for its own
// applyMigrationsBefore031 fixture (own ledger bootstrap + BEGIN/COMMIT per
// file, mirroring migrate.js's own per-file transaction shape).
function applyMigrationsBefore052(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      applied_at TEXT NOT NULL
    )
  `);
  const record = db.prepare('INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)');
  const files = fs.readdirSync(SCHEMA_DIR)
    .filter((file) => file.endsWith('.sql') && Number(file.slice(0, 3)) < 52)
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

// ─────────────────────────────────────────────────────────────────────────────
// Migration 052 schema shape (full replay — freshDb() runs every migration
// 001-052 in order, so this also proves the replay itself is clean)
// ─────────────────────────────────────────────────────────────────────────────

test('migration 052: audience_geo UNIQUE constraint includes period', () => {
  freshDb();
  const row = getDb().prepare(
    "SELECT sql FROM sqlite_master WHERE type='table' AND name='audience_geo'"
  ).get();
  assert.match(
    row.sql,
    /UNIQUE\s*\(\s*account_id\s*,\s*platform_key\s*,\s*captured_at\s*,\s*period\s*,\s*scope\s*,\s*code\s*,\s*name\s*\)/
  );
});

test('migration 052: audience_demographics UNIQUE constraint includes period', () => {
  freshDb();
  const row = getDb().prepare(
    "SELECT sql FROM sqlite_master WHERE type='table' AND name='audience_demographics'"
  ).get();
  assert.match(
    row.sql,
    /UNIQUE\s*\(\s*account_id\s*,\s*platform_key\s*,\s*captured_at\s*,\s*period\s*,\s*dimension\s*,\s*bucket\s*\)/
  );
});

test('migration 052: 031\'s sync_synced_at column survives the rebuild on both tables', () => {
  freshDb();
  const geoCols = getDb().prepare('PRAGMA table_info(audience_geo)').all().map((c) => c.name);
  const demoCols = getDb().prepare('PRAGMA table_info(audience_demographics)').all().map((c) => c.name);
  assert.ok(geoCols.includes('sync_synced_at'), 'audience_geo must keep sync_synced_at (031) after the 052 rebuild');
  assert.ok(demoCols.includes('sync_synced_at'), 'audience_demographics must keep sync_synced_at (031) after the 052 rebuild');
});

test('migration 052: read indexes survive the rebuild on both tables', () => {
  freshDb();
  const geoIdx = getDb().prepare('PRAGMA index_list(audience_geo)').all().map((i) => i.name);
  const demoIdx = getDb().prepare('PRAGMA index_list(audience_demographics)').all().map((i) => i.name);
  assert.ok(geoIdx.includes('idx_audience_geo_account'), 'idx_audience_geo_account must exist after replay');
  assert.ok(demoIdx.includes('idx_audience_demographics_account'), 'idx_audience_demographics_account must exist after replay');
});

// ─────────────────────────────────────────────────────────────────────────────
// ST-21: audience_geo — two periods on the same day now coexist
// ─────────────────────────────────────────────────────────────────────────────

test('ST-21: two different periods for the same place/day, which used to collide, now coexist as two rows', () => {
  freshDb();
  upsertAccount({ id: 'acc-st21-a', name: 'Artist' });

  const r7 = upsertAudienceGeo({
    accountId: 'acc-st21-a', platformKey: 'amazon', capturedAt: '2026-05-18',
    period: 'last_7_days', scope: 'country', code: 'US', name: 'United States', listeners: 500,
  });
  const r28 = upsertAudienceGeo({
    accountId: 'acc-st21-a', platformKey: 'amazon', capturedAt: '2026-05-18',
    period: 'last_28_days', scope: 'country', code: 'US', name: 'United States', listeners: 1800,
  });
  assert.ok(r7 && r7.ok);
  assert.ok(r28 && r28.ok);

  const rows = getDb().prepare(
    'SELECT period, listeners FROM audience_geo WHERE account_id = ? ORDER BY period'
  ).all('acc-st21-a');
  assert.equal(rows.length, 2, 'both windows must survive as distinct rows, not overwrite each other');
  const byPeriod = Object.fromEntries(rows.map((r) => [r.period, r.listeners]));
  assert.equal(byPeriod['last_7_days'], 500, 'the 7-day window row must keep its own value');
  assert.equal(byPeriod['last_28_days'], 1800, 'the 28-day window row must keep its own value, not clobber the 7-day row');
});

test('ST-21: re-ingesting the SAME period still latest-wins in place (no duplicate)', () => {
  freshDb();
  upsertAccount({ id: 'acc-st21-b', name: 'Artist' });

  upsertAudienceGeo({
    accountId: 'acc-st21-b', platformKey: 'spotify', capturedAt: '2026-05-18',
    period: '28day', scope: 'country', code: 'US', name: 'United States', listeners: 100,
  });
  upsertAudienceGeo({
    accountId: 'acc-st21-b', platformKey: 'spotify', capturedAt: '2026-05-18',
    period: '28day', scope: 'country', code: 'US', name: 'United States', listeners: 250,
  });

  const rows = getDb().prepare('SELECT listeners FROM audience_geo WHERE account_id = ?').all('acc-st21-b');
  assert.equal(rows.length, 1, 'same period re-capture must still update in place');
  assert.equal(rows[0].listeners, 250, 'latest listeners wins on conflict within the same period');
});

test('ST-21: a NULL-period caller (e.g. YouTube Graph ingest, no window concept) still latest-wins and never duplicates', () => {
  freshDb();
  upsertAccount({ id: 'acc-st21-c', name: 'Artist' });

  // No `period` passed at all — matches youtube/analytics-client.js's real call shape.
  upsertAudienceGeo({
    accountId: 'acc-st21-c', platformKey: 'youtube', capturedAt: '2026-05-18',
    scope: 'country', code: 'US', name: 'United States', listeners: 900,
  });
  upsertAudienceGeo({
    accountId: 'acc-st21-c', platformKey: 'youtube', capturedAt: '2026-05-18',
    scope: 'country', code: 'US', name: 'United States', listeners: 950,
  });

  const rows = getDb().prepare('SELECT listeners, period FROM audience_geo WHERE account_id = ?').all('acc-st21-c');
  assert.equal(rows.length, 1, 'two NULL-period captures for the same place/day must collapse to ONE row, not duplicate — the NULL-distinctness regression this migration must not introduce');
  assert.equal(rows[0].listeners, 950, 'latest value wins for the no-period caller');
});

test('ST-21: code=NULL normalization (pre-existing behavior) still coexists correctly alongside the new period scoping', () => {
  freshDb();
  upsertAccount({ id: 'acc-st21-d', name: 'Artist' });

  // Two cities (code always NULL for cities) under two different periods.
  upsertAudienceGeo({
    accountId: 'acc-st21-d', platformKey: 'apple', capturedAt: '2026-05-18',
    period: 'l28', scope: 'city', code: null, name: 'Austin', listeners: 40,
  });
  upsertAudienceGeo({
    accountId: 'acc-st21-d', platformKey: 'apple', capturedAt: '2026-05-18',
    period: 'l84', scope: 'city', code: null, name: 'Austin', listeners: 130,
  });
  // Re-ingest the l28 window again — must update in place, not duplicate.
  upsertAudienceGeo({
    accountId: 'acc-st21-d', platformKey: 'apple', capturedAt: '2026-05-18',
    period: 'l28', scope: 'city', code: null, name: 'Austin', listeners: 55,
  });

  const rows = getDb().prepare(
    'SELECT period, listeners FROM audience_geo WHERE account_id = ? ORDER BY period'
  ).all('acc-st21-d');
  assert.equal(rows.length, 2, 'two periods for the same NULL-code city must stay two rows');
  const byPeriod = Object.fromEntries(rows.map((r) => [r.period, r.listeners]));
  assert.equal(byPeriod['l28'], 55, 'l28 window re-capture updated in place');
  assert.equal(byPeriod['l84'], 130, 'l84 window untouched by the l28 re-capture');
});

// ─────────────────────────────────────────────────────────────────────────────
// ST-22: audience_demographics — two periods on the same day now coexist
// ─────────────────────────────────────────────────────────────────────────────

test('ST-22: two different periods for the same dimension/bucket/day, which used to collide, now coexist as two rows', () => {
  freshDb();
  upsertAccount({ id: 'acc-st22-a', name: 'Artist' });

  upsertAudienceDemographic({
    accountId: 'acc-st22-a', platformKey: 'spotify', capturedAt: '2026-05-18',
    period: '28day', dimension: 'gender', bucket: 'female', pct: 54.2, listeners: 1200,
  });
  upsertAudienceDemographic({
    accountId: 'acc-st22-a', platformKey: 'spotify', capturedAt: '2026-05-18',
    period: '12month', dimension: 'gender', bucket: 'female', pct: 49.8, listeners: 15000,
  });

  const rows = getDb().prepare(
    'SELECT period, pct, listeners FROM audience_demographics WHERE account_id = ? ORDER BY period'
  ).all('acc-st22-a');
  assert.equal(rows.length, 2, 'both windows must survive as distinct rows, not overwrite each other');
  const byPeriod = Object.fromEntries(rows.map((r) => [r.period, r]));
  assert.equal(byPeriod['28day'].pct, 54.2);
  assert.equal(byPeriod['12month'].pct, 49.8, 'the 12-month window row must keep its own value, not be clobbered by the 28-day row');
});

test('ST-22: a NULL-period caller (e.g. Instagram API demographics ingest) still latest-wins and never duplicates', () => {
  freshDb();
  upsertAccount({ id: 'acc-st22-b', name: 'Artist' });

  // period: null passed explicitly — matches instagram-demographics.js's real call shape.
  upsertAudienceDemographic({
    accountId: 'acc-st22-b', platformKey: 'instagram', capturedAt: '2026-05-18',
    period: null, dimension: 'age', bucket: '18-24', pct: 24, listeners: null,
  });
  upsertAudienceDemographic({
    accountId: 'acc-st22-b', platformKey: 'instagram', capturedAt: '2026-05-18',
    period: null, dimension: 'age', bucket: '18-24', pct: 26, listeners: null,
  });

  const rows = getDb().prepare('SELECT pct FROM audience_demographics WHERE account_id = ?').all('acc-st22-b');
  assert.equal(rows.length, 1, 'two NULL-period captures must collapse to ONE row, not duplicate');
  assert.equal(rows[0].pct, 26, 'latest pct wins for the no-period caller');
});

// ─────────────────────────────────────────────────────────────────────────────
// W5: the 052 rebuild itself normalizes legacy raw-NULL periods to '', so
// pre-052 rows stay reachable by the write model's post-052 ''-keyed upserts
// instead of becoming permanent duplicate-generators.
// ─────────────────────────────────────────────────────────────────────────────

test('W5: audience_geo — a legacy NULL-period row is normalized to \'\' by the 052 rebuild, and the write-model upsert then updates it in place', () => {
  const dbPath = path.join(TEST_BASE, `w5-geo-${++_counter}.sqlite`);
  const raw = new DatabaseSync(dbPath);
  applyPragmas(raw);
  applyMigrationsBefore052(raw);

  const accountId = 'acc-w5-geo';
  const now = '2026-05-18T00:00:00.000Z';
  raw.prepare(`
    INSERT INTO accounts (id, organization_id, name, revision, archived_at, created_at, updated_at)
    VALUES (?, NULL, ?, 0, NULL, ?, ?)
  `).run(accountId, 'Artist', now, now);

  // The legacy row: pre-052, period was never in the UNIQUE key, so real rows
  // written before this migration hold raw NULL exactly like this.
  raw.prepare(`
    INSERT INTO audience_geo (account_id, platform_key, captured_at, period, scope, code, name, listeners)
    VALUES (?, 'youtube', '2026-05-18', NULL, 'country', 'US', 'United States', 900)
  `).run(accountId);

  const preRow = raw.prepare(
    'SELECT id, period, listeners FROM audience_geo WHERE account_id = ?'
  ).get(accountId);
  assert.equal(preRow.period, null, 'sanity: the fixture row is genuinely raw NULL before the rebuild');

  raw.close();

  // Re-open through the real bootstrap path (same mechanism the app uses on
  // launch) so migrations 052..head apply on top of the pre-052 fixture.
  closeDatabase();
  bootstrap(dbPath);

  const migrated = getDb().prepare(
    'SELECT id, period, listeners FROM audience_geo WHERE account_id = ?'
  ).all(accountId);
  assert.equal(migrated.length, 1, 'the rebuild must not duplicate or drop the legacy row');
  assert.equal(migrated[0].id, preRow.id, 'the rebuild carries the row across by its original id');
  assert.equal(migrated[0].period, '', 'W5: migration 052 must normalize the legacy NULL period to \'\', not copy NULL verbatim');

  // The SAME logical key, written the way a real caller with no period concept
  // writes it (period omitted/null — youtube/analytics-client.js's real shape).
  // Pre-fix, this would MISS the legacy row (NULL <> '') and insert a second row.
  const result = upsertAudienceGeo({
    accountId, platformKey: 'youtube', capturedAt: '2026-05-18',
    scope: 'country', code: 'US', name: 'United States', listeners: 950,
  });
  assert.ok(result && result.ok);

  const afterUpsert = getDb().prepare(
    'SELECT id, period, listeners FROM audience_geo WHERE account_id = ?'
  ).all(accountId);
  assert.equal(afterUpsert.length, 1, 'W5: the post-052 write-model upsert must UPDATE the normalized legacy row, not insert a duplicate');
  assert.equal(afterUpsert[0].id, preRow.id, 'the updated row is still the original legacy row, not a new one');
  assert.equal(afterUpsert[0].listeners, 950, 'the update applied to the legacy row in place');
});

test('W5: audience_demographics — a legacy NULL-period row is normalized to \'\' by the 052 rebuild, and the write-model upsert then updates it in place', () => {
  const dbPath = path.join(TEST_BASE, `w5-demo-${++_counter}.sqlite`);
  const raw = new DatabaseSync(dbPath);
  applyPragmas(raw);
  applyMigrationsBefore052(raw);

  const accountId = 'acc-w5-demo';
  const now = '2026-05-18T00:00:00.000Z';
  raw.prepare(`
    INSERT INTO accounts (id, organization_id, name, revision, archived_at, created_at, updated_at)
    VALUES (?, NULL, ?, 0, NULL, ?, ?)
  `).run(accountId, 'Artist', now, now);

  // instagram-demographics.js's real call shape: period passed explicitly as
  // JS null, which pre-052 write code stored as raw SQL NULL.
  raw.prepare(`
    INSERT INTO audience_demographics (account_id, platform_key, captured_at, period, dimension, bucket, pct, listeners)
    VALUES (?, 'instagram', '2026-05-18', NULL, 'age', '18-24', 24, NULL)
  `).run(accountId);

  const preRow = raw.prepare(
    'SELECT id, period, pct FROM audience_demographics WHERE account_id = ?'
  ).get(accountId);
  assert.equal(preRow.period, null, 'sanity: the fixture row is genuinely raw NULL before the rebuild');

  raw.close();

  closeDatabase();
  bootstrap(dbPath);

  const migrated = getDb().prepare(
    'SELECT id, period, pct FROM audience_demographics WHERE account_id = ?'
  ).all(accountId);
  assert.equal(migrated.length, 1, 'the rebuild must not duplicate or drop the legacy row');
  assert.equal(migrated[0].id, preRow.id, 'the rebuild carries the row across by its original id');
  assert.equal(migrated[0].period, '', 'W5: migration 052 must normalize the legacy NULL period to \'\', not copy NULL verbatim');

  const result = upsertAudienceDemographic({
    accountId, platformKey: 'instagram', capturedAt: '2026-05-18',
    period: null, dimension: 'age', bucket: '18-24', pct: 26,
  });
  assert.ok(result && result.ok);

  const afterUpsert = getDb().prepare(
    'SELECT id, period, pct FROM audience_demographics WHERE account_id = ?'
  ).all(accountId);
  assert.equal(afterUpsert.length, 1, 'W5: the post-052 write-model upsert must UPDATE the normalized legacy row, not insert a duplicate');
  assert.equal(afterUpsert[0].id, preRow.id, 'the updated row is still the original legacy row, not a new one');
  assert.equal(afterUpsert[0].pct, 26, 'the update applied to the legacy row in place');
});

// ─────────────────────────────────────────────────────────────────────────────
// Cross-cutting: an account-scoped read never mixes rows across accounts
// (sanity check that CASCADE/account scoping was untouched by the rebuild)
// ─────────────────────────────────────────────────────────────────────────────

test('052 rebuild: account_id CASCADE still deletes audience rows when the account is removed', () => {
  freshDb();
  upsertAccount({ id: 'acc-cascade', name: 'Artist' });
  upsertAudienceGeo({
    accountId: 'acc-cascade', platformKey: 'spotify', capturedAt: '2026-05-18',
    period: '28day', scope: 'country', code: 'US', name: 'United States', listeners: 10,
  });
  upsertAudienceDemographic({
    accountId: 'acc-cascade', platformKey: 'spotify', capturedAt: '2026-05-18',
    period: '28day', dimension: 'gender', bucket: 'female', pct: 50,
  });
  getDb().prepare('DELETE FROM accounts WHERE id = ?').run('acc-cascade');
  const geoRows = getDb().prepare('SELECT * FROM audience_geo WHERE account_id = ?').all('acc-cascade');
  const demoRows = getDb().prepare('SELECT * FROM audience_demographics WHERE account_id = ?').all('acc-cascade');
  assert.equal(geoRows.length, 0, 'audience_geo rows must CASCADE-delete with the account after the rebuild');
  assert.equal(demoRows.length, 0, 'audience_demographics rows must CASCADE-delete with the account after the rebuild');
});
