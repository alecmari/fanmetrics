'use strict';

// D18 corrections seam: daily_snapshots is read RAW here by design only for the newest day (allow-list: tests/opt-b5b-corrected-everywhere.test.js); followers_source tiers read through snapshotsFrom so a corrected cell ranks 'manual'.

// Trends-hub read model (3.6 — Trends becomes the cross-domain comparison hub).
//
// ONE call returns a time-bucketed series for every comparable metric in the
// app, so the Trends screen can overlay social, streaming and playlisting
// metrics on a single timeline:
//
//   loadTrendsHub(accountId, { personaId?, rangeDays, group }) → {
//     artist, rangeStart, rangeEnd, rangeDays, group,
//     metrics: {
//       followers:        { perPlatform: [...] } | { empty:true, reason },
//       engagement:       { perPlatform: [...] } | { empty:true, reason },
//       postViews:        { perPlatform: [...] } | { empty:true, reason },
//       postsPublished:   { perPlatform: [...] } | { empty:true, reason },
//       streamsTotal:     { points: [...] }      | { empty:true, reason },
//       streamsPerPlatform:{ perPlatform: [...] } | { empty:true, reason },
//       monthlyListeners: { perPlatform: [...] } | { empty:true, reason },
//       pitchesSent:      { points: [...] }      | { empty:true, reason },
//       pitchesAccepted:  { points: [...] }      | { empty:true, reason },
//     },
//     markers: { releases: [...], milestones: [...] },
//     modules: { placementImpact, releaseLift },
//   }
//
// Composition over duplication: followers / monthly listeners reuse the
// EXISTING trends read model (loadTrends — despiked, persona-scoped,
// anchored on MAX(snapshot_date)); catalog streams reuse loadStreamsByService
// (the discography differencing semantics: per-release carry-forward +
// cumulative-monotonic clamp). This file never re-implements either pipeline —
// it buckets/differences their public output.
//
// Persona scope: SOCIAL metrics only (followers, engagement, postViews —
// via the shared _persona-scope helper). Streaming, playlisting, releases and
// milestones are ARTIST-LEVEL (CLAUDE.md: personas are a social-only layer).
//
// Bucketing: 'daily' | 'weekly' | 'monthly'. All boundary math is on UTC
// calendar dates (the same DST-safe posture as the existing read models and
// renderer/social/screens/trends/adapter.js — weekBucketKey/monthBucketKey are
// duplicated here minimally because the renderer helpers are ESM and the
// backend is CJS; the renderer file is the source of truth for the semantics).
//   - LEVEL metrics (followers, monthly listeners): last value in bucket.
//   - FLOW metrics (engagement, views, stream deltas, pitches): sum per bucket.
//
// Honest empties: a metric with no data returns { empty:true, reason } —
// absent is NEVER rendered as zero.

const { tryDb } = require('../db/helpers/db-safe');
const { getBasePlatform } = require('../db/helpers/platform');
const { isRoundedService, streamingPlatformLabel } = require('./presentation/platform-registry');
const { resolvePersonaPlatformKeys, personaPlatformClause } = require('./_persona-scope');
// FB-SAWTOOTH (chart series): follower-source quality ranks — the same authority
// the Dashboard Δ7d guard (_sourceRank in dashboard-read-model.js:16-25) and the
// write-model no-clobber precedence use. Facebook lands on different quality
// tiers on different days (exact og_likes 13,602 vs rounded "13K"→13000), which
// paints a sawtooth on every followers line. The Dashboard KPI was fixed to
// refuse cross-tier differencing; here we apply the same philosophy to the
// CHART SERIES so the plotted line is honest (see _followerSourceRanks below).
const { SOURCE_RANK } = require('../../store/shared/analytics-entry');
const { snapshotsFrom, correctedCol, isCorrected } = require('./_effective-snapshots');
// FU-IMPORT F2: a row the history import wrote (payload source imported / backfill)
// ranks BELOW every capture, so it never takes part in the best-tier selection.
const { IMPORT_PROVENANCE } = require('../import/history/preview');
const { measuredViews } = require('./_metric-capability');
// 1.9 Plan E task 7 (B9): every per-platform entry carries the facts of the
// newest reading behind its number (null when no single reading is behind it).
const {
  sourceFactsForReading, sourceFactsForSnapshot, sourceFactsForPostPoint, peerLabels,
} = require('./presentation/source-facts');
const { loadTrends } = require('./trends-read-model');
const {
  loadStreamsByService, _aliasMetricPlatformKeys, _normalizeStreams, _accountAppleVerdicts,
} = require('./discography-read-model');
const { loadMilestones } = require('./milestones-read-model');
const { groupReleaseMarkers } = require('./_group-release-markers');
const { parsePitchDate } = require('./_pitch-date');
// D5 (2026-09-25 optimize-16 w2pre): one row per real pitch, like loadPlaylisting.
const { uniquePitchRows } = require('./_pitch-dedupe');
// DEEP-055: single source of truth for DAY_MS + isoDateNDaysBefore (was a local
// ms-arithmetic copy that diverged from trends-read-model's setUTCDate copy on
// edge cases). All call sites here pass 10-char ISO dates, for which the shared
// helper is byte-for-byte identical to the old local one. Keep the local name.
// 2026-09-27 optimize-16 D13: Central is the one day basis (display default).
const { DAY_MS, isoDateNDaysBefore: _isoDateNDaysBefore, centralDayKey, centralTodayKey, centralDaySql } = require('./_date-utils');

const EMPTY_HUB = Object.freeze({
  artist: null,
  rangeStart: null,
  rangeEnd: null,
  rangeDays: 90,
  group: 'daily',
  metrics: Object.freeze({}),
  markers: Object.freeze({ releases: Object.freeze([]), milestones: Object.freeze([]) }),
  modules: Object.freeze({}),
});


function _emptyMetric(reason) {
  return { empty: true, reason };
}

// ── UTC date helpers (mirrors renderer/social/screens/trends/adapter.js) ─────
// All bucket boundaries are computed on the UTC calendar so a daylight-saving
// transition can't shift a point into the neighbouring week/month.

function _dateMs(dateStr) {
  if (!dateStr) return NaN;
  const s = String(dateStr).length <= 10 ? `${dateStr}T00:00:00Z` : dateStr;
  return new Date(s).getTime();
}

function _isoDateNDaysAfter(refDateStr, days) {
  return _isoDateNDaysBefore(refDateStr, -days);
}

function _todayIsoDate() {
  return centralTodayKey(); // 2026-09-27 optimize-16 D13: Central "today"
}

// ISO-week boundary: the Monday (UTC) of the week containing `dateStr`.
// 2026-09-27 optimize-16 D13: an instant is first filed on its Central day;
// the Monday/1st arithmetic then runs on that day string.
function weekBucketKey(dateStr) {
  const t = _dateMs(centralDayKey(dateStr) || dateStr);
  if (!Number.isFinite(t)) return String(dateStr || '');
  const d = new Date(t);
  const dow = (d.getUTCDay() + 6) % 7; // Monday = 0
  d.setUTCDate(d.getUTCDate() - dow);
  return d.toISOString().slice(0, 10);
}

// Calendar-month boundary: the first day (UTC) of the month containing dateStr.
function monthBucketKey(dateStr) {
  const t = _dateMs(centralDayKey(dateStr) || dateStr);
  if (!Number.isFinite(t)) return String(dateStr || '');
  const d = new Date(t);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-01`;
}

function _bucketKeyFn(group) {
  if (group === 'weekly') return weekBucketKey;
  if (group === 'monthly') return monthBucketKey;
  return (d) => centralDayKey(d) || String(d).slice(0, 10);
}

// Collapse an ascending [{date,value}] series to one point per bucket.
//   mode 'last' → LEVEL metric (closing value represents the bucket)
//   mode 'sum'  → FLOW metric (bucket total)
// FU-IMPORT F3 (rev 1): in 'last' mode the closing reading's provenance rides
// along — `approx: true` (a K/M figure the history import only knew rounded)
// and `imported: true` (a file's figure, source 'imported') — only when true,
// so every other point keeps its exact {date, value} shape.
function bucketPoints(points, group, mode) {
  const pts = Array.isArray(points) ? points : [];
  const keyOf = _bucketKeyFn(group);
  const byBucket = new Map();
  const marks = new Map(); // 'last' mode: bucket → the closing point's provenance marks
  for (const pt of pts) {
    if (!pt || !pt.date) continue;
    const key = keyOf(pt.date);
    // Screen ABSENCE before coercion: Number(null) is 0 and Number('') is 0, so
    // an isFinite() test on the coerced value alone turns a MISSING capture
    // into a measured zero — and in 'last' mode that fabricated 0 becomes the
    // bucket's closing LEVEL, i.e. a phantom collapse to zero. Absence is
    // dropped here, exactly as _interval-stats.js does.
    if (pt.value === null || pt.value === undefined || pt.value === '') continue;
    const v = Number(pt.value);
    if (!Number.isFinite(v)) continue;
    if (mode === 'sum') byBucket.set(key, (byBucket.get(key) || 0) + v);
    else {
      byBucket.set(key, v); // ascending input → last write wins
      const m = {};
      if (pt.approx === true) m.approx = true;
      if (pt.source === 'imported') m.imported = true;
      marks.set(key, m);
    }
  }
  return Array.from(byBucket.entries())
    .map(([date, value]) => ({ date, value, ...(marks.get(date) || {}) }))
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

function _normalizeRangeDays(value) {
  if (value === null || value === undefined) return 90;
  if (value === 'all' || value === 0 || value === '0') return 0;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return 90;
  return Math.floor(n);
}

function _normalizeGroup(value) {
  return (value === 'weekly' || value === 'monthly') ? value : 'daily';
}

// Slice an ascending [{date,value}] series to [start, end] (inclusive, ISO
// date strings; null start = no lower bound).
function _sliceWindow(points, start, end) {
  return points.filter((pt) => {
    const d = String(pt.date).slice(0, 10);
    if (start && d < start) return false;
    if (end && d > end) return false;
    return true;
  });
}

// Carry-forward level lookup: the last known value at or before `date`, from
// an ascending [{date,value}] LEVEL series. Returns null when no sample exists
// at or before that date (no back-fill — honest "unknown before tracking").
function _levelAt(points, date) {
  let last = null;
  for (const pt of points) {
    if (String(pt.date).slice(0, 10) > date) break;
    last = Number(pt.value);
  }
  return last;
}

// ── Streams differencing ─────────────────────────────────────────────────────
//
// TEMPORAL TYPE (declared for consumers; see correlation-read-model.js's
// METRIC_TEMPORAL_TYPE): the output of this function is FLOW-CENSORED. Each
// emitted point's value ALREADY ACCRUED over the interval since the previous
// emitted point — it is a difference, not a level. Any consumer that differences
// it again is taking a SECOND difference of a level, which is what the
// 2026-08-27 engine audit found computeLeadLag doing. This comment is the
// contract; nothing here changes.
//
// loadStreamsByService returns per-service CUMULATIVE catalog levels (one point
// per capture day, carry-forward + monotonic per release — the discography
// differencing semantics). The hub turns those levels into PER-BUCKET DELTAS:
//   delta(bucket) = level(end of bucket) − level(end of previous bucket)
// using the last capture at or before each boundary (carry-forward), with the
// window's baseline taken from the last capture at or before rangeStart so the
// first bucket isn't credited with the platform's lifetime total. Buckets
// before the first capture are omitted (absent ≠ zero); buckets between
// captures difference to 0 (the accrual lands on the bucket where the next
// capture is observed — inherent to snapshot differencing, documented in
// docs/release-3.6/TRENDS-HUB.md).
function _streamDeltas(levelPoints, rangeStart, rangeEnd, group) {
  const allPoints = Array.isArray(levelPoints) ? levelPoints : [];
  const inWindow = _sliceWindow(allPoints, rangeStart, rangeEnd);
  const bucketed = bucketPoints(inWindow, group, 'last'); // closing level per bucket
  // Baseline: last level strictly BEFORE the window (null when the window
  // starts at/before the first capture → the first in-window bucket has no
  // defined delta and is dropped, never fabricated as "lifetime total").
  const baseline = rangeStart ? _levelAt(levelPoints, _isoDateNDaysBefore(rangeStart, 1)) : null;
  const out = [];
  let prev = baseline;
  for (const pt of bucketed) {
    if (prev != null) out.push({ date: pt.date, value: Math.max(0, pt.value - prev) });
    prev = pt.value;
  }
  // CSU-1 / through-line A: levelCurrent must be the CARRY-FORWARD catalog level
  // at rangeEnd (the last capture at or before rangeEnd, INCLUDING captures that
  // predate rangeStart). Deriving it from the last in-window bucket understated
  // the catalog in narrow windows: a platform whose last capture predates
  // rangeStart had no in-window bucket and contributed 0, so Σ levelCurrent fell
  // short of the Dashboard/Discography catalog total. levelFirst mirrors this as
  // the carry-forward level at rangeStart − 1 (the window baseline), or the
  // earliest known level when no rangeStart (All range).
  const levelCurrent = rangeEnd
    ? _levelAt(allPoints, String(rangeEnd).slice(0, 10))
    : (allPoints.length ? Number(allPoints[allPoints.length - 1].value) : null);
  const levelFirst = rangeStart
    ? baseline
    : (allPoints.length ? Number(allPoints[0].value) : null);
  return {
    points: out,
    levelFirst,
    levelCurrent,
  };
}

// TRND-03: base platforms whose `posts` rows are streaming tracks/releases, not
// content (reel/post/video). Mirrors renderer/social/adapters/post-history-
// adapter.js `classifyContent`'s exclusion list byte-for-byte so the hub's
// Content metric and the classic Content metric never disagree on scope.
const STREAMING_POST_BASES = new Set(['spotify', 'soundcloud', 'youtubemusic', 'applemusic', 'apple', 'amazon', 'pandora']);

// ── Posts: engagement + views per platform per bucket ───────────────────────
//
// TEMPORAL TYPE (declared for consumers; see correlation-read-model.js's
// METRIC_TEMPORAL_TYPE): the output of this function is FLOW-EXACT. A point's
// date is a post's own publish date — known exactly, not censored across a
// capture gap — and its value is a per-day publishing COHORT (that day's posts,
// carrying their LATEST captured metrics). The day-over-day change between two
// such cohorts is not the movement of anything, so a consumer must never
// difference this series; the 2026-08-27 engine audit found computeLeadLag
// doing exactly that. This comment is the contract; nothing here changes.
//
// Flow semantics matching the renderer's Content metric: a post contributes to
// the bucket containing its published_at date; its metrics are the LATEST
// post_metric_points capture (same "mp = latest point per post" join as
// post-history-read-model.js). Persona-scoped via the shared clause.
function _postFlows(db, accountId, personaKeys, rangeStart, rangeEnd) {
  const clause = personaPlatformClause(personaKeys, 'p');
  // 2026-09-27 optimize-16 D13: a post's day is its Central day.
  const pubDay = centralDaySql(db, 'p.published_at');
  const startClause = rangeStart ? ` AND ${pubDay} >= ?` : '';
  const startParams = rangeStart ? [rangeStart] : [];
  const rows = db.prepare(`
    SELECT p.platform_key                   AS platform_key,
           p.base_platform                  AS base_platform,
           p.post_type                      AS post_type,
           p.url                            AS url,
           ${pubDay}                        AS day,
           COALESCE(mp.likes, 0)            AS likes,
           COALESCE(mp.comments, 0)         AS comments,
           mp.views                         AS views,
           mp.captured_at                   AS mp_captured_at,
           mp.payload_json                  AS mp_payload_json
      FROM posts p
      LEFT JOIN (
        SELECT pm.post_id, pm.likes, pm.comments, pm.views, pm.captured_at, pm.payload_json
          FROM post_metric_points pm
          JOIN (SELECT post_id, MAX(captured_at) AS latest
                  FROM post_metric_points
                 WHERE account_id = ?
                 GROUP BY post_id) latest
            ON latest.post_id = pm.post_id AND latest.latest = pm.captured_at
      ) mp ON mp.post_id = p.id
     WHERE p.account_id = ?${clause.sql}
       AND p.deleted_at IS NULL
       AND p.published_at IS NOT NULL${startClause}
       AND ${pubDay} <= ?
     ORDER BY p.published_at ASC
  `).all(accountId, accountId, ...clause.params, ...startParams, rangeEnd);

  // platformKey → { basePlatform, engagement: Map<day,sum>, views: Map<day,sum>, anyViews }
  const byPlatform = new Map();
  for (const r of rows) {
    if (!r.day) continue;
    // TRND-03: streaming-service rows in `posts` (soundcloud track uploads, etc.)
    // are NOT "content" by the renderer's own classifyContent rule (see
    // renderer/social/adapters/post-history-adapter.js) — they're tracks/
    // releases, not reel/post/video content. Mirror that exclusion list here so
    // the hub's Content metric can never surface a platform the classic Content
    // metric would drop.
    if (STREAMING_POST_BASES.has(getBasePlatform(r.base_platform || ''))) continue;
    let bucket = byPlatform.get(r.platform_key);
    if (!bucket) {
      bucket = { basePlatform: r.base_platform, engagement: new Map(), views: new Map(), count: new Map(), anyViews: false,
        newestPoint: null, newestViewPoint: null };
      byPlatform.set(r.platform_key, bucket);
    }
    // B9: the newest metric reading behind this platform's flows.
    const mpRow = r.mp_captured_at ? { captured_at: r.mp_captured_at, payload_json: r.mp_payload_json } : null;
    if (mpRow && (!bucket.newestPoint || mpRow.captured_at > bucket.newestPoint.captured_at)) bucket.newestPoint = mpRow;
    const eng = Number(r.likes || 0) + Number(r.comments || 0);
    bucket.engagement.set(r.day, (bucket.engagement.get(r.day) || 0) + eng);
    bucket.count.set(r.day, (bucket.count.get(r.day) || 0) + 1);
    // HARD-008 / HARD-019: only MEASURED views enter the flow. `measuredViews`
    // is the one shared capability call — it rejects platforms with no
    // impression metric (bluesky), post shapes that cannot report one (IG static
    // images, FB photo/text posts), and the fabricated 0 a failed read leaves on
    // a lifetime counter. Charting any of those drew a flow line out of zeros.
    const base = getBasePlatform(r.base_platform || '');
    const v = measuredViews({ base_platform: base, post_type: r.post_type, url: r.url, views: r.views });
    if (v != null) {
      bucket.views.set(r.day, (bucket.views.get(r.day) || 0) + v);
      bucket.anyViews = true;
      if (mpRow && (!bucket.newestViewPoint || mpRow.captured_at > bucket.newestViewPoint.captured_at)) bucket.newestViewPoint = mpRow;
    }
  }
  return byPlatform;
}

function _mapToPoints(dayMap) {
  return Array.from(dayMap.entries())
    .map(([date, value]) => ({ date, value }))
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

// ── Pitch outcomes per bucket ────────────────────────────────────────────────
// Sent: count of pitches by date_pitched. Accepted: count of status='accepted'
// by date_resolved (the day the placement landed). Artist-level.
//
// TRENDS-FUNNEL-COUNT: the funnel HEADLINE (sentTotal / acceptedTotal) is the
// CANONICAL count — every pitch row / every status='accepted' row — matching
// loadPlaylisting's "Total pitched" and "Placements" exactly. The date-bucketed
// `sent`/`accepted` series are ONLY the in-window chart line and are SMALLER on
// purpose: they drop undated pitches (empty/NULL date_pitched) and acceptances
// whose date_resolved is a non-ISO string ("Oct 03, 2025") that fails the
// lexical window compare. Headlining the bucketed sum understated the funnel
// (e.g. 176/47 vs the canonical 246/59). The canonical totals are window-
// INDEPENDENT (a placement is a placement regardless of the chart range), so we
// count them from the FULL row-set, not the range-clamped SQL.
function _pitchFlows(db, accountId, rangeStart, rangeEnd, group) {
  // Canonical totals come from the FULL row-set (no date filter) so they match
  // loadPlaylisting. We deliberately do NOT push the rangeStart lower-bound into
  // SQL anymore: the previous filter was safe for the bucketed series but would
  // undercount the canonical totals (it dropped rows pitched before the window).
  // D5 (2026-09-25 optimize-16 w2pre): fold re-capture twins so sentTotal /
  // acceptedTotal still equal loadPlaylisting's Total pitched / Placements.
  const rows = uniquePitchRows(db.prepare(`
    SELECT id, platform_key, curator_name, playlist_name, track_title, status,
           date_pitched, date_resolved, release_id, payload_json, feedback
      FROM pitch_submissions
     WHERE account_id = ?
  `).all(accountId));

  const sent = [];
  const accepted = [];
  let sentTotal = 0;       // canonical: every pitch row (== loadPlaylisting totalPitched)
  let acceptedTotal = 0;   // canonical: every status='accepted' row (== placements)
  for (const r of rows) {
    sentTotal += 1;
    // Treat empty-string date_pitched as undated (same as NULL): it has no place
    // on the timeline but still counts toward the canonical total.
    const pitched = r.date_pitched ? String(r.date_pitched).slice(0, 10) : null;
    if (pitched && (!rangeStart || pitched >= rangeStart) && pitched <= rangeEnd) {
      sent.push({ date: pitched, value: 1 });
    }
    if (r.status === 'accepted') {
      acceptedTotal += 1;
      // Only ISO-dated acceptances that fall in-window land on the chart line.
      // Non-ISO date_resolved ("Oct 03, 2025") fails the lexical compare and is
      // dropped from the SERIES only — it still counts in acceptedTotal above.
      if (r.date_resolved) {
        const resolved = String(r.date_resolved).slice(0, 10);
        if ((!rangeStart || resolved >= rangeStart) && resolved <= rangeEnd) {
          accepted.push({ date: resolved, value: 1 });
        }
      }
    }
  }
  sent.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  accepted.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  return {
    anyRows: rows.length > 0,
    sent: bucketPoints(sent, group, 'sum'),
    accepted: bucketPoints(accepted, group, 'sum'),
    sentTotal,
    acceptedTotal,
  };
}

// ── Module: placement impact ─────────────────────────────────────────────────
// For accepted pitches resolved inside the hub window: catalog streams in the
// 14 days AFTER the placement date vs the 14 days BEFORE it, for the release
// matched by track title. Plain comparison, never a causal claim.
//
// Stream basis: the matched release's SPOTIFY cumulative series when present
// (placements are Spotify playlists), else the release's all-service catalog
// series; the basis is surfaced per row so the renderer can label it honestly.
// Window math on the carry-forward cumulative level L(d):
//   before = L(d) − L(d−14)        after = L(min(d+14, lastCapture)) − L(d)
// A side with no defined boundary level (no capture at or before the start of
// its window) is null — honest "unknown", never 0. afterDays < 14 marks a
// still-accruing window.
const PLACEMENT_WINDOW_DAYS = 14;
// 2026-09-24 optimize-16 (#32): the loop used to stop after the 12 newest
// in-window acceptances and the 6th row — both silently. Every in-window
// acceptance is now considered and every comparable row returned; the counts
// below say exactly which acceptances did not become a row and why.

function _releaseLevelSeries(points, appleVerdicts) {
  // points: ascending release_metric_points rows for ONE release and ONE
  // platform. Collapse to one cumulative level per day for DIFFERENCING
  // (placement impact, release lift — every consumer here only subtracts two
  // levels).
  //
  // 2026-09-25 optimize-16 w0i (r1 verifier): through the SAME normalizer as
  // the discography read model, stream-lift and Sheets
  // (presentation/weekly-streams.js normalizeCumulativeStreams) with the
  // ARTIST-WIDE Apple verdicts — never a running maximum for Apple. Every
  // other platform keeps its running-max clamp (the normalizer applies it).
  // Apple's counter is split into basis segments instead: a restatement
  // (Delia, Sep 12: 283,848 → 262,514 across 84 lanes) starts a new segment,
  // and the level is SPLICED there — the new segment continues from the old
  // level and only its own like-for-like gains are added — so a difference
  // across the break counts no gain and no loss. The running max this
  // replaced held Apple at the high-water mark (the placement windows around
  // Sep 12 read 283,848 while every other surface reads the restated counts).
  const rows = _normalizeStreams(
    (Array.isArray(points) ? points : []).filter((p) => p && p.streams != null && Number.isFinite(Number(p.streams))),
    appleVerdicts instanceof Map ? { appleVerdicts } : undefined,
  );
  const byDay = new Map();
  let level = null;
  let prev = null;     // previous normalized reading (value, segment)
  for (const p of rows) {
    const s = Number(p.streams);
    if (!Number.isFinite(s)) continue;
    const seg = Number.isInteger(p.basisSeg) ? p.basisSeg : 0;
    if (level == null) level = s;
    // Same basis: add the like-for-like gain (non-negative after the
    // normalizer). A basis break adds nothing — the level is spliced.
    else if (seg === prev.seg) level += Math.max(0, s - prev.value);
    prev = { value: s, seg };
    byDay.set(centralDayKey(p.captured_at) || String(p.captured_at).slice(0, 10), level); // D13 Central day
  }
  if (!byDay.size) return [];
  return Array.from(byDay.entries())
    .map(([date, value]) => ({ date, value }))
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

// Sum several per-platform level series into one catalog level series (union
// of capture days; each platform's level carried forward between its samples).
function _sumLevelSeries(seriesList) {
  const daySet = new Set();
  for (const s of seriesList) for (const pt of s) daySet.add(pt.date);
  const days = Array.from(daySet).sort();
  const out = [];
  const idx = new Array(seriesList.length).fill(0);
  const last = new Array(seriesList.length).fill(0);
  for (const day of days) {
    for (let i = 0; i < seriesList.length; i++) {
      const s = seriesList[i];
      while (idx[i] < s.length && s[idx[i]].date <= day) {
        last[i] = s[idx[i]].value;
        idx[i] += 1;
      }
    }
    out.push({ date: day, value: last.reduce((a, v) => a + v, 0) });
  }
  return out;
}

function _placementImpact(db, accountId, rangeStart, rangeEnd) {
  // D5 (2026-09-25 optimize-16 w2pre): one placement per real pitch.
  const pitches = uniquePitchRows(db.prepare(`
    SELECT id, release_id, track_title, playlist_name, curator_name, platform_key,
           status, date_pitched, date_resolved, payload_json, feedback
      FROM pitch_submissions
     WHERE account_id = ? AND status = 'accepted'
  `).all(accountId));

  // 2026-09-24 optimize-16 (#32): date_resolved is ISO for most services but
  // display text for SubmitHub. Absolute text ("Oct 03, 2025") is parsed to
  // its calendar date; relative text ("4 months ago") has no capture anchor on
  // the row, so it cannot be dated honestly — counted as undated, never
  // guessed and never silently dropped. The old lexical compare dropped both.
  let undatedCount = 0;
  const dated = [];
  for (const p of pitches) {
    const iso = parsePitchDate(p.date_resolved);
    if (iso) dated.push({ ...p, resolvedIso: iso });
    else undatedCount += 1;
  }
  const inWindow = dated
    .filter((p) => (!rangeStart || p.resolvedIso >= rangeStart) && p.resolvedIso <= rangeEnd)
    .sort((a, b) => (a.resolvedIso < b.resolvedIso ? 1 : a.resolvedIso > b.resolvedIso ? -1
      : (String(a.id) < String(b.id) ? 1 : String(a.id) > String(b.id) ? -1 : 0)));
  if (!inWindow.length) {
    return { ..._emptyMetric('No accepted pitches in this window'), undatedCount };
  }

  // Releases + their tracks for title matching (case-insensitive exact).
  // titleAliases: payload_json.titleAliases is a JSON array of normalized title
  // strings (see upsertRelease / addReleaseTitleAliases in write-models/releases.js).
  // Each alias maps to the same release so pitches logged under variant spellings
  // (e.g. YouTube Music drops " - Live" suffixes) are not silently dropped.
  const releases = db.prepare(
    'SELECT id, title, json_extract(payload_json, \'$.titleAliases\') AS title_aliases_json FROM releases WHERE account_id = ?'
  ).all(accountId);
  const releaseByTitle = new Map();
  for (const r of releases) {
    if (r.title) releaseByTitle.set(String(r.title).trim().toLowerCase(), r);
    // Register every stored alias so variant-title pitches match the canonical release.
    if (r.title_aliases_json) {
      let aliases;
      try { aliases = JSON.parse(r.title_aliases_json); } catch (_) { aliases = null; }
      if (Array.isArray(aliases)) {
        for (const alias of aliases) {
          if (alias && typeof alias === 'string') {
            const k = alias.trim().toLowerCase();
            if (k && !releaseByTitle.has(k)) releaseByTitle.set(k, r);
          }
        }
      }
    }
  }
  let trackRows = [];
  try {
    trackRows = db.prepare(`
      SELECT rt.title AS track_title, rt.release_id AS release_id
        FROM release_tracks rt
        JOIN releases r ON r.id = rt.release_id
       WHERE r.account_id = ?
    `).all(accountId);
  } catch (_) { /* release_tracks absent in very old DBs — title match only */ }
  const releaseIdByTrack = new Map();
  for (const t of trackRows) {
    if (t.track_title) releaseIdByTrack.set(String(t.track_title).trim().toLowerCase(), t.release_id);
  }
  const releaseById = new Map(releases.map((r) => [r.id, r]));

  const rows = [];
  const seen = new Set(); // one row per (release, placement date) pair
  const levelCache = new Map(); // releaseId → { basis, levels }
  const latestCaptureByRelease = new Map();

  // PERF (§2): hoist the per-release metric-points statement out of the loop —
  // it was re-prepared on every cache miss inside the pitch loop.
  // w0i: source + payload_json so the normalizer can see an Apple basis
  // (source) switch, exactly as the discography read model does.
  const ptsStmt = db.prepare(`
    SELECT platform_key, captured_at, streams, source, payload_json
      FROM release_metric_points
     WHERE release_id = ?
     ORDER BY captured_at ASC
  `);
  // w0i: the artist-wide Apple drop verdicts, read once for this pass.
  let _appleVerdicts;
  const appleVerdicts = () => {
    if (_appleVerdicts === undefined) _appleVerdicts = _accountAppleVerdicts(db, accountId) || null;
    return _appleVerdicts;
  };

  let unmatchedCount = 0;     // no release (or no stream series) to compare against
  let duplicateCount = 0;     // same release + same placement date as a row already shown
  let noComparisonCount = 0;  // release found, but no capture brackets the date
  for (const pitch of inWindow) {
    // Through-line B: prefer the backfilled pitch_submissions.release_id (set by
    // migration 025, which already resolved cover/feat title variants like
    // "Paper Lanterns (Old Band Cover)"). Title matching here is exact-
    // lowercase and silently dropped those variants — the reason placement
    // impact surfaced only 1 of N. Fall back to title/track matching when a row
    // is still unlinked.
    let release = (pitch.release_id && releaseById.get(pitch.release_id)) || null;
    if (!release) {
      const key = pitch.track_title ? String(pitch.track_title).trim().toLowerCase() : null;
      if (!key) { unmatchedCount += 1; continue; }
      release = releaseByTitle.get(key) || null;
      if (!release && releaseIdByTrack.has(key)) release = releaseById.get(releaseIdByTrack.get(key)) || null;
    }
    if (!release) { unmatchedCount += 1; continue; } // no matching release → no stream series to compare

    let cached = levelCache.get(release.id);
    if (!cached) {
      // TRND-01: alias youtubemusic → youtube BEFORE grouping by platform_key,
      // so the two provenances of the same growth curve sum into one level
      // series instead of double-counting under separate keys.
      const pts = _aliasMetricPlatformKeys(ptsStmt.all(release.id));
      const spotify = pts.filter((p) => getBasePlatform(p.platform_key) === 'spotify');
      const usable = spotify.length ? spotify : pts;
      const basis = spotify.length ? 'spotify' : 'all-services';
      // Group by platform then sum so multi-platform fallback differs correctly.
      const byPlat = new Map();
      for (const p of usable) {
        if (!byPlat.has(p.platform_key)) byPlat.set(p.platform_key, []);
        byPlat.get(p.platform_key).push(p);
      }
      const levels = _sumLevelSeries(Array.from(byPlat.values()).map((pts) => _releaseLevelSeries(pts, appleVerdicts())));
      cached = { basis, levels };
      levelCache.set(release.id, cached);
      latestCaptureByRelease.set(release.id, levels.length ? levels[levels.length - 1].date : null);
    }
    if (!cached.levels.length) { unmatchedCount += 1; continue; }

    const d = pitch.resolvedIso;
    const dupKey = `${release.id}|${d}`;
    if (seen.has(dupKey)) { duplicateCount += 1; continue; }
    seen.add(dupKey);

    const lastCapture = latestCaptureByRelease.get(release.id);
    const lAtD = _levelAt(cached.levels, d);
    const lBefore = _levelAt(cached.levels, _isoDateNDaysBefore(d, PLACEMENT_WINDOW_DAYS));
    const afterEnd = _isoDateNDaysAfter(d, PLACEMENT_WINDOW_DAYS);
    const cappedAfterEnd = lastCapture && lastCapture < afterEnd ? lastCapture : afterEnd;
    const lAfter = _levelAt(cached.levels, cappedAfterEnd);

    const before = (lAtD != null && lBefore != null) ? Math.max(0, lAtD - lBefore) : null;
    const after = (lAfter != null && lAtD != null && cappedAfterEnd > d) ? Math.max(0, lAfter - lAtD) : null;
    // Days of the after-window actually observed (≤ 14; < 14 = still accruing).
    const afterDays = after != null
      ? Math.min(PLACEMENT_WINDOW_DAYS, Math.round((_dateMs(cappedAfterEnd) - _dateMs(d)) / DAY_MS))
      : 0;
    if (before == null && after == null) { noComparisonCount += 1; continue; } // nothing comparable — counted

    // Mini sparkline: daily level deltas across [d−14, d+14] (observed days only).
    const sparkWindow = _sliceWindow(cached.levels, _isoDateNDaysBefore(d, PLACEMENT_WINDOW_DAYS), afterEnd);
    const spark = [];
    for (let i = 1; i < sparkWindow.length; i++) {
      spark.push(Math.max(0, sparkWindow[i].value - sparkWindow[i - 1].value));
    }

    rows.push({
      pitchId: pitch.id,
      releaseId: release.id,
      releaseTitle: release.title,
      trackTitle: pitch.track_title || null,
      playlistName: pitch.playlist_name || null,
      curatorName: pitch.curator_name || null,
      pitchPlatform: pitch.platform_key || null,
      placementDate: d,
      basis: cached.basis,           // 'spotify' | 'all-services'
      windowDays: PLACEMENT_WINDOW_DAYS,
      before,                        // streams in the 14 days before (null = unknown)
      after,                         // streams in the observed after-window (null = unknown)
      afterDays,                     // observed days of the after window (≤ 14)
      delta: (before != null && after != null) ? after - before : null,
      spark,
    });
  }

  // Why an in-window acceptance is not a row — each count is exclusive, and
  // acceptedInWindow = rows + duplicate + unmatched + noComparison.
  const coverage = {
    acceptedInWindow: inWindow.length,
    undatedCount,
    unmatchedCount,
    duplicateCount,
    noComparisonCount,
  };
  if (!rows.length) {
    return { ..._emptyMetric('Accepted pitches found, but none match a release with stream data'), ...coverage };
  }
  return { rows, ...coverage };
}

// ── Module: release lift ─────────────────────────────────────────────────────
// Most recent release (by release_date) vs the previous release, day-aligned:
// cumulative catalog streams since each release's own release date, compared
// over the same first-N-days span (N = overlap of observed days, capped 30).
const RELEASE_LIFT_CAP_DAYS = 30;

function _releaseLift(db, accountId) {
  const releases = db.prepare(`
    SELECT id, title, release_date
      FROM releases
     WHERE account_id = ? AND release_date IS NOT NULL
     ORDER BY release_date DESC, title COLLATE NOCASE ASC
  `).all(accountId);
  if (releases.length < 2) {
    return _emptyMetric('Needs at least two dated releases to compare');
  }

  // PERF (§2): hoist the per-release metric-points statement out of the
  // per-release liftSeries loop below (was re-prepared on every call).
  // w0i: source + payload_json so the normalizer can see an Apple basis
  // (source) switch, exactly as the discography read model does.
  const ptsStmt = db.prepare(`
    SELECT platform_key, captured_at, streams, source, payload_json
      FROM release_metric_points
     WHERE release_id = ?
     ORDER BY captured_at ASC
  `);
  // w0i: the artist-wide Apple drop verdicts, read once for this pass.
  let _appleVerdicts;
  const appleVerdicts = () => {
    if (_appleVerdicts === undefined) _appleVerdicts = _accountAppleVerdicts(db, accountId) || null;
    return _appleVerdicts;
  };

  // Day-aligned cumulative-since-release series for one release: value(day i) =
  // catalog level at (releaseDate + i) − baseline level the day before release.
  function liftSeries(release) {
    // TRND-01: alias youtubemusic → youtube before grouping (see _placementImpact).
    const pts = _aliasMetricPlatformKeys(ptsStmt.all(release.id));
    if (!pts.length) return null;
    const byPlat = new Map();
    for (const p of pts) {
      if (!byPlat.has(p.platform_key)) byPlat.set(p.platform_key, []);
      byPlat.get(p.platform_key).push(p);
    }
    const levels = _sumLevelSeries(Array.from(byPlat.values()).map((pts) => _releaseLevelSeries(pts, appleVerdicts())));
    if (!levels.length) return null;
    const rd = String(release.release_date).slice(0, 10);
    const baseline = _levelAt(levels, _isoDateNDaysBefore(rd, 1)) || 0;
    const lastCapture = levels[levels.length - 1].date;
    if (lastCapture < rd) return null; // no data on/after release day
    // TRND-02: a release whose FIRST capture on/after release day lands beyond
    // the cap window (e.g. next capture is release_date+45d) has no level point
    // anywhere inside [rd, rd+CAP_DAYS] — every day in that window would resolve
    // via _levelAt to the pre-release baseline, fabricating an all-zero "+0"
    // series that reads as a real (flat) 30-day lift. Require at least one real
    // capture inside the window before building points; otherwise honest empty.
    const hasCaptureInWindow = levels.some((p) => p.date >= rd && p.date <= _isoDateNDaysAfter(rd, RELEASE_LIFT_CAP_DAYS));
    if (!hasCaptureInWindow) return null;
    const observedDays = Math.min(
      RELEASE_LIFT_CAP_DAYS,
      Math.round((_dateMs(lastCapture) - _dateMs(rd)) / DAY_MS),
    );
    const points = [];
    for (let i = 0; i <= observedDays; i++) {
      const lvl = _levelAt(levels, _isoDateNDaysAfter(rd, i));
      points.push({ day: i, value: Math.max(0, (lvl != null ? lvl : baseline) - baseline) });
    }
    return { id: release.id, title: release.title, releaseDate: rd, points };
  }

  // Current = most recent dated release WITH data; previous = the next dated
  // release with data after it. Honest empty when fewer than 2 qualify.
  let current = null;
  let previous = null;
  for (const r of releases) {
    const s = liftSeries(r);
    if (!s) continue;
    if (!current) current = s;
    else { previous = s; break; }
  }
  if (!current || !previous) {
    return _emptyMetric('Needs stream data on at least two releases to compare');
  }

  // Shared day span: both series clipped to the smaller observed span so the
  // comparison is day-aligned ("first N days vs the previous release's first N").
  const n = Math.min(
    current.points[current.points.length - 1].day,
    previous.points[previous.points.length - 1].day,
  );
  if (n < 1) return _emptyMetric('Not enough post-release capture history yet to compare');
  const clip = (s) => ({ ...s, points: s.points.filter((p) => p.day <= n) });
  return { days: n, current: clip(current), previous: clip(previous) };
}

// ── Follower-source tier selection (FB-SAWTOOTH, chart series) ────────────────
// Facebook (and any platform whose scrape quality varies day-to-day) can record
// an EXACT count one day (og_likes → 13,602) and a ROUNDED one the next ("13K" →
// 13000). Differencing those adjacent readings paints a sawtooth on the
// followers line that is a pure provenance artifact, not a real audience swing.
//
// The follower series that reaches this hub (trends.platforms[].followerSeries)
// has already been flattened to {date,value} with NO tier awareness — the
// upstream trends read model doesn't carry followers_source — so we recover the
// per-day provenance directly from daily_snapshots here and use it for SELECTION
// ONLY (never to fabricate or average a value).
//
// Selection rule (documented decision):
//   For each platform, find the BEST source tier observed across the queried
//   window (max rank). Keep only the days whose reading is at that best tier;
//   drop the lower-tier days entirely. The renderer's forward-fill
//   (sumLevelPerPlatform in renderer/social/screens/explore/hub.js) then carries
//   the last authoritative value across the dropped days, so the line stays flat
//   between exact readings instead of dipping to the rounded value and back.
//
// Why "best tier in window" (vs the Dashboard's "same tier as the LATEST
// reading"): the Dashboard KPI is a two-point delta anchored on the newest
// snapshot, so it naturally keys off the latest reading's tier. A chart spans
// the whole window and wants the most precise CONSISTENT series across it, so we
// anchor on the best tier present. Both share the identical philosophy — never
// mix provenance tiers in one comparison/series — and both defer to the same
// SOURCE_RANK authority; only the anchor differs, by design.
//
// Consistency / no-op guarantees:
//   - A platform whose window is a SINGLE tier (the common case, incl. all-NULL
//     legacy rows which _sourceRank maps uniformly to 'rounded') has every day
//     at the max tier → nothing is dropped → byte-identical to before.
//   - Best tier is a max, so at least one day always survives → a platform that
//     had follower points before still has ≥1 after (never emptied here).
//   - A follower date with no provenance row (should not happen — same table,
//     same window — but be safe) is KEPT, never dropped on a classification miss.
//   - IMPORTED rows (FU-IMPORT F2; IMPORT_PROVENANCE.importedSql) are not
//     classified at all: their followers_source is NULL, which ranks 'rounded'
//     here and would outrank a legacy 'unknown' capture in the same window and
//     drop the captured days. Left out of byDate and never raising `best`, an
//     imported day is "no provenance row" and is KEPT by the rule above; a
//     same-day capture still classifies the day.
//   - Captured over imported (FU-IMPORT rev 2, M1): imports always come before
//     capture began (commit refuses later days), so when a platform's window holds
//     imported days the line already shows a below-best segment before its first
//     best-tier day. Every captured day BEFORE that first best-tier day is kept
//     too, so a file's figure is never forward-filled over a captured reading
//     (an imported day kept while a later 'unknown' capture is dropped would rank
//     the file above the capture). From the first best-tier day on, the rule is
//     unchanged. A window with no imported day is byte-identical to before.

// Mirror dashboard-read-model.js _sourceRank: a NULL / legacy / unrecognized
// source ranks as 'rounded' (what the pre-provenance pipeline already assumed).
function _followerSourceRank(source) {
  if (typeof source === 'string' && Object.prototype.hasOwnProperty.call(SOURCE_RANK, source)) {
    return SOURCE_RANK[source];
  }
  return SOURCE_RANK.rounded;
}

// Build platformKey → { best, byDate: Map<date, rank> } from daily_snapshots
// over the same [rangeStart, rangeEnd] window + persona scope the follower series
// was sliced to. When multiple rows land on one (platform, date) the day takes
// the MAX rank (its best available reading that day).
function _followerSourceRanks(db, accountId, personaKeys, rangeStart, rangeEnd) {
  const personaKeySet = personaKeys ? new Set(personaKeys) : null;
  const params = [accountId];
  let clauseSql = '';
  if (personaKeySet) {
    if (personaKeys.length === 0) {
      clauseSql = ' AND 1 = 0';
    } else {
      clauseSql = ` AND platform_key IN (${personaKeys.map(() => '?').join(',')})`;
      params.push(...personaKeys);
    }
  }
  if (rangeStart) { clauseSql += ' AND snapshot_date >= ?'; params.push(rangeStart); }
  if (rangeEnd) { clauseSql += ' AND snapshot_date <= ?'; params.push(rangeEnd); }
  let rows;
  try {
    rows = db.prepare(
      // Through the corrections seam: a corrected follower cell is a number a
      // person typed ('manual'), never the stored reading's 'rounded' tag.
      `SELECT platform_key, snapshot_date, followers_source,
              ${IMPORT_PROVENANCE.importedSql('daily_snapshots')} AS imported
         FROM ${snapshotsFrom(db, 'daily_snapshots')}
        WHERE account_id = ?${clauseSql}`
    ).all(...params);
  } catch (_) {
    // followers_source column absent (very old DB) → no tier info; callers then
    // treat every platform as single-tier and leave the series untouched.
    return new Map();
  }
  const out = new Map();
  const withImports = new Set();
  for (const r of rows) {
    // F2: an imported row never ranks (see the header above); M1: it marks the platform.
    if (r.imported) { withImports.add(r.platform_key); continue; }
    const date = String(r.snapshot_date).slice(0, 10);
    const rank = _followerSourceRank(r.followers_source);
    let e = out.get(r.platform_key);
    if (!e) { e = { best: rank, byDate: new Map(), keepBefore: null }; out.set(r.platform_key, e); }
    const prev = e.byDate.get(date);
    if (prev == null || rank > prev) e.byDate.set(date, rank);
    if (rank > e.best) e.best = rank;
  }
  // M1: with imported days in the window, every day before the first best-tier
  // capture is kept (captured over imported; see the header above).
  for (const key of withImports) {
    const e = out.get(key);
    if (!e) continue;
    for (const [date, rank] of e.byDate) {
      if (rank >= e.best && (e.keepBefore == null || date < e.keepBefore)) e.keepBefore = date;
    }
  }
  return out;
}

// Drop follower points whose day is below the platform's best tier. Missing
// provenance for a platform (ranks == null) or for a specific day → keep.
function _filterFollowersToBestTier(points, ranks) {
  if (!ranks) return points;
  const kept = points.filter((pt) => {
    const d = String(pt.date).slice(0, 10);
    const rank = ranks.byDate.get(d);
    if (rank == null) return true; // unclassifiable day → keep (never drop blind)
    if (ranks.keepBefore != null && d < ranks.keepBefore) return true; // M1: captured over imported
    return rank >= ranks.best;     // best is the max, so this keeps only top-tier days
  });
  // Safety net: the follower series is DESPIKED upstream (trends-read-model),
  // while ranks come from raw daily_snapshots — so in a pathological window the
  // only best-tier day(s) may have been despiked out of the series, and the
  // filter would empty a platform that HAD data. Selection must never delete a
  // platform's series outright; fall back to the unfiltered points.
  return kept.length ? kept : points;
}

// ── Per-platform shaping helpers ─────────────────────────────────────────────

function _platformEntry(p, points, sourceFacts = null) {
  return {
    platformKey: p.platformKey,
    basePlatform: p.basePlatform || null,
    label: p.label || null,
    username: p.username || null,
    points,
    currentValue: points.length ? points[points.length - 1].value : null,
    firstValue: points.length ? points[0].value : null,
    // B9: the newest reading behind currentValue; null when none is (a count
    // of posts published is not a reading).
    sourceFacts,
  };
}

// B9: snapshot rows by platform_key, then by snapshot_date (the last scrape
// of a day), on or before rangeEnd with a value in `column`, through the
// corrections seam, with the cell's corrected and rounded-import marks.
function _snapshotRowsByPlatformDay(db, accountId, column, rangeEnd) {
  const out = new Map();
  if (column !== 'followers' && column !== 'monthly_listeners') return out;
  let rows = [];
  try {
    rows = db.prepare(`
      SELECT platform_key, snapshot_date, scraped_at, followers_source, payload_json,
             ${correctedCol(db)} AS corrected_metrics,
             ${IMPORT_PROVENANCE.approxSeamSql(db, 'daily_snapshots')} AS approx_metrics,
             ${IMPORT_PROVENANCE.importedSql('daily_snapshots')} AS imported
        FROM ${snapshotsFrom(db)}
       WHERE account_id = ? AND ${column} IS NOT NULL AND snapshot_date <= ?
       ORDER BY platform_key, snapshot_date ASC, scraped_at ASC
    `).all(accountId, rangeEnd);
  } catch (_) { rows = []; }
  for (const r of rows) {
    if (!out.has(r.platform_key)) out.set(r.platform_key, new Map());
    out.get(r.platform_key).set(String(r.snapshot_date).slice(0, 10), r);
  }
  return out;
}

// B9: the facts of the snapshot behind a level series' newest point — the day
// of the last point with a value that survived the tier filter and
// despiking (bucketPoints' 'last' value is that point's value; it skips a
// missing value the same way). null when no stored row is on that day.
function _seriesFacts(rowsByDay, column, points, peerLabel) {
  let last = null;
  for (let i = points.length - 1; i >= 0 && !last; i--) {
    const v = points[i] ? points[i].value : null;
    if (v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v))) last = points[i];
  }
  const row = last && rowsByDay ? rowsByDay.get(String(last.date).slice(0, 10)) : null;
  if (!row) return null;
  const approxList = typeof row.approx_metrics === 'string' ? row.approx_metrics.split(',') : [];
  return sourceFactsForSnapshot(row, {
    peerLabel,
    corrected: isCorrected(row, column),
    approx: !!row.imported && approxList.includes(column),
  });
}

// B9: per (aliased) streaming platform_key, the facts of the newest stream
// reading on or before rangeEnd — the reading behind levelCurrent.
function _streamFactsByPlatform(db, accountId, rangeEnd, peerLabel) {
  const out = new Map();
  let rows = [];
  try {
    rows = _aliasMetricPlatformKeys(db.prepare(`
      SELECT rmp.platform_key AS platform_key, rmp.captured_at AS captured_at,
             rmp.source AS source, rmp.payload_json AS payload_json
        FROM release_metric_points rmp
        JOIN releases r ON r.id = rmp.release_id
       WHERE r.account_id = ? AND rmp.streams IS NOT NULL AND substr(rmp.captured_at, 1, 10) <= ?
       ORDER BY rmp.captured_at ASC, rmp.id ASC
    `).all(accountId, rangeEnd));
  } catch (_) { rows = []; }
  for (const r of rows) out.set(r.platform_key, r);
  for (const [k, r] of out) out.set(k, sourceFactsForReading(r, { peerLabel }));
  return out;
}

// D14: the empty per-service streams reason when every service with a figure
// rounds its counts ("YouTube Music rounds its counts, so it has no weekly
// change to draw").
function _roundedCountsReason(labels) {
  const names = labels.filter(Boolean);
  if (names.length <= 1) return `${names[0] || 'This service'} rounds its counts, so it has no weekly change to draw`;
  const joined = `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
  return `${joined} round their counts, so they have no weekly change to draw`;
}

function _perPlatformOrEmpty(entries, reason) {
  const withData = entries.filter((e) => e.points.length > 0);
  if (!withData.length) return _emptyMetric(reason);
  return { perPlatform: withData };
}

// Anchor the window without calling the full loadTrends() pipeline: query
// MAX(snapshot_date) for this account directly (the same anchor loadTrends()
// uses). Used in markersOnly mode so that classic-mode renders don't pay for
// a redundant loadTrends() execution.
//
// S3 F1: endIso is the same OPTIONAL explicit-anchor override loadTrends()
// accepts (a caller-supplied ISO date, clamped down to the natural MAX —
// never invented past real data). Absent, byte-identical to before.
function _resolveRangeAnchor(db, accountId, rangeDays, endIso = null) {
  let rangeEnd;
  try {
    const row = db.prepare(
      'SELECT MAX(snapshot_date) AS d FROM daily_snapshots WHERE account_id = ?'
    ).get(accountId);
    const naturalRangeEnd = (row && row.d) ? String(row.d).slice(0, 10) : _todayIsoDate();
    const override = typeof endIso === 'string' && /^\d{4}-\d{2}-\d{2}/.test(endIso) ? endIso.slice(0, 10) : null;
    rangeEnd = override && override < naturalRangeEnd ? override : naturalRangeEnd;
  } catch (_) {
    rangeEnd = _todayIsoDate();
  }
  const rangeStart = rangeDays > 0 ? _isoDateNDaysBefore(rangeEnd, rangeDays) : null;
  return { rangeStart, rangeEnd };
}

/**
 * loadTrendsHub(accountId, opts?) → hub VM (see file header).
 *
 * opts:
 *   personaId      — optional; scopes SOCIAL metrics only (followers,
 *                    engagement, postViews). Streaming/playlisting/markers
 *                    stay artist-level.
 *   rangeDays      — window length anchored on the latest snapshot date (the
 *                    same anchoring as the trends read model); 0/'all' = all.
 *   group          — 'daily' | 'weekly' | 'monthly' bucket size (default
 *                    'daily').
 *   markersOnly    — when true, skip all metrics computation (followers,
 *                    engagement, streams, pitches) and return ONLY the window
 *                    bounds, markers (releases + milestones), and modules
 *                    (placementImpact, releaseLift). The metrics field will
 *                    contain honest-empty entries for every metric key.
 *                    Use this in classic mode so loadTrends() runs exactly
 *                    once (via the classic trends.load IPC call) — the hub
 *                    call no longer re-runs it internally.
 *   endIso         — S3 F1: optional explicit window-end override (ISO date),
 *                    threaded straight through to loadTrends()/the markersOnly
 *                    anchor. Lets a windowed caller (e.g. the Timeline overlay)
 *                    anchor the hub on ITS OWN window end instead of always
 *                    re-anchoring on MAX(snapshot_date). Absent (every
 *                    existing caller) is byte-identical to before.
 *
 * Returns a frozen EMPTY spread when the DB is unavailable or the account is
 * missing/archived.
 */
function loadTrendsHub(accountId, opts = {}) {
  const db = tryDb();
  if (!db) return { ...EMPTY_HUB };

  const account = db.prepare(
    'SELECT id, name FROM accounts WHERE id = ? AND archived_at IS NULL'
  ).get(accountId);
  if (!account) return { ...EMPTY_HUB };

  const rangeDays = _normalizeRangeDays(opts.rangeDays);
  const group = _normalizeGroup(opts.group);
  const personaId = opts.personaId || null;
  const markersOnly = opts.markersOnly === true;
  const endIso = opts.endIso || null;

  let rangeEnd, rangeStart;
  if (markersOnly) {
    // Derive the window anchor without running the full loadTrends() pipeline.
    // This guarantees loadTrends() executes exactly ONCE per classic-mode render
    // (the caller already fetched trends via the separate trends.load IPC call).
    ({ rangeStart, rangeEnd } = _resolveRangeAnchor(db, accountId, rangeDays, endIso));
  } else {
    // Followers + monthly listeners: reuse the EXISTING trends read model
    // (despiked, persona-scoped, anchored on MAX(snapshot_date)). The hub
    // window adopts its anchoring so the timeline agrees with the classic chart.
    const personaKeys = resolvePersonaPlatformKeys(db, accountId, personaId);
    const trends = loadTrends(accountId, { rangeDays, personaId, endIso });
    rangeEnd = trends.rangeEnd || _todayIsoDate();
    rangeStart = rangeDays > 0 ? _isoDateNDaysBefore(rangeEnd, rangeDays) : null;

    // FB-SAWTOOTH: per-day follower provenance for tier-consistent selection.
    // Scoped to FOLLOWERS only — listeners/engagement/views/streams untouched.
    const sourceRanksByPlatform = _followerSourceRanks(db, accountId, personaKeys, rangeStart, rangeEnd);

    const peerLabel = peerLabels(db);
    const followerRows = _snapshotRowsByPlatformDay(db, accountId, 'followers', rangeEnd);
    const listenerRows = _snapshotRowsByPlatformDay(db, accountId, 'monthly_listeners', rangeEnd);
    const followerEntries = [];
    const listenerEntries = [];
    for (const p of trends.platforms || []) {
      if (p.followerSeries) {
        const kept = _filterFollowersToBestTier(
          _sliceWindow(p.followerSeries.points, rangeStart, rangeEnd),
          sourceRanksByPlatform.get(p.platformKey) || null,
        );
        followerEntries.push(_platformEntry(p, bucketPoints(kept, group, 'last'),
          _seriesFacts(followerRows.get(p.platformKey), 'followers', kept, peerLabel)));
      }
      if (p.listenerSeries) {
        const kept = _sliceWindow(p.listenerSeries.points, rangeStart, rangeEnd);
        listenerEntries.push(_platformEntry(p, bucketPoints(kept, group, 'last'),
          _seriesFacts(listenerRows.get(p.platformKey), 'monthly_listeners', kept, peerLabel)));
      }
    }

    // Engagement + post views per platform (persona-scoped flows).
    const postFlows = _postFlows(db, accountId, personaKeys, rangeStart, rangeEnd);
    const engagementEntries = [];
    const viewEntries = [];
    const publishedEntries = [];
    for (const [platformKey, bucket] of postFlows.entries()) {
      const meta = { platformKey, basePlatform: bucket.basePlatform, label: null, username: null };
      const engPts = bucketPoints(_mapToPoints(bucket.engagement), group, 'sum');
      const engFacts = bucket.newestPoint ? sourceFactsForPostPoint(bucket.newestPoint, { peerLabel }) : null;
      if (engPts.length) engagementEntries.push(_platformEntry(meta, engPts, engFacts));
      const countPts = bucketPoints(_mapToPoints(bucket.count), group, 'sum');
      if (countPts.length) publishedEntries.push(_platformEntry(meta, countPts));
      if (bucket.anyViews) {
        const viewPts = bucketPoints(_mapToPoints(bucket.views), group, 'sum');
        const viewFacts = bucket.newestViewPoint ? sourceFactsForPostPoint(bucket.newestViewPoint, { peerLabel }) : null;
        if (viewPts.length) viewEntries.push(_platformEntry(meta, viewPts, viewFacts));
      }
    }

    // Catalog streams (artist-level): per-service deltas + the summed total.
    const streamsVM = loadStreamsByService(accountId);
    const streamFacts = _streamFactsByPlatform(db, accountId, rangeEnd, peerLabel);
    const streamEntries = [];
    for (const p of streamsVM.platforms || []) {
      const { points, levelFirst, levelCurrent } = _streamDeltas(p.points, rangeStart, rangeEnd, group);
      if (!points.length && levelCurrent == null) continue;
      const entry = _platformEntry(p, points, streamFacts.get(p.platformKey) || null);
      entry.levelFirst = levelFirst;
      entry.levelCurrent = levelCurrent;
      streamEntries.push(entry);
    }
    // D14: a service that rounds its counts (YouTube Music) has no weekly
    // change, so neither the combined flow nor the per-service flow draws a
    // line for it. Both metrics name it instead: `streamsTotal.leftOut` and
    // `streamsPerPlatform.leftOut` (the latter with its label and lifetime, so
    // a screen can say why it has no line). Its lifetime still counts in the
    // cumulative level, which then carries the approximate mark below.
    const totalByDate = new Map();
    const streamsLeftOut = [];
    const perPlatformLeftOut = [];
    for (const e of streamEntries) {
      if (isRoundedService(e.platformKey)) {
        if (e.points.length) streamsLeftOut.push({ platformKey: e.platformKey, reason: 'rounded-counts' });
        // A rounded service never gets a per-service line in any window, so
        // whenever it has a level its rounding is the reason it is missing.
        if (e.levelCurrent != null) {
          perPlatformLeftOut.push({
            platformKey: e.platformKey,
            label: e.label || streamingPlatformLabel(e.platformKey),
            reason: 'rounded-counts',
            levelCurrent: e.levelCurrent,
            sourceFacts: e.sourceFacts,
          });
        }
        continue;
      }
      for (const pt of e.points) totalByDate.set(pt.date, (totalByDate.get(pt.date) || 0) + pt.value);
    }
    const streamsTotalPoints = Array.from(totalByDate.entries())
      .map(([date, value]) => ({ date, value }))
      .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));

    // Through-line A / DISP-3: the points above are a per-bucket FLOW (streams
    // GAINED per bucket). The Dashboard + Discography headline a CUMULATIVE
    // catalog total (the sum of each service's current lifetime level). Expose
    // that same cumulative number here so "Catalog streams" reads identically
    // across all three surfaces — levelCurrent = Σ per-service current level,
    // levelFirst = Σ per-service window baseline. The flow points stay for the
    // "gained this period" chart/delta.
    let streamsLevelCurrent = 0;
    let streamsLevelFirst = 0;
    let anyStreamLevel = false;
    // D14: the rounded services whose lifetime is inside the level; any one
    // makes the level approximate.
    const streamsLevelRounded = [];
    for (const e of streamEntries) {
      if (e.levelCurrent != null) {
        streamsLevelCurrent += e.levelCurrent;
        anyStreamLevel = true;
        if (isRoundedService(e.platformKey) && !streamsLevelRounded.includes(e.platformKey)) {
          streamsLevelRounded.push(e.platformKey);
        }
      }
      if (e.levelFirst != null) streamsLevelFirst += e.levelFirst;
    }

    // Pitch outcomes (artist-level).
    const pitchFlows = _pitchFlows(db, accountId, rangeStart, rangeEnd, group);

    // ── Markers + modules (shared with markersOnly path below) ───────────────
    const markersAndModules = _buildMarkersAndModules(db, accountId, rangeStart, rangeEnd);

    const metrics = {
      followers: _perPlatformOrEmpty(followerEntries, 'No follower snapshots in this window'),
      engagement: _perPlatformOrEmpty(engagementEntries, 'No posts with engagement in this window'),
      postViews: _perPlatformOrEmpty(viewEntries, 'No posts with view counts in this window'),
      postsPublished: _perPlatformOrEmpty(publishedEntries, 'No posts published in this window'),
      // CSU-1 / through-line A: headline the CUMULATIVE catalog level whenever
      // ANY service has a carry-forward level at rangeEnd — even in a narrow
      // window with zero in-window flow (a platform whose last capture predates
      // rangeStart still owns its catalog level). Previously this fell to the
      // empty shape when streamsTotalPoints (the per-bucket flow) was empty,
      // dropping levelCurrent and understating "Catalog streams" to nothing in
      // short windows. The points stay the per-period flow (may be []).
      streamsTotal: (streamsTotalPoints.length || anyStreamLevel)
        ? {
            points: streamsTotalPoints,
            // Cumulative catalog total (== Dashboard/Discography "Catalog
            // streams"). The renderer headlines this; the points remain the
            // per-period flow for the chart + "gained this period" delta.
            levelCurrent: anyStreamLevel ? streamsLevelCurrent : null,
            levelFirst: anyStreamLevel ? streamsLevelFirst : null,
            // D14: true when a rounded service's lifetime is in levelCurrent.
            levelApprox: streamsLevelRounded.length > 0,
            levelRoundedServices: streamsLevelRounded,
            // Services left out of the flow, with the reason (D14).
            leftOut: streamsLeftOut,
          }
        : _emptyMetric('No streaming data yet — run a capture or import a CSV'),
      // D14: a rounded service has no line here; it is named in `leftOut`
      // (always present, [] when nothing is left out, even on the empty shape).
      streamsPerPlatform: {
        ..._perPlatformOrEmpty(
          streamEntries.filter((e) => e.points.length > 0 && !isRoundedService(e.platformKey)),
          perPlatformLeftOut.length
            ? _roundedCountsReason(perPlatformLeftOut.map((o) => o.label))
            : 'No streaming data yet — run a capture or import a CSV',
        ),
        leftOut: perPlatformLeftOut,
      },
      monthlyListeners: _perPlatformOrEmpty(listenerEntries, 'No monthly-listener snapshots in this window'),
      // TRENDS-FUNNEL-1 / TRENDS-FUNNEL-COUNT: carry the CANONICAL total (==
      // loadPlaylisting totalPitched / placements) on the metric so the funnel
      // HEADLINE reads the same 246/59 the Playlisting screen shows in EVERY
      // window. `points` stays the in-window date-bucketed FLOW for the chart
      // line + "+N this period" delta.
      //
      // Key fix: when pitchFlows.anyRows is true but the in-window flow is
      // empty (or has only 1 point in narrow windows), we MUST NOT return
      // _emptyMetric — that strips the canonical total before the renderer sees
      // it. Mirror the streamsTotal posture: emit { points: <possibly []>,
      // total: <canonical> } whenever rows exist; only return _emptyMetric when
      // there are genuinely NO pitch rows at all (anyRows false).
      pitchesSent: pitchFlows.anyRows
        ? { points: pitchFlows.sent, total: pitchFlows.sentTotal }
        : _emptyMetric('No pitches logged yet'),
      pitchesAccepted: pitchFlows.anyRows
        ? { points: pitchFlows.accepted, total: pitchFlows.acceptedTotal }
        : _emptyMetric('No pitches logged yet'),
    };

    return {
      artist: { id: account.id, name: account.name },
      rangeStart,
      rangeEnd,
      rangeDays,
      group,
      metrics,
      markers: markersAndModules.markers,
      modules: markersAndModules.modules,
    };
  }

  // markersOnly path: skip all metrics, return range + markers + modules only.
  const markersAndModules = _buildMarkersAndModules(db, accountId, rangeStart, rangeEnd);
  const emptyMetrics = {
    followers: _emptyMetric('metrics not loaded in markersOnly mode'),
    engagement: _emptyMetric('metrics not loaded in markersOnly mode'),
    postViews: _emptyMetric('metrics not loaded in markersOnly mode'),
    postsPublished: _emptyMetric('metrics not loaded in markersOnly mode'),
    streamsTotal: _emptyMetric('metrics not loaded in markersOnly mode'),
    streamsPerPlatform: _emptyMetric('metrics not loaded in markersOnly mode'),
    monthlyListeners: _emptyMetric('metrics not loaded in markersOnly mode'),
    pitchesSent: _emptyMetric('metrics not loaded in markersOnly mode'),
    pitchesAccepted: _emptyMetric('metrics not loaded in markersOnly mode'),
  };
  return {
    artist: { id: account.id, name: account.name },
    rangeStart,
    rangeEnd,
    rangeDays,
    group,
    metrics: emptyMetrics,
    markers: markersAndModules.markers,
    modules: markersAndModules.modules,
  };
}

// ── Shared markers + modules builder ─────────────────────────────────────────
// Extracted so both the full hub path and the markersOnly fast path share the
// same logic without duplication. Returns { markers, modules }.
function _buildMarkersAndModules(db, accountId, rangeStart, rangeEnd) {
  // Event markers: releases (dated, in window) + milestones (artist-level).
  // ── Group-aware marker derivation ───────────────────────────────────────
  // 1. Fetch all releases with payload_json + release_type so we can detect
  //    manual-group parents and resolve member lists. We include NULL-date rows
  //    so dateless group parents can still emit markers derived from their
  //    members' dates. Non-group NULL-date rows are filtered out below.
  const allReleaseRows = db.prepare(`
    SELECT id, title, release_type, release_date, payload_json
      FROM releases
     WHERE account_id = ?
     ORDER BY release_date ASC
  `).all(accountId)
    .map((r) => ({
      id: r.id,
      title: r.title,
      release_type: r.release_type,
      date: r.release_date ? String(r.release_date).slice(0, 10) : null,
      payload_json: r.payload_json || '{}',
    }));

  // 2. Resolve manual group parent → member-id lists (same pattern as
  //    discography read model: release_tracks rows with member_release_id payload).
  const groupParentIds = allReleaseRows
    .filter((r) => {
      try { return JSON.parse(r.payload_json).grouping === 'manual'; } catch (_) { return false; }
    })
    .map((r) => r.id);

  const membersByParent = new Map();
  if (groupParentIds.length > 0) {
    const placeholders = groupParentIds.map(() => '?').join(',');
    const memberRows = db.prepare(`
      SELECT release_id,
             json_extract(payload_json, '$.member_release_id') AS member_id
        FROM release_tracks
       WHERE release_id IN (${placeholders})
       ORDER BY release_id, track_number ASC, rowid ASC
    `).all(...groupParentIds);
    for (const row of memberRows) {
      if (!row.member_id) continue;
      if (!membersByParent.has(row.release_id)) membersByParent.set(row.release_id, []);
      membersByParent.get(row.release_id).push(String(row.member_id));
    }
  }

  // Build a fast lookup map for all release rows by id (for member metadata).
  const rowById = new Map(allReleaseRows.map((r) => [r.id, r]));

  // 3. Attach pre-resolved members array to each group parent row.
  //    Members are NOT window-filtered here; window-filtering happens in step 4
  //    (for the parent's own date) and the helper uses only member dates it finds
  //    in the data — out-of-window dates will produce out-of-window markers unless
  //    we filter. For the dateless-parent path we filter members to in-window only
  //    so the helper never emits a marker for an out-of-window member date.
  const resolvedRows = allReleaseRows.map((r) => {
    const memberIds = membersByParent.get(r.id);
    if (!memberIds || memberIds.length === 0) return r;
    let members = memberIds
      .map((mid) => rowById.get(mid))
      .filter(Boolean);
    // For dateless group parents: restrict members to those in-window so we
    // don't produce markers outside the chart's time range.
    if (!r.date) {
      members = members.filter(
        (m) => m.date && (!rangeStart || m.date >= rangeStart) && m.date <= rangeEnd
      );
    }
    return { ...r, members };
  });

  // 4. Window-filter (keep rows whose date is within [rangeStart, rangeEnd];
  //    also keep group-parent rows whose members fall in-window even when the
  //    parent itself lacks a date — groupReleaseMarkers handles dateless parents).
  const memberIdSet = new Set(
    Array.from(membersByParent.values()).flatMap((ids) => ids)
  );
  const windowedRows = resolvedRows.filter((r) => {
    // Never include member rows directly — they're embedded in their parent.
    if (memberIdSet.has(r.id) && !membersByParent.has(r.id)) return false;
    // Non-group rows need a date in the window.
    if (!r.date) {
      // Dateless group parent: include if any member is in-window.
      if (!membersByParent.has(r.id)) return false;
      const members = r.members || [];
      return members.some((m) => m.date && (!rangeStart || m.date >= rangeStart) && m.date <= rangeEnd);
    }
    return (!rangeStart || r.date >= rangeStart) && r.date <= rangeEnd;
  });

  // 5. Derive group-aware markers.
  // groupReleaseMarkers produces { id, date, label } — re-map label→title so
  // the IPC contract shape { id, title, date } is preserved for the renderer.
  const releaseMarkers = groupReleaseMarkers(windowedRows)
    .map((m) => ({ id: m.id, title: m.label, date: m.date }));
  const milestonesVM = loadMilestones(accountId);
  const milestoneMarkers = (milestonesVM.milestones || [])
    .filter((m) => (!rangeStart || m.date >= rangeStart) && m.date <= rangeEnd);

  return {
    markers: { releases: releaseMarkers, milestones: milestoneMarkers },
    modules: {
      placementImpact: _placementImpact(db, accountId, rangeStart, rangeEnd),
      releaseLift: _releaseLift(db, accountId),
    },
  };
}

module.exports = {
  loadTrendsHub,
  EMPTY_HUB,
  // Exported for focused unit tests (bucketing + differencing math).
  weekBucketKey,
  monthBucketKey,
  bucketPoints,
  _streamDeltas,
  _releaseLevelSeries,
  _followerSourceRanks,
};
