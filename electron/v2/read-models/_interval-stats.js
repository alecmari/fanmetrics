'use strict';

// _interval-stats.js — the shared INTERVAL-CENSORING toolkit for this app's
// analytics.
//
// ── WHY THIS FILE EXISTS ────────────────────────────────────────────────────
// Capture in this app is MANUAL and IRREGULAR by design (CLAUDE.md: "capture is
// manual-by-design"). Measured against the owner's real database:
//
//   Delia Marsh · Spotify monthly listeners   80 intervals, MEAN GAP 12.7 days,
//                                             5.0% are one-day intervals
//   Elias Thorne  · Spotify monthly listeners  891 intervals, mean gap 1.08 days,
//                                             97.3% are one-day intervals
//   Elias Thorne  · Pandora / Amazon listeners  65 intervals, mean gap 7.4 days
//   Release stream points (most series)                     mean gap 5–12 days
//
// A reading taken on day D and the next reading taken on day D+12 tell us the
// metric moved by Δ SOMEWHERE INSIDE the half-open interval (D, D+12]. They do
// NOT tell us it moved on day D+12. Every analytic in this codebase that
// treated consecutive captures as "day-over-day movement" was converting
// interval-censored observations into day-level claims — the defect class this
// module exists to make impossible.
//
// The vocabulary here is deliberately small and blunt:
//
//   OBSERVATION INTERVAL   a half-open (startMs, endMs] window carrying ONE
//                          measured `value` and its per-day `rate`. `exact`
//                          marks an interval whose value is known to belong to
//                          exactly one day (a post's publish date) rather than
//                          being smeared across an unknown moment inside it.
//   COVERAGE               of a query window: the fraction of that window's
//                          days for which some observation interval (or a
//                          documented zero-fill) actually speaks. Never assumed
//                          to be 1.
//   RESOLUTION             the finest lag/duration a series can honestly
//                          resolve = the median length of its own observation
//                          intervals. A 12-day-cadence series cannot resolve a
//                          "3-day lag"; claiming one is spurious precision.
//
// ── THE ONE ASSUMPTION, STATED ──────────────────────────────────────────────
// When a censored interval only partially overlaps a query window, its value is
// apportioned by overlap fraction — i.e. the change is assumed UNIFORM within
// its own interval. That assumption is not free and callers must disclose it:
// every resample result carries `assumption: 'uniform-within-interval'` when
// any censored interval was split. An `exact` interval is never split (its day
// is either inside the window or it is not), so an all-exact resample carries
// `assumption: null`.
//
// Deterministic by construction: the permutation/bootstrap helpers take a
// string seed and use a fixed PRNG, so a gate that passes in a test passes in
// production for the same data.
//
// Pure arithmetic — no SQL, no Electron, no I/O. Safe to require from any read
// model.

const DAY_MS = 24 * 60 * 60 * 1000;

// ---------------------------------------------------------------------------
// Dates
// ---------------------------------------------------------------------------

function dateMs(dateStr) {
  if (!dateStr) return NaN;
  const s = String(dateStr);
  const iso = s.length <= 10 ? `${s}T00:00:00Z` : s;
  const t = new Date(iso).getTime();
  return Number.isFinite(t) ? t : NaN;
}

function isoOfMs(ms) {
  return Number.isFinite(ms) ? new Date(ms).toISOString().slice(0, 10) : null;
}

function dayDiff(aMs, bMs) {
  return Math.round((bMs - aMs) / DAY_MS);
}

// ---------------------------------------------------------------------------
// Robust statistics (no library — mirrors surge-read-model.js's _median)
// ---------------------------------------------------------------------------

// The standard consistency constant that puts MAD on the same scale as a
// normal-distribution standard deviation.
const MAD_CONSISTENCY_CONSTANT = 1.4826;

function median(values) {
  const vals = (values || []).filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (!vals.length) return null;
  const mid = Math.floor(vals.length / 2);
  return vals.length % 2 === 0 ? (vals[mid - 1] + vals[mid]) / 2 : vals[mid];
}

// Raw median absolute deviation. null when there is nothing to measure.
function mad(values) {
  const med = median(values);
  if (med == null) return null;
  return median((values || []).filter((v) => Number.isFinite(v)).map((v) => Math.abs(v - med)));
}

// MAD scaled to a σ-comparable spread. Returns null when undefined, and 0 when
// the sample is genuinely flat — callers MUST distinguish those two and must
// NEVER divide by the 0 (that is the "infinite significance" defect).
function robustScale(values) {
  const m = mad(values);
  return m == null ? null : m * MAD_CONSISTENCY_CONSTANT;
}

/**
 * robustScore(value, sample) →
 *   { score, center, scale, n, unavailable }
 *
 * A MAD-based robust analogue of a z-score. `unavailable` is a TYPED string
 * whenever a score cannot honestly be produced, and `score` is then null:
 *
 *   'no-baseline-sample'            the sample is empty
 *   'baseline-variation-unavailable' the sample is perfectly flat (scale 0) —
 *                                    the classic divide-by-zero that must
 *                                    NEVER become Infinity or "maximally
 *                                    significant". A flat baseline means we
 *                                    cannot say how unusual anything is, not
 *                                    that everything is unusual.
 */
function robustScore(value, sample) {
  const n = (sample || []).filter((v) => Number.isFinite(v)).length;
  const center = median(sample);
  const scale = robustScale(sample);
  if (!n || center == null || scale == null) {
    return { score: null, center: null, scale: null, n, unavailable: 'no-baseline-sample' };
  }
  if (scale === 0) {
    return { score: null, center, scale: 0, n, unavailable: 'baseline-variation-unavailable' };
  }
  if (!Number.isFinite(value)) {
    return { score: null, center, scale, n, unavailable: 'no-observation' };
  }
  return {
    score: Math.round(((value - center) / scale) * 100) / 100,
    center,
    scale,
    n,
    unavailable: null,
  };
}

/**
 * leaveOneOutRobustScores(values) → Array<same shape as robustScore>
 *
 * `result[i]` is EXACTLY `robustScore(values[i], values-without-index-i)` — the
 * LEAVE-ONE-OUT scoring of every element against all the others.
 *
 * WHY THIS EXISTS. drivers-read-model.js's detectRises scores every observation
 * interval against the OTHER intervals in its own gap bucket. Done naively that
 * is one `robustScore` per interval, and each of those sorts the whole sample
 * THREE times (median → robustScale → mad's own internal median). On the owner's
 * own database one gap bucket holds 552 intervals, so the same 551 numbers were
 * sorted 1,656 times to answer one question — measured at 117 ms for the median
 * half alone, against 0.32 ms for the shape below.
 *
 * THE ARITHMETIC. Sort the sample ONCE. Removing the element at sorted position
 * k leaves a still-sorted array whose j-th element is `sorted[j < k ? j : j+1]`,
 * so each leave-one-out MEDIAN is two index lookups rather than a sort. The MAD
 * is the median of |v − center| over that same leave-one-out array, and BOTH the
 * center and the deviations change when the excluded element changes — so no
 * shortcut is taken there. Instead, the deviations are produced ALREADY SORTED
 * in one O(n) pass: over a sorted array the largest deviation from any center is
 * at one of the two ends, so a two-pointer walk inward emits them in descending
 * order. That is still O(n) per interval, but it replaces three O(n log n) sorts
 * and their allocations.
 *
 * EXACT-EQUIVALENCE NOTES (this function is a performance shape, not a new
 * statistic — see tests/interval-stats-leave-one-out.test.js, which property-
 * checks it against the naive `robustScore` call on random samples):
 *   · The leave-one-out multiset is identical however the sort broke ties, so
 *     duplicate values are safe: an excluded value is the same number whichever
 *     of its equal positions was picked.
 *   · The deviations are the same numbers computed the same way
 *     (`Math.abs(v − center)`), and a median reads a SORTED sequence by index —
 *     so producing them pre-sorted by merge rather than by `.sort()` cannot move
 *     the result.
 *   · A NON-FINITE entry falls back to the naive path outright. `robustScore`
 *     FILTERS non-finite values out of its sample, so the leave-one-out sample
 *     would not have length n−1 and the index arithmetic above would be wrong.
 *     Correctness beats the last milliseconds.
 */
function leaveOneOutRobustScores(values) {
  const arr = Array.isArray(values) ? values : [];
  const n = arr.length;
  const out = new Array(n);

  let allFinite = true;
  for (let i = 0; i < n; i++) {
    if (!Number.isFinite(arr[i])) { allFinite = false; break; }
  }
  if (!allFinite || n < 2) {
    for (let i = 0; i < n; i++) {
      out[i] = robustScore(arr[i], arr.slice(0, i).concat(arr.slice(i + 1)));
    }
    return out;
  }

  // Sort once, and remember where each original element landed.
  const order = new Array(n);
  for (let i = 0; i < n; i++) order[i] = i;
  order.sort((a, b) => arr[a] - arr[b]);
  const sorted = new Array(n);
  const rank = new Array(n);
  for (let p = 0; p < n; p++) {
    sorted[p] = arr[order[p]];
    rank[order[p]] = p;
  }

  const m = n - 1; // every leave-one-out sample has this length
  const dev = new Array(m); // scratch, refilled per element
  const midLo = (m % 2 === 1) ? (m - 1) / 2 : (m / 2 - 1);
  const midHi = (m % 2 === 1) ? (m - 1) / 2 : (m / 2);

  for (let i = 0; i < n; i++) {
    const k = rank[i];
    // The leave-one-out array's j-th element, still sorted.
    const at = (j) => sorted[j < k ? j : j + 1];
    const center = (midLo === midHi) ? at(midLo) : (at(midLo) + at(midHi)) / 2;

    // Absolute deviations from `center`, emitted largest-first from the two
    // ends inward — the sorted order a median needs, without a sort.
    let lo = 0;
    let hi = m - 1;
    for (let w = m - 1; w >= 0; w--) {
      const dLo = Math.abs(at(lo) - center);
      const dHi = Math.abs(at(hi) - center);
      if (dLo >= dHi) { dev[w] = dLo; lo++; } else { dev[w] = dHi; hi--; }
    }
    const madValue = (midLo === midHi) ? dev[midLo] : (dev[midLo] + dev[midHi]) / 2;
    const scale = madValue * MAD_CONSISTENCY_CONSTANT;

    if (scale === 0) {
      out[i] = {
        score: null, center, scale: 0, n: m, unavailable: 'baseline-variation-unavailable',
      };
    } else {
      out[i] = {
        score: Math.round(((arr[i] - center) / scale) * 100) / 100,
        center,
        scale,
        n: m,
        unavailable: null,
      };
    }
  }
  return out;
}

// Pearson correlation of two equal-length numeric arrays. null when n < 2 or
// either side has zero variance (undefined, never a fabricated 0 or 1).
function pearson(xs, ys) {
  const n = xs.length;
  if (n < 2 || ys.length !== n) return null;
  let mx = 0; let my = 0;
  for (let i = 0; i < n; i++) { mx += xs[i]; my += ys[i]; }
  mx /= n; my /= n;
  let num = 0; let dx2 = 0; let dy2 = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - mx;
    const dy = ys[i] - my;
    num += dx * dy; dx2 += dx * dx; dy2 += dy * dy;
  }
  if (dx2 === 0 || dy2 === 0) return null;
  return num / Math.sqrt(dx2 * dy2);
}

// ---------------------------------------------------------------------------
// Per-platform LEVEL forward-fill + cohort stamping (2026-08-28 cold audit
// #2.2 / briefing-twin follow-up)
// ---------------------------------------------------------------------------

/**
 * forwardFillLevelCohorts(entries, onContribute?) →
 *   { byDate: Map<date, value>, cohortByDate: Map<date, string[]> }
 *
 * The LEVEL-metric forward-fill-and-cohort-stamp CORE shared by every read
 * model that sums a per-platform LEVEL metric into one combined series —
 * correlation-read-model.js's `_sumPerPlatformDaily` carries its own inline
 * copy of this exact algorithm (this function is its extracted twin, not yet
 * wired back into that file); briefing-read-model.js's `_sumPerPlatformDaily`
 * calls it directly rather than re-implementing it a third time.
 *
 * `entries` is `[{ key, points: [{date, value}] }]`, each entry's `points`
 * ascending by date and already screened for absence by the caller (a missing
 * capture must never reach here coerced to 0 — see observationIntervals()'s
 * own absence-screening note).
 *
 * Forward-fills each entry's own last-known value across the FULL merged date
 * axis (its last real value at/before that date; NEVER back-filled before its
 * own first point) and sums the carried values into `byDate`. Every date is
 * also stamped in `cohortByDate` with the SORTED list of contributor `key`s
 * whose forward-filled value is included in that date's sum — the exact
 * membership `observationIntervals()`'s COHORT CENSORING check needs to
 * refuse a diff across a date where a platform's first-ever capture joined
 * the total (that jump is the total changing what it is a total OF, not a
 * movement of anything — the class that fabricated a +347,096 "rise" on the
 * owner's own database).
 *
 * `key` must distinguish every real contributor (e.g. a platformKey, not a
 * base-platform that collapses `instagram` and `instagram_2` into one
 * cohort member) — collapsing two distinct contributors onto one key would
 * silently hide the second one's join event from the cohort check.
 *
 * `onContribute(key, date, carriedValue)`, if given, is invoked once per
 * (entry, date-it-covers) pair — e.g. for a caller that also wants a
 * per-contributor provenance weighting alongside the combined sum, without a
 * second forward-fill pass over the same data.
 */
function forwardFillLevelCohorts(entries, onContribute) {
  const allDates = new Set();
  for (const { points } of (entries || [])) {
    for (const pt of (points || [])) allDates.add(pt.date);
  }
  const dateAxis = Array.from(allDates).sort();

  const byDate = new Map();
  const cohortByDate = new Map();
  for (const { key, points } of (entries || [])) {
    let idx = 0;
    let carried = null;
    for (const date of dateAxis) {
      while (idx < points.length && points[idx].date <= date) {
        carried = points[idx].value;
        idx++;
      }
      if (carried == null) continue; // before this entry's first real point
      byDate.set(date, (byDate.get(date) || 0) + carried);
      const members = cohortByDate.get(date);
      if (members) members.push(key);
      else cohortByDate.set(date, [key]);
      if (onContribute) onContribute(key, date, carried);
    }
  }
  return { byDate, cohortByDate };
}

// ---------------------------------------------------------------------------
// Observation intervals
// ---------------------------------------------------------------------------

// A metric series' TEMPORAL TYPE decides how it becomes observation intervals.
// This is a property of how the series was BUILT, not of what it is called —
// see correlation-read-model.js's METRIC_TEMPORAL_TYPE table for the mapping
// and trends-hub-read-model.js for the builders each entry cites.
//
//   'level'         an irregularly sampled LEVEL (followers, monthly
//                   listeners). Movement is the difference between adjacent
//                   captures and is CENSORED across the gap between them.
//   'flow-censored' a per-capture accrual already differenced upstream
//                   (trends-hub's streamsTotal `_streamDeltas`). The point's
//                   value accrued somewhere since the PREVIOUS point — it is
//                   already an interval observation and must NEVER be
//                   differenced a second time.
//   'flow-exact'    an exactly-dated per-day flow (publish-date cohorts:
//                   engagement, postViews). The date is the post's own publish
//                   date, known exactly; the value belongs to that one day and
//                   is not censored. It must NEVER be differenced at all — the
//                   day-over-day change of two independent daily cohorts is not
//                   a movement of anything.
const TEMPORAL_TYPES = Object.freeze(['level', 'flow-censored', 'flow-exact']);

/**
 * observationIntervals(series, temporalType) → Interval[]
 *
 * Interval = { startMs, endMs, startDate, endDate, days, value, rate, exact }
 *   half-open (startMs, endMs]; `days` = endMs−startMs in days (>= 1);
 *   `rate` = value / days (per-day); `exact` = the value belongs to exactly one
 *   known day.
 *
 * `series` is an ascending [{date, value}] array (the shape every trends-hub
 * metric emits). Non-finite values and unparseable dates are dropped, never
 * coerced to 0.
 *
 * LEVEL and FLOW-CENSORED both drop their FIRST point: a level's first capture
 * has no prior to difference against, and a flow-censored point's accrual
 * window opens at the previous capture, which does not exist for the first
 * point. Inventing a one-day window for either would be exactly the fabricated
 * precision this module exists to prevent.
 *
 * COHORT CENSORING (2026-08-28 cold audit #2.2). A point may carry an optional
 * `cohort` string naming WHAT the value is a sum of — correlation-read-model's
 * `_sumPerPlatformDaily` stamps one on every point of a combined LEVEL series.
 * When two adjacent points carry DIFFERENT cohorts, their difference is not a
 * movement of the quantity: it is the quantity changing what it measures. The
 * interval across that change is therefore never emitted, and the series
 * resumes with the very next interval once the cohort holds still. Only 'level'
 * is affected — a flow's contributors joining is a real new flow, not a level
 * appearing from nowhere — and a series with no `cohort` field anywhere behaves
 * exactly as it always did.
 *
 * The censored intervals are not thrown away. They are reported on the returned
 * array's NON-ENUMERABLE `censored` property, each typed with its reason and
 * the two cohorts, so a caller can disclose how much of the series it could not
 * read rather than quietly returning a shorter list. Non-enumerable so the
 * array still deep-equals a plain Interval[] and still serializes as one.
 */
function observationIntervals(series, temporalType) {
  const pts = (Array.isArray(series) ? series : [])
    .map((p) => ({
      date: p && p.date ? String(p.date).slice(0, 10) : null,
      // Number(null) is 0 and Number('') is 0. An ABSENT value must never
      // become a measured zero — that is the exact fabrication class this
      // module exists to prevent, so absence is screened before coercion.
      value: (p && p.value !== null && p.value !== undefined && p.value !== '')
        ? Number(p.value) : NaN,
      cohort: (p && typeof p.cohort === 'string') ? p.cohort : null,
    }))
    .filter((p) => p.date && Number.isFinite(p.value) && Number.isFinite(dateMs(p.date)))
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));

  const censored = [];
  const out = [];
  Object.defineProperty(out, 'censored', { value: censored, enumerable: false });
  if (temporalType === 'flow-exact') {
    for (const p of pts) {
      const endMs = dateMs(p.date);
      out.push({
        startMs: endMs - DAY_MS,
        endMs,
        startDate: isoOfMs(endMs - DAY_MS),
        endDate: p.date,
        days: 1,
        value: p.value,
        rate: p.value,
        exact: true,
      });
    }
    return out;
  }

  for (let i = 1; i < pts.length; i++) {
    const prev = pts[i - 1];
    const cur = pts[i];
    const startMs = dateMs(prev.date);
    const endMs = dateMs(cur.date);
    const days = dayDiff(startMs, endMs);
    if (!(days >= 1)) continue; // duplicate/unordered dates carry no interval
    // The two ends are sums of different contributor sets, so their difference
    // is not a movement observation — see the COHORT CENSORING note above.
    if (temporalType === 'level'
        && prev.cohort !== null && cur.cohort !== null
        && prev.cohort !== cur.cohort) {
      censored.push({
        startMs,
        endMs,
        startDate: prev.date,
        endDate: cur.date,
        days,
        reason: 'platform-cohort-changed',
        cohortBefore: prev.cohort,
        cohortAfter: cur.cohort,
      });
      continue;
    }
    const value = temporalType === 'level' ? (cur.value - prev.value) : cur.value;
    out.push({
      startMs,
      endMs,
      startDate: prev.date,
      endDate: cur.date,
      days,
      value,
      rate: value / days,
      exact: false,
    });
  }
  return out;
}

// Median interval length in days — a series' honest RESOLUTION. null when the
// series carries no intervals at all.
function medianIntervalDays(intervals) {
  return median((intervals || []).map((iv) => iv.days));
}

/**
 * resampleRate(intervals, windowStartMs, windowEndMs, opts) →
 *   { rate, total, windowDays, coveredDays, coverage, split, assumption }
 *
 * The per-day rate of `intervals` over the half-open query window
 * (windowStartMs, windowEndMs], apportioning each overlapping interval by the
 * fraction of ITS OWN length that falls inside the window.
 *
 * `rate` is total / coveredDays — the rate over the part of the window we
 * actually observed — and `coverage` says how much of the window that was.
 * A caller that wants "the rate over the whole window" must gate on coverage
 * itself; this function never pretends an unobserved day was a zero one.
 *
 * opts.zeroFillSpan — { startMs, endMs } for FLOW-EXACT series only. Post
 * history is a COMPLETE enumeration over its own span: a day inside the span
 * with no post really did have zero publishing activity, unlike a missing
 * capture. Days inside the window ∩ span that no interval covers are then
 * counted as covered with value 0. Never pass this for a captured series.
 */
function resampleRate(intervals, windowStartMs, windowEndMs, opts = {}) {
  const windowDays = dayDiff(windowStartMs, windowEndMs);
  const base = {
    rate: null, total: 0, windowDays, coveredDays: 0, coverage: 0, split: false, assumption: null,
  };
  if (!(windowDays >= 1)) return base;

  let total = 0;
  let coveredDays = 0;
  let split = false;

  for (const iv of (intervals || [])) {
    const lo = Math.max(iv.startMs, windowStartMs);
    const hi = Math.min(iv.endMs, windowEndMs);
    const overlapDays = dayDiff(lo, hi);
    if (!(overlapDays >= 1)) continue;
    if (iv.exact) {
      // An exact interval is one known day — it is inside or it is not; it is
      // never apportioned.
      total += iv.value;
      coveredDays += 1;
      continue;
    }
    if (overlapDays < iv.days) split = true;
    total += iv.value * (overlapDays / iv.days);
    coveredDays += overlapDays;
  }

  const zf = opts.zeroFillSpan;
  if (zf && Number.isFinite(zf.startMs) && Number.isFinite(zf.endMs)) {
    const lo = Math.max(zf.startMs, windowStartMs);
    const hi = Math.min(zf.endMs, windowEndMs);
    const spanDays = dayDiff(lo, hi);
    if (spanDays > coveredDays) coveredDays = spanDays; // the silent days are measured zeros
  }

  if (coveredDays <= 0) return base;
  return {
    rate: total / coveredDays,
    total,
    windowDays,
    coveredDays,
    coverage: Math.min(1, coveredDays / windowDays),
    split,
    assumption: split ? 'uniform-within-interval' : null,
  };
}

// ---------------------------------------------------------------------------
// Deterministic randomness (permutation + bootstrap gates)
// ---------------------------------------------------------------------------

function seedFromString(str) {
  let h = 2166136261 >>> 0;
  const s = String(str == null ? '' : str);
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

// mulberry32 — small, fast, fully deterministic for a given seed.
function makeRng(seed) {
  let a = (typeof seed === 'number' ? seed : seedFromString(seed)) >>> 0;
  return function rng() {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * circularShiftOffsets(n, minOffset, maxCount, rng) → number[]
 *
 * The offsets for a CIRCULAR-SHIFT null test on n chronologically ordered
 * paired observations. Shifting one side's values around the ring destroys the
 * cross-series association while preserving each side's OWN autocorrelation —
 * which is precisely what a naive i.i.d. shuffle gets wrong, and why a trending
 * pair of series looks "significant" under the wrong null.
 *
 * Offsets within `minOffset` of 0 (and of n) are excluded because a tiny shift
 * leaves the real relationship largely intact. When the ring is small enough
 * that every admissible offset fits inside `maxCount`, ALL of them are returned
 * and the resulting test is EXACT rather than sampled.
 */
function circularShiftOffsets(n, minOffset, maxCount, rng) {
  const admissible = [];
  for (let d = minOffset; d <= n - minOffset; d++) admissible.push(d);
  if (!admissible.length) return [];
  if (admissible.length <= maxCount) return admissible;
  const picked = [];
  const seen = new Set();
  let guard = 0;
  while (picked.length < maxCount && guard < maxCount * 20) {
    guard++;
    const d = admissible[Math.floor(rng() * admissible.length)];
    if (seen.has(d)) continue;
    seen.add(d);
    picked.push(d);
  }
  return picked.sort((a, b) => a - b);
}

/**
 * circularShiftOffsetsByDays(timestampsMs, minShiftDays, minOffsetPositions,
 *                            maxCount, rng) → { offsets, admissible }
 *
 * The DAY-AWARE exclusion zone for the circular-shift null (W4). The positional
 * helper above converts a required day-shift into a number of POSITIONS using
 * the series' MEDIAN spacing — which is only sound when spacing is roughly
 * uniform. On a MIXED CADENCE (this app's normal case: a series that is daily
 * for months and then jumps by 12 days) the median is not representative of any
 * particular offset, so a shift of k positions can realize far FEWER days than
 * the exclusion zone was meant to guarantee. The relationship then survives the
 * shift, and a null draw that still contains the association is not a null.
 *
 * This computes the realized shift PER OFFSET from the ACTUAL anchor
 * timestamps, and admits an offset only when its MINIMUM realized day-shift
 * across the whole ring clears `minShiftDays`. Wrap-around pairs displace to the
 * far end of the series and are therefore large by construction; the binding
 * constraint is the smallest non-wrapping gap.
 *
 * `minOffsetPositions` is kept as an independent floor so a very short ring
 * cannot admit a 1-position shift on the strength of one wide gap alone.
 *
 * Returns BOTH the chosen offsets and the total `admissible` count, because the
 * caller's `exact` bookkeeping means "every admissible offset was used, none
 * sampled" — a claim that cannot be reconstructed from a positional formula
 * once admissibility stops being a contiguous range.
 */
function circularShiftOffsetsByDays(timestampsMs, minShiftDays, minOffsetPositions, maxCount, rng) {
  const ts = (timestampsMs || []).filter((t) => Number.isFinite(t));
  const n = ts.length;
  if (n < 2) return { offsets: [], admissible: 0 };

  const admissible = [];
  for (let d = Math.max(1, minOffsetPositions); d <= n - Math.max(1, minOffsetPositions); d++) {
    let minShift = Infinity;
    for (let i = 0; i < n; i++) {
      const shiftDays = Math.abs(ts[(i + d) % n] - ts[i]) / DAY_MS;
      if (shiftDays < minShift) minShift = shiftDays;
    }
    if (minShift >= minShiftDays) admissible.push(d);
  }
  if (!admissible.length) return { offsets: [], admissible: 0 };
  if (admissible.length <= maxCount) {
    return { offsets: admissible, admissible: admissible.length };
  }
  const picked = [];
  const seen = new Set();
  let guard = 0;
  while (picked.length < maxCount && guard < maxCount * 20) {
    guard++;
    const d = admissible[Math.floor(rng() * admissible.length)];
    if (seen.has(d)) continue;
    seen.add(d);
    picked.push(d);
  }
  return { offsets: picked.sort((a, b) => a - b), admissible: admissible.length };
}

/**
 * movingBlockIndices(n, rng) → number[] of length n
 *
 * A moving-block bootstrap resample of 0..n-1. Contiguous blocks of length
 * ceil(sqrt(n)) are drawn with replacement, so short-range dependence inside
 * the series survives the resample (an i.i.d. bootstrap would destroy it and
 * make an unstable argmax look stable).
 */
function movingBlockIndices(n, rng) {
  if (n <= 0) return [];
  const blockLen = Math.max(2, Math.ceil(Math.sqrt(n)));
  const out = [];
  while (out.length < n) {
    const start = Math.floor(rng() * n);
    for (let k = 0; k < blockLen && out.length < n; k++) out.push((start + k) % n);
  }
  return out;
}

module.exports = {
  DAY_MS,
  MAD_CONSISTENCY_CONSTANT,
  TEMPORAL_TYPES,
  dateMs,
  isoOfMs,
  dayDiff,
  median,
  mad,
  robustScale,
  robustScore,
  leaveOneOutRobustScores,
  pearson,
  forwardFillLevelCohorts,
  observationIntervals,
  medianIntervalDays,
  resampleRate,
  seedFromString,
  makeRng,
  circularShiftOffsets,
  circularShiftOffsetsByDays,
  movingBlockIndices,
};
