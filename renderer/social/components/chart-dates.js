// components/chart-dates.js — U15 (2026-09-24 optimize-16): the ONE place a
// chart turns a calendar date into an x position.
//
// Three chart features need the same mapping and must never disagree about it:
//   · linked hover   (chart-link.js)  — "the same date on every chart"
//   · event markers  (chart-lines.js) — a post / pitch / note on its own day
//   · goal pace line (chart-lines.js) — where the target said you'd be by now
//
// Pure: no DOM, no clock, no imports. Dates are read as UTC calendar days so a
// capture stamped "2026-07-01T23:10:00Z" and a note dated "2026-07-01" land on
// the same day on every machine, whatever its timezone.

export const DAY_MS = 86400000;

const ISO_RE = /^(\d{4})-(\d{2})-(\d{2})(?:[T ].*)?$/;

/** 'YYYY-MM-DD' for an ISO day or timestamp string; null for anything else. */
export function isoDay(value) {
  if (typeof value !== 'string') return null;
  const m = ISO_RE.exec(value.trim());
  if (!m) return null;
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  return `${m[1]}-${m[2]}-${m[3]}`;
}

/** UTC-midnight ms for an ISO day/timestamp string; null when unparseable. */
export function isoDayMs(value) {
  const day = isoDay(value);
  if (!day) return null;
  const t = Date.parse(`${day}T00:00:00Z`);
  return Number.isFinite(t) ? t : null;
}

/** ms → 'YYYY-MM-DD' (UTC). */
export function msToIsoDay(ms) {
  return Number.isFinite(ms) ? new Date(ms).toISOString().slice(0, 10) : null;
}

/** True when EVERY entry of a non-empty array is an ISO day/timestamp. */
export function allIsoDates(list) {
  return Array.isArray(list) && list.length > 0 && list.every((v) => isoDay(v) !== null);
}

/**
 * medianStepDays(dates) → the typical spacing between distinct dates, in days
 * (≥ 1). A weekly chart answers 7, a daily one 1. null for < 2 distinct dates.
 */
export function medianStepDays(dates) {
  const ms = Array.from(new Set((Array.isArray(dates) ? dates : []).map(isoDayMs).filter((v) => v !== null)))
    .sort((a, b) => a - b);
  if (ms.length < 2) return null;
  const steps = [];
  for (let i = 1; i < ms.length; i += 1) steps.push((ms[i] - ms[i - 1]) / DAY_MS);
  steps.sort((a, b) => a - b);
  const mid = Math.floor(steps.length / 2);
  const med = steps.length % 2 ? steps[mid] : (steps[mid - 1] + steps[mid]) / 2;
  return Math.max(1, med);
}

/**
 * nearestDateIdx(dates, iso, tolDays) → index of the date nearest `iso`, or -1
 * when none is within `tolDays` (inclusive). Entries that are not dates are
 * skipped, never matched.
 */
export function nearestDateIdx(dates, iso, tolDays = 0) {
  const target = isoDayMs(iso);
  if (target === null || !Array.isArray(dates)) return -1;
  let best = -1;
  let bestD = Infinity;
  for (let i = 0; i < dates.length; i += 1) {
    const t = isoDayMs(dates[i]);
    if (t === null) continue;
    const d = Math.abs(t - target);
    if (d < bestD) { bestD = d; best = i; }
  }
  if (best < 0) return -1;
  return bestD <= Math.max(0, Number(tolDays) || 0) * DAY_MS ? best : -1;
}

/**
 * dateAxis({ dates, xAt, domain, padL, plotW }) → { xOf, xOfExtended, first, last } | null
 *
 * Two ways a chart can place dates, matching lineChart's two x modes:
 *   · `domain: { start, end }` — a TRUE time axis (callers using xFracs):
 *     x = padL + (t - start) / (end - start) * plotW.
 *   · `dates` + `xAt(i)` — an INDEX axis whose i-th position carries dates[i]
 *     (e.g. one point per captured week). A date between two positions is
 *     placed proportionally between them by time.
 *
 * `xOf(iso)` answers null outside [first, last] — a marker is never drawn at a
 * clamped edge that would put it on a day it did not happen.
 * `xOfExtended(iso)` extrapolates at the axis' own average px-per-day; only the
 * pace line uses it (and it is clipped to the plot by the caller).
 */
export function dateAxis({ dates = null, xAt = null, domain = null, padL = 0, plotW = 0 } = {}) {
  if (domain && isoDayMs(domain.start) !== null && isoDayMs(domain.end) !== null) {
    const s = isoDayMs(domain.start);
    const e = isoDayMs(domain.end);
    if (e <= s) return null;
    const lin = (t) => padL + ((t - s) / (e - s)) * plotW;
    return {
      first: s,
      last: e,
      xOf: (iso) => { const t = isoDayMs(iso); return t === null || t < s || t > e ? null : lin(t); },
      xOfExtended: (iso) => { const t = isoDayMs(iso); return t === null ? null : lin(t); },
    };
  }
  if (!Array.isArray(dates) || typeof xAt !== 'function') return null;
  const knots = [];
  for (let i = 0; i < dates.length; i += 1) {
    const t = isoDayMs(dates[i]);
    const x = Number(xAt(i));
    if (t === null || !Number.isFinite(x)) continue;
    if (knots.length && t <= knots[knots.length - 1].t) continue; // keep time strictly increasing
    knots.push({ t, x });
  }
  if (!knots.length) return null;
  const first = knots[0].t;
  const last = knots[knots.length - 1].t;
  const interp = (t) => {
    if (knots.length === 1) return knots[0].x;
    let k = 0;
    while (k < knots.length - 2 && knots[k + 1].t < t) k += 1;
    const a = knots[k];
    const b = knots[k + 1];
    return a.x + ((t - a.t) / ((b.t - a.t) || 1)) * (b.x - a.x);
  };
  const slope = knots.length > 1 ? (knots[knots.length - 1].x - knots[0].x) / ((last - first) || 1) : 0;
  return {
    first,
    last,
    xOf: (iso) => {
      const t = isoDayMs(iso);
      if (t === null || t < first || t > last) return null;
      return interp(t);
    },
    xOfExtended: (iso) => {
      const t = isoDayMs(iso);
      if (t === null) return null;
      if (t < first) return knots[0].x + (t - first) * slope;
      if (t > last) return knots[knots.length - 1].x + (t - last) * slope;
      return interp(t);
    },
  };
}
