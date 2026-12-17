'use strict';

// Migration 041 — playlist_follower_snapshots.
// Covers: schema shape + index, file-level idempotency, upsert day-grain
// insert-only semantics (latest-wins within a day, new row on a new day,
// followers-NOT-NULL honesty), listAcceptedSpotifyPlaylists filtering, and the
// read model (empty / single-point / multi-point delta).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'v2-migration-041-'));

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
const {
  upsertPlaylistFollowerSnapshot,
  listAcceptedSpotifyPlaylists,
} = require('../electron/v2/write-models/playlist-followers');
const { loadPlaylistFollowerTrends } = require('../electron/v2/read-models/playlist-followers-read-model');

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

const NOW = new Date().toISOString();
const ACCT = 'acct-1';

function seedAccount(db, id = ACCT) {
  db.prepare(
    'INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)'
  ).run(id, 'Test Artist', NOW, NOW);
}

function seedPitch(db, { accountId = ACCT, platformKey = 'groover', status, playlistUrl, playlistName = null, curatorName = null, trackTitle = null, datePitched = null } = {}) {
  db.prepare(`
    INSERT INTO pitch_submissions
      (account_id, platform_key, status, playlist_url, playlist_name, curator_name, track_title, date_pitched)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(accountId, platformKey, status, playlistUrl, playlistName, curatorName, trackTitle, datePitched);
}

function tableColumns(db, table) {
  return db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
}
function dbIndexes(db, table) {
  return db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name = ?").all(table).map((r) => r.name);
}

const URL_A = 'https://open.spotify.com/playlist/ANqLAv7fp6meW31LGo7iwJ';
const URL_B = 'https://open.spotify.com/playlist/4cLW7GMW4bEXMqjjdmJmP3';

// ---------------------------------------------------------------------------
// Schema
// ---------------------------------------------------------------------------

test('041: playlist_follower_snapshots table exists with expected columns', () => {
  freshDb();
  const cols = tableColumns(getDb(), 'playlist_follower_snapshots');
  for (const c of ['id', 'account_id', 'platform_key', 'playlist_url', 'playlist_id', 'playlist_name', 'followers', 'source', 'captured_at']) {
    assert.ok(cols.includes(c), `expected column ${c}`);
  }
});

test('041: index on (account_id, playlist_url, captured_at) exists', () => {
  freshDb();
  assert.ok(dbIndexes(getDb(), 'playlist_follower_snapshots').includes('idx_playlist_follower_snapshots_account'));
});

test('041: platform_key defaults to spotify, source defaults to api', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  db.prepare(
    "INSERT INTO playlist_follower_snapshots (account_id, playlist_url, followers, captured_at) VALUES (?, ?, ?, ?)"
  ).run(ACCT, URL_A, 100, '2026-07-01');
  const row = db.prepare('SELECT * FROM playlist_follower_snapshots WHERE account_id = ?').get(ACCT);
  assert.equal(row.platform_key, 'spotify');
  assert.equal(row.source, 'api');
});

test('041: followers is NOT NULL at the DB level', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  assert.throws(() => {
    db.prepare(
      "INSERT INTO playlist_follower_snapshots (account_id, playlist_url, captured_at) VALUES (?, ?, ?)"
    ).run(ACCT, URL_A, '2026-07-01');
  }, /NOT NULL/);
});

// ---------------------------------------------------------------------------
// Idempotency (file-level)
// ---------------------------------------------------------------------------

test('041: migration recorded once; re-bootstrap does not re-apply', () => {
  closeDatabase();
  _counter++;
  const dbFile = path.join(TEST_BASE, `reapply-${_counter}.sqlite`);
  bootstrap(dbFile);
  let n = getDb().prepare("SELECT COUNT(*) n FROM schema_migrations WHERE name = ?").get('041_playlist_follower_snapshots.sql').n;
  assert.equal(n, 1);
  closeDatabase();
  bootstrap(dbFile);
  n = getDb().prepare("SELECT COUNT(*) n FROM schema_migrations WHERE name = ?").get('041_playlist_follower_snapshots.sql').n;
  assert.equal(n, 1, 're-bootstrap must not re-apply');
});

// ---------------------------------------------------------------------------
// upsert day-grain semantics
// ---------------------------------------------------------------------------

test('upsert: inserts a row (inserted:true) then updates in place same day (inserted:false, latest-wins)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);

  const r1 = upsertPlaylistFollowerSnapshot({ accountId: ACCT, playlistUrl: URL_A, playlistId: 'idA', playlistName: 'Chill', followers: 1000, capturedAt: '2026-07-01' });
  assert.deepEqual(r1, { ok: true, inserted: true });

  const r2 = upsertPlaylistFollowerSnapshot({ accountId: ACCT, playlistUrl: URL_A, playlistId: 'idA', followers: 1050, capturedAt: '2026-07-01T18:00:00.000Z' });
  assert.deepEqual(r2, { ok: true, inserted: false }, 'same-day re-run updates in place');

  const rows = db.prepare('SELECT * FROM playlist_follower_snapshots WHERE account_id = ? AND playlist_url = ?').all(ACCT, URL_A);
  assert.equal(rows.length, 1, 'still one row for the day');
  assert.equal(rows[0].followers, 1050, 'followers updated to the fresher value');
  assert.equal(rows[0].playlist_name, 'Chill', 'name preserved via COALESCE when the update omits it');
});

test('upsert: a new day appends a new dated row', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  upsertPlaylistFollowerSnapshot({ accountId: ACCT, playlistUrl: URL_A, followers: 1000, capturedAt: '2026-07-01' });
  upsertPlaylistFollowerSnapshot({ accountId: ACCT, playlistUrl: URL_A, followers: 1200, capturedAt: '2026-07-08' });
  const rows = db.prepare('SELECT captured_at, followers FROM playlist_follower_snapshots WHERE account_id = ? ORDER BY captured_at').all(ACCT);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map((r) => r.followers), [1000, 1200]);
});

test('upsert: full ISO capturedAt is normalized to day-grain', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  upsertPlaylistFollowerSnapshot({ accountId: ACCT, playlistUrl: URL_A, followers: 500, capturedAt: '2026-07-01T09:30:00.000Z' });
  const row = db.prepare('SELECT captured_at FROM playlist_follower_snapshots WHERE account_id = ?').get(ACCT);
  assert.equal(row.captured_at, '2026-07-01');
});

test('upsert: rejects missing/non-numeric followers (honest no-row, never fabricated 0)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  assert.equal(upsertPlaylistFollowerSnapshot({ accountId: ACCT, playlistUrl: URL_A, followers: null }), null);
  assert.equal(upsertPlaylistFollowerSnapshot({ accountId: ACCT, playlistUrl: URL_A, followers: 'nope' }), null);
  assert.equal(upsertPlaylistFollowerSnapshot({ accountId: ACCT, followers: 10 }), null, 'missing url');
  const n = db.prepare('SELECT COUNT(*) n FROM playlist_follower_snapshots').get().n;
  assert.equal(n, 0, 'no rows written for invalid inputs');
});

// ---------------------------------------------------------------------------
// listAcceptedSpotifyPlaylists
// ---------------------------------------------------------------------------

test('listAcceptedSpotifyPlaylists: only accepted Spotify-playlist pitches, deduped by url', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedPitch(db, { status: 'accepted', playlistUrl: URL_A, playlistName: 'Chill Vibes', trackTitle: 't1' });
  seedPitch(db, { status: 'accepted', playlistUrl: URL_A, playlistName: null, trackTitle: 't2' }); // same playlist, another track
  seedPitch(db, { status: 'accepted', playlistUrl: URL_B, playlistName: 'Fresh Finds', trackTitle: 't3' });
  seedPitch(db, { status: 'pending', playlistUrl: 'https://open.spotify.com/playlist/pendingONE', trackTitle: 't4' });
  seedPitch(db, { status: 'rejected', playlistUrl: 'https://open.spotify.com/playlist/rejectedONE', trackTitle: 't5' });
  seedPitch(db, { status: 'accepted', playlistUrl: 'https://soundcloud.com/some/set', trackTitle: 't6' }); // non-spotify

  const list = listAcceptedSpotifyPlaylists(ACCT);
  const urls = list.map((p) => p.playlistUrl).sort();
  assert.deepEqual(urls, [URL_A, URL_B].sort());
  const a = list.find((p) => p.playlistUrl === URL_A);
  assert.equal(a.playlistName, 'Chill Vibes', 'MAX picks the non-null display name across duplicate rows');
});

// ---------------------------------------------------------------------------
// Read model: empty / single-point / multi-point delta
// ---------------------------------------------------------------------------

test('read model: honest empty on no DB account / no snapshots', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  assert.deepEqual(loadPlaylistFollowerTrends(ACCT), { playlists: [] });
  assert.deepEqual(loadPlaylistFollowerTrends('missing-account'), { playlists: [] });
  assert.deepEqual(loadPlaylistFollowerTrends(null), { playlists: [] });
});

test('read model: single point → singlePoint:true, delta null', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  upsertPlaylistFollowerSnapshot({ accountId: ACCT, playlistUrl: URL_A, playlistId: 'idA', playlistName: 'Chill', followers: 1000, capturedAt: '2026-07-01' });
  const { playlists } = loadPlaylistFollowerTrends(ACCT);
  assert.equal(playlists.length, 1);
  const p = playlists[0];
  assert.equal(p.singlePoint, true);
  assert.equal(p.latest, 1000);
  assert.equal(p.latestAt, '2026-07-01');
  assert.equal(p.previous, null);
  assert.equal(p.delta, null);
  assert.equal(p.series.length, 1);
});

test('read model: multi-point → delta vs previous, ascending series, singlePoint:false', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  upsertPlaylistFollowerSnapshot({ accountId: ACCT, playlistUrl: URL_A, playlistName: 'Chill', followers: 1000, capturedAt: '2026-07-01' });
  upsertPlaylistFollowerSnapshot({ accountId: ACCT, playlistUrl: URL_A, followers: 1200, capturedAt: '2026-07-08' });
  upsertPlaylistFollowerSnapshot({ accountId: ACCT, playlistUrl: URL_A, followers: 1150, capturedAt: '2026-07-15' });
  const { playlists } = loadPlaylistFollowerTrends(ACCT);
  const p = playlists[0];
  assert.equal(p.singlePoint, false);
  assert.equal(p.latest, 1150);
  assert.equal(p.latestAt, '2026-07-15');
  assert.equal(p.previous, 1200);
  assert.equal(p.delta, -50, 'delta = latest - previous');
  assert.deepEqual(p.series.map((s) => s.capturedAt), ['2026-07-01', '2026-07-08', '2026-07-15'], 'series ascending');
});

test('read model: multiple playlists ordered by latest followers desc', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  upsertPlaylistFollowerSnapshot({ accountId: ACCT, playlistUrl: URL_A, playlistName: 'Small', followers: 300, capturedAt: '2026-07-01' });
  upsertPlaylistFollowerSnapshot({ accountId: ACCT, playlistUrl: URL_B, playlistName: 'Big', followers: 9000, capturedAt: '2026-07-01' });
  const { playlists } = loadPlaylistFollowerTrends(ACCT);
  assert.deepEqual(playlists.map((p) => p.playlistName), ['Big', 'Small']);
});
