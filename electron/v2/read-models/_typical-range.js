'use strict';

// _typical-range.js — release-18 "insights" unit (2026-10-26).
//
// The account's own TYPICAL RANGE for a post's reach (views): the 25th–75th
// percentile of its settled posts over the last 12 weeks, on the same platform
// and in the same category (reel / video / post) — the middle half of its own
// history, with the median marked. Medians and quartiles, never a mean, so one
// viral post cannot drag "typical" upward.
//
//   population  posts published in the 12 weeks (84 days) ending on the
//               window anchor, at least SETTLE_DAYS old on that anchor (a post
//               still collecting views would pull the range down), whose
//               latest capture reports views > 0 — the same "measured views"
//               test the ×N typical multiple uses
//   quartiles   linear interpolation between closest ranks (the spreadsheet
//               PERCENTILE.INC rule), so p50 is the plain median
//   minimum     MIN_POSTS; fewer → null (the capsule is not drawn)
//
// Additive only: the existing 90-day `typicalMultiple` is computed elsewhere
// and is untouched by this file.

const TYPICAL_RANGE_RULES = Object.freeze({
  WEEKS: 12,
  DAYS: 84,
  SETTLE_DAYS: 7,
  MIN_POSTS: 5,
});

/** quantile(sorted, q) → the q-quantile of an ASCENDING numeric array (type 7). */
function quantile(sorted, q) {
  const n = sorted.length;
  if (!n) return null;
  if (n === 1) return sorted[0];
  const h = (n - 1) * q;
  const lo = Math.floor(h);
  const hi = Math.ceil(h);
  return sorted[lo] + (h - lo) * (sorted[hi] - sorted[lo]);
}

/**
 * typicalRangeOf(values, { minPosts }) → { p25, p50, p75, n } or null.
 * Non-finite and non-positive values are not views and are dropped.
 */
function typicalRangeOf(values, { minPosts = TYPICAL_RANGE_RULES.MIN_POSTS } = {}) {
  const vals = (Array.isArray(values) ? values : [])
    .map((v) => (v == null || v === '' ? NaN : Number(v)))
    .filter((v) => Number.isFinite(v) && v > 0)
    .sort((a, b) => a - b);
  if (vals.length < minPosts) return null;
  return {
    p25: quantile(vals, 0.25),
    p50: quantile(vals, 0.5),
    p75: quantile(vals, 0.75),
    n: vals.length,
  };
}

/** placeInRange(value, range) → 'below' | 'within' | 'above' | null. Edges count as within. */
function placeInRange(value, range) {
  const v = value == null || value === '' ? NaN : Number(value);
  if (!range || !Number.isFinite(v)) return null;
  if (v < range.p25) return 'below';
  if (v > range.p75) return 'above';
  return 'within';
}

/**
 * typicalRangeForPost(post, range, { anchorDate }) → the additive row field.
 *   post   { views, publishedDay }  (publishedDay: 'YYYY-MM-DD', Central)
 *   range  typicalRangeOf(...) for the post's platform + category, or null
 * → { p25, p50, p75, n, weeks, position, young } or null when either the
 *   range or the post's own views is missing.
 * `young` is true for a post younger than SETTLE_DAYS on the anchor: its dot
 * is still drawn, but the tooltip says it is still collecting views.
 */
function typicalRangeForPost(post, range, { anchorDate = null } = {}) {
  if (!range || !post) return null;
  const views = post.views == null ? NaN : Number(post.views);
  if (!Number.isFinite(views)) return null;
  let young = false;
  const a = anchorDate ? Date.parse(`${String(anchorDate).slice(0, 10)}T00:00:00.000Z`) : NaN;
  const p = post.publishedDay ? Date.parse(`${String(post.publishedDay).slice(0, 10)}T00:00:00.000Z`) : NaN;
  if (Number.isFinite(a) && Number.isFinite(p)) young = (a - p) / 86_400_000 < TYPICAL_RANGE_RULES.SETTLE_DAYS;
  return {
    p25: range.p25,
    p50: range.p50,
    p75: range.p75,
    n: range.n,
    weeks: TYPICAL_RANGE_RULES.WEEKS,
    position: placeInRange(views, range),
    young,
  };
}

module.exports = {
  TYPICAL_RANGE_RULES,
  quantile,
  typicalRangeOf,
  placeInRange,
  typicalRangeForPost,
};
