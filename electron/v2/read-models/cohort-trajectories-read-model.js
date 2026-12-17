'use strict';

// ---------------------------------------------------------------------------
// Cohort trajectories read model — S6-C1 (S6-CONTENT-DECISIONS.md D2, INTERACTION-
// SPEC.md gap G4). Library's third view mode (grid|list|cohorts) needs a
// per-post ENGAGEMENT-OVER-POST-AGE curve, aligned at t=0 (publish), so posts
// published on different calendar dates can be overlaid on one small-multiples
// grid. The account-wide post-history/post-detail read models only expose the
// LATEST metric point per post — this is the one genuinely new backend method
// the wave needs (see G4 in INTERACTION-SPEC.md's drill table).
//
// COHORT DEFINITION (D2): a cohort is a PUBLISH-WINDOW bucket (posts grouped by
// when they went out — week or month, per opts.groupBy), not an audience
// segment and not a persona. Each cohort's "trajectory" is the set of its
// member posts' individual (daysSincePublish, engagementRate) series, each
// aligned at t=0 = the post's own published_at. There is no synthetic
// "average" curve fabricated across posts with different capture cadences —
// the renderer's smallMultiplesGrid draws one small panel per POST (D2: "the
// wave's backend unit; honest thin-panel for posts with <2 capture points,
// never a fabricated flat line"), grouped visually by cohort.
//
// GAP-HONESTY (hard requirement, D2 + owner charter): a post's series is built
// STRICTLY from its own post_metric_points rows. We never interpolate, never
// carry a value forward across a missing capture, and never synthesize a t=0
// point if the platform's first capture happened after publish. A post with
// fewer than MIN_POINTS_FOR_TRAJECTORY (2) capture rows still appears (so the
// cohort's post count / provenance is honest) but is flagged `thin: true` and
// ships only the points it actually has — the renderer draws a "thin data"
// treatment rather than fabricating a flat line across two guessed endpoints.
//
// MINIMUM COHORT SIZE (documented floor): a cohort (publish-window bucket) is
// suppressed from the `cohorts` list when it has FEWER THAN MIN_COHORT_POSTS
// (3) member posts. Rationale: with 1-2 posts a "trajectory grid" is really
// just "post detail" wearing a cohort label — not a genuine cross-post pattern
// — and showing it invites the reader to see a trend in noise. Suppressed
// cohorts are NOT silently dropped from the account: their posts still count
// toward `totalPosts`/`totalEligiblePosts`, and `suppressedCohortCount` in the
// return shape says how many buckets were folded out, so the empty/thin state
// is honest rather than mysteriously missing data. (Mirrors post-history's
// MIN_BASELINE=5 "too sparse to be meaningful" floor, D2 doesn't mandate a
// specific number, so this file is the source of truth for it — confirm with
// design/product if the bar should move.)
//
// METRIC: engagement rate — (likes + comments) / views * 100 — the SAME
// formula post-history-read-model.js's ENGAGEMENT_SQL and post-detail use, so
// "engagement" means one thing everywhere. Platforms that never report views
// (PLATFORMS_NO_VIEWS: bluesky) yield a null engagementRate at every point for
// that post — never a fabricated rate from a fabricated 0 view count. (Facebook
// is no longer in that set — it reports real views now.) Streaming-catalog rows
// (STREAMING_CATALOG_BASE_PLATFORMS) are
// excluded from the eligible-post universe entirely, mirroring post-history
// (this is Library/Content, not Discography).
//
// PERSONA SCOPING: threaded exactly like the other social read models —
// personaId == null (absent/unknown) == "All personas" == today's artist-total
// universe, byte-for-byte. A real persona scopes to its enabled platform_keys
// via the shared _persona-scope helper. Cohorts are posts, not streams, so this
// is squarely social-only territory (same posts universe as post-history).
//
// PROVENANCE: each point carries its own `capturedAt` (the source
// post_metric_points row's timestamp) so the caller can show "as of" honestly
// per point — never a single blanket "as of" for the whole curve, since a
// cohort's member posts are captured on independent schedules.
// ---------------------------------------------------------------------------

const { tryDb } = require('../db/helpers/db-safe');
const { resolvePersonaPlatformKeys, personaPlatformClause } = require('./_persona-scope');
const {
  STREAMING_CATALOG_BASE_PLATFORMS,
  measuredViews,
  measuredShares,
  measuredSaves,
} = require('./_metric-capability');
// Reuse post-detail's platform-capability gate for shares/saves (HARD-004) —
// one definition of "which platforms don't genuinely measure shares/saves"
// everywhere, rather than a second near-miss list here. post-detail-read-
// model.js has no require back into this file, so this is a one-way import.
// Same-post matching (loadSamePostTrajectories) reuses Compare's caption-core
// matcher verbatim — ONE definition of "the same post cross-posted" across the
// Compare screen and the post-detail lens, never a second near-miss algorithm.
// (compare-read-model requires only _metric-capability/shared modules; no
// require cycle back into this file.)
const { _captionCore, _isSoundCloudBareTitle, CORE_FLOOR_CHARS } = require('./compare-read-model');

// Honesty floors (documented above) — exported so tests can assert against the
// named constant rather than a magic number.
const MIN_POINTS_FOR_TRAJECTORY = 2; // fewer capture points → thin:true, no curve drawn
const MIN_COHORT_POSTS = 3;          // fewer member posts → cohort suppressed from the list

const EMPTY = Object.freeze({
  accountId: null,
  groupBy: 'week',
  rangeDays: null,
  totalEligiblePosts: 0,
  suppressedCohortCount: 0,
  cohorts: Object.freeze([]),
  latestPublishedDate: null,
  generatedAt: null,
});

function _nowIso() {
  return new Date().toISOString();
}

// PERF-154-6 (finding 4): _cohortKeyAndLabel is called ONCE PER ELIGIBLE POST
// (loadCohortTrajectories' main loop), but toLocaleDateString (an Intl
// formatter under the hood) only actually needs to run ONCE PER DISTINCT
// COHORT — every post in the same publish-week/month produces the identical
// label. Measured ~35ms/load across 37 distinct cohorts before this fix
// (i.e. the formatter was rebuilt and re-run once per POST, not once per
// cohort). `cache` is an OPTIONAL Map keyed on `${dateStr}|${groupBy}` —
// callers that don't pass one (e.g. direct unit tests of this function) get
// the exact old always-compute behavior; loadCohortTrajectories passes a
// fresh Map per call so the cache never leaks between accounts/requests and
// results stay identical for identical (dateStr, groupBy) inputs — the
// function is pure, so memoizing on its own inputs cannot change output.
function _cohortKeyAndLabel(publishedAt, groupBy, cache) {
  if (!publishedAt || typeof publishedAt !== 'string') return null;
  const dateStr = publishedAt.slice(0, 10);

  const cacheKey = `${dateStr}|${groupBy}`;
  if (cache && cache.has(cacheKey)) return cache.get(cacheKey);

  const d = new Date(`${dateStr}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) {
    if (cache) cache.set(cacheKey, null);
    return null;
  }

  let result;
  if (groupBy === 'month') {
    const key = dateStr.slice(0, 7); // YYYY-MM
    const label = d.toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
    result = { key, label };
  } else {
    // 'week' (default): ISO week, Monday start. getUTCDay(): 0=Sun..6=Sat.
    const dow = d.getUTCDay();
    const isoDow = dow === 0 ? 7 : dow; // 1..7, Mon..Sun
    const monday = new Date(d);
    monday.setUTCDate(d.getUTCDate() - (isoDow - 1));
    const mondayStr = monday.toISOString().slice(0, 10);
    // ISO week number for a stable, lexically-sortable key.
    const isoWeekNum = _isoWeekNumber(monday);
    const isoYear = monday.getUTCFullYear();
    const key = `${isoYear}-W${String(isoWeekNum).padStart(2, '0')}`;
    const mondayLabel = monday.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
    const label = `Week of ${mondayLabel}`;
    result = { key, label, weekStart: mondayStr };
  }

  if (cache) cache.set(cacheKey, result);
  return result;
}

// ISO-8601 week number for a UTC Monday-normalized date.
function _isoWeekNumber(mondayUtcDate) {
  const target = new Date(Date.UTC(mondayUtcDate.getUTCFullYear(), mondayUtcDate.getUTCMonth(), mondayUtcDate.getUTCDate()));
  const dayNum = (target.getUTCDay() + 6) % 7; // Mon=0..Sun=6
  target.setUTCDate(target.getUTCDate() - dayNum + 3); // nearest Thursday
  const firstThursday = new Date(Date.UTC(target.getUTCFullYear(), 0, 4));
  const firstThursdayDow = (firstThursday.getUTCDay() + 6) % 7;
  firstThursday.setUTCDate(firstThursday.getUTCDate() - firstThursdayDow + 3);
  const diffMs = target - firstThursday;
  return 1 + Math.round(diffMs / (7 * 24 * 60 * 60 * 1000));
}

// Whole-day offset from publish, floored (never negative — a capture that
// somehow precedes the recorded publish time is clamped to day 0 rather than
// producing a negative x-axis position; this is a defensive floor, not a data
// correction — the raw capturedAt is still carried on the point).
//
// PERF-154-6 (finding 4): accepts `pubMs` — the ALREADY-PARSED publish-date
// epoch-ms — rather than re-parsing `publishedAt` itself. publishedAt is one
// constant per post but this function used to be called once per metric
// point in that post's series (_buildPostEntry's map), so `new Date(publishedAt)`
// was re-run per point for a value that never changes across the loop.
// Callers with a raw ISO string still work by pre-parsing it once themselves.
function _daysSincePublish(pubMs, capturedAt) {
  const cap = new Date(capturedAt).getTime();
  if (!Number.isFinite(pubMs) || !Number.isFinite(cap)) return null;
  const days = Math.floor((cap - pubMs) / (24 * 60 * 60 * 1000));
  return days < 0 ? 0 : days;
}

// Shared post-entry builder: one eligible-posts row + its raw metric-point
// history → the canonical trajectory post shape ({ postId, platform,
// basePlatform, postType, caption, publishedAt, pointCount, thin, series }).
// Used by BOTH the publish-window cohorts (loadCohortTrajectories) and the
// cross-platform same-post lens (loadSamePostTrajectories) so "a post's
// trajectory" is one definition everywhere — gap-honest, null-views for
// PLATFORMS_NO_VIEWS, engagement rate never derived from a fabricated 0.
function _buildPostEntry(row, rawPoints) {
  // HARD-004 / HARD-019 capability gate, applied PER POINT (a trajectory plots
  // every point, so a single fabricated 0 anywhere in the series draws a false
  // dip). The three `measured*` predicates are the SAME ones post-history,
  // post-detail, dashboard, calendar and compare call — capability-based
  // honesty, not a "saves only exist for tiktok" special case.
  const shape = { base_platform: row.base_platform, post_type: row.post_type, url: row.url };
  // PERF-154-6 (finding 4): row.published_at is a CONSTANT for every point in
  // this post's series — parse it once here rather than inside the per-point
  // map below (was re-parsed once per metric point).
  const pubMs = new Date(row.published_at).getTime();
  const series = (rawPoints || []).map((pt) => {
    const dayOffset = _daysSincePublish(pubMs, pt.captured_at);
    const views = measuredViews({ ...shape, views: pt.views });
    const likes = pt.likes != null ? Number(pt.likes) : null;
    const comments = pt.comments != null ? Number(pt.comments) : null;
    const shares = measuredShares({ ...shape, shares: pt.shares });
    const saves = measuredSaves({ ...shape, saves: pt.saves });
    // Engagement rate: null unless views is a genuine positive measurement —
    // never derived from a fabricated/coalesced 0 (mirrors ENGAGEMENT_SQL).
    const engagementRate = (views != null && views > 0)
      ? Math.round(((likes || 0) + (comments || 0)) * 10000 / views) / 100
      : null;
    return {
      dayOffset,
      capturedAt: pt.captured_at,
      engagementRate,
      views,
      likes,
      comments,
      shares,
      saves,
    };
  }).filter((pt) => pt.dayOffset != null);
  // `measures`: DERIVED from the already-gated point data (never a hardcoded
  // "platform === tiktok" check) — true only when at least one point in THIS
  // post's own series actually carries a non-null value for that metric. A
  // platform that doesn't measure shares/saves at all will have every point
  // nulled above, so `measures.<metric>` naturally comes out false — the
  // never-cross-platform-saves rule (saves are TikTok-only in practice) falls
  // out of data presence rather than being asserted by name anywhere here.
  const measures = {
    shares: series.some((pt) => pt.shares != null),
    saves: series.some((pt) => pt.saves != null),
  };
  return {
    postId: row.id,
    platform: row.platform_key,
    basePlatform: row.base_platform,
    postType: row.post_type || null,
    caption: row.caption || row.title || row.description || 'Untitled post',
    publishedAt: row.published_at,
    pointCount: series.length,
    thin: series.length < MIN_POINTS_FOR_TRAJECTORY,
    measures,
    series,
  };
}

// loadCohortTrajectories(accountId, opts)
// opts: { range?: number (days, publish-window lookback relative to the WALL
//         CLOCK; null/0/absent = all time — for a caller with no real dates
//         of its own, e.g. the Library screen asking for "the last 90 days"
//         right now), startDate?: string ('YYYY-MM-DD' inclusive lower bound
//         on published_at), endDate?: string ('YYYY-MM-DD' inclusive upper
//         bound on published_at), groupBy?: 'week'|'month' (default 'week'),
//         personaId?: string }
//
// ITEM 2 FIX (report R3/S9 Codex cold-audit): `startDate`/`endDate` are
// explicit bounds a caller with real dates of its own — the report composer —
// supplies. When either is present it SUPERSEDES the wall-clock-relative
// `range`, the same precedence post-history-read-model.js's own
// startDate/asOfDate documents. `range` remains wall-clock for callers that
// genuinely mean "right now" (the live Library screen via ipc-handlers.js).
//
// Returns EMPTY when the DB is unavailable or the account is missing/archived.
// Never throws.
function loadCohortTrajectories(accountId, opts = {}) {
  const groupBy = opts.groupBy === 'month' ? 'month' : 'week';
  const rangeDays = Number.isFinite(Number(opts.range)) && Number(opts.range) > 0
    ? Math.floor(Number(opts.range)) : null;
  const startDate = (typeof opts.startDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(opts.startDate))
    ? opts.startDate : null;
  const endDate = (typeof opts.endDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(opts.endDate))
    ? opts.endDate : null;

  const db = tryDb();
  if (!db) return { ...EMPTY, groupBy, rangeDays };

  const account = db.prepare(
    'SELECT id FROM accounts WHERE id = ? AND archived_at IS NULL'
  ).get(accountId);
  if (!account) return { ...EMPTY, accountId, groupBy, rangeDays };

  const personaKeys = resolvePersonaPlatformKeys(db, accountId, opts.personaId);
  const personaClause = personaPlatformClause(personaKeys, 'p');

  const catalogExcludePlatforms = [...STREAMING_CATALOG_BASE_PLATFORMS];
  const catalogExcludeClause = catalogExcludePlatforms.length
    ? ` AND p.base_platform NOT IN (${catalogExcludePlatforms.map(() => '?').join(',')})`
    : '';

  // Explicit startDate supersedes the wall-clock-relative range for the
  // lower bound; explicit endDate adds an upper bound range alone never had
  // (a report's window has a real end, not just "the last N days up to
  // today").
  const rangeClause = startDate
    ? ' AND p.published_at IS NOT NULL AND substr(p.published_at,1,10) >= ?'
    : (rangeDays ? " AND p.published_at IS NOT NULL AND substr(p.published_at,1,10) >= date('now', ?)" : '');
  const rangeParams = startDate ? [startDate] : (rangeDays ? [`-${rangeDays} days`] : []);
  const endClause = endDate ? ' AND substr(p.published_at,1,10) <= ?' : '';
  const endParams = endDate ? [endDate] : [];

  // Eligible posts: same universe as post-history (social content, catalog
  // rows excluded, persona-scoped when active). published_at IS NOT NULL is
  // required here (unlike post-history's optional range) because cohorting is
  // BY publish date — a post with an unknown publish date cannot be bucketed
  // or aligned at t=0, so it is honestly excluded rather than dumped in an
  // "unknown" bucket that would misrepresent the cohort's window.
  const eligibleRows = db.prepare(`
    SELECT p.id AS id, p.base_platform AS base_platform, p.platform_key AS platform_key,
           p.post_type AS post_type, p.caption AS caption, p.title AS title,
           p.description AS description, p.published_at AS published_at
    FROM posts p
    WHERE p.account_id = ? AND p.deleted_at IS NULL
      AND p.published_at IS NOT NULL
      ${catalogExcludeClause}${personaClause.sql}${rangeClause}${endClause}
    ORDER BY p.published_at ASC
  `).all(accountId, ...catalogExcludePlatforms, ...personaClause.params, ...rangeParams, ...endParams);

  if (!eligibleRows.length) return { ...EMPTY, accountId, groupBy, rangeDays, generatedAt: _nowIso() };

  // ITEM 2 FIX: the account's own latest ELIGIBLE post date (before the
  // MIN_COHORT_POSTS suppression below folds small cohorts out of the
  // printed list) — an unbounded discovery call (no range/startDate/endDate)
  // uses this so a caller with no window.end of its own can anchor on the
  // dataset's OWN clock rather than the wall clock, the same posture
  // pitching.js's W4 fix takes for its own lane. Rows are ORDER BY
  // published_at ASC, so the last row is the max.
  const latestPublishedDate = eligibleRows[eligibleRows.length - 1].published_at || null;

  // One query for every eligible post's full metric-point HISTORY (not just
  // latest) — this is what makes a "trajectory" possible. account_id-scoped
  // (migration 036) so this walks idx_pmp_account_post_captured, not a
  // cross-tenant scan.
  const postIds = eligibleRows.map((r) => r.id);
  const placeholders = postIds.map(() => '?').join(',');
  // 1.9 N7: keeps the table, not post_metric_daily: every reading is placed at its own days-since-publish offset.
  const pointRows = db.prepare(`
    SELECT post_id AS post_id, captured_at AS captured_at,
           likes AS likes, comments AS comments, views AS views,
           shares AS shares, saves AS saves
    FROM post_metric_points
    WHERE account_id = ? AND post_id IN (${placeholders})
    ORDER BY post_id ASC, captured_at ASC
  `).all(accountId, ...postIds);

  const pointsByPost = new Map();
  for (const row of pointRows) {
    if (!pointsByPost.has(row.post_id)) pointsByPost.set(row.post_id, []);
    pointsByPost.get(row.post_id).push(row);
  }

  // Bucket posts into cohorts, building each post's gap-honest series.
  const cohortMap = new Map(); // key -> { key, label, weekStart?, posts: [] }
  let totalEligiblePosts = 0;
  // PERF-154-6 (finding 4): one label cache per call, keyed on the function's
  // own (dateStr, groupBy) inputs — see _cohortKeyAndLabel's comment.
  const labelCache = new Map();

  for (const row of eligibleRows) {
    const bucket = _cohortKeyAndLabel(row.published_at, groupBy, labelCache);
    if (!bucket) continue; // unparseable date — honestly excluded
    totalEligiblePosts += 1;

    const entry = _buildPostEntry(row, pointsByPost.get(row.id) || []);

    if (!cohortMap.has(bucket.key)) {
      cohortMap.set(bucket.key, { key: bucket.key, label: bucket.label, weekStart: bucket.weekStart || null, posts: [] });
    }
    cohortMap.get(bucket.key).posts.push(entry);
  }

  // Sort cohorts chronologically by key (both 'week' YYYY-Www and 'month'
  // YYYY-MM keys are lexically sortable), apply the MIN_COHORT_POSTS floor.
  const allCohorts = [...cohortMap.values()].sort((a, b) => a.key.localeCompare(b.key));
  const cohorts = [];
  let suppressedCohortCount = 0;
  for (const c of allCohorts) {
    if (c.posts.length < MIN_COHORT_POSTS) {
      suppressedCohortCount += 1;
      continue;
    }
    cohorts.push({
      key: c.key,
      label: c.label,
      weekStart: c.weekStart,
      postCount: c.posts.length,
      posts: c.posts,
    });
  }

  return {
    accountId,
    groupBy,
    rangeDays,
    totalEligiblePosts,
    suppressedCohortCount,
    cohorts,
    latestPublishedDate,
    generatedAt: _nowIso(),
  };
}

// ── loadSamePostTrajectories(accountId, postId) ──────────────────────────────
//
// The post-detail "this post across platforms" lens (owner ruling 2026-07-13:
// "The cohort should be the same post that was reposted across platforms…
// allows us to see at a glance how the same post performed on diff platforms").
// Supersedes the publish-week bucket for THAT chart only — Library's cohorts
// view keeps loadCohortTrajectories' publish-window semantics (D2).
//
// MATCHING: Compare's caption-core key (_captionCore — hashtags stripped, NFC/
// invisible-char/lowercase/whitespace normalized, CORE_FLOOR_CHARS floor), so
// this lens and the Compare screen agree post-for-post on what "the same post"
// means. One representative per platform_key (compound keys like instagram_2
// stay distinct — a second account's repost is its own line), closest publish
// time to the focal post wins among same-platform duplicates. The focal post's
// own platform_key is excluded from mates (a later same-account re-upload is
// not a cross-platform comparison).
//
// Statuses (never throws):
//   'ready'       — focal + ≥1 cross-platform copy; `posts` = focal FIRST,
//                   then mates, each in the same trajectory shape as
//                   loadCohortTrajectories' posts (shared _buildPostEntry).
//   'unmatchable' — focal caption's core is empty/under the 8-char floor
//                   (hashtag-only, emoji-only, bare short title) — honest
//                   "can't match this one", distinct from "no copies found".
//   'no-match'    — matchable caption but zero copies on other platforms
//                   (also the shape for missing account/post/publish date or
//                   an unavailable DB).
//
// spanDays: whole-day gap between the earliest and latest publish across the
// group — surfaced so the renderer can flag a suspicious multi-week "match"
// the same way Compare's confidence tiers do.
function loadSamePostTrajectories(accountId, postId) {
  const numericPostId = Number(postId);
  const empty = {
    accountId: accountId || null,
    postId: Number.isFinite(numericPostId) ? numericPostId : null,
    status: 'no-match',
    spanDays: null,
    posts: [],
    generatedAt: null,
  };
  const db = tryDb();
  if (!db) return empty;
  const account = db.prepare(
    'SELECT id FROM accounts WHERE id = ? AND archived_at IS NULL'
  ).get(accountId);
  if (!account) return empty;

  const focal = db.prepare(`
    SELECT p.id AS id, p.base_platform AS base_platform, p.platform_key AS platform_key,
           p.post_type AS post_type, p.caption AS caption, p.title AS title,
           p.description AS description, p.published_at AS published_at
    FROM posts p
    WHERE p.id = ? AND p.account_id = ? AND p.deleted_at IS NULL
  `).get(numericPostId, accountId);
  // No publish date → t=0 alignment is impossible; honestly no comparison.
  if (!focal || !focal.published_at) return { ...empty, generatedAt: _nowIso() };

  const focalRaw = focal.caption || focal.title || focal.description || '';
  const { core } = _captionCore(focalRaw);
  if (!core || core.length < CORE_FLOOR_CHARS) {
    return { ...empty, status: 'unmatchable', generatedAt: _nowIso() };
  }

  const catalogExcludePlatforms = [...STREAMING_CATALOG_BASE_PLATFORMS];
  const catalogExcludeClause = catalogExcludePlatforms.length
    ? ` AND p.base_platform NOT IN (${catalogExcludePlatforms.map(() => '?').join(',')})`
    : '';
  const candidates = db.prepare(`
    SELECT p.id AS id, p.base_platform AS base_platform, p.platform_key AS platform_key,
           p.post_type AS post_type, p.caption AS caption, p.title AS title,
           p.description AS description, p.published_at AS published_at
    FROM posts p
    WHERE p.account_id = ? AND p.deleted_at IS NULL
      AND p.id != ? AND p.platform_key != ?
      AND p.published_at IS NOT NULL
      ${catalogExcludeClause}
  `).all(accountId, focal.id, focal.platform_key, ...catalogExcludePlatforms);

  const focalPub = new Date(focal.published_at).getTime() || 0;
  const byPlatform = new Map(); // platform_key -> closest-publish matching row
  for (const row of candidates) {
    if (_isSoundCloudBareTitle(row)) continue;
    const raw = row.caption || row.title || row.description || '';
    if (!raw.trim()) continue;
    if (_captionCore(raw).core !== core) continue;
    const dist = Math.abs((new Date(row.published_at).getTime() || 0) - focalPub);
    const prev = byPlatform.get(row.platform_key);
    const prevDist = prev ? Math.abs((new Date(prev.published_at).getTime() || 0) - focalPub) : Infinity;
    if (dist < prevDist) byPlatform.set(row.platform_key, row);
  }
  const mates = [...byPlatform.values()]
    .sort((a, b) => String(a.platform_key).localeCompare(String(b.platform_key)));
  if (!mates.length) return { ...empty, status: 'no-match', generatedAt: _nowIso() };

  const groupRows = [focal, ...mates];
  const ids = groupRows.map((r) => r.id);
  // 1.9 N7: keeps the table, not post_metric_daily: every reading is placed at its own days-since-publish offset.
  const pointRows = db.prepare(`
    SELECT post_id AS post_id, captured_at AS captured_at,
           likes AS likes, comments AS comments, views AS views,
           shares AS shares, saves AS saves
    FROM post_metric_points
    WHERE account_id = ? AND post_id IN (${ids.map(() => '?').join(',')})
    ORDER BY post_id ASC, captured_at ASC
  `).all(accountId, ...ids);
  const pointsByPost = new Map();
  for (const row of pointRows) {
    if (!pointsByPost.has(row.post_id)) pointsByPost.set(row.post_id, []);
    pointsByPost.get(row.post_id).push(row);
  }

  const posts = groupRows.map((r) => _buildPostEntry(r, pointsByPost.get(r.id) || []));
  const times = groupRows
    .map((r) => new Date(r.published_at).getTime())
    .filter((t) => Number.isFinite(t));
  const spanDays = times.length
    ? Math.round((Math.max(...times) - Math.min(...times)) / (24 * 60 * 60 * 1000))
    : null;

  return {
    accountId,
    postId: focal.id,
    status: 'ready',
    spanDays,
    posts,
    generatedAt: _nowIso(),
  };
}

module.exports = {
  loadCohortTrajectories,
  loadSamePostTrajectories,
  MIN_POINTS_FOR_TRAJECTORY,
  MIN_COHORT_POSTS,
  // Exported for a PERF-154-6 test proving the label-memoization refactor is
  // pure/equivalent (cached vs uncached calls agree; same inputs always
  // produce the same output).
  _cohortKeyAndLabel,
  _daysSincePublish,
};
