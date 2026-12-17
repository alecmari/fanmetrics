'use strict';

const { tryDb } = require('../db/helpers/db-safe');
const { snapshotsFrom } = require('./_effective-snapshots');
// 2026-09-27 optimize-16 D13: Central is the one day basis (display default).
const { centralDaySql, centralDayKey } = require('./_date-utils');
const { resolvePersonaPlatformKeys, personaPlatformClause } = require('./_persona-scope');
// DEEP-032 / DEEP-059 / HARD-019: single-source metric capability. The gate is no
// longer a platform-NAME test here — `measuredViews`/`measuredShares` key on
// (base_platform, post_type, value) so list, detail, compare, and export answer
// identically for the same row. See _metric-capability.js for the evidence table.
const {
  STREAMING_CATALOG_BASE_PLATFORMS,
  measuredViews,
  measuredShares,
  measuredSaves,
  viewBearingSqlExclusion,
} = require('./_metric-capability');
// ONE shared normalizer with buildReleaseKey + the CSV parsers, so a scraped
// caption resolves to the exact key a release is stored under (see release-title).
const { normalizeReleaseTitle: _normalizeTitle } = require('../db/helpers/release-title');
// ONE shared type taxonomy — post-type → category mapping shared with
// calendar-read-model so both surfaces classify identically.
const {
  TYPE_CATEGORY_TOKENS: _TYPE_CATEGORY_TOKENS,
  REEL_DEFAULT_BASE_PLATFORMS: _REEL_DEFAULT_BASE_PLATFORMS,
} = require('../db/helpers/post-type-category');
// optimize-16 w0-7: THE ONE definition of "the same post" — Compare's matcher,
// extracted, plus the creative-suggestion tiers Content uses.
const { suggestSameCreatives, RULES_VERSION: CREATIVE_RULES_VERSION, autoGroupKeys } = require('./_same-post-match');
// numbers-17: signed-CDN cover expiry + freshest-wins (read-side fallback).
const { isCoverExpired, pickFresherCover } = require('../db/helpers/cover-freshness');
// release-18 insights: the account's own typical range (25th–75th percentile of
// views, last 12 weeks) — an ADDITIVE per-row field beside typicalMultiple.
const { TYPICAL_RANGE_RULES, typicalRangeOf, typicalRangeForPost } = require('./_typical-range');
// 1.9 D Content Task 6: the row's source card, from the same helper post detail
// uses over the same latest metric point.
const { sourceFactsForPostPoint, peerLabels } = require('./presentation/source-facts');


// Build the account's Spotify release-enrichment index: normalized-title →
// { streams, saves, playlistAdds, capturedAt } drawn from the LATEST
// (MAX captured_at) spotify release_metric_point per release.
//
// Releases are ARTIST-LEVEL — joined on account_id only, NOT persona-scoped.
// This is purely a read-time LEFT-JOIN enrichment of imported CSV data onto the
// scraper's spotify posts; it never touches the scraper or CSV write paths.
//
// Only title-keyed releases (canonical_key LIKE 'title:%') can match a post
// caption — UPC/ISRC-keyed releases have no title in their key, so they are
// (correctly) skipped here and the post's release* fields stay null. We key the
// map by the title suffix so the JS-side match is a single Map.get per spotify
// post (no N+1 per-post query). One query for the account; map in JS.
function _buildSpotifyReleaseIndex(db, accountId) {
  const rows = db.prepare(`
    SELECT r.canonical_key AS canonical_key,
           mp.streams       AS streams,
           mp.saves         AS saves,
           mp.playlist_adds AS playlist_adds,
           mp.captured_at   AS captured_at
      FROM releases r
      JOIN (
        SELECT rmp.release_id, rmp.streams, rmp.saves, rmp.playlist_adds, rmp.captured_at
          FROM release_metric_points rmp
          JOIN (
            SELECT release_id, MAX(captured_at) AS c
              FROM release_metric_points
             WHERE platform_key = 'spotify'
             GROUP BY release_id
          ) lm ON lm.release_id = rmp.release_id AND lm.c = rmp.captured_at
         WHERE rmp.platform_key = 'spotify'
      ) mp ON mp.release_id = r.id
     WHERE r.account_id = ? AND r.canonical_key LIKE 'title:%'
  `).all(accountId);

  const byTitle = new Map(); // normalized-title -> latest spotify metric row
  for (const row of rows) {
    // canonical_key is exactly `title:<normalized>`; the normalized portion is
    // already in buildReleaseKey's shape, so strip the prefix and key on it.
    const key = String(row.canonical_key || '').slice('title:'.length);
    if (!key) continue;
    byTitle.set(key, row);
  }
  return byTitle;
}

// STREAMING_CATALOG_BASE_PLATFORMS (imported above): streaming-catalog base
// platforms whose posts table rows are TRACK CATALOG entries written by the old
// Apify-era scrapers, not social content posts. These rows duplicate the
// Discography surface (streams stored as 'views', 0 likes/comments, post_type
// NULL) and pollute Content performance. Excluded at READ TIME so the data is
// never deleted. SoundCloud is intentionally NOT in the set: it is a social
// audio platform whose tracks have genuine likes/comments/reposts.
//
// HARD-019: view capability is decided by `measuredViews` (imported above), not
// by a platform-name Set here. The rule is (base_platform, post_type) SHAPE plus
// a `> 0` VALUE test: Bluesky has no impression metric at all; Instagram static
// images and Facebook photo/text posts have none either (their stored 0s were
// fabrications, MAX(views)=0 across every such row on the live workspace); and on
// a shape that DOES report views, a lifetime counter reading 0 is a failed read.
// Facebook video/reel and Instagram reel/video report real views and flow through.

// Type-filter category map — imported from the ONE shared taxonomy module so
// both post-history and calendar read models classify identically (item 5).
// See electron/v2/db/helpers/post-type-category.js for the full commentary.
const TYPE_CATEGORY_TOKENS = _TYPE_CATEGORY_TOKENS;
const REEL_DEFAULT_BASE_PLATFORMS = _REEL_DEFAULT_BASE_PLATFORMS;

// B10: platforms whose NULL/empty post_type defaults to "video" rather than
// "post". YouTube's scraper does not always populate post_type, but every
// YouTube post IS long-form video — the same platform-inference _classifyPostCategory
// below already applies (NULL + youtube → 'video'). _buildTypeClause's 'video'
// branch previously did an exact-token match only, so a NULL-typed YouTube row
// never matched type=video and silently dropped out of "Top video engagement".
// Kept local to this file (not the shared post-type-category.js taxonomy) so
// the fix is scoped to Content/post-history and does not change calendar-read-model's
// NULL-YouTube bucket (out of this fix's scope).
const VIDEO_DEFAULT_BASE_PLATFORMS = new Set(['youtube']);

// Resolve a chip token to its concrete post_type token list. Returns null when
// the token isn't a known category (caller then applies no type filter). An
// exact concrete token (e.g. 'image') that isn't a category key still works as a
// single-token match so legacy/direct callers keep functioning.
function resolveTypeTokens(type) {
  if (!type) return null;
  const key = String(type).trim().toLowerCase();
  if (!key) return null;
  if (TYPE_CATEGORY_TOKENS[key]) return TYPE_CATEGORY_TOKENS[key];
  return [key];
}

// Build a platform-aware type filter clause + its bound params.
//
// The problem with a naive COALESCE(post_type, '') IN (...) for the 'post'
// category is that TikTok rows with NULL post_type display as "Reel" (the
// base-aware fallback in postTypeLabel), but the filter was incorrectly
// routing them to the "Posts" bucket because NULL → '' → '' matches the
// post bucket's '' token. The fix: '' is no longer in TYPE_CATEGORY_TOKENS.
// Instead, we add an explicit OR arm for NULL/empty post_type that is
// platform-gated:
//
//   type=reel:   LOWER(post_type) IN (reel,clip,...) OR
//                (post_type IS NULL OR post_type='') AND p.base_platform IN (tiktok,...)
//   type=video:  LOWER(post_type) IN (video) OR
//                (post_type IS NULL OR post_type='') AND p.base_platform IN (youtube,...)
//   type=post:   LOWER(post_type) IN (post,image,...) OR
//                (post_type IS NULL OR post_type='') AND p.base_platform NOT IN (tiktok,youtube,...)
//
// B10: the 'video' arm's platform gate (VIDEO_DEFAULT_BASE_PLATFORMS) mirrors
// _classifyPostCategory's existing NULL+youtube→'video' platform-inference
// further down this file — a NULL-typed YouTube row IS a video and must be
// reachable via type=video / "Top video engagement", the same way a NULL-typed
// TikTok row is already reachable via type=reel.
//
// Returns { sql, params } where sql is an AND-prefixed clause or '' when no
// type filter is active. params is the flat array of bound values.
function _buildTypeClause(type) {
  const tokens = resolveTypeTokens(type);
  if (!tokens) return { sql: '', params: [] };

  const category = String(type || '').trim().toLowerCase();
  const placeholders = tokens.map(() => '?').join(', ');
  const tokenParams = tokens.map((t) => t.toLowerCase());

  // Reel-default platforms list for the NULL arm.
  const reelPlatforms = [...REEL_DEFAULT_BASE_PLATFORMS];
  const reelPlatPlaceholders = reelPlatforms.map(() => '?').join(', ');
  // B10: video-default platforms list for the NULL arm.
  const videoPlatforms = [...VIDEO_DEFAULT_BASE_PLATFORMS];
  const videoPlatPlaceholders = videoPlatforms.map(() => '?').join(', ');

  if (category === 'reel') {
    // Explicit reel tokens OR NULL/empty on reel-default platforms.
    const sql = ` AND (LOWER(p.post_type) IN (${placeholders})` +
      ` OR (COALESCE(p.post_type,'') = '' AND p.base_platform IN (${reelPlatPlaceholders})))`;
    return { sql, params: [...tokenParams, ...reelPlatforms] };
  }

  if (category === 'video') {
    // B10: explicit video tokens OR NULL/empty on video-default platforms
    // (YouTube) — same NULL-routing shape as the reel/post branches below.
    const sql = ` AND (LOWER(p.post_type) IN (${placeholders})` +
      ` OR (COALESCE(p.post_type,'') = '' AND p.base_platform IN (${videoPlatPlaceholders})))`;
    return { sql, params: [...tokenParams, ...videoPlatforms] };
  }

  if (category === 'post') {
    // Explicit post tokens OR NULL/empty on NON-reel-default AND NON-video-default
    // platforms (B10: a NULL-typed YouTube row belongs to 'video', not 'post').
    const sql = ` AND (LOWER(p.post_type) IN (${placeholders})` +
      ` OR (COALESCE(p.post_type,'') = '' AND p.base_platform NOT IN (${reelPlatPlaceholders})` +
      ` AND p.base_platform NOT IN (${videoPlatPlaceholders})))`;
    return { sql, params: [...tokenParams, ...reelPlatforms, ...videoPlatforms] };
  }

  // All other categories: exact token match only, no NULL routing.
  return {
    sql: ` AND LOWER(COALESCE(p.post_type,'')) IN (${placeholders})`,
    params: tokenParams,
  };
}

// Engagement rate is NEVER persisted by the scrapers (the stored
// metric-point column is always NULL/0), so we DERIVE it from the latest
// metric point: (likes + comments) / views, as a percentage, when views > 0.
// Posts with no views (e.g. some photo/text posts) yield NULL → the UI shows
// an honest "—" rather than a fake 0%. This same expression drives both the
// engagement column and the "Top engagement" sort so they agree.
const ENGAGEMENT_SQL =
  'CASE WHEN COALESCE(mp.views, 0) > 0 ' +
  'THEN ROUND((COALESCE(mp.likes, 0) + COALESCE(mp.comments, 0)) * 100.0 / mp.views, 2) ' +
  'ELSE NULL END';

// Every sort ends on the post id, a unique key, so rows that tie on every
// other key keep one order and paging (LIMIT / OFFSET) never skips one post
// and shows another twice (1.9 Plan F, P9).
const SORT_SQL = {
  recent:        'p.published_at DESC NULLS LAST, p.indexed_at DESC, p.id DESC',
  oldest:        'p.published_at ASC  NULLS LAST, p.indexed_at ASC, p.id ASC',
  mostLikes:     'COALESCE(mp.likes, 0) DESC, p.published_at DESC NULLS LAST, p.id DESC',
  mostViews:     'COALESCE(mp.views, 0) DESC, p.published_at DESC NULLS LAST, p.id DESC',
  // Rank by the DERIVED engagement rate (the stored column is always empty).
  topEngagement: `COALESCE(${ENGAGEMENT_SQL}, 0) DESC, p.published_at DESC NULLS LAST, p.id DESC`,
};

// Normalize the platform filter to a (possibly empty) list of platform keys.
// Accepts a single string (back-compat) OR an array (multi-select). Empty list
// = "show all" (no clause emitted), mirroring _persona-scope's empty guard.
function normalizePlatformList(platform) {
  if (Array.isArray(platform)) return platform.filter((p) => typeof p === 'string' && p);
  return platform ? [String(platform)] : [];
}

// Escape SQL LIKE wildcards in a user-supplied search string. Only % and _
// need escaping (SQLite LIKE escape char is '\'). Backslashes are escaped first
// so they don't double-escape the subsequent replacements.
function _escapeLike(s) {
  return String(s).replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_');
}

// 1.6-C: per-post DAY-COLLAPSED capture history for the Content › Posts trend.
//
// The list query reads only each post's LATEST metric point, so without this the
// renderer had no dated series and printed a false "no dated trend captures"
// empty on every post. OPT-IN: runs only when opts.withHistory === true (the
// Content adapter asks for it; Explore Outliers, the export adapter and report top
// posts do not, so they neither pay the extra query nor carry the payload, and
// their rows have no `history` key at all). ONE bounded query per page (never per
// row): for the page's post ids, pick the LAST capture of each UTC calendar day.
// The DAY rule matches post-detail-read-model's _collapseToDaily (UTC
// 'YYYY-MM-DD' slice of captured_at, never local time; last capture of the day
// wins; cumulative counters, so the day's latest value IS the day's figure;
// DST-safe). The VIEWS VALUES do not fully match: history applies the
// measuredViews gate below (a stored 0 is a failed read -> null), while
// post-detail's chart views series plots the raw stored value, 0 included. That
// divergence is a known follow-up in post-detail, deliberately not changed here.
// The inner GROUP BY walks idx_pmp_account_post_captured; the
// outer join resolves each (post_id, MAX(captured_at)) through the UNIQUE
// (post_id, captured_at) autoindex, so the figures come from that exact row — not
// from SQLite's bare-column MAX behaviour, and never a per-column MAX. Same-instant
// duplicate captures (…:20.220Z / …:20.255Z) share a day and collapse to one entry.
//
// Null honesty (HARD-018/HARD-019): views go through the SAME measuredViews gate
// the row's own `views` field uses, keyed on the post's own base_platform/post_type/url, so a platform
// or shape that never measures views yields null and a 0 lifetime counter is a
// failed read (null). likes/comments preserve SQL NULL — never `?? 0`.
//
// The page limit clamps at 500, so one chunk suffices today; chunking keeps the IN
// list bounded far under SQLite's variable limit if that clamp ever moves.
const HISTORY_ID_CHUNK = 500;

function _loadDailyHistory(db, accountId, postRows) {
  const byPost = new Map(); // post id -> [{ day, capturedAt, views, likes, comments }] ASC
  if (!postRows.length) return byPost;
  const rowById = new Map(postRows.map((row) => [row.id, row]));
  const ids = [...rowById.keys()];
  // 2026-09-27 optimize-16 D13: deliberately still the UTC day of captured_at —
  // this series is pinned to post-detail's chart.xLabels (same last-of-day
  // rule), and post-detail is outside the D13 unit. Move both together.
  for (let i = 0; i < ids.length; i += HISTORY_ID_CHUNK) {
    const chunk = ids.slice(i, i + HISTORY_ID_CHUNK);
    const placeholders = chunk.map(() => '?').join(',');
    // 1.9 Plan E N7: the day rule lives in the view post_metric_daily (migration 095).
    const points = db.prepare(`
      SELECT post_id, captured_at, likes, comments, views
        FROM post_metric_daily
       WHERE account_id = ? AND post_id IN (${placeholders})
       ORDER BY post_id, captured_at ASC
    `).all(accountId, ...chunk);
    for (const pt of points) {
      const post = rowById.get(pt.post_id);
      if (!post) continue;
      let list = byPost.get(pt.post_id);
      if (!list) { list = []; byPost.set(pt.post_id, list); }
      list.push({
        day: String(pt.captured_at).slice(0, 10),
        capturedAt: pt.captured_at,
        views: measuredViews({ ...post, views: pt.views }),
        likes: pt.likes != null ? Number(pt.likes) : null,
        comments: pt.comments != null ? Number(pt.comments) : null,
      });
    }
  }
  return byPost;
}

// ── Window anchor (optimize-16 w0-7, gap1-07) ────────────────────────────────
//
// "Last N days" used to end on SQLite's date('now') — the wall clock. When the
// captures are stale that window slides past the data: on the real clone
// (2026-09-25) Elias Thorne's newest post capture is 2026-09-21, so a wall-clock
// "last 7 days" started on Sep 18 and held 2 posts, hiding the Voice/Dubré clip
// published Sep 14-16. Every window now ends on a date that comes from capture
// data:
//   1. opts.asOfDate when the caller pins one ('asOfDate');
//   2. else the artist's newest post capture day — MAX(captured_at) over their
//      non-deleted social posts' metric points, streaming-catalog rows excluded
//      exactly as the list excludes them ('post-capture');
//   3. else, when no post has ever been measured, the newest publish day of
//      their social posts ('newest-post') — still data, never the clock;
//   4. else null: nothing is dated, so a range window matches nothing.
// Per artist, account-wide: persona/platform/type filters narrow the list, they
// do not move the clock. UTC calendar days ('YYYY-MM-DD'), like every other
// date comparison in this file.
function _catalogExclusion(alias) {
  const catalog = [...STREAMING_CATALOG_BASE_PLATFORMS];
  return {
    sql: catalog.length ? ` AND ${alias}.base_platform NOT IN (${catalog.map(() => '?').join(',')})` : '',
    params: catalog,
  };
}

// perf U4 (2026-10-01): the newest capture's Central day WITHOUT calling the
// JS sa_central_day() once per metric point (it was ~40 ms of every Content
// load). Exact only when every candidate stamp is the canonical
// 'YYYY-MM-DDTHH:MM:SS.sssZ' that the writers store — then string order is
// instant order, and the Central day is monotone in the instant EXCEPT for
// UTC-midnight stamps, which centralDayKey files on their UTC date (the
// day-precision rule). So the answer is the larger of the Central day of the
// newest non-midnight stamp and the UTC date of the newest midnight stamp.
// Any non-canonical stamp in scope → null, and the caller runs the original
// per-row expression. Returns { date } or null.
const _CANON_GLOB = '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z';
function _fastCaptureAnchorDay(db, accountId, excl) {
  // A test double without .function() reads the UTC substr — not this rule.
  if (!centralDaySql(db, 'x').startsWith('sa_central_day')) return null;
  let row;
  try {
    row = db.prepare(`
      SELECT
        MAX(CASE WHEN substr(pm.captured_at, 11) = 'T00:00:00.000Z' THEN NULL ELSE pm.captured_at END) AS m,
        MAX(CASE WHEN substr(pm.captured_at, 11) = 'T00:00:00.000Z' THEN pm.captured_at END) AS mid,
        SUM(CASE WHEN pm.captured_at GLOB '${_CANON_GLOB}' THEN 0 ELSE 1 END) AS odd
        FROM post_metric_points pm
        JOIN posts p ON p.id = pm.post_id
       WHERE pm.account_id = ? AND p.account_id = ? AND p.deleted_at IS NULL${excl.sql}
    `).get(accountId, accountId, ...excl.params);
  } catch (_) {
    return null;
  }
  if (!row || Number(row.odd || 0) !== 0) return null;
  const a = row.m ? centralDayKey(row.m) : null;
  const b = row.mid ? String(row.mid).slice(0, 10) : null;
  if (!a && !b) return { date: null };
  if (!a) return { date: b };
  if (!b) return { date: a };
  return { date: a >= b ? a : b };
}

function _resolveWindowAnchor(db, accountId, asOfDate, { exact = false } = {}) {
  if (asOfDate) return { date: asOfDate, source: 'asOfDate' };
  const excl = _catalogExclusion('p');
  // 2026-09-27 optimize-16 D13: the anchor is a Central day.
  const fast = exact ? null : _fastCaptureAnchorDay(db, accountId, excl);
  if (fast && fast.date) return { date: fast.date, source: 'post-capture' };
  const cap = fast ? null : db.prepare(`
    SELECT MAX(${centralDaySql(db, 'pm.captured_at')}) AS d
      FROM post_metric_points pm
      JOIN posts p ON p.id = pm.post_id
     WHERE pm.account_id = ? AND p.account_id = ? AND p.deleted_at IS NULL${excl.sql}
  `).get(accountId, accountId, ...excl.params);
  if (cap && cap.d) return { date: cap.d, source: 'post-capture' };
  const pub = db.prepare(`
    SELECT MAX(${centralDaySql(db, 'p.published_at')}) AS d
      FROM posts p
     WHERE p.account_id = ? AND p.deleted_at IS NULL AND p.published_at IS NOT NULL${excl.sql}
  `).get(accountId, ...excl.params);
  if (pub && pub.d) return { date: pub.d, source: 'newest-post' };
  return { date: null, source: null };
}

// The window's first day: anchor minus N days, the same arithmetic the old
// date('now', '-N days') clause used, so only the end point moved. Pure.
function _windowStart(anchorDate, rangeDays) {
  if (!anchorDate || !rangeDays) return null;
  const ms = Date.parse(`${anchorDate}T00:00:00.000Z`);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms - rangeDays * 86_400_000).toISOString().slice(0, 10);
}

// NULL/undefined or whitespace-only text counts as absent.
function _isBlankText(value) {
  return value == null || String(value).trim() === '';
}

// opts is already validated by the handler (validatePostHistoryOpts).
// Accepted opts: { platform?, limit?, offset?, sort?, personaId?, type?, rangeDays?, asOfDate?, startDate?, q? }
// platform filter: a string OR an array of platform keys. Each key matches the
//   compound platform_key (e.g. 'instagram_2') OR base_platform ('instagram');
//   the array is OR-ed (any selected platform). An empty array = no filter.
// personaId filter (optional): null/absent = "All personas" = today's behavior,
//   byte-for-byte. A real persona scopes posts to its enabled platform_keys; it
//   COMPOSES with the platform filter (both apply, AND-ed together).
// type filter (optional): a CATEGORY token (reel|video|post) mapped to the set
//   of concrete post_type values scrapers actually store (see TYPE_CATEGORY_TOKENS;
//   reels are stored as 'video', IG photos as 'image', etc.). A concrete token is
//   also accepted as a single-value match. NULL/'' post_type buckets with 'post'
//   (static). null/absent = all types.
// rangeDays filter (optional): keep only posts whose published_at date is within
//   the last N days of the WINDOW ANCHOR — asOfDate when given, else the artist's
//   newest post capture (optimize-16 w0-7; it was the wall clock). See
//   _resolveWindowAnchor. null/absent/<=0 = all dates. Posts with an
//   unknown (NULL) published_at are excluded once a range is active, since their
//   recency can't be confirmed. The VM carries `window` { anchorDate,
//   anchorSource, startDate, endDate, rangeDays } so a surface can print the
//   exact dates it shows.
// asOfDate filter (optional, W4): 'YYYY-MM-DD' upper bound on published_at. When
//   set, only posts published on or before that date are returned, so the export
//   report's Top-posts reflect the selected week. null/absent = no upper bound
//   (current behavior). Posts with NULL published_at pass through (their date
//   can't be confirmed so they are not excluded).
// q filter (optional): free-text LIKE search over caption, title, description
//   (case-insensitive). '%' and '_' are escaped so they match literally. Empty
//   string / null / absent = no filter.
/**
 * _autoGroupKeysFor(db, accountId, catalogExcludeClause, catalogExcludeParams)
 * → Map(postId → key|null) over every non-deleted, non-catalog post of the
 * account with no live manual override (w2a1i). READ-ONLY.
 */
function _autoGroupKeysFor(db, accountId, catalogExcludeClause, catalogExcludeParams) {
  let rows;
  try {
    rows = db.prepare(`
      SELECT p.id, p.platform_key, p.caption, p.title, p.description, p.published_at
      FROM posts p
      LEFT JOIN post_group_overrides pgo
             ON pgo.post_id = p.id AND pgo.account_id = p.account_id AND pgo.undone_at IS NULL
      WHERE p.account_id = ? AND p.deleted_at IS NULL${catalogExcludeClause} AND pgo.id IS NULL
    `).all(accountId, ...catalogExcludeParams);
  } catch (_) {
    return new Map();
  }
  const { publishInfo } = require('./presentation/post-performance');
  return autoGroupKeys(rows.map((r) => {
    const pub = publishInfo(r.published_at);
    return {
      id: r.id,
      pk: r.platform_key,
      caption: r.caption || r.title || r.description || 'Untitled post',
      captionMissing: _isBlankText(r.caption) && _isBlankText(r.title) && _isBlankText(r.description),
      day: pub ? pub.day : null,
      precision: pub ? pub.precision : null,
      publishedAt: r.published_at || null,
    };
  }));
}

function loadPostHistory(accountId, opts = {}) {
  const limit  = Math.min(opts.limit  ?? 50, 500);
  const offset = opts.offset ?? 0;
  const sort   = SORT_SQL[opts.sort ?? 'recent'] || SORT_SQL.recent;
  const platformList = normalizePlatformList(opts.platform);
  const type = (opts.type && String(opts.type).trim()) ? String(opts.type).trim() : null;
  const rangeDays = Number.isFinite(Number(opts.rangeDays)) && Number(opts.rangeDays) > 0
    ? Math.floor(Number(opts.rangeDays)) : null;
  // W4: asOfDate upper-bound on published_at. Validated at IPC boundary.
  const asOfDate = (opts.asOfDate && typeof opts.asOfDate === 'string') ? opts.asOfDate : null;
  // W4 compare-to: startDate inclusive lower bound on published_at. When set,
  // supersedes the wall-clock-relative rangeDays lower bound so the adapter can
  // fetch a precise prior window [startDate, asOfDate] instead of "last N days".
  const startDate = (opts.startDate && typeof opts.startDate === 'string') ? opts.startDate : null;
  // q: free-text search. Trimmed; empty string → null = no filter.
  const qRaw = opts.q && typeof opts.q === 'string' ? opts.q.trim() : null;
  const q = qRaw || null;
  // 1.9 D Content Task 10 (read only): `removed: true` lists the rows marked
  // removed (deleted_at set) instead of the live ones, same filters, same row
  // shape plus `removedAt`, and no aggregates (the live figures are not about
  // these rows). Anything but `true` is the default read, unchanged.
  const removed = opts.removed === true;
  const liveSql = removed ? 'p.deleted_at IS NOT NULL' : 'p.deleted_at IS NULL';

  const db = tryDb();
  if (!db) return { accountId, total: 0, posts: [], aggregates: null };

  // optimize-16 w0-7: every window ends on capture data, never date('now').
  const anchor = _resolveWindowAnchor(db, accountId, asOfDate);

  // Persona scope, AND-ed with the explicit platform filter. Both clauses bind
  // their params in declaration order right after the leading accountId.
  const personaKeys = resolvePersonaPlatformKeys(db, accountId, opts.personaId);
  const personaClause = personaPlatformClause(personaKeys, 'p');

  // Streaming catalog exclusion (SONGS-AS-POSTS): the old Apify-era scrapers
  // ingested Spotify track catalogs and YouTube Music track catalogs as posts
  // rows. These are streaming catalog entries, not social content — they have
  // post_type=NULL, streams stored as 'views', 0 likes/comments. Excluding them
  // at read time restores Content performance to social-only content while
  // leaving the data intact for Discography. STREAMING_CATALOG_BASE_PLATFORMS
  // is the named constant above — update it if new streaming-catalog scrapers are
  // added. SoundCloud is NOT in this set (social audio, genuine engagement data).
  const catalogExcludePlatforms = [...STREAMING_CATALOG_BASE_PLATFORMS];
  const catalogExcludeClause = catalogExcludePlatforms.length
    ? ` AND p.base_platform NOT IN (${catalogExcludePlatforms.map(() => '?').join(',')})`
    : '';
  const catalogExcludeParams = catalogExcludePlatforms;

  // Multi-platform filter: any selected platform matches on its compound
  // platform_key OR its base_platform, via a variable-length IN (...). An empty
  // list emits NO clause (= show all) — never `IN ()` — mirroring the empty
  // guard in _persona-scope.js personaPlatformClause. The same placeholder set
  // is bound twice (once per IN), so platformParams is the list repeated.
  const platformPlaceholders = platformList.map(() => '?').join(',');
  const platformClause = platformList.length
    ? ` AND (p.platform_key IN (${platformPlaceholders}) OR p.base_platform IN (${platformPlaceholders}))`
    : '';
  const platformParams = platformList.length ? [...platformList, ...platformList] : [];

  // Type filter (E2 revised): platform-aware NULL/empty routing so TikTok rows
  // with NULL post_type display and FILTER as Reels (not Posts). Uses
  // _buildTypeClause which adds an OR arm for NULL/empty post_type gated on
  // REEL_DEFAULT_BASE_PLATFORMS (tiktok), rather than a flat '' token match.
  const { sql: typeClause, params: typeParams } = _buildTypeClause(type);

  // Range filter: compare the date portion of published_at against anchor - N days
  // (optimize-16 w0-7: the anchor is capture data — see _resolveWindowAnchor; it
  // used to be date('now')). substr(...,1,10) yields 'YYYY-MM-DD', avoiding the
  // ISO 'T'-vs-space separator issue. A null anchor (nothing dated) binds NULL,
  // so the comparison is never true and the window is honestly empty.
  // 2026-09-27 optimize-16 D13: every published_at day clause below is the
  // post's CENTRAL day (sa_central_day), matching the calendar grid key.
  const pubDay = centralDaySql(db, 'p.published_at');
  const rangeStart = rangeDays ? _windowStart(anchor.date, rangeDays) : null;
  const rangeClause = rangeDays ? ` AND p.published_at IS NOT NULL AND ${pubDay} >= ?` : '';
  const rangeParams = rangeDays ? [rangeStart] : [];

  // W4: asOfDate upper-bound. Posts with NULL published_at pass through (can't
  // confirm recency, but should not be hidden from a past-week report).
  const asOfClause = asOfDate ? ` AND (p.published_at IS NULL OR ${pubDay} <= ?)` : '';
  const asOfParams = asOfDate ? [asOfDate] : [];

  // W4 compare-to: startDate inclusive lower-bound. When set, supersedes the
  // wall-clock-relative rangeDays clause — a post must have a non-NULL
  // published_at that falls on or after startDate to be included. This lets the
  // Trends compare overlay fetch an exact [startDate, asOfDate] window. Posts
  // with NULL published_at are excluded (their date can't be confirmed for a
  // precise window; the same policy as rangeDays).
  const startDateClause = startDate ? ` AND p.published_at IS NOT NULL AND ${pubDay} >= ?` : '';
  const startDateParams = startDate ? [startDate] : [];

  // q: free-text LIKE over caption|title|description. ESCAPE '\' so % and _
  // in the search string are treated as literals, not SQL wildcards.
  const qClause = q
    ? ` AND (p.caption LIKE ? ESCAPE '\\' OR p.title LIKE ? ESCAPE '\\' OR p.description LIKE ? ESCAPE '\\')`
    : '';
  const qPattern = q ? `%${_escapeLike(q)}%` : null;
  const qParams = q ? [qPattern, qPattern, qPattern] : [];

  // accountId first, then catalog-exclusion params, then platform-filter params,
  // then persona-scope params, then type, then range, then asOf, then startDate,
  // then q — matching the order the clauses appear in the SQL.
  const filterClause = `${catalogExcludeClause}${platformClause}${personaClause.sql}${typeClause}${rangeClause}${asOfClause}${startDateClause}${qClause}`;
  const baseParams = [accountId, ...catalogExcludeParams, ...platformParams, ...personaClause.params, ...typeParams, ...rangeParams, ...asOfParams, ...startDateParams, ...qParams];

  const totalRow = db.prepare(
    `SELECT COUNT(*) AS n FROM posts p WHERE p.account_id = ? AND ${liveSql}${filterClause}`
  ).get(...baseParams);

  // Aggregates query: { count, totalViews, totalLikes, totalComments, avgEngagement }
  // for the CURRENT filter set (ignoring limit/offset) — one cheap SQL aggregate.
  // Uses the metric join so totalViews/totalLikes/totalComments come from the
  // LATEST metric point per post (same as the list query). This drives the
  // summary cards so they never change with sort order and never lie about the
  // truncated-page subset.
  // PERF (036): the latest-per-post subquery is account-scoped (binds ONE extra
  // accountId BEFORE baseParams in every query that embeds this join) so it
  // walks idx_pmp_account_post_captured instead of scanning every tenant.
  const aggMetricJoin = `
    LEFT JOIN (
      SELECT pm.post_id, pm.likes, pm.comments, pm.views
      FROM post_metric_points pm
      JOIN (
        SELECT post_id, MAX(captured_at) AS c FROM post_metric_points
        WHERE account_id = ?
        GROUP BY post_id
      ) lm ON lm.post_id = pm.post_id AND lm.c = pm.captured_at
    ) mp ON mp.post_id = p.id
  `;
  const aggEngSQL =
    'CASE WHEN COALESCE(mp.views, 0) > 0 ' +
    'THEN (COALESCE(mp.likes, 0) + COALESCE(mp.comments, 0)) * 100.0 / mp.views ' +
    'ELSE NULL END';
  const aggRow = removed ? null : db.prepare(`
    SELECT COUNT(*) AS count,
           SUM(COALESCE(mp.views, 0))    AS totalViews,
           SUM(COALESCE(mp.likes, 0))    AS totalLikes,
           SUM(COALESCE(mp.comments, 0)) AS totalComments,
           AVG(${aggEngSQL})             AS avgEngagement
    FROM posts p${aggMetricJoin}
    WHERE p.account_id = ? AND p.deleted_at IS NULL${filterClause}
  `).get(accountId, ...baseParams);

  // POST-01: population-wide "Top post" — a SQL aggregate over the FULL filtered
  // population (same filterClause/baseParams as aggRow above, honoring the same
  // platform/type/persona/range/q filters the list uses), not just the loaded
  // page. Previously the adapter reduced over the loaded page's posts, so a true
  // top post outside page 1 (e.g. sorted "Most recent") never surfaced. Ties on
  // views break by MOST RECENT publish date, then by id, for a stable pick.
  // Uses the same aggMetricJoin (latest metric point per post) as aggRow so the
  // "top" view count matches the same figure the row/summary would show.
  //
  // View-reporting platforms only (PLATFORMS_NO_VIEWS excluded): Bluesky never
  // reports a real per-post view count, so its rows would otherwise tie at a
  // fabricated 0 and could "win" a population that has no genuine view data.
  // (Facebook was removed from PLATFORMS_NO_VIEWS — it reports real views now.)
  // When the filtered population has no view-reporting post at all,
  // topPostRow is null → topPost stays null → the adapter/view render the
  // existing honest "—" (mirrors the Total-views "—" treatment for the same case).
  // HARD-019: the exclusion is now keyed by (base_platform, post_type), not by
  // platform name — an Instagram static image and a Facebook photo post are as
  // incapable of a view count as a Bluesky post is, and their stored 0s used to
  // be eligible to "win" this pick. `mp.views > 0` (not `IS NOT NULL`) is the
  // same value rule compare-read-model has always applied: a lifetime counter
  // reading 0 is a failed read, never a measurement.
  const noViewsExclude = viewBearingSqlExclusion('p');
  const noViewsExcludeClause = noViewsExclude.clause;
  const noViewsPlatforms = noViewsExclude.params;
  const topPostRow = removed ? null : db.prepare(`
    SELECT p.id AS id,
           p.caption AS caption, p.title AS title, p.description AS description,
           mp.views AS views
    FROM posts p${aggMetricJoin}
    WHERE p.account_id = ? AND p.deleted_at IS NULL${filterClause}${noViewsExcludeClause}
      AND mp.views > 0
    ORDER BY mp.views DESC, p.published_at DESC NULLS LAST, p.id DESC
    LIMIT 1
  `).get(accountId, ...baseParams, ...noViewsPlatforms);

  const topPost = topPostRow ? {
    id: topPostRow.id,
    caption: topPostRow.caption || topPostRow.title || topPostRow.description || 'Untitled post',
    views: Number(topPostRow.views || 0),
  } : null;

  // PERF (036): account-scoped like aggMetricJoin above — binds one accountId first.
  const metricJoin = `
    LEFT JOIN (
      SELECT pm.post_id, pm.likes, pm.comments, pm.views, pm.shares, pm.saves, pm.engagement_rate,
             pm.captured_at, pm.payload_json
      FROM post_metric_points pm
      JOIN (
        SELECT post_id, MAX(captured_at) AS c FROM post_metric_points
        WHERE account_id = ?
        GROUP BY post_id
      ) lm ON lm.post_id = pm.post_id AND lm.c = pm.captured_at
    ) mp ON mp.post_id = p.id
  `;

  // Join the platform account's handle so the Posts row/grid can surface
  // @username without a second IPC call. Matched on (account_id, platform_key)
  // — the concrete compound key, so `instagram_2` resolves to its own handle.
  const handleJoin = `
    LEFT JOIN account_platforms ap
           ON ap.account_id = p.account_id AND ap.platform_key = p.platform_key
  `;

  // Manual creative-group override (migration 055): the post's LIVE override
  // only (undone_at IS NULL). UNIQUE(post_id) guarantees at most one row per post,
  // so the join can never multiply page rows. The account_id guard keeps a row
  // stamped with another tenant from ever surfacing. No bind parameters, so the
  // metricJoin-first bind order below is unchanged.
  const groupOverrideJoin = `
    LEFT JOIN post_group_overrides pgo
           ON pgo.post_id = p.id AND pgo.account_id = p.account_id AND pgo.undone_at IS NULL
  `;

  const postRows = db.prepare(`
    SELECT p.id, p.platform_key, p.base_platform, p.external_post_id, p.post_type,
           p.caption, p.title, p.description, p.published_at, p.url,
           json_extract(p.payload_json, '$.cover') AS cover_url,
           ap.username AS handle, ap.label AS platform_label, ap.profile_url AS profile_url,
           mp.likes                        AS likes,
           mp.comments                     AS comments,
           mp.views                        AS views,
           mp.shares                       AS shares,
           mp.saves                        AS saves,
           ${ENGAGEMENT_SQL}               AS engagement_rate,
           mp.captured_at                  AS captured_at,
           mp.payload_json                 AS metric_payload_json,
           pgo.group_id                    AS group_id,
           p.deleted_at                    AS deleted_at
    FROM posts p${metricJoin}${handleJoin}${groupOverrideJoin}
    WHERE p.account_id = ? AND ${liveSql}${filterClause}
    ORDER BY ${sort}
    LIMIT ? OFFSET ?
  `).all(accountId, ...baseParams, limit, offset);

  // Spotify release enrichment (read-only, additive). Built lazily: only when
  // this page actually contains a spotify post do we run the account-wide
  // releases query, then match in JS by normalized caption. Non-spotify posts
  // are never enriched (the release* fields stay absent), so their VM shape is
  // byte-for-byte unchanged. Releases are artist-level → account_id only, never
  // persona-scoped, so the index ignores opts.personaId entirely.
  // optimize-16 w2a1i (DESIGN-1.6 §5.3 stage 1): the automatic group key,
  // computed ONCE per load over the artist's whole social post set (not
  // deleted, not a streaming catalog, no live manual override) so a group
  // never depends on which page is loaded. Stamped on every row below:
  // 'a:<ids>' for a group of two or more, null otherwise (and null for a row
  // under a manual override, whose group_id already decides).
  const autoKeys = postRows.length ? _autoGroupKeysFor(db, accountId, catalogExcludeClause, catalogExcludeParams) : new Map();

  // numbers-17: a row whose stored cover is missing or past its own signed
  // expiry takes the freshest copy a recent sweep recorded for the same post.
  _freshenCoverRows(db, accountId, postRows);

  const hasSpotify = postRows.some((row) => row.base_platform === 'spotify');
  const spotifyIndex = hasSpotify ? _buildSpotifyReleaseIndex(db, accountId) : null;

  // 1.6-C: opt-in (opts.withHistory === true) day-collapsed history — one bounded
  // query for this page, none when the page is empty or the flag is absent. See
  // _loadDailyHistory for the last-of-day + null rules.
  const historyByPost = opts.withHistory === true
    ? _loadDailyHistory(db, accountId, postRows)
    : null;

  // 1.9 D Content Task 6: one peer-label lookup per load (lazy; it reads the
  // sync tables at most once, and only when a point names the Mac that read it).
  const peerLabel = peerLabels(db);

  const posts = postRows.map(row => {
    // BS-EMPTY-1 / DISP-1: Bluesky never produces a per-post view count (no
    // impression metric), so we null its views and let the renderer show "—"
    // (not-applicable) instead of an implied real-zero. Platforms that DO report
    // views (instagram, tiktok, youtube, and now Facebook) are unaffected — a
    // genuine number flows through and a truly-absent metric point stays null via
    // the raw-nullable SELECT.
    const vm = {
      id: row.id,
      platform: row.platform_key,
      basePlatform: row.base_platform,
      externalPostId: row.external_post_id,
      postType: row.post_type || null,
      coverUrl: row.cover_url || null,
      handle: row.handle || null,
      platformLabel: row.platform_label || null,
      profileUrl: row.profile_url || null,
      caption: row.caption || row.title || row.description || 'Untitled post',
      // True exactly when caption, title and description are all NULL or
      // whitespace-only, so the renderer can keep placeholder rows out of
      // caption-based grouping. The display substitution above is unchanged.
      captionMissing: _isBlankText(row.caption) && _isBlankText(row.title) && _isBlankText(row.description),
      // group_id of the post's live manual override (stored lowercased by the
      // write-model; emitted as-is, 'solo:<posts.id>' for a forced singleton).
      groupId: row.group_id != null ? row.group_id : null,
      // w2a1i: the server's stage-1 automatic group (see _autoGroupKeysFor).
      autoGroupKey: row.group_id != null ? null : (autoKeys.get(row.id) || null),
      publishedAt: row.published_at || null,
      url: row.url || null,
      likes: row.likes,
      comments: row.comments,
      // HARD-019: one shared capability call per metric. `shares` was previously
      // emitted RAW here while post-detail nulled it for the same post — the two
      // screens contradicted each other on 6,819 live rows (IG/YT/YTM/Twitch/
      // Spotify/SoundCloud, every one a fabricated 0). They now agree by
      // construction because they call the same function.
      views: measuredViews(row),
      shares: measuredShares(row),
      saves: measuredSaves(row),
      // ER is a ratio over views. If we are not willing to show the base, we are
      // not willing to show the ratio either (compare-read-model's B8 rule).
      engagementRate: measuredViews(row) == null ? null : row.engagement_rate,
      // optimize-16 w0-7 (content-false-capture-date): when the figures above were
      // captured — the latest metric point's own captured_at, null when the post
      // has never been measured. Lets every surface print "as of <date>" without
      // opting into history[].
      capturedAt: row.captured_at || null,
      // 1.9 D Content Task 6: the source card for the figures above, built by
      // sourceFactsForPostPoint over the same latest metric point (its
      // captured_at and payload_json come from the page query, no query per
      // row). Null when the post has never been measured: no made-up date.
      sourceFacts: row.captured_at
        ? sourceFactsForPostPoint({ captured_at: row.captured_at, payload_json: row.metric_payload_json }, { peerLabel })
        : null,
    };

    // 1.9 D Content Task 10: when the post was marked removed. Only on a
    // `removed: true` read; the default read carries no such key.
    if (removed) vm.removedAt = row.deleted_at || null;

    // 1.6-C: day-collapsed dated captures, ascending — only when the caller opted
    // in. With the flag the field is always an array; without it the key is absent.
    if (historyByPost) vm.history = historyByPost.get(row.id) || [];

    // For spotify posts ONLY, attach the matched imported release's latest
    // metrics (or honest nulls when no release matches — most tracks). The match
    // key is the post's RAW caption (the track title) normalized exactly like
    // buildReleaseKey's title fallback. Existing scraped fields above are never
    // overwritten; these are purely additive (releaseStreams/Saves/PlaylistAdds
    // + releaseCapturedAt).
    if (spotifyIndex && row.base_platform === 'spotify') {
      const match = spotifyIndex.get(_normalizeTitle(row.caption));
      vm.releaseStreams      = match && match.streams != null ? Number(match.streams) : null;
      vm.releaseSaves        = match && match.saves != null ? Number(match.saves) : null;
      vm.releasePlaylistAdds = match && match.playlist_adds != null ? Number(match.playlist_adds) : null;
      vm.releaseCapturedAt   = match ? (match.captured_at || null) : null;
    }

    return vm;
  });

  // Period-gain: when a finite rangeDays window is active, replace the lifetime
  // SUM(latest views) with a per-post gained-in-window sum, mirroring the
  // dashboard's viewsGained7d fix (dashboard-read-model.js:445-484, Jun-11
  // U-9/U-15). Convention: anchor = freshest capture, prior = last capture
  // at or before anchor-minus-rangeDays, gain = MAX(latest-prior, 0). Posts
  // published within the window with no prior contribute their full latest
  // views. Old posts with no prior are excluded from the gain total.
  // All-time (rangeDays=null): falls back to the aggRow lifetime sum.
  let aggTotalViews = Number(aggRow ? aggRow.totalViews || 0 : 0);
  let viewsUncoveredCount = 0;
  let gainedTopPost = null;

  if (rangeDays && aggRow) {
    // Anchor filter: exclude streaming catalog + no-views platforms + persona +
    // explicit platform. Does NOT include type/q/range (anchor spans all history).
    const gainAnchorFilterClause =
      `${catalogExcludeClause}${noViewsExcludeClause}${platformClause}${personaClause.sql}`;
    const gainAnchorParams = [
      ...catalogExcludeParams, ...noViewsPlatforms, ...platformParams, ...personaClause.params,
    ];
    // Full gain filter = existing filterClause + no-views exclusion.
    const gainFilterClause = `${filterClause}${noViewsExcludeClause}`;
    // Main WHERE params: skip leading accountId (bound separately); append noViews.
    const gainMainParams = [...baseParams.slice(1), ...noViewsPlatforms];
    const rd = rangeDays; // validated positive integer — safe to interpolate

    const gainAggRow = db.prepare(`
      WITH latest AS (
        SELECT pm.post_id, pm.views, pm.captured_at
        FROM post_metric_points pm
        JOIN (SELECT post_id, MAX(captured_at) AS c FROM post_metric_points
              WHERE account_id = ? GROUP BY post_id) lm
          ON lm.post_id = pm.post_id AND lm.c = pm.captured_at
      ),
      anchor AS (
        SELECT MAX(l.captured_at) AS at
        FROM latest l
        JOIN posts p ON p.id = l.post_id
        WHERE p.account_id = ? AND p.deleted_at IS NULL${gainAnchorFilterClause}
      ),
      prior AS (
        SELECT pm.post_id, pm.views
        FROM post_metric_points pm
        JOIN (
          SELECT post_id, MAX(captured_at) AS c
          FROM post_metric_points
          WHERE account_id = ?
            AND captured_at <= (SELECT datetime(at, '-${rd} days') FROM anchor)
          GROUP BY post_id
        ) pr ON pr.post_id = pm.post_id AND pr.c = pm.captured_at
      )
      SELECT
        SUM(CASE
              WHEN pp.post_id IS NOT NULL THEN MAX(l.views - pp.views, 0)
              WHEN p.published_at >= (SELECT datetime(at, '-${rd} days') FROM anchor) THEN l.views
              ELSE NULL
            END) AS gained,
        COUNT(*) AS eligible,
        SUM(CASE
              WHEN pp.post_id IS NOT NULL
                OR p.published_at >= (SELECT datetime(at, '-${rd} days') FROM anchor) THEN 1
              ELSE 0
            END) AS covered
      FROM posts p
      JOIN latest l ON l.post_id = p.id
      LEFT JOIN prior pp ON pp.post_id = p.id
      WHERE p.account_id = ? AND p.deleted_at IS NULL${gainFilterClause}
    `).get(accountId, accountId, ...gainAnchorParams, accountId, accountId, ...gainMainParams);
    // ^ bind order tracks SQL text order (PERF/036): latest(accountId) →
    //   anchor(accountId + anchor filters) → prior(accountId) → outer WHERE
    //   (accountId + main filters).

    if (gainAggRow && gainAggRow.gained != null) {
      aggTotalViews = Number(gainAggRow.gained);
      viewsUncoveredCount = Number(gainAggRow.eligible || 0) - Number(gainAggRow.covered || 0);
    } else if (gainAggRow) {
      aggTotalViews = 0;
      viewsUncoveredCount = Number(gainAggRow.eligible || 0);
    }

    // Top post ranked by period gain (not lifetime views).
    const gainTopRow = db.prepare(`
      WITH latest AS (
        SELECT pm.post_id, pm.views, pm.captured_at
        FROM post_metric_points pm
        JOIN (SELECT post_id, MAX(captured_at) AS c FROM post_metric_points
              WHERE account_id = ? GROUP BY post_id) lm
          ON lm.post_id = pm.post_id AND lm.c = pm.captured_at
      ),
      anchor AS (
        SELECT MAX(l.captured_at) AS at
        FROM latest l
        JOIN posts p ON p.id = l.post_id
        WHERE p.account_id = ? AND p.deleted_at IS NULL${gainAnchorFilterClause}
      ),
      prior AS (
        SELECT pm.post_id, pm.views
        FROM post_metric_points pm
        JOIN (
          SELECT post_id, MAX(captured_at) AS c
          FROM post_metric_points
          WHERE account_id = ?
            AND captured_at <= (SELECT datetime(at, '-${rd} days') FROM anchor)
          GROUP BY post_id
        ) pr ON pr.post_id = pm.post_id AND pr.c = pm.captured_at
      )
      SELECT
        p.id AS id,
        p.caption AS caption, p.title AS title, p.description AS description,
        CASE
          WHEN pp.post_id IS NOT NULL THEN MAX(l.views - pp.views, 0)
          WHEN p.published_at >= (SELECT datetime(at, '-${rd} days') FROM anchor) THEN l.views
          ELSE NULL
        END AS gain
      FROM posts p
      JOIN latest l ON l.post_id = p.id
      LEFT JOIN prior pp ON pp.post_id = p.id
      WHERE p.account_id = ? AND p.deleted_at IS NULL${gainFilterClause}
        AND (
          pp.post_id IS NOT NULL
          OR p.published_at >= (SELECT datetime(at, '-${rd} days') FROM anchor)
        )
      ORDER BY gain DESC, p.published_at DESC NULLS LAST, p.id DESC
      LIMIT 1
    `).get(accountId, accountId, ...gainAnchorParams, accountId, accountId, ...gainMainParams);
    // ^ same bind-order note as gainAggRow above.

    if (gainTopRow) {
      gainedTopPost = {
        id: gainTopRow.id,
        caption: gainTopRow.caption || gainTopRow.title || gainTopRow.description || 'Untitled post',
        views: Number(gainTopRow.gain || 0),
      };
    }
  }

  const aggregates = aggRow ? {
    count: Number(aggRow.count || 0),
    // When a finite rangeDays window is active, totalViews = summed per-post
    // period gain (mirroring dashboard viewsGained7d). All-time: lifetime sum.
    totalViews: rangeDays ? aggTotalViews : Number(aggRow.totalViews || 0),
    totalLikes: Number(aggRow.totalLikes || 0),
    totalComments: Number(aggRow.totalComments || 0),
    avgEngagement: aggRow.avgEngagement != null ? Number(aggRow.avgEngagement) : null,
    // Posts with no prior capture and published before the window start.
    // Typically 0 for standard rangeClause-windowed queries.
    viewsUncoveredCount: rangeDays ? viewsUncoveredCount : 0,
    // POST-01 / period-gain: topPost ranked by gain when a window is active,
    // by lifetime views for All-time. null when no view-reporting post exists.
    topPost: rangeDays ? gainedTopPost : topPost,
  } : null;

  // FIX-11: compute typicalMultiple server-side over the FULL 90-day population,
  // not just the current page, so the ×N badge is accurate regardless of pagination.
  // Collect distinct (basePlatform, category) pairs from this page's posts; run
  // one population query per pair; cache results so repeated pairs pay once.
  //
  // null when: views is null (e.g. Bluesky, or any post with no view metric),
  // baseline population < 5 posts,
  // or median <= 0 (can't divide). The renderer reads typicalMultiple directly and
  // formats it as "×N.N" (see screens/posts/adapter.js vsTypicalLabel logic which
  // is still used for formatting but no longer recomputes the baseline).
  const MIN_BASELINE = 5;
  const medianCache = new Map(); // `${basePlatform}:${category}` → median|null
  let latestViews = null;
  const postsWithTypical = posts.map((p) => {
    // Skip posts where views are null (platform doesn't report them).
    if (p.views == null) return { ...p, typicalMultiple: null };
    const base = String(p.basePlatform || '').toLowerCase();
    const category = _classifyPostCategory(base, p.postType);
    if (!category || !base) return { ...p, typicalMultiple: null };
    const key = `${base}:${category}`;
    if (!medianCache.has(key)) {
      // optimize-16 w0-7: the baseline window ends on the same anchor as the list.
      // perf U4: the latest-views-per-post scan runs ONCE per load and is
      // shared by every (platform, category) baseline below.
      if (!latestViews) latestViews = _latestPositiveViews(db, accountId);
      medianCache.set(key, _computeMedianViews(db, accountId, base, category, { anchorDate: anchor.date || null, latestViews }));
    }
    const median = medianCache.get(key);
    if (median == null || median <= 0) return { ...p, typicalMultiple: null };
    const views = Number(p.views);
    if (!Number.isFinite(views)) return { ...p, typicalMultiple: null };
    const mult = views / median;
    return { ...p, typicalMultiple: Number.isFinite(mult) ? mult : null };
  });

  // release-18 insights — ADDITIVE `typicalRange` per row: the 25th–75th
  // percentile of views over the last 12 weeks of the POST'S OWN ACCOUNT (its
  // platform key — a persona's second Instagram is its own population, never
  // pooled with the first), same category, settled posts only (see
  // _typical-range.js). Same anchor and the same latest-views map as
  // typicalMultiple; one population read per (account, category).
  const rangeCache = new Map();
  const postsWithRange = postsWithTypical.map((p) => {
    if (p.views == null) return { ...p, typicalRange: null };
    const base = String(p.basePlatform || '').toLowerCase();
    const own = String(p.platform || '');
    const category = _classifyPostCategory(base, p.postType);
    if (!category || !base || !own || !anchor.date) return { ...p, typicalRange: null };
    const key = `${own}:${category}`;
    if (!rangeCache.has(key)) {
      if (!latestViews) latestViews = _latestPositiveViews(db, accountId);
      rangeCache.set(key, _computeTypicalViewRange(db, accountId, own, category, {
        anchorDate: anchor.date, asOfDate, latestViews,
      }));
    }
    const publishedDay = p.publishedAt ? centralDayKey(p.publishedAt) : null;
    return {
      ...p,
      typicalRange: typicalRangeForPost({ views: p.views, publishedDay }, rangeCache.get(key), { anchorDate: anchor.date }),
    };
  });

  // optimize-16 w0-7: the dates this result covers, from capture data. endDate
  // is the anchor; startDate is null for an all-time read (no lower bound) unless
  // the caller pinned one.
  const window = {
    anchorDate: anchor.date,
    anchorSource: anchor.source,
    rangeDays,
    startDate: startDate || rangeStart,
    endDate: anchor.date,
  };

  return { accountId, total: totalRow ? totalRow.n : 0, posts: postsWithRange, aggregates, window };
}

// _computeTypicalViewRange(db, accountId, platform, category, opts)
// release-18 insights. The population behind the typical-range capsule: posts of
// ONE account (`platformKey`, the compound key) in `category`, published in the 12 weeks
// ending on the anchor and at least SETTLE_DAYS old on it, whose latest capture
// reports views > 0 (opts.latestViews, the same map typicalMultiple uses).
// → { p25, p50, p75, n } or null under MIN_POSTS. Read-only; additive — the
// 90-day median above is computed by _computeMedianViews and is not touched.
function _computeTypicalViewRange(db, accountId, platformKey, category, opts = {}) {
  if (!db || !accountId || !platformKey || !category || !opts.anchorDate) return null;
  const { sql: typeClause, params: typeParams } = _buildTypeClause(category);
  const platformClause = ' AND p.platform_key = ?';
  const catalog = [...STREAMING_CATALOG_BASE_PLATFORMS];
  const catalogClause = catalog.length
    ? ` AND p.base_platform NOT IN (${catalog.map(() => '?').join(',')})`
    : '';
  const settledBy = _windowStart(opts.anchorDate, TYPICAL_RANGE_RULES.SETTLE_DAYS);
  const from = _windowStart(opts.anchorDate, TYPICAL_RANGE_RULES.DAYS - 1);
  const pubDay = centralDaySql(db, 'p.published_at');
  const asOfClause = opts.asOfDate ? ` AND ${pubDay} <= ?` : '';
  const ids = db.prepare(`
    SELECT p.id AS id
    FROM posts p
    WHERE p.account_id = ? AND p.deleted_at IS NULL${catalogClause}${platformClause}${typeClause}
      AND p.published_at IS NOT NULL AND ${pubDay} >= ? AND ${pubDay} <= ?${asOfClause}
  `).all(
    accountId, ...catalog, platformKey, ...typeParams, from, settledBy,
    ...(opts.asOfDate ? [opts.asOfDate] : []),
  );
  const latest = opts.latestViews instanceof Map ? opts.latestViews : _latestPositiveViews(db, accountId);
  const vals = [];
  for (const r of ids) if (latest.has(r.id)) vals.push(Number(latest.get(r.id)));
  return typicalRangeOf(vals);
}

// _computeMedianViews(db, accountId, platform, category, opts)
// Shared helper: fetches view counts from the prior 90-day population (excluding
// the most recent 1 day so a just-posted post doesn't anchor its own baseline),
// counted back from the WINDOW ANCHOR (optimize-16 w0-7: opts.anchorDate when the
// caller already resolved it, else opts.asOfDate, else the artist's newest post
// capture — never the wall clock),
// then computes the median in JS. Returns null when fewer than 5 posts qualify
// (too sparse to be meaningful). Called by both loadPostHistoryMedian (public
// API) and the per-post typicalMultiple enrichment in loadPostHistory.
//
// FIX-11: extracted from the old loadPostHistoryMedian body so the same
// population query drives both the public API and the server-side per-post
// attachment. This ensures typicalMultiple is computed over the FULL 90-day
// population, not the current page.
function _computeMedianViews(db, accountId, platform, category, opts = {}) {
  if (!db || !accountId || !platform || !category) return null;

  const { sql: typeClause, params: typeParams } = _buildTypeClause(category);
  const platformList = [platform];
  const platformPlaceholders = platformList.map(() => '?').join(',');
  const platformClause = ` AND (p.platform_key IN (${platformPlaceholders}) OR p.base_platform IN (${platformPlaceholders}))`;
  const platformParams = [...platformList, ...platformList];

  const catalogExcludePlatforms = [...STREAMING_CATALOG_BASE_PLATFORMS];
  const catalogExcludeClause = catalogExcludePlatforms.length
    ? ` AND p.base_platform NOT IN (${catalogExcludePlatforms.map(() => '?').join(',')})`
    : '';

  // Prior 90 days, excluding the most recent 1 day so a just-posted post
  // doesn't anchor its own baseline. Counted back from the anchor (see header).
  const asOfDate = opts.asOfDate ? opts.asOfDate : null;
  const anchorDate = opts.anchorDate !== undefined
    ? opts.anchorDate
    : _resolveWindowAnchor(db, accountId, asOfDate).date;
  if (!anchorDate) return null; // nothing dated → no baseline
  const baselineEnd = _windowStart(anchorDate, 1);
  const baselineStart = _windowStart(anchorDate, 91);
  // 2026-09-27 optimize-16 D13: Central day of published_at.
  const pubDay = centralDaySql(db, 'p.published_at');
  const rangeClause = ` AND p.published_at IS NOT NULL AND ${pubDay} < ? AND ${pubDay} >= ?`;
  const rangeParams = [baselineEnd, baselineStart];

  const asOfClause = asOfDate ? ` AND (p.published_at IS NULL OR ${pubDay} <= ?)` : '';
  const asOfParams = asOfDate ? [asOfDate] : [];

  const filterClause = `${catalogExcludeClause}${platformClause}${typeClause}${rangeClause}${asOfClause}`;
  const baseParams = [accountId, ...catalogExcludePlatforms, ...platformParams, ...typeParams, ...rangeParams, ...asOfParams];

  // PERF (036): account-scoped latest-per-post scan — binds one accountId first.
  const metricJoin = `
    LEFT JOIN (
      SELECT pm.post_id, pm.views
      FROM post_metric_points pm
      JOIN (
        SELECT post_id, MAX(captured_at) AS c FROM post_metric_points
        WHERE account_id = ?
        GROUP BY post_id
      ) lm ON lm.post_id = pm.post_id AND lm.c = pm.captured_at
    ) mp ON mp.post_id = p.id
  `;

  // Fetch all view values for the window; compute median in JS (SQLite has no
  // native MEDIAN). Only include posts with non-null, non-zero views (null views
  // can't contribute to a meaningful baseline).
  // perf U4: with a precomputed latest-views map (opts.latestViews, built by
  // _latestPositiveViews with the SAME latest-point join and the SAME
  // `views IS NOT NULL AND views > 0` test) only the post filter runs here.
  if (opts.latestViews instanceof Map) {
    const ids = db.prepare(`
      SELECT p.id AS id
      FROM posts p
      WHERE p.account_id = ? AND p.deleted_at IS NULL${filterClause}
    `).all(...baseParams);
    const vals = [];
    for (const r of ids) {
      if (opts.latestViews.has(r.id)) vals.push(Number(opts.latestViews.get(r.id)));
    }
    if (vals.length < 5) return null; // too sparse
    vals.sort((a, b) => a - b);
    const m = Math.floor(vals.length / 2);
    return vals.length % 2 === 0 ? (vals[m - 1] + vals[m]) / 2 : vals[m];
  }
  const rows = db.prepare(`
    SELECT COALESCE(mp.views, 0) AS views
    FROM posts p${metricJoin}
    WHERE p.account_id = ? AND p.deleted_at IS NULL${filterClause}
      AND mp.views IS NOT NULL AND mp.views > 0
    ORDER BY mp.views ASC
  `).all(accountId, ...baseParams);

  if (rows.length < 5) return null; // too sparse

  const vals = rows.map((r) => Number(r.views));
  vals.sort((a, b) => a - b);
  const mid = Math.floor(vals.length / 2);
  return vals.length % 2 === 0 ? (vals[mid - 1] + vals[mid]) / 2 : vals[mid];
}

// perf U4: post id → latest views, for posts whose LATEST metric point (the
// account-scoped MAX(captured_at) join every query in this file uses) has
// views > 0. One scan of idx_pmp_account_post_captured per load.
function _latestPositiveViews(db, accountId) {
  const rows = db.prepare(`
    SELECT pm.post_id AS post_id, COALESCE(pm.views, 0) AS views
    FROM post_metric_points pm
    JOIN (
      SELECT post_id, MAX(captured_at) AS c FROM post_metric_points
      WHERE account_id = ?
      GROUP BY post_id
    ) lm ON lm.post_id = pm.post_id AND lm.c = pm.captured_at
    WHERE pm.views IS NOT NULL AND pm.views > 0
  `).all(accountId);
  const out = new Map();
  for (const r of rows) out.set(r.post_id, r.views);
  return out;
}

// Resolve a post row's category token (reel|video|post) from its post_type +
// base_platform, mirroring the renderer's classifyContent / postTypeLabel logic
// so the server-side median key matches the renderer bucket. Bluesky and other
// platforms with null views are left unclassified (returns null).
function _classifyPostCategory(basePlatform, postType) {
  const t = String(postType || '').toLowerCase();
  const base = String(basePlatform || '').toLowerCase();
  if (t === 'reel' || t === 'clip' || t === 'clips' || t === 'short' || t === 'shorts') return 'reel';
  // 2026-09-24 optimize-16: YouTube's 'long' is the same long-form video
  // bucket (shared taxonomy, post-type-category.js).
  if (t === 'video' || t === 'long') return 'video';
  if (!t && base === 'tiktok') return 'reel';
  if (!t && base === 'youtube') return 'video';
  return 'post';
}

// loadPostHistoryMedian(accountId, platform, category, opts)
// Returns the MEDIAN view count over the prior 90 days for posts on
// `platform` (base_platform) with the given type `category` (reel/video/post).
// Used by the "vs typical" context feature (item 7). Returns null when there
// are fewer than 5 qualifying posts (too sparse to be meaningful).
// category corresponds to TYPE_CATEGORY_TOKENS keys; we re-use _buildTypeClause.
function loadPostHistoryMedian(accountId, platform, category, opts = {}) {
  const db = tryDb();
  return _computeMedianViews(db, accountId, platform, category, opts);
}

// ── Same-creative suggestions (optimize-16 w0-7, content-cross-post-fragmented) ─
//
// loadCreativeSuggestions(accountId, opts) → CreativeSuggestionsVM
//
// The server-side answer to "which of this artist's placements look like the
// same creative?", computed with the ONE shared matcher (_same-post-match.js,
// Compare's caption core plus the suggestion tiers). It only SUGGESTS: nothing
// here writes. The owner confirms a suggestion through post-groups:create, which
// stores it in post_group_overrides (source 'suggestion-accepted').
//
// Universe: the artist's non-deleted social posts (streaming-catalog rows
// excluded as everywhere in this file), persona-scoped when opts.personaId names
// one. Posts that already carry a LIVE manual override — a hand-made group or a
// forced 'solo:' split — are left out of the matching: the owner's decision
// stands and is never second-guessed. Those hand-made groups come back as
// `manualGroups` so a surface can show them.
//
// opts (validated by the handler): { personaId?: string|null, postId?: number|null }.
// postId narrows `groups` to the suggestion containing that post (0 or 1).
//
// Every member carries its OWN latest figures and capture time (views pass the
// shared measuredViews gate; likes/comments keep SQL NULL). A creative's reach is
// shown one line per platform — these figures are never added together here.
//
// VM: { ok, accountId, rulesVersion, groups: [{ suggestionId, postIds, kind,
//   confidence, spanDays, wasTruncated, reason, platforms, members: [{ postId,
//   platform, basePlatform, postType, publishedAt, caption, handle, url,
//   coverUrl, views, likes, comments, capturedAt }] }], manualGroups:
//   [{ groupId, postIds, source }] }. Honest empty on no DB.
// ---------------------------------------------------------------------------
// numbers-17 — READ-SIDE COVER FALLBACK.
//
// Signed Instagram/Facebook/TikTok cover links die days after the sweep that
// captured them. Ingest keeps the newest one (write-models/posts.js), but a
// row written before that rule — or one a sweep saw with no cover — can still
// carry a dead or missing link while a later snapshot holds a fresher copy.
// For exactly those rows (missing, or expired by the URL's own `oe=` /
// `x-expires=`), look at the last SNAPSHOT_WINDOW snapshots of the same
// platform account and keep the freshest cover recorded for the same post id.
// Read-only, one bounded query per (platform) that needs it, none otherwise.
// A row with a live link is never touched; no link is ever invented.
// ---------------------------------------------------------------------------
const COVER_SNAPSHOT_WINDOW = 12;
function _freshenCoverRows(db, accountId, rows, nowMs = Date.now()) {
  if (!Array.isArray(rows) || !rows.length) return rows;
  const needy = new Map(); // platform_key -> rows
  for (const row of rows) {
    if (!row || !row.platform_key || row.external_post_id == null) continue;
    if (row.cover_url && !isCoverExpired(row.cover_url, nowMs)) continue;
    if (!needy.has(row.platform_key)) needy.set(row.platform_key, []);
    needy.get(row.platform_key).push(row);
  }
  if (!needy.size) return rows;
  let stmt;
  try {
    stmt = db.prepare(`
      SELECT json_extract(j.value, '$.id') AS pid,
             COALESCE(json_extract(j.value, '$.cover'), json_extract(j.value, '$.thumbnail_url'),
                      json_extract(j.value, '$.coverUrl')) AS cover
        FROM ${snapshotsFrom(db, 's')}, json_each(s.payload_json, '$.recent_posts') j
       WHERE s.id IN (SELECT id FROM ${snapshotsFrom(db, 'd')}
                       WHERE d.account_id = ? AND d.platform_key = ? AND json_valid(d.payload_json)
                       ORDER BY d.snapshot_date DESC, d.scraped_at DESC
                       LIMIT ${COVER_SNAPSHOT_WINDOW})
         AND json_type(j.value, '$.id') IS NOT NULL
    `);
  } catch (_) {
    return rows;
  }
  for (const [platformKey, list] of needy) {
    let found;
    try { found = stmt.all(accountId, platformKey); } catch (_) { continue; }
    const best = new Map();
    for (const f of found) {
      if (f.pid == null || typeof f.cover !== 'string' || !/^https?:\/\//i.test(f.cover)) continue;
      const k = String(f.pid);
      best.set(k, pickFresherCover(f.cover, best.get(k) || null));
    }
    for (const row of list) {
      const cand = best.get(String(row.external_post_id));
      if (!cand) continue;
      row.cover_url = pickFresherCover(cand, row.cover_url || null);
    }
  }
  return rows;
}

function loadCreativeSuggestions(accountId, opts = {}) {
  const empty = { ok: true, accountId, rulesVersion: CREATIVE_RULES_VERSION, groups: [], manualGroups: [] };
  const db = tryDb();
  if (!db) return empty;

  const personaKeys = resolvePersonaPlatformKeys(db, accountId, opts.personaId || null);
  const personaClause = personaPlatformClause(personaKeys, 'p');
  const excl = _catalogExclusion('p');
  const focusId = Number.isInteger(opts.postId) && opts.postId > 0 ? opts.postId : null;

  const rows = db.prepare(`
    SELECT p.id, p.platform_key, p.base_platform, p.post_type, p.caption, p.title,
           p.description, p.published_at, p.url,
           json_extract(p.payload_json, '$.cover') AS cover_url,
           ap.username AS handle,
           mp.views AS views, mp.likes AS likes, mp.comments AS comments,
           mp.captured_at AS captured_at,
           pgo.group_id AS group_id, pgo.source AS group_source
      FROM posts p
      LEFT JOIN (
        SELECT pm.post_id, pm.views, pm.likes, pm.comments, pm.captured_at
          FROM post_metric_points pm
          JOIN (SELECT post_id, MAX(captured_at) AS c FROM post_metric_points
                 WHERE account_id = ? GROUP BY post_id) lm
            ON lm.post_id = pm.post_id AND lm.c = pm.captured_at
      ) mp ON mp.post_id = p.id
      LEFT JOIN account_platforms ap
             ON ap.account_id = p.account_id AND ap.platform_key = p.platform_key
      LEFT JOIN post_group_overrides pgo
             ON pgo.post_id = p.id AND pgo.account_id = p.account_id AND pgo.undone_at IS NULL
     WHERE p.account_id = ? AND p.deleted_at IS NULL${excl.sql}${personaClause.sql}
  `).all(accountId, accountId, ...excl.params, ...personaClause.params);

  const free = [];
  const manual = new Map();
  for (const row of rows) {
    if (row.group_id == null) { free.push(row); continue; }
    if (String(row.group_id).startsWith('solo:')) continue;
    if (!manual.has(row.group_id)) manual.set(row.group_id, { groupId: row.group_id, postIds: [], source: row.group_source || null });
    manual.get(row.group_id).postIds.push(row.id);
  }

  const member = (row) => ({
    postId: row.id,
    platform: row.platform_key,
    basePlatform: row.base_platform,
    postType: row.post_type || null,
    publishedAt: row.published_at || null,
    caption: row.caption || row.title || row.description || null,
    handle: row.handle || null,
    url: row.url || null,
    coverUrl: row.cover_url || null,
    views: measuredViews(row),
    likes: row.likes != null ? Number(row.likes) : null,
    comments: row.comments != null ? Number(row.comments) : null,
    capturedAt: row.captured_at || null,
  });

  let groups = suggestSameCreatives(free);
  if (focusId != null) groups = groups.filter((g) => g.postIds.includes(focusId));

  return {
    ok: true,
    accountId,
    rulesVersion: CREATIVE_RULES_VERSION,
    groups: groups.map((g) => ({
      suggestionId: g.suggestionId,
      postIds: g.postIds,
      kind: g.kind,
      confidence: g.confidence,
      spanDays: g.spanDays,
      wasTruncated: g.wasTruncated,
      reason: g.reason,
      platforms: [...new Set(g.rows.map((r) => r.platform_key))],
      members: g.rows.map(member),
    })),
    manualGroups: [...manual.values()]
      .map((m) => ({ ...m, postIds: m.postIds.slice().sort((a, b) => a - b) }))
      .filter((m) => focusId == null || m.postIds.includes(focusId))
      .sort((a, b) => a.postIds[0] - b.postIds[0]),
  };
}

// _escapeLike is exported so the shared marker engine (_text-match.js) uses the
// EXACT same LIKE-wildcard escaping as the free-text q-search — single source of
// truth for the SQL pre-filter pattern.
module.exports = { loadPostHistory, loadPostHistoryMedian, loadCreativeSuggestions, _escapeLike, _freshenCoverRows };
