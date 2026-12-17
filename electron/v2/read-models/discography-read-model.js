'use strict';

// Discography / releases read model. Releases are ARTIST-LEVEL (FK to
// accounts), so every loader IGNORES personaId: streaming is never
// persona-scoped. Synchronous parameterized SQL; early exits return a FRESH
// spread of a frozen EMPTY.
//
// A platform's TOTAL is its latest NON-NULL cumulative `streams` reading, never
// a sum over captures. `streams = NULL` means "no cumulative reading this
// session" and every total path skips it rather than zeroing a platform.
// Window deltas anchor on the release's OWN latest capture, never wall-clock,
// and are null (not 0) when there is no valid prior.

const { tryDb } = require('../db/helpers/db-safe');
const { getBasePlatform } = require('../db/helpers/platform');
const { normalizeReleaseTitle } = require('../db/helpers/release-title');
// THE weekly streams definition (optimize-16 w0 unit 0.1): honest window,
// dead lanes named, joins as markers, Apple split by basis. Every weekly
// figure below comes from it.
const weeklyStreams = require('./presentation/weekly-streams');
// THE streaming platform list + aliases (numbers-17 U1): apple ≡ applemusic.
const { foldMetricPlatformKeys, isRoundedService, streamingPlatformLabel } = require('./presentation/platform-registry');
const { legacySourceWord } = require('./presentation/reading-source');
// 1.9 Plan E task 7 (B9): the facts behind each per-platform total, for the source card.
const { sourceFactsForReading, peerLabels, newestFacts } = require('./presentation/source-facts');

// Frozen EMPTY VMs. The read side returns NUMBERS; renderer adapters format.
const EMPTY_DISCOGRAPHY = Object.freeze({
  summary: Object.freeze([]),   // [{ label, value, delta?, spark? }]
  sourceMix: Object.freeze([]), // [{ platformKey, total }]
  releases: Object.freeze([]),  // [{ id, title, releaseType, releaseDate, total, combinedLifetime, combinedGain, lifetimeByPlatform, tracksCoverage, weekly, sources:[platformKey], spark:[numbers], platformTotals:[{platformKey,total,capturedAt,provenance}] }]

  foldedDuplicates: 0,          // Apple "X - Single"/"X - EP" phantom rows folded into "X"
  appleRestatements: Object.freeze([]), // [{ date, platform, lanes, before, after, previousDate }]
});

const EMPTY_RELEASE_DETAIL = Object.freeze({
  id: null,
  discovery: null,                                // capture-extras-read-model DiscoveryVM, or null
  title: '',
  releaseType: null,
  releaseDate: null,
  isrc: null,                                     // spotify Web-API ISRC (display + cross-platform match key)
  artworkUrl: null,
  summary: Object.freeze([]),                     // [{ label, value, delta }]
  chart: Object.freeze({                          // line chart over time, per platform
    xLabels: Object.freeze([]),                    // ISO capture instants
    series: Object.freeze([]),                     // [{ platformKey, points:[numbers] }]
  }),
  table: Object.freeze([]),                        // [{ platformKey, total, week, saves, playlists, shazams, purchases, source }]
  total: Object.freeze({}),                        // rolled-up per-release row { total, week, saves, playlists, shazams, purchases, source }
  history: Object.freeze([]),                      // [{ week, value }] — weekly catalog totals
  historyMayDifferFromHeadline: false,             // history[0].delta ≠ combinedGain.gain (two measurements)
  // demographics/geo are ACCOUNT-scoped (group pages only; null on a single
  // release). signals: this release's latest per base platform. availability:
  // catalog platforms against the static capability matrix.
  demographics: null,
  geo: null,
  signals: Object.freeze([]),
  // Spotify per-release insights: per-song playlists, source-of-streams,
  // engagement. Honest empty for releases with none.
  insights: Object.freeze({
    available: false,
    playlists: Object.freeze([]),
    playlistPeriod: null,
    playlistTotal: null,
    sources: Object.freeze([]),
    engagement: null,
  }),
  // Pandora per-track Source Breakdown (category split + named top sources).
  // Honest empty for releases with none.
  releaseSources: Object.freeze({
    available: false,
    period: null,
    categories: Object.freeze([]),
    topSources: Object.freeze([]),
  }),
  availability: Object.freeze({
    demographics: Object.freeze({ provided: Object.freeze([]), missing: Object.freeze([]) }),
    geoCountry:   Object.freeze({ provided: Object.freeze([]), missing: Object.freeze([]), partial: Object.freeze([]) }),
    geoCity:      Object.freeze({ provided: Object.freeze([]), missing: Object.freeze([]), partial: Object.freeze([]) }),
  }),
});

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;


// One-decimal percent change, IDENTICAL to the trends/dashboard formula. Only
// defined when there are >= 2 points and the first value is > 0; otherwise null.
function _pctChange(currentValue, firstValue) {
  if (!(firstValue > 0)) return null;
  return Math.round(((currentValue - firstValue) / firstValue) * 1000) / 10;
}

// Numeric coercion that preserves a genuine 0 (cf. _reach in the dashboard model:
// presence over truthiness). null/undefined stay null so callers can distinguish
// "no data" from "zero streams".
function _num(value) {
  return value != null ? Number(value) : null;
}

// ── Young-subject guard ─────────────────────────────────────────────────────
// A window-over-window PERCENT claims a comparable prior period existed. When
// the subject's age (release date → its own latest capture, never wall-clock)
// is under this multiple of the window, that claim is false (a days-old
// release showing "+500%"). The guard NULLS THE PERCENT ONLY: abs/current/
// prior/anchorDate are real measured numbers and are never touched.
const YOUNG_SUBJECT_WINDOW_MULTIPLE = 2;

/**
 * _isYoungForWindow(releaseDateStr, anchorDateStr, windowMs) → boolean
 *
 * True only when BOTH dates are known facts and the age between them is
 * positively inside the guarded band. A missing release date or a missing
 * anchor can never assert youth (that would be inventing a fact) — the guard
 * stays silent (false) rather than guess, matching this codebase's typed-null
 * discipline (never coerce an absence into a claim).
 */
function _isYoungForWindow(releaseDateStr, anchorDateStr, windowMs) {
  if (!windowMs || windowMs <= 0) return false; // all-time window: no "too young" concept — the
                                                 // prior anchor IS the earliest capture, by design.
  if (!releaseDateStr || !anchorDateStr) return false;
  const releaseMs = new Date(releaseDateStr).getTime();
  const anchorMs = new Date(anchorDateStr).getTime();
  if (!Number.isFinite(releaseMs) || !Number.isFinite(anchorMs)) return false;
  const ageMs = anchorMs - releaseMs;
  if (!Number.isFinite(ageMs)) return false;
  return ageMs < windowMs * YOUNG_SUBJECT_WINDOW_MULTIPLE;
}

// ── Young in EVIDENCE, not only in age ──────────────────────────────────────
// The percent leans on how much THIS APP HAS OBSERVED: an old song first
// captured last week has as thin a baseline as a new release. So the guard
// also fires unless a real reading exists at or before anchor − 2·window
// (observation covers the whole prior window) and the prior window holds at
// least MIN_PRIOR_WINDOW_CAPTURES instants (the back-reaching reading counts).
// Same `pctReason: 'young'`; `abs` untouched.
const MIN_PRIOR_WINDOW_CAPTURES = 1;

/**
 * _isThinHistoryForWindow(captures, anchorDateStr, windowMs) → boolean
 * `captures` is an array of capture ISO strings or point rows (captured_at;
 * rows with a null `streams` reading are not evidence). Absent captures or an
 * unparseable anchor never assert thinness (the guard stays silent rather than
 * invent a fact); the all-time window (windowMs 0) has no prior window.
 */
function _isThinHistoryForWindow(captures, anchorDateStr, windowMs) {
  if (!windowMs || windowMs <= 0) return false;
  if (!Array.isArray(captures) || !anchorDateStr) return false;
  const anchorMs = new Date(anchorDateStr).getTime();
  if (!Number.isFinite(anchorMs)) return false;
  const priorEnd = anchorMs - windowMs;
  const priorStart = anchorMs - 2 * windowMs;
  let observedBackToStart = false;
  const inPrior = new Set();
  for (const c of captures) {
    let iso = null;
    if (typeof c === 'string') iso = c;
    else if (c && c.captured_at) {
      if (Object.prototype.hasOwnProperty.call(c, 'streams') && _num(c.streams) == null) continue;
      iso = c.captured_at;
    }
    if (!iso) continue;
    const ms = new Date(iso).getTime();
    if (!Number.isFinite(ms)) continue;
    if (ms <= priorStart) observedBackToStart = true;
    if (ms > priorStart && ms <= priorEnd) inPrior.add(ms);
  }
  // Observation reaching back to the prior window's start counts that
  // capture as prior-window evidence too (it bounds the window from below).
  const priorCount = inPrior.size + (observedBackToStart ? 1 : 0);
  return !observedBackToStart || priorCount < MIN_PRIOR_WINDOW_CAPTURES;
}

/**
 * _guardYoungPct(delta, releaseDateStr, anchorDateStr, windowMs, captures?) → delta-shaped object
 *
 * Returns the SAME object when nothing is guarded; otherwise a NEW object (the
 * input is never mutated) with `pct: null, pctReason: 'young'`. `captures`
 * (optional) adds the evidence rule above to the age rule.
 */
function _guardYoungPct(delta, releaseDateStr, anchorDateStr, windowMs, captures) {
  if (!delta || delta.pct == null) return delta;
  const young = _isYoungForWindow(releaseDateStr, anchorDateStr, windowMs)
    || (captures !== undefined && _isThinHistoryForWindow(captures, anchorDateStr, windowMs));
  if (!young) return delta;
  return Object.assign({}, delta, { pct: null, pctReason: 'young' });
}

// ── Metric-key alias map ────────────────────────────────────────────────────
// Keys are folded at READ TIME; DB rows are never rewritten.
//
// numbers-17 U2: every key goes through the shared registry's
// foldStreamingPlatform (presentation/platform-registry.js), the ONE alias
// source: `apple` → `applemusic` (multi-account suffixes too: `apple_2` →
// `applemusic_2`), so Apple is never a second service in a total, table row,
// chart line or source mix.
//
// YouTube (rule 6, critic r1 2026-10-12): `youtube` (video) and `youtubemusic`
// are SEPARATE services, so a release read only under `youtube` stays
// "YouTube" and one read only under `youtubemusic` stays "YouTube Music"
// (Delia Marsh: 6,414 youtubemusic rows, 0 youtube — formerly mislabelled
// "YouTube"). The one fold is a LINEAGE: when a release (and account suffix)
// has a `youtube` lane that ENDS before its `youtubemusic` lane BEGINS, the
// `youtube` readings are the same counter's history and are relabelled
// `youtubemusic`; concurrent lanes stay two services (critic r2). In the data the workbook import
// wrote YouTube Music counts under `youtube` (Elias Thorne: 10 releases, ending
// May 25 2026) and the API continues the SAME per-track counts under
// `youtubemusic` from Jun 1 ("Paper Lanterns" 3,800 → 3,900, "Marlow" 3,200 →
// 3,200), so keeping both would double count them; the normalizer's running
// max stitches the two into one series. Pinned by
// tests/numbers17-u2-critic-r1.test.js.
// Kept as data for older callers; the fold itself is the registry's foldMetricPlatformKeys.
const METRIC_PLATFORM_ALIASES = Object.freeze({ apple: 'applemusic' });

// Apply the fold to a raw DB rows array in-place, returning the same array
// reference. The fold itself (registry alias + the CONDITIONAL YouTube lineage
// relabel) lives in presentation/platform-registry.js foldMetricPlatformKeys —
// the single source discography, stream-lift, the weekly brief, the deck and
// sheets-sync all share.
function _aliasMetricPlatformKeys(rows) {
  return foldMetricPlatformKeys(rows);
}

// The capture instant from which every platform in `points` has a numeric
// reading: the latest of the per-platform first readings. '' when there are no
// readings, so a string comparison against it keeps every capture.
function _allPlatformsEnteredAt(points) {
  const firstByPlatform = new Map();
  for (const p of points) {
    if (_num(p.streams) == null || firstByPlatform.has(p.platform_key)) continue;
    firstByPlatform.set(p.platform_key, p.captured_at);
  }
  let at = '';
  for (const c of firstByPlatform.values()) if (c > at) at = c;
  return at;
}

// The LEGACY pure running-max clamp. No production caller remains (sheets-sync
// and stream-lift moved to the basis-aware normalizer, r1 2026-09-25); kept
// exported for tests that pin the non-Apple clamp. This
// read model uses weeklyStreams.normalizeCumulativeStreams (_normalizeStreams
// below), which clamps every platform the same way EXCEPT Apple, whose
// lifetime counter is split by basis instead of keeping a stale maximum.
// `points` MUST be ASC by captured_at. Null streams ("no reading") pass through
// untouched so they stay distinct from 0; unclamped rows are returned as-is.
function _monotonicizeStreams(points) {
  const maxByPlatform = new Map();
  return points.map((p) => {
    const s = _num(p.streams);
    if (s == null) return p;
    const prev = maxByPlatform.get(p.platform_key);
    const clamped = prev == null ? s : Math.max(prev, s);
    maxByPlatform.set(p.platform_key, clamped);
    return clamped === s ? p : { ...p, streams: clamped };
  });
}

// THE cumulative-streams normalizer this read model applies before any total,
// delta, spark or chart (2026-09-25 optimize-16 w0): the running-max clamp for
// every platform except Apple, which is split into basis segments (see
// presentation/weekly-streams.js normalizeCumulativeStreams).
const _normalizeStreams = weeklyStreams.normalizeCumulativeStreams;

// The artist-wide Apple drop verdicts (weeklyStreams.appleDropVerdicts) over
// every Apple reading of the account's releases, optionally capped at an
// as-of date. Every normalizer call for the account receives the SAME map, so
// a restatement day (Sep 12 2026: 10/11 of Elias's and 84/85 of Delia's Apple
// lanes dropped and stayed down) is one verdict on every surface, including a
// song whose own next reading happened to recover (Elias's 'September').
function _accountAppleVerdicts(db, accountId, asOfDate = null) {
  try {
    const asOf = asOfDate ? ' AND substr(p.captured_at, 1, 10) <= ?' : '';
    const rows = _aliasMetricPlatformKeys(db.prepare(`
      SELECT p.release_id, p.platform_key, p.captured_at, p.streams, p.source, p.payload_json
        FROM release_metric_points p
        JOIN releases r ON r.id = p.release_id
       WHERE r.account_id = ? AND p.streams IS NOT NULL
         AND p.platform_key LIKE '%apple%'${asOf}
       ORDER BY p.release_id, p.captured_at ASC
    `).all(...(asOfDate ? [accountId, asOfDate] : [accountId])));
    return weeklyStreams.appleDropVerdicts(rows);
  } catch (_) {
    return null;
  }
}

// The disclosure for a lane whose latest basis segment began with a lower
// reading than the one before it (Apple restatement / source switch): the
// lifetime figure is the latest reading, and the earlier reading is stated.
// Only a change that went DOWN is disclosed (an upward source switch hides no
// higher reading); null otherwise.
// The disclosure for a lane whose newest reading is an unconfirmed Apple drop
// (weeklyStreams 'pending' verdict): the lifetime shown is the held confirmed
// level, and the lower reading awaiting confirmation is stated. null otherwise.
function _latestUnconfirmedDrop(ps) {
  for (let i = ps.length - 1; i >= 0; i--) {
    if (_num(ps[i] && ps[i].streams) == null) continue;
    const u = ps[i].unconfirmedDrop;
    return u ? { date: weeklyStreams.dayOf(ps[i].captured_at), value: u.value, held: u.held } : null;
  }
  return null;
}

function _latestBasisChange(ps) {
  for (let i = ps.length - 1; i >= 0; i--) {
    const bc = ps[i] && ps[i].basisChange;
    if (bc) {
      if (!(_num(bc.previous) > _num(ps[i].streams))) return null;
      return {
        reason: bc.reason,
        date: weeklyStreams.dayOf(ps[i].captured_at),
        previous: bc.previous,
        previousDate: weeklyStreams.dayOf(bc.previousAt),
      };
    }
  }
  return null;
}

// Given a release's metric points (already ordered captured_at ASC), produce:
//  - perPlatform: Map<platformKey, { latest: <number streams>, point: row }>
//  - captures: sorted unique ISO captured_at instants
//  - totalsByCapture: Map<capturedAt, runningCatalogTotal> where the catalog
//      total at instant T = sum over platforms of that platform's LATEST streams
//      value at or before T (each platform's lifetime total carries forward).
// This is the single aggregation the discography summary, per-release totals,
// weekly deltas, sparks, and the detail history all derive from.
function _aggregateStreams(points) {
  const captures = [];
  const seenCaptures = new Set();
  for (const p of points) {
    if (!seenCaptures.has(p.captured_at)) {
      seenCaptures.add(p.captured_at);
      captures.push(p.captured_at);
    }
  }
  captures.sort(); // ISO-8601 sorts lexicographically == chronologically

  // For each platform, carry forward its most-recent streams value as we walk
  // capture instants forward, so the catalog total reflects every platform's
  // lifetime total even when a given instant only refreshed one platform.
  const platformLatestAt = new Map(); // platformKey -> running streams value
  const totalsByCapture = new Map();
  const pointsByCapture = new Map();
  for (const p of points) {
    if (!pointsByCapture.has(p.captured_at)) pointsByCapture.set(p.captured_at, []);
    pointsByCapture.get(p.captured_at).push(p);
  }
  // A capture instant is "measured" when at least one platform recorded a real
  // (non-null) streams reading there. Instants that only carried prior values
  // forward — or held only null-streams windowed captures — are NOT measured.
  // The weekly history and chart use this to mark carried-forward data honestly
  // instead of presenting it as fresh measurement (the "flat line" symptom).
  const measuredCaptures = new Set();
  for (const cap of captures) {
    let capMeasured = false;
    for (const p of (pointsByCapture.get(cap) || [])) {
      const s = _num(p.streams);
      if (s != null) { platformLatestAt.set(p.platform_key, s); capMeasured = true; }
    }
    if (capMeasured) measuredCaptures.add(cap);
    let total = 0;
    for (const v of platformLatestAt.values()) total += v;
    totalsByCapture.set(cap, total);
  }

  // Final per-platform latest value (== that platform's Total).
  const perPlatform = new Map();
  for (const p of points) {
    perPlatform.set(p.platform_key, p); // points are ASC, so last write wins = latest
  }

  // platformLatestAt holds each platform's last NON-NULL streams reading (the
  // carry-forward above skips null points). Exposed so streams-derived
  // aggregations don't regress to 0 when the literal-latest point is a
  // null-streams capture (e.g. a 7-day-only Amazon session, whose windowed
  // count never enters the cumulative column).
  return { captures, totalsByCapture, perPlatform, platformLatestStreams: platformLatestAt, measuredCaptures };
}

// ── Apple phantom duplicates ────────────────────────────────────────────────
// A capture of Apple's "X - Single" / "X - EP" product page lands as its own
// release row beside the real "X", carrying only Apple presence. It is FOLDED
// at read time into its same-account namesake (the DB is never written). A
// suffixed title with no namesake is a real release and stays.
const PHANTOM_SUFFIX_RE = /\s+-\s+(?:single|ep)\s*$/i;

// The title a phantom duplicates, or null when `title` carries no suffix.
function _phantomBaseTitle(title) {
  const t = String(title || '');
  return PHANTOM_SUFFIX_RE.test(t) ? t.replace(PHANTOM_SUFFIX_RE, '') : null;
}

// Decide which phantom folds into which base: Map<phantomId, baseId>.
//  - rows: release rows in display order (id, title).
//  - notPhantom: ids that may never fold AWAY (group parents, containers, members
//    — folding one would silently shrink an album's membership).
//  - notBase: ids that may never RECEIVE a fold (group parents/containers carry no
//    points of their own; a member namesake is a valid base).
//  - withDataIds: releases holding at least one real streams reading; a namesake
//    with data is preferred, then the first namesake in display order.
function _planPhantomFolds(rows, notPhantom, notBase, withDataIds) {
  const namesakes = new Map(); // normalized title -> [row]
  for (const r of rows) {
    if (notBase.has(r.id) || _phantomBaseTitle(r.title) != null) continue;
    const norm = normalizeReleaseTitle(r.title);
    if (!norm) continue;
    if (!namesakes.has(norm)) namesakes.set(norm, []);
    namesakes.get(norm).push(r);
  }
  const plan = new Map();
  for (const r of rows) {
    const baseTitle = _phantomBaseTitle(r.title);
    if (baseTitle == null || notPhantom.has(r.id)) continue;
    const cands = namesakes.get(normalizeReleaseTitle(baseTitle));
    if (!cands || cands.length === 0) continue;
    const base = cands.find((c) => withDataIds.has(c.id)) || cands[0];
    plan.set(r.id, base.id);
  }
  return plan;
}

// Merge a phantom's points into its base WITHOUT double counting: a platform the
// base already has a real reading for keeps ONLY the base's reading (two readings
// of one platform are never summed or interleaved); a platform the base carries
// only as null-streams presence takes the phantom's real readings; a platform the
// base lacks entirely takes all of the phantom's points (presence included).
// Both inputs are ASC by captured_at; the result is too.
function _mergeFoldedPoints(basePoints, phantomPoints, baseId) {
  const present = new Set();
  const withReading = new Set();
  for (const p of basePoints) {
    present.add(p.platform_key);
    if (_num(p.streams) != null) withReading.add(p.platform_key);
  }
  const extra = [];
  for (const p of phantomPoints) {
    if (withReading.has(p.platform_key)) continue;
    if (present.has(p.platform_key) && _num(p.streams) == null) continue;
    extra.push(baseId != null ? { ...p, release_id: baseId } : p);
  }
  if (extra.length === 0) return basePoints;
  return basePoints.concat(extra).sort((a, b) =>
    (a.captured_at < b.captured_at ? -1 : a.captured_at > b.captured_at ? 1 : 0));
}

// ---------------------------------------------------------------------------
// _buildPlatformTotals(points, opts?) → [{ platformKey, total, capturedAt, provenance, sourceFacts }]
// ---------------------------------------------------------------------------
// Per-platform breakdown for the catalog split bar, with loadReleaseDetail's
// table anchor semantics: each platform's last NON-NULL streams reading (its
// `capturedAt` and `source` as provenance). `points` MUST be monotonicized.
// A platform with no reading is absent, never a 0 placeholder. Sorted by total
// DESC, platformKey tie-break. sourceFacts are the anchor reading's facts
// (opts.peerLabel names the Mac that read it).
function _buildPlatformTotals(points, opts = {}) {
  if (!points || points.length === 0) return [];
  const byPlatform = new Map(); // platformKey -> ASC points
  for (const p of points) {
    if (!byPlatform.has(p.platform_key)) byPlatform.set(p.platform_key, []);
    byPlatform.get(p.platform_key).push(p);
  }
  const out = [];
  for (const [platformKey, ps] of byPlatform.entries()) {
    // ps is already ASC (points arrives ASC by captured_at from the caller's
    // query); walk backward for the last NON-NULL streams reading.
    let anchor = null;
    for (let i = ps.length - 1; i >= 0; i--) {
      if (_num(ps[i].streams) != null) { anchor = ps[i]; break; }
    }
    if (!anchor) continue; // platform has only null-streams captures — no honest total to report
    const basisChange = _latestBasisChange(ps);
    out.push({
      platformKey,
      total: _num(anchor.streams),
      capturedAt: anchor.captured_at,
      provenance: legacySourceWord(anchor) || null,
      sourceFacts: sourceFactsForReading(anchor, { peerLabel: opts.peerLabel }),
      // Apple restatement disclosure: the total is the latest reading; this
      // names the earlier, higher reading it replaced. Absent otherwise.
      ...(basisChange ? { basisChange } : {}),
      ...(_latestUnconfirmedDrop(ps) ? { unconfirmedDrop: _latestUnconfirmedDrop(ps) } : {}),
    });
  }
  out.sort((a, b) => b.total - a.total || (a.platformKey < b.platformKey ? -1 : 1));
  return out;
}

// ── Streams per subject (numbers-17 U2, owner ruling 2026-10-12) ────────────
// Every release, album and the catalog carries the SAME explicit shape, built
// from presentation/weekly-streams.js (THE definition):
//   combinedLifetime  — all-services cumulative total (weekly.lifetimeTotal):
//                       { value, services, platforms, coverage:{n,of},
//                         dataThroughFrom, dataThroughTo,
//                         dataThroughByPlatform:[{platform,label,dataThrough,lifetimeFrom}],
//                         tracks:{withReading,total} } | null
//   combinedGain      — the HEADLINE gain (weekly.combined): Σ each platform's
//                       gain over its OWN window, with coverage, spanRange,
//                       includedPlatforms, excludedPlatforms (named, with the
//                       reason), tracks and the per-platform breakdown; plus
//                       `pctReason` ('young' when the percent is guarded).
//                       Spotify's own 7-day figure is never in it.
//   lifetimeByPlatform — [{ platform, label, lifetime, dataThrough,
//                       lifetimeFrom, gain, spanDays, spanMinDays, spanMaxDays,
//                       perWeek, fromDate, toDate, hasPrior, included,
//                       excludedReason, noGainReason, stale, tracks,
//                       spotifyOwn7d, sourceFacts }] — `gain` is the platform's share of
//                       combinedGain (null when it is excluded), so the
//                       non-null gains always add up to combinedGain.gain.
//   tracksCoverage    — { n, of }: tracks with a lifetime reading / tracks.
// Each platform's window ends on ITS OWN newest reading — there is no
// artist-wide window end any more (the old _artistNewestCaptureDay window
// differenced a lagging platform against the wrong week).
const DAY_MS = 24 * 60 * 60 * 1000;

function _windowDaysFromMs(windowMs) {
  if (windowMs === 0) return 0;
  return Math.max(1, Math.round((windowMs == null ? WEEK_MS : windowMs) / DAY_MS));
}

function _dayNumber(day) {
  const ms = Date.parse(`${day}T00:00:00Z`);
  return Number.isFinite(ms) ? Math.round(ms / DAY_MS) : null;
}

// All-time window (export windowDays 0): each lane's gain since its FIRST
// same-basis reading, combined with the same combiner as the weekly figure.
// The lifetime parts are the 7-day call's (lifetime does not depend on the
// window). Markers (joined/basisChanged/…) are week concepts and are empty.
function _allTimeWeekly(lanes, owners) {
  const base = weeklyStreams.weeklyStreamsChange(lanes, { windowDays: 7, owners });
  if (!base.perPlatform.length) return { ...base, windowDays: 0 };
  const byPk = new Map();
  for (const lane of lanes) {
    const rs = lane && Array.isArray(lane.readings) ? lane.readings : [];
    if (!rs.length) continue;
    const pk = lane.platform;
    if (!byPk.has(pk)) byPk.set(pk, []);
    const latest = rs[rs.length - 1];
    const idx = latest.pending ? -1 : rs.findIndex((r) => r.seg === latest.seg);
    const first = idx >= 0 && idx < rs.length - 1 ? rs[idx] : null;
    const span = first ? _dayNumber(latest.day) - _dayNumber(first.day) : null;
    byPk.get(pk).push(first && span > 0
      ? { owner: lane.owner, latestDay: latest.day, latest: latest.value, priorDay: first.day, prior: first.value, gain: latest.value - first.value, spanDays: span }
      : { owner: lane.owner, latestDay: latest.day, latest: latest.value, priorDay: null, prior: null, gain: null, spanDays: null });
  }
  const perPlatform = base.perPlatform.map((p) => {
    const rows = byPk.get(p.platform) || [];
    const measured = rows.filter((r) => r.gain != null);
    // D14: a service that rounds its counts has no gain over any span here
    // either (weekly-streams applies the same rule at the source).
    const rounded = isRoundedService(p.platform);
    if (!measured.length || rounded) {
      return { ...p, stale: false, gain: null, priorLifetime: null, pct: null, fromDate: null, toDate: null,
        rangeDays: null, spanDays: null, spanMinDays: null, spanMaxDays: null, perWeek: null,
        noGainReason: rounded && measured.length ? 'rounded-counts' : 'first-reading', spotifyOwn7d: null, lanes: rows,
        tracks: { ...p.tracks, measured: rounded ? measured.length : 0 } };
    }
    let gain = 0; let prior = 0; let rate = 0; let min = null; let max = null; let from = null; let to = null;
    for (const r of measured) {
      gain += r.gain; prior += r.prior; rate += (r.gain * 7) / r.spanDays;
      min = min == null ? r.spanDays : Math.min(min, r.spanDays);
      max = max == null ? r.spanDays : Math.max(max, r.spanDays);
      if (!from || r.priorDay < from) from = r.priorDay;
      if (!to || r.latestDay > to) to = r.latestDay;
    }
    return {
      ...p, stale: false, gain, priorLifetime: prior,
      pct: prior > 0 ? Math.round((gain / prior) * 1000) / 10 : null,
      fromDate: from, toDate: to, rangeDays: _dayNumber(to) - _dayNumber(from),
      spanDays: min === max ? min : null, spanMinDays: min, spanMaxDays: max,
      perWeek: Math.round(rate * 10) / 10, noGainReason: null, spotifyOwn7d: null,
      lanes: rows, tracks: { ...p.tracks, measured: measured.length },
    };
  });
  const combined = { ...weeklyStreams.combineWeekly(perPlatform, base.lifetimeTotal, 7), everySpanIsWindow: false };
  return {
    ...base, windowDays: 0, combined, perPlatform, notCaptured: [],
    joined: [], basisChanged: [], unconfirmed: [], priorTooOld: [], allTime: true,
  };
}

// The per-platform rows a surface prints beside the combined figures. Order =
// weekly.perPlatform (largest lifetime first).
function _lifetimeByPlatform(weekly) {
  const breakdown = new Map(((weekly && weekly.combined && weekly.combined.breakdown) || []).map((b) => [b.platform, b]));
  return ((weekly && weekly.perPlatform) || []).map((p) => {
    const b = breakdown.get(p.platform) || null;
    const included = !!(b && b.included);
    return {
      platform: p.platform,
      label: p.label,
      lifetime: p.lifetime,
      dataThrough: p.dataThrough,
      lifetimeFrom: p.lifetimeFrom != null ? p.lifetimeFrom : null,
      gain: included ? p.gain : null,
      spanDays: included ? p.spanDays : null,
      spanMinDays: included ? p.spanMinDays : null,
      spanMaxDays: included ? p.spanMaxDays : null,
      perWeek: included ? p.perWeek : null,
      fromDate: included ? p.fromDate : null,
      toDate: included ? p.toDate : null,
      // A prior same-basis reading exists in this platform's own window (a
      // stale platform can have one and still be left out of the combined).
      hasPrior: p.gain != null,
      included,
      excludedReason: b && !b.included ? b.excludedReason : null,
      noGainReason: p.noGainReason || null,
      stale: !!p.stale,
      tracks: p.tracks || null,
      // Spotify only, CROSS-CHECK ONLY ("Spotify's own 7-day figure").
      spotifyOwn7d: p.spotifyOwn7d || null,
      // B9: the facts of the newest reading behind this service's row (how,
      // when and by which Mac it was read); null when the row has none.
      sourceFacts: p.sourceFacts || null,
    };
  });
}

// The "Fastest" summary card's label, worded from the winner's OWN
// combinedGain (rule 4): "this week" only when every included span is exactly
// 7 days on the 7-day window; otherwise the true span range ("over 7–15
// days"), "all time" on the all-time window, and a plain "Fastest gainer"
// when nothing was measured. The card's stable identity is `key: 'fastest'`.
function _fastestLabel(gain, windowDays) {
  if (windowDays === 0) return 'Fastest gainer · all time';
  const g = gain || null;
  if (!g || g.gain == null || !g.spanRange) return 'Fastest gainer';
  if (windowDays === 7 && g.everySpanIsWindow) return 'Fastest this week';
  const { min, max } = g.spanRange;
  return min === max ? `Fastest gainer · over ${min} days` : `Fastest gainer · over ${min}\u2013${max} days`;
}

/**
 * _subjectStreams(lanes, opts) → { weekly, combinedGain, combinedLifetime,
 *   lifetimeByPlatform, tracksCoverage, trackingStarted }
 * opts: { windowMs, owners (ids or count), releaseDate, anchorAt, captures }.
 * The young guard nulls combinedGain.pct only (pctReason 'young').
 */
function _subjectStreams(lanes, opts) {
  const o = opts || {};
  const windowDays = _windowDaysFromMs(o.windowMs);
  const weekly = windowDays === 0
    ? _allTimeWeekly(lanes, o.owners)
    : weeklyStreams.weeklyStreamsChange(lanes, { windowDays, owners: o.owners });
  const guarded = _guardYoungPct(weekly.combined, o.releaseDate || null, o.anchorAt || null, o.windowMs == null ? WEEK_MS : o.windowMs, o.captures);
  const combinedGain = { ...guarded, pctReason: guarded.pctReason || null };
  const lt = weekly.lifetimeTotal || null;
  const ownersTotal = Array.isArray(o.owners) ? new Set(o.owners.map(String)).size
    : (Number.isInteger(o.owners) ? o.owners : (lt && lt.tracks ? lt.tracks.total : 0));
  const trackingStarted = (weekly.joined || []).map((j) => ({
    platform: j.platform, date: j.at || j.date, baseline: j.baseline,
    ...(j.owner != null ? { releaseId: j.owner } : {}),
  }));
  return {
    weekly,
    combinedGain,
    combinedLifetime: lt,
    lifetimeByPlatform: _lifetimeByPlatform(weekly),
    tracksCoverage: { n: lt && lt.tracks ? lt.tracks.withReading : 0, of: ownersTotal },
    trackingStarted,
  };
}

// 1.9 Plan D Today Task 7: the catalog spark over COUNTED services only, for
// the Today hero's weekly bars. The same construction as the catalog spark
// (weeklyStreams.measuredGainSpark over the same instants, so the same dates
// and point shape) but only lanes whose service is not rounded
// (isRoundedService, the test the headline's counted gain uses), so bars and
// headline count the same services. It ends on the counted level: the card's
// total less each rounded lane's newest reading. A day on which no counted
// lane was read is null (a gap, never 0). [] when the catalog spark itself is
// unknown. `leftOut` names each rounded service read, by label, in the order
// first met. Pure: no query.
function _countedGainSpark(lanes, instants, endTotal, sparkKnown) {
  const counted = [];
  const leftOut = [];
  let roundedLevel = 0;
  for (const lane of (lanes || [])) {
    const rs = lane && lane.readings ? lane.readings : [];
    if (!rs.length) continue;
    if (isRoundedService(lane.platform)) {
      const label = streamingPlatformLabel(lane.platform) || String(lane.platform);
      if (!leftOut.includes(label)) leftOut.push(label);
      roundedLevel += rs[rs.length - 1].value;
    } else {
      counted.push(lane);
    }
  }
  if (!sparkKnown) return { values: [], leftOut };
  const end = endTotal == null ? null : endTotal - roundedLevel;
  const g = weeklyStreams.measuredGainSpark(counted, instants, end);
  const readDays = new Set();
  for (const lane of counted) for (const r of lane.readings) readDays.add(r.day);
  const values = g.values.map((v, i) => (readDays.has(g.dates[i]) ? v : null));
  return { values, leftOut };
}

// Forward-fill union combiner — THE rollup primitive for multi-series sums
// (catalog spark, album/EP group rollups). Over the sorted UNION of capture
// instants, each series contributes its last known total, never a 0 dip. A
// series contributes NOTHING before its own first capture (null cursor, never
// a leading 0 — absent ≠ zero); an instant no series has reached yet is null.
function _combineSeries(seriesList) {
  const unionSet = new Set();
  for (const s of seriesList) for (const c of s.captures) unionSet.add(c);
  const captures = Array.from(unionSet).sort();
  const totalsByCapture = new Map();
  const cursors = seriesList.map(() => ({ i: -1, last: null }));
  for (const cap of captures) {
    let sum = null;
    for (let k = 0; k < seriesList.length; k++) {
      const s = seriesList[k];
      const cur = cursors[k];
      while (cur.i + 1 < s.captures.length && s.captures[cur.i + 1] <= cap) {
        cur.i += 1;
        const v = s.totalsByCapture.get(s.captures[cur.i]);
        if (v != null) cur.last = v;
      }
      if (cur.last != null) sum = (sum == null ? 0 : sum) + cur.last;
    }
    totalsByCapture.set(cap, sum);
  }
  return { captures, totalsByCapture };
}

// Manual-group detection (see write-models/release-groups.js): a release row is
// a group parent iff its payload carries grouping:'manual'. Membership rows live
// in release_tracks with payload_json.member_release_id pointing at the member.
function _isManualGroupPayload(payloadJson) {
  return _parsePayload(payloadJson).grouping === 'manual';
}

// ---------------------------------------------------------------------------
// _buildAlbumName(releaseTitle, metricPoints)
// ---------------------------------------------------------------------------
// Derives the album/EP name a release belongs to from its metric-point payloads,
// using the most-frequently-seen non-self-titled album signal across all platforms.
//
// Evidence sources (checked in order, first non-null signal wins):
//   1. payload_json.album        — YouTube Music / SoundCloud metadata
//   2. payload_json.pandora_release_title — Pandora Year CSV grouping
//
// Self-titled entries (album == track title, case-insensitively) are excluded
// because they indicate a single release on a platform that mirrors the track
// title as the album name — not a meaningful EP/album membership.
//
// When a Pandora value is a JSON array (track appears under multiple Release
// Title groupings, e.g. ["The Daydreamer","Marlow"]), each element is counted;
// the most frequent non-self-titled name wins.
//
// Returns null when no non-self-titled album evidence exists (honest: the caller
// omits the sub-label rather than fabricate one).
function _buildAlbumName(releaseTitle, metricPoints) {
  if (!metricPoints || metricPoints.length === 0) return null;
  const normTitle = typeof releaseTitle === 'string' ? releaseTitle.toLowerCase().trim() : '';
  const freq = new Map(); // albumName -> count
  for (const p of metricPoints) {
    const payload = _parsePayload(p.payload_json);
    // Source 1: payload_json.album (YouTube Music, SoundCloud scrapers)
    if (payload.album && typeof payload.album === 'string') {
      const name = payload.album.trim();
      if (name && name.toLowerCase() !== normTitle) {
        freq.set(name, (freq.get(name) || 0) + 1);
      }
    }
    // Source 2: payload_json.pandora_release_title (Pandora Year CSV)
    // May be a plain string or a JSON array (if the same track appeared under
    // multiple Pandora Release Title groupings — e.g. ["The Daydreamer","Marlow"]).
    if (payload.pandora_release_title != null) {
      const raw = payload.pandora_release_title;
      const names = Array.isArray(raw) ? raw : [raw];
      for (const name of names) {
        if (typeof name === 'string') {
          const trimmed = name.trim();
          if (trimmed && trimmed.toLowerCase() !== normTitle) {
            freq.set(trimmed, (freq.get(trimmed) || 0) + 1);
          }
        }
      }
    }
  }
  if (freq.size === 0) return null;
  // Pick the most-frequent name; tie-break alphabetically for determinism.
  let best = null;
  let bestCount = 0;
  for (const [name, count] of freq.entries()) {
    if (count > bestCount || (count === bestCount && best != null && name < best)) {
      best = name;
      bestCount = count;
    }
  }
  return best || null;
}

// Resolve ordered member ids for a set of group-parent release ids. Returns
// Map<parentId, [memberReleaseId…]> in track_number order. Rows without a
// member_release_id payload (e.g. future auto-populated EP tracks) are ignored
// — they describe tracks, not manual membership.
function _memberIdsByParent(db, parentIds) {
  const byParent = new Map();
  if (!parentIds.length) return byParent;
  const placeholders = parentIds.map(() => '?').join(',');
  const rows = db.prepare(`
    SELECT release_id,
           json_extract(payload_json, '$.member_release_id') AS member_id
      FROM release_tracks
     WHERE release_id IN (${placeholders})
     ORDER BY release_id, track_number ASC, rowid ASC
  `).all(...parentIds);
  for (const row of rows) {
    if (!row.member_id) continue;
    if (!byParent.has(row.release_id)) byParent.set(row.release_id, []);
    byParent.get(row.release_id).push(String(row.member_id));
  }
  return byParent;
}

// The phantom ids loadDiscography folds onto `release` (same plan, same inputs),
// so the detail page matches the catalog card. [] on the common path.
function _foldedPhantomIdsFor(db, accountId, release) {
  const norm = normalizeReleaseTitle(release.title);
  if (!norm) return [];
  const rows = db.prepare(`
    SELECT id, title, canonical_key, payload_json
      FROM releases
     WHERE account_id = ?
     ORDER BY (release_date IS NULL) ASC, release_date DESC, title COLLATE NOCASE ASC
  `).all(accountId);
  const suspects = rows.filter((r) => {
    const bt = _phantomBaseTitle(r.title);
    return bt != null && normalizeReleaseTitle(bt) === norm;
  });
  if (suspects.length === 0) return [];
  const parentIds = rows.filter((r) => _isManualGroupPayload(r.payload_json)).map((r) => r.id);
  const containerIds = rows
    .filter((r) => typeof r.canonical_key === 'string' && r.canonical_key.startsWith('group:') && !parentIds.includes(r.id))
    .map((r) => r.id);
  const memberIds = [];
  for (const ms of _memberIdsByParent(db, parentIds).values()) memberIds.push(...ms);
  const ids = rows.map((r) => r.id);
  const withData = new Set(db.prepare(`
    SELECT DISTINCT release_id FROM release_metric_points
     WHERE release_id IN (${ids.map(() => '?').join(',')}) AND streams IS NOT NULL
  `).all(...ids).map((r) => r.release_id));
  const plan = _planPhantomFolds(
    rows,
    new Set([...parentIds, ...containerIds, ...memberIds]),
    new Set([...parentIds, ...containerIds]),
    withData,
  );
  return suspects.map((r) => r.id).filter((id) => plan.get(id) === release.id);
}

/**
 * loadDiscography(accountId, opts?) → { summary, sourceMix, releases }
 *
 * Releases for the account ordered by release_date DESC (NULL dates last, then by
 * title for a stable order). STREAMING IS ARTIST-LEVEL — opts.personaId is
 * intentionally ignored. Returns a frozen EMPTY spread when the DB is
 * unavailable or the account is missing/archived.
 *
 * opts.asOfDate ('YYYY-MM-DD'): when set, caps release_metric_points to those
 * captured on or before that date so the weekly report reflects that week's
 * catalog snapshot, not today's. Default null = current behavior (no cap).
 */
function loadDiscography(accountId, opts) {
  const db = tryDb();
  if (!db) return { ...EMPTY_DISCOGRAPHY };

  const account = db.prepare(
    'SELECT id, name FROM accounts WHERE id = ? AND archived_at IS NULL'
  ).get(accountId);
  if (!account) return { ...EMPTY_DISCOGRAPHY };

  // asOfDate caps metric points so the report reflects that week's data.
  const asOfDate = (opts && typeof opts.asOfDate === 'string' && opts.asOfDate) ? opts.asOfDate : null;
  // Export window filter: delta window in days (7 default = the historical
  // weekly delta; 0 = all-time). The validator bounds it to 0..365 integers.
  const windowDays = (opts && Number.isInteger(opts.windowDays) && opts.windowDays >= 0)
    ? opts.windowDays
    : 7;
  // summaryOnly: when true, skip assembling the full publicReleases list and
  // sourceMix so callers that only need the 4 summary cards pay only the minimal
  // metric-point aggregation cost (no per-release toPublic conversions, no group
  // rollup logic). The summary array is IDENTICAL to the full-load path.
  const summaryOnly = !!(opts && opts.summaryOnly);
  const windowMs = windowDays === 0 ? 0 : windowDays * 24 * 60 * 60 * 1000;

  let releaseRows = db.prepare(`
    SELECT id, title, canonical_key, release_type, release_date, payload_json
      FROM releases
     WHERE account_id = ?
     ORDER BY (release_date IS NULL) ASC, release_date DESC, title COLLATE NOCASE ASC
  `).all(accountId);

  if (releaseRows.length === 0) {
    // Honest empty: no releases for this artist. summary still reports a zeroed
    // catalog so the renderer can show "0 releases" truthfully rather than a
    // blank screen, but carries no fabricated deltas/sparks.
    return {
      summary: [
        { key: 'catalog', label: 'Catalog streams', value: 0, delta: null, spark: [], countedGainSpark: [], countedGainSparkLeftOut: [] },
        { key: 'releases', label: 'Releases', value: 0, spark: [] },
        { key: 'top', label: 'Top release', value: null, releaseId: null, spark: [] },
        { key: 'fastest', label: 'Fastest gainer', value: null, releaseId: null, spark: [] },
      ],
      sourceMix: [],
      releases: [],
      foldedDuplicates: 0,
      appleRestatements: [],
    };
  }

  // B9: the device label this Mac holds for each Mac that read a figure.
  const peerLabel = peerLabels(db);

  // Manual album/EP groups: parents are payload-tagged rows; members resolve
  // via release_tracks. Parents have NO metric points of their own, so the
  // per-release loop below naturally treats them as zero-rows — the catalog
  // accumulators (totals, source mix, spark, top/fastest) are computed over
  // REAL releases only and can never double-count a grouped member.
  const groupParentIds = new Set(
    releaseRows.filter(r => _isManualGroupPayload(r.payload_json)).map(r => r.id)
  );
  // 'group:'-keyed rows that are NOT recognized parents (e.g. a legacy container
  // that lost its payload tag) hold no points and would render as a duplicate
  // of the same-titled song. Keep them out of the flat list and every count.
  const groupContainerIds = new Set(
    releaseRows
      .filter(r => typeof r.canonical_key === 'string' && r.canonical_key.startsWith('group:') && !groupParentIds.has(r.id))
      .map(r => r.id)
  );
  const membersByParent = _memberIdsByParent(db, Array.from(groupParentIds));
  const memberToParent = new Map();
  for (const [parentId, memberIds] of membersByParent.entries()) {
    for (const mid of memberIds) memberToParent.set(mid, parentId);
  }

  // Pull every metric point for the account's releases in one query, ordered so
  // each release's points are contiguous and ASC by captured_at.
  // With asOfDate, points captured after that date are excluded.
  const ids = releaseRows.map(r => r.id);
  const placeholders = ids.map(() => '?').join(',');
  // captured_at is a full ISO timestamp ('YYYY-MM-DDThh:mm:ss…Z') and asOfDate is
  // a bare 'YYYY-MM-DD'. Compare only the date portion so a point captured ON the
  // as-of Sunday (the last day of the selected week) is INCLUDED, not excluded by
  // a lexicographic 'T…' > date comparison.
  const asOfClause = asOfDate ? ' AND substr(captured_at, 1, 10) <= ?' : '';
  const asOfParams = asOfDate ? [asOfDate] : [];
  const pointRows = _aliasMetricPlatformKeys(db.prepare(`
    SELECT release_id, platform_key, captured_at, streams, source, payload_json
      FROM release_metric_points
     WHERE release_id IN (${placeholders})${asOfClause}
     ORDER BY release_id, captured_at ASC
  `).all(...ids, ...asOfParams));

  // As-of views: a release that has a stream reading ONLY after the as-of date
  // had counted nothing yet (total 0); one that was never read at all stays
  // null ("no reading"). Unfiltered by the as-of cap.
  const everReadIds = new Set();
  if (asOfDate && ids.length) {
    for (const r of db.prepare(`SELECT DISTINCT release_id FROM release_metric_points WHERE release_id IN (${placeholders}) AND streams IS NOT NULL`).all(...ids)) everReadIds.add(r.release_id);
  }
  const _asOfEmptyTotal = (relIds) => (asOfDate && relIds.some((i) => everReadIds.has(i)) ? 0 : null);

  const appleVerdicts = weeklyStreams.appleDropVerdicts(pointRows);
  const pointsByRelease = new Map();
  for (const id of ids) pointsByRelease.set(id, []);
  for (const row of pointRows) pointsByRelease.get(row.release_id).push(row);

  // Fold Apple "X - Single" / "X - EP" phantoms into their namesake before ANY
  // count or total is taken. See _planPhantomFolds.
  const groupMemberIds = new Set(memberToParent.keys());
  const foldPlan = _planPhantomFolds(
    releaseRows,
    new Set([...groupParentIds, ...groupContainerIds, ...groupMemberIds]),
    new Set([...groupParentIds, ...groupContainerIds]),
    new Set(ids.filter((id) => pointsByRelease.get(id).some((p) => _num(p.streams) != null))),
  );
  for (const [phantomId, baseId] of foldPlan.entries()) {
    pointsByRelease.set(baseId,
      _mergeFoldedPoints(pointsByRelease.get(baseId) || [], pointsByRelease.get(phantomId) || [], baseId));
    pointsByRelease.delete(phantomId);
  }
  if (foldPlan.size) releaseRows = releaseRows.filter((r) => !foldPlan.has(r.id));
  const foldedDuplicates = foldPlan.size;

  // ── Orphan husks ── hidden at READ TIME (nothing is deleted). A TOP-LEVEL
  // release with no usable streams point is a husk ONLY when another release in
  // this account shares its normalized title AND carries data. A genuinely new
  // release with no populated namesake keeps its honest empty state.
  const _hasStreamData = (relId) =>
    (pointsByRelease.get(relId) || []).some((p) => _num(p.streams) != null);
  const _isPandoraTrackHusk = (rel) =>
    typeof rel.canonical_key === 'string' && rel.canonical_key.startsWith('pandora-track:');
  const populatedNormTitles = new Set();
  // Titles with a populated NON-husk release. A POPULATED pandora-track husk is
  // hidden when such a namesake exists (it is the same release, re-minted as a
  // 'title:' row). Safe ONLY for pandora-track husks: within Pandora the shaper
  // guarantees same title == same release.
  const populatedNonHuskNormTitles = new Set();
  for (const rel of releaseRows) {
    if (!_hasStreamData(rel.id)) continue;
    const norm = normalizeReleaseTitle(rel.title);
    populatedNormTitles.add(norm);
    if (!_isPandoraTrackHusk(rel)) populatedNonHuskNormTitles.add(norm);
  }
  const huskIds = new Set();
  for (const rel of releaseRows) {
    // Containers are excluded separately; classifying one as a husk too would
    // subtract it from the release count twice.
    if (groupParentIds.has(rel.id) || memberToParent.has(rel.id) || groupContainerIds.has(rel.id)) continue;
    const norm = normalizeReleaseTitle(rel.title);
    if (_hasStreamData(rel.id)) {
      // A populated pandora-track husk is hidden only when a populated NON-husk
      // namesake exists (the canonical 'title:' row absorbs it). A populated
      // non-husk release is never hidden.
      if (_isPandoraTrackHusk(rel) && populatedNonHuskNormTitles.has(norm)) huskIds.add(rel.id);
      continue;
    }
    if (populatedNormTitles.has(norm)) huskIds.add(rel.id);
  }

  const releases = [];
  const sourceMixTotals = new Map();   // platformKey -> latest streams summed across releases
  let catalogTotal = 0;
  // Catalog spark: per-release capture instants rarely align, so each release's
  // series is kept and forward-filled over the union (_combineSeries); a naive
  // per-instant sum would sawtooth.
  const releaseSeriesForSpark = []; // [{ captures:[...sorted], totalsByCapture:Map }]
  // Per-release aggregated series, kept by id so group rollups can re-combine
  // member series after the loop (forward-fill union, never a naive sum).
  const seriesByReleaseId = new Map();
  // Per-release platformTotals, so group rollups sum members' own totals (same
  // concatenation hazard as above).
  const platformTotalsByReleaseId = new Map();
  // Per-release {artworkUrl, releaseDate}, so an artless group parent can
  // inherit a member's artwork (_pickGroupArtwork).
  const artworkMetaByReleaseId = new Map();
  // Per-release weekly lanes (one per platform), so album and catalog weekly
  // figures pool the SAME lanes under ONE window instead of re-deriving.
  const lanesByReleaseId = new Map();
  // Per-release "every platform has entered" instant (group spark guard).
  const enteredAtByReleaseId = new Map();
  // Releases whose lanes enter the catalog figures ("N of M tracks").
  const countedReleaseIds = [];
  // Normalized Apple readings that restated a lifetime count (counted
  // releases only), for the catalog-level `appleRestatements` disclosure.
  const restatedPoints = [];

  for (const rel of releaseRows) {
    // Hidden husks must not inflate any catalog total, mix, spark or badge.
    if (huskIds.has(rel.id)) continue;
    // An untagged 'group:' container is not a song. (Recognized parents are
    // handled by the rollup path and are NOT in groupContainerIds.)
    if (groupContainerIds.has(rel.id)) continue;
    // Normalize before any totals/deltas: the running-max clamp (a bad latest
    // capture can't produce an impossible negative weekly change), and for
    // Apple the basis split (a restated lifetime is the latest reading).
    const points = _normalizeStreams(pointsByRelease.get(rel.id) || [], { appleVerdicts });
    const { captures, totalsByCapture, perPlatform, platformLatestStreams } = _aggregateStreams(points);

    const latestCap = captures.length ? captures[captures.length - 1] : null;
    // The one streams definition: each platform's own window, combined across
    // services with its breakdown; the young-subject guard on the percent only.
    const relLanes = weeklyStreams.lanesFromPoints(points, rel.id, { peerLabel });
    const st = _subjectStreams(relLanes, {
      windowMs, owners: [rel.id], releaseDate: rel.release_date, anchorAt: latestCap, captures: points,
    });
    // Lifetime = the registry-folded combined lifetime (apple ≡ applemusic is
    // counted once even if both keys were ever stored). A release with NO
    // lifetime reading at all is `total: null` ("no reading"), never 0
    // streams (critic r2); tracksCoverage {n:0, of:1} says the same. The one
    // exception is an as-of view dated before the release's first reading
    // (F-U2): it existed then and had counted nothing yet, so the total is 0.
    const total = st.combinedLifetime ? st.combinedLifetime.value : _asOfEmptyTotal([rel.id]);
    lanesByReleaseId.set(rel.id, relLanes);
    if (!groupParentIds.has(rel.id)) countedReleaseIds.push(rel.id);
    enteredAtByReleaseId.set(rel.id, _allPlatformsEnteredAt(points));
    for (const p of points) if (p.basisChange && p.basisChange.reason === 'restated') restatedPoints.push(p);

    // Per-platform sources present for this release (stable, sorted).
    const sources = Array.from(perPlatform.keys()).sort();
    // platformKey → source ('imported'|'api'|'manual'|'passive'|null), for the
    // list view's provenance badges.
    const latestSources = Object.fromEntries(
      Array.from(perPlatform.entries()).map(([pk, point]) => [pk, legacySourceWord(point) || null])
    );

    // Per-release spark: the release total at each capture, starting once every
    // platform it reports on has entered. Before that, a platform's FIRST
    // reading is a cliff (a service joining the capture set), not growth.
    const spark = captures
      .filter((c) => c >= _allPlatformsEnteredAt(points))
      .map(c => totalsByCapture.get(c) || 0);

    const platformTotals = _buildPlatformTotals(points, { peerLabel });

    if (total != null) catalogTotal += total;

    // Fold per-platform latest values into the catalog source mix. Uses the
    // carried-forward last NON-NULL reading so a trailing null-streams capture
    // (7-day-only session) can't zero a platform's share of the mix.
    for (const platformKey of perPlatform.keys()) {
      const s = platformLatestStreams.get(platformKey) || 0;
      sourceMixTotals.set(platformKey, (sourceMixTotals.get(platformKey) || 0) + s);
    }

    // Retain this release's series for the forward-filled catalog spark below.
    if (captures.length) releaseSeriesForSpark.push({ captures, totalsByCapture });
    seriesByReleaseId.set(rel.id, { captures, totalsByCapture });
    platformTotalsByReleaseId.set(rel.id, platformTotals);

    // albumName: derived from platform metadata (YouTube album field, Pandora
    // Release Title) — the album/EP this track belongs to when it is NOT a
    // standalone single. null when no non-self-titled album evidence exists so
    // callers can omit the sub-label honestly rather than fabricate one.
    const albumName = _buildAlbumName(rel.title, points);

    const release = {
      id: rel.id,
      title: rel.title,
      releaseType: rel.release_type || null,
      releaseDate: rel.release_date || null,
      artworkUrl: _artworkUrl(rel.payload_json),
      // Lifetime (cumulative) streams across services = combinedLifetime.value.
      total,
      // numbers-17 U2: the explicit combined fields (see _subjectStreams).
      combinedLifetime: st.combinedLifetime,
      combinedGain: st.combinedGain,
      lifetimeByPlatform: st.lifetimeByPlatform,
      tracksCoverage: st.tracksCoverage,
      // [{platform, date, baseline}] whose tracking began inside the window.
      trackingStarted: st.trackingStarted,
      // The full weeklyStreamsChange result (perPlatform, joined, …).
      weekly: st.weekly,
      sources,
      latestSources,               // {platformKey: source} for provenance badges
      spark,
      albumName,                   // string|null: EP/album this track belongs to
      platformTotals,              // [{platformKey, total, capturedAt, provenance}]
    };
    releases.push(release);
    artworkMetaByReleaseId.set(rel.id, { artworkUrl: release.artworkUrl, releaseDate: release.releaseDate });
  }

  // Catalog spark over the union of all capture instants, built from each
  // lane's (release × platform) LIKE-FOR-LIKE gains and ending on the catalog
  // total (weeklyStreams.measuredGainSpark). r1 2026-09-25 optimize-16: the
  // forward-filled SUM of release totals stepped UP whenever a series entered
  // (Delia: +142,000 when YouTube Music was first captured Jun 2, +271,659
  // and +285,355 as 81 YouTube Music tracks and 85 Apple lanes joined) and
  // DOWN at Apple's Sep 12 restatement (−21,334), none of it streams. Joins
  // and basis breaks are markers (sparkMarkers) instead.
  const catalogCombined = _combineSeries(releaseSeriesForSpark);
  const catalogGainSpark = weeklyStreams.measuredGainSpark(
    [].concat(...Array.from(lanesByReleaseId.values())),
    catalogCombined.captures,
    catalogTotal,
  );
  // w0i (r1 verifier): absent is never zero. With no catalog total the spark
  // has no level to end on, so every point is null and there is NO spark —
  // it used to coerce each null to 0 and draw a flat line at zero streams.
  const catalogSparkKnown = catalogGainSpark.values.length > 0 && catalogGainSpark.values.every((v) => v != null);
  const catalogSpark = catalogSparkKnown ? catalogGainSpark.values.slice() : [];
  // The same spark over counted services only (Today's weekly bars).
  const catalogCounted = _countedGainSpark(
    [].concat(...Array.from(lanesByReleaseId.values())),
    catalogCombined.captures,
    catalogTotal,
    catalogSparkKnown,
  );
  // Catalog-level Apple restatement disclosure: [{date, platform, lanes,
  // before, after, previousDate}]. The catalog total and sourceMix use the
  // restated (latest) readings; this states the earlier, higher level they
  // replaced (Delia, Sep 12 2026). [] when Apple never restated.
  const appleRestatements = weeklyStreams.appleRestatements(restatedPoints);
  // Catalog streams: the one definition over EVERY counted release's lanes,
  // each platform in its OWN window (rule 2), combined across services with
  // its per-platform breakdown (rule 4). Every lane is a (release × platform)
  // counter, so the catalog gain equals the sum of the release gains on each
  // platform. "N of M tracks" counts every real song (group parents excluded).
  const catalogStreams = _subjectStreams(
    [].concat(...Array.from(lanesByReleaseId.values())),
    { windowMs, owners: countedReleaseIds },
  );
  const catalogWeekly = catalogStreams.weekly;
  const catalogGain = catalogStreams.combinedGain;
  // ONE percent definition on every "streams" card (catalog, album, release):
  // deltaPct = combinedGain.pct = gain / the SAME included platforms' prior
  // lifetime (like-for-like: services and tracks with no prior reading are in
  // neither the gain nor the denominator), one decimal, null when the
  // young guard applies (pctReason 'young') or there is no prior.
  const catalogAbs = catalogGain.gain;
  const catalogPct = catalogGain.pct != null ? catalogGain.pct : null;

  // sourceMix: per-platform totals (numbers). The renderer derives percentages.
  const sourceMix = Array.from(sourceMixTotals.entries())
    .map(([platformKey, t]) => ({ platformKey, total: t }))
    .sort((a, b) => b.total - a.total || (a.platformKey < b.platformKey ? -1 : 1));

  // Album streams: the one definition over the members' pooled lanes (each
  // member × platform its own lane), each platform in its own window. A member
  // or service first read inside the window is a `joined` marker, never a
  // gain; "N of M tracks" counts every member, read or not.
  const _groupStreams = (parentId, memberIds, latestCap, captures) => {
    const lanes = [];
    for (const mid of memberIds) lanes.push(...(lanesByReleaseId.get(mid) || []));
    return _subjectStreams(lanes, {
      windowMs, owners: memberIds, releaseDate: _pickGroupReleaseDate(parentId, memberIds),
      anchorAt: latestCap, captures,
    });
  };

  // The album spark starts once every member lane has entered (as a single
  // release's spark does): before that a member's FIRST reading is a service
  // or track joining the capture set, not growth.
  const _groupEnteredAt = (memberIds) => {
    let at = '';
    for (const mid of memberIds) {
      const e = enteredAtByReleaseId.get(mid);
      if (e && e > at) at = e;
    }
    return at;
  };

  // Sum members' own per-platform anchor totals into one group breakdown.
  // capturedAt = freshest contributing anchor; provenance only when every
  // contributing member agrees, else null.
  const _sumMemberPlatformTotals = (memberIds) => {
    const byPlatform = new Map(); // platformKey -> { total, capturedAt, provenances:Set }
    for (const mid of memberIds) {
      const memberTotals = platformTotalsByReleaseId.get(mid) || [];
      for (const pt of memberTotals) {
        let acc = byPlatform.get(pt.platformKey);
        if (!acc) { acc = { total: 0, capturedAt: null, provenances: new Set(), facts: [] }; byPlatform.set(pt.platformKey, acc); }
        acc.total += pt.total;
        if (!acc.capturedAt || pt.capturedAt > acc.capturedAt) acc.capturedAt = pt.capturedAt;
        acc.provenances.add(pt.provenance || null);
        acc.facts.push(pt.sourceFacts || null);
      }
    }
    const out = Array.from(byPlatform.entries()).map(([platformKey, acc]) => ({
      platformKey,
      total: acc.total,
      capturedAt: acc.capturedAt,
      provenance: acc.provenances.size === 1 ? Array.from(acc.provenances)[0] : null,
      // The newest member reading behind the summed total.
      sourceFacts: newestFacts(acc.facts),
    }));
    out.sort((a, b) => b.total - a.total || (a.platformKey < b.platformKey ? -1 : 1));
    return out;
  };

  // A manual group parent carries no artwork of its own: inherit from the
  // NEWEST member that has some. null (never a fabricated URL) when none does.
  const _pickGroupArtwork = (memberIds) => {
    let best = null;
    for (const mid of memberIds) {
      const meta = artworkMetaByReleaseId.get(mid);
      if (!meta || !meta.artworkUrl) continue;
      if (!best || (meta.releaseDate || '') > (best.releaseDate || '')) best = meta;
    }
    return best ? best.artworkUrl : null;
  };

  // The group's lifetime start for the young guard: its own release_date, else
  // the EARLIEST member's; null (guard silent) when neither is known.
  const _pickGroupReleaseDate = (parentId, memberIds) => {
    const own = artworkMetaByReleaseId.get(parentId);
    if (own && own.releaseDate) return own.releaseDate;
    let earliest = null;
    for (const mid of memberIds) {
      const meta = artworkMetaByReleaseId.get(mid);
      if (meta && meta.releaseDate && (!earliest || meta.releaseDate < earliest)) earliest = meta.releaseDate;
    }
    return earliest;
  };

  // Release-date inheritance for an undated group parent: the EARLIEST member
  // date (ties by member id), always STATED via `releaseDateInherited` so no
  // surface presents it as the group's own date. No member date → nothing.
  const _pickGroupReleaseDateMeta = (memberIds) => {
    let best = null;
    for (const mid of memberIds) {
      const meta = artworkMetaByReleaseId.get(mid);
      if (!meta || !meta.releaseDate) continue;
      if (!best || meta.releaseDate < best.date
        || (meta.releaseDate === best.date && String(mid) < String(best.fromId))) {
        best = { date: meta.releaseDate, fromId: mid, fromTitle: null };
      }
    }
    return best;
  };

  // Group-parent rollup (total + weekly delta + spark) from its member series —
  // the SAME forward-fill math the full-path assembly uses, so the dashboard's
  // top-release row for an album equals the Discography screen's album row.
  const _groupRollup = (parentId) => {
    const memberIds = membersByParent.get(parentId) || [];
    const memberSeries = memberIds
      .map((mid) => seriesByReleaseId.get(mid))
      .filter((s) => s && s.captures.length);
    const combined = _combineSeries(memberSeries);
    const lc = combined.captures.length ? combined.captures[combined.captures.length - 1] : null;
    // Pooled member lanes (never the combined series, which would count a
    // newly tracked member's lifetime total as growth), young-guarded against
    // the group's own start.
    const st = _groupStreams(parentId, memberIds, lc, combined.captures);
    const enteredAt = _groupEnteredAt(memberIds);
    return {
      // null = no member has a lifetime reading (never a fabricated 0).
      total: st.combinedLifetime ? st.combinedLifetime.value : _asOfEmptyTotal([parentId, ...memberIds]),
      combinedLifetime: st.combinedLifetime,
      combinedGain: st.combinedGain,
      lifetimeByPlatform: st.lifetimeByPlatform,
      tracksCoverage: st.tracksCoverage,
      weekly: st.weekly,
      spark: combined.captures.filter((c) => c >= enteredAt).map((c) => combined.totalsByCapture.get(c) || 0),
      platformTotals: _sumMemberPlatformTotals(memberIds),
    };
  };

  // Top-level entities: standalone releases plus ONE rollup per album/EP group
  // (husks hidden, members nested). The single source for the top-3 AND the
  // "Top release"/"Fastest" KPIs, so an album can win either badge.
  const topLevelEntities = releases
    .filter((r) => !huskIds.has(r.id) && !memberToParent.has(r.id))
    .map((r) => {
      if (groupParentIds.has(r.id)) {
        const g = _groupRollup(r.id);
        const artworkUrl = r.artworkUrl || _pickGroupArtwork(membersByParent.get(r.id) || []);
        return { id: r.id, title: r.title, releaseType: r.releaseType, releaseDate: r.releaseDate,
          artworkUrl, total: g.total, combinedLifetime: g.combinedLifetime, combinedGain: g.combinedGain,
          lifetimeByPlatform: g.lifetimeByPlatform, tracksCoverage: g.tracksCoverage,
          weekly: g.weekly, fastest: false, sources: r.sources, spark: g.spark, isGroup: true };
      }
      return { id: r.id, title: r.title, releaseType: r.releaseType, releaseDate: r.releaseDate,
        artworkUrl: r.artworkUrl, total: r.total, combinedLifetime: r.combinedLifetime, combinedGain: r.combinedGain,
        lifetimeByPlatform: r.lifetimeByPlatform, tracksCoverage: r.tracksCoverage,
        weekly: r.weekly || null, fastest: !!r.fastest, sources: r.sources, spark: r.spark };
    });

  // Top-3 of the top-level catalog by total streams, returned on BOTH paths
  // (summaryOnly returns `releases: []`).
  const topReleases = topLevelEntities
    .slice()
    .sort((a, b) => (b.total == null ? -1 : b.total) - (a.total == null ? -1 : a.total))
    .slice(0, 3);

  // Top needs total > 0; Fastest needs a STRICTLY positive COMBINED gain
  // (Σ each platform's own-window gain; never Spotify's own 7-day figure).
  // Strict `>` gives ties to the first entity in release_date DESC order.
  const _gainOf = (ent) => (ent && ent.combinedGain ? ent.combinedGain.gain : null);
  let topRelease = null;
  let fastestRelease = null;
  for (const ent of topLevelEntities) {
    if (ent.total > 0 && (!topRelease || ent.total > topRelease.total)) topRelease = ent;
    const g = _gainOf(ent);
    if (g != null && g > 0 && (!fastestRelease || g > _gainOf(fastestRelease))) {
      fastestRelease = ent;
    }
  }

  // "Releases" = real songs: all rows minus group parents, hidden husks and
  // untagged 'group:' containers (three disjoint sets). Group MEMBERS count.
  const visibleReleaseCount = releaseRows.length - groupParentIds.size - huskIds.size - groupContainerIds.size;

  const summary = [
    {
      key: 'catalog',
      label: 'Catalog streams',
      // Lifetime streams across services (= combinedLifetime.value when every
      // release has a reading).
      value: catalogTotal,
      // The combined gain (= combinedGain.gain): Σ each platform's gain over
      // its OWN window. Print it with combinedGain's coverage / spanRange and
      // the lifetimeByPlatform breakdown; never call it "this week" unless
      // combinedGain.everySpanIsWindow.
      delta: catalogAbs,
      deltaPct: catalogPct,        // = combinedGain.pct (see above)
      deltaPctReason: catalogGain.pctReason || null,
      // The earliest prior day among included platforms; null when none.
      anchorDate: catalogGain.fromDate || null,
      // The newest included reading day, so the card can state its true span.
      latestCaptureDate: catalogGain.toDate || null,
      combinedLifetime: catalogStreams.combinedLifetime,
      combinedGain: catalogGain,
      lifetimeByPlatform: catalogStreams.lifetimeByPlatform,
      tracksCoverage: catalogStreams.tracksCoverage,
      // The full weeklyStreamsChange result (perPlatform, notCaptured, joined,
      // basisChanged, …); on the all-time window `allTime: true`.
      weekly: catalogWeekly,
      spark: catalogSpark,
      // What the spark plots: 'measured-gain' = lifetime total minus the
      // like-for-like gains read after each point, so a service or track
      // joining the capture set never reads as growth.
      sparkBasis: 'measured-gain',
      // One 'YYYY-MM-DD' per spark point (the capture day).
      sparkDates: catalogSparkKnown ? catalogGainSpark.dates : [],
      // joined: [{date, index, lanes, baseline}] — lanes first captured that
      // day (not in the spark's slope). basisChanged: [{date, index, lanes,
      // before, after}] — lanes whose basis changed (Apple restatement).
      sparkMarkers: catalogSparkKnown
        ? { joined: catalogGainSpark.joined, basisChanged: catalogGainSpark.basisChanged }
        : { joined: [], basisChanged: [] },
      appleRestatements,
      // 1.9 D Today Task 7: the spark above over counted (not rounded)
      // services only, on the same sparkDates; null where no counted service
      // was read that day. Today's hero draws its weekly bars from it.
      countedGainSpark: catalogCounted.values,
      // The rounded services left out of countedGainSpark, by label ([] none).
      countedGainSparkLeftOut: catalogCounted.leftOut,
    },
    {
      // Intentionally the SONG count, not the visible top-level row count
      // (albums nest many songs in one row); the adapter contextualizes it.
      key: 'releases',
      label: 'Releases',
      value: visibleReleaseCount,
      spark: [],
    },
    {
      key: 'top',
      label: 'Top release',
      value: topRelease ? topRelease.total : null,
      releaseId: topRelease ? topRelease.id : null,
      title: topRelease ? topRelease.title : null,
      spark: topRelease ? topRelease.spark : [],
    },
    {
      // Find this card by `key: 'fastest'`. The label is worded from the
      // winner's own combinedGain: "Fastest this week" ONLY when every span
      // is 7 days, else "Fastest gainer · over 7–15 days" (never a false
      // "this week").
      key: 'fastest',
      label: _fastestLabel(fastestRelease ? fastestRelease.combinedGain : null, windowDays),
      value: fastestRelease ? _gainOf(fastestRelease) : null,
      combinedGain: fastestRelease ? fastestRelease.combinedGain : null,
      releaseId: fastestRelease ? fastestRelease.id : null,
      title: fastestRelease ? fastestRelease.title : null,
      spark: fastestRelease ? fastestRelease.spark : [],
    },
  ];

  // summaryOnly: summary cards + top-3 only; skip full-list assembly.
  if (summaryOnly) return { summary, sourceMix: [], releases: [], topReleases, foldedDuplicates, appleRestatements };

  // Public row shape; `fastest` lets the view badge without re-ranking.
  const toPublic = (r) => ({
    id: r.id,
    title: r.title,
    releaseType: r.releaseType,
    releaseDate: r.releaseDate,
    artworkUrl: r.artworkUrl,
    total: r.total,
    // numbers-17 U2 (replaces weekDelta/weekDeltaReason/weekAbs/weekAnchorDate):
    // combinedGain.gain is the export's sort-by-growth figure.
    combinedLifetime: r.combinedLifetime,
    combinedGain: r.combinedGain,
    lifetimeByPlatform: r.lifetimeByPlatform,
    tracksCoverage: r.tracksCoverage,
    // [{platform, date, baseline}] first captured inside the delta window.
    trackingStarted: Array.isArray(r.trackingStarted) ? r.trackingStarted : [],
    weekly: r.weekly || null,
    fastest: fastestRelease ? (r.id === fastestRelease.id) : false,
    sources: r.sources,
    latestSources: r.latestSources,
    spark: r.spark,
    // Album/EP membership derived from platform metadata (YouTube album field,
    // Pandora Release Title). null = standalone single or no evidence.
    albumName: r.albumName || null,
    // [] (never a placeholder row) when the release has no metric points.
    platformTotals: Array.isArray(r.platformTotals) ? r.platformTotals : [],
  });
  const publicById = new Map(releases.map(r => [r.id, toPublic(r)]));

  // Assemble the top-level list in releaseRows order: grouped members are
  // EXCLUDED here (they nest under their parent with a groupId), and each group
  // parent becomes a rollup row — totals/spark are the forward-fill
  // SUM over its members' series, sources/latestSources the member union.
  const publicReleases = [];
  for (const r of releases) {
    if (memberToParent.has(r.id)) continue; // nested under its group below
    if (huskIds.has(r.id)) continue;        // orphan 0-stream case-variant duplicate (hidden)
    const pub = publicById.get(r.id);
    if (!groupParentIds.has(r.id)) { publicReleases.push(pub); continue; }

    const memberIds = membersByParent.get(r.id) || [];
    const members = memberIds
      .map((mid) => publicById.get(mid))
      .filter(Boolean)
      .map((m) => ({ ...m, groupId: r.id }));
    // FULL membership, self-titled track included: "5 songs" must list 5 rows.
    const memberSeries = memberIds
      .map((mid) => seriesByReleaseId.get(mid))
      .filter((s) => s && s.captures.length);
    const combined = _combineSeries(memberSeries);
    const latestCap = combined.captures.length
      ? combined.captures[combined.captures.length - 1] : null;
    // Same pooled member lanes and young guard as _groupRollup.
    const groupSt = _groupStreams(r.id, memberIds, latestCap, combined.captures);
    const groupEnteredAt = _groupEnteredAt(memberIds);
    const sourceSet = new Set();
    const latestSources = {};
    for (const m of members) {
      for (const pk of (m.sources || [])) sourceSet.add(pk);
      for (const [pk, src] of Object.entries(m.latestSources || {})) {
        if (!(pk in latestSources)) latestSources[pk] = src;
      }
    }
    // Resolved here because the member TITLE (printed by the ⓘ) is only in
    // hand on the public member rows.
    const inheritedDate = pub.releaseDate ? null : _pickGroupReleaseDateMeta(memberIds);
    if (inheritedDate) {
      const from = publicById.get(inheritedDate.fromId);
      inheritedDate.fromTitle = (from && from.title) || null;
    }
    publicReleases.push({
      ...pub,
      artworkUrl: pub.artworkUrl || _pickGroupArtwork(memberIds),
      // Inherited dates are always disclosed via `releaseDateInherited`.
      releaseDate: pub.releaseDate || (inheritedDate ? inheritedDate.date : null),
      releaseDateInherited: inheritedDate
        ? { date: inheritedDate.date, fromId: inheritedDate.fromId, fromTitle: inheritedDate.fromTitle }
        : null,
      // null = no member has a lifetime reading (never a fabricated 0).
      total: groupSt.combinedLifetime ? groupSt.combinedLifetime.value : null,
      combinedLifetime: groupSt.combinedLifetime,
      combinedGain: groupSt.combinedGain,
      lifetimeByPlatform: groupSt.lifetimeByPlatform,
      // { n, of }: members with a lifetime reading / members ("N of M tracks").
      tracksCoverage: groupSt.tracksCoverage,
      trackingStarted: groupSt.trackingStarted,
      weekly: groupSt.weekly,
      fastest: fastestRelease ? (r.id === fastestRelease.id) : false,
      sources: Array.from(sourceSet).sort(),
      latestSources,
      spark: combined.captures.filter((c) => c >= groupEnteredAt).map((c) => combined.totalsByCapture.get(c) || 0),
      isGroup: true,
      // Full membership in both the count and the nested rows.
      memberCount: members.length,
      members,
      // The parent has no points of its own; use the member sum.
      platformTotals: _sumMemberPlatformTotals(memberIds),
    });
  }

  // foldedDuplicates: phantom rows folded into a namesake (stated once in UI).
  // appleRestatements: catalog-level Apple restatement disclosure (see above).
  return { summary, sourceMix, releases: publicReleases, topReleases, foldedDuplicates, appleRestatements };
}

// ---------------------------------------------------------------------------
// Platform capability matrix (static — from docs/release-3.5/streaming-data-matrix.md)
// Keyed by BASE platform key after normalization. 'partial'/'us-only' = partially
// provided (listed separately from missing/false).
// ---------------------------------------------------------------------------
const PLATFORM_CAPABILITY = {
  spotify : { demographics: true,       geoCountry: true,       geoCity: true },
  apple   : { demographics: true,       geoCountry: true,       geoCity: true },
  amazon  : { demographics: false,      geoCountry: true,       geoCity: 'partial' },
  // Pandora exposes no demographics; false lists it as "not provided" rather
  // than silently omitting it.
  pandora : { demographics: false,      geoCountry: 'us-only',  geoCity: 'us-only' },
  youtube : { demographics: true,       geoCountry: true,       geoCity: false },
};

// Signal registry — ALLOWLIST of meaningful payload signal keys; any other key
// (e.g. Amazon metadata like "asin", "window") is DROPPED. Source of truth for
// key → label; the renderer adapter mirrors these labels.
const SIGNAL_META = {
  // Column-backed (deduped by the column check before this map is consulted, but
  // included for completeness and the renderer's label mirror).
  saves:           { label: 'Saves',                    tone: null },
  playlistAdds:    { label: 'Playlist adds',            tone: null },
  shazams:         { label: 'Shazams',                  tone: null },
  purchases:       { label: 'Purchases (iTunes)',        tone: null },
  // Payload-only signals (Spotify, Amazon, Pandora, Apple)
  listeners28d:    { label: 'Listeners (28d)',           tone: null },
  saves28d:        { label: 'Saves (28d)',               tone: null },
  // Spotify Music/Songs "Canvas views" column (honest-null: only present when the
  // song actually has a Canvas — the shaper omits it otherwise, never writes 0).
  canvasViews:     { label: 'Canvas views',              tone: null },
  superListeners:  { label: 'Super listeners',          tone: null },
  sourceActivePct: { label: 'Source · active',          tone: null, suffix: '%' },
  // Apple capture/CSV signals; without an entry here they are dropped.
  listeners:       { label: 'Listeners',                tone: null },
  avgDailyListeners: { label: 'Avg daily listeners',    tone: null },
  radioSpins:      { label: 'Radio spins',              tone: null },
  interactivePlays: { label: 'Interactive plays',       tone: null },
  videoViews:      { label: 'Video views',              tone: null },
  voiceRequests:   { label: 'Alexa voice requests',     tone: null },
  dailyVoiceIndex: { label: 'Daily Voice Index',        tone: 'good' },
  fans:            { label: 'Fans',                     tone: null },
  superfans:       { label: 'Superfans',                tone: null },
  thumbsUp:        { label: 'Thumbs up',                tone: 'good' },
  thumbsDown:      { label: 'Thumbs down',              tone: 'bad' },
  stationAdds:     { label: 'Station adds',             tone: null },
  // SoundCloud per-track likes/reposts (payload.signals only; no columns).
  likes:           { label: 'Likes',                    tone: null },
  reposts:         { label: 'Reposts',                  tone: null },
};

// Canonical platform ordering for signals (spotify first, then others alpha).
const SIGNAL_PLATFORM_ORDER = ['spotify', 'apple', 'amazon', 'pandora', 'youtube'];

// Editorial per-platform note on a signal card — names which extras are unique to
// that platform (matches the discography mockup's signal-card footnotes). null
// for platforms with no platform-exclusive callout.
const SIGNAL_PLATFORM_NOTE = {
  apple:   'Shazam, radio spins, purchases & video are Apple-only.',
  amazon:  'Voice requests & Fan tiering are Amazon-only. No age/gender.',
  pandora: 'Thumbs sentiment & the radio/interactive split are Pandora-only — US-only.',
};

// Normalize a compound platform_key to its base platform key for capability
// lookups. Strips trailing _N (e.g. "spotify_2" → "spotify") and maps known
// aliases ("applemusic" → "apple", "youtubemusic" → "youtube").
function _basePlatform(platformKey) {
  if (!platformKey) return platformKey;
  // Strip trailing _\d+ (compound account suffix) via canonical helper.
  const stripped = getBasePlatform(platformKey);
  if (stripped === 'applemusic') return 'apple';
  if (stripped === 'youtubemusic') return 'youtube';
  return stripped;
}

// Title-case a camelCase or snake_case string for unknown signal keys.
function _titleCaseKey(key) {
  return String(key)
    .replace(/([A-Z])/g, ' $1')
    .replace(/_/g, ' ')
    .replace(/^\w/, c => c.toUpperCase())
    .trim();
}

// Parse payload_json defensively; return {} on any failure.
function _parsePayload(json) {
  if (!json) return {};
  try { return JSON.parse(json) || {}; } catch (_) { return {}; }
}

// ---------------------------------------------------------------------------
// _buildDemographics(db, accountId)
// ---------------------------------------------------------------------------
// Returns the demographics object (or null) for an account. Reads
// audience_demographics, takes each platform's LATEST captured_at row per
// (dimension, bucket), then aggregates across platforms with listener-weighted
// mean when all rows carry listeners, otherwise simple mean of pct.
function _buildDemographics(db, accountId) {
  // Latest captured_at per (account_id, platform_key, dimension, bucket).
  const rows = db.prepare(`
    SELECT ad.platform_key,
           ad.captured_at,
           ad.dimension,
           ad.bucket,
           ad.pct,
           ad.listeners
      FROM audience_demographics ad
      JOIN (
        SELECT platform_key, dimension, bucket, MAX(captured_at) AS max_cap
          FROM audience_demographics
         WHERE account_id = ?
         GROUP BY platform_key, dimension, bucket
      ) latest ON ad.platform_key = latest.platform_key
               AND ad.dimension    = latest.dimension
               AND ad.bucket       = latest.bucket
               AND ad.captured_at  = latest.max_cap
     WHERE ad.account_id = ?
  `).all(accountId, accountId);

  if (rows.length === 0) return null;

  // Group by dimension → bucket → [{ platform_key, pct, listeners, captured_at }]
  const byDimBucket = new Map(); // "dimension\0bucket" → rows[]
  let latestCapturedAt = '';
  for (const r of rows) {
    const key = `${r.dimension}\0${r.bucket}`;
    if (!byDimBucket.has(key)) byDimBucket.set(key, { dimension: r.dimension, bucket: r.bucket, entries: [] });
    byDimBucket.get(key).entries.push(r);
    if (r.captured_at > latestCapturedAt) latestCapturedAt = r.captured_at;
  }

  // Aggregate per (dimension, bucket): listener-weighted mean when ALL entries
  // have non-null listeners; otherwise simple mean of pct.
  const bucketResults = new Map(); // "dimension\0bucket" → { dimension, bucket, pct, listeners }
  for (const [key, group] of byDimBucket.entries()) {
    const { dimension, bucket, entries } = group;
    const allHaveListeners = entries.every(e => e.listeners != null);
    let pct, listeners;
    if (allHaveListeners) {
      // Listener-weighted: Σ(bucket listeners) is the combined listener count.
      // pct is recomputed below once we have totals across ALL buckets for the
      // dimension, but first just collect the raw listener sums.
      listeners = entries.reduce((sum, e) => sum + Number(e.listeners), 0);
      // pct will be set after we know the dimension total.
      pct = null; // placeholder
    } else {
      // Simple mean of pct (genuine 0 preserved via != null check).
      const validPcts = entries.filter(e => e.pct != null).map(e => Number(e.pct));
      pct = validPcts.length > 0 ? validPcts.reduce((a, b) => a + b, 0) / validPcts.length : null;
      listeners = null;
    }
    bucketResults.set(key, { dimension, bucket, pct, listeners });
  }

  // Recompute pct for listener-weighted buckets: within each dimension, sum
  // listeners across all buckets in that dimension, then pct = bucket_listeners /
  // total_dimension_listeners × 100.
  const dimListenerTotals = new Map(); // dimension → total listeners
  for (const [, r] of bucketResults.entries()) {
    if (r.listeners != null) {
      dimListenerTotals.set(r.dimension, (dimListenerTotals.get(r.dimension) || 0) + r.listeners);
    }
  }
  for (const [key, r] of bucketResults.entries()) {
    if (r.listeners != null) {
      const total = dimListenerTotals.get(r.dimension) || 0;
      r.pct = total > 0 ? Math.round((r.listeners / total) * 10000) / 100 : 0;
      bucketResults.set(key, r);
    }
  }

  // Sort gender: male, female, nonbinary, other/unknown, then alpha.
  const GENDER_ORDER = ['male', 'female', 'nonbinary', 'other', 'unknown'];
  // Sort age: by numeric prefix ascending (e.g. '13-17' < '18-24' < '25-34' …).
  function _ageSortKey(b) {
    const m = String(b).match(/^(\d+)/);
    return m ? Number(m[1]) : 9999;
  }

  const genderBuckets = [];
  const ageBuckets = [];
  const segmentBuckets = []; // dimension='segments' buckets (Spotify audience segments)
  for (const [, r] of bucketResults.entries()) {
    if (r.dimension === 'gender') genderBuckets.push(r);
    else if (r.dimension === 'age') ageBuckets.push(r);
    else if (r.dimension === 'segments') segmentBuckets.push(r);
  }
  genderBuckets.sort((a, b) => {
    const ai = GENDER_ORDER.indexOf(a.bucket.toLowerCase());
    const bi = GENDER_ORDER.indexOf(b.bucket.toLowerCase());
    const aIdx = ai === -1 ? 99 : ai;
    const bIdx = bi === -1 ? 99 : bi;
    return aIdx !== bIdx ? aIdx - bIdx : a.bucket.localeCompare(b.bucket);
  });
  ageBuckets.sort((a, b) => {
    const ak = _ageSortKey(a.bucket);
    const bk = _ageSortKey(b.bucket);
    return ak !== bk ? ak - bk : a.bucket.localeCompare(b.bucket);
  });

  // Sources: base platforms that provided demographics data, sorted.
  const platformsSeen = new Set(rows.map(r => _basePlatform(r.platform_key)));
  const sources = Array.from(platformsSeen).sort();

  // Per-platform breakdowns: for each base platform that contributed rows, build
  // its own gender/age arrays (latest bucket per dimension, already resolved above).
  // Buckets are sorted by the same rules as the merged result. pct values are the
  // raw per-platform pct from the source row (not re-weighted across platforms).
  const platformBreakdowns = [];
  for (const platformKey of sources) {
    // Rows for this base platform only.
    const platRows = rows.filter(r => _basePlatform(r.platform_key) === platformKey);
    let platLatest = '';
    for (const r of platRows) {
      if (r.captured_at > platLatest) platLatest = r.captured_at;
    }

    // Latest per (dimension, bucket) for this platform.
    const platBuckets = new Map(); // "dimension\0bucket" → latest row
    for (const r of platRows) {
      const k = `${r.dimension}\0${r.bucket}`;
      const prev = platBuckets.get(k);
      if (!prev || r.captured_at > prev.captured_at) platBuckets.set(k, r);
    }

    // Compute per-platform pct (listener-weighted within this platform when all
    // rows for a dimension have listeners; otherwise use the stored pct directly).
    const platGender = [];
    const platAge = [];
    const platSegments = []; // audience segments dimension (Spotify: monthly active / previously active / programmed)
    const dimRows = new Map(); // dimension → [bucket rows]
    for (const [, r] of platBuckets.entries()) {
      if (!dimRows.has(r.dimension)) dimRows.set(r.dimension, []);
      dimRows.get(r.dimension).push(r);
    }
    for (const [dim, drows] of dimRows.entries()) {
      const allHaveL = drows.every(r => r.listeners != null);
      let reweighted;
      if (allHaveL) {
        const dimTotal = drows.reduce((s, r) => s + Number(r.listeners), 0);
        reweighted = drows.map(r => ({
          bucket: r.bucket,
          pct: dimTotal > 0 ? Math.round((Number(r.listeners) / dimTotal) * 10000) / 100 : 0,
          listeners: Number(r.listeners),
        }));
      } else {
        reweighted = drows.map(r => ({
          bucket: r.bucket,
          pct: r.pct != null ? Number(r.pct) : null,
          listeners: r.listeners != null ? Number(r.listeners) : null,
        }));
      }
      if (dim === 'gender') platGender.push(...reweighted);
      else if (dim === 'age') platAge.push(...reweighted);
      else if (dim === 'segments') platSegments.push(...reweighted);
    }

    // Apply same sort orders as the merged result.
    const GENDER_ORDER2 = ['male', 'female', 'nonbinary', 'other', 'unknown'];
    platGender.sort((a, b) => {
      const ai = GENDER_ORDER2.indexOf(a.bucket.toLowerCase());
      const bi = GENDER_ORDER2.indexOf(b.bucket.toLowerCase());
      const aIdx = ai === -1 ? 99 : ai;
      const bIdx = bi === -1 ? 99 : bi;
      return aIdx !== bIdx ? aIdx - bIdx : a.bucket.localeCompare(b.bucket);
    });
    platAge.sort((a, b) => {
      function _ak(b2) { const m2 = String(b2).match(/^(\d+)/); return m2 ? Number(m2[1]) : 9999; }
      return _ak(a.bucket) !== _ak(b.bucket) ? _ak(a.bucket) - _ak(b.bucket) : a.bucket.localeCompare(b.bucket);
    });
    // Segments: canonical display order: Monthly active → Previously active → Programmed
    const SEG_ORDER = ['monthly active', 'previously active', 'programmed'];
    platSegments.sort((a, b) => {
      const ai = SEG_ORDER.indexOf((a.bucket || '').toLowerCase());
      const bi = SEG_ORDER.indexOf((b.bucket || '').toLowerCase());
      const aIdx = ai === -1 ? 99 : ai;
      const bIdx = bi === -1 ? 99 : bi;
      return aIdx !== bIdx ? aIdx - bIdx : (a.bucket || '').localeCompare(b.bucket || '');
    });

    if (platGender.length > 0 || platAge.length > 0 || platSegments.length > 0) {
      platformBreakdowns.push({
        platformKey,
        gender: platGender,
        age: platAge,
        segments: platSegments, // NEW: audience segments per platform
        capturedAt: platLatest || null,
      });
    }
  }

  // Sort segment buckets: Monthly active → Previously active → Programmed
  const SEG_ORDER_MERGED = ['monthly active', 'previously active', 'programmed'];
  segmentBuckets.sort((a, b) => {
    const ai = SEG_ORDER_MERGED.indexOf((a.bucket || '').toLowerCase());
    const bi = SEG_ORDER_MERGED.indexOf((b.bucket || '').toLowerCase());
    const aIdx = ai === -1 ? 99 : ai;
    const bIdx = bi === -1 ? 99 : bi;
    return aIdx !== bIdx ? aIdx - bIdx : (a.bucket || '').localeCompare(b.bucket || '');
  });

  return {
    gender: genderBuckets.map(r => ({ bucket: r.bucket, pct: r.pct, listeners: r.listeners })),
    age:    ageBuckets.map(r => ({ bucket: r.bucket, pct: r.pct, listeners: r.listeners })),
    // Audience segments (Spotify: monthly active / previously active / programmed).
    // These are compositions (sum to 100%) carried as-is from the DB — no weighted
    // merge across platforms since only Spotify reports them today.
    segments: segmentBuckets.map(r => ({ bucket: r.bucket, pct: r.pct, listeners: r.listeners })),
    sources,
    capturedAt: latestCapturedAt || null,
    // Per-platform breakdowns. Each entry: { platformKey, gender, age, segments, capturedAt }
    // following the same bucket shape as the merged arrays above.
    platforms: platformBreakdowns,
  };
}

// ---------------------------------------------------------------------------
// _buildGeo(db, accountId)
// ---------------------------------------------------------------------------
// Returns the geo object (or null) for an account. Reads audience_geo, takes
// each platform's LATEST captured_at row per (scope, code, name), then
// aggregates country/city rows by combining rows with the same code (or name)
// by summing listeners + activeListeners, recomputing activePct.
function _buildGeo(db, accountId) {
  const rows = db.prepare(`
    SELECT ag.platform_key,
           ag.captured_at,
           ag.scope,
           ag.code,
           ag.name,
           ag.region,
           ag.listeners,
           ag.active_listeners,
           ag.active_pct
      FROM audience_geo ag
      JOIN (
        SELECT platform_key, scope, code, name, MAX(captured_at) AS max_cap
          FROM audience_geo
         WHERE account_id = ?
         GROUP BY platform_key, scope, code, name
      ) latest ON ag.platform_key = latest.platform_key
               AND ag.scope        = latest.scope
               AND IFNULL(ag.code, '') = IFNULL(latest.code, '')
               AND ag.name         = latest.name
               AND ag.captured_at  = latest.max_cap
     WHERE ag.account_id = ?
  `).all(accountId, accountId);

  if (rows.length === 0) return null;

  let latestCapturedAt = '';
  const countryMap = new Map(); // code (or name if code null) → accumulated entry
  const cityMap    = new Map(); // "name\0region" → accumulated entry
  const countrySources = new Set();
  const citySources    = new Set();

  for (const r of rows) {
    if (r.captured_at > latestCapturedAt) latestCapturedAt = r.captured_at;
    const base = _basePlatform(r.platform_key);
    if (r.scope === 'country') {
      // Filter out Pandora ZIP3 sub-regional rows (name like "ZIP3-660") — these
      // are US postal prefix aggregates that have no matching map shape.
      if (r.name && /^ZIP3-/.test(r.name)) continue;
      countrySources.add(base);
      const mapKey = r.code || r.name;
      if (!countryMap.has(mapKey)) {
        countryMap.set(mapKey, { name: r.name, code: r.code || null, listeners: null, activeListeners: null });
      }
      const entry = countryMap.get(mapKey);
      // Sum listeners.
      if (r.listeners != null) entry.listeners = (entry.listeners || 0) + Number(r.listeners);
      if (r.active_listeners != null) entry.activeListeners = (entry.activeListeners || 0) + Number(r.active_listeners);
    } else if (r.scope === 'city') {
      citySources.add(base);
      const mapKey = `${r.name}\0${r.region || ''}`;
      if (!cityMap.has(mapKey)) {
        cityMap.set(mapKey, { name: r.name, region: r.region || null, listeners: null });
      }
      const entry = cityMap.get(mapKey);
      if (r.listeners != null) entry.listeners = (entry.listeners || 0) + Number(r.listeners);
    }
  }

  // Recompute activePct after summing.
  const countryRows = Array.from(countryMap.values()).map(e => {
    const activePct = (e.listeners != null && e.activeListeners != null && e.listeners > 0)
      ? Math.round((e.activeListeners / e.listeners) * 10000) / 100
      : null;
    return { name: e.name, code: e.code, listeners: e.listeners, activeListeners: e.activeListeners, activePct };
  });
  countryRows.sort((a, b) => {
    const aL = a.listeners != null ? a.listeners : -1;
    const bL = b.listeners != null ? b.listeners : -1;
    return bL - aL || a.name.localeCompare(b.name);
  });

  const cityRows = Array.from(cityMap.values())
    .sort((a, b) => {
      const aL = a.listeners != null ? a.listeners : -1;
      const bL = b.listeners != null ? b.listeners : -1;
      return bL - aL || a.name.localeCompare(b.name);
    });

  return {
    countries:      countryRows,
    cities:         cityRows,
    countrySources: Array.from(countrySources).sort(),
    citySources:    Array.from(citySources).sort(),
    capturedAt:     latestCapturedAt || null,
  };
}

// ---------------------------------------------------------------------------
// _buildSignals(points)
// ---------------------------------------------------------------------------
// Builds the signals array from a release's metric points (already fetched with
// payload_json). One entry per BASE platform present (ordered per
// SIGNAL_PLATFORM_ORDER then alpha), using the LATEST captured_at point per
// platform. Combines dedicated columns (saves, playlist_adds, shazams,
// purchases) with payload_json.signals, deduping keys already covered by a
// column. Skips platforms whose metrics array is empty.
function _buildSignals(points) {
  if (!points || points.length === 0) return [];

  // Latest point per platform_key (max captured_at wins; tie-break = last in array).
  const latestByPlatform = new Map();
  for (const p of points) {
    const existing = latestByPlatform.get(p.platform_key);
    if (!existing || p.captured_at >= existing.captured_at) {
      latestByPlatform.set(p.platform_key, p);
    }
  }

  // Deduplicate to base platform (keep the one with the latest captured_at).
  const latestByBase = new Map();
  for (const [platKey, point] of latestByPlatform.entries()) {
    const base = _basePlatform(platKey);
    const existing = latestByBase.get(base);
    // Strict-newer wins; on an exact captured_at tie, the lexicographically
    // smaller platform_key wins so the chosen point is deterministic regardless
    // of Map insertion order (compound accounts e.g. spotify vs spotify_2).
    if (!existing
        || point.captured_at > existing.captured_at
        || (point.captured_at === existing.captured_at && String(point.platform_key) < String(existing.platform_key))) {
      latestByBase.set(base, { ...point, _basePlatform: base });
    }
  }

  // Last NON-NULL value per base for the column-backed metrics, across ALL the
  // base's points, so a null-aux latest capture doesn't drop an earlier reading.
  // ASC so later values win; on a captured_at tie the smaller platform_key wins
  // (applied last), matching latestByBase.
  const AUX_COLS = ['saves', 'playlist_adds', 'shazams', 'purchases'];
  const auxByBase = new Map();
  const orderedPoints = points.slice().sort((a, b) => {
    const c = String(a.captured_at).localeCompare(String(b.captured_at));
    return c !== 0 ? c : String(b.platform_key).localeCompare(String(a.platform_key));
  });
  for (const p of orderedPoints) {
    const base = _basePlatform(p.platform_key);
    let acc = auxByBase.get(base);
    if (!acc) { acc = { saves: null, playlist_adds: null, shazams: null, purchases: null }; auxByBase.set(base, acc); }
    for (const col of AUX_COLS) {
      const v = _num(p[col]);
      if (v != null) acc[col] = v;
    }
  }

  // Build metrics for each base platform.
  const results = [];
  for (const [base, point] of latestByBase.entries()) {
    const metrics = [];
    const seenKeys = new Set();

    // Column-backed metrics first (last-non-null per base; non-null only).
    const aux = auxByBase.get(base) || { saves: null, playlist_adds: null, shazams: null, purchases: null };
    if (aux.saves != null) {
      metrics.push({ key: 'saves', label: 'Saves', value: aux.saves, tone: null });
      seenKeys.add('saves');
    }
    if (aux.playlist_adds != null) {
      metrics.push({ key: 'playlistAdds', label: 'Playlist adds', value: aux.playlist_adds, tone: null });
      seenKeys.add('playlistAdds');
    }
    if (aux.shazams != null) {
      metrics.push({ key: 'shazams', label: 'Shazams', value: aux.shazams, tone: null });
      seenKeys.add('shazams');
    }
    if (aux.purchases != null) {
      metrics.push({ key: 'purchases', label: 'Purchases (iTunes)', value: aux.purchases, tone: null });
      seenKeys.add('purchases');
    }

    // payload_json.signals keys: only SIGNAL_META keys pass through.
    const payload = _parsePayload(point.payload_json);
    const signals = (payload && typeof payload.signals === 'object' && payload.signals !== null)
      ? payload.signals
      : {};
    for (const [sigKey, sigVal] of Object.entries(signals)) {
      if (seenKeys.has(sigKey)) continue;
      const meta = SIGNAL_META[sigKey];
      if (!meta) continue; // drop unmapped/junk keys
      seenKeys.add(sigKey);
      let tone = meta.tone;
      // dailyVoiceIndex: tone 'good' when value is truthy or "On Fire".
      if (sigKey === 'dailyVoiceIndex' && !sigVal) tone = null;
      metrics.push({ key: sigKey, label: meta.label, value: sigVal, tone });
    }

    if (metrics.length === 0) continue;

    results.push({ platformKey: base, metrics, note: SIGNAL_PLATFORM_NOTE[base] || null });
  }

  // Order: SIGNAL_PLATFORM_ORDER first, then remaining alpha.
  results.sort((a, b) => {
    const ai = SIGNAL_PLATFORM_ORDER.indexOf(a.platformKey);
    const bi = SIGNAL_PLATFORM_ORDER.indexOf(b.platformKey);
    const aIdx = ai === -1 ? 99 : ai;
    const bIdx = bi === -1 ? 99 : bi;
    return aIdx !== bIdx ? aIdx - bIdx : a.platformKey.localeCompare(b.platformKey);
  });

  return results;
}

// ---------------------------------------------------------------------------
// _buildAvailability(catalogBasePlatforms, demographics, geo)
// ---------------------------------------------------------------------------
// Maps catalog base platforms against the capability matrix and the sources
// actually present in demographics/geo data. "catalog base platforms" = distinct
// normalized base platform keys present in this release's release_metric_points.
function _buildAvailability(catalogBasePlatforms, demographics, geo) {
  const demogProvided = new Set(demographics ? (demographics.sources || []) : []);
  const geoCountryProvided = new Set(geo ? (geo.countrySources || []) : []);
  const geoCityProvided    = new Set(geo ? (geo.citySources || []) : []);

  const demogMissing = [];
  const geoCountryMissing = []; const geoCountryPartial = [];
  const geoCityMissing = [];    const geoCityPartial = [];

  for (const base of catalogBasePlatforms) {
    const cap = PLATFORM_CAPABILITY[base] || {};

    // Demographics.
    if (cap.demographics === false) {
      demogMissing.push(base);
    }
    // (true or undefined → not missing; true = can be provided)

    // geoCountry: false → missing; 'partial'/'us-only' → partial.
    if (cap.geoCountry === false) {
      geoCountryMissing.push(base);
    } else if (cap.geoCountry === 'partial' || cap.geoCountry === 'us-only') {
      geoCountryPartial.push(base);
    }

    // geoCity.
    if (cap.geoCity === false) {
      geoCityMissing.push(base);
    } else if (cap.geoCity === 'partial' || cap.geoCity === 'us-only') {
      geoCityPartial.push(base);
    }
  }

  // "provided" = in both catalog AND in the actual data sources.
  const demogProvGlobal = Array.from(demogProvided).sort();
  const geoCountryProvGlobal = Array.from(geoCountryProvided).sort();
  const geoCityProvGlobal    = Array.from(geoCityProvided).sort();

  return {
    demographics: {
      provided: demogProvGlobal,
      missing:  demogMissing.sort(),
    },
    geoCountry: {
      provided: geoCountryProvGlobal,
      missing:  geoCountryMissing.sort(),
      partial:  geoCountryPartial.sort(),
    },
    geoCity: {
      provided: geoCityProvGlobal,
      missing:  geoCityMissing.sort(),
      partial:  geoCityPartial.sort(),
    },
  };
}

// The weekly ledger (`history`, calendar 7-day buckets on one shared end day)
// and the headline combinedGain (each platform over ITS OWN window) are two
// different measurements. True when history[0].delta ≠ the headline gain, so
// a renderer never shows two different "this week" numbers side by side
// without saying the ledger is a separate view (critic r2).
function _historyDiffersFromHeadline(history, headlineGain) {
  if (!Array.isArray(history) || !history.length) return false;
  const d = history[0] ? history[0].delta : null;
  const h = headlineGain == null ? null : headlineGain;
  return !(d === h || (d == null && h == null));
}

// Weekly history: ONE row per 7-DAY WINDOW anchored on the window end (the
// artist's newest capture when `endDay` is given, else the latest capture),
// most recent first, keeping each window's latest capture. `value` is the
// cumulative total at that capture.
//
// With `lanes` (2026-09-25 optimize-16 w0), `delta` is the LIKE-FOR-LIKE gain
// from weeklyStreams.weeklyGainHistory — each lane (release × platform)
// differenced only against its own earlier reading on the same basis — so a
// service or album track joining the capture set is a `joined` marker, never a
// week of streams (The Quiet Acres' 60–80k June "weeks"), and the newest
// row's delta equals the headline weekly figure exactly. Rows also carry
// fromDate/toDate (the span the gain covers), windowStart/windowEnd (the
// bucket), perPlatform[{platform, from, to, abs, weeks}], notCaptured[] (a
// platform already in the capture set that was NOT read in this window — its
// streams land in the row where it is next read, which `weeks` > 1 names),
// `partial` (a missing platform IS read again later, so this row understates
// its week; a stopped lane alone is named but not partial), joined[],
// basisChanged[] and
// unconfirmed[]. Without lanes, delta is the old value difference.
//
// numbers-17 U2: this is a LEDGER on ONE calendar grid (weeklyGainHistory
// grid 'artist'), ending on this subject's own newest capture — never an
// artist-wide end day. `delta` = row.combined.gain (the bucket's combined
// gain: Σ per-platform gains, with coverage), `combined` carries the rest.
// The headline (combinedGain) uses each platform's own window instead, so the
// newest row can differ from it when platforms are read on different days;
// each states its own dates.
function _weeklyHistory(captures, totalsByCapture, measuredCaptures = null, lanes = null, endDay = null) {
  const _endDay = endDay || (captures.length ? String(captures[captures.length - 1]).slice(0, 10) : null);
  const _anchorMs = _endDay ? Date.parse(`${_endDay}T00:00:00Z`) : 0;
  const _weekLatest = new Map();   // 7-day window index → latest captured_at
  const _weekMeasured = new Map();  // window index → did ANY capture in it carry a real reading
  for (const cap of captures) {
    const ms = Date.parse(`${String(cap).slice(0, 10)}T00:00:00Z`);
    const bucket = Number.isFinite(ms) ? Math.floor((_anchorMs - ms) / (7 * 86400000)) : cap;
    const prev = _weekLatest.get(bucket);
    if (!prev || cap > prev) _weekLatest.set(bucket, cap);
    const isMeasured = measuredCaptures ? measuredCaptures.has(cap) : true;
    if (isMeasured) _weekMeasured.set(bucket, true);
    else if (!_weekMeasured.has(bucket)) _weekMeasured.set(bucket, false);
  }
  // Newest-first. `measured` is false when the whole 7-day window only carried
  // prior values forward (no platform refreshed) — the renderer marks these rows
  // stale so a run of identical totals never reads as fresh weekly measurements.
  // Without measuredCaptures, every row is treated as measured.
  const rows = Array.from(_weekLatest.entries())
    .map(([bucket, cap]) => ({
      bucket,
      week: cap,
      value: totalsByCapture.get(cap) || 0,
      measured: measuredCaptures ? !!_weekMeasured.get(bucket) : true,
    }))
    .sort((a, b) => (a.week < b.week ? 1 : (a.week > b.week ? -1 : 0)));
  const gains = Array.isArray(lanes)
    ? weeklyStreams.weeklyGainHistory(lanes, { windowDays: 7, endDay: _endDay })
    : null;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (gains) {
      const g = gains.get(row.bucket);
      // A window where no lane was read on both sides has no measured gain
      // (null, never a fabricated 0 or a join counted as growth).
      row.delta = g && g.combined ? g.combined.gain : null;
      row.combined = g ? g.combined : null;
      row.fromDate = g ? g.fromDate : null;
      row.grid = g ? g.grid : null;
      row.toDate = g ? g.toDate : null;
      row.windowStart = g ? g.windowStart : null;
      row.windowEnd = g ? g.windowEnd : null;
      row.perPlatform = g ? g.perPlatform : [];
      row.notCaptured = g ? g.notCaptured : [];
      row.partial = g ? g.partial : false;
      row.joined = g ? g.joined : [];
      row.basisChanged = g ? g.basisChanged : [];
      row.unconfirmed = g ? g.unconfirmed : [];
    } else {
      const older = rows[i + 1];
      row.delta = older ? row.value - older.value : null;
    }
    delete row.bucket;
  }
  return rows;
}

// ---------------------------------------------------------------------------
// _loadGroupReleaseDetail(db, accountId, release)
// ---------------------------------------------------------------------------
// Detail VM for a manual album/EP group: everything derives from the MEMBER
// releases' metric points (the parent has none of its own). Chart/table series
// are per-platform forward-fill SUMS across members (_combineSeries); the
// summary/history use the combined catalog series; and a `members` breakdown
// (per-song totals + weekly deltas) rides alongside the usual sections. The
// response carries the same keys as a single release PLUS
// { isGroup:true, memberCount, members } — non-group responses are unchanged.
function _loadGroupReleaseDetail(db, accountId, release) {
  const memberIds = _memberIdsByParent(db, [release.id]).get(release.id) || [];

  // Member rows in ONE account-scoped IN(...) query, then re-walked in
  // memberIds (track) order; a dangling member id is skipped.
  let memberRows;
  if (memberIds.length) {
    const placeholders = memberIds.map(() => '?').join(',');
    const fetched = db.prepare(
      `SELECT id, title, release_type, release_date, payload_json FROM releases WHERE id IN (${placeholders}) AND account_id = ?`
    ).all(...memberIds, accountId);
    const byId = new Map(fetched.map((r) => [r.id, r]));
    memberRows = memberIds.map((mid) => byId.get(mid)).filter(Boolean);
  } else {
    memberRows = [];
  }

  // Inherit artwork from the newest member that has it; null when none does.
  const groupArtworkUrl = _artworkUrl(release.payload_json) || (() => {
    let best = null;
    for (const m of memberRows) {
      const art = _artworkUrl(m.payload_json);
      if (!art) continue;
      if (!best || (m.release_date || '') > (best.release_date || '')) best = { release_date: m.release_date, art };
    }
    return best ? best.art : null;
  })();

  const baseMeta = {
    id: release.id,
    title: release.title,
    releaseType: release.release_type || null,
    releaseDate: release.release_date || null,
    isrc: _parsePayload(release.payload_json).isrc || null,
    artworkUrl: groupArtworkUrl,
  };

  if (memberRows.length === 0) {
    const demographics0 = _buildDemographics(db, accountId);
    const geo0          = _buildGeo(db, accountId);
    return {
      ...EMPTY_RELEASE_DETAIL,
      ...baseMeta,
      demographics: demographics0,
      geo:          geo0,
      signals:      [],
      availability: _buildAvailability([], demographics0, geo0),
      isGroup: true,
      memberCount: 0,
      members: [],
    };
  }

  // All member points in one query; monotonicize + aggregate PER MEMBER so two
  // members on the same platform never clobber each other's series.
  const placeholders = memberRows.map(() => '?').join(',');
  const allPoints = _aliasMetricPlatformKeys(db.prepare(`
    SELECT release_id, platform_key, captured_at, streams, saves, playlist_adds,
           shazams, purchases, source, payload_json
      FROM release_metric_points
     WHERE release_id IN (${placeholders})
     ORDER BY release_id, captured_at ASC
  `).all(...memberRows.map((m) => m.id)));
  const pointsByMember = new Map(memberRows.map((m) => [m.id, []]));
  for (const p of allPoints) pointsByMember.get(p.release_id).push(p);

  const aggByMember = new Map();   // memberId → { captures, totalsByCapture, perPlatform, points, lanes }
  const appleVerdicts = _accountAppleVerdicts(db, accountId);
  for (const m of memberRows) {
    const pts = _normalizeStreams(pointsByMember.get(m.id) || [], { appleVerdicts });
    aggByMember.set(m.id, { ..._aggregateStreams(pts), points: pts, lanes: weeklyStreams.lanesFromPoints(pts, m.id) });
  }
  const groupLanes = [];
  for (const agg of aggByMember.values()) groupLanes.push(...agg.lanes);

  // Combined catalog series (summary value/delta, history).
  const combined = _combineSeries(Array.from(aggByMember.values()));
  const captures = combined.captures;
  const totalsByCapture = combined.totalsByCapture;
  const latestCap = captures.length ? captures[captures.length - 1] : null;
  const seriesTotal = latestCap != null ? (totalsByCapture.get(latestCap) || 0) : 0;
  // Album streams: the one definition over the members' pooled lanes (member
  // × platform), each platform in its OWN window (numbers-17 U2), combined
  // across services with its breakdown. A member or service first read inside
  // the window is a `joined` marker, never a gain; "N of M tracks" counts
  // every member.
  // Group lifetime start for the young guard, as `_pickGroupReleaseDate`.
  const _groupReleaseDateForGuard = release.release_date || memberRows.reduce(
    (earliest, m) => (m.release_date && (!earliest || m.release_date < earliest) ? m.release_date : earliest),
    null,
  );
  const groupSt = _subjectStreams(groupLanes, {
    windowMs: WEEK_MS, owners: memberRows.map((m) => m.id),
    releaseDate: _groupReleaseDateForGuard, anchorAt: latestCap, captures,
  });
  const groupWeekly = groupSt.weekly;
  const groupGain = groupSt.combinedGain;
  // Lifetime = the registry-folded combined lifetime (apple ≡ applemusic once).
  const catalogTotal = groupSt.combinedLifetime ? groupSt.combinedLifetime.value : seriesTotal;
  const weekByPlatform = new Map(groupSt.lifetimeByPlatform.map((pp) => [pp.platform, pp]));

  // Per-platform combined series: per member, the platform's own captures/values;
  // then forward-fill-sum across members.
  const platformSet = new Set();
  for (const agg of aggByMember.values()) {
    for (const pk of agg.perPlatform.keys()) platformSet.add(pk);
  }
  const platformKeys = Array.from(platformSet).sort();

  const combinedByPlatform = new Map(); // platformKey → { captures, totalsByCapture }
  for (const pk of platformKeys) {
    const perMember = [];
    for (const agg of aggByMember.values()) {
      const caps = [];
      const totals = new Map();
      for (const p of agg.points) {
        if (p.platform_key !== pk) continue;
        const s = _num(p.streams);
        if (s == null) continue;
        if (!totals.has(p.captured_at)) caps.push(p.captured_at);
        totals.set(p.captured_at, s);
      }
      if (caps.length) perMember.push({ captures: caps, totalsByCapture: totals });
    }
    combinedByPlatform.set(pk, _combineSeries(perMember));
  }

  // Chart: one line per platform over the catalog capture union. measured[i]
  // is true where this platform had a combined (member) real reading at
  // capture i; false where the value was carried forward.
  //
  // 2026-09-25 optimize-16 w0: a platform's album line stays NULL (pen lifted)
  // until EVERY member that reports on it has its first reading. Before that
  // the forward-fill sum is a partial album total, and each member joining
  // read as a week of streams (The Quiet Acres' YouTube 16,000 → 82,900
  // as its tracks were first captured Jun 2–13). Each first appearance is a
  // `joined` marker on chart.joined instead.
  const joinedMarkers = [];
  const series = platformKeys.map((pk) => {
    const plat = combinedByPlatform.get(pk);
    const platCapSet = new Set(plat.captures);
    let enteredAt = '';
    const joinedByDay = new Map(); // day -> { members, baseline }
    for (const agg of aggByMember.values()) {
      const lane = agg.lanes.find((l) => l.platform === pk);
      if (!lane || !lane.readings.length) continue;
      const first = lane.readings[0];
      if (first.day > enteredAt) enteredAt = first.day;
      const j = joinedByDay.get(first.day) || { members: 0, baseline: 0 };
      j.members += 1;
      j.baseline += first.value;
      joinedByDay.set(first.day, j);
    }
    for (const [date, j] of joinedByDay.entries()) {
      joinedMarkers.push({ date, platformKey: pk, members: j.members, baseline: j.baseline });
    }
    const cursor = { i: -1, last: null };
    const seriesPoints = [];
    const measured = [];
    for (const cap of captures) {
      while (cursor.i + 1 < plat.captures.length && plat.captures[cursor.i + 1] <= cap) {
        cursor.i += 1;
        const v = plat.totalsByCapture.get(plat.captures[cursor.i]);
        if (v != null) cursor.last = v;
      }
      const entered = String(cap).slice(0, 10) >= enteredAt;
      seriesPoints.push(entered ? cursor.last : null);
      measured.push(entered && platCapSet.has(cap));
    }
    return { platformKey: pk, points: seriesPoints, measured };
  });
  joinedMarkers.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1
    : (a.platformKey < b.platformKey ? -1 : a.platformKey > b.platformKey ? 1 : 0)));

  // Catalog capture instants where ANY platform had a real reading — drives the
  // weekly-history `measured` flag for the group page.
  const groupMeasuredCaptures = new Set();
  for (const pk of platformKeys) {
    for (const c of combinedByPlatform.get(pk).captures) groupMeasuredCaptures.add(c);
  }

  // Per-platform table: combined total + weekly delta; saves/playlists/shazams/
  // purchases are SUMS of each member's latest per-platform values (null when no
  // member carries one — honest empty). source surfaces only when every member
  // agrees (mixed provenance → null).
  const table = platformKeys.map((pk) => {
    const plat = combinedByPlatform.get(pk);
    const platLatest = plat.captures.length ? plat.captures[plat.captures.length - 1] : null;
    const total = platLatest != null ? (plat.totalsByCapture.get(platLatest) || 0) : 0;
    // This platform's share of the combined gain across members, over its
    // own window (null when it is left out of the combined; see
    // lifetimeByPlatform[].excludedReason).
    const wp = weekByPlatform.get(pk);
    const week = wp ? wp.gain : null;
    const latestRows = [];
    for (const agg of aggByMember.values()) {
      const row = agg.perPlatform.get(pk);
      if (row) latestRows.push(row);
    }
    const sources = Array.from(new Set(latestRows.map((r) => legacySourceWord(r) || null)));
    return {
      platformKey: pk,
      total,
      week,
      saves: _sumDefined(latestRows, 'saves'),
      playlists: _sumDefined(latestRows, 'playlist_adds'),
      shazams: _sumDefined(latestRows, 'shazams'),
      purchases: _sumDefined(latestRows, 'purchases'),
      source: sources.length === 1 ? sources[0] : null,
    };
  });

  const groupHistory = _weeklyHistory(captures, totalsByCapture, groupMeasuredCaptures, groupLanes);
  const totalRow = {
    total: catalogTotal,
    // The combined gain (= combinedGain.gain).
    week: groupGain.gain,
    combinedGain: groupGain,
    combinedLifetime: groupSt.combinedLifetime,
    weekly: groupWeekly,
    saves: _sumDefined(table, 'saves'),
    playlists: _sumDefined(table, 'playlists'),
    shazams: _sumDefined(table, 'shazams'),
    purchases: _sumDefined(table, 'purchases'),
    source: null,
  };

  const summary = [
    {
      label: 'Total streams',
      value: catalogTotal,
      delta: groupGain.gain,
      deltaPct: groupGain.pct,
      deltaPctReason: groupGain.pctReason || null,
      anchorDate: groupGain.fromDate || null,
      combinedLifetime: groupSt.combinedLifetime,
      combinedGain: groupGain,
      lifetimeByPlatform: groupSt.lifetimeByPlatform,
      // { n, of }: members with a lifetime reading / members.
      tracksCoverage: groupSt.tracksCoverage,
    },
    { label: 'Spotify saves', value: totalRow.saves, delta: null },
    { label: 'Playlist adds', value: totalRow.playlists, delta: null },
    { label: 'Shazams', value: totalRow.shazams, delta: null },
  ];

  // Member breakdown — per-song lifetime total + weekly delta, in track order.
  const members = memberRows.map((m) => {
    const agg = aggByMember.get(m.id);
    const mLatest = agg.captures.length ? agg.captures[agg.captures.length - 1] : null;
    // Young-guarded against THIS member's own date and latest capture (a
    // song can be young inside an older album).
    const mSt = _subjectStreams(agg.lanes, {
      windowMs: WEEK_MS, owners: [m.id], releaseDate: m.release_date, anchorAt: mLatest, captures: agg.points,
    });
    return {
      id: m.id,
      title: m.title,
      releaseDate: m.release_date || null,
      // The one lifetime definition (combinedLifetime.value), like every
      // other subject; null when the song has no reading at all ("no
      // reading", never 0 streams — critic r2).
      total: mSt.combinedLifetime ? mSt.combinedLifetime.value : null,
      combinedLifetime: mSt.combinedLifetime,
      tracksCoverage: mSt.tracksCoverage,
      combinedGain: mSt.combinedGain,
      lifetimeByPlatform: mSt.lifetimeByPlatform,
      sources: Array.from(agg.perPlatform.keys()).sort(),
    };
  });

  const demographics = _buildDemographics(db, accountId);
  const geo          = _buildGeo(db, accountId);
  const catalogBasePlatforms = Array.from(
    new Set(platformKeys.map((pk) => _basePlatform(pk)))
  ).sort();

  // Aggregate member signals: numeric SUMMED per base platform; strings (e.g.
  // dailyVoiceIndex "On Fire") keep the last member's value.
  const allMemberPoints = [];
  for (const agg of aggByMember.values()) allMemberPoints.push(...agg.points);
  const groupSignals = _buildSignals(allMemberPoints);

  return {
    ...baseMeta,
    summary,
    chart: { xLabels: captures, series, joined: joinedMarkers },
    table,
    total: totalRow,
    weekly: groupWeekly,
    history: groupHistory,
    // history[0].delta is the shared-end-day ledger, NOT the headline gain.
    historyMayDifferFromHeadline: _historyDiffersFromHeadline(groupHistory, groupGain.gain),
    demographics,
    geo,
    // release_insights are song-scoped (keyed to a song's release_id), so a manual
    // album/EP PARENT has none of its own — this returns the honest-empty VM. Member
    // songs surface their own insights on their own detail pages.
    insights: loadReleaseInsights(accountId, release.id),
    // Pandora per-track Source Breakdown — song-scoped like insights, so a manual
    // album/EP parent returns the honest-empty VM (members carry their own).
    releaseSources: loadReleaseSources(accountId, release.id),
    signals: groupSignals,
    availability: _buildAvailability(catalogBasePlatforms, demographics, geo),
    isGroup: true,
    memberCount: members.length,
    members,
    // numbers-17 U2: the album's explicit combined fields.
    combinedLifetime: groupSt.combinedLifetime,
    combinedGain: groupGain,
    lifetimeByPlatform: groupSt.lifetimeByPlatform,
    tracksCoverage: groupSt.tracksCoverage,
  };
}

// ---------------------------------------------------------------------------
// loadReleaseInsights(accountId, releaseId) → InsightsVM
// ---------------------------------------------------------------------------
// Reads the LATEST captured_at window of release_insights for one
// release and shapes the three Spotify per-release surfaces:
//   • playlists — per-song playlist placements. Stored per WINDOW (7-day vs
//     12-month); we surface the richest window (prefer 12-month for the full list)
//     and carry the dashboard's "of M" total + each row's curator/dateAdded.
//   • sources   — per-song source-of-streams [{source, percentage}] (honest bars).
//   • engagement — per-release { mal, intentional, intentionalPct }.
// Honest empty: a release with no insight rows returns { available:false, ... }.
// NEVER fabricates — a null value (e.g. an absent stream count) stays null.
const EMPTY_INSIGHTS_VM = Object.freeze({
  available: false,
  playlists: Object.freeze([]),
  playlistPeriod: null,
  playlistTotal: null,
  sources: Object.freeze([]),
  engagement: null,
});

function loadReleaseInsights(accountId, releaseId) {
  if (!accountId || !releaseId) return { ...EMPTY_INSIGHTS_VM };
  const db = tryDb();
  if (!db) return { ...EMPTY_INSIGHTS_VM };

  const latest = db.prepare(`
    SELECT MAX(captured_at) AS latest_at FROM release_insights
     WHERE account_id = ? AND release_id = ?
  `).get(accountId, releaseId);
  if (!latest || !latest.latest_at) return { ...EMPTY_INSIGHTS_VM };

  const rows = db.prepare(`
    SELECT kind, label, value_num, value_pct, period, rank, payload_json
      FROM release_insights
     WHERE account_id = ? AND release_id = ? AND captured_at = ?
     ORDER BY kind ASC, period ASC, rank ASC, label ASC
  `).all(accountId, releaseId, latest.latest_at);
  if (!rows.length) return { ...EMPTY_INSIGHTS_VM };

  const playlistsByPeriod = new Map(); // period → [{...}]
  const sources = [];
  let engagement = null;

  for (const r of rows) {
    if (r.kind === 'playlist') {
      const extra = _parsePayload(r.payload_json);
      if (!playlistsByPeriod.has(r.period)) playlistsByPeriod.set(r.period, []);
      playlistsByPeriod.get(r.period).push({
        name: r.label,
        streams: r.value_num != null ? Number(r.value_num) : null,
        curator: extra.curator != null ? extra.curator : null,
        dateAdded: extra.dateAdded != null ? extra.dateAdded : null,
        total: extra.total != null ? Number(extra.total) : null,
        rank: r.rank != null ? Number(r.rank) : null,
        period: r.period,
      });
    } else if (r.kind === 'source') {
      sources.push({ source: r.label, percentage: r.value_pct != null ? Number(r.value_pct) : null });
    } else if (r.kind === 'engagement') {
      if (!engagement) engagement = { mal: null, intentional: null, intentionalPct: null };
      if (r.label === 'mal') engagement.mal = r.value_num != null ? Number(r.value_num) : null;
      else if (r.label === 'intentional') engagement.intentional = r.value_num != null ? Number(r.value_num) : null;
      else if (r.label === 'intentionalPct') engagement.intentionalPct = r.value_pct != null ? Number(r.value_pct) : null;
    }
  }

  // Pick the primary playlist window: prefer the 12-month full list, else the
  // window with the most rows. Sort by the dashboard's own rank.
  let playlists = [];
  let playlistPeriod = null;
  if (playlistsByPeriod.size) {
    let chosen = null;
    for (const p of ['last_12_months', 'last_28_days', 'last_7_days']) {
      if (playlistsByPeriod.has(p)) { chosen = p; break; }
    }
    if (!chosen) {
      let best = -1;
      for (const [p, arr] of playlistsByPeriod) { if (arr.length > best) { best = arr.length; chosen = p; } }
    }
    playlists = (playlistsByPeriod.get(chosen) || []).slice()
      .sort((a, b) => (a.rank != null ? a.rank : 1e9) - (b.rank != null ? b.rank : 1e9));
    playlistPeriod = chosen;
  }

  const hasEngagement = engagement && (engagement.mal != null || engagement.intentional != null);
  if (!playlists.length && !sources.length && !hasEngagement) return { ...EMPTY_INSIGHTS_VM };

  return {
    available: true,
    playlists,
    playlistPeriod,
    playlistTotal: playlists.length && playlists[0].total != null ? playlists[0].total : null,
    sources,
    engagement: hasEngagement ? engagement : null,
  };
}

// ---------------------------------------------------------------------------
// loadReleaseSources(accountId, releaseId) → ReleaseSourcesVM
// ---------------------------------------------------------------------------
// Reads the LATEST captured_at of release_sources for one
// release and shapes the Pandora-exclusive per-track Source Breakdown:
//   • categories — the Algorithmic/Editorial/Organic donut slices (kind=
//     'category'), each carrying its true percentage + spins. Honest 0–100 bars.
//   • topSources — the named playlists/stations within the breakdown (kind=
//     'source'), each with its spins + uiSourceType.
// We surface the LIFETIME period (the full breakdown); if absent, the period
// with the most rows. Honest empty: a release with no source rows (every
// non-Pandora release, or a Pandora track the user never opened) returns
// { available:false, ... }. NEVER fabricates — a null pct/streams stays null.
const EMPTY_RELEASE_SOURCES_VM = Object.freeze({
  available: false,
  period: null,
  categories: Object.freeze([]),
  topSources: Object.freeze([]),
});

// Shape one captured_at window's rows into { period, categories, topSources }
// (or null when the window carries no usable category/source rows). Shared by
// loadReleaseSources (single latest window) and loadReleaseSourceWindows
// (all dated windows) so both stay byte-identical in how they pick the
// LIFETIME period and sort categories/topSources.
function _shapeReleaseSourceWindow(rows) {
  const byPeriod = new Map();
  for (const r of rows) {
    if (!byPeriod.has(r.period)) byPeriod.set(r.period, []);
    byPeriod.get(r.period).push(r);
  }
  let chosen = byPeriod.has('lifetime') ? 'lifetime' : null;
  if (!chosen) {
    let best = -1;
    for (const [p, arr] of byPeriod) { if (arr.length > best) { best = arr.length; chosen = p; } }
  }
  const sel = byPeriod.get(chosen) || [];

  const categories = sel
    .filter((r) => r.kind === 'category' && r.category)
    .map((r) => ({
      category: r.category,
      pct: r.pct != null ? Number(r.pct) : null,
      streams: r.streams != null ? Number(r.streams) : null,
    }))
    .sort((a, b) => (b.pct != null ? b.pct : -1) - (a.pct != null ? a.pct : -1));

  const topSources = sel
    .filter((r) => r.kind === 'source' && r.name)
    .map((r) => ({
      name: r.name,
      sourceType: r.source_type || null,
      streams: r.streams != null ? Number(r.streams) : null,
      category: r.category || null,
    }))
    .sort((a, b) => (b.streams != null ? b.streams : -1) - (a.streams != null ? a.streams : -1));

  if (!categories.length && !topSources.length) return null;
  return { period: chosen, categories, topSources };
}

function loadReleaseSources(accountId, releaseId) {
  if (!accountId || !releaseId) return { ...EMPTY_RELEASE_SOURCES_VM };
  const db = tryDb();
  if (!db) return { ...EMPTY_RELEASE_SOURCES_VM };

  const latest = db.prepare(`
    SELECT MAX(captured_at) AS latest_at FROM release_sources
     WHERE account_id = ? AND release_id = ?
  `).get(accountId, releaseId);
  if (!latest || !latest.latest_at) return { ...EMPTY_RELEASE_SOURCES_VM };

  const rows = db.prepare(`
    SELECT period, kind, name, category, source_type, pct, streams
      FROM release_sources
     WHERE account_id = ? AND release_id = ? AND captured_at = ?
  `).all(accountId, releaseId, latest.latest_at);
  if (!rows.length) return { ...EMPTY_RELEASE_SOURCES_VM };

  const shaped = _shapeReleaseSourceWindow(rows);
  if (!shaped) return { ...EMPTY_RELEASE_SOURCES_VM };
  // 2026-09-27 optimize-16 W2 integration (u25 D): additive. Every period the
  // latest capture holds, shaped the same way, plus the capture date, so a
  // surface can name the window it shows ("last 365 days to Aug 23"). The
  // lifetime pick above is unchanged.
  const byPeriod = {};
  for (const p of new Set(rows.map((r) => r.period))) {
    const w = _shapeReleaseSourceWindow(rows.filter((r) => r.period === p));
    if (w) byPeriod[p] = { categories: w.categories, topSources: w.topSources };
  }
  return { available: true, capturedAt: latest.latest_at, period: shaped.period, categories: shaped.categories, topSources: shaped.topSources, byPeriod };
}

// ---------------------------------------------------------------------------
// loadReleaseSourceWindows(accountId, releaseId) → ReleaseSourceWindowsVM
// ---------------------------------------------------------------------------
// Every dated capture window for the release (release_sources is Pandora-only),
// newest first, each { capturedAt, period, categories, topSources } shaped by
// _shapeReleaseSourceWindow exactly as loadReleaseSources. One capture date →
// one entry, never a fabricated second. No cross-window arithmetic here.
const EMPTY_RELEASE_SOURCE_WINDOWS_VM = Object.freeze({
  available: false,
  windows: Object.freeze([]),
});

// Batched sibling for report surfaces that select several releases at once.
// Returns a release-id keyed copy of the existing per-release VM, including a
// typed empty for every requested release with no usable source rows. The
// final ordering columns mirror the old per-date lookup's release_sources
// uniqueness key so _shapeReleaseSourceWindow sees equivalent row order for
// equal-valued category/source ties.
function loadReleaseSourceWindowsForReleases(accountId, releaseIds) {
  const out = {};
  if (!accountId || !Array.isArray(releaseIds) || !releaseIds.length) return out;
  const ids = Array.from(new Set(releaseIds.filter((id) => id)));
  for (const releaseId of ids) out[releaseId] = { ...EMPTY_RELEASE_SOURCE_WINDOWS_VM };

  const db = tryDb();
  if (!db || !ids.length) return out;

  const placeholders = ids.map(() => '?').join(', ');
  const rows = db.prepare(`
    SELECT release_id, captured_at, platform_key, period, kind, ref,
           name, category, source_type, pct, streams
      FROM release_sources
     WHERE account_id = ? AND release_id IN (${placeholders})
     ORDER BY release_id ASC, captured_at DESC, platform_key ASC,
              period ASC, kind ASC, ref ASC
  `).all(accountId, ...ids);

  const rowsByReleaseAndDate = new Map();
  for (const row of rows) {
    const releaseKey = String(row.release_id);
    if (!rowsByReleaseAndDate.has(releaseKey)) rowsByReleaseAndDate.set(releaseKey, new Map());
    const byDate = rowsByReleaseAndDate.get(releaseKey);
    if (!byDate.has(row.captured_at)) byDate.set(row.captured_at, []);
    byDate.get(row.captured_at).push(row);
  }

  for (const releaseId of ids) {
    const byDate = rowsByReleaseAndDate.get(String(releaseId));
    if (!byDate) continue;
    const windows = [];
    for (const [capturedAt, dateRows] of byDate) {
      const shaped = _shapeReleaseSourceWindow(dateRows);
      if (!shaped) continue;
      windows.push({ capturedAt, period: shaped.period, categories: shaped.categories, topSources: shaped.topSources });
    }
    if (windows.length) out[releaseId] = { available: true, windows };
  }
  return out;
}

function loadReleaseSourceWindows(accountId, releaseId) {
  const byRelease = loadReleaseSourceWindowsForReleases(accountId, [releaseId]);
  return byRelease[releaseId] || { ...EMPTY_RELEASE_SOURCE_WINDOWS_VM };
}

/**
 * loadReleaseDetail(accountId, releaseId) →
 *   { id, title, releaseType, releaseDate, summary, chart, table, total, history,
 *     demographics, geo, signals, availability, insights, releaseSources, discovery }
 *
 * Scoped to (accountId, releaseId) so one artist can never read another's
 * release; artist-level, no personaId. Frozen EMPTY spread when the DB is
 * unavailable, the account is missing/archived, or the release is not the
 * account's. `discovery` (capture extras) is null when nothing was found; a
 * manual group also reads its member songs.
 */
function loadReleaseDetail(accountId, releaseId) {
  const detail = _loadReleaseDetailCore(accountId, releaseId);
  if (!detail || !detail.id) return detail;
  let discovery = null;
  try {
    const db = tryDb();
    const rel = db && db.prepare('SELECT payload_json FROM releases WHERE id = ? AND account_id = ?').get(releaseId, accountId);
    const memberIds = rel && _isManualGroupPayload(rel.payload_json)
      ? (_memberIdsByParent(db, [String(releaseId)]).get(String(releaseId)) || [])
      : [];
    const { loadReleaseDiscovery } = require('./capture-extras-read-model');
    discovery = loadReleaseDiscovery(accountId, releaseId, { memberIds });
  } catch (_) { discovery = null; }
  // 1.6 B6 #26: the same-age rank (one platform, one metric, one window).
  let sameAge = null;
  try {
    const { sameAgeRank } = require('./release-same-age');
    sameAge = sameAgeRank(tryDb(), accountId, releaseId);
  } catch (_) { sameAge = null; }
  return { ...detail, discovery, sameAge };
}

function _loadReleaseDetailCore(accountId, releaseId) {
  const db = tryDb();
  if (!db) return { ...EMPTY_RELEASE_DETAIL };

  const account = db.prepare(
    'SELECT id FROM accounts WHERE id = ? AND archived_at IS NULL'
  ).get(accountId);
  if (!account) return { ...EMPTY_RELEASE_DETAIL };

  const release = db.prepare(`
    SELECT id, title, release_type, release_date, payload_json
      FROM releases
     WHERE id = ? AND account_id = ?
  `).get(releaseId, accountId);
  if (!release) return { ...EMPTY_RELEASE_DETAIL };

  // Manual album/EP group → member-derived detail (summed series + breakdown).
  if (_isManualGroupPayload(release.payload_json)) {
    return _loadGroupReleaseDetail(db, accountId, release);
  }

  const rawPoints = _aliasMetricPlatformKeys(db.prepare(`
    SELECT platform_key, captured_at, streams, saves, playlist_adds,
           shazams, purchases, source, payload_json
      FROM release_metric_points
     WHERE release_id = ?
     ORDER BY captured_at ASC
  `).all(releaseId));
  // Merge folded Apple phantoms' points (same rule as the catalog list).
  let mergedPoints = rawPoints;
  for (const phantomId of _foldedPhantomIdsFor(db, accountId, release)) {
    const phantomPoints = _aliasMetricPlatformKeys(db.prepare(`
      SELECT platform_key, captured_at, streams, saves, playlist_adds,
             shazams, purchases, source, payload_json
        FROM release_metric_points
       WHERE release_id = ?
       ORDER BY captured_at ASC
    `).all(phantomId));
    mergedPoints = _mergeFoldedPoints(mergedPoints, phantomPoints, null);
  }
  // Normalize streams (running-max clamp; Apple split by basis) so a bad
  // latest capture can't show a count — or weekly delta — that goes backward,
  // while an Apple restatement shows its latest reading. saves/playlist_adds/
  // shazams/purchases are left as captured.
  const points = _normalizeStreams(mergedPoints, { appleVerdicts: _accountAppleVerdicts(db, accountId) });

  if (points.length === 0) {
    // No metric points yet: metadata with an honest empty body.
    const availability0 = _buildAvailability([], null, null);
    return {
      ...EMPTY_RELEASE_DETAIL,
      id: release.id,
      title: release.title,
      releaseType: release.release_type || null,
      releaseDate: release.release_date || null,
      isrc:         _parsePayload(release.payload_json).isrc || null,
      artworkUrl: _artworkUrl(release.payload_json),
    ..._artworkMeta(release.payload_json),
      ..._artworkMeta(release.payload_json),
      demographics: null,  // not computed on the single-release path
      geo:          null,
      signals:      [],
      insights:     loadReleaseInsights(accountId, releaseId),
      releaseSources: loadReleaseSources(accountId, releaseId),
      availability: availability0,
    };
  }

  const { captures, totalsByCapture, perPlatform, measuredCaptures } = _aggregateStreams(points);
  const latestCap = captures[captures.length - 1];
  const seriesTotal = totalsByCapture.get(latestCap) || 0;
  // The one streams definition (numbers-17 U2): each platform in its OWN
  // window, combined across services with its breakdown, young-guarded
  // against this release's date. The same lanes and rules as the catalog row.
  const lanes = weeklyStreams.lanesFromPoints(points, release.id);
  const st = _subjectStreams(lanes, {
    windowMs: WEEK_MS, owners: [release.id], releaseDate: release.release_date, anchorAt: latestCap, captures: points,
  });
  const gainAll = st.combinedGain;
  // Lifetime = the registry-folded combined lifetime (apple ≡ applemusic once).
  const catalogTotal = st.combinedLifetime ? st.combinedLifetime.value : seriesTotal;
  const weekByPlatform = new Map(st.weekly.perPlatform.map((pp) => [pp.platform, pp]));
  const lbpByPlatform = new Map(st.lifetimeByPlatform.map((pp) => [pp.platform, pp]));

  // Per-platform series: each platform's streams value at each capture instant,
  // carried forward so the line is continuous (a platform with no point at an
  // instant keeps its previous value). xLabels are the ISO capture instants.
  const platformKeys = Array.from(perPlatform.keys()).sort();
  const pointsByCapture = new Map();
  for (const p of points) {
    if (!pointsByCapture.has(p.captured_at)) pointsByCapture.set(p.captured_at, new Map());
    pointsByCapture.get(p.captured_at).set(p.platform_key, p);
  }
  const series = platformKeys.map((platformKey) => {
    let last = null;
    const seriesPoints = [];
    // measured[i] === true where THIS platform had a real (non-null) reading at
    // capture i; false where the value was carried forward from an earlier point.
    // Index-aligned with points so the renderer can mark carried segments.
    const measured = [];
    for (const cap of captures) {
      const byPlat = pointsByCapture.get(cap);
      const row = byPlat ? byPlat.get(platformKey) : null;
      let isMeasured = false;
      if (row) {
        const s = _num(row.streams);
        if (s != null) { last = s; isMeasured = true; }
      }
      // Before the first real reading `last` is null and stays null (the
      // chart's "lift the pen" convention): a leading 0 would claim zero
      // streams that were never measured. Absent ≠ zero.
      seriesPoints.push(last);
      measured.push(isMeasured);
    }
    return { platformKey, points: seriesPoints, measured };
  });

  // Per-platform table: latest captured row per platform with its own weekly
  // delta (difference the platform's latest streams against its closest point
  // >= 7 days earlier). Honest empty (null) when a platform has < 2 points.
  const platformCaptures = new Map(); // platformKey -> sorted [{ captured_at, streams }]
  for (const p of points) {
    if (!platformCaptures.has(p.platform_key)) platformCaptures.set(p.platform_key, []);
    platformCaptures.get(p.platform_key).push(p);
  }
  const table = platformKeys.map((platformKey) => {
    const ps = platformCaptures.get(platformKey); // already ASC
    // Anchor the Total on the latest point with a NON-NULL cumulative reading.
    // Capture sessions that observed no lifetime window write null-streams
    // points (honest "no reading", e.g. a 7-day-only Amazon session) — those
    // must not zero the platform Total or fake a negative weekly delta against
    // an older real value.
    let anchorIdx = -1;
    for (let i = ps.length - 1; i >= 0; i--) {
      if (_num(ps[i].streams) != null) { anchorIdx = i; break; }
    }
    const anchor = anchorIdx >= 0 ? ps[anchorIdx] : null;
    const total = anchor ? _num(anchor.streams) : 0;
    // This platform's share of the combined gain, over ITS OWN window
    // (numbers-17 U2: rule 2 — the window ends on this platform's newest
    // reading, `dataThrough`). null when the platform is left out of the
    // combined — not read recently, just joined, prior too old or its basis
    // changed; `weekStatus` says which.
    const fk = platformKey; // already folded at load (_aliasMetricPlatformKeys)
    const wp = weekByPlatform.get(fk);
    const lbp = lbpByPlatform.get(fk) || null;
    const week = lbp ? lbp.gain : null;
    const w = st.weekly || {};
    let weekStatus = null;
    if (week == null) {
      const nc = (w.notCaptured || []).find((x) => x.platform === fk);
      const jn = (w.joined || []).find((x) => x.platform === fk);
      const bc = (w.basisChanged || []).find((x) => x.platform === fk);
      const uc = (w.unconfirmed || []).find((x) => x.platform === fk);
      const po = (w.priorTooOld || []).find((x) => x.platform === fk);
      if (nc) weekStatus = { kind: 'notCaptured', date: nc.lastCapture };
      else if (uc) weekStatus = { kind: 'unconfirmed', date: uc.date, value: uc.value, held: uc.held };
      else if (bc) weekStatus = { kind: 'basisChanged', date: bc.date, previous: bc.previous, previousDate: bc.previousDate };
      else if (po) weekStatus = { kind: 'priorTooOld', date: po.date, priorDate: po.priorDate, spanDays: po.spanDays };
      else if (jn) weekStatus = { kind: 'joined', date: jn.date };
    }
    const basisChange = _latestBasisChange(ps);
    return {
      platformKey,
      total,
      week,
      // The span `week` covers and its per-7-day rate (print "≈" when the
      // span is not 7 days); the platform's own data-through day.
      weekSpanDays: lbp ? lbp.spanDays : null,
      weekPerWeek: lbp ? lbp.perWeek : null,
      weekFromDate: lbp ? lbp.fromDate : null,
      dataThrough: wp ? wp.dataThrough : null,
      ...(weekStatus ? { weekStatus } : {}),
      // Apple restatement: the earlier, higher reading `total` replaced.
      ...(basisChange ? { basisChange } : {}),
      // Apple drop awaiting its next capture: `total` is the held level.
      ...(_latestUnconfirmedDrop(ps) ? { unconfirmedDrop: _latestUnconfirmedDrop(ps) } : {}),
      // Last NON-NULL reading across the platform's points, as for `streams`.
      saves: _lastNonNull(ps, 'saves'),
      playlists: _lastNonNull(ps, 'playlist_adds'),
      shazams: _lastNonNull(ps, 'shazams'),
      purchases: _lastNonNull(ps, 'purchases'),
      // Provenance of the SAME row `total` came from (the anchor), not the
      // literal latest row, which may hold no cumulative reading.
      source: anchor ? (legacySourceWord(anchor) || null) : null,
    };
  });

  // Roll-up "Total" row across platforms.
  const totalRow = {
    total: catalogTotal,
    // The combined gain (= combinedGain.gain): Σ the table's `week` column.
    week: gainAll.gain,
    combinedGain: gainAll,
    combinedLifetime: st.combinedLifetime,
    weekly: st.weekly,
    saves: _sumDefined(table, 'saves'),
    playlists: _sumDefined(table, 'playlists'),
    shazams: _sumDefined(table, 'shazams'),
    purchases: _sumDefined(table, 'purchases'),
    source: null,
  };

  const summary = [
    {
      label: 'Total streams',
      value: catalogTotal,
      delta: gainAll.gain,
      deltaPct: gainAll.pct,
      deltaPctReason: gainAll.pctReason || null,
      // Earliest prior day among the included platforms ("since Sep 26").
      anchorDate: gainAll.fromDate || null,
      combinedLifetime: st.combinedLifetime,
      combinedGain: gainAll,
      lifetimeByPlatform: st.lifetimeByPlatform,
    },
    {
      label: 'Spotify saves',
      value: totalRow.saves,
      delta: null,
    },
    {
      label: 'Playlist adds',
      value: totalRow.playlists,
      delta: null,
    },
    {
      label: 'Shazams',
      value: totalRow.shazams,
      delta: null,
    },
  ];

  // Same lanes; a calendar-week ledger ending on this release's newest capture.
  const history = _weeklyHistory(captures, totalsByCapture, measuredCaptures, lanes);

  // Signals + availability. Demographics/geo are NOT computed for a single
  // release (group pages still compute them).

  // Catalog base platforms = distinct normalized base keys from THIS release's points.
  const catalogBasePlatforms = Array.from(
    new Set(points.map(p => _basePlatform(p.platform_key)))
  ).sort();

  // signals: per-base-platform latest metric signals for this release.
  const signals = _buildSignals(points);

  // availability: capability matrix × catalog platforms (no audience data here).
  const availability = _buildAvailability(catalogBasePlatforms, null, null);

  return {
    id: release.id,
    title: release.title,
    releaseType: release.release_type || null,
    releaseDate: release.release_date || null,
    isrc: _parsePayload(release.payload_json).isrc || null,
    artworkUrl: _artworkUrl(release.payload_json),
    summary,
    chart: { xLabels: captures, series },
    table,
    total: totalRow,
    weekly: st.weekly,
    // numbers-17 U2: the explicit combined fields.
    combinedLifetime: st.combinedLifetime,
    combinedGain: gainAll,
    lifetimeByPlatform: st.lifetimeByPlatform,
    tracksCoverage: st.tracksCoverage,
    history,
    // history[0].delta is the shared-end-day ledger, NOT the headline gain.
    historyMayDifferFromHeadline: _historyDiffersFromHeadline(history, gainAll.gain),
    demographics: null,   // not computed on the single-release path
    geo: null,
    signals,
    insights: loadReleaseInsights(accountId, releaseId),
    releaseSources: loadReleaseSources(accountId, releaseId),
    availability,
  };
}

// Frozen EMPTY for the artist-level streams-by-service series (the Trends
// "Streams" metric). Mirrors the trends read model's platforms[] shape so the
// Trends adapter pipeline (geometry/legend/table) stays metric-agnostic.
const EMPTY_STREAMS = Object.freeze({ artist: null, platforms: Object.freeze([]) });

/**
 * loadStreamsByService(accountId, opts?) → { artist, platforms }
 *
 * Artist-level streams TIME SERIES per streaming service, aggregated from every
 * release's release_metric_points. For each service it produces one point per
 * capture DAY whose value is the catalog total on that day — the sum across the
 * account's releases of each release's most-recent (carried-forward) cumulative
 * streams for that service. This is the time-series analog of loadDiscography's
 * `sourceMix` (which is just the latest instant).
 *
 * STREAMING IS ARTIST-LEVEL — opts.personaId is intentionally ignored (personas
 * are a social-only layer; see CLAUDE.md). Only services that actually appear in
 * release_metric_points show up ("discography-only platforms"). Each platform
 * entry matches the trends platforms[] shape: { platformKey, basePlatform, label,
 * username, profileUrl, currentValue, firstValue, changePct, points:[{date,value}] }.
 * Returns a frozen EMPTY spread when the DB is unavailable or the account is
 * missing/archived.
 */
function loadStreamsByService(accountId, _opts) {
  const db = tryDb();
  if (!db) return { ...EMPTY_STREAMS };

  const account = db.prepare(
    'SELECT id, name FROM accounts WHERE id = ? AND archived_at IS NULL'
  ).get(accountId);
  if (!account) return { ...EMPTY_STREAMS };

  // Every metric point for the account's releases, ordered so each
  // (platform, capture) group is contiguous and ASC by captured_at.
  const rawRows = _aliasMetricPlatformKeys(db.prepare(`
    SELECT rmp.platform_key AS platform_key,
           rmp.captured_at  AS captured_at,
           rmp.streams      AS streams,
           rmp.release_id   AS release_id,
           rmp.source       AS source,
           rmp.payload_json AS payload_json
      FROM release_metric_points rmp
      JOIN releases r ON r.id = rmp.release_id
     WHERE r.account_id = ?
     ORDER BY rmp.platform_key, rmp.captured_at ASC
  `).all(accountId));
  // Normalize each release's own series with the read model's one rule
  // (running-max clamp; Apple split by basis, latest reading wins on a
  // restatement). Grouped per (release, platform) so one release can never
  // leak into another; row order (platform, captured_at) is preserved.
  const rows = (() => {
    const groups = new Map();
    for (let i = 0; i < rawRows.length; i++) {
      const k = `${rawRows[i].release_id}\u0000${rawRows[i].platform_key}`;
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(i);
    }
    const out = rawRows.slice();
    const appleVerdicts = weeklyStreams.appleDropVerdicts(rawRows);
    for (const idxs of groups.values()) {
      const norm = _normalizeStreams(idxs.map((i) => rawRows[i]), { appleVerdicts });
      idxs.forEach((i, j) => { out[i] = norm[j]; });
    }
    return out;
  })();

  // Group rows by platform; within a platform, walk capture instants forward
  // carrying each RELEASE's latest cumulative streams so the catalog total at a
  // given instant reflects every release's lifetime total (not just the ones
  // refreshed that instant). Collapse to one point per DAY (keep the latest
  // capture that day) so the series aligns with the day-keyed follower/listener
  // series and the adapter's Daily/Weekly/Monthly bucketing.
  const byPlatform = new Map(); // platform_key -> [rows]
  for (const row of rows) {
    if (!byPlatform.has(row.platform_key)) byPlatform.set(row.platform_key, []);
    byPlatform.get(row.platform_key).push(row);
  }

  const platforms = [];
  for (const [platformKey, platRows] of byPlatform.entries()) {
    // Distinct capture instants for this platform, ASC.
    const captures = [];
    const seen = new Set();
    const rowsByCapture = new Map();
    for (const r of platRows) {
      if (!seen.has(r.captured_at)) { seen.add(r.captured_at); captures.push(r.captured_at); }
      if (!rowsByCapture.has(r.captured_at)) rowsByCapture.set(r.captured_at, []);
      rowsByCapture.get(r.captured_at).push(r);
    }
    captures.sort(); // ISO sorts chronologically

    const releaseLatest = new Map(); // release_id -> latest cumulative streams
    const totalByDay = new Map();    // YYYY-MM-DD -> catalog total at that day's latest capture
    // Earliest DAY with a real reading per release, so changePct can tell a
    // release entering tracking from one already tracked growing.
    const releaseFirstDay = new Map(); // release_id -> earliest 'YYYY-MM-DD' with a real reading
    const releaseFirstValue = new Map(); // release_id -> value at the end of its first day
    // Releases whose basis changed (Apple restatement / source switch) after
    // they entered: their change across the break is not growth.
    const releaseBasisChanged = new Map(); // release_id -> { date, previous, value }
    for (const cap of captures) {
      const day = String(cap).slice(0, 10);
      for (const r of (rowsByCapture.get(cap) || [])) {
        const s = _num(r.streams);
        // Values are already normalized per release (running-max clamp, Apple
        // basis split), so the latest real reading is the release's total.
        if (s != null) {
          releaseLatest.set(r.release_id, s);
          if (!releaseFirstDay.has(r.release_id)) releaseFirstDay.set(r.release_id, day);
          if (releaseFirstDay.get(r.release_id) === day) releaseFirstValue.set(r.release_id, s);
          else if (r.basisChange) {
            releaseBasisChanged.set(r.release_id, { date: day, previous: r.basisChange.previous, value: s });
          }
        }
      }
      let total = 0;
      for (const v of releaseLatest.values()) total += v;
      // Day key; a later capture the same day overwrites (latest cumulative wins).
      totalByDay.set(day, total);
    }

    const points = Array.from(totalByDay.entries())
      .map(([date, value]) => ({ date, value }))
      .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    if (points.length === 0) continue;

    const currentValue = points[points.length - 1].value;
    const firstValue = points[0].value;
    const firstDay = points[0].date;

    // A release first captured mid-series adds its whole baseline in one step:
    // that is ENTERING TRACKING, not catalog growth. So only releases already
    // tracked on firstDay (exactly the set `firstValue` sums) feed changePct;
    // later entrants are disclosed via `trackingStarted`, as _safeWeeklyDelta
    // does per release.
    const trackingStarted = [];
    const basisChanged = [];
    let organicCurrent = 0;
    let organicFirst = firstValue;
    for (const [releaseId, firstDayForRelease] of releaseFirstDay.entries()) {
      if (firstDayForRelease > firstDay) {
        trackingStarted.push({
          releaseId,
          date: firstDayForRelease,
          baseline: releaseLatest.get(releaseId),
        });
        continue;
      }
      const bc = releaseBasisChanged.get(releaseId);
      if (bc) {
        // Measured across a basis break: out of BOTH sides of changePct.
        basisChanged.push({ releaseId, ...bc });
        organicFirst -= releaseFirstValue.get(releaseId) || 0;
        continue;
      }
      organicCurrent += releaseLatest.get(releaseId) || 0;
    }
    const changePct = points.length >= 2 ? _pctChange(organicCurrent, organicFirst) : null;

    platforms.push({
      platformKey,
      basePlatform: platformKey,
      label: null,
      username: null,
      profileUrl: null,
      currentValue,
      firstValue,
      changePct,
      // Releases that entered tracking after firstDay: counted in
      // currentValue, excluded from changePct.
      trackingStarted,
      // Releases whose basis changed after firstDay (Apple restatement):
      // counted in currentValue at their latest reading, excluded from
      // changePct. [{releaseId, date, previous, value}]
      ...(basisChanged.length ? { basisChanged } : {}),
      points,
    });
  }

  // Largest current catalog first (matches the trends followers ordering).
  platforms.sort((a, b) => b.currentValue - a.currentValue
    || (a.platformKey < b.platformKey ? -1 : a.platformKey > b.platformKey ? 1 : 0));

  return { artist: { id: account.id, name: account.name }, platforms };
}

// Pull a usable artwork URL out of a release's payload_json. Returns null on
// empty/invalid JSON or a missing/blank artworkUrl so the renderer falls back
// to the initials tile (never a fabricated cover).
// 2026-09-27 optimize-16 covers: provenance of the cover for the release
// page's ••• menu ("found automatically · Not this cover", "Use suggested").
function _artworkMeta(payloadJson) {
  try {
    const p = payloadJson ? JSON.parse(payloadJson) : null;
    if (!p || typeof p !== 'object') return { artworkSource: null, artworkSuggestion: null };
    const src = typeof p.artworkSource === 'string' ? p.artworkSource : null;
    const sug = p.artworkSuggestion && typeof p.artworkSuggestion === 'object' ? p.artworkSuggestion : null;
    return { artworkSource: src, artworkSuggestion: sug };
  } catch (_) { return { artworkSource: null, artworkSuggestion: null }; }
}

function _artworkUrl(payloadJson) {
  if (!payloadJson) return null;
  try {
    const p = JSON.parse(payloadJson);
    return p && typeof p.artworkUrl === 'string' && p.artworkUrl ? p.artworkUrl : null;
  } catch (_) {
    return null;
  }
}

// Sum a numeric field across table rows, returning null when no row carried a
// value (so the renderer can show "—" instead of a fabricated 0).
function _sumDefined(rows, field) {
  let sum = 0;
  let any = false;
  for (const r of rows) {
    if (r[field] != null) { sum += r[field]; any = true; }
  }
  return any ? sum : null;
}

// Most recent NON-NULL value of an aux column across ASC `rows`, so a
// null-aux latest capture does not drop an earlier reading.
function _lastNonNull(rows, field) {
  for (let i = rows.length - 1; i >= 0; i--) {
    const v = _num(rows[i][field]);
    if (v != null) return v;
  }
  return null;
}

module.exports = {
  loadDiscography,
  loadReleaseDetail,
  loadReleaseInsights,
  loadReleaseSources,
  loadReleaseSourceWindows,
  loadReleaseSourceWindowsForReleases,
  loadStreamsByService,
  EMPTY_DISCOGRAPHY,
  EMPTY_RELEASE_DETAIL,
  EMPTY_STREAMS,
  // Shared so trends-hub aliases youtubemusic→youtube identically (else the
  // same YouTube curve is double-counted under two keys).
  _aliasMetricPlatformKeys,
  METRIC_PLATFORM_ALIASES,
  // Exported so tests can pin the young-guard boundary directly.
  YOUNG_SUBJECT_WINDOW_MULTIPLE,
  _isYoungForWindow,
  _isThinHistoryForWindow,
  _guardYoungPct,
  // The legacy keep-the-max clamp (tests only; see its header comment).
  _monotonicizeStreams,
  // The basis-aware normalizer + artist-wide Apple verdicts, for outbound
  // surfaces (sheets-sync, stream-lift) that must share this read model's
  // one definition (r1 2026-09-25 optimize-16).
  _normalizeStreams,
  _accountAppleVerdicts,
};
