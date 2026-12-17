'use strict';

// electron/v2/read-models/release-same-age.js — 1.6 B6 #26 (2026-09-30).
//
// THE SAME-AGE RANK under the release page's "this week":
//   "3rd best of 5 releases at 19 weeks old (Spotify streams in week 19)".
//
// One platform (Spotify), one metric (streams gained), one window (the
// release's own week K of life: days 7(K-1)..7K after its release day). Each
// release is aligned at day 0 exactly as the launch curves are
// (renderer/social/screens/explore/families/launch.js), and a release's
// value at day 7k is read with the same rule (valueAtMark):
//   · a reading within ±MARK_TOL_DAYS of the day is used as-is;
//   · otherwise the straight line between the two readings either side, when
//     they are at most MARK_MAX_GAP_DAYS apart (cumulative streams only go
//     up, so the value is bounded by two real readings) — flagged `approx`;
//   · never extrapolated; a wider gap gives no value (missing, never 0).
// A release whose week-K gain cannot be read on both edges is not a
// comparable. Fewer than MIN_COMPARABLES other releases → no rank at all
// (`ok: false`), never a fake "1st of 2".
//
// K is the newest COMPLETE week of this release's life at its newest Spotify
// reading. Album/EP groups (summed member series) are not ranked: their
// members are songs, and a group is not one. Never across platforms.

const weeklyStreams = require('./presentation/weekly-streams');

const MARK_TOL_DAYS = 1;
const MARK_MAX_GAP_DAYS = 21;
const MIN_COMPARABLES = 3;
const DAY_MS = 86400000;

function _dayMs(v) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v == null ? '' : v));
  if (!m) return null;
  const t = Date.parse(`${m[1]}-${m[2]}-${m[3]}T00:00:00Z`);
  return Number.isFinite(t) ? t : null;
}

/** valueAtDay(points, day) → { value, approx } | null (points: [{ day, value }] ASC). */
function valueAtDay(points, day) {
  let best = null;
  let bestD = Infinity;
  for (const p of points) {
    const d = Math.abs(p.day - day);
    if (d <= MARK_TOL_DAYS && d < bestD) { bestD = d; best = p; }
  }
  if (best) return { value: best.value, approx: best.day !== day };
  let a = null;
  let b = null;
  for (const p of points) {
    if (p.day <= day && (!a || p.day > a.day)) a = p;
    if (p.day >= day && (!b || p.day < b.day)) b = p;
  }
  if (!a || !b || b.day === a.day || b.day - a.day > MARK_MAX_GAP_DAYS) return null;
  return { value: a.value + ((day - a.day) / (b.day - a.day)) * (b.value - a.value), approx: true };
}

/** weekGain(points, k) → { gain, approx } | null — streams gained in week k of life. */
function weekGain(points, k) {
  if (!Number.isInteger(k) || k < 1) return null;
  const a = valueAtDay(points, 7 * (k - 1));
  const b = valueAtDay(points, 7 * k);
  if (!a || !b) return null;
  const gain = b.value - a.value;
  if (!Number.isFinite(gain) || gain < 0) return null;
  return { gain, approx: a.approx || b.approx };
}

/** alignedSpotify(rows, releaseDate) → [{ day, value }] ASC, one per day (the later capture wins). */
function alignedSpotify(rows, releaseDate) {
  const rel = _dayMs(releaseDate);
  if (rel === null) return [];
  const norm = weeklyStreams.normalizeCumulativeStreams(rows.map((r) => ({ ...r })));
  const byDay = new Map();
  for (const r of norm) {
    const v = r.streams == null || r.streams === '' ? null : Number(r.streams);
    const t = _dayMs(r.captured_at);
    if (v == null || !Number.isFinite(v) || t === null) continue;
    const day = Math.round((t - rel) / DAY_MS);
    if (day < 0) continue;
    byDay.set(day, v);
  }
  return Array.from(byDay.entries()).sort((x, y) => x[0] - y[0]).map(([day, value]) => ({ day, value }));
}

function _ordinal(n) {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}

/**
 * sameAgeRank(db, accountId, releaseId) →
 *   { ok: true, platform: 'spotify', metric: 'streams', week, fromDay, toDay,
 *     rank, of, comparables, gain, approx, median, ordinal }
 *   { ok: false, reason: 'no_release'|'group'|'no_date'|'too_young'|'no_value'|'too_few', comparables, week }
 */
function sameAgeRank(db, accountId, releaseId) {
  if (!db || !accountId || releaseId == null) return { ok: false, reason: 'no_release', comparables: 0, week: null };
  const rel = db.prepare('SELECT id, release_date, payload_json FROM releases WHERE id = ? AND account_id = ?').get(String(releaseId), String(accountId));
  if (!rel) return { ok: false, reason: 'no_release', comparables: 0, week: null };
  let payload = {};
  try { payload = JSON.parse(rel.payload_json || '{}') || {}; } catch (_) { payload = {}; }
  if (payload && payload.grouping === 'manual') {
    return { ok: false, reason: 'group', comparables: 0, week: null };
  }
  if (_dayMs(rel.release_date) === null) return { ok: false, reason: 'no_date', comparables: 0, week: null };

  const rows = db.prepare(`
    SELECT p.release_id, p.platform_key, p.captured_at, p.streams, r.release_date
      FROM release_metric_points p
      JOIN releases r ON r.id = p.release_id
     WHERE r.account_id = ? AND p.platform_key = 'spotify' AND p.streams IS NOT NULL
       AND r.release_date IS NOT NULL
     ORDER BY p.release_id, p.captured_at ASC
  `).all(String(accountId));
  const byRelease = new Map();
  for (const r of rows) {
    if (!byRelease.has(r.release_id)) byRelease.set(r.release_id, { date: r.release_date, rows: [] });
    byRelease.get(r.release_id).rows.push({ platform_key: r.platform_key, captured_at: r.captured_at, streams: r.streams });
  }
  const own = byRelease.get(String(rel.id));
  const ownPts = own ? alignedSpotify(own.rows, rel.release_date) : [];
  if (!ownPts.length) return { ok: false, reason: 'no_value', comparables: 0, week: null };
  const week = Math.floor(ownPts[ownPts.length - 1].day / 7);
  if (week < 1) return { ok: false, reason: 'too_young', comparables: 0, week: null };
  const mine = weekGain(ownPts, week);
  if (!mine) return { ok: false, reason: 'no_value', comparables: 0, week };

  const others = [];
  for (const [id, r] of byRelease.entries()) {
    if (id === String(rel.id)) continue;
    const g = weekGain(alignedSpotify(r.rows, r.date), week);
    if (g) others.push(g);
  }
  if (others.length < MIN_COMPARABLES) return { ok: false, reason: 'too_few', comparables: others.length, week };
  const rank = 1 + others.filter((o) => o.gain > mine.gain).length;
  const all = others.map((o) => o.gain).concat(mine.gain).sort((x, y) => x - y);
  const mid = Math.floor(all.length / 2);
  const median = all.length % 2 ? all[mid] : (all[mid - 1] + all[mid]) / 2;
  return {
    ok: true,
    platform: 'spotify',
    metric: 'streams',
    week,
    fromDay: 7 * (week - 1),
    toDay: 7 * week,
    rank,
    of: others.length + 1,
    comparables: others.length,
    gain: Math.round(mine.gain),
    approx: !!mine.approx,
    median: Math.round(median),
    ordinal: _ordinal(rank),
  };
}

module.exports = { sameAgeRank, weekGain, valueAtDay, alignedSpotify, MIN_COMPARABLES, MARK_MAX_GAP_DAYS, MARK_TOL_DAYS };
