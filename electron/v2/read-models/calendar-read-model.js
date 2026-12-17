'use strict';

// D18 corrections seam: daily_snapshots is read RAW here by design — MAX(snapshot_date) per platform — a date, never a value (allow-list: tests/opt-b5b-corrected-everywhere.test.js).

const { snapshotsFrom } = require('./_effective-snapshots'); // 1.6 B5 corrections seam

const { tryDb } = require('../db/helpers/db-safe');
const { centralDayKey } = require('./_date-utils'); // 2026-09-27 optimize-16 D13
const { resolvePersonaPlatformKeys, personaPlatformClause } = require('./_persona-scope');
// Single-source metric capability (DEEP-032 / HARD-008 / HARD-019). A per-post
// `views` that does not exist at the source must surface as null, never a
// fabricated 0 — and "does not exist" is a fact about the post's SHAPE
// (base_platform + post_type) and its VALUE, not about the platform's name.
const { measuredViews } = require('./_metric-capability');
// Base-aware reach — the SAME signal the artist switcher uses to split active
// vs. zombie accounts (renderArtistSwitch: postCount>0 || totalReach>0). Reused
// here per platform_key so zero-lifetime-data "zombie" platforms (0 posts ever
// AND 0 reach ever) can be excluded from the calendar's gap strip + filter chips.
const { reachValue } = require('./reach');
// The calendar tracks POSTING activity, so streaming/pitching destinations
// (Spotify, Apple Music, Amazon, Pandora, YouTube Music, SoundCloud, the pitch
// platforms) have no posts and are pure noise in the gap strip + filter chips
// ("Spotify — no posts this month" is meaningless — you never post to Spotify).
// Posting platforms (instagram/facebook/tiktok/youtube/threads/bluesky/x) STAY
// even at zero posts so the gap strip can surface "you haven't posted here".
// STREAMING_CAPTURE_PLATFORMS covers spotify/apple/amazon/pandora + the pitch
// trio; youtubemusic/soundcloud/twitch are streaming bases not in that set.
const { STREAMING_CAPTURE_PLATFORMS } = require('../../shared/platform-roster');
const NON_POSTING_BASE_PLATFORMS = new Set([
  ...STREAMING_CAPTURE_PLATFORMS, 'youtubemusic', 'soundcloud', 'twitch',
]);
// ONE shared type taxonomy — imported so both read models classify identically
// (item 5: one type taxonomy).
const {
  resolveTypeTokenSet: _resolveTypeTokenSet_shared,
  classifyPostType,
  TYPE_CATEGORY_TOKENS,
} = require('../db/helpers/post-type-category');


function _caption(row) {
  return row.caption || row.title || row.description || 'Untitled post';
}

// Resolve a chip token to the Set of concrete post_type tokens it covers.
// Uses the shared taxonomy — post-history and calendar now agree.
// Returns null when the token isn't a known category (= no type filter).
function _resolveTypeTokenSet(type) {
  return _resolveTypeTokenSet_shared(type);
}

// Buckets posts for (accountId, year, month) by the post's CENTRAL calendar day
// (2026-09-27 optimize-16 D13 — was the UTC date substr(published_at,1,10)),
// never host-local wall-clock time.
//
// CALPOST-1 / NAV1-DAY-TZ: published_at is stored UTC. The day panel's
// "View in Posts" deep-link scopes the post-history read model by the UTC date
// STRING ([dayIso, dayIso] via substr(p.published_at,1,10) >= ? AND <= ?). If we
// bucketed the grid by *local* time (new Date(...).getDate()) the grid day key
// would disagree with that UTC window for ~52% of posts under a non-UTC system
// TZ, so clicking a 4-post day could land on an EMPTY Posts screen. Bucketing by
// the same UTC date string the deep-link uses makes the grid day key == the
// deep-link window key, so panel count == deep-link count for every day.
//
// opts.personaId (optional): null/absent = "All personas" = today's artist-total
// behavior, byte-for-byte. A real persona scopes the indexed totals, the tracked
// platform pills, and the month's posts to that persona's enabled platform_keys.
//
// opts.type (optional, 3.5 rewrite — D1 calendar Type filter): case-insensitive
// match on post_type ('reel'|'post'|'video'|'image'…). null/absent/''/'all' = no
// type filter (today's behavior, byte-for-byte). Mirrors the post-history read
// model's type clause. When a type is active it scopes the month's days/posts and
// the month metric rollups; the always-present `typeCounts` per-day breakdown is
// computed BEFORE the type filter so the renderer can show how many of each type
// a day has even while a filter is applied.
function loadCalendar(accountId, year, month, { personaId, type } = {}) {
  const db = tryDb();
  const typeFilter = (type && String(type).trim() && String(type).trim().toLowerCase() !== 'all')
    ? String(type).trim()
    : null;

  // Persona scope. null = no filter. Resolved before the indexed totals so the
  // header counts ("X posts indexed", "oldest post") reflect the persona's own
  // platforms when a persona is active.
  const personaKeys = db ? resolvePersonaPlatformKeys(db, accountId, personaId) : null;
  const personaKeySet = personaKeys ? new Set(personaKeys) : null;
  const indexedClause = personaPlatformClause(personaKeys, 'posts');

  // Indexed totals are independent of the requested month. Earliest published
  // post is exposed so the renderer can show a truthful "oldest post" metric.
  const indexedRow = db ? db.prepare(`
    SELECT COUNT(*) AS n,
           MAX(indexed_at)    AS last_indexed,
           MAX(published_at)  AS last_post,
           MIN(published_at)  AS first_post
    FROM posts WHERE account_id = ? AND deleted_at IS NULL${indexedClause.sql}
  `).get(accountId, ...indexedClause.params) : null;

  const totalIndexed = indexedRow ? indexedRow.n : 0;
  const lastIndexedAt = indexedRow ? indexedRow.last_indexed || null : null;
  const lastPostAt = indexedRow ? indexedRow.last_post || null : null;
  const earliestPostAt = indexedRow ? indexedRow.first_post || null : null;
  const historyDays = earliestPostAt
    ? Math.max(0, Math.floor((Date.now() - new Date(earliestPostAt).getTime()) / 86400000))
    : 0;

  if (!db) {
    return {
      year, month, days: {},
      totalPosts: 0, totalIndexed,
      lastIndexedAt, lastPostAt,
      earliestPostAt, historyDays,
      totalViews: 0, totalLikes: 0, totalComments: 0,
      platformCounts: {},
      typeCounts: {},
      dayTypeCounts: {},
      type: typeFilter,
      trackedPlatforms: [],
    };
  }

  // Tracked (enabled) platforms for this account — surfaced so the filter row
  // can show a pill for every platform_key the artist has connected, even when
  // the current month has zero posts for it. We return per-platform_key
  // entries (not just base) so compound accounts like `instagram_2` render a
  // distinct pill rather than collapsing into a single Instagram pill that
  // aggregates both handles' counts. Label/username/profileUrl are included so
  // the renderer can disambiguate tabs without a second IPC call.
  const allTrackedRows = db.prepare(
    `SELECT platform_key, base_platform, label, username, profile_url
       FROM account_platforms
      WHERE account_id = ? AND enabled = 1
      ORDER BY base_platform, platform_key`
  ).all(accountId);
  // When a persona is active, only show pills for that persona's platform_keys.
  const trackedRows = personaKeySet
    ? allTrackedRows.filter(r => personaKeySet.has(r.platform_key))
    : allTrackedRows;
  // Lifetime-activity signal per platform_key — mirrors the artist switcher's
  // active/zombie split (postCount>0 || totalReach>0), but scoped to each
  // platform_key on THIS account so the calendar can drop zero-data zombie
  // accounts (e.g. an "elias-thorne-283427224" channel with 0 posts ever and no
  // follower/listener snapshot) from the gap strip + filter chips.
  //  (a) lifetime post count per platform_key (all-time, not month-scoped).
  const lifetimePostRows = db.prepare(
    `SELECT platform_key, COUNT(*) AS n
       FROM posts
      WHERE account_id = ? AND deleted_at IS NULL AND platform_key IS NOT NULL
      GROUP BY platform_key`
  ).all(accountId);
  const lifetimePostByKey = {};
  for (const r of lifetimePostRows) lifetimePostByKey[r.platform_key] = r.n;
  //  (b) latest daily_snapshot per platform_key → base-aware reach (same as the
  //      org roster). A platform with any follower/listener reading is "active".
  const lifetimeReachRows = db.prepare(`
    SELECT s.platform_key, s.base_platform, s.followers, s.monthly_listeners, s.listeners
      FROM ${snapshotsFrom(db, 's')}
      JOIN (
        SELECT platform_key, MAX(snapshot_date) AS d
          FROM daily_snapshots
         WHERE account_id = ?
         GROUP BY platform_key
      ) m ON m.platform_key = s.platform_key AND m.d = s.snapshot_date
     WHERE s.account_id = ?
  `).all(accountId, accountId);
  const lifetimeReachByKey = {};
  for (const r of lifetimeReachRows) {
    lifetimeReachByKey[r.platform_key] =
      reachValue(r.base_platform, r.followers, r.monthly_listeners, r.listeners);
  }

  const trackedPlatforms = trackedRows
    .filter(r => r.platform_key)
    // Drop streaming/pitching destinations — a posting calendar only tracks
    // platforms where posting happens (see NON_POSTING_BASE_PLATFORMS above).
    .filter(r => !NON_POSTING_BASE_PLATFORMS.has(r.base_platform || r.platform_key))
    .map(r => {
      const postCount = lifetimePostByKey[r.platform_key] || 0;
      const totalReach = lifetimeReachByKey[r.platform_key] || 0;
      return {
        platformKey: r.platform_key,
        basePlatform: r.base_platform || r.platform_key,
        label: r.label || null,
        username: r.username || null,
        profileUrl: r.profile_url || null,
        // Lifetime activity (artist-switcher parity): true when this platform has
        // ever had a post OR any reach. Zombie accounts are false → the view
        // filters them out of the strip + chips.
        hasLifetimeData: postCount > 0 || totalReach > 0,
        lifetimePostCount: postCount,
        lifetimeReach: totalReach,
      };
    });

  // Buffered range: 1-day pad on each side so TZ edge cases don't miss posts.
  // CALENDAR-TZ: the bounds MUST be UTC instants because the day bucketing keys
  // on the UTC date string (substr(published_at,1,10)) and the post-history
  // deep-link filters the same way. Local-time bounds (new Date(y,m,d)) shifted
  // the upper bound BEFORE UTC month-end under a positive-offset (east-of-UTC)
  // timezone, dropping late month-end posts from the grid query while the
  // deep-link still returned them — re-introducing the panel≠deep-link mismatch.
  // 2026-09-27 optimize-16 D13: days are now Central. A Central month-end
  // evening post is stamped up to ~06:00Z on the 1st of the next month, so the
  // upper pad reaches day 2 of next month; the Central-day check below drops
  // anything outside the month.
  const bufStart = new Date(Date.UTC(year, month - 1, 0)).toISOString(); // day 0 of month = last day of prev month (UTC)
  const bufEnd   = new Date(Date.UTC(year, month,     2)).toISOString(); // day 2 of next month (UTC)

  // Scope the month's posts by the persona's platform_keys (empty fragment when
  // no persona is active → identical query/bindings as before). The persona
  // params bind right after accountId, before the buffered-range bounds.
  // The month's posts are NOT type-filtered at the SQL level — we pull all types
  // so the per-day `typeCounts` breakdown stays complete (the renderer's Type
  // filter chips need the full counts even while one type is selected). The
  // type filter is applied in JS during bucketing below, scoping `days`,
  // `totalPosts`, and the metric rollups.
  // likes/comments feed this read model's per-day engagement figure — the
  // engagement formula (likes+comments) is mirrored in timeline-read-model.js
  // eventsByDay (S3 heat parity) — keep the two in sync.
  const postsClause = personaPlatformClause(personaKeys, 'p');
  const postRows = db.prepare(`
    SELECT p.id, p.platform_key, p.base_platform, p.external_post_id, p.post_type,
           p.caption, p.title, p.description, p.published_at, p.url,
           mp.likes    AS likes,
           mp.comments AS comments,
           mp.views    AS views
    FROM posts p
    LEFT JOIN (
      SELECT pm.post_id, pm.likes, pm.comments, pm.views
      FROM post_metric_points pm
      JOIN (
        -- PERF (036): account-scoped latest-per-post scan (idx_pmp_account_post_captured).
        SELECT post_id, MAX(captured_at) AS c FROM post_metric_points
        WHERE account_id = ?
        GROUP BY post_id
      ) lm ON lm.post_id = pm.post_id AND lm.c = pm.captured_at
    ) mp ON mp.post_id = p.id
    WHERE p.account_id = ?
      AND p.deleted_at IS NULL
      AND p.published_at IS NOT NULL
      AND p.published_at > ?
      AND p.published_at < ?${postsClause.sql}
    ORDER BY p.published_at ASC
  `).all(accountId, accountId, bufStart, bufEnd, ...postsClause.params);

  // Active category → Set of concrete tokens it matches (E2). null = no filter.
  const typeTokenSet = _resolveTypeTokenSet(typeFilter);
  // Classify a row into its broad CATEGORY using the shared taxonomy.
  // Used for category-level counting so the dropdown counts match selection results.
  function _typeCategory(row) {
    return classifyPostType(row.base_platform, row.post_type);
  }
  // Normalize a post_type for FILTERING against the token set: lower-cased,
  // NULL/'' → '' so token-set matching works for the post category.
  // NOTE: for the 'reel' category, classifyPostType already handles the TikTok
  // NULL→reel routing via the shared taxonomy, which is used by the type-filter
  // check below via _typeCategory comparison.
  function _typeMatchToken(row) {
    return row.post_type != null ? String(row.post_type).trim().toLowerCase() : '';
  }

  const days = {};
  const platformCounts = {};
  // typeCounts: month-wide breakdown by post_type, computed over ALL types so the
  // Type-filter chips can show counts even while a filter is active.
  const typeCounts = {};
  // dayTypeCounts: per-day breakdown { [dayKey]: { [typeKey]: n } }, also over all
  // types, so a day cell can render its type mix regardless of the active filter.
  const dayTypeCounts = {};
  let totalPosts = 0;
  let totalViews = 0;
  let totalLikes = 0;
  let totalComments = 0;

  for (const row of postRows) {
    // Bucket by the UTC calendar date string — the SAME key the day-panel
    // deep-link uses (substr(published_at,1,10)). 'YYYY-MM-DD' → [year, month, day].
    // (CALPOST-1 / NAV1-DAY-TZ — must NOT use local-time new Date(...).getDate().)
    // 2026-09-27 optimize-16 D13: the key is the post's CENTRAL day
    // (centralDayKey), and post-history's date clauses use the same
    // sa_central_day() SQL function, so panel count == deep-link count still.
    const iso = centralDayKey(row.published_at) || '';
    const utcYear = Number(iso.slice(0, 4));
    const utcMonth = Number(iso.slice(5, 7));
    const utcDay = Number(iso.slice(8, 10));
    if (!utcYear || !utcMonth || !utcDay) continue;
    if (utcYear !== year || utcMonth !== month) continue;
    const dayKey = utcDay;
    // Per-day + month-wide type breakdown — computed for EVERY in-month post,
    // before the type filter, so the filter chips/cell badges stay complete.
    // Use category-level keys (reel/video/post) so dropdown counts match
    // exactly what selecting that category shows (item 5).
    const typeKey = _typeCategory(row);
    typeCounts[typeKey] = (typeCounts[typeKey] || 0) + 1;
    if (!dayTypeCounts[dayKey]) dayTypeCounts[dayKey] = {};
    dayTypeCounts[dayKey][typeKey] = (dayTypeCounts[dayKey][typeKey] || 0) + 1;

    // Type filter scopes the grid (days), totalPosts, metric rollups, and
    // platformCounts. typeCounts/dayTypeCounts above are intentionally not scoped.
    // Filter by CATEGORY (not raw token) so counts in the dropdown match exactly
    // what gets shown when that category is selected (item 5). _typeCategory uses
    // the shared taxonomy which handles TikTok NULL→reel, etc.
    if (typeTokenSet && typeKey !== typeFilter) continue;

    // HARD-002: absent per-post metrics arrive as NULL (the LEFT JOIN found no
    // metric_points row). Emit them raw — never coerce an absent metric back to
    // 0 (the keystone null-end-to-end contract); the renderer renders null as
    // "—" and the perf classifier buckets it 'none' (unknown), not 'weak'.
    // HARD-008 / HARD-019: view capability is (base_platform, post_type, value),
    // not a platform name. A stored integer 0 is a fabrication both where the
    // shape cannot report views (bluesky; IG static images; FB photo/text posts)
    // and where a lifetime counter simply failed to read — `measuredViews` is the
    // single shared decision so the calendar cell and the post row agree.
    const likes = row.likes != null ? row.likes : null;
    const comments = row.comments != null ? row.comments : null;
    const views = measuredViews({
      base_platform: row.base_platform || row.platform_key,
      post_type: row.post_type,
      url: row.url,
      views: row.views,
    });

    if (!days[dayKey]) days[dayKey] = [];
    days[dayKey].push({
      id: row.id,
      platform: row.platform_key,
      externalPostId: row.external_post_id,
      postType: row.post_type || null,
      caption: _caption(row),
      publishedAt: row.published_at,
      url: row.url || null,
      likes,
      comments,
      views,
    });
    totalPosts++;
    // Month totals treat an unknown (null) metric as a 0 contribution — a SUM
    // over known values. The totals remain honest aggregates; only the per-post
    // values above carry the null/"—" distinction.
    totalViews    += Number(views    || 0);
    totalLikes    += Number(likes    || 0);
    totalComments += Number(comments || 0);
    const platKey = String(row.platform_key || '');
    if (platKey) platformCounts[platKey] = (platformCounts[platKey] || 0) + 1;
  }

  return {
    year, month, days,
    totalPosts, totalIndexed,
    lastIndexedAt, lastPostAt,
    earliestPostAt, historyDays,
    totalViews, totalLikes, totalComments,
    platformCounts,
    typeCounts,
    dayTypeCounts,
    type: typeFilter,
    trackedPlatforms,
  };
}

module.exports = { loadCalendar };
