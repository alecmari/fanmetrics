'use strict';

// Migration 007 schema test: asserts the new tables/columns exist after
// bootstrap() and that the migration is recorded exactly once (idempotent).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'v2-migration-007-'));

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

test('007: audience_demographics, audience_geo, and pitch_submissions tables exist after bootstrap', () => {
  freshDb();
  const names = tableNames(getDb());
  assert.ok(names.includes('audience_demographics'), 'audience_demographics table must exist');
  assert.ok(names.includes('audience_geo'), 'audience_geo table must exist');
  assert.ok(names.includes('pitch_submissions'), 'pitch_submissions table must exist');
});

// ---------------------------------------------------------------------------
// Column checks
// ---------------------------------------------------------------------------

test('007: audience_demographics has correct columns', () => {
  freshDb();
  const cols = tableColumns(getDb(), 'audience_demographics');
  for (const c of ['id', 'account_id', 'platform_key', 'captured_at', 'period', 'dimension', 'bucket', 'pct', 'listeners', 'source', 'payload_json']) {
    assert.ok(cols.includes(c), `audience_demographics should have column ${c}`);
  }
});

test('007: audience_geo has correct columns', () => {
  freshDb();
  const cols = tableColumns(getDb(), 'audience_geo');
  for (const c of ['id', 'account_id', 'platform_key', 'captured_at', 'period', 'scope', 'code', 'name', 'region', 'listeners', 'active_listeners', 'active_pct', 'source', 'payload_json']) {
    assert.ok(cols.includes(c), `audience_geo should have column ${c}`);
  }
});

test('007: pitch_submissions has correct columns', () => {
  freshDb();
  const cols = tableColumns(getDb(), 'pitch_submissions');
  for (const c of ['id', 'account_id', 'release_id', 'platform_key', 'pitch_type', 'credits', 'curator_name', 'curator_email', 'playlist_name', 'playlist_url', 'playlist_saves', 'track_title', 'date_pitched', 'date_resolved', 'status', 'feedback', 'comment_link', 'source', 'payload_json']) {
    assert.ok(cols.includes(c), `pitch_submissions should have column ${c}`);
  }
});

// ---------------------------------------------------------------------------
// Indexes
// ---------------------------------------------------------------------------

test('007: audience_demographics index on (account_id, platform_key, captured_at) exists', () => {
  freshDb();
  const idxs = tableIndexes(getDb(), 'audience_demographics');
  assert.ok(idxs.includes('idx_audience_demographics_account'), 'audience_demographics index must exist');
});

test('007: audience_geo index on (account_id, platform_key, captured_at) exists', () => {
  freshDb();
  const idxs = tableIndexes(getDb(), 'audience_geo');
  assert.ok(idxs.includes('idx_audience_geo_account'), 'audience_geo index must exist');
});

test('007: pitch_submissions index on (account_id, platform_key, date_pitched) exists', () => {
  freshDb();
  const idxs = tableIndexes(getDb(), 'pitch_submissions');
  assert.ok(idxs.includes('idx_pitch_submissions_account'), 'pitch_submissions index must exist');
});

// ---------------------------------------------------------------------------
// FK / cascade behaviour
// ---------------------------------------------------------------------------

test('007: deleting an account CASCADEs audience_demographics rows', () => {
  freshDb();
  const db = getDb();
  const now = new Date().toISOString();
  db.prepare('INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?,?,?,?)').run('acc-ad', 'A', now, now);
  db.prepare('INSERT INTO audience_demographics (account_id, platform_key, captured_at, dimension, bucket, source, payload_json) VALUES (?,?,?,?,?,?,?)').run('acc-ad', 'spotify', '2026-05-01', 'gender', 'female', 'extension', '{}');
  db.prepare('DELETE FROM accounts WHERE id = ?').run('acc-ad');
  const n = db.prepare('SELECT COUNT(*) n FROM audience_demographics WHERE account_id = ?').get('acc-ad').n;
  assert.equal(n, 0, 'audience_demographics cascade-deleted with account');
});

test('007: deleting an account CASCADEs audience_geo rows', () => {
  freshDb();
  const db = getDb();
  const now = new Date().toISOString();
  db.prepare('INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?,?,?,?)').run('acc-ag', 'A', now, now);
  db.prepare('INSERT INTO audience_geo (account_id, platform_key, captured_at, scope, name, source, payload_json) VALUES (?,?,?,?,?,?,?)').run('acc-ag', 'spotify', '2026-05-01', 'country', 'United States', 'extension', '{}');
  db.prepare('DELETE FROM accounts WHERE id = ?').run('acc-ag');
  const n = db.prepare('SELECT COUNT(*) n FROM audience_geo WHERE account_id = ?').get('acc-ag').n;
  assert.equal(n, 0, 'audience_geo cascade-deleted with account');
});

test('007: deleting an account CASCADEs pitch_submissions rows', () => {
  freshDb();
  const db = getDb();
  const now = new Date().toISOString();
  db.prepare('INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?,?,?,?)').run('acc-ps', 'A', now, now);
  db.prepare('INSERT INTO pitch_submissions (account_id, platform_key, status, source, payload_json) VALUES (?,?,?,?,?)').run('acc-ps', 'groover', 'pending', 'extension', '{}');
  db.prepare('DELETE FROM accounts WHERE id = ?').run('acc-ps');
  const n = db.prepare('SELECT COUNT(*) n FROM pitch_submissions WHERE account_id = ?').get('acc-ps').n;
  assert.equal(n, 0, 'pitch_submissions cascade-deleted with account');
});

test('007: deleting a release SET NULLs pitch_submissions.release_id (pitch history survives)', () => {
  freshDb();
  const db = getDb();
  const now = new Date().toISOString();
  db.prepare('INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?,?,?,?)').run('acc-pr', 'A', now, now);
  db.prepare('INSERT INTO releases (id, account_id, title, canonical_key, release_date, created_at, updated_at) VALUES (?,?,?,?,?,?,?)').run('rel-1', 'acc-pr', 'Album', 'album-key', '2026-01-01', now, now);
  db.prepare('INSERT INTO pitch_submissions (account_id, release_id, platform_key, status, source, payload_json) VALUES (?,?,?,?,?,?)').run('acc-pr', 'rel-1', 'groover', 'pending', 'extension', '{}');
  db.prepare('DELETE FROM releases WHERE id = ?').run('rel-1');
  const row = db.prepare('SELECT * FROM pitch_submissions WHERE account_id = ?').get('acc-pr');
  assert.ok(row, 'pitch_submissions row survives release deletion');
  assert.equal(row.release_id, null, 'release_id nulled after release delete (SET NULL)');
});

// ---------------------------------------------------------------------------
// Migration idempotency (runs once, never re-applied)
// ---------------------------------------------------------------------------

test('007: migration recorded once; re-bootstrap on same file does not re-apply', () => {
  closeDatabase();
  _counter++;
  const dbFile = path.join(TEST_BASE, `reapply-${_counter}.sqlite`);
  bootstrap(dbFile);
  let rows = getDb().prepare("SELECT COUNT(*) n FROM schema_migrations WHERE name = ?")
    .get('007_audience_pitches.sql');
  assert.equal(rows.n, 1, 'migration recorded once on first boot');
  closeDatabase();
  bootstrap(dbFile); // re-open same DB file
  rows = getDb().prepare("SELECT COUNT(*) n FROM schema_migrations WHERE name = ?")
    .get('007_audience_pitches.sql');
  assert.equal(rows.n, 1, 're-bootstrap must NOT re-apply (idempotent at file level)');
});

// ---------------------------------------------------------------------------
// Prior migrations still applied (007 does not stomp 005/006)
// ---------------------------------------------------------------------------

test('007: 005 and 006 tables still exist alongside 007 tables', () => {
  freshDb();
  const names = tableNames(getDb());
  for (const t of ['personas', 'releases', 'release_metric_points', 'stream_imports', 'milestones', 'export_history', 'audience_demographics', 'audience_geo', 'pitch_submissions']) {
    assert.ok(names.includes(t), `expected table ${t}`);
  }
});
