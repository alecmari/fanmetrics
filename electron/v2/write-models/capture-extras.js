'use strict';

// capture-extras.js — write side for migration 057 (optimize-16 U22).
//
// Homes for data the owner's manual passive captures already receive (Apple
// milestones, radio / playlist placements, Shazam counts, album figures;
// Spotify per-song windowed stats and lifetime totals). Every function:
//   * early-returns null when SQLite never bootstrapped (getDbSafe),
//   * uses parameterized queries only,
//   * is idempotent on the table's UNIQUE key (ON CONFLICT … DO UPDATE — a
//     same-capture re-import refreshes in place, never duplicates),
//   * keeps absent values NULL (never coerced to 0).
// Callers (electron/sync-import) run them inside the commit transaction.

const { getDbSafe } = require('../db/helpers/db-safe');
const { nowIso } = require('../db/helpers/timestamps');
const { jsonStringify } = require('../db/helpers/json');

function _num(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}
function _int(v) {
  const n = _num(v);
  return n == null ? null : Math.round(n);
}
function _str(v) {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  return s ? s : null;
}
function _origin(v) {
  return (typeof v === 'string' && v) ? v : 'passive';
}

// Store G (2026-09-24 optimize-16) — persistence hardening, no new collection.
// A stored time-series can otherwise grow without bound; cap it to the newest
// 400 points (by `.date`, falling back to array order when a point carries
// none) so a long-lived song's series stays a sane size on disk.
const MAX_SERIES_POINTS = 400;
function _capSeries(series, max = MAX_SERIES_POINTS) {
  const list = Array.isArray(series) ? series : [];
  if (list.length <= max) return list;
  const indexed = list.map((p, i) => ({ p, i }));
  indexed.sort((a, b) => {
    const ad = a.p && a.p.date ? String(a.p.date) : '';
    const bd = b.p && b.p.date ? String(b.p.date) : '';
    if (ad !== bd) return ad < bd ? -1 : 1;
    return a.i - b.i; // stable tie-break when dates are absent/equal
  });
  return indexed.slice(-max).map((x) => x.p);
}

// A payload_json over 64 KB is refused outright — never truncated (truncated
// JSON is corrupt JSON). Callers treat a null return as "skip this row".
const MAX_PAYLOAD_BYTES = 64 * 1024;
function _payloadTooLarge(payload) {
  try {
    return Buffer.byteLength(jsonStringify(payload || {}), 'utf8') > MAX_PAYLOAD_BYTES;
  } catch (_) {
    return false;
  }
}

/** Per-song windowed stat (or lifetime total, period 'lifetime'). */
function upsertReleaseWindowStat({ accountId, releaseId, platformKey, capturedAt, period, metric,
  fromDate = null, toDate = null, value = null, previous = null, changePct = null,
  series = [], sourceOrigin = 'passive', payload = {} } = {}) {
  const db = getDbSafe();
  if (!db) return null;
  if (!accountId || !releaseId || !platformKey || !capturedAt || !period || !metric) return null;
  if (_payloadTooLarge(payload)) return null;
  const now = nowIso();
  db.prepare(`
    INSERT INTO release_window_stats
      (account_id, release_id, platform_key, captured_at, period, from_date, to_date, metric,
       value_num, previous_num, change_pct, series_json, source_origin, payload_json, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(account_id, release_id, platform_key, period, metric, captured_at) DO UPDATE SET
      from_date     = excluded.from_date,
      to_date       = excluded.to_date,
      value_num     = COALESCE(excluded.value_num, release_window_stats.value_num),
      previous_num  = COALESCE(excluded.previous_num, release_window_stats.previous_num),
      change_pct    = COALESCE(excluded.change_pct, release_window_stats.change_pct),
      series_json   = excluded.series_json,
      source_origin = excluded.source_origin,
      payload_json  = excluded.payload_json,
      updated_at    = excluded.updated_at
  `).run(accountId, releaseId, platformKey, capturedAt, String(period), _str(fromDate), _str(toDate),
    String(metric), _num(value), _num(previous), _num(changePct),
    jsonStringify(_capSeries(series)), _origin(sourceOrigin), jsonStringify(payload || {}),
    now, now);
  return { ok: true };
}

/** One Apple milestone card, keyed by Apple's insight id (latest observation wins). */
function upsertPlatformMilestone({ accountId, platformKey, insightId, insightType = null, dataSet = null,
  milestoneDate = null, dateText = null, label, textPlain = null, songName = null, songAdamId = null,
  placeName = null, period = '', capturedAt, sourceOrigin = 'passive', payload = {} } = {}) {
  const db = getDbSafe();
  if (!db) return null;
  if (!accountId || !platformKey || !insightId || !_str(label) || !capturedAt) return null;
  if (_payloadTooLarge(payload)) return null;
  const now = nowIso();
  db.prepare(`
    INSERT INTO platform_milestones
      (account_id, platform_key, insight_id, insight_type, data_set, milestone_date, date_text, label,
       text_plain, song_name, song_adam_id, place_name, period, first_captured_at, captured_at,
       source_origin, payload_json, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(account_id, platform_key, insight_id) DO UPDATE SET
      insight_type      = excluded.insight_type,
      data_set          = excluded.data_set,
      milestone_date    = COALESCE(excluded.milestone_date, platform_milestones.milestone_date),
      date_text         = COALESCE(excluded.date_text, platform_milestones.date_text),
      label             = excluded.label,
      text_plain        = excluded.text_plain,
      song_name         = excluded.song_name,
      song_adam_id      = COALESCE(excluded.song_adam_id, platform_milestones.song_adam_id),
      place_name        = excluded.place_name,
      period            = excluded.period,
      first_captured_at = MIN(platform_milestones.first_captured_at, excluded.first_captured_at),
      captured_at       = MAX(platform_milestones.captured_at, excluded.captured_at),
      source_origin     = excluded.source_origin,
      payload_json      = excluded.payload_json,
      updated_at        = excluded.updated_at
  `).run(accountId, platformKey, String(insightId), _str(insightType), _str(dataSet), _str(milestoneDate),
    _str(dateText), _str(label), _str(textPlain), _str(songName), _str(songAdamId), _str(placeName),
    period == null ? '' : String(period), capturedAt, capturedAt, _origin(sourceOrigin),
    jsonStringify(payload || {}), now, now);
  return { ok: true };
}

/** A radio station / playlist that carried the artist or one song in a window. */
function upsertPlatformPlacement({ accountId, platformKey, subjectKey, songAdamId = null, kind,
  externalId = '', name, metric = null, value = null, city = null, region = null, countryCode = null,
  period, windowStart = null, windowEnd = null, capturedAt, sourceOrigin = 'passive', payload = {} } = {}) {
  const db = getDbSafe();
  if (!db) return null;
  if (!accountId || !platformKey || !subjectKey || !kind || !_str(name) || !period || !capturedAt) return null;
  if (_payloadTooLarge(payload)) return null;
  const now = nowIso();
  db.prepare(`
    INSERT INTO platform_placements
      (account_id, platform_key, subject_key, song_adam_id, kind, external_id, name, metric, value_num,
       city, region, country_code, period, window_start, window_end, captured_at, source_origin,
       payload_json, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(account_id, platform_key, subject_key, kind, external_id, name, period, captured_at) DO UPDATE SET
      metric        = excluded.metric,
      value_num     = COALESCE(excluded.value_num, platform_placements.value_num),
      city          = excluded.city,
      region        = excluded.region,
      country_code  = excluded.country_code,
      window_start  = excluded.window_start,
      window_end    = excluded.window_end,
      source_origin = excluded.source_origin,
      payload_json  = excluded.payload_json,
      updated_at    = excluded.updated_at
  `).run(accountId, platformKey, String(subjectKey), _str(songAdamId), String(kind),
    externalId == null ? '' : String(externalId), _str(name), _str(metric), _int(value),
    _str(city), _str(region), _str(countryCode), String(period), _str(windowStart), _str(windowEnd),
    capturedAt, _origin(sourceOrigin), jsonStringify(payload || {}), now, now);
  return { ok: true };
}

/** A Shazam count for the artist or one song, in one window. */
function upsertShazamCount({ accountId, platformKey, subjectKey, songAdamId = null, period, capturedAt,
  value, sourceOrigin = 'passive', payload = {} } = {}) {
  const db = getDbSafe();
  if (!db) return null;
  const v = _int(value);
  // A Shazam row exists only to hold a number. No number → nothing written.
  if (!accountId || !platformKey || !subjectKey || !period || !capturedAt || v == null) return null;
  if (_payloadTooLarge(payload)) return null;
  const now = nowIso();
  db.prepare(`
    INSERT INTO shazam_counts
      (account_id, platform_key, subject_key, song_adam_id, period, captured_at, value_num,
       source_origin, payload_json, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(account_id, platform_key, subject_key, period, captured_at) DO UPDATE SET
      value_num     = excluded.value_num,
      source_origin = excluded.source_origin,
      payload_json  = excluded.payload_json,
      updated_at    = excluded.updated_at
  `).run(accountId, platformKey, String(subjectKey), _str(songAdamId), String(period), capturedAt, v,
    _origin(sourceOrigin), jsonStringify(payload || {}), now, now);
  return { ok: true };
}

/** One album-grid figure (Apple album purchases for a window). */
function upsertCatalogAlbumStat({ accountId, platformKey, albumId, name, releaseDate = null, period,
  metric, value, capturedAt, sourceOrigin = 'passive', payload = {} } = {}) {
  const db = getDbSafe();
  if (!db) return null;
  if (!accountId || !platformKey || !_str(albumId) || !_str(name) || !period || !metric || !capturedAt) return null;
  if (_payloadTooLarge(payload)) return null;
  const now = nowIso();
  db.prepare(`
    INSERT INTO catalog_album_stats
      (account_id, platform_key, album_id, name, release_date, period, metric, value_num, captured_at,
       source_origin, payload_json, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(account_id, platform_key, album_id, period, metric, captured_at) DO UPDATE SET
      name          = excluded.name,
      release_date  = COALESCE(excluded.release_date, catalog_album_stats.release_date),
      value_num     = COALESCE(excluded.value_num, catalog_album_stats.value_num),
      source_origin = excluded.source_origin,
      payload_json  = excluded.payload_json,
      updated_at    = excluded.updated_at
  `).run(accountId, platformKey, _str(albumId), _str(name), _str(releaseDate), String(period), String(metric),
    _int(value), capturedAt, _origin(sourceOrigin), jsonStringify(payload || {}), now, now);
  return { ok: true };
}

module.exports = {
  upsertReleaseWindowStat,
  upsertPlatformMilestone,
  upsertPlatformPlacement,
  upsertShazamCount,
  upsertCatalogAlbumStat,
};
