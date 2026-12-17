'use strict';

// Migration 021 schema test: asserts the pitch_song_stats + pitch_artist_stats
// tables/columns/indexes/UNIQUE keys exist after bootstrap(), that account
// deletion CASCADEs them, and that the migration is recorded exactly once.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'v2-migration-021-'));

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
// Table existence + exact columns
// ---------------------------------------------------------------------------

test('021: pitch_song_stats + pitch_artist_stats tables exist after bootstrap', () => {
  freshDb();
  const names = tableNames(getDb());
  assert.ok(names.includes('pitch_song_stats'), 'pitch_song_stats must exist');
  assert.ok(names.includes('pitch_artist_stats'), 'pitch_artist_stats must exist');
});

test('021: pitch_song_stats has exactly the correct columns', () => {
  freshDb();
  const cols = tableColumns(getDb(), 'pitch_song_stats');
  assert.deepEqual(cols, [
    'id', 'account_id', 'platform_key', 'slug', 'track_title', 'artist_name',
    'popularity_score', 'popularity_threshold', 'total_credits', 'refunded_credits',
    'approved_count', 'approval_pct', 'recipients', 'responses', 'shared',
    'genres_json', 'captured_at', 'source', 'payload_json',
    'sync_updated_at', 'sync_synced_at',
  ]);
});

test('021: pitch_artist_stats has exactly the correct columns', () => {
  freshDb();
  const cols = tableColumns(getDb(), 'pitch_artist_stats');
  assert.deepEqual(cols, [
    'id', 'account_id', 'platform_key', 'artist_name', 'songs_count',
    'approved_count', 'approval_pct', 'spent_premium', 'spent_standard',
    'captured_at', 'source', 'payload_json',
    'sync_updated_at', 'sync_synced_at',
  ]);
});

test('021: account indexes exist on both stat tables', () => {
  freshDb();
  assert.ok(tableIndexes(getDb(), 'pitch_song_stats').includes('idx_pitch_song_stats_account'));
  assert.ok(tableIndexes(getDb(), 'pitch_artist_stats').includes('idx_pitch_artist_stats_account'));
});

// ---------------------------------------------------------------------------
// UNIQUE keys — second insert on the same identity conflicts (idempotency relies on it)
// ---------------------------------------------------------------------------

test('021: pitch_song_stats UNIQUE(account_id, platform_key, slug) is enforced', () => {
  freshDb();
  const db = getDb();
  const now = new Date().toISOString();
  db.prepare('INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?,?,?,?)').run('acc-ss', 'Artist', now, now);
  const ins = () => db.prepare('INSERT INTO pitch_song_stats (account_id, platform_key, slug) VALUES (?,?,?)').run('acc-ss', 'submithub', 'green-light');
  ins();
  assert.throws(ins, /UNIQUE|constraint/i, 'duplicate (account, platform, slug) must be rejected');
});

test('021: pitch_artist_stats UNIQUE(account_id, platform_key, artist_name) is enforced', () => {
  freshDb();
  const db = getDb();
  const now = new Date().toISOString();
  db.prepare('INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?,?,?,?)').run('acc-as', 'Artist', now, now);
  const ins = () => db.prepare('INSERT INTO pitch_artist_stats (account_id, platform_key, artist_name) VALUES (?,?,?)').run('acc-as', 'submithub', 'Elias Thorne III');
  ins();
  assert.throws(ins, /UNIQUE|constraint/i, 'duplicate (account, platform, artist) must be rejected');
});

// ---------------------------------------------------------------------------
// FK / cascade — deleting an account CASCADEs both stat tables
// ---------------------------------------------------------------------------

test('021: deleting an account CASCADEs pitch_song_stats + pitch_artist_stats', () => {
  freshDb();
  const db = getDb();
  assert.equal(db.prepare('PRAGMA foreign_keys').get().foreign_keys, 1, 'FKs must be ON');
  const now = new Date().toISOString();
  db.prepare('INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?,?,?,?)').run('acc-cx', 'Artist', now, now);
  db.prepare('INSERT INTO pitch_song_stats (account_id, platform_key, slug) VALUES (?,?,?)').run('acc-cx', 'submithub', 's1');
  db.prepare('INSERT INTO pitch_artist_stats (account_id, platform_key, artist_name) VALUES (?,?,?)').run('acc-cx', 'submithub', 'A');
  db.prepare('DELETE FROM accounts WHERE id = ?').run('acc-cx');
  assert.equal(db.prepare("SELECT COUNT(*) n FROM pitch_song_stats WHERE account_id='acc-cx'").get().n, 0);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM pitch_artist_stats WHERE account_id='acc-cx'").get().n, 0);
});

// ---------------------------------------------------------------------------
// Idempotency + coexistence with neighbouring migrations
// ---------------------------------------------------------------------------

test('021: migration recorded exactly once; re-bootstrap does not re-apply', () => {
  closeDatabase();
  _counter++;
  const dbFile = path.join(TEST_BASE, `reapply-${_counter}.sqlite`);
  bootstrap(dbFile);
  const q = () => getDb().prepare("SELECT COUNT(*) n FROM schema_migrations WHERE name = ?").get('021_submithub_song_artist_stats.sql').n;
  assert.equal(q(), 1, 'recorded once on first boot');
  closeDatabase();
  bootstrap(dbFile);
  assert.equal(q(), 1, 're-bootstrap must NOT re-apply');
});

test('021: pitch ledger (007) + release_geo (024) coexist with the 021 tables', () => {
  freshDb();
  const names = tableNames(getDb());
  assert.ok(names.includes('pitch_submissions'), 'pitch_submissions (007) still exists');
  assert.ok(names.includes('release_geo'), 'release_geo (024) still exists');
  assert.ok(names.includes('pitch_song_stats'), 'pitch_song_stats (021) exists');
  assert.ok(names.includes('pitch_artist_stats'), 'pitch_artist_stats (021) exists');
});
