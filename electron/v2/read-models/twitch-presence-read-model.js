'use strict';

// D18 corrections seam: daily_snapshots is read RAW here by design — payload_json is_live flags (allow-list: tests/opt-b5b-corrected-everywhere.test.js).

// B2 · Twitch VIEWERS + IS_LIVE — read model (S9 §5 backend units, 2026-08-26 audit).
//
// WHAT THIS IS. src/scrapers/twitch.js has been emitting `viewers` (live-only,
// nullable) and `is_live` (boolean) on every capture since Jun 2026, and both
// have been landing in JSON payloads ever since — and NOTHING has ever read
// them. The audit counted 55 raw viewer captures and 46 daily live flags:
// collected, persisted, unreadable. This model promotes them to a typed read.
// No migration: the rows already exist; typing them into columns would rewrite
// history to surface a fact the JSON already holds.
//
// TWO LANES, TWO TABLES — deliberately not merged:
//   viewerPoints ← raw_scrape_results.normalized_json  (one row per capture RUN,
//                  so several same-day captures all survive)
//   liveDays     ← daily_snapshots.payload_json.is_live (one row per calendar
//                  day, the day's LAST capture wins the upsert)
// A capture is an instant; a live day is a day. Collapsing one into the other
// would invent either precision or coverage that was never captured.
//
// THE NO-GO THIS MODEL RESPECTS (S9 §8, "Twitch performance trend: 55 raw
// one-service captures · weak benchmark"). This read returns CURRENT STATE and
// the RAW DATED POINTS. It computes no average viewership, no peak-vs-typical,
// no trend, no growth rate, and no cross-service comparison — 55 single-service
// captures cannot carry a benchmark, and a derived number here would read as one
// no matter how it were labelled. `basis.benchmarkable` says so on the wire so a
// surface prints the limit instead of guessing at it.
//
// SINGLE-SERVICE BY CONSTRUCTION, like its B4 sibling: `loadTwitchPresence` takes
// no platform parameter, `platform` is the literal 'twitch', and no point carries
// a platform field to be pooled on.
//
// COMPOUND CONNECTIONS. Several Twitch connections ('twitch', 'twitch_2', …) are
// several DIFFERENT channels. One is read at a time (most captures by default, or
// `opts.connectionKey`); the rest are named in `otherConnectionKeys`. Never summed.
//
// HONESTY. A day with no capture is absent, never a zero-viewer day. An OFFLINE
// capture is a real observation with `viewers: null` — offline is not 0 viewers,
// and it is kept in `viewerPoints` as a null-valued point so a chart can draw the
// break rather than a floor. Unparseable JSON is skipped and counted.
//
// THREE-STATE EMPTY (mirrors saved-investigations-read-model):
//   generatedAt === null  → the read could NOT run (no DB / unknown account).
//   generatedAt set, connected === false → Twitch is not connected here.
//   generatedAt set, connected === true, empty lanes → connected, nothing captured.

const { tryDb } = require('../db/helpers/db-safe');

const PLATFORM = 'twitch';

// Defensive upper bound per lane. The live copy holds 55 and 46 rows; the cap
// exists so a future high-frequency capture regime cannot ship an unbounded
// array over IPC. Truncation is REPORTED (counts.*Truncated), never silent.
const MAX_POINTS = 2000;

const EMPTY = Object.freeze({
  platform: PLATFORM,
  connected: false,
  connectionKey: null,
  otherConnectionKeys: Object.freeze([]),
  current: null,
  viewerPoints: Object.freeze([]),
  liveDays: Object.freeze([]),
  counts: Object.freeze({
    viewerCaptures: 0,
    liveObservations: 0,
    liveDayCount: 0,
    malformedRows: 0,
    viewerPointsTruncated: false,
    liveDaysTruncated: false,
  }),
  // The §8 no-go, carried on the wire rather than left to the surface's memory.
  basis: Object.freeze({
    services: 1,
    benchmarkable: false,
    reason: 'single-service capture set — raw dated points only, no derived averages or trends',
  }),
  generatedAt: null,
});

function _empty(extra) {
  return {
    ...EMPTY,
    otherConnectionKeys: [],
    viewerPoints: [],
    liveDays: [],
    counts: { ...EMPTY.counts },
    basis: { ...EMPTY.basis },
    ...(extra || {}),
  };
}

function _parseObj(raw) {
  if (raw == null || raw === '') return null;
  try {
    const v = JSON.parse(raw);
    return (v && typeof v === 'object' && !Array.isArray(v)) ? v : null;
  } catch (_) {
    return null;
  }
}

// Viewers is a reading only when it is a finite non-negative number. Anything
// else (absent, null, string, negative) means "no viewer reading", which for an
// offline capture is the CORRECT answer — not 0.
function _viewers(v) {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) return null;
  return Math.round(v);
}

function _bool(v) {
  return typeof v === 'boolean' ? v : null;
}

/**
 * loadTwitchPresence(accountId, opts?) → TwitchPresenceVM
 *
 * @param {string} accountId  UUID of the owning account (required).
 * @param {{ connectionKey?: string }} [opts]
 *   connectionKey — a specific Twitch `platform_key` ('twitch', 'twitch_2', …).
 *                   Omitted = the connection with the most viewer captures.
 */
function loadTwitchPresence(accountId, opts) {
  const db = tryDb();
  if (!db) return _empty();

  const account = db.prepare(
    'SELECT id FROM accounts WHERE id = ? AND archived_at IS NULL'
  ).get(accountId);
  if (!account) return _empty();

  const generatedAt = new Date().toISOString();

  const o = (opts && typeof opts === 'object' && !Array.isArray(opts)) ? opts : {};
  const wantKey = typeof o.connectionKey === 'string' && o.connectionKey ? o.connectionKey : null;

  let malformedRows = 0;
  const seenKeys = new Set();

  // ---- lane 1: raw captures (instants) ------------------------------------
  // Newest-first in SQL so the cap drops the OLDEST rows, then reversed back to
  // chronological for the VM. Truncating the recent end would be the one thing a
  // presence read must never do.
  const rawRows = db.prepare(`
    SELECT platform_key, captured_at, normalized_json
      FROM raw_scrape_results
     WHERE account_id = ?
       AND (base_platform = ? OR platform_key = ?)
       AND normalized_json IS NOT NULL
     ORDER BY captured_at DESC, id DESC
     LIMIT ?
  `).all(accountId, PLATFORM, PLATFORM, MAX_POINTS + 1);

  const viewerPointsTruncated = rawRows.length > MAX_POINTS;
  const capturesByKey = new Map();
  for (const r of rawRows.slice(0, MAX_POINTS).reverse()) {
    const key = typeof r.platform_key === 'string' ? r.platform_key : null;
    if (!key) continue;
    seenKeys.add(key);
    const norm = _parseObj(r.normalized_json);
    if (norm === null) { malformedRows += 1; continue; }
    const isLive = _bool(norm.is_live);
    const viewers = _viewers(norm.viewers);
    // A capture with neither field is not a presence observation at all.
    if (isLive === null && viewers === null) continue;
    if (!capturesByKey.has(key)) capturesByKey.set(key, []);
    capturesByKey.get(key).push({
      capturedAt: typeof r.captured_at === 'string' ? r.captured_at : null,
      viewers,      // null on an offline capture — absence, NOT zero
      isLive,
    });
  }

  // ---- lane 2: daily live flags (days) ------------------------------------
  const dayRows = db.prepare(`
    SELECT platform_key, snapshot_date, scraped_at, payload_json
      FROM daily_snapshots
     WHERE account_id = ?
       AND (base_platform = ? OR platform_key = ?)
     ORDER BY snapshot_date DESC, platform_key DESC
     LIMIT ?
  `).all(accountId, PLATFORM, PLATFORM, MAX_POINTS + 1);

  const liveDaysTruncated = dayRows.length > MAX_POINTS;
  const daysByKey = new Map();
  for (const r of dayRows.slice(0, MAX_POINTS).reverse()) {
    const key = typeof r.platform_key === 'string' ? r.platform_key : null;
    if (!key) continue;
    seenKeys.add(key);
    const payload = _parseObj(r.payload_json);
    if (payload === null) { malformedRows += 1; continue; }
    const isLive = _bool(payload.is_live);
    if (isLive === null) continue; // a day whose flag was never recorded
    const date = typeof r.snapshot_date === 'string' ? r.snapshot_date : null;
    if (!date) { malformedRows += 1; continue; }
    if (!daysByKey.has(key)) daysByKey.set(key, []);
    daysByKey.get(key).push({
      date,
      isLive,
      viewers: _viewers(payload.viewers),
      capturedAt: typeof r.scraped_at === 'string' ? r.scraped_at : null,
    });
  }

  const connected = seenKeys.size > 0;
  if (!connected) {
    return _empty({ generatedAt, counts: { ...EMPTY.counts, malformedRows } });
  }

  // Default connection: most viewer captures, then most live days, then
  // lexicographic — stable across equal counts.
  let connectionKey = wantKey;
  if (!connectionKey || !seenKeys.has(connectionKey)) {
    const ranked = [...seenKeys].sort((a, b) => {
      const ca = (capturesByKey.get(a) || []).length;
      const cb = (capturesByKey.get(b) || []).length;
      if (ca !== cb) return cb - ca;
      const da = (daysByKey.get(a) || []).length;
      const dbb = (daysByKey.get(b) || []).length;
      if (da !== dbb) return dbb - da;
      return a < b ? -1 : a > b ? 1 : 0;
    });
    connectionKey = ranked[0];
  }
  const otherConnectionKeys = [...seenKeys].filter((k) => k !== connectionKey).sort();

  const viewerPoints = capturesByKey.get(connectionKey) || [];
  const liveDays = daysByKey.get(connectionKey) || [];

  // Current state = the most recent observation across BOTH lanes, labelled with
  // the lane it came from so the surface can print "as of <capture>" honestly.
  const lastCapture = viewerPoints.length ? viewerPoints[viewerPoints.length - 1] : null;
  const lastDay = liveDays.length ? liveDays[liveDays.length - 1] : null;
  const _t = (iso) => {
    const n = typeof iso === 'string' ? Date.parse(iso) : NaN;
    return Number.isFinite(n) ? n : -Infinity;
  };
  let current = null;
  if (lastCapture && (!lastDay || _t(lastCapture.capturedAt) >= _t(lastDay.capturedAt))) {
    current = {
      lane: 'capture',
      capturedAt: lastCapture.capturedAt,
      isLive: lastCapture.isLive,
      viewers: lastCapture.viewers,
    };
  } else if (lastDay) {
    current = {
      lane: 'daily',
      capturedAt: lastDay.capturedAt,
      date: lastDay.date,
      isLive: lastDay.isLive,
      viewers: lastDay.viewers,
    };
  }

  return {
    platform: PLATFORM,
    connected: true,
    connectionKey,
    otherConnectionKeys,
    current,
    viewerPoints,
    liveDays,
    counts: {
      viewerCaptures: viewerPoints.filter((p) => p.viewers !== null).length,
      liveObservations: viewerPoints.length,
      liveDayCount: liveDays.filter((d) => d.isLive).length,
      malformedRows,
      viewerPointsTruncated,
      liveDaysTruncated,
    },
    basis: { ...EMPTY.basis },
    generatedAt,
  };
}

module.exports = { loadTwitchPresence, EMPTY, MAX_POINTS };
