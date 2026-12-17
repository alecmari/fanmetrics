'use strict';

// refreshPlaylistFollowers (migration 041) — the batch refresh flow.
// Covers: no-creds honest early-out, all-success upsert, partial per-playlist
// failure tolerance (batch never aborts), unparseable-url skip, and the empty
// case (no accepted Spotify playlists). Spotify is injected as a fake client so
// no network is touched (the underlying getPlaylistStats/spotifyGet path is
// covered separately in connector-spotify-playlist.test.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'playlist-followers-refresh-'));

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
const { refreshPlaylistFollowers } = require('../electron/v2/write-models/playlist-followers');
const { loadPlaylistFollowerTrends } = require('../electron/v2/read-models/playlist-followers-read-model');
const realClient = require('../electron/spotify/client');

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
const URL_A = 'https://open.spotify.com/playlist/AAAAAAAAAAAAAAAAAAAAAA';
const URL_B = 'https://open.spotify.com/playlist/BBBBBBBBBBBBBBBBBBBBBB';
const URL_BAD = 'https://open.spotify.com/playlist/'; // parses to null id

function seedAccount(db, id = ACCT) {
  db.prepare('INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)').run(id, 'Artist', NOW, NOW);
}
function seedPitch(db, { status, playlistUrl, playlistName = null, trackTitle = 't' }) {
  db.prepare(`
    INSERT INTO pitch_submissions (account_id, platform_key, status, playlist_url, playlist_name, track_title)
    VALUES (?, 'groover', ?, ?, ?, ?)
  `).run(ACCT, status, playlistUrl, playlistName, trackTitle);
}

// Fake Spotify client. `counts` maps playlist id → { followers, name } (success)
// or Error/{error} (failure). Reuses the REAL parsePlaylistId so id parsing is
// exercised end-to-end.
function fakeSpotify({ configured = true, counts = {} } = {}) {
  return {
    isConfigured: () => configured,
    parsePlaylistId: realClient.parsePlaylistId,
    calls: [],
    getPlaylistStats: async function (id) {
      this.calls.push(id);
      const v = counts[id];
      if (v === undefined) return { error: 'spotify_api_error' };
      if (v && v.error) return { error: v.error };
      return { followers: v.followers, name: v.name || null };
    },
  };
}

test('refresh: honest early-out when creds absent (no snapshots written)', async () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedPitch(db, { status: 'accepted', playlistUrl: URL_A });
  const spotify = fakeSpotify({ configured: false });
  const r = await refreshPlaylistFollowers({ accountId: ACCT }, { spotify, delayMs: 0 });
  assert.deepEqual(r, { ok: false, error: 'spotify_not_configured' });
  assert.equal(db.prepare('SELECT COUNT(*) n FROM playlist_follower_snapshots').get().n, 0);
  assert.equal(spotify.calls.length, 0, 'never called the API');
});

test('refresh: invalid args', async () => {
  freshDb();
  const r = await refreshPlaylistFollowers({}, { spotify: fakeSpotify(), delayMs: 0 });
  assert.deepEqual(r, { ok: false, error: 'invalid-args' });
});

test('refresh: all-success upserts one snapshot per accepted playlist', async () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedPitch(db, { status: 'accepted', playlistUrl: URL_A, playlistName: 'A stored' });
  seedPitch(db, { status: 'accepted', playlistUrl: URL_B, playlistName: 'B stored' });
  seedPitch(db, { status: 'pending', playlistUrl: 'https://open.spotify.com/playlist/PENDINGxxxxxxxxxxxxxxx' });

  const spotify = fakeSpotify({
    counts: {
      AAAAAAAAAAAAAAAAAAAAAA: { followers: 1000, name: 'A fresh' },
      BBBBBBBBBBBBBBBBBBBBBB: { followers: 2000, name: 'B fresh' },
    },
  });
  const r = await refreshPlaylistFollowers({ accountId: ACCT }, { spotify, delayMs: 0, capturedAt: '2026-07-13' });
  assert.equal(r.ok, true);
  assert.equal(r.total, 2, 'only the two accepted playlists (pending excluded)');
  assert.equal(r.refreshed, 2);
  assert.equal(r.failed, 0);
  assert.equal(r.skipped, 0);

  const trends = loadPlaylistFollowerTrends(ACCT);
  assert.equal(trends.playlists.length, 2);
  const a = trends.playlists.find((p) => p.playlistUrl === URL_A);
  assert.equal(a.latest, 1000);
  assert.equal(a.playlistName, 'A fresh', 'Spotify-returned name overrides the stored pitch name');
  assert.equal(a.playlistId, 'AAAAAAAAAAAAAAAAAAAAAA');
});

test('refresh: partial failure tolerated — one bad playlist does not abort the batch', async () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedPitch(db, { status: 'accepted', playlistUrl: URL_A });
  seedPitch(db, { status: 'accepted', playlistUrl: URL_B });

  const spotify = fakeSpotify({
    counts: {
      AAAAAAAAAAAAAAAAAAAAAA: { error: 'spotify_rate_limited' }, // fails
      BBBBBBBBBBBBBBBBBBBBBB: { followers: 777 },                // succeeds
    },
  });
  const r = await refreshPlaylistFollowers({ accountId: ACCT }, { spotify, delayMs: 0 });
  assert.equal(r.ok, true);
  assert.equal(r.total, 2);
  assert.equal(r.refreshed, 1);
  assert.equal(r.failed, 1);

  const snaps = db.prepare('SELECT playlist_url, followers FROM playlist_follower_snapshots').all();
  assert.equal(snaps.length, 1, 'only the successful playlist got a snapshot');
  assert.equal(snaps[0].playlist_url, URL_B);
  assert.equal(snaps[0].followers, 777);
  const failed = r.results.find((x) => x.status === 'failed');
  assert.equal(failed.error, 'spotify_rate_limited');
});

test('refresh: a getPlaylistStats that throws is caught (batch survives)', async () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedPitch(db, { status: 'accepted', playlistUrl: URL_A });
  seedPitch(db, { status: 'accepted', playlistUrl: URL_B });
  const spotify = {
    isConfigured: () => true,
    parsePlaylistId: realClient.parsePlaylistId,
    getPlaylistStats: async (id) => {
      if (id === 'AAAAAAAAAAAAAAAAAAAAAA') throw new Error('boom');
      return { followers: 42 };
    },
  };
  const r = await refreshPlaylistFollowers({ accountId: ACCT }, { spotify, delayMs: 0 });
  assert.equal(r.ok, true);
  assert.equal(r.refreshed, 1);
  assert.equal(r.failed, 1);
});

test('refresh: unparseable playlist url is skipped (no fetch, no row)', async () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedPitch(db, { status: 'accepted', playlistUrl: URL_BAD });
  seedPitch(db, { status: 'accepted', playlistUrl: URL_A });
  const spotify = fakeSpotify({ counts: { AAAAAAAAAAAAAAAAAAAAAA: { followers: 5 } } });
  const r = await refreshPlaylistFollowers({ accountId: ACCT }, { spotify, delayMs: 0 });
  assert.equal(r.total, 2);
  assert.equal(r.skipped, 1);
  assert.equal(r.refreshed, 1);
  assert.ok(!spotify.calls.includes(null), 'never called the API with a null id');
  const skipped = r.results.find((x) => x.status === 'skipped');
  assert.equal(skipped.error, 'unparseable_url');
});

test('refresh: no accepted Spotify playlists → empty successful batch', async () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedPitch(db, { status: 'rejected', playlistUrl: URL_A });
  const spotify = fakeSpotify();
  const r = await refreshPlaylistFollowers({ accountId: ACCT }, { spotify, delayMs: 0 });
  assert.deepEqual(r, { ok: true, total: 0, refreshed: 0, failed: 0, skipped: 0, results: [] });
});

test('refresh: re-running the same day updates followers in place (day-grain)', async () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedPitch(db, { status: 'accepted', playlistUrl: URL_A });

  const s1 = fakeSpotify({ counts: { AAAAAAAAAAAAAAAAAAAAAA: { followers: 100 } } });
  await refreshPlaylistFollowers({ accountId: ACCT }, { spotify: s1, delayMs: 0, capturedAt: '2026-07-13' });
  const s2 = fakeSpotify({ counts: { AAAAAAAAAAAAAAAAAAAAAA: { followers: 130 } } });
  await refreshPlaylistFollowers({ accountId: ACCT }, { spotify: s2, delayMs: 0, capturedAt: '2026-07-13' });

  const rows = db.prepare('SELECT followers FROM playlist_follower_snapshots WHERE account_id = ?').all(ACCT);
  assert.equal(rows.length, 1, 'still one row for the day');
  assert.equal(rows[0].followers, 130, 'latest-wins within the day');
});
