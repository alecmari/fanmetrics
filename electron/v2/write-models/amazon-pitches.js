'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// amazon-pitches — write/read model for the Amazon Music for Artists editorial
// ALBUM-PITCH ledger (migration 020, table amazon_album_pitches).
//
// AMAZON-ONLY. This is deliberately separate from pitch_submissions (the
// Groover/SubmitHub/DailyPlaylists curator-pitch model): Amazon's first-party
// editorial album-pitch has no curator/playlist/credits, a different status
// vocabulary, and an album-ASIN identity that the sync-import isUnresolvedAsinTitle
// guard would reject as an unresolved title. Keeping it in its own table keeps the
// playlisting KPIs honest and the two domains cleanly separated.
//
// Source: electron/capture/shapers/amazon.js → payload.signals.pitchAlbums →
// electron/sync-import/index.js (amazon branch) → upsertAmazonAlbumPitch.
// LATEST-WINS upsert keyed by (account_id, album_key, pitch_date).
// ─────────────────────────────────────────────────────────────────────────────

const { getDbSafe } = require('../db/helpers/db-safe');
const { jsonStringify } = require('../db/helpers/json');

// Stable album identity for the UNIQUE key: the ASIN when present, else the
// normalized (lowercased, whitespace-collapsed) title. Returns null when neither
// is usable so the caller can skip the row rather than fabricate a husk.
function _albumKey({ albumAsin, albumTitle }) {
  if (albumAsin != null && String(albumAsin).trim()) return String(albumAsin).trim();
  if (albumTitle != null && String(albumTitle).trim()) {
    return String(albumTitle).trim().toLowerCase().replace(/\s+/g, ' ');
  }
  return null;
}

/**
 * Upsert one Amazon album-pitch row (latest-wins). Returns { ok: true } or null
 * when SQLite is unavailable or the row lacks an account + album identity.
 *
 * @param {object} opts
 * @param {string}  opts.accountId       - owning account UUID (required)
 * @param {string} [opts.albumAsin]      - Amazon album ASIN
 * @param {string} [opts.albumTitle]     - human album title (hydrate-resolved)
 * @param {string} [opts.status]         - canonical 'pending' | 'accepted' | 'rejected'
 * @param {string} [opts.statusRaw]      - Amazon's own status token, verbatim
 * @param {string} [opts.pitchDate]      - platform pitch/submission date
 * @param {string} [opts.editorialNotes] - editorial program notes
 * @param {string}  opts.capturedAt      - data-through date (required)
 * @param {string} [opts.source]         - 'passive' (capture) by default
 * @param {object} [opts.payload]        - extra data (the raw pitch record) as JSON
 */
function upsertAmazonAlbumPitch({
  accountId,
  albumAsin = null,
  albumTitle = null,
  status = null,
  statusRaw = null,
  pitchDate = null,
  editorialNotes = null,
  capturedAt,
  source = 'passive',
  payload = {},
} = {}) {
  const db = getDbSafe();
  if (!db) return null;
  const albumKey = _albumKey({ albumAsin, albumTitle });
  if (!accountId || !albumKey || !capturedAt) return null;

  // pitch_date is part of the UNIQUE key — normalize null to '' so SQLite's
  // ON CONFLICT actually fires on a same-pitch re-capture (NULLs are DISTINCT).
  const keyPitchDate = pitchDate == null ? '' : pitchDate;

  db.prepare(`
    INSERT INTO amazon_album_pitches
      (account_id, album_asin, album_title, album_key, status, status_raw,
       pitch_date, editorial_notes, captured_at, source, payload_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(account_id, album_key, pitch_date)
    DO UPDATE SET
      album_asin      = excluded.album_asin,
      album_title     = excluded.album_title,
      status          = excluded.status,
      status_raw      = excluded.status_raw,
      editorial_notes = excluded.editorial_notes,
      captured_at     = excluded.captured_at,
      source          = excluded.source,
      payload_json    = excluded.payload_json
  `).run(
    accountId, albumAsin, albumTitle, albumKey, status, statusRaw,
    keyPitchDate, editorialNotes, capturedAt, source, jsonStringify(payload)
  );

  return { ok: true };
}

/**
 * List the Amazon album-pitch rows for an account, newest pitch first.
 * Read helper for tests + any future display surface; returns [] when SQLite is
 * unavailable or no rows exist.
 *
 * @param {{ accountId: string }} opts
 * @returns {Array<object>}
 */
function listAmazonAlbumPitches({ accountId } = {}) {
  const db = getDbSafe();
  if (!db || !accountId) return [];
  return db.prepare(`
    SELECT album_asin, album_title, status, status_raw, pitch_date,
           editorial_notes, captured_at, source
      FROM amazon_album_pitches
     WHERE account_id = ?
     ORDER BY IFNULL(pitch_date, '') DESC, album_title ASC
  `).all(accountId);
}

module.exports = { upsertAmazonAlbumPitch, listAmazonAlbumPitches };
