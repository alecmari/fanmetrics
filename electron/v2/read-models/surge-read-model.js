'use strict';

// surge-read-model.js — "Surging Now": a deterministic, SQL-first, no-LLM
// anomaly engine (docs/handoffs/PROBLEM-SHEET-FOR-FABLE.md §5.1, the owner's
// #1 feature ask). Mirrors dashboard-read-model.js conventions (tryDb,
// persona-scope helpers, honest-null posture).
//
// Two independent sources, unioned and ranked together:
//   1. POSTS surge  — per-post `views` (persona-scoped social posts; excludes
//      the streaming-catalog bases, same exclusion as the dashboard's
//      recent-posts / views-gained queries).
//   2. RELEASES surge — per-release-per-platform `streams` (artist-level;
//      never persona-scoped — streaming/releases sit outside the persona
//      layer everywhere else in this codebase too).
//
// HONESTY GATES (hard requirements — see §5.1 in the problem sheet):
//   (1) < 2 capture points is structurally EXCLUDED (not just downranked) via
//       an INNER JOIN of a rn=1 CTE to a rn=2 CTE — a single-capture-point
//       item has no rn=2 row to join to, so it never appears in the result set.
//   (2) [U26: floor is now scale-relative — note 11] Baseline-cliff guard: SQL `HAVING prev >= MIN_PREV` PLUS a JS belt
//       (`growthPct > 500 && prev < floor` ⇒ drop from the ranked list, not
//       merely clamp its display). This suppresses the "Pandora 1→19 (+1800%)"
//       false-positive class.
//   (3) NEVER despike. This file reads post_metric_points / release_metric_points
//       directly — it must never import _despikePoints (trends-read-model.js).
//       The spike IS the signal Surging Now exists to surface.
//   (4) v1 metrics are ONLY post views + release streams. No saves, no
//       playlist_adds, no listeners (release listeners are universally NULL
//       in the current data — see problem sheet §4.1).
//   (5) Cross-platform normalization: score = min(growthPct,999)*0.8 +
//       log10(max(absDelta,1))*100*0.2 — growth % is the primary signal;
//       magnitude is a tiebreaker among items with equivalent growth.
//
// Do NOT hard-gate on hours-between-captures — cadence is irregular in real
// data (the largest real surge in the seed data spans ~11 days). hoursWindow
// (the gap between the two capture points, i.e. how long the spike took) is
// exposed as CONTEXT on the item, never as a filter.
//
//   (6) Wall-clock freshness gate: an item whose LATEST capture point is older
//       than SURGE_STALE_MS relative to now is excluded outright. "Surging
//       now" is a recency claim — a mover whose data hasn't been captured in
//       over a week cannot honestly claim "right now", no matter how large
//       the spike was when it happened. This is orthogonal to the hoursWindow
//       non-gate above: a slow 11-day spike whose latest point was captured
//       yesterday still surfaces; a fast 2-day spike last captured a month
//       ago does not.
//   (7) Spike-plateau recency gate: even when the LATEST capture is fresh,
//       the item is excluded if its metric has been flat (within an epsilon
//       of the latest value — max(latestVal*0.005, absFloor) where absFloor
//       is 25 views for posts and 10 streams for releases) for longer than
//       SURGE_STALE_MS. A re-capture that just confirms an old plateau should
//       not resurrect the "surging now" label. Computed from a single batched
//       history query (one per path) — no per-item loops, no schema changes.
//   (8) [RETIRED by U26 — note 11] Growth floor: posts require growthPct >= SURGE_MIN_GROWTH_PCT (3%);
//       releases require >= SURGE_MIN_GROWTH_PCT_RELEASE (2%). Calibrated on
//       real data where a 960K-view post with +0.049% growth ranked #1 under
//       the old magnitude-biased score — size alone should never surface an
//       item that isn't actually moving.
//   (9) [U26: window now from the item's cadence — note 11] Delta-window recency: the rn=2 (prior) capture point in the rn=1/rn=2
//       pair must be no older than SURGE_MAX_PAIR_WINDOW_MS (10 days). Items
//       with 17d or 70d pair windows (real-data cases) are excluded. This is
//       independent of hoursWindow (still exposed as context) and of gate 6
//       (which gates on curr_at, not prev_at).

//  (10) 2026-08-27 ENGINE AUDIT · INTERVAL HONESTY (finding A7). The ranking
//       score was `growthPct` between two captures whose GAP RANGES FROM 1 TO
//       10 DAYS (gate 9's cap) — so "+8%" from a one-day interval and "+8%"
//       from a nine-day interval were ranked as the same event, and neither was
//       compared against what that item's OWN capture intervals normally do.
//       Real cadence makes this decisive: release stream points average a 5–12
//       day gap depending on service, and the same item's intervals vary
//       several-fold.
//
//       The fix has two parts, both stated on the item:
//         · RATE, not raw growth. `logRatePerDay` = ln(curr/prev) / gapDays —
//           scale-free, additive over time, and directly comparable between a
//           one-day and a nine-day observation.
//         · RESIDUAL vs the item's OWN interval noise. The same per-day log
//           rate is computed for each of the item's PRIOR adjacent capture
//           intervals; the latest rate is scored against the median/MAD of that
//           sample. An item with too little history, or with a perfectly flat
//           history (MAD 0), gets a TYPED `residualUnavailable` and score null
//           — never a fabricated or infinite residual.
//
//       Items that CAN be scored against their own noise rank first (they are
//       the ones we can honestly call unusual); items that cannot still surface,
//       ranked by rate alone, and carry `rankBasis:'rate'` so the surface can
//       say which question it is answering. `hoursWindow` — the OBSERVATION
//       DURATION this movement was measured over — was already carried as
//       context and the renderer must now STATE it, because a growth figure
//       without its duration is not a number the owner can act on.

//  (11) 2026-09-24 optimize-16 U26 · SCALE-RELATIVE, NOT FITTED TO TWO ARTISTS.
//       Gates 2, 7, 8 and 9 above were fixed numbers read off one database:
//       50 views / 20 streams floors, 25 / 10 plateau floors, 3% / 2% growth
//       floors and a 10-day pair window. A smaller artist, a noisier platform
//       or a slower capture lane would be judged against those two artists.
//       They are replaced, and the gate-10 comparison becomes THE gate:
//         · SURGE GATE = the item's OWN history. The latest interval's per-day
//           log rate must be positive AND either sit >= SURGE_MIN_RESIDUAL
//           robust deviations above the item's own prior-interval rates
//           (>= MIN_RATE_BASELINE_INTERVALS of them), or — with 1..4 prior
//           intervals, or a history with no spread — beat every prior
//           interval's rate. An item with NO prior interval (two captures)
//           has nothing of its own to be compared with and does not surface.
//           No fixed growth percentage remains (gate 8 is retired).
//         · FLOORS relative to scale: the baseline-cliff floor (gate 2) is
//           SCALE_FLOOR_FRACTION of the median prior value among the item's
//           peers (same account, same base platform for posts / platform key
//           for releases); the plateau epsilon floor (gate 7) is half that.
//           Multiplying every value by 1000 changes nothing.
//         · PAIR WINDOW from cadence: the latest capture pair may span at
//           most PAIR_WINDOW_INTERVALS (2) of the item's own median capture
//           interval — a daily-captured item and a weekly-captured one each
//           get the window their own cadence implies ("now" recency is still
//           gate 6).
//       Gate 6 (7-day wall-clock freshness) is unchanged.

const { tryDb } = require('../db/helpers/db-safe');
const { resolvePersonaPlatformKeys, personaPlatformClause } = require('./_persona-scope');
const { STREAMING_CATALOG_BASE_PLATFORMS } = require('./_metric-capability');
const IS = require('./_interval-stats');

// Baseline-cliff floor (SURGE-03), U26: a fraction of the median prior value
// among the item's peers, never a fixed count (see note 11).
const SCALE_FLOOR_FRACTION = 0.02;
// Gate 7's epsilon floor, as a fraction of that same scale floor (the old
// 25-of-50 and 10-of-20 ratio).
const PLATEAU_FLOOR_OF_SCALE_FLOOR = 0.5;

// JS belt: even if a row slips past the SQL HAVING (shouldn't happen, but the
// belt-and-suspenders guard is explicit in the spec), suppress any item whose
// displayed growth is implausibly large off a near-zero prior value.
const BELT_GROWTH_PCT = 500;

// Cross-platform score weights (SURGE-05). Growth-dominant: magnitude is a
// tiebreaker among genuine growers, never the driver.
const SCORE_GROWTH_WEIGHT = 0.8;
const SCORE_ABS_WEIGHT = 0.2;
const SCORE_GROWTH_CAP = 999;

// U26 surge gate: how many robust deviations above the item's own prior
// interval rates the latest interval must sit. 2 is the conventional robust
// z cut, not a value read off this database.
const SURGE_MIN_RESIDUAL = 2;

// Gate 9, U26: the prior capture must be no older than this many of the
// item's own median capture intervals.
const PAIR_WINDOW_INTERVALS = 2;

const DAY_MS = 24 * 60 * 60 * 1000;

// Only surface a small, high-confidence list — this is a "ride the spike now"
// card, not an exhaustive log.
const TOP_N = 8;

// Wall-clock freshness gate (gate 6): the latest capture point must be no
// older than this for the item to surface at all. 7 days matches the app's
// weekly capture cadence posture (streaming-freshness.js uses 8 days for its
// chip; surge is stricter because the card headline says "right now").
const SURGE_STALE_MS = 7 * 24 * 60 * 60 * 1000;

// "×N vs typical" is only shown when there are enough prior points to trust a
// median (SURGE-07) — mirrors _computeMedianViews's MIN_BASELINE=5 threshold
// in post-history-read-model.js.
const MIN_BASELINE_FOR_MEDIAN = 5;

function _finiteOrNull(v) {
  return Number.isFinite(v) ? v : null;
}

// Pull a usable artwork URL out of a release's payload_json (releases has NO
// artwork_url column). Mirrors discography-read-model.js's _artworkUrl.
function _releaseArtworkUrl(payloadJson) {
  if (!payloadJson) return null;
  try {
    const p = JSON.parse(payloadJson);
    return p && typeof p.artworkUrl === 'string' && p.artworkUrl ? p.artworkUrl : null;
  } catch (_) {
    return null;
  }
}

function _hoursBetween(aIso, bIso) {
  const a = new Date(aIso).getTime();
  const b = new Date(bIso).getTime();
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.abs(a - b) / (1000 * 60 * 60);
}

function _median(values) {
  if (!values.length) return null;
  const vals = values.slice().sort((a, b) => a - b);
  const mid = Math.floor(vals.length / 2);
  return vals.length % 2 === 0 ? (vals[mid - 1] + vals[mid]) / 2 : vals[mid];
}

function _score(growthPct, absDelta) {
  const cappedGrowth = Math.min(Math.abs(growthPct), SCORE_GROWTH_CAP);
  const magnitude = Math.log10(Math.max(Math.abs(absDelta), 1)) * 100;
  return cappedGrowth * SCORE_GROWTH_WEIGHT + magnitude * SCORE_ABS_WEIGHT;
}

// ── Gate 10 · interval-adjusted rate + residual (A7) ────────────────────────

// How many PRIOR adjacent capture intervals must exist before this item's own
// interval noise is a thing we can measure. Mirrors MIN_BASELINE_FOR_MEDIAN's
// posture ("only claim 'vs typical' when there is enough history to trust a
// typical") applied to intervals rather than levels.
const MIN_RATE_BASELINE_INTERVALS = 5;

// How far back the interval history is read. Matches the plateau gate's own
// rn <= 40 cap so both share one batched fetch per path.
const HISTORY_POINTS = 40;

/**
 * Per-day LOG growth rate across one capture interval.
 *
 * ln(curr/prev)/days rather than growthPct/days because growth compounds: a
 * metric that rises 8% over nine days did not rise 0.89% per day in any sense
 * that composes back to 8%. The log rate does, is symmetric in direction, and
 * is comparable across items of wildly different size.
 *
 * null when either side is non-positive (a log ratio is undefined there) or the
 * gap is not a real positive duration — never a substituted 0.
 */
function _logRatePerDay(prev, curr, days) {
  if (!(days > 0)) return null;
  if (!(prev > 0) || !(curr > 0)) return null;
  const r = Math.log(curr / prev) / days;
  return Number.isFinite(r) ? r : null;
}

// Per-day log rates for every adjacent interval in one item's capture history,
// EXCLUDING the latest interval (the one being judged). `points` is DESC by
// captured_at, so index 0 is the latest.
function _priorIntervalRates(points, valueKey) {
  const rates = [];
  for (let i = 1; i + 1 < points.length; i++) {
    const curr = Number(points[i][valueKey]);
    const prev = Number(points[i + 1][valueKey]);
    const days = (new Date(points[i].captured_at).getTime()
      - new Date(points[i + 1].captured_at).getTime()) / (1000 * 60 * 60 * 24);
    const r = _logRatePerDay(prev, curr, days);
    if (r != null) rates.push(r);
  }
  return rates;
}

/**
 * Attach the interval-adjusted rate and its residual against this item's OWN
 * historical interval noise.
 *
 * Sets:
 *   intervalDays          the observation duration this movement was measured
 *                         over (hoursWindow/24, from the real capture pair)
 *   logRatePerDay         ln(curr/prev)/intervalDays
 *   ratePctPerDay         the same, expressed as a per-day percentage, for copy
 *   residual              (rate − median(prior rates)) / (1.4826·MAD) or null
 *   residualUnavailable   TYPED reason when residual is null
 *   rankBasis             'residual' when scored against its own noise,
 *                         'rate' when it could only be ranked by rate
 */
function _attachIntervalRate(item, historyPoints, valueKey) {
  const intervalDays = Number.isFinite(item.hoursWindow) ? item.hoursWindow / 24 : null;
  item.intervalDays = intervalDays != null ? Math.round(intervalDays * 100) / 100 : null;
  item.logRatePerDay = _logRatePerDay(item.prev, item.curr, intervalDays);
  item.ratePctPerDay = item.logRatePerDay == null
    ? null
    : Math.round((Math.exp(item.logRatePerDay) - 1) * 10000) / 100;

  const prior = _priorIntervalRates(historyPoints || [], valueKey);
  item._priorRates = prior;
  if (item.logRatePerDay == null) {
    item.residual = null;
    item.residualUnavailable = 'rate-not-computable';
  } else if (prior.length < MIN_RATE_BASELINE_INTERVALS) {
    item.residual = null;
    item.residualUnavailable = 'insufficient-interval-history';
  } else {
    const scored = IS.robustScore(item.logRatePerDay, prior);
    item.residual = scored.score;
    // A flat interval history means we cannot say how unusual this interval is.
    // It has NEVER meant "infinitely unusual".
    item.residualUnavailable = scored.unavailable;
  }
  item.residualBaselineIntervals = prior.length;
  item.rankBasis = item.residual != null ? 'residual' : 'rate';
}

// Rank comparator (A7). Items scored against their own interval noise come
// first — those are the ones we can honestly call unusual — then items we could
// only rank by rate. Within each tier the ordering is by that tier's own
// measure, with the legacy cross-platform score as the final tiebreaker so the
// order stays deterministic.
function _compareRanked(a, b) {
  if (a.rankBasis !== b.rankBasis) return a.rankBasis === 'residual' ? -1 : 1;
  if (a.rankBasis === 'residual' && a.residual !== b.residual) return b.residual - a.residual;
  const ar = a.logRatePerDay == null ? -Infinity : a.logRatePerDay;
  const br = b.logRatePerDay == null ? -Infinity : b.logRatePerDay;
  if (ar !== br) return br - ar;
  return b.score - a.score;
}

// ---------------------------------------------------------------------------
// POSTS surge — persona-scoped, views metric, latest (rn=1) vs prior (rn=2)
// capture point per post via an INNER JOIN (structurally drops single-capture
// posts — SURGE-02).
// ---------------------------------------------------------------------------
function _loadPostSurgeItems(db, accountId, personaKeys) {
  const clause = personaPlatformClause(personaKeys, 'p');
  const catalogBases = [...STREAMING_CATALOG_BASE_PLATFORMS];
  const catalogPlaceholders = catalogBases.map(() => '?').join(',');

  // PERF-154-6 (finding 2): point_count is now a window function on the SAME
  // `ordered` scan (COUNT(*) OVER the post_id partition) instead of a second,
  // separately-scanned `prior_count` CTE re-reading post_metric_points with an
  // identical WHERE — one scan of the table drives rn, latest, prior AND the
  // count together.
  // 1.9 N7: keeps the table, not post_metric_daily: latest vs prior compares two readings, even within one day.
  const rows = db.prepare(`
    WITH ordered AS (
      SELECT pm.post_id, pm.views, pm.captured_at,
             ROW_NUMBER() OVER (PARTITION BY pm.post_id ORDER BY pm.captured_at DESC) AS rn,
             COUNT(*) OVER (PARTITION BY pm.post_id) AS point_count
      FROM post_metric_points pm
      WHERE pm.account_id = ? AND pm.views IS NOT NULL
    ),
    latest AS (SELECT * FROM ordered WHERE rn = 1),
    prior  AS (SELECT * FROM ordered WHERE rn = 2)
    SELECT
      p.id, p.platform_key, p.base_platform, p.caption, p.title, p.description,
      json_extract(p.payload_json, '$.cover') AS cover_url,
      l.views AS curr_views, l.captured_at AS curr_at,
      pr.views AS prev_views, pr.captured_at AS prev_at,
      l.point_count AS point_count
    FROM posts p
    INNER JOIN latest l ON l.post_id = p.id
    INNER JOIN prior  pr ON pr.post_id = p.id
    WHERE p.account_id = ? AND p.deleted_at IS NULL
      AND p.base_platform NOT IN (${catalogPlaceholders})
      ${clause.sql}
      AND pr.views > ?
    ORDER BY p.id
  `).all(accountId, accountId, ...catalogBases, ...clause.params, 0);
  // ^ bind order tracks SQL text order: ordered CTE (accountId) → outer WHERE
  //   (accountId, catalog, persona, floor). PERF/036: the CTE is account-scoped
  //   so it never scans other tenants' points; PERF-154-6: one scan, not two.

  const items = [];
  for (const row of rows) {
    const prev = Number(row.prev_views);
    const curr = Number(row.curr_views);
    if (!Number.isFinite(prev) || !Number.isFinite(curr)) continue;
    const absDelta = curr - prev;
    // SQL keeps prev > 0 only (a ratio off zero is undefined); the scale-
    // relative baseline-cliff floor is applied in loadSurge (_applyScaleFloor).
    const growthPct = prev > 0 ? (absDelta / prev) * 100 : null;
    if (growthPct == null) continue;

    const title = row.caption || row.title || row.description || 'Untitled post';
    const hoursWindow = _hoursBetween(row.curr_at, row.prev_at);

    items.push({
      kind: 'post',
      id: row.id,
      platform: row.platform_key,
      basePlatform: row.base_platform,
      title,
      coverUrl: row.cover_url || null,
      metric: 'views',
      prev,
      curr,
      absDelta,
      growthPct,
      // vsMedianMultiple filled in below (needs a second, per-item population query).
      vsMedianMultiple: null,
      hoursWindow,
      capturedAt: row.curr_at,
      score: _score(growthPct, absDelta),
      _pointCount: row.point_count,
      _scaleGroup: `post:${row.base_platform}`,
      _postId: row.id,
      _prevAt: row.prev_at,
    });
  }
  return items;
}

// ×N vs typical (SURGE-07): only computed when the post has >= 5 PRIOR capture
// points to trust a median (mirrors _computeMedianViews's MIN_BASELINE=5 in
// post-history-read-model.js). Uses the post's OWN prior history, not a
// cross-post population — "typical for this post" reads more honestly on a
// per-item spike card than "typical for this platform+category".
//
// PERF-154-6 (finding 3): ONE batched IN(...) query for every eligible item's
// full prior-points history, regrouped in JS by post_id — replacing a
// stmt.all() per item (was 1 query per surfaced item). post_metric_points has
// UNIQUE(post_id, captured_at) so there is no tie to worry about between the
// per-post ORDER BY captured_at DESC the old query used and this batched
// query's ORDER BY post_id ASC, captured_at DESC — within one post_id group
// the relative order is identical, so "drop the first (latest) row, median the
// rest" reproduces the old per-item `LIMIT -1 OFFSET 1` exactly.
function _attachPostMedians(db, items) {
  const eligible = items.filter((item) => item._pointCount >= MIN_BASELINE_FOR_MEDIAN + 1);
  if (!eligible.length) return;
  const ids = [...new Set(eligible.map((item) => item._postId))];
  const placeholders = ids.map(() => '?').join(',');
  const rows = db.prepare(`
    SELECT post_id, views FROM post_metric_points
    WHERE post_id IN (${placeholders}) AND views IS NOT NULL
    ORDER BY post_id ASC, captured_at DESC
  `).all(...ids);
  const byPost = new Map();
  for (const row of rows) {
    const arr = byPost.get(row.post_id);
    if (arr) arr.push(row); else byPost.set(row.post_id, [row]);
  }
  for (const item of eligible) {
    const rest = (byPost.get(item._postId) || []).slice(1); // drop the latest point
    if (rest.length < MIN_BASELINE_FOR_MEDIAN) continue;
    const median = _median(rest.map((r) => Number(r.views)));
    if (median == null || median <= 0) continue;
    const mult = item.curr / median;
    if (Number.isFinite(mult)) item.vsMedianMultiple = mult;
  }
}

// ---------------------------------------------------------------------------
// RELEASES surge — artist-level (never persona-scoped, matching the rest of
// the codebase's streaming/releases posture), streams metric, partitioned by
// (release_id, platform_key) since the same release can surge on one platform
// and not another.
// ---------------------------------------------------------------------------
// PERF-154-6 (finding 1): the `ordered` CTE is now account-scoped
// (rmp.account_id = ?, migration 038 F5b backfill — idx_rmp_account_platform_
// captured covers exactly this (account_id, platform_key, captured_at) shape)
// instead of windowing over EVERY tenant's release_metric_points and relying
// on the outer join to `releases` to filter afterward. (finding 2) point_count
// is a window function on this SAME scan (COUNT(*) OVER the release_id/
// platform_key partition) instead of a second `prior_count` CTE re-scanning
// the table with an equivalent WHERE. Hoisted to a module constant (rather
// than inlined in the function) so tests can EXPLAIN QUERY PLAN the exact
// production query and assert idx_rmp_account_platform_captured is used.
const _RELEASE_SURGE_SQL = `
    WITH ordered AS (
      SELECT rmp.release_id, rmp.platform_key, rmp.streams, rmp.captured_at,
             ROW_NUMBER() OVER (
               PARTITION BY rmp.release_id, rmp.platform_key
               ORDER BY rmp.captured_at DESC
             ) AS rn,
             COUNT(*) OVER (PARTITION BY rmp.release_id, rmp.platform_key) AS point_count
      FROM release_metric_points rmp
      WHERE rmp.account_id = ? AND rmp.streams IS NOT NULL
    ),
    latest AS (SELECT * FROM ordered WHERE rn = 1),
    prior  AS (SELECT * FROM ordered WHERE rn = 2)
    SELECT
      r.id AS release_id, r.title, r.payload_json,
      l.platform_key, l.streams AS curr_streams, l.captured_at AS curr_at,
      pr.streams AS prev_streams, pr.captured_at AS prev_at,
      l.point_count AS point_count
    FROM releases r
    INNER JOIN latest l ON l.release_id = r.id
    INNER JOIN prior  pr ON pr.release_id = r.id AND pr.platform_key = l.platform_key
    WHERE r.account_id = ?
      AND pr.streams > ?
    ORDER BY r.id, l.platform_key
  `;

function _loadReleaseSurgeItems(db, accountId) {
  const rows = db.prepare(_RELEASE_SURGE_SQL).all(accountId, accountId, 0);

  const items = [];
  for (const row of rows) {
    const prev = Number(row.prev_streams);
    const curr = Number(row.curr_streams);
    if (!Number.isFinite(prev) || !Number.isFinite(curr)) continue;
    const absDelta = curr - prev;
    const growthPct = prev > 0 ? (absDelta / prev) * 100 : null;
    if (growthPct == null) continue;

    const hoursWindow = _hoursBetween(row.curr_at, row.prev_at);

    items.push({
      kind: 'release',
      id: row.release_id,
      platform: row.platform_key,
      basePlatform: row.platform_key.replace(/_\d+$/, ''),
      _scaleGroup: `release:${row.platform_key}`,
      title: row.title || 'Untitled release',
      coverUrl: _releaseArtworkUrl(row.payload_json),
      metric: 'streams',
      prev,
      curr,
      absDelta,
      growthPct,
      vsMedianMultiple: null,
      hoursWindow,
      capturedAt: row.curr_at,
      score: _score(growthPct, absDelta),
      _releaseId: row.release_id,
      _platformKey: row.platform_key,
      _pointCount: row.point_count,
      _prevAt: row.prev_at,
    });
  }
  return items;
}

// PERF-154-6 (finding 3): ONE batched IN(...) query by release_id, regrouped
// in JS by (release_id, platform_key) — SQLite has no tuple-IN syntax, so rows
// for a release_id's OTHER platform_keys are separated in JS, mirroring
// _fetchReleaseHistory's existing pattern in this same file. UNIQUE(release_id,
// platform_key, captured_at) means no tie to worry about vs the old per-item
// ORDER BY captured_at DESC.
function _attachReleaseMedians(db, items) {
  const eligible = items.filter((item) => item._pointCount >= MIN_BASELINE_FOR_MEDIAN + 1);
  if (!eligible.length) return;
  const ids = [...new Set(eligible.map((item) => item._releaseId))];
  const placeholders = ids.map(() => '?').join(',');
  const rows = db.prepare(`
    SELECT release_id, platform_key, streams FROM release_metric_points
    WHERE release_id IN (${placeholders}) AND streams IS NOT NULL
    ORDER BY release_id ASC, platform_key ASC, captured_at DESC
  `).all(...ids);
  const byKey = new Map();
  for (const row of rows) {
    const k = `${row.release_id}\x00${row.platform_key}`;
    const arr = byKey.get(k);
    if (arr) arr.push(row); else byKey.set(k, [row]);
  }
  for (const item of eligible) {
    const k = `${item._releaseId}\x00${item._platformKey}`;
    const rest = (byKey.get(k) || []).slice(1); // drop the latest point
    if (rest.length < MIN_BASELINE_FOR_MEDIAN) continue;
    const median = _median(rest.map((r) => Number(r.streams)));
    if (median == null || median <= 0) continue;
    const mult = item.curr / median;
    if (Number.isFinite(mult)) item.vsMedianMultiple = mult;
  }
}

// Strip internal bookkeeping fields (_postId/_releaseId/_platformKey/_pointCount)
// before returning to callers — they're implementation details of the median
// lookup, not part of the public SurgeItem shape.
function _publicShape(item) {
  const {
    _postId, _releaseId, _platformKey, _pointCount, _prevAt, _scaleGroup, _scaleFloor, _priorRates,
    ...pub
  } = item;
  return pub;
}

function _medianOf(values) {
  return _median(values.filter((v) => Number.isFinite(v)));
}

// U26 · baseline-cliff floor relative to scale. Each item's floor is
// SCALE_FLOOR_FRACTION of the median PRIOR value among its peers (same account,
// same base platform for posts / platform key for releases). Also applies the
// JS belt (implausible growth off a sub-floor prior) against the same floor.
function _applyScaleFloor(items) {
  const byGroup = new Map();
  for (const item of items) {
    const arr = byGroup.get(item._scaleGroup);
    if (arr) arr.push(item.prev); else byGroup.set(item._scaleGroup, [item.prev]);
  }
  const floorByGroup = new Map();
  for (const [g, prevs] of byGroup) {
    const med = _medianOf(prevs);
    floorByGroup.set(g, med != null ? med * SCALE_FLOOR_FRACTION : 0);
  }
  return items.filter((item) => {
    const floor = floorByGroup.get(item._scaleGroup) || 0;
    item._scaleFloor = floor;
    if (item.prev < floor) return false;
    if (item.growthPct > BELT_GROWTH_PCT && item.prev < floor) return false;
    return true;
  });
}

// U26 · the item's own capture cadence: median gap (ms) between adjacent
// captures in its fetched history (DESC), EXCLUDING the latest pair (the one
// being judged). null when there is no earlier pair to learn a cadence from.
function _cadenceMs(points) {
  if (!points || points.length < 3) return null;
  const gaps = [];
  for (let i = 1; i + 1 < points.length; i++) {
    const g = new Date(points[i].captured_at).getTime() - new Date(points[i + 1].captured_at).getTime();
    if (Number.isFinite(g) && g > 0) gaps.push(g);
  }
  return gaps.length ? _median(gaps) : null;
}

// Gate 9, U26: the latest capture PAIR may span at most PAIR_WINDOW_INTERVALS
// of the item's own cadence — a daily item whose last pair straddles a 17-day
// hole is excluded, a weekly item's normal 7-day pair is not. With no earlier
// pair there is no cadence to judge by; the item then has no prior interval
// either, so the own-history gate (which it cannot pass) decides.
// "Now"-recency stays with gate 6.
function _withinCadencePairWindow(item, points) {
  const cadence = _cadenceMs(points);
  if (cadence == null) { item.pairWindowDays = null; return true; }
  const gap = new Date(item.capturedAt).getTime() - new Date(item._prevAt).getTime();
  item.pairWindowDays = Math.round(((cadence * PAIR_WINDOW_INTERVALS) / DAY_MS) * 100) / 100;
  if (!Number.isFinite(gap)) return false;
  return gap <= cadence * PAIR_WINDOW_INTERVALS;
}

// THE surge gate (U26): the latest interval compared with the item's OWN
// history, and nothing else. See header note 11.
function _passesOwnHistory(item) {
  if (!(item.logRatePerDay > 0)) return false;
  if (item.residual != null) return item.residual >= SURGE_MIN_RESIDUAL;
  const prior = item._priorRates || [];
  if (prior.length < 1) return false; // nothing of its own to compare with
  let maxPrior = -Infinity;
  for (const r of prior) if (r > maxPrior) maxPrior = r;
  return item.logRatePerDay > maxPrior;
}

// Freshness gate (gate 6): true when the item's latest capture point is
// recent enough to honestly claim "surging now". Unparseable/missing
// capturedAt is excluded too — a mover with no attributable capture time
// cannot make a recency claim.
function _isFresh(item, nowMs) {
  const capturedMs = new Date(item.capturedAt).getTime();
  return Number.isFinite(capturedMs) && nowMs - capturedMs <= SURGE_STALE_MS;
}

// Plateau recency gate (gate 7) helpers.
//
// _computePlateauStart: given capture-point rows for ONE item, sorted DESC by
// captured_at, walk backward from the latest point while the metric value is
// within 0.5% epsilon of the latest value (contiguous flat run). Returns the
// epoch-ms of the OLDEST point that is still in the flat run, i.e. when the
// plateau started. If the very next (older) point is already outside epsilon,
// plateauStartMs = latestMs (still rising as of the latest capture).
// Returns Infinity on bad/empty input: `nowMs - Infinity` is -Infinity, which
// passes the `<= SURGE_STALE_MS` check — gate 7 FAILS OPEN on missing history,
// deferring to gate 6 rather than silently dropping an item it can't judge.
function _computePlateauStart(points, valueKey, absFloor = 0) {
  if (!points.length) return Infinity;
  const latestVal = Number(points[0][valueKey]);
  const latestMs = new Date(points[0].captured_at).getTime();
  if (!Number.isFinite(latestMs)) return Infinity;

  let plateauStartMs = latestMs;
  // absFloor prevents a vanishing epsilon on small-base items. U26: it is half
  // the item's scale-relative baseline floor, never a fixed count.
  const epsilon = Math.max(latestVal * 0.005, absFloor);

  for (let i = 1; i < points.length; i++) {
    const v = Number(points[i][valueKey]);
    if (Math.abs(v - latestVal) <= epsilon) {
      const t = new Date(points[i].captured_at).getTime();
      if (Number.isFinite(t)) plateauStartMs = t;
    } else {
      break; // contiguous flat run ended
    }
  }

  return plateauStartMs;
}

// ONE batched capture-history fetch per path, shared by gate 7 (plateau) and
// gate 10 (interval rate + residual) so the two never disagree about what this
// item's history is, and neither adds a per-item query.
function _fetchPostHistory(db, items) {
  const byPost = new Map();
  if (!items.length) return byPost;
  const ids = [...new Set(items.map((i) => i._postId))];
  const placeholders = ids.map(() => '?').join(',');
  const rows = db.prepare(`
    WITH ranked AS (
      SELECT post_id, captured_at, views,
             ROW_NUMBER() OVER (PARTITION BY post_id ORDER BY captured_at DESC) AS rn
      FROM post_metric_points
      WHERE post_id IN (${placeholders}) AND views IS NOT NULL
    )
    SELECT post_id, captured_at, views FROM ranked WHERE rn <= ${HISTORY_POINTS}
    ORDER BY post_id, captured_at DESC
  `).all(...ids);
  for (const row of rows) {
    const arr = byPost.get(row.post_id) || [];
    arr.push(row);
    byPost.set(row.post_id, arr);
  }
  return byPost;
}

// Releases: ONE batched query by release_id IN (...); rows for other
// platform_keys are separated in JS (SQLite has no tuple-IN syntax).
function _fetchReleaseHistory(db, items) {
  const byKey = new Map();
  if (!items.length) return byKey;
  const ids = [...new Set(items.map((i) => i._releaseId))];
  const placeholders = ids.map(() => '?').join(',');
  const rows = db.prepare(`
    WITH ranked AS (
      SELECT release_id, platform_key, captured_at, streams,
             ROW_NUMBER() OVER (
               PARTITION BY release_id, platform_key ORDER BY captured_at DESC
             ) AS rn
      FROM release_metric_points
      WHERE release_id IN (${placeholders}) AND streams IS NOT NULL
    )
    SELECT release_id, platform_key, captured_at, streams FROM ranked WHERE rn <= ${HISTORY_POINTS}
    ORDER BY release_id, platform_key, captured_at DESC
  `).all(...ids);
  for (const row of rows) {
    const k = `${row.release_id}\x00${row.platform_key}`;
    const arr = byKey.get(k) || [];
    arr.push(row);
    byKey.set(k, arr);
  }
  return byKey;
}

// Gate 7, posts path: keep only items whose plateau started within
// SURGE_STALE_MS of nowMs.
function _applyPostPlateauGate(items, byPost, nowMs) {
  return items.filter((item) => {
    const pts = byPost.get(item._postId) || [];
    const plateauStartMs = _computePlateauStart(pts, 'views', (item._scaleFloor || 0) * PLATEAU_FLOOR_OF_SCALE_FLOOR);
    return nowMs - plateauStartMs <= SURGE_STALE_MS;
  });
}

// Gate 7, releases path.
function _applyReleasePlateauGate(items, byKey, nowMs) {
  return items.filter((item) => {
    const k = `${item._releaseId}\x00${item._platformKey}`;
    const pts = byKey.get(k) || [];
    const plateauStartMs = _computePlateauStart(pts, 'streams', (item._scaleFloor || 0) * PLATEAU_FLOOR_OF_SCALE_FLOOR);
    return nowMs - plateauStartMs <= SURGE_STALE_MS;
  });
}

// loadSurge(accountId, { personaId, now } = {})
// Returns { items: SurgeItem[] }. Honest empty ({ items: [] }) when there's no
// account, no DB, or no item survives the honesty gates — never a fabricated
// "all clear" item. `now` (epoch ms) is injectable for tests; defaults to
// wall-clock.
function loadSurge(accountId, { personaId, now } = {}) {
  const db = tryDb();
  if (!db) return { items: [] };
  const nowMs = Number.isFinite(now) ? now : Date.now();

  const account = db.prepare(
    'SELECT id FROM accounts WHERE id = ? AND archived_at IS NULL'
  ).get(accountId);
  if (!account) return { items: [] };

  const personaKeys = resolvePersonaPlatformKeys(db, accountId, personaId);

  const postItems = _loadPostSurgeItems(db, accountId, personaKeys);
  _attachPostMedians(db, postItems);

  // Releases are artist-level and are NEVER persona-scoped (matches the rest
  // of the codebase's streaming/discography posture — see dashboard-adapter.js
  // "Discography is ARTIST-LEVEL — never pass personaId").
  const releaseItems = _loadReleaseSurgeItems(db, accountId);
  _attachReleaseMedians(db, releaseItems);

  // Gate 2 (U26): scale-relative baseline-cliff floor.
  const flooredPosts = _applyScaleFloor(postItems);
  const flooredReleases = _applyScaleFloor(releaseItems);

  // Gate 6: wall-clock freshness — latest capture must be within SURGE_STALE_MS.
  const freshPosts = flooredPosts.filter((item) => _isFresh(item, nowMs));
  const freshReleases = flooredReleases.filter((item) => _isFresh(item, nowMs));

  // ONE batched history fetch per path, shared by gates 7, 9 and 10.
  const postHistory = _fetchPostHistory(db, freshPosts);
  const releaseHistory = _fetchReleaseHistory(db, freshReleases);
  const relKey = (item) => `${item._releaseId}\x00${item._platformKey}`;

  // Gate 9 (U26): pair window derived from the item's own capture cadence.
  const recentPosts = freshPosts.filter(
    (item) => _withinCadencePairWindow(item, postHistory.get(item._postId)));
  const recentReleases = freshReleases.filter(
    (item) => _withinCadencePairWindow(item, releaseHistory.get(relKey(item))));

  // Gate 7: spike-plateau recency — metric must still be moving within SURGE_STALE_MS.
  const activePosts = _applyPostPlateauGate(recentPosts, postHistory, nowMs);
  const activeReleases = _applyReleasePlateauGate(recentReleases, releaseHistory, nowMs);

  // Gate 10 (A7): interval-adjusted rate + residual against the item's own
  // interval noise — and, since U26, THE surge gate (_passesOwnHistory).
  for (const item of activePosts) {
    _attachIntervalRate(item, postHistory.get(item._postId), 'views');
  }
  for (const item of activeReleases) {
    _attachIntervalRate(item, releaseHistory.get(relKey(item)), 'streams');
  }
  const surgingPosts = activePosts.filter(_passesOwnHistory);
  const surgingReleases = activeReleases.filter(_passesOwnHistory);

  const all = surgingPosts.concat(surgingReleases)
    .sort(_compareRanked)
    .slice(0, TOP_N)
    .map(_publicShape);

  return { items: all };
}

module.exports = {
  loadSurge,
  SURGE_STALE_MS,
  MIN_RATE_BASELINE_INTERVALS,
  SURGE_MIN_RESIDUAL,
  SCALE_FLOOR_FRACTION,
  PAIR_WINDOW_INTERVALS,
  _passesOwnHistory,
  _cadenceMs,
  // Exported for focused unit tests of the A7 interval math.
  _logRatePerDay,
  _priorIntervalRates,
  _attachIntervalRate,
  _compareRanked,
  // Exported for a PERF-154-6 test asserting the release-surge query is
  // account-scoped (EXPLAIN QUERY PLAN uses idx_rmp_account_platform_captured,
  // not a full-table scan).
  _RELEASE_SURGE_SQL,
};
