'use strict';

// drivers-read-model.js — "What might explain this rise?"
//
// Finds rises in a metric, enumerates EVERY post/release/import before each
// one (no pre-selection), and ranks co-occurrence with the evidence stated on
// each candidate. Capture is irregular, so a rise is only known to lie in
// (P, C]: rises carry an interval, lags are ranges, rates are per-day and
// judged within their own gap bucket, and no surface may pin a rise to a day.
// COPY LAW: candidates 'preceded' or 'co-occurred'; never a causal verb.
// Scoring uses fixed facet weights; a missing facet scores 0 and keeps its
// weight in the denominator. Reads existing tables only; never throws.

const { tryDb } = require('../db/helpers/db-safe');
const { resolvePersonaPlatformKeys, personaPlatformClause } = require('./_persona-scope');
const { STREAMING_CATALOG_BASE_PLATFORMS } = require('./_metric-capability');
const { _resolveMetricSeries, METRIC_TEMPORAL_TYPE, TIME_BASIS } = require('./correlation-read-model');
const IS = require('./_interval-stats');

const DAY_MS = IS.DAY_MS;

// ── SENSITIVITY PROFILES ── the owner's one coarse, visible control.
//   risePercentile    percentile of the SERIES' OWN upward-interval residuals
//                     an interval must reach to be a rise (see _seriesThreshold)
//   riseResidualMin   robust-deviation bar used instead when the series has
//                     fewer than MIN_PERCENTILE_SAMPLE scored upward intervals
//   lookbackDays      how far before a rise window a candidate may sit
//   minConfidence     the bar for the ranked list
//   borderlineFloor   candidates between this and minConfidence are returned
//                     SEPARATELY, browsable, never silently dropped
//   maxCandidates     per rise, after ranking
// A quiet period legitimately returns no rises ('no-rise-cleared-this-sensitivity').
const PROFILES = Object.freeze({
  strict: Object.freeze({
    id: 'strict',
    label: 'strong signals only',
    risePercentile: 0.94,
    riseResidualMin: 1.5,
    lookbackDays: 7,
    // Lower than the lookback alone suggests: the 7-day lookback already
    // lowers proximity-driven confidence, and a bar nothing can clear is a
    // refusal, not a threshold.
    minConfidence: 0.38,
    borderlineFloor: 0.25,
    maxCandidates: 5,
  }),
  balanced: Object.freeze({
    id: 'balanced',
    label: 'balanced',
    risePercentile: 0.77,
    riseResidualMin: 1,
    lookbackDays: 14,
    minConfidence: 0.3,
    borderlineFloor: 0.18,
    maxCandidates: 8,
  }),
  exploratory: Object.freeze({
    id: 'exploratory',
    label: 'everything worth a look',
    risePercentile: 0.45,
    riseResidualMin: 0.6,
    lookbackDays: 28,
    minConfidence: 0.15,
    borderlineFloor: 0.05,
    maxCandidates: 15,
  }),
});
const PROFILE_IDS = Object.freeze(Object.keys(PROFILES));
const DEFAULT_PROFILE = 'balanced';

// Metrics a rise can be detected in. All are already-audited hub series.
const RISE_METRICS = Object.freeze(['monthlyListeners', 'followers', 'streamsTotal']);

// ── STATISTICAL FLOORS ──────────────────────────────────────────────────────

// A rise's rate is judged against OTHER intervals in the same gap bucket. Fewer
// than this many comparable intervals and there is no distribution to judge
// against — the answer is a typed unavailable, not a guess.
const MIN_COMPARABLE_INTERVALS = 8;

// A per-series percentile needs a distribution to be a percentile OF. Below
// this many scored upward intervals the profile's robust-deviation bar is used
// instead, and the result's `threshold.basis` says so.
const MIN_PERCENTILE_SAMPLE = 20;

// The one sentence an empty-but-honest answer carries.
const QUIET_PERIOD_MESSAGE = 'No event stood out this period';

// A recurrence rate computed from fewer than this many comparable events is
// noise wearing a percentage sign.
const MIN_RECURRENCE_EVENTS = 5;

// Gap buckets, in days. 1-day and 12-day interval rates are different
// distributions, so each interval is judged only against its own bucket.
const GAP_BUCKETS = Object.freeze([
  Object.freeze({ id: '1d', min: 1, max: 1 }),
  Object.freeze({ id: '2-3d', min: 2, max: 3 }),
  Object.freeze({ id: '4-7d', min: 4, max: 7 }),
  Object.freeze({ id: '8-14d', min: 8, max: 14 }),
  Object.freeze({ id: '15-30d', min: 15, max: 30 }),
  Object.freeze({ id: '31d+', min: 31, max: Infinity }),
]);

function _gapBucket(days) {
  for (const b of GAP_BUCKETS) if (days >= b.min && days <= b.max) return b.id;
  return GAP_BUCKETS[GAP_BUCKETS.length - 1].id;
}

// Proximity decay constant, in days. An event a week before a rise window keeps
// ~37% of the proximity an event at the window's edge would have. Deliberately
// generous: this facet is meant to ORDER candidates, not to gate them.
const PROXIMITY_TAU_DAYS = 7;

// Most rises returned per profile (highest residual first).
const MAX_RISES = 12;

// ── FACET WEIGHTS ───────────────────────────────────────────────────────────
// The denominator is the SUM OF ALL WEIGHTS, always. A facet that could not be
// computed scores 0 and keeps its weight in that sum (see the header).
const FACET_WEIGHTS = Object.freeze({
  proximity: 0.35,
  riseMagnitude: 0.25,
  recurrence: 0.2,
  releaseRelatedness: 0.1,
  crossServiceCorroboration: 0.1,
});
const FACET_WEIGHT_TOTAL = Object.values(FACET_WEIGHTS).reduce((s, v) => s + v, 0);

const CONFIDENCE_TIER_STRONG = 0.5;
const CONFIDENCE_TIER_MODERATE = 0.3;

function _emptyResult(reason, extra = {}) {
  return {
    metricKey: null,
    platform: null,
    profile: null,
    rises: [],
    unavailable: reason ? { reason } : null,
    timeBasis: TIME_BASIS,
    ...extra,
  };
}

// ---------------------------------------------------------------------------
// 1 · RISE DETECTION
// ---------------------------------------------------------------------------

/**
 * _prepareIntervalScoring(series, temporalType) → the PROFILE-INDEPENDENT half
 * of detectRises: observation intervals, gap buckets, each interval's
 * leave-one-out residual against its own bucket, coverage, and the series'
 * sorted upward residuals. Depends only on the series, so loadDrivers computes
 * it once and every profile applies only its own threshold.
 *
 * Rates are divided by the series' median |rate|, then signed-log1p'd (the
 * distributions are right-skewed), so a series x1000 finds the same rises.
 */
function _prepareIntervalScoring(series, temporalType) {
  const intervals = IS.observationIntervals(series, temporalType);
  if (intervals.length < MIN_COMPARABLE_INTERVALS + 1) {
    return { intervals, insufficient: true };
  }

  // log1p alone is not scale-free, so rates are first expressed in units of
  // the series' own typical movement (median |rate| of non-zero intervals).
  const nonZero = intervals.map((o) => Math.abs(o.rate)).filter((v) => Number.isFinite(v) && v > 0);
  const scaleRef = nonZero.length ? _median(nonZero) : 1;
  const signedLog = (v) => {
    const x = v / scaleRef;
    return Math.sign(x) * Math.log1p(Math.abs(x));
  };

  // Bucket every interval by gap length, remembering each interval's position
  // in its own bucket so its leave-one-out score can be looked up by index.
  const byBucket = new Map();
  const posInBucket = new Map();
  for (const iv of intervals) {
    const b = _gapBucket(iv.days);
    let arr = byBucket.get(b);
    if (!arr) { arr = []; byBucket.set(b, arr); }
    posInBucket.set(iv, arr.length);
    arr.push(iv);
  }

  // One leave-one-out pass per bucket: each interval is scored against its
  // bucket minus itself (IS.leaveOneOutRobustScores).
  const looByBucket = new Map();
  for (const [bucketId, arr] of byBucket) {
    if (arr.length - 1 < MIN_COMPARABLE_INTERVALS) continue; // never scored anyway
    looByBucket.set(bucketId, IS.leaveOneOutRobustScores(arr.map((o) => signedLog(o.rate))));
  }

  let anyBucketScored = false;
  // COVERAGE DISCLOSURE. An interval whose bucket has too few peers (or no
  // variation) can never become a rise; on sparse series that can be a third of
  // the data, so the unscored fraction rides out on the result rather than
  // overstating what was looked at.
  let scoredIntervals = 0;
  let unscorableIntervals = 0;
  const unscorableByBucket = new Map();
  // One entry per interval, in INTERVAL ORDER — the order the coverage counters
  // and `unscorableByBucket`'s key insertion depend on.
  const perInterval = new Array(intervals.length);

  for (let i = 0; i < intervals.length; i++) {
    const iv = intervals[i];
    const bucketId = _gapBucket(iv.days);
    // The peer sample is this interval's bucket minus the interval itself.
    const peerCount = byBucket.get(bucketId).length - 1;
    const baseline = {
      gapBucket: bucketId,
      comparableIntervals: peerCount,
      required: MIN_COMPARABLE_INTERVALS,
      median: null,
      spread: null,
      unavailable: null,
    };
    let scored = null;
    if (peerCount < MIN_COMPARABLE_INTERVALS) {
      baseline.unavailable = 'insufficient-comparable-intervals';
      unscorableIntervals++;
      unscorableByBucket.set(bucketId, (unscorableByBucket.get(bucketId) || 0) + 1);
    } else {
      scored = looByBucket.get(bucketId)[posInBucket.get(iv)];
      baseline.median = scored.center;
      baseline.spread = scored.scale;
      // A gap bucket whose rates never vary cannot tell us that anything in it
      // is unusual. That is a typed unavailable, NEVER an infinite residual.
      baseline.unavailable = scored.unavailable;
      if (scored.unavailable != null) {
        unscorableIntervals++;
        unscorableByBucket.set(bucketId, (unscorableByBucket.get(bucketId) || 0) + 1);
      }
      if (scored.unavailable == null) {
        anyBucketScored = true;
        scoredIntervals++;
      }
    }
    perInterval[i] = { baseline, scored };
  }

  // The series' OWN upward-interval residuals, the sample every profile's
  // percentile is read from. Whole series, not the query window, so a quiet
  // window is judged against the series' own normal.
  const upwardScores = [];
  for (let i = 0; i < intervals.length; i++) {
    const sc = perInterval[i].scored;
    if (sc && sc.unavailable == null && intervals[i].value > 0 && Number.isFinite(sc.score)) {
      upwardScores.push(sc.score);
    }
  }
  upwardScores.sort((a, b) => a - b);

  return {
    intervals,
    insufficient: false,
    perInterval,
    anyBucketScored,
    scoredIntervals,
    unscorableIntervals,
    unscorableByBucket,
    upwardScores,
    scaleRef,
  };
}

function _median(values) {
  const v = values.slice().sort((a, b) => a - b);
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}

/**
 * _seriesThreshold(upwardScores, profile) → { value, basis, percentile, sample, required }
 *
 * The residual an interval must reach to be called a rise, taken from the
 * series' OWN distribution (nearest-rank percentile of its scored upward
 * intervals). With fewer than MIN_PERCENTILE_SAMPLE of them there is no
 * distribution to read a percentile from, so the profile's robust-deviation
 * bar is used and `basis` says so. Never below 0: a rise has to sit above its
 * own bucket's median whatever the percentile says.
 */
function _seriesThreshold(upwardScores, profile) {
  const sample = Array.isArray(upwardScores) ? upwardScores.length : 0;
  const p = Number(profile.risePercentile);
  if (sample >= MIN_PERCENTILE_SAMPLE && p > 0 && p < 1) {
    const idx = Math.min(sample - 1, Math.max(0, Math.ceil(p * sample) - 1));
    return {
      value: Math.max(0, upwardScores[idx]),
      basis: 'series-percentile',
      percentile: p,
      sample,
      required: MIN_PERCENTILE_SAMPLE,
    };
  }
  return {
    value: profile.riseResidualMin,
    basis: 'robust-deviation',
    percentile: null,
    sample,
    required: MIN_PERCENTILE_SAMPLE,
  };
}

/**
 * detectRises(series, temporalType, profile, opts) →
 *   { rises, intervals, coverage, threshold, unavailable }
 *
 * A RISE is an upward interval whose residual is > 0 and >= this series' own
 * threshold for the profile. Each rise carries its INTERVAL (windowStart,
 * windowEnd], never a single date.
 */
function detectRises(series, temporalType, profile, opts = {}) {
  // `opts.prepared` is the profile-independent half, already computed for this
  // exact (series, temporalType) pair by loadDrivers so all three sensitivities
  // share it. Absent, it is computed here and nothing else differs.
  const prep = (opts.prepared && typeof opts.prepared === 'object')
    ? opts.prepared
    : _prepareIntervalScoring(series, temporalType);
  const { intervals } = prep;
  if (prep.insufficient) {
    return {
      rises: [],
      intervals,
      unavailable: {
        reason: 'insufficient-interval-history',
        have: intervals.length,
        need: MIN_COMPARABLE_INTERVALS + 1,
      },
    };
  }

  const windowStartMs = Number.isFinite(opts.windowStartMs) ? opts.windowStartMs : -Infinity;
  const rises = [];
  const anyBucketScored = prep.anyBucketScored;
  const threshold = _seriesThreshold(prep.upwardScores, profile);

  // THE ONLY PROFILE-DEPENDENT STEP: a threshold applied to residuals that were
  // already computed above.
  for (let i = 0; i < intervals.length; i++) {
    const { baseline, scored } = prep.perInterval[i];
    if (!scored || scored.unavailable != null) continue;
    const iv = intervals[i];
    if (scored.score >= threshold.value && scored.score > 0 && iv.value > 0 && iv.endMs >= windowStartMs) {
      rises.push({
        windowStart: iv.startDate,
        windowEnd: iv.endDate,
        windowStartMs: iv.startMs,
        windowEndMs: iv.endMs,
        days: iv.days,
        delta: Math.round(iv.value * 100) / 100,
        ratePerDay: Math.round(iv.rate * 100) / 100,
        residual: scored.score,
        // The bar this rise cleared; its magnitude facet is squashed against
        // the same per-series value that admitted it.
        threshold: threshold.value,
        // Shallow copy is safe only while every `baseline` field is a
        // primitive; `prepared` is shared across profiles.
        baseline: { ...baseline },
        // The rise is CENSORED: it happened somewhere inside the window,
        // and no surface may pin it to a day.
        censored: true,
      });
    }
  }

  // What fraction of the series this answer could actually see. Cohort-censored
  // intervals (ends summed over different platform sets, refused by
  // `observationIntervals`) are disclosed here rather than silently dropped.
  const scoredIntervals = prep.scoredIntervals;
  const unscorableIntervals = prep.unscorableIntervals;
  const cohortCensored = Array.isArray(intervals.censored) ? intervals.censored : [];
  const coverage = {
    intervals: intervals.length,
    scored: scoredIntervals,
    unscorable: unscorableIntervals,
    cohortCensored: cohortCensored.length,
    cohortCensoredWindows: cohortCensored.map((iv) => ({
      windowStart: iv.startDate,
      windowEnd: iv.endDate,
      reason: iv.reason,
      cohortBefore: iv.cohortBefore,
      cohortAfter: iv.cohortAfter,
    })),
    scoredFraction: intervals.length
      ? Math.round((scoredIntervals / intervals.length) * 1000) / 1000
      : 0,
    unscorableByGapBucket: Object.fromEntries(prep.unscorableByBucket),
    // An interval is unscorable when its own gap bucket cannot supply
    // MIN_COMPARABLE_INTERVALS peers, or supplies peers with no variation.
    // Long-gap captures are the usual casualty: they are rare by definition, so
    // the bucket that would judge them never fills.
    reason: unscorableIntervals
      ? 'gap-buckets-without-a-comparable-distribution'
      : null,
  };

  if (!rises.length && !anyBucketScored) {
    return {
      rises: [],
      intervals,
      coverage,
      threshold,
      unavailable: { reason: 'no-comparable-baseline-for-any-interval' },
    };
  }
  rises.sort((a, b) => b.residual - a.residual);
  return { rises: rises.slice(0, MAX_RISES), intervals, coverage, threshold, unavailable: null };
}

// ---------------------------------------------------------------------------
// 2 · CANDIDATE ENUMERATION
// ---------------------------------------------------------------------------

// Normalized title tokens for the release-relatedness fuzzy match.
function _normalizeTitle(s) {
  return String(s == null ? '' : s)
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function _loadPosts(db, accountId, personaKeys, fromMs, toMs) {
  const clause = personaPlatformClause(personaKeys, 'p');
  const catalogBases = [...STREAMING_CATALOG_BASE_PLATFORMS];
  const catalogPlaceholders = catalogBases.map(() => '?').join(',');
  const from = new Date(fromMs).toISOString();
  const to = new Date(toMs).toISOString();
  return db.prepare(`
    SELECT p.id, p.platform_key, p.base_platform, p.post_type, p.caption, p.title,
           p.description, p.published_at, p.url,
           json_extract(p.payload_json, '$.cover') AS cover_url,
           mp.views AS views, mp.likes AS likes, mp.comments AS comments
      FROM posts p
      LEFT JOIN (
        SELECT pm.post_id, pm.views, pm.likes, pm.comments
          FROM post_metric_points pm
          JOIN (SELECT post_id, MAX(captured_at) AS latest
                  FROM post_metric_points WHERE account_id = ? GROUP BY post_id) l
            ON l.post_id = pm.post_id AND l.latest = pm.captured_at
      ) mp ON mp.post_id = p.id
     -- This predicate (published_at range) is MIRRORED in _slicePostsByWindow.
     -- Change both or neither — the superset-slice equivalence depends on it.
     WHERE p.account_id = ? AND p.deleted_at IS NULL
       AND p.published_at IS NOT NULL
       AND p.base_platform NOT IN (${catalogPlaceholders})
       ${clause.sql}
       AND p.published_at >= ? AND p.published_at <= ?
     ORDER BY p.published_at ASC
  `).all(accountId, accountId, ...catalogBases, ...clause.params, from, to);
}

function _loadReleases(db, accountId, fromMs, toMs) {
  const from = new Date(fromMs).toISOString().slice(0, 10);
  const to = new Date(toMs).toISOString().slice(0, 10);
  return db.prepare(`
    SELECT id, title, release_type, release_date, payload_json
      FROM releases
     -- This predicate (release_date range) is MIRRORED in _sliceReleasesByWindow.
     -- Change both or neither — the superset-slice equivalence depends on it.
     WHERE account_id = ? AND release_date IS NOT NULL
       AND substr(release_date, 1, 10) >= ? AND substr(release_date, 1, 10) <= ?
     ORDER BY release_date ASC
  `).all(accountId, from, to);
}

// ── IN-MEMORY SLICES OF ONE SUPERSET POST LOAD ──────────────────────────────
// Posts are loaded once per profile and each rise takes a slice, instead of
// re-running the expensive latest-metric subquery per rise. A slice must
// reproduce the SQL predicate exactly: it compares TEXT (as SQLite's BINARY
// collation does) against the same `toISOString()` bounds, so an oddly spelled
// `published_at` lands on the same side as in SQL. `filter` preserves the
// superset's ORDER BY; ties cannot reach the output (candidates are re-sorted
// by unique id, recurrence uses order-independent aggregates).
function _slicePostsByWindow(rows, fromMs, toMs) {
  const from = new Date(fromMs).toISOString();
  const to = new Date(toMs).toISOString();
  return rows.filter((p) => p.published_at >= from && p.published_at <= to);
}

function _sliceReleasesByWindow(rows, fromMs, toMs) {
  const from = new Date(fromMs).toISOString().slice(0, 10);
  const to = new Date(toMs).toISOString().slice(0, 10);
  return rows.filter((r) => {
    const d = String(r.release_date).slice(0, 10);
    return d >= from && d <= to;
  });
}

function _loadImports(db, accountId, fromMs, toMs) {
  const from = new Date(fromMs).toISOString();
  const to = new Date(toMs).toISOString();
  return db.prepare(`
    SELECT id, service, source_file, row_count, created_at
      FROM stream_imports
     WHERE account_id = ? AND created_at >= ? AND created_at <= ?
     ORDER BY created_at ASC
  `).all(accountId, from, to);
}

// ---------------------------------------------------------------------------
// 3 · SCORING FACETS
// ---------------------------------------------------------------------------

/**
 * proximity(eventMs, riseStartMs, riseEndMs) → 0..1
 *
 * A decay kernel INTEGRATED OVER THE UNKNOWN RISE MOMENT. The rise happened at
 * some unobserved instant T uniformly inside (S, N]; we cannot evaluate a decay
 * at T because we do not know T. So we average the kernel over the whole
 * interval and normalise by the best attainable value (an event exactly at S):
 *
 *   raw(E)  = ∫_max(E,S)^N exp(−(T−E)/τ) dT
 *   prox(E) = raw(E) / raw(S)
 *
 * Consequences that are the point, not side effects:
 *   · An event BEFORE the window decays as exp(−(S−E)/τ) — the further back, the
 *     less of the window it can plausibly speak to.
 *   · An event INSIDE the window scores BELOW 1 and falls toward 0 as it
 *     approaches the closing capture, because it could only explain the sliver
 *     of the interval that came after it.
 */
function proximity(eventMs, riseStartMs, riseEndMs) {
  const tau = PROXIMITY_TAU_DAYS * DAY_MS;
  const D = riseEndMs - riseStartMs;
  if (!(D > 0)) return 0;
  const denom = tau * (1 - Math.exp(-D / tau)); // raw(S)
  if (!(denom > 0)) return 0;
  if (eventMs > riseEndMs) return 0; // after the whole window — cannot precede it
  if (eventMs <= riseStartMs) {
    return Math.exp(-(riseStartMs - eventMs) / tau);
  }
  const raw = tau * (1 - Math.exp(-(riseEndMs - eventMs) / tau));
  return raw / denom;
}

// Squash a robust residual into 0..1 for weighting: 0 at the threshold that
// admitted the rise, approaching 1 well above it. Monotone and bounded, so a
// raw residual never leaks into a "confidence".
const SQUASH_SCALE = 0.5; // in residual units
function _squashResidual(residual, floor) {
  if (residual == null || !Number.isFinite(residual)) return 0;
  const over = residual - floor;
  if (over <= 0) return 0;
  return 1 - Math.exp(-over / SQUASH_SCALE);
}

// Recurrence uses a FIXED window, not the profile's lookback: the sensitivity
// chip must change WHAT SURVIVES, never how confident a given candidate looks.
const RECURRENCE_WINDOW_DAYS = 14;

/**
 * Recurrence, CHANCE-CORRECTED: of all comparable events of this kind, what
 * fraction sat within RECURRENCE_WINDOW_DAYS before a rise, relative to what
 * coincidence predicts? A frequent poster lands near rises by arithmetic, so
 * the facet is the LIFT:
 *
 *   expectedRate = (rise windows ∩ this kind's own span, inclusive days)
 *                  / (this kind's own span, days);  lift = observed / expected
 *
 * Lift 1.0 contributes nothing, 2.0 contributes fully; both ride out on the
 * evidence. "Comparable" = (kind, base platform, post type), or 'release'.
 * Fewer than MIN_RECURRENCE_EVENTS comparable events → null with the count.
 */
function _buildRecurrence(allEvents, rises) {
  const windowMs = RECURRENCE_WINDOW_DAYS * DAY_MS;
  const dayOf = (ms) => Math.floor(ms / DAY_MS);

  // The chance baseline is measured the SAME WAY hits are counted: per kind,
  //  over that kind's own [min, max] span, in whole INCLUSIVE UTC days
  //  (evDay ∈ [riseStart − window, riseEnd]). Mixing a pooled span or
  //  continuous milliseconds with day-granular hits skews every lift.
  const riseDayRanges = rises
    .map((r) => [dayOf(r.windowStartMs - windowMs), dayOf(r.windowEndMs)])
    .filter(([a, b]) => b >= a)
    .sort((x, y) => x[0] - y[0]);

  // Union of the rise windows clipped to [lo, hi], counted in inclusive days.
  // Day ranges that merely touch (curEnd, curEnd+1) are CONTIGUOUS days and
  // merge — counting them as two runs would double-count the boundary.
  const coveredDaysWithin = (lo, hi) => {
    let covered = 0;
    let curStart = null;
    let curEnd = null;
    for (const [a0, b0] of riseDayRanges) {
      const a = Math.max(a0, lo);
      const b = Math.min(b0, hi);
      if (b < a) continue;
      if (curEnd === null || a > curEnd + 1) {
        if (curEnd !== null) covered += curEnd - curStart + 1;
        curStart = a; curEnd = b;
      } else if (b > curEnd) curEnd = b;
    }
    if (curEnd !== null) covered += curEnd - curStart + 1;
    return covered;
  };

  const byKind = new Map();
  for (const ev of allEvents) {
    const arr = byKind.get(ev.kindKey) || [];
    arr.push(ev);
    byKind.set(ev.kindKey, arr);
  }
  const out = new Map();
  for (const [kindKey, evs] of byKind) {
    if (evs.length < MIN_RECURRENCE_EVENTS) {
      out.set(kindKey, {
        rate: null, hits: null, comparableEvents: evs.length, expectedRate: null, lift: null,
        windowDays: RECURRENCE_WINDOW_DAYS,
        required: MIN_RECURRENCE_EVENTS, unavailable: 'too-few-comparable-events',
      });
      continue;
    }

    // This kind's OWN span, in whole days. (A reduce rather than Math.min(...)
    // — a spread over thousands of posts can overflow the call stack.)
    let lo = Infinity;
    let hi = -Infinity;
    for (const ev of evs) {
      const d = dayOf(ev.atMs);
      if (d < lo) lo = d;
      if (d > hi) hi = d;
    }
    const spanDays = Number.isFinite(lo) && Number.isFinite(hi) ? (hi - lo + 1) : 0;
    const expectedRate = (rises.length && spanDays > 0)
      ? coveredDaysWithin(lo, hi) / spanDays
      : null;

    // The hit test must use the coverage union's predicate: both read
    // `riseDayRanges` (inclusive UTC days). Comparing raw ms against a
    // midnight `windowEndMs` would miss posts on the window's last day.
    let hits = 0;
    for (const ev of evs) {
      const evDay = dayOf(ev.atMs);
      const near = riseDayRanges.some(([a, b]) => evDay >= a && evDay <= b);
      if (near) hits++;
    }
    const rate = hits / evs.length;
    // Without a usable chance baseline the LIFT is unknown, and an uncorrected
    // rate must not stand in for it — the facet is typed unavailable instead.
    const liftAvailable = expectedRate != null && expectedRate > 0 && expectedRate < 1;
    out.set(kindKey, {
      rate: Math.round(rate * 1000) / 1000,
      hits,
      comparableEvents: evs.length,
      expectedRate: expectedRate == null ? null : Math.round(expectedRate * 1000) / 1000,
      lift: liftAvailable ? Math.round((rate / expectedRate) * 1000) / 1000 : null,
      // The span the chance baseline was measured over (this kind's own),
      // disclosed so the correction can be checked.
      spanDays,
      windowDays: RECURRENCE_WINDOW_DAYS,
      required: MIN_RECURRENCE_EVENTS,
      unavailable: liftAvailable ? null : 'no-chance-baseline',
    });
  }
  return out;
}

/**
 * Release-relatedness. A recorded post_release_links row is used when present;
 * otherwise a conservative title match, with its CONFIDENCE STATED:
 *   'recorded-link'      an actual link row exists                     → high
 *   'title-match'        the post's text contains the release's full
 *                        normalized title, and that title is long enough
 *                        to not match by accident                      → medium
 *   null                 nothing to go on                              → unknown
 *
 * A short or generic release title ("Home", "Alive") is REFUSED rather than
 * matched, because a caption containing the word "home" is not evidence.
 */
const MIN_TITLE_MATCH_CHARS = 8;

function _releaseRelatedness(db, accountId, post, releaseIndex) {
  try {
    const linked = db.prepare(
      'SELECT release_id FROM post_release_links WHERE post_id = ? LIMIT 1'
    ).get(post.id);
    if (linked && linked.release_id) {
      const rel = releaseIndex.byId.get(String(linked.release_id));
      return {
        releaseId: String(linked.release_id),
        releaseTitle: rel ? rel.title : null,
        basis: 'recorded-link',
        confidence: 'high',
      };
    }
  } catch (_) { /* table shape drift — fall through to the title match */ }

  const hay = _normalizeTitle(
    `${post.caption || ''} ${post.title || ''} ${post.description || ''}`,
  );
  if (!hay) return null;
  for (const rel of releaseIndex.list) {
    if (!rel.normalized || rel.normalized.length < MIN_TITLE_MATCH_CHARS) continue;
    if (hay.includes(rel.normalized)) {
      return {
        releaseId: rel.id,
        releaseTitle: rel.title,
        basis: 'title-match',
        confidence: 'medium',
        matchedText: rel.normalized,
      };
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// 4 · THE READ
// ---------------------------------------------------------------------------

/**
 * loadDrivers(accountId, opts) → {
 *   metricKey, platform, profile, rises, unavailable, timeBasis
 * }
 *
 * opts: { metricKey = 'monthlyListeners', platform = 'spotify',
 *         profile = 'balanced', personaId = null, windowDays = 365, now? }
 *
 * Each rise in `rises`:
 * ```
 * {
 *   windowStart, windowEnd, days, delta, ratePerDay, residual, threshold,
 *   censored: true,
 *   baseline: { gapBucket, comparableIntervals, median, spread, unavailable },
 *   corroboration: { services: [...], count, unavailable },
 *   candidates: Candidate[],     // above the profile's bar, ranked
 *   borderline: Candidate[],     // below the bar but browsable — never dropped
 *   measurementContext: Import[],// never scored, never ranked — see below
 *   candidatesConsidered: number, lookbackDays,
 * }
 * ```
 * Each Candidate:
 * ```
 * {
 *   kind: 'post' | 'release',
 *   id, title, platform, basePlatform, at, coverUrl, url,
 *   causalEligible: boolean,
 *   relation: 'preceded' | 'co-occurred',
 *   possibleLagDays: [min, max], // a RANGE. never a midpoint.
 *   confidence: 0..1, confidenceTier,
 *   evidence: {
 *     proximity: { value, tauDays },
 *     riseMagnitude: { residual, gapBucket, comparableIntervals, unavailable },
 *     recurrence: { rate, hits, comparableEvents, expectedRate, lift, ... },
 *     releaseRelatedness: { releaseId, releaseTitle, basis, confidence } | null,
 *     crossServiceCorroboration: { services, count, unavailable },
 *     missingFacets: string[],   // named, and each one COST confidence
 *   },
 * }
 * ```
 *
 * IMPORTS are listed as `measurementContext` (kind 'import', causalEligible false).
 * A CSV import is when DATA ARRIVED, not when anything happened to the artist —
 * and a rise that coincides with an import is very often an artefact of the
 * import backfilling history. Showing it is honest; ranking it as a driver would
 * not be, so it never enters the ranked list and never scores.
 *
 * Never throws.
 */
function loadDrivers(accountId, opts = {}) {
  const db = tryDb();
  if (!db || !accountId) return _emptyResult('no-database-or-account');

  const metricKey = RISE_METRICS.indexOf(opts.metricKey) >= 0 ? opts.metricKey : RISE_METRICS[0];
  const platform = opts.platform === undefined
    ? (metricKey === 'monthlyListeners' ? 'spotify' : null)
    : (opts.platform ? String(opts.platform) : null);
  // `profile: 'all'` runs every sensitivity over ONE series read, keyed by
  // profile id, so the renderer's sensitivity chip can re-derive locally.
  const wantAll = opts.profile === 'all';
  const profile = PROFILES[opts.profile] || PROFILES[DEFAULT_PROFILE];
  const windowDays = Number.isFinite(opts.windowDays) && opts.windowDays > 0
    ? Math.floor(opts.windowDays) : 365;
  // An unparseable `now` falls back to the wall clock: this read never throws,
  // even on input the IPC validator should already have rejected.
  const nowRaw = opts.now ? IS.dateMs(opts.now) : Date.now();
  const nowMs = Number.isFinite(nowRaw) ? nowRaw : Date.now();

  const account = db.prepare(
    'SELECT id FROM accounts WHERE id = ? AND archived_at IS NULL'
  ).get(accountId);
  if (!account) return _emptyResult('unknown-account');

  const base = { metricKey, platform };

  // Per-call memos: series by metric|platform, and underneath it the trends
  // hub (identical for every metric), so corroboration probes do not rebuild
  // it. Both die with the call; a cross-call cache would need invalidation.
  const seriesCache = new Map();
  const hubMemo = new Map();
  const series = (key, plat) => {
    const k = `${key}|${plat || ''}`;
    if (!seriesCache.has(k)) seriesCache.set(k, _resolveMetricSeries(accountId, key, plat, hubMemo));
    return seriesCache.get(k);
  };

  const mainSeries = series(metricKey, platform);
  if (!mainSeries.length) {
    return _emptyResult('no-metric-data', { ...base, profile: wantAll ? null : { ...profile } });
  }

  const temporalType = METRIC_TEMPORAL_TYPE[metricKey];
  const windowStartMs = nowMs - windowDays * DAY_MS;
  const personaKeys = resolvePersonaPlatformKeys(db, accountId, opts.personaId);

  // Release index for the relatedness facet — the WHOLE catalog, because a post
  // can reference a release that came out long before the window.
  const allReleases = db.prepare(
    'SELECT id, title, release_type, release_date FROM releases WHERE account_id = ?'
  ).all(accountId);
  const releaseIndex = {
    byId: new Map(allReleases.map((r) => [String(r.id), r])),
    list: allReleases.map((r) => ({
      id: String(r.id), title: r.title, normalized: _normalizeTitle(r.title),
    })),
  };

  const ctx = {
    db, accountId, metricKey, platform, temporalType, mainSeries, series,
    windowStartMs, nowMs, personaKeys, releaseIndex,
    // The profile-independent half of rise detection, computed ONCE for the one
    // series every profile examines (see _prepareIntervalScoring).
    prepared: _prepareIntervalScoring(mainSeries, temporalType),
  };

  if (!wantAll) {
    return { ...base, profile: { ...profile }, ...runProfile(ctx, profile) };
  }
  const byProfile = {};
  for (const id of PROFILE_IDS) byProfile[id] = runProfile(ctx, PROFILES[id]);
  return {
    ...base,
    profile: null,
    profiles: Object.fromEntries(PROFILE_IDS.map((id) => [id, { ...PROFILES[id] }])),
    byProfile,
    timeBasis: TIME_BASIS,
  };
}

/**
 * runProfile(ctx, profile) → { rises, intervalsExamined, coverage, unavailable,
 *                             timeBasis }
 *
 * One sensitivity setting's answer over an already-resolved series. `coverage`
 * states how much of the series could be scored at all.
 */
function runProfile(ctx, profile) {
  const { db, accountId, metricKey, platform, temporalType, mainSeries } = ctx;
  const detected = detectRises(mainSeries, temporalType, profile, {
    windowStartMs: ctx.windowStartMs,
    prepared: ctx.prepared,
  });
  if (detected.unavailable) {
    return {
      rises: [],
      intervalsExamined: detected.intervals.length,
      coverage: detected.coverage || null,
      threshold: detected.threshold || null,
      unavailable: detected.unavailable,
      timeBasis: TIME_BASIS,
    };
  }
  if (!detected.rises.length) {
    // A quiet period is an ANSWER, not a calibration failure.
    return {
      rises: [],
      intervalsExamined: detected.intervals.length,
      coverage: detected.coverage || null,
      threshold: detected.threshold || null,
      unavailable: { reason: 'no-rise-cleared-this-sensitivity', message: QUIET_PERIOD_MESSAGE },
      timeBasis: TIME_BASIS,
    };
  }

  const lookbackMs = profile.lookbackDays * DAY_MS;
  const historyFromMs = ctx.windowStartMs - lookbackMs;

  // ONE load wide enough for the recurrence population AND every per-rise
  // lookback window; each of those is a slice of it (see _slicePostsByWindow).
  // A rise's own window can open BEFORE `historyFromMs` (an interval that
  // straddles the query window's start keeps its real start) and can close after
  // `nowMs` (a capture later than an explicitly passed `now`), so the bounds are
  // the union rather than the recurrence range.
  let supFromMs = historyFromMs;
  let supToMs = ctx.nowMs;
  for (const rise of detected.rises) {
    const f = rise.windowStartMs - lookbackMs;
    if (f < supFromMs) supFromMs = f;
    if (rise.windowEndMs > supToMs) supToMs = rise.windowEndMs;
  }
  const supersetPosts = _loadPosts(db, accountId, ctx.personaKeys, supFromMs, supToMs);
  const supersetReleases = _loadReleases(db, accountId, supFromMs, supToMs);

  // The recurrence population: EVERY comparable event over the whole window.
  const allPosts = _slicePostsByWindow(supersetPosts, historyFromMs, ctx.nowMs);
  const allReleaseEvents = _sliceReleasesByWindow(supersetReleases, historyFromMs, ctx.nowMs);
  const recurrencePopulation = [
    ...allPosts.map((p) => ({
      kindKey: `post:${p.base_platform}:${p.post_type || 'unknown'}`,
      atMs: IS.dateMs(p.published_at),
    })),
    ...allReleaseEvents.map((r) => ({ kindKey: 'release', atMs: IS.dateMs(r.release_date) })),
  ].filter((e) => Number.isFinite(e.atMs));
  const recurrence = _buildRecurrence(recurrencePopulation, detected.rises);

  // Cross-service corroboration. This is evidence about the RISE — a broad,
  // multi-service move is more likely to be real, and correspondingly LESS
  // likely to be one post's doing — and it is labelled that way rather than
  // passed off as evidence about the candidate.
  const corroborationByRise = _crossServiceCorroboration(ctx.series, metricKey, platform, detected.rises);

  const rises = detected.rises.map((rise, riseIdx) => {
    const fromMs = rise.windowStartMs - lookbackMs;
    const toMs = rise.windowEndMs;
    const posts = _slicePostsByWindow(supersetPosts, fromMs, toMs);
    const releases = _sliceReleasesByWindow(supersetReleases, fromMs, toMs);
    // Per-rise query on purpose: `measurementContext` keeps this query's own
    // ORDER BY, which a superset slice could reorder on ties. The table is small.
    const imports = _loadImports(db, accountId, fromMs, toMs);
    const corrob = corroborationByRise[riseIdx];

    const candidates = [];
    for (const p of posts) {
      const atMs = IS.dateMs(p.published_at);
      if (!Number.isFinite(atMs)) continue;
      candidates.push(_scoreCandidate({
        kind: 'post',
        id: p.id,
        title: p.caption || p.title || p.description || 'Untitled post',
        platform: p.platform_key,
        basePlatform: p.base_platform,
        postType: p.post_type || null,
        at: p.published_at,
        atMs,
        coverUrl: p.cover_url || null,
        url: p.url || null,
        views: Number.isFinite(Number(p.views)) ? Number(p.views) : null,
        causalEligible: true,
        releaseRelated: _releaseRelatedness(db, accountId, p, ctx.releaseIndex),
        recurrence: recurrence.get(`post:${p.base_platform}:${p.post_type || 'unknown'}`) || null,
      }, rise, corrob, profile));
    }
    for (const r of releases) {
      const atMs = IS.dateMs(r.release_date);
      if (!Number.isFinite(atMs)) continue;
      candidates.push(_scoreCandidate({
        kind: 'release',
        id: String(r.id),
        title: r.title || 'Untitled release',
        platform: null,
        basePlatform: null,
        releaseType: r.release_type || null,
        at: String(r.release_date).slice(0, 10),
        atMs,
        coverUrl: _releaseArtwork(r.payload_json),
        url: null,
        causalEligible: true,
        // A release IS the release; relatedness is its identity, stated as such.
        releaseRelated: {
          releaseId: String(r.id), releaseTitle: r.title,
          basis: 'is-the-release', confidence: 'high',
        },
        recurrence: recurrence.get('release') || null,
      }, rise, corrob, profile));
    }

    // Imports are MEASUREMENT CONTEXT. Never scored, never ranked.
    const measurementContext = imports.map((im) => ({
      kind: 'import',
      id: String(im.id),
      title: `${im.service} import${im.source_file ? ` · ${im.source_file}` : ''}`,
      service: im.service,
      rowCount: im.row_count,
      at: im.created_at,
      causalEligible: false,
      why: 'An import is when DATA arrived, not when something happened. A rise '
        + 'that coincides with one is often the import filling in history.',
    }));

    candidates.sort((a, b) => b.confidence - a.confidence
      || (a.kind === b.kind ? 0 : (a.kind === 'release' ? -1 : 1))
      || String(a.id).localeCompare(String(b.id)));

    const ranked = candidates.filter((c) => c.confidence >= profile.minConfidence)
      .slice(0, profile.maxCandidates);
    // Below the bar but above the floor: BROWSABLE, never silently dropped —
    // the owner asked to see borderline correlations and judge them.
    const borderline = candidates.filter(
      (c) => c.confidence < profile.minConfidence && c.confidence >= profile.borderlineFloor,
    ).slice(0, profile.maxCandidates);

    return {
      ...rise,
      corroboration: corrob,
      candidates: ranked,
      borderline,
      measurementContext,
      candidatesConsidered: candidates.length,
      lookbackDays: profile.lookbackDays,
    };
  });

  return {
    rises,
    intervalsExamined: detected.intervals.length,
    coverage: detected.coverage || null,
    threshold: detected.threshold || null,
    unavailable: null,
    timeBasis: TIME_BASIS,
  };
}

function _releaseArtwork(payloadJson) {
  if (!payloadJson) return null;
  try {
    const p = JSON.parse(payloadJson);
    return p && typeof p.artworkUrl === 'string' && p.artworkUrl ? p.artworkUrl : null;
  } catch (_) { return null; }
}

// For each rise, how many OTHER captured services also show an above-median
// interval overlapping the same window. Uses the same hub series builder, so a
// corroboration reading can never disagree with what Trends charts.
function _crossServiceCorroboration(series, metricKey, platform, rises) {
  const others = [];
  const probes = metricKey === 'streamsTotal'
    ? [{ key: 'followers', platform: null }]
    : [
      { key: 'monthlyListeners', platform: 'pandora' },
      { key: 'monthlyListeners', platform: 'amazon' },
      { key: 'monthlyListeners', platform: 'applemusic' },
      { key: 'streamsTotal', platform: null },
    ];
  for (const probe of probes) {
    if (probe.key === metricKey && (probe.platform || null) === (platform || null)) continue;
    const s = series(probe.key, probe.platform);
    if (s.length < 3) continue;
    const ivs = IS.observationIntervals(s, METRIC_TEMPORAL_TYPE[probe.key]);
    if (ivs.length < 3) continue;
    const med = IS.median(ivs.map((iv) => iv.rate));
    others.push({ label: probe.platform || probe.key, intervals: ivs, median: med });
  }
  return rises.map((rise) => {
    if (!others.length) {
      return { services: [], count: 0, unavailable: 'no-other-captured-service' };
    }
    const hits = [];
    for (const o of others) {
      const overlapping = o.intervals.filter(
        (iv) => iv.endMs > rise.windowStartMs && iv.startMs < rise.windowEndMs,
      );
      if (!overlapping.length) continue;
      const bestRate = Math.max(...overlapping.map((iv) => iv.rate));
      if (o.median != null && bestRate > o.median) hits.push(o.label);
    }
    return { services: hits, count: hits.length, checked: others.length, unavailable: null };
  });
}

// ── the fixed-denominator score (see the header's "missing evidence") ───────
function _scoreCandidate(cand, rise, corrob, profile) {
  const prox = proximity(cand.atMs, rise.windowStartMs, rise.windowEndMs);

  const magnitudeUnavailable = rise.baseline && rise.baseline.unavailable
    ? rise.baseline.unavailable : null;
  const magnitude = magnitudeUnavailable ? 0 : _squashResidual(
    rise.residual,
    Number.isFinite(rise.threshold) ? rise.threshold : profile.riseResidualMin,
  );

  // Recurrence contributes only what it beats chance by: lift 1.0 → 0, lift 2.0
  // → full weight. A raw hit rate would let posting volume masquerade as
  // evidence (see _buildRecurrence).
  const rec = cand.recurrence;
  const recurrenceValue = rec && rec.lift != null
    ? Math.max(0, Math.min(1, rec.lift - 1))
    : 0;

  const relValue = cand.releaseRelated
    ? (cand.releaseRelated.confidence === 'high' ? 1 : cand.releaseRelated.confidence === 'medium' ? 0.6 : 0.3)
    : 0;

  const corrobValue = corrob && corrob.unavailable == null && corrob.checked
    ? Math.min(1, corrob.count / corrob.checked)
    : 0;

  const missingFacets = [];
  if (!(prox > 0)) missingFacets.push('proximity');
  if (magnitudeUnavailable) missingFacets.push('riseMagnitude');
  if (!rec || rec.lift == null) missingFacets.push('recurrence');
  if (!cand.releaseRelated) missingFacets.push('releaseRelatedness');
  if (!corrob || corrob.unavailable) missingFacets.push('crossServiceCorroboration');

  // FIXED DENOMINATOR. A missing facet contributes 0 and its weight STAYS.
  const weighted = prox * FACET_WEIGHTS.proximity
    + magnitude * FACET_WEIGHTS.riseMagnitude
    + recurrenceValue * FACET_WEIGHTS.recurrence
    + relValue * FACET_WEIGHTS.releaseRelatedness
    + corrobValue * FACET_WEIGHTS.crossServiceCorroboration;
  const confidence = Math.round((weighted / FACET_WEIGHT_TOTAL) * 1000) / 1000;

  // The lag is a RANGE, because the rise's moment is unknown. From an event at E
  // the rise happened between (windowStart − E) and (windowEnd − E) days later.
  // An event inside the window has a lower bound of 0.
  const lagMin = Math.max(0, Math.round((rise.windowStartMs - cand.atMs) / DAY_MS));
  const lagMax = Math.max(lagMin, Math.round((rise.windowEndMs - cand.atMs) / DAY_MS));

  return {
    kind: cand.kind,
    id: cand.id,
    title: cand.title,
    platform: cand.platform || null,
    basePlatform: cand.basePlatform || null,
    postType: cand.postType || null,
    releaseType: cand.releaseType || null,
    at: cand.at,
    coverUrl: cand.coverUrl || null,
    url: cand.url || null,
    views: cand.views == null ? null : cand.views,
    causalEligible: cand.causalEligible !== false,
    // COPY LAW: exactly two words are permitted, and neither is causal.
    relation: cand.atMs <= rise.windowStartMs ? 'preceded' : 'co-occurred',
    possibleLagDays: [lagMin, lagMax],
    confidence,
    confidenceTier: confidence >= CONFIDENCE_TIER_STRONG ? 'strong'
      : confidence >= CONFIDENCE_TIER_MODERATE ? 'moderate' : 'weak',
    evidence: {
      proximity: { value: Math.round(prox * 1000) / 1000, tauDays: PROXIMITY_TAU_DAYS },
      riseMagnitude: {
        residual: magnitudeUnavailable ? null : rise.residual,
        gapBucket: rise.baseline ? rise.baseline.gapBucket : null,
        comparableIntervals: rise.baseline ? rise.baseline.comparableIntervals : null,
        unavailable: magnitudeUnavailable,
      },
      recurrence: rec || {
        rate: null, hits: null, comparableEvents: 0, expectedRate: null, lift: null,
        windowDays: RECURRENCE_WINDOW_DAYS,
        required: MIN_RECURRENCE_EVENTS, unavailable: 'too-few-comparable-events',
      },
      releaseRelatedness: cand.releaseRelated || null,
      crossServiceCorroboration: corrob || { services: [], count: 0, unavailable: 'not-checked' },
      // Named, not hidden — and every one of these already cost this candidate
      // its facet's full weight.
      missingFacets,
      weights: FACET_WEIGHTS,
    },
  };
}

module.exports = {
  loadDrivers,
  runProfile,
  detectRises,
  proximity,
  PROFILES,
  PROFILE_IDS,
  DEFAULT_PROFILE,
  RISE_METRICS,
  GAP_BUCKETS,
  MIN_COMPARABLE_INTERVALS,
  MIN_PERCENTILE_SAMPLE,
  QUIET_PERIOD_MESSAGE,
  MIN_RECURRENCE_EVENTS,
  RECURRENCE_WINDOW_DAYS,
  MIN_TITLE_MATCH_CHARS,
  FACET_WEIGHTS,
  CONFIDENCE_TIER_STRONG,
  CONFIDENCE_TIER_MODERATE,
  // Exported for focused unit tests.
  _gapBucket,
  _seriesThreshold,
  _normalizeTitle,
  _scoreCandidate,
  _buildRecurrence,
  _prepareIntervalScoring,
  _slicePostsByWindow,
  _sliceReleasesByWindow,
  _loadPosts,
  _loadReleases,
  _loadImports,
};
