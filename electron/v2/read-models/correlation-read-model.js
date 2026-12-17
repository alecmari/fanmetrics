'use strict';

// correlation-read-model.js — the flagship cross-platform correlation math
// (DESIGN-SPEC.md §5 row 1; consumed by Timeline §4.2, Today §4.1's briefing
// lead-lag signals, and Explore §4.3's correlation matrix).
//
// COMPOSITION ONLY — no new SQL tables. Built entirely on top of the existing
// read models:
//   - stream-lift.js            (_resolveAnchor — the release_insights-add-
//     date-else-release_date anchor chain, reused verbatim so a release-
//     anchored impact window never disagrees with the release-detail lift
//     for the same release)
//   - trends-hub-read-model.js  (loadTrendsHub — the ONE metric series builder;
//     weekBucketKey/monthBucketKey/bucketPoints/_streamDeltas live there and
//     are reused, never re-derived)
//   - post-history-read-model.js (post lookups for event: {type:'post'})
//   - _interval-stats.js        (the interval-censoring toolkit — see below)
//
// Two exports:
//   1. computeImpactWindow — "did this event move this metric?" (event-study
//      style comparison of the post-window aggregate against a distribution of
//      EQUIVALENT-DURATION pre-event windows).
//   2. computeLeadLag — "does metric A lead or lag metric B, and by how much?"
//      (interval-aligned correlogram with a permutation + bootstrap gate).
//
// ── HONESTY LAWS (non-negotiable) ───────────────────────────────────────────
//
// B8 (docs/v5-redesign/ARCHAEOLOGY.md): a baseline that silently defaults to 0
// when data is thin is a FABRICATION. computeImpactWindow returns notComputable
// with a reason instead. Unchanged.
//
// ── 2026-08-27 ENGINE AUDIT · INTERVAL CENSORING (findings 2/3/4/6/8) ───────
// The audit's central finding: this file converted INTERVAL-CENSORED data into
// DAY-LEVEL claims. Capture in this app is manual and irregular — measured on
// the owner's own database, Delia Marsh's Spotify listener series has a MEAN
// GAP OF 12.7 DAYS and only 5.0% one-day intervals, while Elias Thorne's is
// 1.08 days / 97.3% one-day. The four defects and their fixes:
//
//   (A2) computeLeadLag differenced series that were ALREADY differences
//        (trends-hub `streamsTotal` is `_streamDeltas` output — a second
//        difference), and differenced PUBLISH-DATE COHORTS (`engagement`,
//        `postViews` attribute a post's lifetime metric to its publish day —
//        the day-over-day change of two independent daily cohorts is not the
//        movement of anything). It then kept ONLY pairs of captures exactly one
//        day apart, silently discarding 95% of Delia's observations without
//        saying so. FIX: every metric declares a TEMPORAL TYPE
//        (METRIC_TEMPORAL_TYPE below), each series becomes OBSERVATION
//        INTERVALS that retain their real boundaries, correlation is computed
//        on interval-aligned per-day RATES, and the result DISCLOSES the
//        fraction of observations used.
//
//   (A3) `bestLag` was the argmax of |r| over the correlogram with no test at
//        all — pure spurious precision, and reported at one-day resolution on
//        12-day-cadence data. FIX: the lag grid is coarsened to the series'
//        own RESOLUTION (median interval), a best-lag claim must survive BOTH a
//        circular-shift permutation null test AND a moving-block bootstrap
//        argmax-stability check, and it is reported as a RANGE, never a point.
//        A failed gate returns the descriptive correlogram with bestLag: null
//        and a typed reason — the correlogram is still shown; only the claim
//        is withheld.
//
//   (A4) `_madSignificance` compared a post-window SUM against the MAD of
//        pre-window DAILY VALUES — a unit mismatch — and returned
//        POSITIVE_INFINITY ("maximally significant") for a flat pre-window,
//        which is exactly backwards: a flat baseline means we cannot say how
//        unusual anything is. FIX: the post-window aggregate is compared
//        against a distribution of EQUIVALENT-DURATION pre-event window
//        aggregates, each gated on observation density; a zero-spread sample
//        returns a typed 'baseline-variation-unavailable', never Infinity.
//
//   (A6) For a LEVEL metric (followers, monthly listeners) `liftPct` divided a
//        level CHANGE by the sum of the carry-forward baseline REPEATED across
//        every post-window day — so the same +200 followers reported 4% over a
//        5-day window and 2% over a 10-day one. FIX: (last − lastPre)/|lastPre|.
//
//   (A8) Timing advertised a post-views-vs-MONTHLY-LISTENERS lead-lag that this
//        engine could never compute (`monthlyListeners` was not in METRIC_KEYS).
//        FIX: it is now a first-class LEVEL metric here, honest under the same
//        interval framework as `followers` — with `platformA`/`platformB` so a
//        caller can ask about SPOTIFY listeners specifically rather than a
//        cross-service sum. Where the cadence cannot support the question the
//        answer is a typed refusal, which is the point.
//
// ── TIMEZONE / DAY-BOUNDARY UNCERTAINTY (audit finding, :133 in the old file) ─
// 2026-09-27 optimize-16 D13 (owner-approved): Central is the one day basis.
// A post published at 2026-04-01T01:18:35Z is filed on 2026-03-31 (Central),
// the same basis daily_snapshots.snapshot_date already uses. Every result
// carries a `timeBasis` disclosure naming it. (Before D13 this sliced the UTC
// day and disclosed a ±1 day uncertainty.)
//
// Synchronous, parameterized SQL only (via the composed read models). Every
// export returns an honest empty/notComputable shape on a missing DB/account —
// never throws.

const { tryDb } = require('../db/helpers/db-safe');
const { _resolveAnchor } = require('./stream-lift');
const { loadTrendsHub } = require('./trends-hub-read-model');
const { isRoundedService } = require('./presentation/platform-registry');
// 2026-09-27 optimize-16 D13: Central is the one day basis (display default).
const { isoDateNDaysBefore, DAY_MS, centralDayKey, centralTodayKey } = require('./_date-utils');
const IS = require('./_interval-stats');
const { uniquePitchRows } = require('./_pitch-dedupe');

// Metric keys accepted by computeImpactWindow/computeLeadLag. Reuses the EXACT
// semantics trends-hub-read-model.js already exposes under these same names.
const METRIC_KEYS = Object.freeze([
  'followers', 'engagement', 'postViews', 'streamsTotal', 'monthlyListeners',
]);
const METRIC_KEY_SET = new Set(METRIC_KEYS);

// ── THE TEMPORAL-TYPE TABLE (A2) ────────────────────────────────────────────
// What each hub metric IS in time. This is the single fact that decides whether
// a series may be differenced, and it is a property of the BUILDER upstream,
// not of the metric's name. Anchors are into trends-hub-read-model.js.
//
//   followers         LEVEL. daily_snapshots.followers per capture. Movement =
//                     difference between adjacent captures, censored across the
//                     gap.
//   monthlyListeners  LEVEL. daily_snapshots.monthly_listeners per capture.
//                     Same posture (A8).
//   streamsTotal      FLOW-CENSORED. trends-hub `_streamDeltas`
//                     (trends-hub-read-model.js:183) turns per-service
//                     CUMULATIVE catalog levels into per-bucket deltas — the
//                     value ALREADY accrued between two captures. Differencing
//                     it again is a second difference of a level (A2).
//   engagement        FLOW-EXACT. trends-hub `_postFlows`
//   postViews         (trends-hub-read-model.js:236) attributes a post's LATEST
//                     captured metrics to the bucket containing its
//                     published_at. The date is exact and uncensored; the value
//                     is a per-day publishing COHORT, not a movement. It must
//                     never be differenced (A2).
const METRIC_TEMPORAL_TYPE = Object.freeze({
  followers: 'level',
  monthlyListeners: 'level',
  streamsTotal: 'flow-censored',
  engagement: 'flow-exact',
  postViews: 'flow-exact',
});

const LEVEL_METRICS = new Set(
  METRIC_KEYS.filter((k) => METRIC_TEMPORAL_TYPE[k] === 'level'),
);

// The day-boundary disclosure carried on every result.
// 2026-09-27 optimize-16 D13: posts, readings and "today" are all filed on the
// Central (America/Chicago) calendar day — the owner's clock and the day
// readings are stored on — so an event and the series it is compared with
// share one basis. A bare date (or a UTC-midnight stamp) keeps its written day.
const TIME_BASIS = Object.freeze({
  basis: 'central-day',
  uncertaintyDays: 0,
  note: 'Days are Central time. A timestamped event is placed on its Central '
    + 'calendar day, the same day basis as the readings it is compared with.',
});

function _todayIsoDate() {
  return centralTodayKey(); // 2026-09-27 optimize-16 D13
}

const _dateMs = IS.dateMs;

// Sum a hub per-platform metric's points into ONE series, optionally narrowed
// to a single base platform. A metric that came back honest-empty
// ({empty:true}) contributes an empty array — never a fabricated zero series.
//
// ── B1 · LEVEL-METRIC MEMBERSHIP (2026-08-27 engine audit) ──────────────────
// This is the SAME defect briefing-read-model.js:158-210 already fixed, and
// this implementation deliberately MIRRORS it so a correlation series and a
// briefing mover series for the same metric key are the same data rather than
// two diverging aggregations.
//
// A per-platform LEVEL series (followers, monthlyListeners) only carries a
// point on the dates that platform was actually captured. Summing "whichever
// platforms happen to have a point on this date" makes the cross-platform
// TOTAL's membership shift day to day: when platform X contributes a point on
// date A but not on date B, the total on B is short by X's WHOLE LEVEL rather
// than by X's zero change — a phantom collapse, followed by a phantom rise on
// the next date X reappears. Measured on the owner's own database this
// fabricated mirrored artifacts of up to ±1,196,935 on Elias Thorne's followers,
// and moved 174 of 945 days by more than 1000 (against 43 of 945 under the
// correct carry-forward).
//
// `basePlatform` is NOT an escape hatch from this: the narrowing below strips a
// trailing _N, so an artist with instagram + instagram_2 has TWO entries
// collapsing to base 'instagram' and a single-platform request sums them —
// partial coverage of either one produces the same fabricated swing.
//
// This series feeds computeImpactWindow, computeLeadLag AND
// drivers-read-model.js:677's detectRises — where a fabricated interval is not
// merely noise but gets CROWNED as a rise and handed a ranked list of candidate
// "drivers" for a movement that never happened.
//
// FIX: for a LEVEL metric, forward-fill each platform's OWN series across the
// merged date axis (its last known value at/before that date; never back-filled
// before that platform's first-ever point) and sum the carried values, so a
// platform that simply was not captured that day reads as a FLAT contribution
// instead of a missing one. A FLOW metric with no point for a platform on a
// date genuinely contributed 0 that day, so flows keep the plain sum and must
// NOT carry forward.
function _sumPerPlatformDaily(metric, basePlatform, isLevel = false) {
  if (!metric || metric.empty || !Array.isArray(metric.perPlatform)) return [];
  const want = basePlatform ? String(basePlatform).toLowerCase() : null;

  // Screen ABSENCE before coercion. Number(null) is 0 and Number('') is 0, so
  // testing Number.isFinite() on the coerced value alone turns a missing
  // capture into a measured zero — the same fabrication class _interval-stats.js
  // guards against in observationIntervals().
  const finiteValue = (pt) => {
    if (!pt || !pt.date) return null;
    if (pt.value === null || pt.value === undefined || pt.value === '') return null;
    const v = Number(pt.value);
    return Number.isFinite(v) ? v : null;
  };

  const entries = [];
  for (const entry of metric.perPlatform) {
    if (want) {
      const base = String(entry.basePlatform || entry.platformKey || '')
        .replace(/_\d+$/, '').toLowerCase();
      if (base !== want) continue;
    }
    const ownPoints = [];
    for (const pt of entry.points || []) {
      const v = finiteValue(pt);
      if (v === null) continue;
      ownPoints.push({ date: pt.date, value: v });
    }
    if (!ownPoints.length) continue;
    ownPoints.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    entries.push({
      // The contributor's own name, for the cohort key below. Falls back to its
      // index so two unnamed entries never collapse into one cohort member.
      key: String(entry.platformKey || entry.basePlatform || `#${entries.length}`),
      points: ownPoints,
    });
  }
  if (!entries.length) return [];

  const byDate = new Map();
  // COHORT (level only): which contributors the total on this date is a sum OF.
  const cohortByDate = new Map();

  if (!isLevel) {
    // FLOW metric: a date with no point for this platform is a genuine 0
    // contribution — sum only the platform's real points. A platform's FIRST
    // flow point is a real new flow, not a level appearing from nowhere, so
    // flows carry no cohort and are never censored.
    for (const { points: ownPoints } of entries) {
      for (const pt of ownPoints) {
        byDate.set(pt.date, (byDate.get(pt.date) || 0) + pt.value);
      }
    }
  } else {
    // LEVEL metric: forward-fill each platform onto the FULL merged date axis.
    const allDates = new Set();
    for (const { points: ownPoints } of entries) for (const pt of ownPoints) allDates.add(pt.date);
    const dateAxis = Array.from(allDates).sort();

    for (const { key, points: ownPoints } of entries) {
      let idx = 0;
      let carried = null;
      for (const date of dateAxis) {
        while (idx < ownPoints.length && ownPoints[idx].date <= date) {
          carried = ownPoints[idx].value;
          idx++;
        }
        if (carried == null) continue; // before this platform's first real point
        byDate.set(date, (byDate.get(date) || 0) + carried);
        const members = cohortByDate.get(date);
        if (members) members.push(key);
        else cohortByDate.set(date, [key]);
      }
    }
  }

  // ── B1b · PLATFORM ENTRY IS NOT MOVEMENT (2026-08-28 cold audit #2.2) ──────
  //
  // The forward-fill above is right about a platform that MISSES a day and
  // wrong about the day a platform ARRIVES. `carried == null` correctly refuses
  // to back-fill before a platform's first-ever point — but on that first point
  // the platform's WHOLE LEVEL enters the sum in one step, and the difference
  // between the previous date's total and this one is then read as a movement
  // of the artist's audience. It is not. It is the total changing what it is a
  // total OF. On the owner's own database this minted a +347,096 'rise' for
  // instagram_2's first capture, and the drivers engine handed that non-event a
  // ranked list of "causes".
  //
  // The membership is therefore stamped on every point as a COHORT KEY, and the
  // one place a level series is differenced (_interval-stats.observationIntervals)
  // refuses to emit an interval whose two ends were sums of different sets. The
  // series RESUMES the moment the cohort is stable again: only the crossing
  // interval is censored, never the platform, never the dates around it.
  //
  // The key is the sorted contributor list, not its size: one platform leaving
  // as another arrives keeps the count identical while changing the quantity
  // completely, and that must censor too.
  return Array.from(byDate.entries())
    .map(([date, value]) => {
      const members = cohortByDate.get(date);
      if (!members) return { date, value };
      return { date, value, cohort: members.slice().sort().join('|') };
    })
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

// Resolve one metric key to a [{date,value}] series over the FULL history
// (no rangeDays cap — callers slice the window they need), via the shared hub
// builder. `basePlatform` (optional) narrows a per-platform metric to one
// service so a caller can ask about SPOTIFY monthly listeners rather than a
// cross-service listener sum. Returns [] for an unknown key, missing account,
// or an honest-empty metric — never throws, never fabricates.
// `hubMemo` (optional) is a caller-owned Map that lives for exactly ONE caller
// invocation, so a caller resolving SEVERAL metric keys for the same account
// pays for the trends-hub build once instead of once per key. The build's
// arguments do not depend on `metricKey` or `basePlatform` at all — it is
// literally the same `loadTrendsHub(accountId, {rangeDays:0, group:'daily'})`
// every time — and nothing downstream mutates the hub (`_sumPerPlatformDaily`
// only reads it, and the streamsTotal branch copies before sorting), so reusing
// it inside one call is pure dedup. Deliberately NOT a module-level cache:
// caching a hub across calls needs an invalidation design, which is deferred.
function _resolveMetricSeries(accountId, metricKey, basePlatform = null, hubMemo = null) {
  if (!METRIC_KEY_SET.has(metricKey)) return [];
  let hub;
  if (hubMemo instanceof Map && hubMemo.has(accountId)) {
    hub = hubMemo.get(accountId);
  } else {
    hub = loadTrendsHub(accountId, { rangeDays: 0, group: 'daily' });
    if (hubMemo instanceof Map) hubMemo.set(accountId, hub);
  }
  if (!hub || !hub.metrics) return [];
  const metric = hub.metrics[metricKey];
  if (metricKey === 'streamsTotal') {
    // `streamsTotal` is already summed across services, so it has no
    // per-platform breakdown of its own. A caller that asked to be NARROWED to
    // one service must be answered from the per-service series or not at all —
    // returning the cross-service total while the result labels it with that
    // one platform (:851's `series.a.platform`) would be a mislabel, which is
    // exactly what this branch used to do: `basePlatform` was accepted and then
    // silently ignored.
    if (basePlatform) {
      // D14: a service that rounds its counts (YouTube Music) has no weekly
      // change, so there is no flow to narrow to. The empty series is the
      // caller's own no-metric-data refusal, never a flow built on rounding.
      if (isRoundedService(basePlatform)) return [];
      // streamsPerPlatform carries the same per-bucket FLOW deltas streamsTotal
      // is the sum of (trends-hub-read-model.js:1009), so the narrowing is
      // like-for-like. When it cannot answer, the honest result is an empty
      // series — the caller's own no-metric-data refusal — never the unnarrowed
      // total wearing a platform label.
      return _sumPerPlatformDaily(hub.metrics.streamsPerPlatform, basePlatform, false);
    }
    if (!metric || metric.empty || !Array.isArray(metric.points)) return [];
    return metric.points
      .slice()
      .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  }
  // B1: the temporal type decides whether a per-platform sum may let its
  // membership drift. LEVEL metrics carry forward; flows do not.
  return _sumPerPlatformDaily(metric, basePlatform, LEVEL_METRICS.has(metricKey));
}

// Resolve an event ref to its anchor date. `event.date` (if present) always
// wins. Otherwise falls back to a DB lookup by { type, id }.
//
// DAY-BOUNDARY NOTE (see TIME_BASIS): 2026-09-27 optimize-16 D13 — every
// branch below files an instant on its CENTRAL day (centralDayKey); a bare
// date keeps its written day. It used to slice the UTC day.
function _resolveEventDate(db, accountId, event) {
  if (!event || typeof event !== 'object') return null;
  if (event.date) return centralDayKey(event.date) || String(event.date).slice(0, 10);
  if (!event.id) return null;

  try {
    if (event.type === 'release') {
      const anchor = _resolveAnchor(db, accountId, event.id);
      return anchor.anchorDate || null;
    }
    if (event.type === 'post') {
      const row = db.prepare(
        'SELECT published_at FROM posts WHERE id = ? AND account_id = ?'
      ).get(event.id, accountId);
      return row && row.published_at ? centralDayKey(row.published_at) : null; // D13 Central day
    }
    if (event.type === 'milestone') {
      const row = db.prepare(
        'SELECT milestone_date FROM milestones WHERE id = ? AND account_id = ?'
      ).get(event.id, accountId);
      return row && row.milestone_date ? String(row.milestone_date).slice(0, 10) : null;
    }
    if (event.type === 'pitch') {
      const row = db.prepare(
        'SELECT id, platform_key, curator_name, playlist_name, track_title, status, date_resolved, date_pitched FROM pitch_submissions WHERE id = ? AND account_id = ?'
      ).get(event.id, accountId);
      if (!row) return null;
      // D5 (2026-09-25 optimize-16 w2pre): a pitch id may be one of a pair of
      // Daily Playlists re-capture twins. Resolve the date from the deduped
      // pitch the id belongs to (winning status, earliest dates) so either
      // twin id anchors the same day.
      let merged = row;
      try {
        const siblings = db.prepare(
          'SELECT id, platform_key, curator_name, playlist_name, track_title, status, date_resolved, date_pitched, release_id, payload_json FROM pitch_submissions WHERE account_id = ? AND platform_key = ? AND lower(trim(COALESCE(track_title, \'\'))) = lower(trim(COALESCE(?, \'\')))'
        ).all(accountId, row.platform_key, row.track_title);
        const hit = uniquePitchRows(siblings).find((g) => Array.isArray(g.twinIds) && g.twinIds.some((t) => String(t) === String(row.id)));
        if (hit) merged = hit;
      } catch (_) { merged = row; }
      const d = merged.date_resolved || merged.date_pitched;
      return d ? (centralDayKey(d) || String(d).slice(0, 10)) : null;
    }
    if (event.type === 'event') {
      // 1.9 Plan F task 7: a calendar event (a show) anchors on its stored
      // Central day, only when it is still on the calendar: not deleted, not
      // cancelled, not merged into another row, this artist's or all
      // artists', and shown (a row from a calendar he unticked is hidden from
      // every view, so it anchors nothing either).
      const row = db.prepare(
        'SELECT id, account_id, central_day, status, deleted_at, merged_into FROM events WHERE id = ?'
      ).get(event.id);
      if (!row || row.deleted_at != null || row.status !== 'confirmed' || row.merged_into != null) return null;
      if (row.account_id != null && row.account_id !== accountId) return null;
      const day = row.central_day ? String(row.central_day).slice(0, 10) : null;
      if (!day) return null;
      const { listEvents } = require('./events-read-model');
      const shown = listEvents({ from: day, to: day, accountIds: [accountId] }, { db });
      const isShown = !!(shown && Array.isArray(shown.events) && shown.events.some((v) => v.groupId === row.id));
      return isShown ? day : null;
    }
  } catch (_) {
    return null;
  }
  return null;
}

function _notComputable(reason) {
  return {
    anchorDate: null,
    preWindow: [],
    postWindow: [],
    baseline: null,
    lift: null,
    liftPct: null,
    liftPctReason: null,
    significance: null,
    timeBasis: TIME_BASIS,
    notComputable: { reason },
  };
}

// ---------------------------------------------------------------------------
// computeImpactWindow
// ---------------------------------------------------------------------------

// B8 honesty floor — a pre-window with fewer real points than this is refused
// rather than allowed to collapse into a fabricated near-zero baseline.
const MIN_PRE_POINTS = 3;

// A4: how many EQUIVALENT-DURATION pre-event windows must qualify before a
// significance score is claimed, and how far back we will look for them.
const MIN_BASELINE_BLOCKS = 4;
const MAX_BASELINE_BLOCKS = 12;

// A4 density gate: a baseline block only counts if it was observed about as
// densely as the post window. A block containing one lonely capture is not a
// comparable observation of the same duration.
const BASELINE_DENSITY_RATIO = 0.5;
const MIN_BASELINE_BLOCK_POINTS = 2;

// A6 near-zero guards. A percentage against a baseline this small is noise
// dressed as a headline (the "Pandora 1 → 19 = +1800%" class the surge model
// already guards separately).
const NEAR_ZERO_LEVEL_BASELINE = 5;   // followers / monthly listeners
const NEAR_ZERO_FLOW_DAILY_MEAN = 1;  // per-day flow units

// Robust-score threshold above which a movement is called significant: one
// robust deviation away from the baseline distribution's own centre.
const SIGNIFICANCE_THRESHOLD = 1;

// The aggregate a window contributes, in the SAME unit for the post window and
// for every baseline block (A4's whole point):
//   level → the window's CHANGE (last inside − last strictly before)
//   flow  → the window's TOTAL
// Returns null when the window cannot produce that aggregate honestly.
function _windowAggregate(series, startMs, endMs, isLevel) {
  const inside = series.filter((p) => {
    const t = _dateMs(p.date);
    return Number.isFinite(t) && t >= startMs && t <= endMs;
  });
  if (!inside.length) return null;
  if (!isLevel) {
    return { value: inside.reduce((s, p) => s + p.value, 0), points: inside.length, inside };
  }
  const before = series.filter((p) => {
    const t = _dateMs(p.date);
    return Number.isFinite(t) && t < startMs;
  });
  if (!before.length) return null; // no carry-forward baseline to change FROM
  const from = before[before.length - 1].value;
  return { value: inside[inside.length - 1].value - from, points: inside.length, inside, from };
}

/**
 * _baselineBlocks(series, anchorMs, windowDays, isLevel, postPoints) →
 *   { blocks: number[], qualified: number, inspected: number }
 *
 * The distribution the post-window aggregate is judged against: consecutive,
 * non-overlapping windows of EXACTLY the post window's duration, tiled backward
 * from the anchor. Every block is aggregated the same way the post window is,
 * so the comparison is like-for-like (A4).
 *
 * A block is DISCARDED (not zero-filled) when it was observed less densely than
 * the post window — half the post window's point count, and at least two points.
 */
function _baselineBlocks(series, anchorMs, windowDays, isLevel, postPoints) {
  const minPoints = Math.max(
    MIN_BASELINE_BLOCK_POINTS,
    Math.ceil(postPoints * BASELINE_DENSITY_RATIO),
  );
  const blocks = [];
  let inspected = 0;
  for (let k = 0; k < MAX_BASELINE_BLOCKS; k++) {
    const endMs = anchorMs - (k * windowDays * DAY_MS) - DAY_MS;
    const startMs = endMs - ((windowDays - 1) * DAY_MS);
    inspected++;
    const agg = _windowAggregate(series, startMs, endMs, isLevel);
    if (!agg || agg.points < minPoints) continue;
    blocks.push(agg.value);
  }
  return { blocks, qualified: blocks.length, inspected, minPoints };
}

/**
 * computeImpactWindow(accountId, opts) →
 *   { anchorDate, preWindow, postWindow, baseline, lift, liftPct,
 *     liftPctReason, assumption, significance, timeBasis, notComputable }
 *
 * opts: { event: {type, id?, date}, metricKey, platform?, windowDays = 14 }
 *
 * Event-study style comparison: did `metricKey` move around `event`'s date?
 *
 * preWindow  = the windowDays points STRICTLY BEFORE anchorDate.
 * postWindow = the windowDays points ON/AFTER anchorDate.
 * baseline.method:
 *   - 'pre-mean'      FLOW metrics — the pre-window's per-DAY RATE (W1: via
 *                     IS.resampleRate over the pre window's real span, NOT the
 *                     mean of its capture values) projected flat across the
 *                     post window.
 *   - 'carry-forward' LEVEL metrics — the pre-window's last known value.
 * lift  = post total − baseline total (flows), or last − lastPre (levels).
 * liftPct (A6 + W1):
 *   - LEVEL: (last − lastPre) / |lastPre| × 100. NOT the repeated-level sum —
 *     that made the same change report a different percent for every window
 *     length.
 *   - FLOW:  lift / |pre-window daily rate × post-window observed DAYS| × 100.
 *     The multiplier is a span in days, never a count of captures — a point
 *     count is not a duration when capture is irregular (W1).
 *   null with a TYPED `liftPctReason` ('zero-baseline' / 'near-zero-baseline')
 *   rather than a number divided by nothing.
 * assumption: 'uniform-within-interval' when a censored interval had to be
 *   apportioned across a window edge to state the flow baseline; null otherwise.
 * significance (A4): the post-window aggregate against the distribution of
 *   equivalent-duration pre-event window aggregates, scored with median/MAD.
 *   `significance.unavailable` is typed and `score` is null whenever a score
 *   cannot honestly be produced. A perfectly flat baseline is
 *   'baseline-variation-unavailable' — NEVER infinite significance.
 *
 * HONESTY LAW (B8): an insufficient pre-window returns notComputable with a
 * reason — NEVER a fabricated 0 baseline.
 *
 * Never throws.
 */
function computeImpactWindow(accountId, opts = {}) {
  const db = tryDb();
  if (!db || !accountId) return _notComputable('no-database-or-account');

  const event = opts.event;
  const metricKey = opts.metricKey;
  const platform = opts.platform ? String(opts.platform) : null;
  const windowDays = Number.isFinite(opts.windowDays) && opts.windowDays > 0
    ? Math.floor(opts.windowDays) : 14;

  if (!METRIC_KEY_SET.has(metricKey)) return _notComputable('unknown-metric-key');

  const anchorDate = _resolveEventDate(db, accountId, event);
  if (!anchorDate) return _notComputable('event-date-not-resolvable');

  const series = _resolveMetricSeries(accountId, metricKey, platform);
  if (!series.length) return _notComputable('no-metric-data');

  const anchorMs = _dateMs(anchorDate);
  const preStartMs = anchorMs - windowDays * DAY_MS;
  const postEndMs = anchorMs + (windowDays - 1) * DAY_MS;

  const preWindow = [];
  const postWindow = [];
  for (const pt of series) {
    const t = _dateMs(pt.date);
    if (!Number.isFinite(t)) continue;
    if (t >= preStartMs && t < anchorMs) preWindow.push(pt);
    else if (t >= anchorMs && t <= postEndMs) postWindow.push(pt);
  }

  if (preWindow.length < MIN_PRE_POINTS) {
    return _notComputable(`insufficient-pre-window-capture (${preWindow.length} of ${windowDays} days)`);
  }
  if (!postWindow.length) {
    return _notComputable('no-post-window-capture');
  }

  const isLevel = LEVEL_METRICS.has(metricKey);
  const preValues = preWindow.map((p) => p.value);

  let baselineMethod;
  let projected;
  let lift;
  let liftPct = null;
  let liftPctReason = null;
  // W1: set when a censored interval had to be apportioned across a window
  // boundary to state the flow baseline — _interval-stats' one assumption,
  // disclosed rather than absorbed.
  let flowAssumption = null;

  if (isLevel) {
    baselineMethod = 'carry-forward';
    const lastPre = preValues[preValues.length - 1];
    projected = postWindow.map((p) => ({ date: p.date, value: lastPre }));
    const lastPost = postWindow[postWindow.length - 1].value;
    lift = lastPost - lastPre;
    // A6: a LEVEL's percent is change-over-level. The old denominator was
    // lastPre repeated once per post-window day, so a 5-day and a 10-day window
    // reported different percents for the identical +200 followers.
    if (lastPre === 0) {
      liftPctReason = 'zero-baseline';
    } else if (Math.abs(lastPre) < NEAR_ZERO_LEVEL_BASELINE) {
      liftPctReason = 'near-zero-baseline';
    } else {
      liftPct = Math.round((lift / Math.abs(lastPre)) * 1000) / 10;
    }
  } else {
    // ── W1 · a FLOW baseline is a per-DAY RATE over a real SPAN ─────────────
    // This branch used to do POINT-COUNT arithmetic: `preMean` was the mean of
    // the pre-window's CAPTURE VALUES, and the baseline it was compared against
    // was `preMean × postWindow.length` — the NUMBER OF CAPTURES in the post
    // window, used as if it were a duration. Capture in this app is manual and
    // irregular (measured mean gaps on the owner's own database range from 1.08
    // days to 12.7 days), so a point count is not a number of days: a post
    // window observed 3 times and a pre window observed 10 times made the two
    // sides of the subtraction different units, and the SAME movement reported
    // a different lift depending only on how often the owner happened to
    // capture.
    //
    // The significance path below already gets this right — it compares the
    // post-window aggregate against equivalent-DURATION baseline blocks. The
    // headline lift now derives its baseline the same way, through
    // IS.resampleRate over the window's real span, so the headline and the
    // significance score can no longer disagree about what was compared.
    baselineMethod = 'pre-mean';
    const flowIvs = IS.observationIntervals(series, METRIC_TEMPORAL_TYPE[metricKey]);
    // FLOW-EXACT series (publish-date cohorts) are a COMPLETE enumeration over
    // their own span, so a silent day inside that span is a measured zero, not
    // an unobserved one. A captured series gets no such zero-fill.
    const zfSpan = METRIC_TEMPORAL_TYPE[metricKey] === 'flow-exact' && flowIvs.length
      ? { startMs: flowIvs[0].startMs, endMs: flowIvs[flowIvs.length - 1].endMs }
      : null;
    // Half-open (start, end] windows of EXACTLY windowDays each, aligned to the
    // inclusive point windows built above: the pre window covers the days
    // preStartMs..anchorMs−1day, the post window anchorMs..postEndMs.
    const preS = IS.resampleRate(flowIvs, preStartMs - DAY_MS, anchorMs - DAY_MS, { zeroFillSpan: zfSpan });
    const postS = IS.resampleRate(flowIvs, anchorMs - DAY_MS, postEndMs, { zeroFillSpan: zfSpan });
    flowAssumption = (preS.split || postS.split) ? 'uniform-within-interval' : null;

    // A pre window with points but no OBSERVATION INTERVAL cannot state a rate
    // (a flow-censored series' first point opens no interval). That is a typed
    // refusal, not a zero baseline.
    if (preS.rate == null) {
      return _notComputable('insufficient-pre-window-observation-intervals');
    }
    const preRate = preS.rate;
    projected = postWindow.map((p) => ({ date: p.date, value: preRate }));
    // Both sides are now totals over the SAME observed span: the post window's
    // real accrual, against the pre-window rate projected across exactly the
    // days of the post window we actually observed.
    const baselineTotal = preRate * postS.coveredDays;
    lift = postS.total - baselineTotal;
    if (preRate === 0 || baselineTotal === 0) {
      liftPctReason = 'zero-baseline';
    } else if (Math.abs(preRate) < NEAR_ZERO_FLOW_DAILY_MEAN) {
      liftPctReason = 'near-zero-baseline';
    } else {
      liftPct = Math.round((lift / Math.abs(baselineTotal)) * 1000) / 10;
    }
  }

  // ── A4 · significance, in comparable units ────────────────────────────────
  const postAgg = _windowAggregate(series, anchorMs, postEndMs, isLevel);
  const baselineDist = _baselineBlocks(
    series, anchorMs, windowDays, isLevel, postWindow.length,
  );
  let significance;
  if (!postAgg) {
    significance = {
      method: 'MAD-vs-equivalent-windows',
      score: null,
      significant: false,
      unavailable: 'no-post-window-aggregate',
      baselineWindows: baselineDist.qualified,
      windowDays,
    };
  } else if (baselineDist.qualified < MIN_BASELINE_BLOCKS) {
    significance = {
      method: 'MAD-vs-equivalent-windows',
      score: null,
      significant: false,
      unavailable: 'insufficient-comparable-baseline-windows',
      baselineWindows: baselineDist.qualified,
      baselineWindowsRequired: MIN_BASELINE_BLOCKS,
      windowDays,
    };
  } else {
    const scored = IS.robustScore(postAgg.value, baselineDist.blocks);
    significance = {
      method: 'MAD-vs-equivalent-windows',
      // A4: a flat baseline yields `unavailable:'baseline-variation-unavailable'`
      // and score null. It is NEVER Infinity and never "maximally significant" —
      // a baseline with no variation cannot tell us how unusual anything is.
      score: scored.score == null ? null : Math.abs(scored.score),
      signedScore: scored.score,
      significant: scored.score != null && Math.abs(scored.score) >= SIGNIFICANCE_THRESHOLD,
      unavailable: scored.unavailable,
      baselineWindows: baselineDist.qualified,
      baselineMedian: scored.center,
      baselineSpread: scored.scale,
      windowDays,
    };
  }

  return {
    anchorDate,
    preWindow,
    postWindow,
    baseline: { method: baselineMethod, projected },
    lift: Math.round(lift * 100) / 100,
    liftPct,
    liftPctReason,
    // W1: null unless a censored interval had to be apportioned across a
    // window edge to state the flow baseline. LEVEL metrics never set it.
    assumption: flowAssumption,
    significance,
    timeBasis: TIME_BASIS,
    notComputable: null,
  };
}

// ---------------------------------------------------------------------------
// computeLeadLag
// ---------------------------------------------------------------------------

// Minimum aligned OBSERVATIONS required to trust a lag's correlation reading.
// Kept at 10 (DESIGN-SPEC §4.3: "insufficient-overlap correlation cells say
// 'n<10 aligned days'") — but they are now aligned observation INTERVALS, not
// the vanishing subset of captures that happened to be one day apart.
const MIN_ALIGNED_DAYS = 10;
const MIN_ALIGNED_OBSERVATIONS = MIN_ALIGNED_DAYS;

// Both sides of a pair must actually have been observed across most of the
// window being compared. Below this the pair is dropped rather than filled in.
const MIN_PAIR_COVERAGE = 0.6;

// A3 gates.
const NULL_TEST_PERMUTATIONS = 199;   // (1+k)/(1+B) p-values; 199 → granularity 0.005
const NULL_TEST_ALPHA = 0.05;
const BOOTSTRAP_REPLICATES = 199;
const BOOTSTRAP_STABILITY_MIN = 0.6;  // argmax must land within ±1 lag step this often

// The circular-shift null's EXCLUSION ZONE.
//
// A shift along the same time axis the lag grid sweeps does not destroy a
// lead-lag relationship — it RELOCATES it to a different lag, where the max
// over the grid finds it again and the test reports a null as extreme as the
// observation. An admissible shift must therefore push the relationship
// entirely OUT of the tested lag window from either end, i.e. cover more than
// the grid's full width (2 × maxLagDays) in days, in both ring directions.
//
// W4: that day requirement is now enforced IN DAYS, per offset, against the
// real anchor timestamps (IS.circularShiftOffsetsByDays). The constant below is
// only a residual POSITIONAL floor — it stops a very short ring from admitting
// a 1- or 2-position shift on the strength of one unusually wide gap, and it is
// no longer the mechanism that enforces the lag-window exclusion.
const MIN_SHIFT_POSITIONS = 3;

function _leadLagNotComputable(reason, extra = {}) {
  return {
    bestLag: null,
    bestLagRange: null,
    correlation: null,
    n: 0,
    byLag: [],
    lagResolutionDays: null,
    observations: null,
    series: null,
    gate: null,
    assumption: null,
    timeBasis: TIME_BASIS,
    notComputable: { reason },
    ...extra,
  };
}

// The Pearson correlation of the paired vectors at one lag column of the
// prebuilt matrix, honouring per-cell availability.
function _corrAtLag(aCol, bVals, order) {
  const xs = [];
  const ys = [];
  for (let k = 0; k < order.length; k++) {
    const i = order[k];
    const a = aCol[i];
    if (a == null) continue;
    const b = bVals[k];
    if (b == null) continue;
    xs.push(a);
    ys.push(b);
  }
  if (xs.length < MIN_ALIGNED_OBSERVATIONS) return { r: null, n: xs.length };
  const r = IS.pearson(xs, ys);
  return { r, n: xs.length };
}

/**
 * computeLeadLag(accountId, opts) → {
 *   bestLag, bestLagRange, correlation, n, byLag, lagResolutionDays,
 *   observations, series, gate, assumption, timeBasis, notComputable
 * }
 *
 * opts: { metricA, metricB, platformA?, platformB?, maxLagDays = 14,
 *         windowDays = 90, now? }
 *
 * HOW IT WORKS (A2 + A3):
 *
 * 1. Each metric becomes OBSERVATION INTERVALS according to its temporal type
 *    (METRIC_TEMPORAL_TYPE). A level is differenced across its real capture
 *    gaps; a flow-censored series is already an interval and is NOT differenced
 *    again; a publish-date cohort is an exact one-day observation and is NOT
 *    differenced at all.
 *
 * 2. The COARSER series (fewer intervals) supplies the ANCHOR windows, because
 *    it is the one that limits what can be resolved. For each anchor window and
 *    each lag, both sides are resampled to a per-day RATE over that window
 *    (shifted by the lag for A). A pair is kept only when BOTH sides observed
 *    at least MIN_PAIR_COVERAGE of the window — never filled in.
 *
 * 3. THE LAG GRID IS COARSENED TO THE DATA'S OWN RESOLUTION: the step is the
 *    median anchor interval length. A series captured every ~12 days cannot
 *    resolve a 3-day lag, so it is not offered one, and the answer is reported
 *    as a RANGE of ± half a step around the winning lag.
 *
 * 4. A best-lag CLAIM must pass two gates. A circular-shift permutation null
 *    test (which preserves each side's own autocorrelation, so a shared trend
 *    cannot manufacture significance) must put the observed max |r| in the top
 *    NULL_TEST_ALPHA of the null distribution; and a moving-block bootstrap
 *    must land its argmax within one lag step of the observed one at least
 *    BOOTSTRAP_STABILITY_MIN of the time. Failing either returns the
 *    descriptive correlogram with bestLag: null and a typed
 *    `gate.reason` — the shape of the relationship is still shown; only the
 *    claim about WHERE its peak is gets withheld.
 *
 * 5. `observations` DISCLOSES how much of the data any reading rests on:
 *    anchor intervals available, pairs used at the reported lag, and the
 *    fraction.
 *
 * Never throws.
 */
function computeLeadLag(accountId, opts = {}) {
  const db = tryDb();
  if (!db || !accountId) return _leadLagNotComputable('no-database-or-account');

  const { metricA, metricB } = opts;
  const platformA = opts.platformA ? String(opts.platformA) : null;
  const platformB = opts.platformB ? String(opts.platformB) : null;
  const maxLagDays = Number.isFinite(opts.maxLagDays) && opts.maxLagDays > 0
    ? Math.floor(opts.maxLagDays) : 14;
  const windowDays = Number.isFinite(opts.windowDays) && opts.windowDays > 0
    ? Math.floor(opts.windowDays) : 90;

  if (!METRIC_KEY_SET.has(metricA) || !METRIC_KEY_SET.has(metricB)) {
    return _leadLagNotComputable('unknown-metric-key');
  }

  // One hub memo for this call: metricA and metricB resolve against the SAME
  // accountId, and the trends-hub build underneath _resolveMetricSeries does
  // not depend on the metric key or platform at all — see that function's
  // header. Same-call dedup only (identical safety argument as loadDrivers'
  // hubMemo in drivers-read-model.js): never a module-level cache, never
  // mutated by either call, so this cannot change either series' output.
  const hubMemo = new Map();
  const rawA = _resolveMetricSeries(accountId, metricA, platformA, hubMemo);
  const rawB = _resolveMetricSeries(accountId, metricB, platformB, hubMemo);
  if (!rawA.length || !rawB.length) return _leadLagNotComputable('no-metric-data');

  const now = opts.now ? String(opts.now).slice(0, 10) : _todayIsoDate();
  const windowStart = isoDateNDaysBefore(now, windowDays);
  const windowStartMs = _dateMs(windowStart);
  const windowEndMs = _dateMs(now);

  const typeA = METRIC_TEMPORAL_TYPE[metricA];
  const typeB = METRIC_TEMPORAL_TYPE[metricB];

  // A's intervals are built over the FULL series so a lag-shifted lookup can
  // still reach a capture just outside the window boundary. B's anchor
  // intervals are the ones restricted to the window.
  const ivA = IS.observationIntervals(rawA, typeA);
  const ivB = IS.observationIntervals(rawB, typeB);
  if (!ivA.length || !ivB.length) return _leadLagNotComputable('no-observation-intervals');

  // FLOW-EXACT series are a COMPLETE enumeration of publishing activity over
  // their own span (a day with no posts really is a zero-activity day, unlike a
  // missing capture), so silent days inside the span count as observed zeros.
  const spanOf = (ivs) => ({ startMs: ivs[0].startMs, endMs: ivs[ivs.length - 1].endMs });
  const zfA = typeA === 'flow-exact' ? spanOf(ivA) : null;
  const zfB = typeB === 'flow-exact' ? spanOf(ivB) : null;

  const medA = IS.medianIntervalDays(ivA) || 1;
  const medB = IS.medianIntervalDays(ivB) || 1;

  // The COARSER series supplies the ANCHOR windows: it is the one that limits
  // what can be resolved, and pairing on its own observations means the native
  // side of every pair is a real measurement rather than a resample. The other
  // series is then resampled onto those windows, shifted by the lag.
  //
  //   anchor = B  →  A is read over (s − lag, e − lag]   (B follows A by lag)
  //   anchor = A  →  B is read over (s + lag, e + lag]   (same relationship,
  //                                                       read from A's side)
  const anchorIsA = medA > medB;
  const anchorIvs = anchorIsA ? ivA : ivB;
  const otherIvs = anchorIsA ? ivB : ivA;
  const otherZf = anchorIsA ? zfB : zfA;
  const shiftSign = anchorIsA ? 1 : -1;

  const anchorsAll = anchorIvs.filter((iv) => iv.endMs > windowStartMs && iv.startMs < windowEndMs);
  if (anchorsAll.length < MIN_ALIGNED_OBSERVATIONS) {
    return _leadLagNotComputable('insufficient-overlap', {
      observations: {
        anchorIntervals: anchorsAll.length,
        required: MIN_ALIGNED_OBSERVATIONS,
        anchorMetric: anchorIsA ? metricA : metricB,
        usedAtBestLag: 0,
        fraction: 0,
      },
    });
  }

  // A3 step 3 — the lag grid can never be finer than what the data resolves.
  // Use the COARSER of the two series: a daily A cannot rescue a 12-day B.
  const lagStep = Math.max(1, Math.round(Math.max(medA, medB)));
  const lags = [];
  for (let lag = -maxLagDays; lag <= maxLagDays; lag += lagStep) lags.push(lag);
  if (lags.indexOf(0) < 0) {
    lags.push(0);
    lags.sort((a, b) => a - b);
  }

  // Build the pair matrix ONCE.
  //   nativeVals[i]     the anchor side's OWN measured per-day rate — no
  //                     resampling, because the anchor window IS one of its
  //                     observations.
  //   otherMatrix[li][i] the other side resampled onto that window, shifted by
  //                     lags[li]; null when it did not observe enough of it.
  const nativeVals = anchorsAll.map((iv) => iv.rate);

  let anySplit = false;
  const otherMatrix = lags.map((lag) => anchorsAll.map((anchor) => {
    const shift = shiftSign * lag * DAY_MS;
    const s = IS.resampleRate(otherIvs, anchor.startMs + shift, anchor.endMs + shift, { zeroFillSpan: otherZf });
    if (s.split) anySplit = true;
    return s.coverage >= MIN_PAIR_COVERAGE ? s.rate : null;
  }));

  const identityOrder = anchorsAll.map((_, i) => i);
  const byLag = [];
  for (let li = 0; li < lags.length; li++) {
    const { r, n } = _corrAtLag(otherMatrix[li], nativeVals, identityOrder);
    if (r == null) continue; // <n floor, or zero variance — not a real reading
    byLag.push({ lag: lags[li], r: Math.round(r * 1000) / 1000, n, _li: li });
  }

  if (!byLag.length) {
    return _leadLagNotComputable('insufficient-overlap', {
      lagResolutionDays: lagStep,
      observations: {
        anchorIntervals: anchorsAll.length,
        required: MIN_ALIGNED_OBSERVATIONS,
        usedAtBestLag: 0,
        fraction: 0,
      },
    });
  }

  let best = byLag[0];
  for (const entry of byLag) if (Math.abs(entry.r) > Math.abs(best.r)) best = entry;
  const observedMaxAbsR = Math.abs(best.r);

  // ── A3 gate 1 · circular-shift permutation null test ──────────────────────
  const nAnchors = anchorsAll.length;
  const rng = IS.makeRng(
    `${accountId}|${metricA}|${platformA || ''}|${metricB}|${platformB || ''}|${windowDays}|${maxLagDays}|${now}`,
  );
  // ── W4 · the exclusion zone is measured in DAYS, per offset ───────────────
  // This used to convert "2 × maxLagDays" into a number of POSITIONS by
  // dividing by the anchors' MEDIAN spacing. That is only sound on a roughly
  // uniform cadence. This app's cadences are mixed by design (measured on the
  // owner's database: Elias Thorne's listener series is 97.3% one-day intervals,
  // Delia Marsh's is 5.0% one-day with a 12.7-day mean gap), and a median is not
  // representative of any particular offset in such a series — so a shift of k
  // positions could realize far fewer days than the exclusion zone was supposed
  // to guarantee, admitting shifts that leave the relationship inside the tested
  // lag window. A null draw that still carries the association is not a null.
  //
  // Now: an offset qualifies only when its MINIMUM realized day-shift, computed
  // from the actual anchor timestamps across the whole ring, clears
  // 2 × maxLagDays. When no offset qualifies the test is typed unavailable
  // rather than run on a contaminated null.
  const minShiftDays = 2 * maxLagDays;
  const anchorTimestamps = anchorsAll.map((iv) => iv.endMs);
  const { offsets, admissible } = IS.circularShiftOffsetsByDays(
    anchorTimestamps, minShiftDays, MIN_SHIFT_POSITIONS, NULL_TEST_PERMUTATIONS, rng,
  );
  // The smallest p this many shifts can even produce. If that floor is already
  // above alpha the test cannot pass on ANY data, so it is reported unavailable
  // rather than run and silently failed — the honest statement is "this series
  // is too short to test a lag window this wide", not "no relationship".
  const pFloor = 1 / (1 + offsets.length);
  let nullTest;
  if (!offsets.length || pFloor > NULL_TEST_ALPHA) {
    nullTest = {
      method: 'circular-shift',
      p: null,
      permutations: offsets.length,
      minShiftDays,
      admissibleOffsets: admissible,
      exact: false,
      unavailable: 'lag-window-too-wide-for-series-length',
    };
  } else {
    let atLeastAsExtreme = 0;
    for (const off of offsets) {
      const order = [];
      for (let i = 0; i < nAnchors; i++) order.push((i + off) % nAnchors);
      // The anchor side's values stay in place; the other side's rows are read
      // through the shifted order, which preserves each side's own serial
      // structure and destroys only the cross-series alignment.
      let maxAbs = 0;
      for (let li = 0; li < lags.length; li++) {
        const { r } = _corrAtLag(otherMatrix[li], nativeVals, order);
        if (r != null && Math.abs(r) > maxAbs) maxAbs = Math.abs(r);
      }
      if (maxAbs >= observedMaxAbsR) atLeastAsExtreme++;
    }
    nullTest = {
      method: 'circular-shift',
      p: Math.round(((1 + atLeastAsExtreme) / (1 + offsets.length)) * 10000) / 10000,
      permutations: offsets.length,
      minShiftDays,
      admissibleOffsets: admissible,
      // When every admissible offset was used the test is exact, not sampled.
      // W4: admissibility is no longer a contiguous positional range, so this
      // compares against the count the helper actually found rather than
      // reconstructing it from a formula that no longer describes the set.
      exact: admissible > 0 && offsets.length === admissible,
      unavailable: null,
    };
  }

  // ── A3 gate 2 · moving-block bootstrap argmax stability ───────────────────
  let hits = 0;
  let usable = 0;
  for (let b = 0; b < BOOTSTRAP_REPLICATES; b++) {
    const idx = IS.movingBlockIndices(nAnchors, rng);
    const nativeResampled = idx.map((i) => nativeVals[i]);
    let bestLi = -1;
    let bestAbs = -1;
    for (let li = 0; li < lags.length; li++) {
      const { r } = _corrAtLag(otherMatrix[li], nativeResampled, idx);
      if (r != null && Math.abs(r) > bestAbs) { bestAbs = Math.abs(r); bestLi = li; }
    }
    if (bestLi < 0) continue;
    usable++;
    if (Math.abs(lags[bestLi] - best.lag) <= lagStep) hits++;
  }
  const stability = usable ? Math.round((hits / usable) * 1000) / 1000 : null;

  const nullPassed = nullTest.p != null && nullTest.p <= NULL_TEST_ALPHA;
  const stabilityPassed = stability != null && stability >= BOOTSTRAP_STABILITY_MIN;
  const passed = nullPassed && stabilityPassed;
  let gateReason = null;
  if (!passed) {
    if (nullTest.unavailable) gateReason = 'null-test-unavailable';
    else if (!nullPassed && !stabilityPassed) gateReason = 'no-signal-above-null-and-unstable-peak';
    else if (!nullPassed) gateReason = 'not-distinguishable-from-a-shifted-null';
    else gateReason = 'peak-lag-unstable-under-resampling';
  }

  const halfStep = lagStep / 2;
  const publicByLag = byLag.map(({ _li, ...e }) => e);

  return {
    // A3: a best-lag CLAIM only survives both gates. The correlogram is always
    // returned — withholding the claim is not the same as withholding the data.
    //
    // DORMANCY NOTE (audit): `bestLag` is a BARE INTEGER and is therefore the
    // most quotable number this function returns — but it is NOT the honest
    // reading of the answer. The grid is coarsened to `lagResolutionDays`, so
    // the resolvable answer is `bestLagRange` (± half a step); `bestLag` is only
    // that range's midpoint, carried for ordering and for callers that already
    // depend on the scalar. Any surface that prints it WITHOUT the range, or
    // without `lagResolutionDays` beside it, is re-introducing exactly the
    // spurious one-day precision A3 removed. Treat this field as dormant: read
    // `bestLagRange` unless you specifically need a sort key.
    bestLag: passed ? best.lag : null,
    bestLagRange: passed ? [best.lag - halfStep, best.lag + halfStep] : null,
    correlation: passed ? best.r : null,
    n: passed ? best.n : 0,
    byLag: publicByLag,
    lagResolutionDays: lagStep,
    // A2: how much of the data any of this rests on, stated rather than implied.
    observations: {
      anchorIntervals: nAnchors,
      required: MIN_ALIGNED_OBSERVATIONS,
      usedAtBestLag: best.n,
      fraction: Math.round((best.n / nAnchors) * 1000) / 1000,
      anchorMetric: anchorIsA ? metricA : metricB,
      minPairCoverage: MIN_PAIR_COVERAGE,
    },
    series: {
      a: { key: metricA, platform: platformA, temporalType: typeA, intervals: ivA.length, medianIntervalDays: medA },
      b: { key: metricB, platform: platformB, temporalType: typeB, intervals: ivB.length, medianIntervalDays: medB },
    },
    gate: {
      passed,
      reason: gateReason,
      nullTest,
      stability: {
        method: 'moving-block-bootstrap',
        value: stability,
        replicates: usable,
        withinLagSteps: 1,
        required: BOOTSTRAP_STABILITY_MIN,
      },
      alpha: NULL_TEST_ALPHA,
    },
    assumption: anySplit ? 'uniform-within-interval' : null,
    timeBasis: TIME_BASIS,
    notComputable: null,
  };
}

module.exports = {
  computeImpactWindow,
  computeLeadLag,
  METRIC_KEYS,
  METRIC_TEMPORAL_TYPE,
  LEVEL_METRICS,
  TIME_BASIS,
  MIN_PRE_POINTS,
  MIN_ALIGNED_DAYS,
  MIN_ALIGNED_OBSERVATIONS,
  MIN_PAIR_COVERAGE,
  MIN_BASELINE_BLOCKS,
  NULL_TEST_ALPHA,
  BOOTSTRAP_STABILITY_MIN,
  // Exported for focused unit tests.
  _resolveMetricSeries,
  _resolveEventDate,
  _windowAggregate,
  _baselineBlocks,
  _pearson: IS.pearson,
};
