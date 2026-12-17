'use strict';

// presentation/data-through.js — the day a release reading's data runs
// through, when it was read and by which Mac (1.9 Plan E, task 6, N2).
//
// `captured_at` means a different day per collector (RECENTER-2026-10-06
// findings, streaming 1) and is part of the release_metric_points key, so it
// cannot change. The facts below live in the row's payload_json instead (no
// new column: the sync hashes include column names). Rows written before this
// are never rewritten; dataThroughFacts reads them by the same rule table.
//
// DATA_THROUGH_RULES, by folded service key (checked against the collectors):
//   reported  the service states the day (Spotify meta latest-date, Apple
//             latest_data / KPI end date);
//   assumed   the collector assumes yesterday (Amazon, Pandora: UTC yesterday);
//   read-day  a live counter read that day (YouTube Music, SoundCloud: UTC
//             day of the scrape).
// An import, or a service with no rule, has no data-through day (null).

const { baseStreamingPlatform } = require('./platform-registry');
const { readingSource } = require('./reading-source');

const DATA_THROUGH_RULES = Object.freeze({
  spotify: 'reported',
  applemusic: 'reported',
  amazon: 'assumed',
  pandora: 'assumed',
  youtubemusic: 'read-day',
  soundcloud: 'read-day',
});

// Weakest last: a day the service stated beats one the collector assumed,
// which beats a counter read that day; an unknown basis is weakest of all.
const BASIS_ORDER = Object.freeze(['reported', 'assumed', 'read-day', null]);

const STAMP_KEYS = Object.freeze(['dataThrough', 'dataThroughBasis', 'readAt', 'readBy']);

const _has = (o, k) => o != null && Object.prototype.hasOwnProperty.call(o, k) && o[k] !== undefined;

function _day(v) {
  const s = v == null ? '' : String(v);
  return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : null;
}

function _instant(now) {
  if (now instanceof Date && Number.isFinite(now.getTime())) return now.toISOString();
  if (typeof now === 'string' && now && Number.isFinite(Date.parse(now))) return new Date(now).toISOString();
  return new Date().toISOString();
}

// { dataThrough, dataThroughBasis } by the rule table; both null for an import
// or a service with no rule.
function _ruleFacts(platformKey, capturedAt, source, payload) {
  const basis = Object.prototype.hasOwnProperty.call(DATA_THROUGH_RULES, baseStreamingPlatform(platformKey))
    ? DATA_THROUGH_RULES[baseStreamingPlatform(platformKey)] : null;
  if (!basis || readingSource({ source, payload: payload || {} }) === 'imported') {
    return { dataThrough: null, dataThroughBasis: null };
  }
  const day = _day(capturedAt);
  return { dataThrough: day, dataThroughBasis: day ? basis : null };
}

/**
 * stampReading({ platformKey, capturedAt, source, payload, now, readBy }) → payload
 *
 * A new payload with dataThrough (YYYY-MM-DD), dataThroughBasis, readAt (ISO
 * instant) and readBy (this Mac's peer_id; absent when there is none). A key
 * the caller already set is kept. An import, or a service with no rule, gets
 * no dataThrough / dataThroughBasis.
 */
function stampReading({ platformKey, capturedAt, source = null, payload = null, now = null, readBy = null } = {}) {
  const base = payload && typeof payload === 'object' ? payload : {};
  const out = { ...base };
  const rule = _ruleFacts(platformKey, capturedAt, source, base);
  if (!_has(out, 'dataThrough') && rule.dataThrough) out.dataThrough = rule.dataThrough;
  if (!_has(out, 'dataThroughBasis') && rule.dataThroughBasis) out.dataThroughBasis = rule.dataThroughBasis;
  if (!_has(out, 'readAt')) out.readAt = _instant(now);
  if (!_has(out, 'readBy') && typeof readBy === 'string' && readBy) out.readBy = readBy;
  return out;
}

function _payloadOf(row) {
  if (row.payload && typeof row.payload === 'object') return row.payload;
  if (typeof row.payload_json !== 'string' || !row.payload_json) return {};
  try {
    const v = JSON.parse(row.payload_json);
    return v && typeof v === 'object' ? v : {};
  } catch (_) {
    return {};
  }
}

/**
 * dataThroughFacts(row) → { dataThrough, dataThroughBasis, readAt, readBy }
 *
 * row: a release_metric_points row ({ platform_key, captured_at, source,
 * payload_json } or with `payload` already parsed). Stored payload keys win;
 * a row without them (written before 1.9) gets dataThrough and
 * dataThroughBasis from the rule table and null read facts. Unknown is null.
 */
function dataThroughFacts(row) {
  if (!row || typeof row !== 'object') return { dataThrough: null, dataThroughBasis: null, readAt: null, readBy: null };
  const p = _payloadOf(row);
  const rule = _ruleFacts(row.platform_key, row.captured_at, row.source, p);
  const str = (k) => (typeof p[k] === 'string' && p[k] ? p[k] : null);
  const storedBasis = BASIS_ORDER.includes(p.dataThroughBasis) && p.dataThroughBasis ? p.dataThroughBasis : null;
  return {
    dataThrough: _day(str('dataThrough')) || rule.dataThrough,
    dataThroughBasis: storedBasis || rule.dataThroughBasis,
    readAt: str('readAt'),
    readBy: str('readBy'),
  };
}

/**
 * weakestBasis(list) → 'reported' | 'assumed' | 'read-day' | null
 * Order reported, assumed, read-day, null; the last one present wins. An
 * unknown word counts as null. An empty list is null.
 */
function weakestBasis(list) {
  let worst = -1;
  for (const v of (Array.isArray(list) ? list : [])) {
    let i = BASIS_ORDER.indexOf(v == null ? null : v);
    if (i < 0) i = BASIS_ORDER.length - 1;
    if (i > worst) worst = i;
  }
  return worst < 0 ? null : BASIS_ORDER[worst];
}

module.exports = { DATA_THROUGH_RULES, STAMP_KEYS, stampReading, dataThroughFacts, weakestBasis };
