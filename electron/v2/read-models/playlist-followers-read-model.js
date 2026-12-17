'use strict';

// Playlist follower trends read model (migration 041).
//
// Returns the weekly follower-count history of the Spotify playlists an artist's
// pitches were accepted onto, from `playlist_follower_snapshots`. ARTIST-LEVEL:
// keys on account_id, never persona-scoped (pitches/playlisting are account-
// scoped per CLAUDE.md + CONTRACT 2).
//
// House conventions (mirrored from playlisting-read-model / discography-read-model):
//  - `tryDb()` swallows a missing/un-bootstrapped DB and returns null.
//  - Every early-exit returns a FRESH spread of a frozen EMPTY (never the frozen
//    object itself) so a caller cannot mutate shared state.
//  - Synchronous, parameterized SQL only. No async, no string-built SQL.
//  - Honest signals: latest followers, delta vs the previous snapshot, and a
//    `singlePoint` flag when only one snapshot exists (no delta is computable).
//
// Source table (migration 041): playlist_follower_snapshots
// Write-model: electron/v2/write-models/playlist-followers.js (not owned here)

const { tryDb } = require('../db/helpers/db-safe');

// Frozen EMPTY VM. Early-exit paths return a fresh spread so the renderer adapter
// can destructure without null-guarding every field.
const EMPTY_TRENDS = Object.freeze({
  playlists: Object.freeze([]),
});

/**
 * loadPlaylistFollowerTrends(accountId) → { playlists: [...] }
 *
 * Per playlist (keyed by playlist_url):
 *   - playlistUrl, playlistId, playlistName, platformKey
 *   - latest      : followers at the most recent snapshot
 *   - latestAt    : captured_at of that snapshot ('YYYY-MM-DD')
 *   - previous    : followers at the prior snapshot (null when only one point)
 *   - delta       : latest - previous (null when only one point)
 *   - singlePoint : true when only ONE snapshot exists (delta not computable)
 *   - series      : [{ capturedAt, followers }] ascending by date
 *
 * Playlists are ordered by latest followers DESC, then name/url for stability.
 * Returns a frozen EMPTY spread when the DB is unavailable or the account is
 * missing/archived.
 *
 * @param {string} accountId - UUID of the owning account (required)
 * @returns {{ playlists: Array }}
 */
function loadPlaylistFollowerTrends(accountId) {
  const db = tryDb();
  if (!db) return { ...EMPTY_TRENDS };
  if (!accountId) return { ...EMPTY_TRENDS };

  const account = db.prepare(
    'SELECT id FROM accounts WHERE id = ? AND archived_at IS NULL'
  ).get(accountId);
  if (!account) return { ...EMPTY_TRENDS };

  // Pull every snapshot for the account, date-ascending, so the last row per
  // playlist is the latest and series build in order in one pass.
  const rows = db.prepare(`
    SELECT playlist_url, playlist_id, playlist_name, platform_key,
           followers, captured_at
      FROM playlist_follower_snapshots
     WHERE account_id = ?
     ORDER BY playlist_url ASC, captured_at ASC, id ASC
  `).all(accountId);

  if (!rows.length) return { ...EMPTY_TRENDS };

  const byUrl = new Map(); // playlist_url → aggregate
  for (const r of rows) {
    let agg = byUrl.get(r.playlist_url);
    if (!agg) {
      agg = {
        playlistUrl: r.playlist_url,
        playlistId: r.playlist_id != null ? r.playlist_id : null,
        playlistName: r.playlist_name != null ? r.playlist_name : null,
        platformKey: r.platform_key || 'spotify',
        series: [],
      };
      byUrl.set(r.playlist_url, agg);
    }
    // Prefer a non-null id/name if a later row carries one the first lacked.
    if (agg.playlistId == null && r.playlist_id != null) agg.playlistId = r.playlist_id;
    if (agg.playlistName == null && r.playlist_name != null) agg.playlistName = r.playlist_name;
    agg.series.push({
      capturedAt: r.captured_at,
      followers: r.followers != null ? Number(r.followers) : null,
    });
  }

  const playlists = [];
  for (const agg of byUrl.values()) {
    const series = agg.series; // already ascending
    const n = series.length;
    const latestPoint = series[n - 1];
    const prevPoint = n >= 2 ? series[n - 2] : null;

    const latest = latestPoint ? latestPoint.followers : null;
    const previous = prevPoint ? prevPoint.followers : null;
    const singlePoint = n < 2;
    // Delta only when we have two real points (honest null on a single point).
    const delta = (!singlePoint && latest != null && previous != null)
      ? latest - previous
      : null;

    playlists.push({
      playlistUrl: agg.playlistUrl,
      playlistId: agg.playlistId,
      playlistName: agg.playlistName,
      platformKey: agg.platformKey,
      latest,
      latestAt: latestPoint ? latestPoint.capturedAt : null,
      previous,
      delta,
      singlePoint,
      series,
    });
  }

  // Stable order: biggest playlists first, then name, then url.
  playlists.sort((a, b) =>
    ((b.latest || 0) - (a.latest || 0)) ||
    String(a.playlistName || '').localeCompare(String(b.playlistName || '')) ||
    String(a.playlistUrl).localeCompare(String(b.playlistUrl))
  );

  return { playlists };
}

module.exports = { loadPlaylistFollowerTrends, EMPTY_TRENDS };
