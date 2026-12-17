// adapters/_shared/typical-range.js — release-18 insights (2026-10-26).
//
// The TYPICAL-RANGE CAPSULE's model (Weather's ten-day bars): the account's own
// 25th–75th percentile of views for posts like this one is the capsule, the
// median is a tick inside it, and this post is the dot. The numbers come from
// the post-history read model's additive `typicalRange` row field
// (electron/v2/read-models/_typical-range.js); nothing here recomputes them.
//
// SCALE. The track runs from 0 to twice the 75th percentile, so the capsule
// always sits in the left half with room to show "above". A post past the end
// of the track is drawn AT the end with `clamped: true` (the tooltip still
// prints its real figure) rather than squeezing the capsule to a sliver.
//
// Pure: no DOM, no clock. Text out; the view escapes it.

import { fmtCount } from '../../lib/passport-format.js';
import { getPlatformMeta } from '../../lib.js';

const CATEGORY_WORDS = Object.freeze({ reel: 'reels and shorts', video: 'videos', post: 'posts' });

const pct = (v) => Math.round(Math.max(0, Math.min(1, v)) * 1000) / 10;

/**
 * capsuleModel(range, views) → geometry in percent of the track, or null.
 *   { lo, width, median, dot, clamped, position, young }
 */
export function capsuleModel(range, views) {
  if (!range) return null;
  const p25 = Number(range.p25);
  const p50 = Number(range.p50);
  const p75 = Number(range.p75);
  const v = views == null ? NaN : Number(views);
  if (![p25, p50, p75].every(Number.isFinite) || !(p75 > 0) || !Number.isFinite(v)) return null;
  const hi = p75 * 2;
  return {
    lo: pct(p25 / hi),
    width: Math.max(1, pct((p75 - p25) / hi)),
    median: pct(p50 / hi),
    dot: pct(v / hi),
    clamped: v > hi,
    position: range.position || (v < p25 ? 'below' : v > p75 ? 'above' : 'within'),
    young: range.young === true,
  };
}

/**
 * capsuleTooltip(range, { views, basePlatform, category }) → the explanation.
 * "Typical range for Instagram reels and shorts: 1,200–3,400 views — the middle
 *  half of 18 posts over the last 12 weeks (median 2,100). This post: 5,600
 *  views, above that range."
 */
export function capsuleTooltip(range, { views = null, basePlatform = null, category = null } = {}) {
  if (!range) return '';
  const plat = basePlatform ? (getPlatformMeta(basePlatform).name || basePlatform) : '';
  const kind = CATEGORY_WORDS[category] || 'posts';
  const what = plat ? `${plat} ${kind}` : kind;
  const r = (v) => fmtCount(Math.round(Number(v)));
  const weeks = Number(range.weeks) || 12;
  let s = `Typical range for ${what}: ${r(range.p25)}–${r(range.p75)} views — the middle half of `
    + `${fmtCount(range.n)} posts over the last ${weeks} weeks (median ${r(range.p50)}).`;
  const v = Number(views);
  if (views != null && Number.isFinite(v)) {
    const where = range.position === 'above' ? 'above that range'
      : range.position === 'below' ? 'below that range' : 'inside that range';
    s += ` This post: ${r(v)} views, ${where}.`;
    if (range.young === true) s += ' It is under a week old and still collecting views.';
  }
  return s;
}

/** categoryOf(postType, basePlatform) → 'reel' | 'video' | 'post' (the read model's rule). */
export function categoryOf(postType, basePlatform) {
  const t = String(postType || '').toLowerCase();
  const b = String(basePlatform || '').toLowerCase();
  if (['reel', 'clip', 'clips', 'short', 'shorts'].includes(t)) return 'reel';
  if (t === 'video' || t === 'long') return 'video';
  if (!t && b === 'tiktok') return 'reel';
  if (!t && b === 'youtube') return 'video';
  return 'post';
}
