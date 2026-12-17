'use strict';

// D18 corrections seam: daily_snapshots is read RAW here by design — payload_json live fields (super listeners), never a follower value (allow-list: tests/opt-b5b-corrected-everywhere.test.js).

// B4 · Spotify SUPER LISTENERS — read model (S9 §5 backend units, 2026-08-26 audit).
//
// WHAT THIS IS. Spotify for Artists reports a "super listeners" count. The value
// has been landing in `daily_snapshots.payload_json.super_listeners` since
// Nov 2023 (CSV audience-timeline imports write it — electron/csv-import/parsers/
// spotify.js), but nothing has ever READ it. This model types it out of the JSON
// blob and returns a dated series. No migration: the data is already persisted,
// only unread, so a typed column would be a rewrite of history for no new fact.
//
// SINGLE-PLATFORM BY CONSTRUCTION (S9 §8, single-service rules). Super listeners
// is a Spotify-proprietary metric with no counterpart anywhere else; pooling it
// with another platform's number would be a category error, not a rounding one.
// So the SHAPE refuses the pool rather than merely warning against it:
//   - the function is `loadSpotifySuperListeners` — there is no platform
//     parameter to pass something else through;
//   - `platform` is the literal string 'spotify' on the VM, not a key of a map;
//   - points carry NO platform field, so an array of them from two sources
//     cannot be concatenated into anything meaningful;
//   - there is no total/average field to sum against.
// A caller that wants a cross-platform series has to invent the platform
// dimension itself, which is the point.
//
// COMPOUND CONNECTIONS. An artist may hold more than one Spotify connection
// (`platform_key` = 'spotify', 'spotify_2', …). Those are DIFFERENT audiences.
// The model reads exactly ONE of them (the connection with the most observations
// by default, or `opts.connectionKey`) and names the others in
// `otherConnectionKeys` so a surface can offer a switch. It never sums them.
//
// HONESTY (S9 H-2/H-3). A day with no observation is a GAP, never a zero. Absent
// days are simply absent from `points`, and every run of missing days between two
// observations is reported in `gaps`. A row whose payload_json will not parse, or
// whose super_listeners is not a finite non-negative number, is SKIPPED and
// counted in `coverage.malformedRows` — never crash, never fabricate.
//
// THREE-STATE EMPTY (mirrors saved-investigations-read-model):
//   generatedAt === null  → the read could NOT run (no DB, unknown/archived
//                           account). "Unavailable" ≠ "empty".
//   generatedAt set, connected === false → Spotify is not connected here.
//   generatedAt set, connected === true, points: [] → connected, nothing captured.

const { tryDb } = require('../db/helpers/db-safe');

const PLATFORM = 'spotify';
const METRIC = 'superListeners';
const DAY_MS = 86400000;

// Defensive bound on the reported gap runs. 810 snapshots over ~1000 days at
// ~30% fill produces a few hundred runs; the cap keeps a pathological history
// from shipping an unbounded array over IPC. Truncation is REPORTED, not hidden.
const MAX_GAPS = 500;

const EMPTY = Object.freeze({
  platform: PLATFORM,
  metric: METRIC,
  connected: false,
  connectionKey: null,
  otherConnectionKeys: Object.freeze([]),
  points: Object.freeze([]),
  gaps: Object.freeze([]),
  gapsTruncated: false,
  latest: null,
  coverage: Object.freeze({
    firstDate: null,
    lastDate: null,
    observedDays: 0,
    spanDays: 0,
    malformedRows: 0,
  }),
  generatedAt: null,
});

function _empty(extra) {
  return {
    ...EMPTY,
    otherConnectionKeys: [],
    points: [],
    gaps: [],
    coverage: { ...EMPTY.coverage },
    ...(extra || {}),
  };
}

function _parsePayload(raw) {
  if (raw == null || raw === '') return null;
  try {
    const v = JSON.parse(raw);
    return (v && typeof v === 'object' && !Array.isArray(v)) ? v : null;
  } catch (_) {
    return null;
  }
}

// A super-listeners reading is only a reading when it is a finite, non-negative
// number. Strings, NaN, negatives and nulls are not readings — they are absence.
function _reading(v) {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) return null;
  return v;
}

function _isoDate(s) {
  return (typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s)) ? s : null;
}

function _dayDiff(aIso, bIso) {
  const a = Date.parse(`${aIso}T00:00:00Z`);
  const b = Date.parse(`${bIso}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  return Math.round((b - a) / DAY_MS);
}

/**
 * loadSpotifySuperListeners(accountId, opts?) → SpotifySuperListenersVM
 *
 * @param {string} accountId  UUID of the owning account (required).
 * @param {{ rangeDays?: number, startDate?: string, asOfDate?: string, connectionKey?: string }} [opts]
 *   rangeDays    — lower-bound the series to the last N days of CALENDAR dates,
 *                  relative to the WALL CLOCK (0 / omitted = the whole history).
 *                  For a caller with no real dates of its own (e.g. a live
 *                  screen asking for "the last 30 days" right now).
 *   startDate    — explicit 'YYYY-MM-DD' inclusive lower bound on
 *                  snapshot_date. When set, SUPERSEDES rangeDays — the same
 *                  precedence post-history-read-model.js's own startDate
 *                  documents (item 3.5 fix: a report's stated period must be
 *                  measured against ITS OWN dates, never today's wall clock).
 *   asOfDate     — explicit 'YYYY-MM-DD' inclusive upper bound on
 *                  snapshot_date, so a report generated after its own period
 *                  ended does not pull in points past that period.
 *   connectionKey — a specific Spotify `platform_key` ('spotify', 'spotify_2', …).
 *                  Omitted = the Spotify connection with the most observations.
 */
function loadSpotifySuperListeners(accountId, opts) {
  const db = tryDb();
  if (!db) return _empty();

  const account = db.prepare(
    'SELECT id FROM accounts WHERE id = ? AND archived_at IS NULL'
  ).get(accountId);
  if (!account) return _empty();

  // From here on the read RAN: generatedAt is real even when the answer is "no".
  const generatedAt = new Date().toISOString();

  const o = (opts && typeof opts === 'object' && !Array.isArray(opts)) ? opts : {};
  const rangeDays = Number.isInteger(o.rangeDays) && o.rangeDays > 0 ? o.rangeDays : 0;
  const startDate = (typeof o.startDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(o.startDate)) ? o.startDate : null;
  const asOfDate = (typeof o.asOfDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(o.asOfDate)) ? o.asOfDate : null;
  const wantKey = typeof o.connectionKey === 'string' && o.connectionKey ? o.connectionKey : null;

  let sql = `
    SELECT platform_key, snapshot_date, scraped_at, payload_json
      FROM daily_snapshots
     WHERE account_id = ?
       AND (base_platform = ? OR platform_key = ?)
  `;
  const params = [accountId, PLATFORM, PLATFORM];
  if (startDate) {
    // Explicit lower bound supersedes the wall-clock-relative rangeDays —
    // a caller with a real period (the report window) always wins.
    sql += ' AND snapshot_date >= ?';
    params.push(startDate);
  } else if (rangeDays > 0) {
    sql += ' AND snapshot_date >= ?';
    params.push(new Date(Date.now() - rangeDays * DAY_MS).toISOString().slice(0, 10));
  }
  if (asOfDate) {
    sql += ' AND snapshot_date <= ?';
    params.push(asOfDate);
  }
  sql += ' ORDER BY snapshot_date ASC, platform_key ASC';

  const rows = db.prepare(sql).all(...params);
  if (rows.length === 0) return _empty({ generatedAt });

  // Bucket readings per connection. One artist, several Spotify connections =
  // several DIFFERENT audiences; they are never merged.
  const byKey = new Map();
  const seenKeys = new Set();
  let malformedRows = 0;

  for (const r of rows) {
    const key = typeof r.platform_key === 'string' ? r.platform_key : null;
    if (!key) continue;
    seenKeys.add(key);

    const date = _isoDate(r.snapshot_date);
    const payload = _parsePayload(r.payload_json);
    if (payload === null) { malformedRows += 1; continue; }
    if (!date) { malformedRows += 1; continue; }
    if (payload.super_listeners === undefined || payload.super_listeners === null) continue;

    const value = _reading(payload.super_listeners);
    if (value === null) { malformedRows += 1; continue; }

    if (!byKey.has(key)) byKey.set(key, []);
    byKey.get(key).push({
      date,
      value,
      capturedAt: typeof r.scraped_at === 'string' ? r.scraped_at : null,
      // Per-point provenance. CSV audience-timeline imports stamp
      // payload.source = 'imported'; a live capture leaves it unset.
      source: typeof payload.source === 'string' && payload.source ? payload.source : 'observed',
    });
  }

  const connected = seenKeys.size > 0;
  if (!connected) return _empty({ generatedAt, coverage: { ...EMPTY.coverage, malformedRows } });

  // Default connection: most observations, then lexicographic for stability.
  let connectionKey = wantKey;
  if (!connectionKey || !seenKeys.has(connectionKey)) {
    const ranked = [...seenKeys].sort((a, b) => {
      const na = (byKey.get(a) || []).length;
      const nb = (byKey.get(b) || []).length;
      if (na !== nb) return nb - na;
      return a < b ? -1 : a > b ? 1 : 0;
    });
    connectionKey = ranked[0];
  }
  const otherConnectionKeys = [...seenKeys].filter((k) => k !== connectionKey).sort();

  const points = byKey.get(connectionKey) || [];

  // Gaps: every run of calendar days BETWEEN two observations that carries no
  // observation. These are the doors a chart must draw as a break, not as 0.
  const gaps = [];
  let gapsTruncated = false;
  for (let i = 1; i < points.length; i++) {
    const missing = _dayDiff(points[i - 1].date, points[i].date) - 1;
    if (missing <= 0) continue;
    if (gaps.length >= MAX_GAPS) { gapsTruncated = true; break; }
    gaps.push({ afterDate: points[i - 1].date, beforeDate: points[i].date, missingDays: missing });
  }

  const first = points.length ? points[0] : null;
  const last = points.length ? points[points.length - 1] : null;

  return {
    platform: PLATFORM,
    metric: METRIC,
    connected: true,
    connectionKey,
    otherConnectionKeys,
    points,
    gaps,
    gapsTruncated,
    latest: last ? { date: last.date, value: last.value, source: last.source } : null,
    coverage: {
      firstDate: first ? first.date : null,
      lastDate: last ? last.date : null,
      observedDays: points.length,
      // Inclusive calendar span the observations sit inside. observedDays vs
      // spanDays IS the fill story; the model does not pre-chew it into a rate
      // so nobody can mistake a ratio for a completeness guarantee.
      spanDays: (first && last) ? _dayDiff(first.date, last.date) + 1 : 0,
      malformedRows,
    },
    generatedAt,
  };
}

module.exports = { loadSpotifySuperListeners, EMPTY, MAX_GAPS };
