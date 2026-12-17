'use strict';

// THE ONE OUTLIER RULE — 2026-09-25 optimize-16 w0-4, made THE post "vs usual"
// rule by w1a unit 0.14 (DESIGN-1.6 §4.6).
//
// OWNER DEFECT (ask-reports-top-posts-are-recent-posts, data-truth-report-
// glance-unlabelled): the report counted "outliers" as posts at 2× or more of
// their account's median AMONG THE 10 NEWEST PRINTED ROWS, and printed the page
// size (10) when none qualified; Ask advertised "×3 or more above baseline" over
// the latest 500 posts; the Today digest used a MAD detector. Three outlier
// numbers from one dataset. Then (w1a) Ask and the report cover called the
// Instagram Voice reel "best" at ×217, a ratio whose ages differ, while Content
// led with the same-age Facebook upload.
//
// The rule, stated once:
//   A post's multiple is its "vs usual" ratio from
//   electron/v2/read-models/presentation/post-performance.js — the same
//   account connection and post category, at the same age where possible, over
//   the 90 days before it, with its basis ('same_age' or 'ages_differ').
//   A post is an outlier when that multiple is at least OUTLIER_MULTIPLE.
//   Only posts published inside the period are counted, and the denominator is
//   the posts in the period whose multiple could be measured.
//
// INPUT. A post row may carry either
//   * `performance`: a postPerformance() result (the one rule), or
//   * `typicalMultiple` alone: the post-history read model's legacy multiple
//     (latest views over the median of recent posts' LATEST views). Its ages
//     differ by construction, so it is read as an 'ages_differ' ratio — never
//     as a same-age one.
// `performance` wins when both are present. attachPerformance() joins a
// loadPostPerformance() read onto rows by id. The report's "Top posts &
// outliers" (sections/content.js) does exactly that before it ranks, counts
// and prints (2026-09-25 w1ai integrator A), so the report reads this one
// rule; the legacy path is only for a row the loader could not judge.
//
// ORDER. Same-age ratios first (highest first), then ages-differ ratios, then
// posts with no multiple (newest first). "Best post" is the highest same-age
// ratio, never an ages-differ one.
//
// Ask (renderer/social/screens/explore/ask.js, its outliers preset thr 3) must
// read this same threshold; that change belongs to the Ask rebuild (wave 2.7)
// and is handed over, not made here.

const {
  PERF_RULE, BASIS, compareByUsual, bestOf,
} = require('../read-models/presentation/post-performance');

const OUTLIER_MULTIPLE = PERF_RULE.outlierMultiple;

/**
 * multipleOf(post) → { ratio, basis } | null — the multiple this rule reads
 * off a row (see INPUT above). null when the post has none.
 */
function multipleOf(post) {
  if (!post || typeof post !== 'object') return null;
  const perf = post.performance;
  if (perf && typeof perf === 'object') {
    if (perf.basis === BASIS.NONE || !Number.isFinite(perf.ratio)) return null;
    return { ratio: perf.ratio, basis: perf.basis };
  }
  const m = post.typicalMultiple;
  if (Number.isFinite(m)) return { ratio: m, basis: BASIS.AGES_DIFFER };
  return null;
}

/**
 * isOutlier(multipleOrPost) → true when the multiple meets the rule. Takes a
 * bare number (the w0-4 signature) or a post row.
 */
function isOutlier(x) {
  if (typeof x === 'number') return Number.isFinite(x) && x >= OUTLIER_MULTIPLE;
  const m = multipleOf(x);
  return !!m && m.ratio >= OUTLIER_MULTIPLE;
}

/**
 * countOutliers(posts) → { outliers, measured, unmeasured } over EVERY post
 * given (the whole period, never a printed page). A post with no multiple (no
 * captured views, or too thin a baseline) is unmeasured — never a non-outlier.
 */
function countOutliers(posts) {
  const c = countOutliersByBasis(posts);
  return { outliers: c.outliers, measured: c.measured, unmeasured: c.unmeasured };
}

/**
 * countOutliersByBasis(posts) → countOutliers' figures plus how many of the
 * measured posts (and of the outliers) were compared at the same age, so a
 * sentence can carry its basis: { outliers, measured, unmeasured,
 * sameAge: { measured, outliers }, agesDiffer: { measured, outliers } }.
 */
function countOutliersByBasis(posts) {
  const out = {
    outliers: 0, measured: 0, unmeasured: 0,
    sameAge: { measured: 0, outliers: 0 },
    agesDiffer: { measured: 0, outliers: 0 },
  };
  for (const p of (Array.isArray(posts) ? posts : [])) {
    const m = multipleOf(p);
    if (!m) { out.unmeasured += 1; continue; }
    out.measured += 1;
    const bucket = m.basis === BASIS.SAME_AGE ? out.sameAge : out.agesDiffer;
    bucket.measured += 1;
    if (m.ratio >= OUTLIER_MULTIPLE) { out.outliers += 1; bucket.outliers += 1; }
  }
  return out;
}

function _asResult(post) {
  const m = multipleOf(post);
  return m ? { ratio: m.ratio, basis: m.basis } : { ratio: null, basis: BASIS.NONE };
}

/**
 * rankByUsual(posts) → a NEW array: same-age multiples first (highest first),
 * then ages-differ multiples (highest first), then unmeasured posts, newest
 * first. Ties keep the read model's order.
 */
function rankByUsual(posts) {
  const list = (Array.isArray(posts) ? posts : []).map((p, i) => ({ p, i, r: _asResult(p) }));
  list.sort((a, b) => {
    const c = compareByUsual(a.r, b.r);
    if (c !== 0) return c;
    if (a.r.basis === BASIS.NONE && b.r.basis === BASIS.NONE) {
      const ad = (a.p && a.p.publishedAt) || '';
      const bd = (b.p && b.p.publishedAt) || '';
      if (ad !== bd) return ad < bd ? 1 : -1;
    }
    return a.i - b.i;
  });
  return list.map((x) => x.p);
}

/**
 * bestPost(posts) → the row with the highest SAME-AGE multiple, or null. An
 * ages-differ multiple is never "best"; a caller with none says so.
 */
function bestPost(posts) {
  const rows = (Array.isArray(posts) ? posts : []).filter(Boolean);
  const best = bestOf(rows.map((p) => ({ ...(_asResult(p)), _row: p })));
  return best ? best._row : null;
}

/**
 * attachPerformance(posts, results) → NEW rows, each with `performance` set
 * from a loadPostPerformance() result of the same post id (rows without one
 * are returned unchanged).
 */
function attachPerformance(posts, results) {
  const byId = new Map();
  for (const r of (Array.isArray(results) ? results : [])) {
    if (r && r.postId != null) byId.set(String(r.postId), r);
  }
  return (Array.isArray(posts) ? posts : []).map((p) => {
    if (!p || p.id == null) return p;
    const r = byId.get(String(p.id));
    return r ? { ...p, performance: r } : p;
  });
}

module.exports = {
  OUTLIER_MULTIPLE,
  multipleOf,
  isOutlier,
  countOutliers,
  countOutliersByBasis,
  rankByUsual,
  bestPost,
  attachPerformance,
};
