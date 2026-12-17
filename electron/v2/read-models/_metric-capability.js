'use strict';

// ---------------------------------------------------------------------------
// _metric-capability.js — THE single source of truth for "did this platform
// actually measure this metric on this post?".
//
// HARD-019. Before this file's rewrite the answer was decided by PLATFORM NAME
// alone (`PLATFORMS_NO_VIEWS.has(base_platform)`), which is the wrong key on
// two axes and produced user-visible lies on the owner's live workspace:
//
//   1. WRONG KEY — SHAPE. Capability is a property of (base_platform,
//      post_type), not of the platform. Instagram reports views for reels and
//      videos and NEVER for static images (live DB 2026-08-28: 1,257 IG image
//      metric points, MAX(views) = 0, not one positive value ever). Facebook
//      reports views for videos/reels and never for photo/text/link posts
//      (1,230 FB post_type='post' rows, MAX(views) = 0). A platform-name gate
//      cannot express either, so IG static media printed a confident "0 views".
//
//   2. WRONG KEY — VALUE. Even on a view-bearing shape, a stored 0 on a
//      LIFETIME counter is a failed read, not a measurement. compare-read-model
//      already encoded this correctly ("measured iff views > 0"); every other
//      read model trusted the raw column and printed the fabrication.
//
//   3. SHARES WERE NOT GATED AT ALL in post-history, and the one gate that did
//      exist (post-detail's local PLATFORMS_NO_SHARES) listed only three of the
//      six platforms that never collect shares — so the same post answered
//      "0 shares" on the list and "—" on the detail screen.
//
// The predicates below are the ONLY sanctioned way to read views/shares/saves
// out of a post_metric_points row. The raw Sets stay exported because several
// read models need them to build SQL exclusion clauses, but a JS-side
// `SET.has(base_platform)` test in a read model is now a defect.
//
// EVIDENCE. Every set member below is a fact about the owner's live workspace
// (read-only query, 2026-08-28, 19,571 post_metric_points rows), not a guess:
//
//   metric  platform      non-null   >0     MAX
//   shares  instagram        3,124     0       0
//   shares  youtube          1,890     0       0
//   shares  youtubemusic       535     0       0
//   shares  twitch             540     0       0
//   shares  spotify            455     0       0
//   shares  soundcloud         275     0       0
//   shares  facebook         4,867 2,592     654   <- real, never gated
//   shares  tiktok           3,213 3,130 187,900   <- real, never gated
//   views   instagram/image  1,257     0       0
//   views   facebook/post    1,230     0       0
//   views   facebook/video   2,444   554  13,687   <- real
//
// Migration 054 recodes the fabricated zeros this table names; these predicates
// are what keeps a NEW fabrication from ever rendering as a measurement.
// ---------------------------------------------------------------------------

// Base platforms with no per-post impression metric AT ALL. The scraper never
// reports one, for any post shape, so views must surface as null (not 0).
//
// Facebook is NOT here: the DOM scraper genuinely extracts FB view counts
// (src/scrapers/facebook.js — the Videos-tab play_count overlay, shipped
// 2026-07-05; first positive FB view in the live DB 2026-07-06) and the Graph
// path's extractFbViews returns null rather than a fabricated 0. Blanket-nulling
// FB views discarded 554 real measurements. FB's real limit is by SHAPE, and it
// is expressed in VIEW_BEARING_POST_TYPES below.
const PLATFORMS_NO_VIEWS = new Set(['bluesky']);

// Per-platform ALLOW-LIST of the post shapes that carry a view count. A platform
// absent from this map has no shape restriction.
//
// Instagram is the ONLY member, and the reason is how its post_type is derived:
// the scraper writes it from the API's own `media_type` (IMAGE / VIDEO /
// CAROUSEL), so the recorded shape is AUTHORITATIVE and may gate a value.
// HARD-017: IG Reels arrive as post_type='video' (media_type=VIDEO), not 'reel',
// so a 'reel'-only gate nulled 210 real Reel view counts — accept 'reel' OR
// 'video' OR a /reel/ permalink.
//
// FACEBOOK IS DELIBERATELY NOT HERE, even though FB photo/text posts demonstrably
// never report views (1,230 post_type='post' rows, MAX(views)=0). Its post_type is
// INFERRED, not reported: src/scrapers/facebook.js (HARD-027) reads it off the
// resolved permalink (/reel/ → reel, /videos/ → video, ELSE 'post'), so a video
// whose permalink failed to resolve is typed 'post'. Gating a VALUE on a guessed
// shape would discard a real measurement — the exact defect this finding is about.
// FB's fabricated zeros are caught by the `> 0` value rule at read time and
// recoded at rest by migration 054, neither of which can delete a measurement.
const VIEW_BEARING_POST_TYPES = new Map([
  ['instagram', new Set(['reel', 'video'])],
]);

// Base platforms whose per-post `shares` is never collected. Whenever shares IS
// NOT NULL on these platforms its value is ALWAYS exactly 0 (see table above) —
// the same "no other value has ever been observed" derivation migration 039 used
// for `saves`. facebook and tiktok are deliberately absent: both carry real,
// positive share counts and must flow through untouched.
const PLATFORMS_NO_SHARES = new Set([
  'instagram', 'youtube', 'youtubemusic', 'twitch', 'spotify', 'soundcloud',
]);

// Base platforms whose per-post `saves`/bookmark count is never collected.
// This is migration 039's list VERBATIM — 039 already recoded every one of these
// to NULL at rest, and this gate keeps a new fabrication from rendering.
// TikTok is excluded: its legacy path collects real, positive saves.
const PLATFORMS_NO_SAVES = new Set([
  'facebook', 'instagram', 'youtube', 'youtubemusic',
  'twitch', 'spotify', 'soundcloud',
]);

// Base platforms that are streaming catalogs rather than social feeds. Their
// "posts" are releases/tracks, excluded from social post-history aggregation.
const STREAMING_CATALOG_BASE_PLATFORMS = new Set(['spotify', 'youtubemusic']);

// ── Predicates ──────────────────────────────────────────────────────────────

function _base(row) {
  return String((row && (row.base_platform ?? row.basePlatform)) || '');
}

function _postType(row) {
  return String((row && (row.post_type ?? row.postType)) || '').toLowerCase();
}

/**
 * Can this post SHAPE carry a view count at all? Pure structure — it says
 * nothing about whether a value was actually read on any given capture.
 *
 * A caller that has no post_type (an aggregate row, a platform-level chip)
 * passes only base_platform: an unknown shape on a shape-restricted platform is
 * treated as view-bearing so a missing column can never silently delete real
 * data. Structural absence must be proven, never assumed.
 */
function isViewBearing(row) {
  const base = _base(row);
  if (!base) return true;
  if (PLATFORMS_NO_VIEWS.has(base)) return false;
  const allowed = VIEW_BEARING_POST_TYPES.get(base);
  if (!allowed) return true;
  const type = _postType(row);
  // No shape recorded → treat as view-bearing (see doc comment: structural
  // absence must be proven, and a caller that never selected post_type must not
  // have its real numbers deleted by this gate).
  if (!type) return true;
  if (allowed.has(type)) return true;
  return /\/reels?\//.test(String((row && row.url) || ''));
}

/**
 * The ONLY honest way to read `views` off a metric-point row.
 *
 * Two gates, in order:
 *   SHAPE — the platform has no impression metric at all (bluesky), or the post
 *           type is one this platform is AUTHORITATIVELY known not to measure
 *           (see VIEW_BEARING_POST_TYPES; Instagram only, and only because its
 *           post_type is reported rather than guessed).
 *   VALUE — a LIFETIME view counter that reads 0 is a failed read, never a fact.
 *           This is compare-read-model's long-standing rule (`measured iff
 *           views > 0`), now applied everywhere instead of in one read model.
 *
 * Note what the two gates do NOT do: they never invent a number, and the shape
 * gate is never extended to a platform whose shape is inferred. Discarding a
 * real measurement is as dishonest as printing a fabricated one, and it is
 * exactly what the stale renderer mirror did to 554 Facebook view counts.
 */
function measuredViews(row) {
  if (!row) return null;
  if (!isViewBearing(row)) return null;
  const v = row.views;
  return (v != null && Number(v) > 0) ? Number(v) : null;
}

/**
 * `shares` for a platform that never collects it is a fabrication, whatever the
 * stored value. On a collecting platform the raw value passes through verbatim —
 * a real 0 shares is an ordinary, true fact about a post.
 */
function measuredShares(row) {
  if (!row) return null;
  if (PLATFORMS_NO_SHARES.has(_base(row))) return null;
  return row.shares != null ? row.shares : null;
}

/** Same rule as measuredShares, for `saves` (migration 039's platform list). */
function measuredSaves(row) {
  if (!row) return null;
  if (PLATFORMS_NO_SAVES.has(_base(row))) return null;
  return row.saves != null ? row.saves : null;
}

/**
 * SQL fragment helper: the (base_platform, post_type) pairs that can never carry
 * a view count, as a NOT-matching predicate over aliased posts columns. Used by
 * the read models that must exclude non-view-bearing rows inside SQL (e.g.
 * post-history's "top post by views" pick) rather than after the fact in JS.
 *
 * Returns { clause, params } — clause is '' when there is nothing to exclude.
 */
function viewBearingSqlExclusion(alias = 'p') {
  const parts = [];
  const params = [];
  for (const base of PLATFORMS_NO_VIEWS) {
    parts.push(`${alias}.base_platform <> ?`);
    params.push(base);
  }
  for (const [base, allowed] of VIEW_BEARING_POST_TYPES) {
    // '' mirrors isViewBearing's "no shape recorded → keep the value" branch, so
    // the SQL and JS gates agree row-for-row.
    const list = [...allowed, ''];
    parts.push(
      `(${alias}.base_platform <> ? OR LOWER(COALESCE(${alias}.post_type, '')) IN (${list.map(() => '?').join(',')}))`
    );
    params.push(base, ...list);
  }
  return { clause: parts.length ? ` AND ${parts.join(' AND ')}` : '', params };
}

module.exports = {
  PLATFORMS_NO_VIEWS,
  VIEW_BEARING_POST_TYPES,
  PLATFORMS_NO_SHARES,
  PLATFORMS_NO_SAVES,
  STREAMING_CATALOG_BASE_PLATFORMS,
  isViewBearing,
  measuredViews,
  measuredShares,
  measuredSaves,
  viewBearingSqlExclusion,
};
