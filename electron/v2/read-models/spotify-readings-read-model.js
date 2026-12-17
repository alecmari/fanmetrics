'use strict';

// electron/v2/read-models/spotify-readings-read-model.js — the per-song
// Spotify readings the Catalog report (DESIGN-1.6 §5.4 "Catalog report") and
// the release rail need, READ-ONLY (optimize-16 w2a1, unit u24-catalog;
// installed by the w2a1 integrator u2a1-integrate, 2026-09-25).
//
// One row per (release, Spotify capture): the lifetime counter the row stores
// (`streams`) and Spotify's OWN 7-day figure (payload.last7dStreams, falling
// back to payload.signals.streamsByWindow['7d'] — the same read
// weekly-brief-read-model.js `_streamService` does). Nothing is summed,
// normalised or judged here: the renderer computes Rule W, the per-week rate
// between captures and the §4.4 usual through adapters/_shared/usual.js, so
// the heat table and the release page share one definition.
//
// Absent is never zero: a capture that stored no lifetime counter returns
// `streams: null`; a capture without Spotify's own figure returns
// `own7d: null`.

const { tryDb } = require('../db/helpers/db-safe');

function _num(v) {
  if (v == null || v === '' || typeof v === 'boolean') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function _json(s) {
  try { const v = JSON.parse(s || '{}'); return v && typeof v === 'object' ? v : {}; } catch (_) { return {}; }
}

/**
 * loadSpotifyReadings(accountId) →
 *   { ok: true, accountId, readings: [{ releaseId, at, streams, own7d, source }] }
 *   | { ok: false, reason: 'no_db' | 'no_account' }
 * Ordered by capture instant, oldest first. Spotify only (platform_key
 * 'spotify' and its compound 'spotify_N' accounts).
 */
function loadSpotifyReadings(accountId) {
  const db = tryDb();
  if (!db) return { ok: false, reason: 'no_db' };
  const acct = db.prepare('SELECT id FROM accounts WHERE id = ? AND archived_at IS NULL').get(accountId);
  if (!acct) return { ok: false, reason: 'no_account' };
  const rows = db.prepare(`
    SELECT m.release_id AS rid, m.captured_at AS at, m.streams AS s, m.source AS src, m.payload_json AS p
      FROM release_metric_points m
      JOIN releases r ON r.id = m.release_id
     WHERE r.account_id = ?
       AND (m.platform_key = 'spotify' OR m.platform_key LIKE 'spotify\\_%' ESCAPE '\\')
     ORDER BY m.captured_at ASC, m.release_id ASC
  `).all(accountId);
  const readings = rows.map((r) => {
    const p = _json(r.p);
    const own = _num(p.last7dStreams != null ? p.last7dStreams
      : (p.signals && p.signals.streamsByWindow ? p.signals.streamsByWindow['7d'] : null));
    return { releaseId: r.rid, at: String(r.at), streams: _num(r.s), own7d: own, source: r.src || null };
  });
  return { ok: true, accountId, readings };
}

module.exports = { loadSpotifyReadings };
