'use strict';

// stream-lift.js — the 30-day post-anchored stream LIFT per release.
//
// ★ HIGHEST-RISK MATH IN THE BATCH. release_metric_points.streams is a CUMULATIVE
// running total on every platform (GROUND-TRUTH-VERIFIED §3). The lift over a
// window is therefore the DIFFERENCE of the last and first cumulative readings
// INSIDE that window — NEVER a SUM of the points (summing double-counts the running
// total). A negative difference is a platform RESTATEMENT (e.g. Spotify's one-off
// −53,199 correction), not a real drop, so it is CLAMPED to 0 — we never show a
// negative lift. A platform with fewer than 2 in-window points yields an HONEST
// null lift (no fabricated number from a single reading).
//
// This is the canonical 30-day release lift. Campaign's correlation KPI and the
// Pitch-ROI banner consume THIS function. It is deliberately distinct from the
// existing 14-day trends/view.js table (a different window/number) — do not merge them.
//
// Anchor (window start):
//   1. release_insights "add-date" = MIN(date(captured_at)) over the release's
//      insight rows — the date insights tracking began (when present);
//   2. else releases.release_date;
//   3. else null → lift is not computable → honest empty result.
// release_insights is 0 rows live today, so #2 (release_date) is the operative path.
//
// Synchronous, parameterized SQL only (node:sqlite). Never throws — returns an
// honest empty result on a missing DB / release / anchor.

const { tryDb } = require('../db/helpers/db-safe');
// YT-CHECK: the registry's ONE metric-key fold (platform-registry.js
// foldMetricPlatformKeys, the same fold discography-read-model applies before
// grouping release_metric_points by platform_key) runs BEFORE this file
// groups-by-platform_key too. `apple` → `applemusic`; a `youtube` lane that
// ENDS before the `youtubemusic` lane BEGINS is the same counter and merges
// (no double count in the Attribution readout, attribution-read-model.js
// `getAttributionReadout`); two concurrent lanes are two services. Consumed
// here, never re-derived — this file owns no alias map of its own.
//
// r1 2026-09-25 optimize-16: normalized with the read model's ONE rule
// (`_normalizeStreams`: running-max clamp; Apple split by basis) and the
// ARTIST-WIDE Apple verdicts (`_accountAppleVerdicts`), replacing the legacy
// keep-the-max `_monotonicizeStreams`, so a restated Apple count is read as
// the app reads it (Delia Marsh's Apple 263,007, not the 283,848 high-water
// mark). A lift is summed only across same-basis steps.
const {
  _aliasMetricPlatformKeys, _normalizeStreams, _accountAppleVerdicts,
} = require('./discography-read-model');

const WINDOW_DAYS = 30;

// UTC-safe date arithmetic on a bare 'YYYY-MM-DD' (matches the CC-1 UTC discipline
// and dashboard-read-model's anchor math — never local-midnight, never off-by-one).
function _addDays(isoDate, days) {
  const d = new Date(`${isoDate}T00:00:00Z`);
  if (isNaN(d.getTime())) return null;
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

// Resolve the anchor date + its source for a release. Returns { anchorDate, anchorSource }.
function _resolveAnchor(db, accountId, releaseId) {
  // release_insights add-date (earliest captured_at). Guarded — the table may be
  // absent on a pre-018 lineage; treat any error as "no insight anchor".
  try {
    const row = db.prepare(
      'SELECT MIN(substr(captured_at,1,10)) AS d FROM release_insights WHERE release_id = ? AND account_id = ?'
    ).get(releaseId, accountId);
    if (row && row.d) return { anchorDate: row.d, anchorSource: 'release_insights' };
  } catch (_) { /* table absent → fall through */ }

  const rel = db.prepare(
    'SELECT release_date FROM releases WHERE id = ? AND account_id = ?'
  ).get(releaseId, accountId);
  if (rel && rel.release_date) {
    return { anchorDate: String(rel.release_date).slice(0, 10), anchorSource: 'release_date' };
  }
  return { anchorDate: null, anchorSource: null };
}

function _emptyResult(releaseId, windowDays, anchor) {
  return {
    releaseId,
    anchorDate: anchor ? anchor.anchorDate : null,
    anchorSource: anchor ? anchor.anchorSource : null,
    windowStart: null,
    windowEnd: null,
    windowDays,
    byPlatform: [],
    totalLift: null,
    hasData: false,
    generatedAt: new Date().toISOString(),
  };
}

/**
 * computeStreamLift(accountId, releaseId, opts?) → result (see _emptyResult shape).
 *
 * Per platform: { platformKey, firstAt, lastAt, first, last, lift, points, basisChanged? }.
 *   lift = max(0, last − first)  when points >= 2  (cumulative difference, clamped);
 *   lift = null                  when points < 2   (honest — no fabricated lift).
 *   When Apple restated its count inside the window (basis segments differ),
 *   lift is the sum of the same-basis differences only (never a cross-basis
 *   subtraction) and `basisChanged: [{ date, previous, value }]` names the break.
 * totalLift = sum of the non-null per-platform lifts (null when every platform is null).
 *
 * @param {string}  accountId
 * @param {string}  releaseId
 * @param {object} [opts]
 * @param {number} [opts.windowDays=30]
 * @param {object} [opts.db]  - reuse an already-open DB (Campaign/Pitch-ROI batch reads)
 * @param {Map}    [opts.appleVerdicts] - reuse the artist's Apple verdicts across a batch
 */
function computeStreamLift(accountId, releaseId, opts = {}) {
  const windowDays = Number.isFinite(opts.windowDays) && opts.windowDays > 0
    ? Math.floor(opts.windowDays) : WINDOW_DAYS;
  const db = opts.db || tryDb();
  if (!db || !accountId || !releaseId) return _emptyResult(releaseId || null, windowDays, null);

  const anchor = _resolveAnchor(db, accountId, releaseId);
  if (!anchor.anchorDate) return _emptyResult(releaseId, windowDays, anchor);

  const windowStart = anchor.anchorDate;
  const windowEnd = _addDays(windowStart, windowDays);
  if (!windowEnd) return _emptyResult(releaseId, windowDays, anchor);

  // Cumulative points, ascending so [0] is first and [n-1] is last. The YouTube
  // lineage fold needs each lane's WHOLE history (a `youtube` lane that ended
  // before the window and a `youtubemusic` lane that began inside it is one
  // counter), so the release's rows are read unwindowed, aliased, and only then
  // cut to the window. Compare the date portion (substr 1..10) so an ISO
  // timestamp's time/zone never affects window membership. streams IS NOT NULL
  // so a NULL reading can't be a boundary.
  //
  // Ordered captured_at ASC (across ALL platforms, not grouped) — required by
  // `_aliasMetricPlatformKeys` + `_normalizeStreams` below, the SAME
  // alias-then-clamp pattern discography-read-model.js applies everywhere it
  // reads release_metric_points (see that file's `_aggregateStreams` callers).
  let rawRows;
  try {
    rawRows = db.prepare(
      `SELECT release_id, platform_key, captured_at, streams, source, payload_json
         FROM release_metric_points
        WHERE release_id = ?
          AND streams IS NOT NULL
        ORDER BY captured_at ASC`
    ).all(releaseId);
  } catch (_) {
    return _emptyResult(releaseId, windowDays, anchor);
  }
  // numbers-17 F-U2: the ONE fold (presentation/platform-registry.js
  // foldMetricPlatformKeys, via `_aliasMetricPlatformKeys`) BEFORE grouping by
  // platform_key. `youtube` (video) and `youtubemusic` are SEPARATE services;
  // they merge only on a real handoff (the video lane ends before the music
  // lane begins — the workbook import's counts continued by the API), so two
  // concurrent counters are never summed as one nor one swallowed by the other.
  // `_normalizeStreams` then clamps each series to the cumulative-non-decreasing
  // invariant — except Apple, which is split by basis on the artist-wide
  // verdicts.
  const appleVerdicts = opts.appleVerdicts instanceof Map
    ? opts.appleVerdicts
    : _accountAppleVerdicts(db, accountId);
  const inWindow = _aliasMetricPlatformKeys(rawRows).filter((r) => {
    const d = String(r.captured_at).slice(0, 10);
    return d >= windowStart && d <= windowEnd;
  });
  const rows = _normalizeStreams(inWindow, appleVerdicts ? { appleVerdicts } : undefined);

  // Group by platform, preserving the ascending captured_at order.
  const byKey = new Map();
  for (const r of rows) {
    if (!byKey.has(r.platform_key)) byKey.set(r.platform_key, []);
    byKey.get(r.platform_key).push(r);
  }

  const byPlatform = [];
  let totalLift = null;
  for (const [platformKey, pts] of byKey) {
    const first = pts[0];
    const last = pts[pts.length - 1];
    let lift = null;
    const basisChanged = [];
    if (pts.length >= 2) {
      // DIFFERENCE the cumulative endpoints — never sum the points. Across an
      // Apple basis break the difference is taken per basis segment and the
      // segment differences are added (a restated count is never subtracted
      // from the old one). Clamp a negative to 0; a real lift is non-negative.
      let raw = 0;
      let segStart = first;
      for (let i = 1; i < pts.length; i++) {
        const segA = Number.isInteger(pts[i - 1].basisSeg) ? pts[i - 1].basisSeg : 0;
        const segB = Number.isInteger(pts[i].basisSeg) ? pts[i].basisSeg : 0;
        if (segA === segB) continue;
        raw += Number(pts[i - 1].streams) - Number(segStart.streams);
        basisChanged.push({
          date: String(pts[i].captured_at).slice(0, 10),
          previous: Number(pts[i - 1].streams),
          value: Number(pts[i].streams),
        });
        segStart = pts[i];
      }
      raw += Number(last.streams) - Number(segStart.streams);
      lift = Math.max(0, raw);
      totalLift = (totalLift == null ? 0 : totalLift) + lift;
    }
    byPlatform.push({
      platformKey,
      firstAt: first.captured_at,
      lastAt: last.captured_at,
      first: Number(first.streams),
      last: Number(last.streams),
      lift,
      points: pts.length,
      ...(basisChanged.length ? { basisChanged } : {}),
    });
  }

  return {
    releaseId,
    anchorDate: anchor.anchorDate,
    anchorSource: anchor.anchorSource,
    windowStart,
    windowEnd,
    windowDays,
    byPlatform,
    totalLift,
    hasData: byPlatform.some((p) => p.lift != null),
    generatedAt: new Date().toISOString(),
  };
}

module.exports = { computeStreamLift, WINDOW_DAYS, _addDays, _resolveAnchor };
