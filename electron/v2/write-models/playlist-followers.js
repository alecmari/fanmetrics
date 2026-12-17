'use strict';

const { getDbSafe } = require('../db/helpers/db-safe');
const { sanitizeBindParams } = require('./bind-sanitizer');

// playlist_follower_snapshots (migration 041) is the HISTORY layer for the
// follower counts of playlists an artist's pitches were accepted onto. It is
// SEPARATE from pitch_submissions.playlist_saves (a single mutable "current"
// scalar that is overwritten in place). Here we APPEND one dated snapshot per
// (account, playlist, day); the refresh flow fetches counts from the Spotify
// Web API and lands them via upsertPlaylistFollowerSnapshot.
//
// DAY-GRAIN INSERT-ONLY: captured_at is a DATE ('YYYY-MM-DD') and the UNIQUE key
// is (account_id, playlist_url, captured_at). A re-run on the same day UPDATEs
// the row's followers to the fresher value (latest-wins within the day); a run
// on a new day INSERTs a new dated point. followers is NOT NULL — a failed fetch
// writes no row (honest absence, never a fabricated 0).

// Accepted pitches only. The canonical pitch_submissions status vocabulary is
// pending|accepted|rejected (electron/capture/contract.js normalizePitchStatus
// maps every platform's raw status — Groover 'share', SubmitHub 'Approved',
// Daily Playlists 'accepted' — onto exactly these three). 'accepted' is the sole
// placed/accepted variant, so filtering LOWER(status)='accepted' is the honest
// definition of "a playlist a pitch was accepted onto".
const ACCEPTED_STATUS = 'accepted';

// Match the Spotify playlist URL shapes the three shapers store (groover.js,
// submithub.js, dailyplaylists.js all persist open.spotify.com/playlist/<id>).
const SPOTIFY_PLAYLIST_URL_LIKE = '%open.spotify.com/playlist/%';

// Modest serial delay between per-playlist Spotify calls (rate-limit courtesy).
const REFRESH_DELAY_MS = 250;

function _todayDate() {
  return new Date().toISOString().slice(0, 10); // 'YYYY-MM-DD'
}

// Normalize any ISO/date-ish string to day granularity; fall back to today.
function _dayGrain(value) {
  if (typeof value === 'string' && value.trim()) {
    // Accept both 'YYYY-MM-DD' and full ISO 'YYYY-MM-DDTHH:mm:ss.sssZ'.
    const m = value.trim().match(/^(\d{4}-\d{2}-\d{2})/);
    if (m) return m[1];
  }
  return _todayDate();
}

/**
 * Upsert one dated playlist-follower snapshot. Insert-only-per-day: on conflict
 * of the day-grain UNIQUE key (account_id, playlist_url, captured_at) the
 * followers value is updated to the fresher number (and playlist_id / name /
 * source refreshed). Returns { ok:true, inserted } or null when SQLite is
 * unavailable or a required argument is missing/invalid.
 *
 * @param {object} opts
 * @param {string}  opts.accountId     - UUID of the owning account (required)
 * @param {string}  opts.playlistUrl   - canonical playlist URL (required, UNIQUE key)
 * @param {number}  opts.followers     - followers.total (required, NOT NULL)
 * @param {string} [opts.platformKey]  - default 'spotify'
 * @param {string} [opts.playlistId]   - parsed Spotify id (nullable)
 * @param {string} [opts.playlistName]
 * @param {string} [opts.source]       - default 'api'
 * @param {string} [opts.capturedAt]   - ISO or 'YYYY-MM-DD'; normalized to day-grain (default today)
 */
function upsertPlaylistFollowerSnapshot(rawOpts = {}) {
  const {
    accountId,
    playlistUrl,
    followers,
    platformKey = 'spotify',
    playlistId = null,
    playlistName = null,
    source = 'api',
    capturedAt = null,
  } = sanitizeBindParams(rawOpts, 'upsertPlaylistFollowerSnapshot');

  const db = getDbSafe();
  if (!db) return null;
  if (!accountId || !playlistUrl) return null;

  // followers is NOT NULL — reject a missing/non-numeric count rather than
  // fabricate a 0. (Honest absence: no snapshot row for a failed fetch.)
  const followersNum = Number(followers);
  if (followers == null || !Number.isFinite(followersNum)) return null;

  const day = _dayGrain(capturedAt);

  const existing = db.prepare(
    'SELECT id FROM playlist_follower_snapshots WHERE account_id = ? AND playlist_url = ? AND captured_at = ? LIMIT 1'
  ).get(accountId, playlistUrl, day);

  db.prepare(`
    INSERT INTO playlist_follower_snapshots
      (account_id, platform_key, playlist_url, playlist_id, playlist_name,
       followers, source, captured_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(account_id, playlist_url, captured_at) DO UPDATE SET
      followers     = excluded.followers,
      playlist_id   = COALESCE(excluded.playlist_id, playlist_id),
      playlist_name = COALESCE(excluded.playlist_name, playlist_name),
      platform_key  = excluded.platform_key,
      source        = excluded.source
  `).run(
    accountId, platformKey, playlistUrl, playlistId, playlistName,
    Math.trunc(followersNum), source, day
  );

  return { ok: true, inserted: !existing };
}

/**
 * List the DISTINCT accepted-pitch Spotify playlists for an account, from
 * pitch_submissions. Read-only helper shared by the refresh flow (and tests).
 *
 * @param {string} accountId
 * @returns {Array<{ playlistUrl: string, playlistName: string|null }>}
 */
function listAcceptedSpotifyPlaylists(accountId) {
  const db = getDbSafe();
  if (!db || !accountId) return [];
  // MAX(playlist_name) picks a non-NULL display name when one exists among the
  // rows that share a url. GROUP BY url dedups pitches for the same playlist.
  return db.prepare(`
    SELECT playlist_url AS playlistUrl,
           MAX(playlist_name) AS playlistName
      FROM pitch_submissions
     WHERE account_id = ?
       AND LOWER(status) = ?
       AND playlist_url LIKE ?
     GROUP BY playlist_url
     ORDER BY playlist_url ASC
  `).all(accountId, ACCEPTED_STATUS, SPOTIFY_PLAYLIST_URL_LIKE);
}

const _sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Refresh follower counts for every accepted-pitch Spotify playlist of an
 * account and upsert a dated snapshot for each. Serial with a modest delay,
 * per-playlist failures tolerated (one bad playlist never aborts the batch),
 * and an honest early-out when Spotify credentials are absent.
 *
 * @param {{ accountId: string }} opts
 * @param {object} [deps] - injectable for tests:
 *   deps.spotify         - { isConfigured, getPlaylistStats, parsePlaylistId }
 *                          (defaults to electron/spotify/client)
 *   deps.delayMs         - override REFRESH_DELAY_MS (tests pass 0)
 *   deps.capturedAt      - override the snapshot day (tests pin a date)
 * @returns {Promise<{ ok:true, total, refreshed, failed, skipped,
 *   results: Array<{ playlistUrl, playlistId, status, followers?, error? }> }
 *   | { ok:false, error:string }>}
 */
async function refreshPlaylistFollowers({ accountId } = {}, deps = {}) {
  const db = getDbSafe();
  if (!db) return { ok: false, error: 'db-unavailable' };
  if (!accountId) return { ok: false, error: 'invalid-args' };

  const spotify = deps.spotify || require('../../spotify/client');
  const parsePlaylistId = spotify.parsePlaylistId || require('../../spotify/client').parsePlaylistId;
  const delayMs = deps.delayMs != null ? deps.delayMs : REFRESH_DELAY_MS;
  const capturedAt = deps.capturedAt || null;

  // Honest early-out: no credentials → do not pretend to refresh.
  if (typeof spotify.isConfigured === 'function' && !spotify.isConfigured()) {
    return { ok: false, error: 'spotify_not_configured' };
  }

  const playlists = listAcceptedSpotifyPlaylists(accountId);

  const results = [];
  let refreshed = 0;
  let failed = 0;
  let skipped = 0;

  for (let i = 0; i < playlists.length; i++) {
    const { playlistUrl, playlistName } = playlists[i];
    const playlistId = parsePlaylistId(playlistUrl);

    // Unparseable Spotify URL → skip honestly (no fetch, no row).
    if (!playlistId) {
      skipped++;
      results.push({ playlistUrl, playlistId: null, status: 'skipped', error: 'unparseable_url' });
      continue;
    }

    let stats;
    try {
      stats = await spotify.getPlaylistStats(playlistId);
    } catch (err) {
      // The client is contracted never to throw, but stay defensive so one bad
      // call cannot abort the whole batch.
      stats = { error: (err && err.message) || 'spotify_unexpected_error' };
    }

    if (!stats || stats.error) {
      failed++;
      results.push({ playlistUrl, playlistId, status: 'failed', error: (stats && stats.error) || 'unknown_error' });
    } else {
      upsertPlaylistFollowerSnapshot({
        accountId,
        playlistUrl,
        playlistId,
        playlistName: stats.name || playlistName || null,
        followers: stats.followers,
        source: 'api',
        capturedAt,
      });
      refreshed++;
      results.push({ playlistUrl, playlistId, status: 'ok', followers: stats.followers });
    }

    // Modest delay between calls (skip after the last one and when disabled).
    if (delayMs > 0 && i < playlists.length - 1) {
      await _sleep(delayMs);
    }
  }

  return { ok: true, total: playlists.length, refreshed, failed, skipped, results };
}

module.exports = {
  upsertPlaylistFollowerSnapshot,
  listAcceptedSpotifyPlaylists,
  refreshPlaylistFollowers,
};
