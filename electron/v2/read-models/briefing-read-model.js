'use strict';

// Briefing read model (Phase 2.5, DESIGN-SPEC.md §4.1 "today" / §5 row 2).
//
// PURE COMPOSITION — no new SQL tables, no new queries beyond what's needed to
// resolve a mover's nearest-event attribution (cheap point lookups only). Every
// number in this file is read straight out of an EXISTING read model:
//   - dashboard-read-model.js   (loadDashboard — freshness/lastScrapedAt context)
//   - trends-hub-read-model.js  (loadTrendsHub — the ONE metric-series builder;
//     movers are z-scored deltas of the SAME followers/engagement/postViews/
//     streamsTotal series Trends/Explore/correlation already chart, so a
//     briefing mover can never disagree with what those surfaces show)
//   - surge-read-model.js       (loadSurge — signals.surges, unchanged)
//   - milestones-read-model.js  (loadMilestones — signals.milestonesCrossed +
//     nearestEvent candidates)
//   - playlisting-read-model.js (loadPlaylisting — signals.pitchOutcomes +
//     nearestEvent candidates, accepted/rejected only)
//   - activity-read-model.js    (loadActivity — NOT surfaced as a signal type
//     yet; reserved for a future "collection health" signal, see TODO below)
//   - coverage-read-model.js    (loadCoverage — honesty.stalePlatforms +
//     signals.coverageAlarms)
//   - correlation-read-model.js (R1 — composed indirectly via the hub series;
//     lead-lag detections are a Timeline-surface concern per DESIGN-SPEC §4.2,
//     NOT re-derived here)
//
// NO LLM. NO invented narrative strings — this file returns FACTS (numbers,
// dates, ids). The renderer is responsible for wording ("2d after 'Glass'
// reel") per A3's no-LLM rule; this read model only tells it WHICH event is
// nearest and how many days away.
//
// ── Z-SCORE HONESTY LAW ─────────────────────────────────────────────────────
// A mover's z-score is this window's delta compared against the mean/σ of the
// PRIOR N same-length, non-overlapping, COMPARABLY-OBSERVED windows carved out
// of the SAME hub series (N >= MIN_ZSCORE_WINDOWS = 4). "Comparably observed"
// is the 2026-08-27 engine audit's fix: capture here is irregular, so a
// nominal 7-day prior window routinely held ONE capture and was accepted as a
// full window anyway. A window that was not observed about as densely as the
// current one is now SKIPPED — not zero-filled, since an unobserved stretch is
// not a stretch where nothing happened. When the series doesn't have enough
// history to form 4 full prior windows, zScore is null and the mover is
// ranked by |deltaPct| instead — NEVER a fabricated z-score computed from a
// thin or degenerate sample. This mirrors correlation-read-model.js's B8
// posture (refuse rather than fake a baseline) and surge-read-model.js's
// MIN_BASELINE_FOR_MEDIAN gate (only claim "vs typical" when there's enough
// history to trust a typical).
//
// ── NEAREST-EVENT ATTRIBUTION ────────────────────────────────────────────────
// For each mover, nearestEvent anchors on the window's PEAK-RATE INTERVAL — the
// pair of captures with the largest movement PER DAY (2026-08-27 engine audit;
// the old code compared raw change between consecutive captures, so a fortnight
// of accumulation outranked a genuinely explosive single day and the anchor
// landed on the wrong date). It then finds the closest post / release /
// pitch-status-change / milestone within ±3 days of the date that movement was
// OBSERVED on. The interval itself rides out on the mover as `peakInterval`, so
// a surface can state how long the movement had to accumulate rather than
// implying it all happened on the capture day. Ties broken by smallest |distanceDays|, then by type priority
// (release > milestone > pitch > post — a release or milestone is a stronger
// causal candidate than an individual post) for determinism. null when
// nothing qualifies within the window — never a fabricated attribution.
//
// House conventions (mirrored from dashboard/trends-hub/coverage read models):
//  - tryDb() swallows a missing/un-bootstrapped DB.
//  - Every early-exit path returns a FRESH spread of a frozen EMPTY constant.
//  - Synchronous, parameterized SQL only for the nearest-event point lookups;
//    everything else is composition over already-loaded VMs (no new tables).
//  - `now` is INJECTABLE (default new Date().toISOString()) for deterministic
//    tests, matching coverage-read-model.js's `now` seam.

const { tryDb } = require('../db/helpers/db-safe');
const { loadTrendsHub } = require('./trends-hub-read-model');
const { loadSurge } = require('./surge-read-model');
const { loadMilestones } = require('./milestones-read-model');
const { loadPlaylisting } = require('./playlisting-read-model');
const { loadCoverage } = require('./coverage-read-model');
const { DAY_MS, isoDateNDaysBefore } = require('./_date-utils');
const IS = require('./_interval-stats');
const { isRoundedService } = require('./presentation/platform-registry');
const { dataThroughFacts, weakestBasis } = require('./presentation/data-through');

const EMPTY = Object.freeze({
  movers: Object.freeze([]),
  signals: Object.freeze({
    surges: Object.freeze([]),
    pitchOutcomes: Object.freeze([]),
    milestonesCrossed: Object.freeze([]),
    coverageAlarms: Object.freeze([]),
  }),
  honesty: Object.freeze({ basedOnPlatforms: 0, stalePlatforms: Object.freeze([]) }),
  // 2026-09-25 optimize-16 w0-4 — CAPTURE DATES, split from the build stamp.
  // `asOfDate` is the day the mover window ends on; `windowStart` its first day;
  // `dataThrough` the newest capture date at or before `asOfDate` that the
  // follower/stream series actually hold (null when none). `generatedAt` stays
  // what it always was — the instant this read ran — and is never a data date.
  asOfDate: null,
  windowStart: null,
  dataThrough: null,
  // 1.9 N2: how `dataThrough` was set — the weakest basis among the stream
  // readings on that day ('reported' | 'assumed' | 'read-day'); null when no
  // stream reading is on it (a follower snapshot alone) or none is known.
  dataThroughBasis: null,
  generatedAt: null,
});

// Movers: up to this many ranked cards.
const MAX_MOVERS = 6;

// z-score honesty gate: need at least this many FULL prior windows (same
// length as the current window) to trust a mean/σ. Below this, the mover is
// still shown (ranked by |deltaPct|) but zScore is null — never fabricated.
const MIN_ZSCORE_WINDOWS = 4;

// Sparkline length (approx 30 days of evidence, per the brief).
const SPARKLINE_DAYS = 30;

// Nearest-event attribution window (±N days around the window's peak-delta day).
const NEAREST_EVENT_WINDOW_DAYS = 3;

// Coverage alarm gate: platforms with a currentGapDays greater than this AND
// with historical data (daysWithSnapshots > 0 — i.e. this platform has been
// captured before; a platform with zero history isn't "stale", it's simply
// never-connected, which is a different (non-)signal).
const COVERAGE_ALARM_GAP_DAYS = 7;

function _todayIsoDate() {
  return new Date().toISOString().slice(0, 10);
}

const _ISO_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

// 2026-09-25 optimize-16 w0-4: the newest CAPTURE date the hub holds, from the
// capture-dated series only — follower levels and stream totals. Engagement and
// post views are dated by PUBLISH date, which is not a capture date, so they
// never set this clock. `ceiling` (YYYY-MM-DD) excludes anything after it.
// `extraDays` are reading days the hub no longer draws: since D14 a rounded
// service (YouTube Music) has no line in streamsPerPlatform / streamsTotal, so
// its reading days come from _roundedReadingDays and still count here.
function _newestCaptureDate(hub, ceiling, extraDays) {
  const metrics = (hub && hub.metrics) || {};
  let best = null;
  const see = (d) => {
    const day = d ? String(d).slice(0, 10) : null;
    if (!day || !_ISO_DAY_RE.test(day)) return;
    if (ceiling && day > ceiling) return;
    if (!best || day > best) best = day;
  };
  for (const key of ['followers', 'streamsPerPlatform']) {
    const m = metrics[key];
    if (!m || m.empty || !Array.isArray(m.perPlatform)) continue;
    for (const entry of m.perPlatform) {
      for (const pt of (entry && entry.points) || []) {
        if (pt && pt.value != null && pt.value !== '') see(pt.date);
      }
    }
  }
  const st = metrics.streamsTotal;
  if (st && !st.empty && Array.isArray(st.points)) {
    for (const pt of st.points) if (pt && pt.value != null && pt.value !== '') see(pt.date);
  }
  for (const d of (Array.isArray(extraDays) ? extraDays : [])) see(d);
  return best;
}

// Reading days of the rounded services (D14 left them out of the hub's stream
// lines). A reading with no streams figure is not a reading.
function _roundedReadingDays(db, accountId) {
  const rows = db.prepare(`
    SELECT DISTINCT rmp.platform_key AS platform_key, substr(rmp.captured_at, 1, 10) AS day
      FROM release_metric_points rmp
      JOIN releases r ON r.id = rmp.release_id
     WHERE r.account_id = ? AND rmp.streams IS NOT NULL
  `).all(accountId);
  return rows.filter((r) => isRoundedService(r.platform_key)).map((r) => r.day);
}

// 1.9 N2: the weakest data-through basis among the stream readings on `day`.
function _dataThroughBasis(db, accountId, day) {
  if (!day) return null;
  const rows = db.prepare(`
    SELECT rmp.platform_key, rmp.captured_at, rmp.source, rmp.payload_json
      FROM release_metric_points rmp
      JOIN releases r ON r.id = rmp.release_id
     WHERE r.account_id = ? AND rmp.streams IS NOT NULL AND substr(rmp.captured_at, 1, 10) = ?
  `).all(accountId, day);
  if (!rows.length) return null;
  return weakestBasis(rows.map((row) => dataThroughFacts(row).dataThroughBasis));
}

function _dateMs(dateStr) {
  if (!dateStr) return NaN;
  const s = String(dateStr).length <= 10 ? `${dateStr}T00:00:00Z` : dateStr;
  return new Date(s).getTime();
}

function _mean(values) {
  if (!values.length) return null;
  return values.reduce((s, v) => s + v, 0) / values.length;
}

function _stdDev(values, meanVal) {
  if (values.length < 2) return null;
  const variance = values.reduce((s, v) => s + (v - meanVal) * (v - meanVal), 0) / values.length;
  return Math.sqrt(variance);
}

// ---------------------------------------------------------------------------
// Hub series helpers — flatten a hub metric (per-platform OR points-shaped)
// into ONE daily [{date,value}] series, honoring the hub's own honest-empty
// shape. Mirrors correlation-read-model.js's _sumPerPlatformDaily /
// _resolveMetricSeries so a briefing mover's series is byte-for-byte the same
// data Trends/Explore/correlation chart for the same metric key — never a
// second, diverging aggregation.
//
// LEVEL-METRIC MEMBERSHIP FIX (charter-walk finding #1): a per-platform LEVEL
// series (followers) only has a point on the dates that platform was actually
// scraped — a platform with a sparser cadence (or a day its snapshot came back
// null, e.g. Apple) simply has fewer points. Summing "whichever platforms have
// a point on this date" naively (the old behavior) makes the cross-platform
// TOTAL's membership shift day to day: if platform X contributes a point on
// date A but not date B, the summed total on B is short by X's whole level,
// not by X's zero-change — a phantom drop/rise with no real cause. This is
// only wrong for LEVEL metrics; a FLOW metric (engagement/postViews) that has
// no post on a given date for a platform genuinely contributed 0 that day, so
// summing only present points is correct there and must NOT carry-forward.
// Fix: for a LEVEL metric, forward-fill each platform's OWN series onto the
// full merged date axis (its last known value at/before that date; still
// null/absent before that platform's first-ever point — never back-filled)
// before summing, so the total's platform membership is stable across the
// series and a flat platform reads as a flat (zero) contribution to the delta,
// not a phantom swing. Mirrors the carry-forward primitive trends-hub-read-
// model.js's `_levelAt` already uses for streams-level differencing.
// ---------------------------------------------------------------------------

function _sumPerPlatformDaily(metric, isLevel) {
  if (!metric || metric.empty || !Array.isArray(metric.perPlatform)) {
    return { series: [], provenanceCount: new Map() };
  }
  const provenanceCount = new Map(); // basePlatform → total |value| contributed

  // Screen ABSENCE before coercion. Number(null) is 0 and Number('') is 0, so
  // testing Number.isFinite() on the coerced value alone admits a MISSING
  // capture as a measured zero — the fabrication class _interval-stats.js
  // guards against in observationIntervals(). A null point must be dropped,
  // not counted as a real 0.
  const _finiteValue = (pt) => {
    if (!pt || !pt.date) return null;
    if (pt.value === null || pt.value === undefined || pt.value === '') return null;
    const v = Number(pt.value);
    return Number.isFinite(v) ? v : null;
  };

  // `key` is per-CONTRIBUTOR (platformKey, e.g. instagram_2 stays distinct
  // from instagram) so two accounts on the same base platform never collapse
  // into one cohort member and hide a real join event; `base` is the coarser
  // bucket provenance has always been reported under and is unaffected by
  // the cohort-key change.
  const entries = [];
  const baseByKey = new Map();
  for (const entry of metric.perPlatform) {
    const base = entry.basePlatform || entry.platformKey || 'unknown';
    const key = String(entry.platformKey || entry.basePlatform || `#${entries.length}`);
    const ownPoints = (entry.points || [])
      .map((pt) => ({ date: pt && pt.date, value: _finiteValue(pt) }))
      .filter((pt) => pt.date && pt.value !== null)
      .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    if (!ownPoints.length) continue;
    entries.push({ key, points: ownPoints });
    baseByKey.set(key, base);
  }
  if (!entries.length) return { series: [], provenanceCount };

  let byDate;
  let cohortByDate = null;
  if (!isLevel) {
    // FLOW metric: a date with no point for this platform is a genuine 0
    // contribution (no post that day) — sum only each platform's real points.
    // Flows never carry forward and are therefore never censored by a
    // contributor joining (see observationIntervals()'s note: a flow's first
    // point is a real new flow, not a level appearing from nowhere).
    byDate = new Map();
    for (const { key, points } of entries) {
      const base = baseByKey.get(key) || key;
      for (const pt of points) {
        byDate.set(pt.date, (byDate.get(pt.date) || 0) + pt.value);
        provenanceCount.set(base, (provenanceCount.get(base) || 0) + Math.abs(pt.value));
      }
    }
  } else {
    // LEVEL metric: forward-fill each contributor's own last-known value
    // across the full merged date axis and stamp each date with its
    // contributor COHORT — the shared mechanism correlation-read-model.js's
    // _sumPerPlatformDaily uses (2026-08-28 cold audit #2.2's B1b fix),
    // reused here via _interval-stats.forwardFillLevelCohorts rather than
    // re-implemented, so a platform's first-ever capture joining the combined
    // total is never differenced across as if it were real movement — see
    // _windowDelta/_computeZScore/_peakDeltaInterval's cohort checks below.
    const filled = IS.forwardFillLevelCohorts(entries, (key, date, carried) => {
      const base = baseByKey.get(key) || key;
      provenanceCount.set(base, (provenanceCount.get(base) || 0) + Math.abs(carried));
    });
    byDate = filled.byDate;
    cohortByDate = filled.cohortByDate;
  }

  const series = Array.from(byDate.entries())
    .map(([date, value]) => {
      const members = cohortByDate && cohortByDate.get(date);
      return members ? { date, value, cohort: members.slice().sort().join('|') } : { date, value };
    })
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  return { series, provenanceCount };
}

function _resolveMetricSeriesWithProvenance(hub, metricKey) {
  const metric = hub && hub.metrics ? hub.metrics[metricKey] : null;
  if (metricKey === 'streamsTotal') {
    if (!metric || metric.empty || !Array.isArray(metric.points)) {
      return { series: [], provenanceCount: new Map() };
    }
    const series = metric.points
      .slice()
      .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    // streamsTotal has no per-platform breakdown at this level (it's already
    // summed) — provenance falls back to the streamsPerPlatform metric so the
    // dominant contributor can still be named.
    const perPlatform = hub.metrics.streamsPerPlatform;
    const provenanceCount = new Map();
    if (perPlatform && !perPlatform.empty && Array.isArray(perPlatform.perPlatform)) {
      for (const entry of perPlatform.perPlatform) {
        // D14: a service that rounds its counts is not in the combined flow,
        // so it is never named as its main contributor.
        if (_roundedEntry(entry)) continue;
        let total = 0;
        for (const pt of entry.points || []) {
          const v = Number(pt.value);
          if (Number.isFinite(v)) total += Math.abs(v);
        }
        const base = entry.basePlatform || entry.platformKey || 'unknown';
        provenanceCount.set(base, (provenanceCount.get(base) || 0) + total);
      }
    }
    return { series, provenanceCount };
  }
  return _sumPerPlatformDaily(metric, LEVEL_METRIC_KEYS.has(metricKey));
}

// 2026-09-25 optimize-16 w0i (r4 verifier) — HOW FAR EACH SERVICE RUNS.
// A mover is summed across platforms, so its own last date is set by
// whichever service was captured last (Delia's streams total ran to Sep 24 on
// YouTube Music alone while Spotify stopped Sep 20 and Apple Music Sep 19).
// `_serviceThrough` states each contributing service's own newest point at or
// before the window end, one per base platform, so a surface (the report
// cover) can name the services that stop early instead of borrowing the
// newest one's date for all. Absent points contribute nothing; no date is
// invented.
function _roundedEntry(entry) {
  return !!entry && (isRoundedService(entry.platformKey || '') || isRoundedService(entry.basePlatform || ''));
}

function _serviceThrough(hub, metricKey, windowEnd) {
  const metric = hub && hub.metrics
    ? (metricKey === 'streamsTotal' ? hub.metrics.streamsPerPlatform : hub.metrics[metricKey])
    : null;
  if (!metric || metric.empty || !Array.isArray(metric.perPlatform)) return [];
  const byBase = new Map();
  for (const entry of metric.perPlatform) {
    const base = entry && (entry.basePlatform || entry.platformKey);
    if (!base) continue;
    // D14: the combined streams flow leaves a rounded service out, so it is
    // not one of that flow's contributing services.
    if (metricKey === 'streamsTotal' && _roundedEntry(entry)) continue;
    for (const pt of (entry.points || [])) {
      const d = pt && pt.date ? String(pt.date).slice(0, 10) : null;
      if (!d || !/^\d{4}-\d{2}-\d{2}$/.test(d) || (windowEnd && d > windowEnd)) continue;
      if (pt.value === null || pt.value === undefined || pt.value === '' || !Number.isFinite(Number(pt.value))) continue;
      const prev = byBase.get(base);
      if (!prev || d > prev) byBase.set(base, d);
    }
  }
  return [...byBase.entries()]
    .map(([platform, through]) => ({ platform, through }))
    .sort((a, b) => (a.platform < b.platform ? -1 : a.platform > b.platform ? 1 : 0));
}

// Dominant provenance source (the basePlatform with the largest summed |value|
// contribution over the series). null when there's nothing to attribute (an
// artist-level flow with no per-platform breakdown, or an empty series).
function _dominantProvenance(provenanceCount) {
  if (!provenanceCount || provenanceCount.size === 0) return null;
  let best = null;
  let bestVal = -Infinity;
  for (const [platform, val] of provenanceCount.entries()) {
    if (val > bestVal) { bestVal = val; best = platform; }
  }
  return best;
}

// ---------------------------------------------------------------------------
// Window math — slice a daily series into the CURRENT trailing window
// [windowStart, windowEnd] and PRIOR non-overlapping windows of the same
// length immediately before it, for z-score comparison.
// ---------------------------------------------------------------------------

function _sliceWindow(series, startDate, endDate) {
  return series.filter((pt) => pt.date >= startDate && pt.date <= endDate);
}

function _windowDelta(series, startDate, endDate, isLevel) {
  const win = _sliceWindow(series, startDate, endDate);
  if (!win.length) return null;
  if (isLevel) {
    // Level metric (followers): delta = last value in window − last value
    // strictly before the window (carry-forward baseline).
    const before = series.filter((pt) => pt.date < startDate);
    if (!before.length) return null; // no baseline to compare against
    const baseline = before[before.length - 1].value;
    const last = win[win.length - 1].value;
    return last - baseline;
  }
  // Flow metric: delta = sum of values inside the window.
  return win.reduce((s, pt) => s + pt.value, 0);
}

// COHORT CENSORING for a LEVEL window (2026-08-28 cold audit #2.2's briefing
// follow-up). A level window's delta compares exactly the two points
// `_windowDelta` above compares — the last capture strictly before the
// window and the last capture inside it — and that comparison is only
// honest when both belong to the SAME contributor set (see
// _sumPerPlatformDaily's cohort stamping via
// IS.forwardFillLevelCohorts). When they don't, some contributor's whole
// level entered the sum somewhere between those two points, and the
// difference is the total changing what it is a total OF, not a movement —
// the class that fabricated a +347,096 "rise" on the owner's own database
// (correlation-read-model.js's cold audit #2.2). Returns true (no censoring
// needed) whenever there's nothing to compare, no baseline, or either point
// carries no cohort at all (flows; series built without cohort tracking) —
// false only when both cohorts are defined and differ.
function _levelCohortsMatch(series, startDate, endDate) {
  const win = _sliceWindow(series, startDate, endDate);
  if (!win.length) return true;
  const before = series.filter((pt) => pt.date < startDate);
  if (!before.length) return true; // no baseline — the 'missing' path handles this
  const baselineCohort = before[before.length - 1].cohort;
  const lastCohort = win[win.length - 1].cohort;
  if (baselineCohort == null || lastCohort == null) return true;
  return baselineCohort === lastCohort;
}

// Build the mover's evidence sparkline: the last SPARKLINE_DAYS days of the
// series up to windowEnd (whatever real points exist — a series with gaps
// simply has fewer points, never a fabricated fill).
function _sparkline(series, windowEnd) {
  const start = isoDateNDaysBefore(windowEnd, SPARKLINE_DAYS - 1);
  return _sliceWindow(series, start, windowEnd);
}

// A window only COUNTS as a comparison window when it was observed about as
// densely as the current window. Capture in this app is manual and irregular
// (Delia Marsh's Spotify series averages a 12.7-day gap), so a "7-day prior
// window" routinely contains ONE capture — and the old code happily accepted it
// as a full window, comparing a 7-day movement against a 1-capture one and
// calling the difference a z-score.
//
// A window qualifies when it holds at least MIN_WINDOW_OBSERVATIONS points AND
// at least half as many as the current window. Coupling to the current window
// (rather than to a fixed count) keeps the comparison like-for-like on both
// dense and sparse series.
const MIN_WINDOW_OBSERVATIONS = 2;
const WINDOW_DENSITY_RATIO = 0.5;

function _windowObservations(series, startDate, endDate) {
  return _sliceWindow(series, startDate, endDate).length;
}

// z-score of the current window's delta against the mean/σ of the prior
// MIN_ZSCORE_WINDOWS+ non-overlapping COMPARABLY-OBSERVED windows immediately
// preceding it (same length as the current window). Returns null when fewer
// than MIN_ZSCORE_WINDOWS qualifying prior windows are available OR σ is 0 (a
// perfectly flat history makes any nonzero delta a division-by-zero, not an
// honest z-score) — honesty over fake stats, per the brief.
//
// 2026-08-27 engine audit: the coverage gate below is the fix for
// "_computeZScore accepts 1-point 'full windows'".
//
// 2026-08-28 cold audit #2.2 (briefing follow-up): a window — current OR
// prior — whose baseline/last-point pair crosses a contributor's first-ever
// join is likewise not a real window movement (see _levelCohortsMatch). Such
// a window is refused exactly like a thinly-observed one: a prior window is
// SKIPPED (not zero-filled) and the current window makes the whole zScore
// null, never a fabricated score built on one contributor's whole level
// entering the sum in one step.
function _computeZScore(series, windowStart, windowEnd, windowDays, isLevel) {
  const currentObs = _windowObservations(series, windowStart, windowEnd);
  const minObs = Math.max(MIN_WINDOW_OBSERVATIONS, Math.ceil(currentObs * WINDOW_DENSITY_RATIO));
  // The CURRENT window is held to the same bar: a single capture cannot
  // establish a window's movement well enough to be scored against others.
  if (currentObs < minObs) return null;
  if (isLevel && !_levelCohortsMatch(series, windowStart, windowEnd)) return null;

  const priorDeltas = [];
  let cursorEnd = isoDateNDaysBefore(windowStart, 1);
  for (let i = 0; i < MIN_ZSCORE_WINDOWS + 8 && priorDeltas.length < MIN_ZSCORE_WINDOWS + 8; i++) {
    const cursorStart = isoDateNDaysBefore(cursorEnd, windowDays - 1);
    // Stop once the prior window would reach before the series' earliest
    // point — there's no more real history to draw from.
    if (series.length && cursorEnd < series[0].date) break;
    if (_windowObservations(series, cursorStart, cursorEnd) >= minObs
        && (!isLevel || _levelCohortsMatch(series, cursorStart, cursorEnd))) {
      const delta = _windowDelta(series, cursorStart, cursorEnd, isLevel);
      // A thinly-observed window is SKIPPED, not zero-filled — an unobserved
      // stretch is not a stretch where nothing happened.
      if (delta != null) priorDeltas.push(delta);
    }
    cursorEnd = isoDateNDaysBefore(cursorStart, 1);
  }
  if (priorDeltas.length < MIN_ZSCORE_WINDOWS) return null;
  const meanVal = _mean(priorDeltas);
  const sd = _stdDev(priorDeltas, meanVal);
  if (sd == null || sd === 0) return null;
  const currentDelta = _windowDelta(series, windowStart, windowEnd, isLevel);
  if (currentDelta == null) return null;
  return Math.round(((currentDelta - meanVal) / sd) * 100) / 100;
}

/**
 * The window's biggest movement, TIME-NORMALIZED (2026-08-27 engine audit).
 *
 * The old version compared `win[i].value − win[i-1].value` between consecutive
 * CAPTURES and called the winner a "day-over-day" peak. With this app's real
 * cadence those two captures are routinely 7–12 days apart, so a fortnight's
 * accumulated movement outranked a genuinely explosive single day, and the
 * nearest-event lookup then anchored on the wrong date — attributing the whole
 * interval's movement to the day the reading happened to be taken.
 *
 * Now the winner is chosen by PER-DAY RATE (|Δ| / gap in days), and the
 * interval it came from is returned alongside so callers can say what they are
 * actually looking at instead of implying a single day.
 *
 * Returns { date, fromDate, gapDays, delta, ratePerDay } or null.
 * `date` is the interval's END — the capture that revealed the movement — and
 * remains the anchor for nearest-event attribution, but `fromDate`/`gapDays`
 * make the ±gap uncertainty of that anchor visible.
 *
 * COHORT CENSORING (2026-08-28 cold audit #2.2's briefing follow-up): a
 * consecutive pair whose points carry DIFFERENT `cohort` values is a
 * contributor's first-ever capture joining the combined LEVEL total, not a
 * movement of anything — it is never a peak-delta candidate, however large
 * its raw per-day rate. Points without a `cohort` field (flow series; a
 * series built without cohort tracking) are never skipped.
 */
function _peakDeltaInterval(series, windowStart, windowEnd) {
  const win = _sliceWindow(series, windowStart, windowEnd);
  if (!win.length) return null;
  if (win.length === 1) {
    return { date: win[0].date, fromDate: null, gapDays: null, delta: null, ratePerDay: null };
  }
  let best = null;
  for (let i = 1; i < win.length; i++) {
    if (win[i - 1].cohort != null && win[i].cohort != null && win[i - 1].cohort !== win[i].cohort) {
      continue; // a contributor joined between these two captures — not movement
    }
    const gapDays = Math.max(1, Math.round((_dateMs(win[i].date) - _dateMs(win[i - 1].date)) / DAY_MS));
    const delta = win[i].value - win[i - 1].value;
    const ratePerDay = Math.abs(delta) / gapDays;
    if (!best || ratePerDay > best.ratePerDay) {
      best = { date: win[i].date, fromDate: win[i - 1].date, gapDays, delta, ratePerDay };
    }
  }
  return best;
}

// Back-compatible accessor: the date the peak movement was OBSERVED on.
function _peakDeltaDay(series, windowStart, windowEnd) {
  const iv = _peakDeltaInterval(series, windowStart, windowEnd);
  return iv ? iv.date : null;
}

// ---------------------------------------------------------------------------
// Nearest-event candidate lookup — cheap point queries against posts /
// releases / pitch_submissions, plus the already-loaded milestones VM. Only
// events within NEAREST_EVENT_WINDOW_DAYS of `anchorDate` are candidates.
// ---------------------------------------------------------------------------

const EVENT_TYPE_PRIORITY = { release: 0, milestone: 1, pitch: 2, post: 3 };

function _nearestEvent(db, accountId, anchorDate, milestonesVm, playlistingVm) {
  if (!anchorDate) return null;
  const anchorMs = _dateMs(anchorDate);
  if (!Number.isFinite(anchorMs)) return null;
  const lo = isoDateNDaysBefore(anchorDate, NEAREST_EVENT_WINDOW_DAYS);
  const hi = new Date(anchorMs + NEAREST_EVENT_WINDOW_DAYS * DAY_MS).toISOString().slice(0, 10);

  const candidates = [];

  // Releases within the window.
  try {
    const rows = db.prepare(`
      SELECT id, title, release_date FROM releases
       WHERE account_id = ? AND release_date IS NOT NULL
         AND release_date >= ? AND release_date <= ?
    `).all(accountId, lo, hi);
    for (const r of rows) {
      candidates.push({ type: 'release', label: r.title || 'Untitled release', date: r.release_date });
    }
  } catch (_) { /* honest: skip on any schema surprise */ }

  // Posts within the window (published_at date-only comparison).
  try {
    const rows = db.prepare(`
      SELECT id, caption, title, description, published_at FROM posts
       WHERE account_id = ? AND deleted_at IS NULL AND published_at IS NOT NULL
         AND substr(published_at,1,10) >= ? AND substr(published_at,1,10) <= ?
    `).all(accountId, lo, hi);
    for (const r of rows) {
      const label = r.caption || r.title || r.description || 'Untitled post';
      candidates.push({ type: 'post', label, date: String(r.published_at).slice(0, 10) });
    }
  } catch (_) { /* honest: skip on any schema surprise */ }

  // Milestones within the window (already loaded — no new query).
  for (const m of milestonesVm.milestones || []) {
    if (m.date >= lo && m.date <= hi) {
      candidates.push({ type: 'milestone', label: m.label, date: m.date });
    }
  }

  // Pitch status changes (accepted/rejected) within the window (already loaded).
  for (const s of playlistingVm.submissions || []) {
    const st = String(s.status || '').toLowerCase();
    if (st !== 'accepted' && st !== 'rejected') continue;
    const d = s.dateResolved ? String(s.dateResolved).slice(0, 10) : null;
    if (d && d >= lo && d <= hi) {
      const label = `${st === 'accepted' ? 'Accepted' : 'Rejected'}: ${s.playlistName || s.trackTitle || 'pitch'}`;
      candidates.push({ type: 'pitch', label, date: d });
    }
  }

  if (!candidates.length) return null;

  // Closest wins; ties broken by type priority (release > milestone > pitch
  // > post) for deterministic output.
  let best = null;
  let bestDistance = Infinity;
  for (const c of candidates) {
    const distance = Math.abs(Math.round((_dateMs(c.date) - anchorMs) / DAY_MS));
    if (distance < bestDistance
      || (distance === bestDistance && best && EVENT_TYPE_PRIORITY[c.type] < EVENT_TYPE_PRIORITY[best.type])) {
      best = c;
      bestDistance = distance;
    }
  }
  if (!best) return null;
  return { type: best.type, label: best.label, date: best.date, distanceDays: bestDistance };
}

// ---------------------------------------------------------------------------
// Movers — one candidate per metric key in the hub's catalog.
// ---------------------------------------------------------------------------

const MOVER_METRIC_KEYS = Object.freeze(['followers', 'engagement', 'postViews', 'streamsTotal']);
const LEVEL_METRIC_KEYS = new Set(['followers']);

function _buildMover(db, accountId, hub, metricKey, windowDays, windowEnd, milestonesVm, playlistingVm) {
  const { series, provenanceCount } = _resolveMetricSeriesWithProvenance(hub, metricKey);
  if (!series.length) return null;

  const windowStart = isoDateNDaysBefore(windowEnd, windowDays - 1);
  const isLevel = LEVEL_METRIC_KEYS.has(metricKey);

  const currentDelta = _windowDelta(series, windowStart, windowEnd, isLevel);
  if (currentDelta == null) return null;

  // "current"/"prior" per the brief's mover shape: the window's own value
  // (sum for a flow, last value for a level) vs. the immediately preceding
  // same-length window's value, for a simple human-readable pair alongside
  // the delta.
  const winPoints = _sliceWindow(series, windowStart, windowEnd);
  const current = isLevel
    ? winPoints[winPoints.length - 1].value
    : winPoints.reduce((s, p) => s + p.value, 0);

  const priorStart = isoDateNDaysBefore(windowStart, windowDays);
  const priorEnd = isoDateNDaysBefore(windowStart, 1);
  const priorPoints = _sliceWindow(series, priorStart, priorEnd);
  let prior = null;
  if (isLevel) {
    const beforeWindow = series.filter((pt) => pt.date < windowStart);
    prior = beforeWindow.length ? beforeWindow[beforeWindow.length - 1].value : null;
  } else {
    prior = priorPoints.length ? priorPoints.reduce((s, p) => s + p.value, 0) : null;
  }

  // The delta is ALWAYS current-window-value minus prior-window-value — never
  // the current window's own value published as-is (that was the defect: for
  // a flow metric, `currentDelta` from `_windowDelta` is the window's SUM, not
  // a window-over-window change; only the level-metric branch of
  // `_windowDelta` computes an actual delta). `current`/`prior` above are
  // already the right pair of raw values for both level and flow metrics, so
  // recomputing from them here is correct for both and makes `currentDelta`
  // (kept only for the upstream null-guard at line ~415) unused past that
  // guard.
  //
  // House null-guard (A5/U-09 typed-absence convention, format.js signedPct /
  // typed-null.js): 'missing' when there is no usable prior baseline at all
  // (absence is never zero — with no prior we cannot state a delta OR a
  // percent), 'zero' when the prior baseline is a MEASURED zero (a delta is
  // still real; a percent against zero is undefined). Never Infinity.
  let delta = null;
  let deltaPct = null;
  let deltaPctReason = null;
  if (prior == null) {
    deltaPctReason = 'missing';
  } else {
    delta = current - prior;
    if (prior === 0) {
      deltaPctReason = 'zero';
    } else if (!isLevel && priorPoints.length < winPoints.length) {
      // W8 — THIN: for a flow metric, `prior` is a SUM over `priorPoints`.
      // Near the start of this metric's history the prior window can have
      // fewer real data points than the current window (a partial-period
      // sum), so dividing the full-period delta by a partial-period
      // baseline would inflate/deflate the percent for a reason that has
      // nothing to do with the metric's real movement. `delta` itself
      // (current sum minus prior sum) stays real and prints; only the
      // percent is nulled, typed distinctly from 'zero' so the reader sees
      // WHY it's absent.
      deltaPctReason = 'thin';
    } else {
      deltaPct = Math.round((delta / Math.abs(prior)) * 1000) / 10;
    }
  }

  // COHORT CENSORING (2026-08-28 cold audit #2.2's briefing follow-up). A
  // real prior baseline exists (`prior != null`, so this is NOT the
  // 'missing' case above) but `prior` and `current` are sums over DIFFERENT
  // contributor sets — a platform's first-ever observation joined the
  // combined LEVEL total somewhere between the baseline capture and the last
  // capture in this window. `delta`/`deltaPct` computed above from those two
  // real-but-incomparable numbers is exactly the fabrication class that
  // minted correlation-read-model.js's +347,096 "rise": refuse it here too,
  // typed distinctly from 'missing'/'zero'/'thin' since a baseline DOES
  // exist, it just isn't comparable to `current`. `current`/`prior`
  // themselves stay real numbers (each is one honest total at one moment);
  // only the derived comparison is unusable.
  if (isLevel && prior != null && !_levelCohortsMatch(series, windowStart, windowEnd)) {
    delta = null;
    deltaPct = null;
    deltaPctReason = 'cohort-change';
  }

  const zScore = _computeZScore(series, windowStart, windowEnd, windowDays, isLevel);

  // The window's biggest movement, per DAY rather than per capture (see
  // _peakDeltaInterval). The interval rides out on the mover so a surface can
  // state "observed on <date>, accumulated since <fromDate>" instead of
  // implying the whole move happened on the day the reading was taken.
  const peakInterval = _peakDeltaInterval(series, windowStart, windowEnd);
  const peakDay = peakInterval ? peakInterval.date : null;
  const nearestEvent = _nearestEvent(db, accountId, peakDay, milestonesVm, playlistingVm);

  return {
    metricKey,
    platform: null, // artist-level (summed across platforms) per the brief's shape
    current,
    prior,
    delta,
    deltaPct,
    deltaPctReason,
    zScore,
    series: _sparkline(series, windowEnd),
    provenance: _dominantProvenance(provenanceCount),
    // w0i: each contributing service's own newest point (see _serviceThrough).
    serviceThrough: _serviceThrough(hub, metricKey, windowEnd),
    // 2026-08-27 engine audit: the anchor's own OBSERVATION INTERVAL. `date` is
    // when the movement was seen; `fromDate`/`gapDays` say how long it had to
    // accumulate. Null gapDays = the window held a single capture.
    peakInterval,
    nearestEvent,
    // Internal-only sort key (stripped before returning to callers).
    //
    // W8: when deltaPct is null but `delta` is still real (deltaPctReason
    // 'zero' or 'thin'), falling through to 0 would always rank a
    // "new from nothing" or "just-started-tracking" mover LAST — even though
    // those are often exactly the movers a briefing exists to surface (e.g.
    // a metric appearing for the first time this window). Preserving that
    // design intent: score by the delta's magnitude relative to where the
    // metric stands NOW (`current` stands in for `prior` here, since `prior`
    // being 0/thin is the reason deltaPct is unavailable in the first place).
    _rankScore: zScore != null
      ? Math.abs(zScore)
      : (deltaPct != null
        ? Math.abs(deltaPct) / 100
        : (delta != null && current ? Math.abs(delta / current) : 0)),
  };
}

function _publicMover(mover) {
  const { _rankScore, ...pub } = mover;
  return pub;
}

// ---------------------------------------------------------------------------
// Signals — thin composition, no new math.
// ---------------------------------------------------------------------------

function _signalsFromSurge(accountId, opts) {
  const surgeVm = loadSurge(accountId, opts);
  return surgeVm.items || [];
}

function _signalsPitchOutcomes(playlistingVm, windowStart, windowEnd) {
  const out = [];
  for (const s of playlistingVm.submissions || []) {
    const st = String(s.status || '').toLowerCase();
    if (st !== 'accepted' && st !== 'rejected') continue;
    const d = s.dateResolved ? String(s.dateResolved).slice(0, 10) : null;
    if (!d || d < windowStart || d > windowEnd) continue;
    out.push({
      id: s.id,
      status: st,
      playlistName: s.playlistName || null,
      curatorName: s.curatorName || null,
      trackTitle: s.trackTitle || null,
      platformKey: s.platformKey || null,
      date: d,
    });
  }
  return out;
}

function _signalsMilestonesCrossed(milestonesVm, windowStart, windowEnd) {
  return (milestonesVm.milestones || []).filter((m) => m.date >= windowStart && m.date <= windowEnd);
}

function _signalsCoverageAlarms(coverageVm) {
  const out = [];
  for (const acct of coverageVm.accounts || []) {
    for (const p of acct.platforms || []) {
      const hasHistory = (p.daysWithSnapshots || 0) > 0 || (p.vault && p.vault.oldestDataDate != null);
      if (hasHistory && p.currentGapDays != null && p.currentGapDays > COVERAGE_ALARM_GAP_DAYS) {
        out.push({
          platform: p.platformKey,
          basePlatform: p.basePlatform,
          currentGapDays: p.currentGapDays,
          lastSnapshotDate: p.lastSnapshotDate,
        });
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Honesty — "based on N of M platforms" + stale-platform list, derived from
// the same coverage VM the coverage alarms use (single source of truth for
// "is this platform fresh").
// ---------------------------------------------------------------------------

function _honesty(coverageVm) {
  let basedOnPlatforms = 0;
  const stalePlatforms = [];
  for (const acct of coverageVm.accounts || []) {
    for (const p of acct.platforms || []) {
      const hasHistory = (p.daysWithSnapshots || 0) > 0 || (p.vault && p.vault.oldestDataDate != null);
      if (!hasHistory) continue; // never-connected platform — not part of "based on N of M"
      if (p.currentGapDays != null && p.currentGapDays <= COVERAGE_ALARM_GAP_DAYS) {
        basedOnPlatforms += 1;
      } else if (p.currentGapDays != null) {
        stalePlatforms.push({ platform: p.platformKey, daysStale: p.currentGapDays });
      } else {
        // No captures at all despite "history" flag from vault-only data (e.g.
        // import-driven platform with a vault entry but no gap-stat capture
        // date) — treat conservatively as stale-unknown rather than fresh.
        stalePlatforms.push({ platform: p.platformKey, daysStale: null });
      }
    }
  }
  const basedOnCount = basedOnPlatforms;
  const totalCount = basedOnPlatforms + stalePlatforms.length;
  return {
    basedOnPlatforms: basedOnCount,
    totalPlatforms: totalCount,
    stalePlatforms,
  };
}

/**
 * loadBriefing(accountId, opts?) → BriefingVM (see file header).
 *
 * opts:
 *   asOfDate   — 2026-09-25 optimize-16 w0-4: the capture date (YYYY-MM-DD)
 *                the mover window ends on. The report passes the artist's
 *                newest capture. Wins over `now` for the window.
 *   now        — injected ISO instant (test seam, and the reference for
 *                staleness/surge ages). When given without `asOfDate`, the
 *                window ends on `now`'s date portion, exactly as before.
 *                When NEITHER is given, the window ends on the newest capture
 *                date the follower/stream series hold — never the wall clock.
 *   windowDays — length of the "this week" comparison window (default 7).
 *
 * Returns a frozen EMPTY spread when the DB is unavailable or the account is
 * missing/archived. Never throws.
 *
 * @param {string} accountId
 * @param {{ now?: string, windowDays?: number }} [opts]
 */
function loadBriefing(accountId, opts = {}) {
  const db = tryDb();
  if (!db) return { ...EMPTY, honesty: { ...EMPTY.honesty }, signals: { ...EMPTY.signals } };

  const account = db.prepare(
    'SELECT id FROM accounts WHERE id = ? AND archived_at IS NULL'
  ).get(accountId);
  if (!account) return { ...EMPTY, honesty: { ...EMPTY.honesty }, signals: { ...EMPTY.signals } };

  const injectedNow = (typeof opts.now === 'string' && opts.now) ? opts.now : null;
  const nowIso = injectedNow || new Date().toISOString();
  const windowDays = Number.isFinite(opts.windowDays) && opts.windowDays > 0
    ? Math.floor(opts.windowDays) : 7;
  const nowMs = _dateMs(nowIso);

  // ONE hub load (rangeDays=0 → full history) so every mover's series and the
  // z-score's prior-window lookback share the exact same source data Trends/
  // Explore/correlation chart. No range cap here — z-score history needs as
  // much back-window as is available.
  const hub = loadTrendsHub(accountId, { rangeDays: 0, group: 'daily' });
  const roundedDays = _roundedReadingDays(db, accountId);

  // THE WINDOW'S END IS A CAPTURE DATE (w0-4). Explicit `asOfDate` first; an
  // injected `now` keeps its old meaning for the tests that pin it; otherwise
  // the newest capture in the series. The wall clock is only the ceiling a
  // capture date may not pass, and the last resort for an artist with none.
  const today = _todayIsoDate();
  const explicitAsOf = (typeof opts.asOfDate === 'string' && _ISO_DAY_RE.test(opts.asOfDate.slice(0, 10)))
    ? opts.asOfDate.slice(0, 10) : null;
  const windowEnd = explicitAsOf
    || (injectedNow ? injectedNow.slice(0, 10) : null)
    || _newestCaptureDate(hub, today, roundedDays)
    || today;
  const windowStart = isoDateNDaysBefore(windowEnd, windowDays - 1);
  const dataThrough = _newestCaptureDate(hub, windowEnd, roundedDays);
  const dataThroughBasis = _dataThroughBasis(db, accountId, dataThrough);
  const milestonesVm = loadMilestones(accountId);
  const playlistingVm = loadPlaylisting(accountId);
  const coverageVm = loadCoverage(accountId, { now: nowIso });

  const movers = [];
  for (const metricKey of MOVER_METRIC_KEYS) {
    const mover = _buildMover(db, accountId, hub, metricKey, windowDays, windowEnd, milestonesVm, playlistingVm);
    if (mover) movers.push(mover);
  }
  movers.sort((a, b) => b._rankScore - a._rankScore);
  const topMovers = movers.slice(0, MAX_MOVERS).map(_publicMover);

  const surges = _signalsFromSurge(accountId, { now: nowMs });
  const pitchOutcomes = _signalsPitchOutcomes(playlistingVm, windowStart, windowEnd);
  const milestonesCrossed = _signalsMilestonesCrossed(milestonesVm, windowStart, windowEnd);
  const coverageAlarms = _signalsCoverageAlarms(coverageVm);

  const honestyRaw = _honesty(coverageVm);

  return {
    movers: topMovers,
    signals: {
      surges,
      pitchOutcomes,
      milestonesCrossed,
      coverageAlarms,
    },
    honesty: {
      basedOnPlatforms: honestyRaw.basedOnPlatforms,
      stalePlatforms: honestyRaw.stalePlatforms,
    },
    asOfDate: windowEnd,
    windowStart,
    dataThrough,
    dataThroughBasis,
    // The instant this read ran — a build stamp. Never print it as a data date;
    // that is `dataThrough` (w0-4).
    generatedAt: new Date().toISOString(),
  };
}

module.exports = {
  loadBriefing,
  EMPTY,
  MOVER_METRIC_KEYS,
  MIN_ZSCORE_WINDOWS,
  MIN_WINDOW_OBSERVATIONS,
  _peakDeltaInterval,
  // Exported for focused unit tests.
  _serviceThrough,
  _newestCaptureDate,
  _computeZScore,
  _peakDeltaDay,
  _nearestEvent,
  _windowDelta,
};
