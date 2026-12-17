// screens/explore/chart-axis.js — the shared chart-axis geometry util.
//
// S9 · U1 (excision). docs/v5-redesign/S9-EXPLORE-REDESIGN.md §2.3 rules
// chart-metrics.js (1,180 lines, self-described "retained here, unused")
// DELETED, with one carve-out: "`buildAxis`/`buildXLabels` move to a small
// shared chart util consumed by families." This file IS that util — the same
// two functions, byte-for-byte, with the same import surface for their live
// consumers (adapters/audience-adapter.js today; the S9 family bodies next).
//
// Pure data — no DOM, no fetching, no window.api. Tick labels come from
// lib.js's canonical axis formatter so every axis in the app spells a date the
// same way (D-46). 2026-09-25 optimize-16 w0bi: that is `axisDateLabels`
// (kernel fmtAxisTicks): the year only at a year boundary, never on every tick.
import { axisDateLabels } from '../../lib.js';

// UTC-anchored ms for a `YYYY-MM-DD` (or full ISO) date string. A bare date is
// pinned to midnight UTC so a viewer's local timezone can never shift which
// calendar day a label or fraction lands on.
function dateMs(dateStr) {
  if (!dateStr) return NaN;
  const s = String(dateStr).length <= 10 ? `${dateStr}T00:00:00Z` : dateStr;
  return new Date(s).getTime();
}

/**
 * buildXLabels(dates, monthly) → { labels, fracs }
 *
 * ~7 evenly-spaced x labels across an ascending date list. `monthly` switches
 * the label format for long windows.
 *
 * `fracs` is a parallel array of 0..1 positions computed by real
 * date-to-fraction mapping, so labels sit at their true calendar positions in
 * the chart rather than at even array-index steps. When `dates` has fewer than
 * 2 entries both arrays come back empty so callers can fall back cleanly.
 */
export function buildXLabels(dates, monthly) {
  if (!dates.length) return { labels: [], fracs: [] };
  const count = Math.min(7, dates.length);
  const picked = [];
  const fracs = [];
  const t0 = dateMs(dates[0]);
  const t1 = dateMs(dates[dates.length - 1]);
  const span = Math.max(1, t1 - t0);
  for (let i = 0; i < count; i += 1) {
    const idx = Math.round((i / Math.max(1, count - 1)) * (dates.length - 1));
    picked.push(dates[idx]);
    fracs.push(Math.max(0, Math.min(1, (dateMs(dates[idx]) - t0) / span)));
  }
  return { labels: axisDateLabels(picked, monthly), fracs };
}

/**
 * buildAxis(min, max) → { min, max, ticks }
 *
 * "Nice" axis bounds + ticks given a min/max. Always includes a sensible base
 * (0 for absolute/posts, the data min for percent, which can go negative).
 * 5 ticks.
 */
export function buildAxis(min, max) {
  let lo = min;
  let hi = max;
  if (lo === hi) hi = lo + 1;
  const rawStep = (hi - lo) / 5 || 1;
  const pow = Math.pow(10, Math.floor(Math.log10(Math.abs(rawStep) || 1)));
  const m = rawStep / pow;
  const step = (m < 1.5 ? 1 : m < 3 ? 2 : m < 7 ? 5 : 10) * pow;
  const niceLo = Math.floor(lo / step) * step;
  const niceHi = Math.ceil(hi / step) * step;
  const ticks = [];
  for (let v = niceLo; v <= niceHi + step * 1e-6; v += step) {
    ticks.push(Math.round(v * 1000) / 1000);
  }
  return { min: niceLo, max: niceHi, ticks };
}
