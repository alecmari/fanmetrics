'use strict';

// held-capture-figures.js — write side for migration 061 (optimize-16 held
// data write D6, owner approval 2026-09-27).
//
// Homes for figures the owner's manual captures ALREADY RECEIVE but the import
// used to drop. Nothing here collects anything; callers hand in values from a
// payload the capture already produced. Every function:
//   * early-returns null when SQLite never bootstrapped (getDbSafe),
//   * uses parameterized queries only,
//   * is idempotent on its table's UNIQUE key,
//   * keeps an absent value NULL (or writes no row) — never a coerced 0.
// sync-import callers run these inside the commit's withTransaction (under
// LOCK_RELEASES(accountId), held by the IPC handler); the comment mirror runs
// them inside mirror() after the JSON comment file's atomic write.

const { getDbSafe } = require('../db/helpers/db-safe');
const { nowIso } = require('../db/helpers/timestamps');
const { jsonStringify } = require('../db/helpers/json');

function _num(v) {
  if (v === null || v === undefined || v === '' || typeof v === 'boolean') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}
function _int(v) {
  const n = _num(v);
  return n == null ? null : Math.round(n);
}
function _origin(v) { return (typeof v === 'string' && v) ? v : 'passive'; }
function _day(v) {
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(String(v || ''));
  return m ? m[1] : null;
}

// Same series cap as the 057 write model (a stored series stays a sane size).
const MAX_SERIES_POINTS = 400;
function _series(series) {
  const list = (Array.isArray(series) ? series : [])
    .filter((p) => p && p.date)
    .map((p) => ({ date: String(p.date), value: _num(p.value) }));
  return list.length > MAX_SERIES_POINTS ? list.slice(-MAX_SERIES_POINTS) : list;
}

/**
 * One account-level windowed figure (Spotify 7d/28d/12mo account stats, Apple
 * average daily listeners / radio spins / purchases, Pandora per-window
 * figures). Latest-wins within the same capture date (a re-import refreshes in
 * place). No row when the platform sent no figure at all.
 */
function upsertAccountWindowStat({ accountId, platformKey, capturedAt, period, metric,
  fromDate = null, toDate = null, value = null, previous = null, changePct = null,
  series = [], sourceOrigin = 'passive', payload = {} } = {}) {
  const db = getDbSafe();
  if (!db) return null;
  const day = _day(capturedAt);
  if (!accountId || !platformKey || !day || !period || !metric) return null;
  const v = _num(value);
  const prev = _num(previous);
  const pts = _series(series);
  if (v == null && prev == null && pts.length === 0) return null; // absent is not zero
  const now = nowIso();
  db.prepare(`
    INSERT INTO account_window_stats
      (account_id, platform_key, captured_at, period, from_date, to_date, metric,
       value_num, previous_num, change_pct, series_json, source_origin, payload_json,
       created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(account_id, platform_key, period, metric, captured_at) DO UPDATE SET
      from_date     = excluded.from_date,
      to_date       = excluded.to_date,
      value_num     = excluded.value_num,
      previous_num  = excluded.previous_num,
      change_pct    = excluded.change_pct,
      series_json   = excluded.series_json,
      source_origin = excluded.source_origin,
      payload_json  = excluded.payload_json,
      updated_at    = excluded.updated_at
  `).run(accountId, platformKey, day, String(period), fromDate || null, toDate || null,
    String(metric), v, prev, _num(changePct), jsonStringify(pts), _origin(sourceOrigin),
    jsonStringify(payload), now, now);
  return { ok: true };
}

const AGE_GENDER_KEYS = new Set(['female', 'male', 'non_binary', 'unknown']);

/**
 * One (age band, gender) listener count. `period` '' = window not recorded.
 * Latest-wins within the same capture date + window.
 */
function upsertAudienceAgeGender({ accountId, platformKey, capturedAt, period = '',
  ageBand, gender, listeners = null, sourceOrigin = 'passive', payload = {} } = {}) {
  const db = getDbSafe();
  if (!db) return null;
  const day = _day(capturedAt);
  if (!accountId || !platformKey || !day || !ageBand || !AGE_GENDER_KEYS.has(gender)) return null;
  const n = _int(listeners);
  if (n == null) return null; // Spotify sent no count for this cell — no row
  const now = nowIso();
  db.prepare(`
    INSERT INTO audience_age_gender
      (account_id, platform_key, captured_at, period, age_band, gender, listeners,
       source_origin, payload_json, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(account_id, platform_key, captured_at, period, age_band, gender) DO UPDATE SET
      listeners     = excluded.listeners,
      source_origin = excluded.source_origin,
      payload_json  = excluded.payload_json,
      updated_at    = excluded.updated_at
  `).run(accountId, platformKey, day, period == null ? '' : String(period), String(ageBand),
    gender, n, _origin(sourceOrigin), jsonStringify(payload), now, now);
  return { ok: true };
}

/**
 * Spotify's songs-list "saves, last 28 days" for one song, into the 057
 * release_window_stats slot (period 'last_28_days', metric 'saves') — never
 * the lifetime release_metric_points.saves column. A song page's own row for
 * the same key (payload source other than 'songs list') is never overwritten;
 * a songs-list row is refreshed by a same-date re-import.
 */
function upsertReleaseSaves28d({ accountId, releaseId, platformKey = 'spotify', capturedAt,
  value, sourceOrigin = 'passive' } = {}) {
  const db = getDbSafe();
  if (!db) return null;
  const day = _day(capturedAt);
  if (!accountId || !releaseId || !platformKey || !day) return null;
  const v = _num(value);
  if (v == null) return null;
  const now = nowIso();
  const res = db.prepare(`
    INSERT INTO release_window_stats
      (account_id, release_id, platform_key, captured_at, period, from_date, to_date, metric,
       value_num, previous_num, change_pct, series_json, source_origin, payload_json,
       created_at, updated_at)
    VALUES (?, ?, ?, ?, 'last_28_days', NULL, NULL, 'saves', ?, NULL, NULL, '[]', ?, ?, ?, ?)
    ON CONFLICT(account_id, release_id, platform_key, period, metric, captured_at) DO UPDATE SET
      value_num     = excluded.value_num,
      source_origin = excluded.source_origin,
      updated_at    = excluded.updated_at
    WHERE json_extract(release_window_stats.payload_json, '$.source') = 'songs list'
  `).run(accountId, releaseId, platformKey, day, v, _origin(sourceOrigin),
    jsonStringify({ source: 'songs list', from: 'signals.saves28d' }), now, now);
  return { ok: true, changed: Number(res && res.changes) > 0 };
}

// Strip query / fragment and trailing '/' — the same key 061's seed uses, so a
// capture reading and the seed for one playlist share playlist_url. Spotify
// playlist ids are case-sensitive, so the URL is NOT lower-cased.
function normalizePlaylistUrl(url) {
  if (typeof url !== 'string') return null;
  let u = url.trim();
  const q = u.indexOf('?');
  if (q >= 0) u = u.slice(0, q);
  const h = u.indexOf('#');
  if (h >= 0) u = u.slice(0, h);
  u = u.replace(/\/+$/, '');
  return /open\.spotify\.com\/playlist\/[A-Za-z0-9]+$/.test(u) ? u : null;
}

/**
 * One dated playlist size seen on a Daily Playlists capture, into
 * playlist_follower_snapshots (041) with source 'capture'. Day-grain: a later
 * capture on the same day refreshes its own reading, but never overwrites a
 * reading from another source (the Web API refresh, or the 061 seed).
 */
function upsertCapturePlaylistSize({ accountId, playlistUrl, playlistName = null, followers,
  capturedAt } = {}) {
  const db = getDbSafe();
  if (!db) return null;
  const url = normalizePlaylistUrl(playlistUrl);
  const day = _day(capturedAt);
  const n = _int(followers);
  if (!accountId || !url || !day || n == null) return null;
  const id = url.slice(url.lastIndexOf('/') + 1);
  const res = db.prepare(`
    INSERT INTO playlist_follower_snapshots
      (account_id, platform_key, playlist_url, playlist_id, playlist_name, followers, source, captured_at)
    VALUES (?, 'spotify', ?, ?, ?, ?, 'capture', ?)
    ON CONFLICT(account_id, playlist_url, captured_at) DO UPDATE SET
      followers     = excluded.followers,
      playlist_name = COALESCE(excluded.playlist_name, playlist_follower_snapshots.playlist_name)
    WHERE playlist_follower_snapshots.source = 'capture'
  `).run(accountId, url, id, playlistName || null, n, day);
  return { ok: true, changed: Number(res && res.changes) > 0 };
}

/**
 * One post's comment-read outcome. Insert-only: a past read never changes.
 */
function insertCommentCaptureOutcome({ accountId, platformKey, basePlatform, externalPostId,
  postUrl = null, capturedAt, runId = null, reportedCount = null, readCount = null,
  stopReason = null, skippedReason = null, truncated = null, source = 'comments_mirror',
  payload = {} } = {}) {
  const db = getDbSafe();
  if (!db) return null;
  if (!accountId || !platformKey || !basePlatform || externalPostId == null
    || externalPostId === '' || !capturedAt) return null;
  let stop = null;
  if (typeof stopReason === 'string' && stopReason.trim()) {
    stop = stopReason.split('\n')[0].slice(0, 500);
  }
  const res = db.prepare(`
    INSERT INTO comment_capture_outcomes
      (account_id, platform_key, base_platform, external_post_id, post_url, captured_at, run_id,
       reported_count, read_count, stop_reason, skipped_reason, truncated, source, payload_json,
       created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(account_id, platform_key, external_post_id, captured_at) DO NOTHING
  `).run(accountId, platformKey, basePlatform, String(externalPostId), postUrl || null,
    String(capturedAt), runId || null, _int(reportedCount), _int(readCount), stop,
    (typeof skippedReason === 'string' && skippedReason) ? skippedReason : null,
    truncated === true ? 1 : (truncated === false ? 0 : null),
    source, jsonStringify(payload), nowIso());
  return { ok: true, inserted: Number(res && res.changes) > 0 };
}

module.exports = {
  upsertAccountWindowStat,
  upsertAudienceAgeGender,
  upsertReleaseSaves28d,
  upsertCapturePlaylistSize,
  insertCommentCaptureOutcome,
  normalizePlaylistUrl,
};
