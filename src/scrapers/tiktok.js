'use strict';

// TRAILER SEAM — desktop-side collection.
// This module is part of the desktop collector "trailer": it is bolted on, not
// welded in, and is REMOVED WHOLESALE when server-side collection lands.
// Replaced by: Supabase Vault token custody + pg_cron refresh + server-side
// collectors, reached only through the versioned HTTP client.
// Rule: docs/alpha/INTERNAL-OPERATIONAL-PLAN.md (Trailer Contract, seam markers).

// ─────────────────────────────────────────────────────────────────────────────
// TikTok scraper adapter — WU-B3 / TRACK-B §4.3
//
// DISPATCH RULE (FALLBACK RULE):
//   1. if (client.isConfigured(openId)) → official Display API path (this file)
//   2. else if (isLegacyCollectionAllowed()) → EXISTING legacy Playwright path (unchanged)
//   3. else throw 'TIKTOK_NOT_CONFIGURED'
//
// tos-guard truth (3.6 internal posture, electron/tos-guard.js): TikTok is NOT
// in BLOCKED_PLATFORMS. Only `twitter` is permanently DROPPED; fb/ig/tiktok/
// soundcloud all reach production collection, gated solely by
// isLegacyCollectionAllowed() (off by default, opt in with SA_ENABLE_SCRAPERS=1; SANCTIONED_PLATFORMS —
// youtube/twitch/bluesky/spotify — are the official-API-only tier, which
// TikTok is not part of). Path 1 above still runs whenever a client is
// configured; path 2 (legacy Playwright) is the production default otherwise.
//
// B2 (per-number provenance, TRACK-B follow-up): both paths already stamp
// envelope-level `followers_source` (electron/store/shared/analytics-entry.js
// SOURCE_RANK: exact=4/rounded=1/unknown=0) — but that alone doesn't say
// WHICH transport ran, since both paths can legitimately emit 'exact'. Each
// path additionally stamps a non-ranked `followers_source_detail` on the
// envelope ('tiktok_display_api' | 'tiktok_playwright') purely for
// diagnostics/audit — it never participates in no-clobber comparisons.
// Path 1 (Display API) also stamps `engagement_source: 'api'` on every post
// (see _mapVideo) because those likes/comments/views/shares are exact
// official-API integers, mirroring facebook.js's `engagement_source: 'graph'`
// role for Graph-overlaid posts. Path 2 (legacy Playwright) posts are
// DOM-scraped and intentionally carry no `engagement_source`, matching the
// existing FB convention for untagged/unmatched DOM posts.
// ─────────────────────────────────────────────────────────────────────────────

const logger = require('../utils/logger');
const { _safeInt } = require('../shared/_safe-int'); // DEEP-045: single shared _safeInt

// Lazy-require the Display API client so it can be stubbed in tests before import.
function _getClient(deps) {
  if (deps && deps.client) return deps.client;
  return require('../../electron/tiktok/client');
}

function _getTosGuard(deps) {
  if (deps && deps.tosGuard) return deps.tosGuard;
  return require('../../electron/tos-guard');
}

// ─────────────────────────────────────────────────────────────────────────────
// Official Display API path — §4.3 mappings
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Map a Display API video object to the standard post shape.
 * cover_image_url has ~6h TTL — a dead cover MUST NOT null the post.
 * saves = null always (Display API has no collect_count; DB-AUDIT H2 — the
 * legacy Playwright path collects real, positive saves via collectCount, so
 * this path must never overwrite a real value with a fabricated 0; null is
 * the honest "not provided by this path" signal, matching H1's fix for the
 * other 7 platforms that never had a saves concept in the first place).
 * type = 'short' always (hardcoded per spec).
 *
 * B2 (per-number provenance): likes/comments/views/shares here are exact
 * integers straight from TikTok's official Display API — the same class of
 * "official platform API, not a DOM scrape" value that facebook.js labels
 * `engagement_source: 'graph'` on its Graph-overlaid posts. TikTok's official
 * path isn't Meta's Graph API, so reusing the literal string 'graph' would be
 * misleading; 'api' is the honest generic label for "exact, from the
 * platform's official API" and mirrors the same informational-only,
 * non-ranked role `engagement_source` already plays in facebook.js (read via
 * payload_json — see tests/facebook-overlay.test.js). The legacy Playwright
 * path (below) intentionally does NOT set this field, matching the existing
 * FB convention that DOM-scraped/unmatched posts carry no `engagement_source`
 * at all (undefined, not a string) — see facebook-overlay.test.js's
 * "leaves unmatched DOM posts untouched" case.
 * @param {object} v  raw video object from /v2/video/list/
 * @param {string} openId  TikTok open_id (used to build the post URL)
 * @returns {object}
 */
function _mapVideo(v, openId) {
  const id = String(v.id || '');
  // cover_image_url may be a dead CDN URL (~6h TTL). Keep it as-is; consumers
  // must handle a stale/dead URL gracefully (not null out the post).
  const cover = (v.cover_image_url && String(v.cover_image_url)) || undefined;
  return {
    id,
    caption: String(v.video_description || '').slice(0, 500),
    date: v.create_time
      ? new Date(Number(v.create_time) * 1000).toISOString()
      : new Date().toISOString(),
    type: 'short',         // MUST hardcode — Display API spec
    likes: _safeInt(v.like_count),
    comments: _safeInt(v.comment_count),
    views: _safeInt(v.view_count),
    shares: _safeInt(v.share_count),
    saves: null,            // DB-AUDIT H2 — no collect_count in Display API; never fabricate
    engagement_source: 'api', // B2: exact official-API metrics — see comment above
    url: `https://www.tiktok.com/@${openId}/video/${id}`,
    cover,
    top_comments: [],      // accepted loss — Track A covers via D2
  };
}

/**
 * Official Display API scrape for a single artist.
 * @param {string} openId   TikTok open_id keying the per-artist credential
 * @param {object} config   scrape config (config.platform.openId, config.maxPosts, etc.)
 * @param {object} [deps]   test injection { client, fetchImpl, secretStore }
 * @returns {Promise<object>} standard envelope
 */
async function _scrapeViaDisplayApi(openId, config, deps) {
  const client = _getClient(deps);
  const maxPosts = (typeof config.maxPosts === 'number' && config.maxPosts > 0) ? config.maxPosts : 100;

  // Fetch user stats and video list in parallel.
  const [statsResult, videosResult] = await Promise.all([
    client.getUserStats(openId, deps),
    client.getVideoList(openId, maxPosts, deps),
  ]);

  // Surface auth errors immediately.
  if (statsResult.error) {
    if (statsResult.error === 'tt_auth_required') {
      throw new Error('TIKTOK_AUTH_REQUIRED — reconnect in Settings');
    }
    if (statsResult.error === 'tt_not_configured') {
      throw new Error('TIKTOK_NOT_CONFIGURED');
    }
    throw new Error(`TIKTOK_API_ERROR: ${statsResult.error}`);
  }

  if (videosResult.error) {
    if (videosResult.error === 'tt_auth_required') {
      throw new Error('TIKTOK_AUTH_REQUIRED — reconnect in Settings');
    }
    if (videosResult.error === 'tt_not_configured') {
      throw new Error('TIKTOK_NOT_CONFIGURED');
    }
    throw new Error(`TIKTOK_API_ERROR: ${videosResult.error}`);
  }

  const followers = statsResult.follower_count;
  const following = statsResult.following_count;
  const totalPosts = statsResult.video_count;

  const recentPosts = (videosResult.videos || []).map((v) => _mapVideo(v, openId));
  const postCount = recentPosts.length;

  let avgLikes = 0;
  let avgComments = 0;
  let avgViews = 0;

  if (postCount > 0) {
    avgLikes = recentPosts.reduce((sum, p) => sum + p.likes, 0) / postCount;
    avgComments = recentPosts.reduce((sum, p) => sum + p.comments, 0) / postCount;
    avgViews = recentPosts.reduce((sum, p) => sum + p.views, 0) / postCount;
  }

  const profileUrl = config.platform && config.platform.username
    ? `https://www.tiktok.com/@${config.platform.username}`
    : `https://www.tiktok.com/@${openId}`;

  return {
    platform: 'TikTok',
    followers: followers !== null ? followers : null,
    followers_source: followers !== null ? 'exact' : 'unknown',
    // B2: distinguish WHICH transport produced this envelope. followers_source
    // alone is ambiguous here — the legacy Playwright path (tiktok-profile.js)
    // can ALSO legitimately emit 'exact' when statsV2.followerCount carries
    // sub-thousand precision, so a bare 'exact' doesn't tell you which code
    // path ran. followers_source_detail is deliberately NOT a SOURCE_RANK
    // member (electron/store/shared/analytics-entry.js) — it rides alongside
    // followers_source purely as informational provenance, the same
    // non-ranked role facebook.js's `views_source: 'play_count'` plays next
    // to `views`. No-clobber ranking is untouched.
    followers_source_detail: 'tiktok_display_api',
    following,
    total_posts: totalPosts,
    avg_likes_recent: avgLikes,
    avg_comments_recent: avgComments,
    avg_views_recent: avgViews,
    recent_posts_sampled: postCount,
    profile_url: profileUrl,
    recent_posts: recentPosts,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Legacy Playwright path — kept EXACTLY as-is (FALLBACK RULE)
// ─────────────────────────────────────────────────────────────────────────────

const { createContext } = require('../../electron/tiktok-browser');
const { scrapeProfile } = require('./tiktok-profile');
const { scrapePosts } = require('./tiktok-posts');
const { createResponseCapture, delay } = require('./tiktok-client');
const {
  SCRAPE_TIMEOUT_MS,
  checkAborted,
  runWithTimeout,
  createScrapeTracker,
  resolveMaxPosts,
  finalizeRecentPosts,
} = require('./custom-scraper-helpers');

async function _scrapeViaLegacy(config) {
  const username = config.platform?.username;
  const userData = config.userDataPath;
  const maxPosts = resolveMaxPosts(config.maxPosts);

  if (!username) throw new Error('TikTok scrape: username is required');

  const tracker = createScrapeTracker('tiktok', username);

  logger.info(`TikTok: launching browser session for @${username}`);

  let context;
  try {
    return await runWithTimeout('TikTok', async () => {
      const ctxResult = await tracker.step(
        'launch_context',
        () => createContext(username, userData, { headless: true }),
        { signal: config.signal }
      );
      checkAborted(config.signal);
      context = ctxResult.context;
      const { page } = ctxResult;
      const result = await _scrapeInner(page, username, maxPosts, config.signal, tracker, userData);
      return tracker.build(result);
    }, SCRAPE_TIMEOUT_MS);
  } finally {
    if (context) try { await context.close(); } catch (_) { /* best-effort close */ }
  }
}

async function _scrapeInner(page, username, maxPosts, signal, tracker, userDataPath = null) {
  // Attach response capture BEFORE navigation so we catch the auto-fired
  // /api/post/item_list/ request that TikTok makes when the profile page loads.
  const capture = createResponseCapture(page);
  page.on('response', capture.onResponse);

  let profileData;
  try {
    profileData = await tracker.step('load_profile', () => scrapeProfile(page, username, signal, userDataPath), { signal });
    // Extra wait: TikTok's JS may fire the posts API call slightly after
    // domcontentloaded + the 1.5s wait inside scrapeProfile.
    await delay(3000, signal);
  } finally {
    page.off('response', capture.onResponse);
  }

  checkAborted(signal);
  const capturedResponses = await capture.getResults();
  logger.info(`TikTok: captured ${capturedResponses.length} API responses during profile load`);

  const { followers, following, totalPosts, secUid, followers_source, followers_displayed, avatar } = profileData;
  const collectedPosts = await tracker.step(
    'collect_posts',
    () => scrapePosts(page, username, secUid, maxPosts, capturedResponses, signal),
    {
      critical: false,
      fallbackValue: [],
      signal,
      warningCode: 'TIKTOK_POST_COLLECTION_FAILED',
    }
  );
  const recentPosts = await tracker.step(
    'finalize_posts',
    () => finalizeRecentPosts(collectedPosts, { maxPosts }),
    { signal }
  );

  if (totalPosts > 0 && recentPosts.length === 0) {
    tracker.warn('TIKTOK_NO_POSTS_DISCOVERED', `Profile reports ${totalPosts} posts but none were extracted`, {
      total_posts_reported: totalPosts,
    });
  } else if (totalPosts > recentPosts.length && recentPosts.length < maxPosts) {
    tracker.warn(
      'TIKTOK_PARTIAL_POST_COLLECTION',
      `Collected ${recentPosts.length} of ${Math.min(totalPosts, maxPosts)} expected recent posts`,
      {
        total_posts_reported: totalPosts,
        requested_posts: maxPosts,
        collected_posts: recentPosts.length,
      }
    );
  }

  const postCount = recentPosts.length;
  let avgLikes = 0;
  let avgComments = 0;
  let avgViews = 0;

  if (postCount > 0) {
    avgLikes = recentPosts.reduce((sum, p) => sum + p.likes, 0) / postCount;
    avgComments = recentPosts.reduce((sum, p) => sum + p.comments, 0) / postCount;
    avgViews = recentPosts.reduce((sum, p) => sum + p.views, 0) / postCount;
  }

  return {
    platform: 'TikTok',
    followers,
    ...(followers_source ? { followers_source } : {}),
    // B2: mirrors the Display API envelope's followers_source_detail — see
    // that comment for why this sits alongside (not inside) followers_source.
    // Only stamped when we actually resolved a source at all (mirrors the
    // followers_source spread above), so a total profileData miss doesn't
    // fabricate provenance for data that was never produced.
    ...(followers_source ? { followers_source_detail: 'tiktok_playwright' } : {}),
    ...(followers_displayed != null ? { followers_displayed } : {}),
    ...(avatar ? { avatar } : {}),
    following,
    total_posts: totalPosts,
    avg_likes_recent: avgLikes,
    avg_comments_recent: avgComments,
    avg_views_recent: avgViews,
    recent_posts_sampled: postCount,
    profile_url: `https://www.tiktok.com/@${username}`,
    recent_posts: recentPosts,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Public dispatch — FALLBACK RULE
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Main scrape() entry point.
 *
 * Dispatch order (FALLBACK RULE):
 *   1. Official Display API path if openId is configured in the secret store.
 *   2. Legacy Playwright path if ALLOW_LEGACY_COLLECTION=1.
 *   3. Throw TIKTOK_NOT_CONFIGURED otherwise.
 *
 * @param {object} config  standard scraper config; config.platform.openId must be
 *   set for the Display API path.  config.platform.username is used for the legacy
 *   path and as a profile URL hint for the API path.
 * @param {object} [deps]  test injection { client, tosGuard, secretStore, fetchImpl }
 */
async function scrape(config, deps) {
  const client = _getClient(deps);
  const tosGuard = _getTosGuard(deps);
  const openId = config.platform && config.platform.openId
    ? String(config.platform.openId)
    : null;

  // Path 1: official Display API.
  if (openId && client.isConfigured(openId, deps)) {
    logger.info(`TikTok: using Display API for openId=${openId}`);
    return _scrapeViaDisplayApi(openId, config, deps);
  }

  // Path 2: legacy Playwright path (test harness escape hatch).
  if (tosGuard.isLegacyCollectionAllowed()) {
    logger.info('TikTok: using legacy Playwright path (ALLOW_LEGACY_COLLECTION=1)');
    return _scrapeViaLegacy(config);
  }

  // Path 3: neither configured.
  throw new Error('TIKTOK_NOT_CONFIGURED');
}

// ── Internal helpers ──────────────────────────────────────────────────────────
// _safeInt moved to ../shared/_safe-int (DEEP-045): one shared, Math.trunc, null-preserving.

module.exports = { scrape };
