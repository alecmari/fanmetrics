// TRAILER SEAM — desktop-side collection.
// This module is part of the desktop collector "trailer": it is bolted on, not
// welded in, and is REMOVED WHOLESALE when server-side collection lands.
// Replaced by: Supabase Vault token custody + pg_cron refresh + server-side
// collectors, reached only through the versioned HTTP client.
// Rule: docs/alpha/INTERNAL-OPERATIONAL-PLAN.md (Trailer Contract, seam markers).

// ─────────────────────────────────────────────────────────────────────────────
// Facebook scraper — WU-B2 (TRACK-B §4.2, facebook.md parity contract)
// ─────────────────────────────────────────────────────────────────────────────
//
// FALLBACK RULE (TRACK-B §1 "FIXTURE-READY" note):
//   if (client.isConfigured(config))  → official Graph API path (this file)
//   else if (isLegacyCollectionAllowed()) → existing Playwright body (UNCHANGED)
//   else throw 'FACEBOOK_NOT_CONFIGURED'
//
// tos-guard truth (3.6 internal posture, electron/tos-guard.js): Facebook is
// NOT in BLOCKED_PLATFORMS. Only `twitter` is permanently DROPPED; fb/ig/
// tiktok/soundcloud all reach production collection, gated solely by
// isLegacyCollectionAllowed() above (off by default, opt in with SA_ENABLE_SCRAPERS=1; SANCTIONED_PLATFORMS —
// youtube/twitch/bluesky/spotify — are the official-API-only tier, which
// Facebook is not part of). This file's own dispatch (isConfigured → Graph,
// else legacy Playwright) is unchanged and is the real gate for this platform.
//
// API path mapping (§4.2):
//   followers         GET /{pageId}?fields=followers_count,fan_count (prefer followers_count)
//   followers_source  constant 'graph' — rank 4, collapses the 5-tier legacy cascade
//   followers_displayed OMITTED/null (Graph is exact — no rounded display value)
//   post.type         attachments.data[0].media_type === 'video' → 'video' else 'post'
//   post.views        insights post_video_views preferred, post_impressions fallback (0 when scope absent)
//   avg_views_recent  computed from post.views — IMPROVEMENT over legacy hardcoded 0
//   comment.id        real Graph id <postId>_<commentId> → synthesizeCommentId preserves it
//   comment.date      created_time → ISO (no more relative "3 days ago" strings)
//   profile_url       'https://www.facebook.com/<pageId>'
//
// June-15-2026 S1-parity note: fixtures are shaped as POST-deprecation-wave
// captures. Connector tests include a field-existence assertion on post-insights
// metric names (post_impressions, post_video_views) so a renamed/removed metric
// fails loudly instead of silently degrading avg_views to 0.
// Re-capture fixtures against the real Graph API after June 15 2026 if needed.
// ─────────────────────────────────────────────────────────────────────────────

'use strict';

// ── Shared requires (used by both API and legacy paths) ───────────────────────
const crypto = require('crypto');
const tosGuard = require('../../electron/tos-guard');
const metaClient = require('../../electron/meta/client');

// ── Legacy-path requires (used only when isLegacyCollectionAllowed()) ─────────
// These are kept at module level so the legacy helper functions below can
// reference them as top-level bindings, exactly as they did before this rewrite.
// They do NOT execute any Playwright/network code on require — just module refs.
const logger = require('../utils/logger');
const { parseDateToISO } = require('../shared/date-parse');
const { parseMetric } = require('../utils/normalize');
const { stableFbFallbackId, saltFbFallbackId, mediaIdentity } = require('../../electron/v2/db/helpers/fb-post-dedup');
const { fetchPageFollowers, fetchPagePosts } = require('./facebook-graph');
const { fetchExactLikes } = require('./facebook-og');
const {
  SCRAPE_TIMEOUT_MS,
  checkAborted,
  delay,
  runWithTimeout,
  createScrapeTracker,
  resolveMaxPosts,
  finalizeRecentPosts,
} = require('./custom-scraper-helpers');
const FB_AUTH_COOKIE = 'c_user';

// ── API path ──────────────────────────────────────────────────────────────────

/**
 * Build the scraper result envelope from Graph API data.
 *
 * @param {object} config   scraper config from scraper-runner
 * @returns {Promise<object>}  standard scraper envelope
 */
async function _scrapeViaApi(config) {
  // In production the default module-level singleton is used (config.metaClient
  // is undefined). Tests inject a fake client via config.metaClient.
  const client = config.metaClient || metaClient;

  const assetId = config.platform && config.platform.assetId;
  const pageId = (
    (config.platform && config.platform.pageId) ||
    (config.platform && config.platform.username) ||
    ''
  ).trim();

  if (!assetId) {
    throw new Error('FACEBOOK_NOT_CONFIGURED: assetId missing from platform config');
  }
  if (!pageId) {
    throw new Error('FACEBOOK_NOT_CONFIGURED: pageId/username missing from platform config');
  }

  // ── Page profile ─────────────────────────────────────────────────────────
  const pageRes = await client.getFbPage(assetId, pageId);
  if (pageRes && pageRes.error) {
    if (pageRes.error === 'meta_token_invalid') {
      throw new Error('FACEBOOK_AUTH_REQUIRED — Meta token invalid; reconnect in Settings');
    }
    if (pageRes.error === 'meta_not_configured' || pageRes.error === 'meta_invalid_asset') {
      throw new Error('FACEBOOK_NOT_CONFIGURED');
    }
    throw new Error(`FACEBOOK_API_ERROR: ${pageRes.error}`);
  }

  // ── Page picture (avatar) ─────────────────────────────────────────────────
  // FB parity contract §avatar: GET /{pageId}/picture?redirect=false
  // Non-fatal: a missing/silhouette avatar returns null; an API error is swallowed
  // because the snapshot is still valid without an avatar.
  let avatar = null;
  if (client.getFbPagePicture) {
    const pictureRes = await client.getFbPagePicture(assetId, pageId);
    if (pictureRes && !pictureRes.error && pictureRes.url) {
      avatar = pictureRes.url;
    }
  }

  // FB-COV-1: prefer followers_count over fan_count when both present.
  let followers;
  if (typeof pageRes.followers_count === 'number') {
    followers = pageRes.followers_count;
  } else if (typeof pageRes.fan_count === 'number') {
    followers = pageRes.fan_count;
  } else {
    followers = null;
  }

  // ── Page posts ────────────────────────────────────────────────────────────
  const maxPosts = typeof config.maxPosts === 'number' && config.maxPosts > 0 ? config.maxPosts : 25;
  const postsRes = await client.getFbPosts(assetId, pageId, maxPosts);
  const postNodes = (postsRes && !postsRes.error && Array.isArray(postsRes.data))
    ? postsRes.data
    : [];

  // ── Per-post insights (views) + top comments ──────────────────────────────
  // scraper-efficiency-2: insights and comments for a post are independent Graph
  // calls, and posts are independent of one another. Fetch the two per-post calls
  // in parallel (Promise.all) and fan out across posts with a small concurrency
  // cap so total latency is ~O(N/CONCURRENCY) instead of 2 serial round-trips × N.
  // Pure speedup: no added delays/throttles; call ORDER within a post is irrelevant.
  const POST_FETCH_CONCURRENCY = 5;

  async function enrichOnePost(node) {
    // Map Graph post node → base post shape (type, fields) using client helper.
    const post = client.mapFbPost(node);

    const [insightsRes, commentsRes] = await Promise.all([
      // Views via /{postId}/insights?metric=post_impressions,post_video_views.
      client.getFbPostInsights(assetId, post.id),
      // Top comments ranked limit 5: real Graph ids <postId>_<commentId>.
      client.getFbComments(assetId, post.id, 5),
    ]);

    post.views = client.extractFbViews(insightsRes);
    // Never fail silently when Graph refuses the insights call (deprecated
    // metric name, missing read_insights grant, rate limit): views stay null
    // (honest "—"), but the scrape log must say WHY so "FB views missing"
    // reports are diagnosable from the next run's log alone.
    if (post.views == null && insightsRes && insightsRes.error) {
      const e = insightsRes.error;
      logger.warn(
        `Facebook: post ${post.id} insights error → views=null ` +
        `(code=${e.code ?? '?'} type=${e.type ?? '?'} message=${String(e.message || '').slice(0, 160)})`
      );
    }

    const topComments = [];
    if (commentsRes && !commentsRes.error && Array.isArray(commentsRes.data)) {
      for (const c of commentsRes.data.slice(0, 5)) {
        const mapped = client.mapComment(c, 'fb');
        topComments.push({
          user: mapped.user,
          text: mapped.text,
          likes: mapped.likes,
        });
      }
    }
    post.top_comments = topComments;
    return post;
  }

  // Preserve input order in the output while running up to CONCURRENCY in flight.
  const recentPosts = new Array(postNodes.length);
  for (let start = 0; start < postNodes.length; start += POST_FETCH_CONCURRENCY) {
    const batch = postNodes.slice(start, start + POST_FETCH_CONCURRENCY);
    const mapped = await Promise.all(batch.map((node) => enrichOnePost(node)));
    for (let j = 0; j < mapped.length; j += 1) recentPosts[start + j] = mapped[j];
  }

  // ── Averages ──────────────────────────────────────────────────────────────
  const postCount = recentPosts.length;
  const avgLikes = client.mean(recentPosts.map((p) => p.likes));
  const avgComments = client.mean(recentPosts.map((p) => p.comments));
  // FB-VAL-2: avg_views_recent COMPUTED from post.views — improvement over legacy 0.
  const avgViews = client.mean(recentPosts.map((p) => p.views));

  return {
    platform: 'Facebook',
    followers,
    // FB-VAL-1 / FB-PROV-1: MUST be 'graph' (rank 4). Collapses the legacy
    // 5-tier cascade — Graph is always exact, no need for 'rounded'/'exact'/'og_likes'.
    followers_source: 'graph',
    // FB-VAL-1: followers_displayed OMITTED (Graph is exact, no rounded display value).
    following: 0, // Pages rarely expose following; Graph API does not return it reliably
    total_posts: postCount,
    avg_likes_recent: avgLikes,
    avg_comments_recent: avgComments,
    avg_views_recent: avgViews,
    recent_posts_sampled: postCount,
    profile_url: `https://www.facebook.com/${pageId}`,
    // FB parity contract §avatar (facebook.md line 312): present when available.
    // null when the page has no picture or the picture endpoint is unavailable.
    avatar,
    recent_posts: recentPosts,
  };
}

// ── Legacy body ────────────────────────────────────────────────────────────────
// The entire original Playwright implementation is preserved UNCHANGED here,
// reachable only when isLegacyCollectionAllowed() is true (test harness /
// explicit developer env flag).  No production path touches this.

async function _scrapeViaLegacy(config) {
  // The Chromium browser context is required lazily — loading playwright-core
  // at module level would force that dep into all test environments.
  const { createContext } = require('../../electron/facebook-browser');

  const pageId = (config.platform?.pageId || config.platform?.username || '').trim();
  if (!pageId) {
    throw new Error('Facebook: page identifier is required — open the artist drawer and set the Facebook page username or ID.');
  }

  const userData = config.userDataPath;
  const maxPosts = resolveMaxPosts(config.maxPosts);
  const tracker = createScrapeTracker('facebook', pageId);
  logger.info(`Facebook: launching browser session for "${pageId}"`);

  let context;
  try {
    return await runWithTimeout('Facebook', async () => {
      const ctxResult = await tracker.step(
        'launch_context',
        () => createContext(pageId, userData, { headless: true }),
        { signal: config.signal }
      );
      checkAborted(config.signal);
      context = ctxResult.context;
      const { page } = ctxResult;
      const result = await _scrapeInner(context, page, pageId, maxPosts, config.signal, tracker, userData, config);
      return tracker.build(result);
    }, SCRAPE_TIMEOUT_MS);
  } finally {
    if (context) try { await context.close(); } catch (_) {}
  }
}

// \u2500\u2500 Main entry (FALLBACK RULE) \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500

async function scrape(config) {
  // Official Graph API path (primary). Config must carry assetId + pageId/username
  // (supplied by scraper-runner scraperConfig build after wiring WU-B11).
  // In tests, config.metaClient is injected directly.

  // Determine which client to check \u2014 injected fake (tests) or real singleton.
  const clientToCheck = (config && config.metaClient) ? config.metaClient : metaClient;
  const assetId = config && config.platform && config.platform.assetId;

  if (assetId && clientToCheck.isConfigured(assetId)) {
    return _scrapeViaApi(config);
  }

  // Legacy Playwright path \u2014 kept INTACT for test harness (ALLOW_LEGACY_COLLECTION=1)
  // and for production until this platform is wired to SANCTIONED_PLATFORMS.
  if (tosGuard.isLegacyCollectionAllowed()) {
    return _scrapeViaLegacy(config);
  }

  // Neither path available in production without proper wiring.
  throw new Error('FACEBOOK_NOT_CONFIGURED');
}

// \u2500\u2500 Legacy internal helpers (used only by _scrapeViaLegacy) \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500
// These are the original Playwright-based DOM-extraction helpers preserved intact.
// They are ONLY reachable via _scrapeViaLegacy, which is ONLY reachable when
// isLegacyCollectionAllowed() is true (test harness / developer env override).

// Date-label pattern as a string so it can be serialized into page.evaluate()
// and also used in Node.js context for resolvePostUrls.
const DATE_PAT_SRC = String.raw`^(\d+\s+(?:second|minute|hour|day|week|month|year)s?\s+ago|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d+(?:,\s*\d{4})?)(?:\s+at\s+\d+:\d+\s*[ap]m)?\s*[,\u00B7]\s*(?:public|friends?|private|custom|only\s+me)`;

// \u2500\u2500 Artifact-caption reject filter (Delia junk classes 2-4) \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500
// FB Pages render UI chrome ("3 Comments", event date-badge chips, a bare page-
// name label) inside the SAME `div[dir="auto"]` element type the real post
// caption lives in. When no permalink URL was ever recovered for the "post",
// that chrome gets mistaken for a caption and written to the posts table as a
// standalone non-post row. Real examples (delia-junk-keys.md):
//   comment-count: "3 Comments", "9 Comments"
//   page-name:     "Delia Marsh" (the page's own display name, alone)
//   date-badge:    "Sat, Apr 18"                    (bare weekday+date)
//                  "Sun, Oct 11 - Oct 17"            (weekday+date RANGE)
//                  "Wed, Dec 31, 2025"               (weekday+date+year)
//                  "Sat, Jul 4 at 6 PM"              (weekday+date + at-time chip)
//
// This filter is applied ONLY to posts with NO url (no recovered permalink).
// A post WITH a real permalink is a genuine post whose caption extraction
// merely grabbed the wrong div[dir="auto"] (id-711's class) \u2014 that row must
// still be captured, never dropped, even if its caption happens to match one
// of these shapes. See _fixFbCaptionOrder for the extraction-order root fix
// that keeps id-711-shaped posts from mis-capturing the page-name in the
// first place.
const FB_COMMENT_COUNT_RE = /^\d+\s+comments?$/i;

// Weekday-prefixed event date-badge chips. All observed shapes:
//   "Sat, Apr 18"                 bare weekday + month/day
//   "Wed, Dec 31, 2025"           bare weekday + month/day/year
//   "Sun, Oct 11 - Oct 17"        weekday + month/day RANGE (optional 2nd month)
//   "Sat, Jul 4 at 6 PM"          weekday + month/day + at-time chip
//   "Thu, Jul 16 at 7 PM"         weekday + month/day + at-time chip
const FB_WEEKDAY_RE = String.raw`(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*`;
const FB_MONTHDAY_RE = String.raw`(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d{1,2}(?:,\s*\d{4})?`;
const FB_EVENT_DATEBADGE_RE = new RegExp(
  String.raw`^${FB_WEEKDAY_RE},\s*${FB_MONTHDAY_RE}` +
  // optional range tail: " - Oct 17"
  String.raw`(?:\s*-\s*(?:${FB_MONTHDAY_RE}|\d{1,2}))?` +
  // optional at-time tail: " at 6 PM" / " at 7:30 PM"
  String.raw`(?:\s+at\s+\d{1,2}(?::\d{2})?\s*[ap]m)?$`,
  'i'
);

/**
 * True when `caption` is FB UI chrome (comment-count label / event date-badge
 * chip / bare page-name) rather than a real post caption. `pageName` is the
 * account's own display name as extracted from the page header this scrape
 * (extractPageStats) \u2014 cheap to thread through since it's already resolved
 * before post collection runs.
 */
function _isJunkFbCaption(caption, pageName) {
  const t = (caption || '').trim();
  if (!t) return false; // empty caption is handled elsewhere \u2014 not this filter's concern
  if (FB_COMMENT_COUNT_RE.test(t)) return true;
  if (FB_EVENT_DATEBADGE_RE.test(t)) return true;
  if (pageName && t.toLowerCase() === String(pageName).trim().toLowerCase()) return true;
  return false;
}

/**
 * Reject url-less FB posts whose caption is UI chrome, not real post content.
 * NEVER drops a post that has a real permalink `url` \u2014 a post with a
 * permalink is real even if its caption text happens to match one of these
 * shapes (id-711's class: real post, mis-captioned "Delia Marsh"). Logged via
 * the house `logger.warn` scrape-log pattern (never silent) so a spike in
 * rejections is visible in the run's log output.
 */
function _filterJunkFbPosts(posts, pageName) {
  const kept = [];
  let rejected = 0;
  for (const p of posts) {
    if (!p.url && _isJunkFbCaption(p.caption, pageName)) {
      rejected++;
      logger.warn(
        `Facebook: rejected url-less non-post artifact \u2014 caption="${(p.caption || '').slice(0, 80)}" id=${p.id || '(none)'}`
      );
      continue;
    }
    kept.push(p);
  }
  if (rejected > 0) {
    logger.info(`Facebook: filtered ${rejected} non-post artifact${rejected === 1 ? '' : 's'} (comment-count/date-badge/page-name chrome)`);
  }
  return kept;
}

// FB-14 (1.0.2 og plausibility guard): an 'exact' og:description value (real
// followers or the likes proxy) must not silently outrank the rounded DOM
// value when the two are wildly inconsistent — that is exactly the shape a
// residual FB-1/FB-2-class mis-parse takes (a swallowed-digit or 10x comma-
// decimal error), and once such a value lands at rank 4 `exact` it is
// permanently uncorrectable (every future correct scrape loses the rank
// comparison). This is a coarse sanity bound, not a precision check: FB's own
// DOM rounding can legitimately be off by a factor of ~2 at the low end of a
// bucket (e.g. "1K" covering 500-1499), so the bound is set well above normal
// rounding noise and only trips on order-of-magnitude corruption (the FB-1
// repro is ~30x off; the FB-2 repro is 10x off). Returns true when there is no
// usable rounded baseline to compare against — absence of a baseline is not
// evidence of implausibility.
const OG_PLAUSIBILITY_MAX_RATIO = 5;
function _isPlausibleAgainstRounded(candidate, roundedBaseline) {
  if (!Number.isFinite(candidate) || candidate < 0) return false;
  if (!Number.isFinite(roundedBaseline) || roundedBaseline <= 0) return true;
  const ratio = candidate / roundedBaseline;
  return ratio <= OG_PLAUSIBILITY_MAX_RATIO && ratio >= 1 / OG_PLAUSIBILITY_MAX_RATIO;
}

/**
 * FB-4/FB-14: run the og:description exact-followers upgrade and apply the
 * plausibility guard, translating the outcome into tracker.warn calls.
 * Pulled out of `_scrapeInner` as a named function (rather than left inline)
 * so it is directly unit-testable without a full Playwright page double —
 * see tests/facebook-og-followers-upgrade.test.js. Behavior is unchanged
 * from the inline version; only the shape moved.
 *
 * FB-4: fetchExactLikes already logs its own failure reason via `logger`
 * (see facebook-og.js), but a logger line never reaches the run's warning
 * history / UI. A genuine, diagnosable miss of this upgrade must not be
 * indistinguishable from a clean run (`warning_count:0`), so it is also
 * raised via `tracker.warn` — in two shapes: a hard failure (fetch resolves
 * to null, or throws) is FACEBOOK_OG_FETCH_FAILED; og resolving but exposing
 * no parseable followers/likes count at all (og_image_only, or a description
 * with no matching clause) is the softer FACEBOOK_OG_UPGRADE_UNAVAILABLE —
 * both leave the caller on the rounded DOM value and both are worth knowing
 * about in run history.
 *
 * FB-14: an 'exact' og value (real followers or the likes proxy) must not
 * silently outrank the rounded DOM value when the two are wildly
 * inconsistent — that is the FB-1/FB-2 mis-parse shape, and once such a
 * value lands at rank 4 `exact` it is permanently uncorrectable. When the
 * plausibility guard rejects a value, the upgrade is discarded (the caller
 * keeps whatever it already had — normally the rounded DOM value) and a
 * separate tracker.warn is raised so the mismatch is diagnosable.
 *
 * @param {Object} opts
 * @param {string} opts.pageId
 * @param {AbortSignal} [opts.signal]
 * @param {number} opts.parsedFollowers  rounded DOM follower value (0/falsy when none)
 * @param {{warn: Function}} opts.tracker
 * @param {Function} [opts.fetchExactLikesImpl]  injectable for tests; defaults to the real fetchExactLikes
 * @returns {Promise<{ exactFollowers: number|null, followersSource: ('exact'|'og_likes')|null, ogImage: string|null }>}
 */
async function _runOgFollowersUpgrade({ pageId, signal, parsedFollowers, tracker, fetchExactLikesImpl }) {
  const fetchFn = typeof fetchExactLikesImpl === 'function' ? fetchExactLikesImpl : fetchExactLikes;
  let ogImage = null;
  let exactFollowers = null;
  let followersSource = null;
  let ogFetchFailed = false;
  let ogPlausibilityFailed = false;
  let ogUpgradeUnavailable = false;

  try {
    const og = await fetchFn(pageId, { signal });
    // og:image is a reliable profile-picture source — capture it for the
    // avatar regardless of whether the follower/like parse succeeded (the DOM
    // header-image scan often misses on creator profiles).
    if (og && og.image) ogImage = og.image;
    // A6: prefer a REAL exact follower count from the og card; only fall
    // back to the likes proxy when no follower figure was exposed.
    if (og && Number.isFinite(og.followers) && og.followers >= 0) {
      // FB-14 plausibility guard: a rounded DOM baseline exists here by
      // construction (the caller only invokes this when parsedFollowers ||
      // parsedFollowing was truthy) — cross-check the og "exact" value
      // against it before letting it outrank everything else. A wildly
      // inconsistent value is exactly the FB-1/FB-2 mis-parse shape and
      // must not silently win the top rank.
      if (parsedFollowers > 0 && !_isPlausibleAgainstRounded(og.followers, parsedFollowers)) {
        ogPlausibilityFailed = true;
        logger.warn(`Facebook: og:description exact followers=${og.followers} implausible vs rounded DOM=${parsedFollowers} — discarding, keeping rounded value`);
      } else {
        exactFollowers = og.followers;
        followersSource = 'exact';
        logger.info(`Facebook: og:description exact followers=${og.followers}`);
      }
    } else if (og && Number.isFinite(og.likes) && og.likes >= 0) {
      if (parsedFollowers > 0 && !_isPlausibleAgainstRounded(og.likes, parsedFollowers)) {
        ogPlausibilityFailed = true;
        logger.warn(`Facebook: og:description likes proxy=${og.likes} implausible vs rounded DOM=${parsedFollowers} — discarding, keeping rounded value`);
      } else {
        exactFollowers = og.likes;
        followersSource = 'og_likes';
        logger.info(`Facebook: og:description exact likes proxy followers=${og.likes}`);
      }
    } else if (!og) {
      // A genuine, diagnosable failure of the og upgrade: fetchExactLikes
      // resolved to null (network/timeout/non-200/missing tag/malformed
      // number/abort — see its own doc comment).
      ogFetchFailed = true;
    } else {
      // og resolved (truthy) but neither a followers nor a likes count came
      // back — e.g. `og_image_only` (an image was recovered but the
      // og:description had no parseable count) or a description with no
      // matching clause at all. This is a distinct, also-silent miss of the
      // upgrade: the fetch succeeded, but the exact-followers value we came
      // for is still not available and the caller degrades to rounded. Not
      // as severe as a hard fetch failure (a real image may have been
      // recovered), so it gets its own code rather than reusing
      // FACEBOOK_OG_FETCH_FAILED.
      ogUpgradeUnavailable = true;
    }
  } catch (err) {
    // fetchExactLikes already swallows everything to null; this catch is a
    // belt-and-suspenders guard so a surprise throw can never fail the scrape.
    ogFetchFailed = true;
    logger.warn(`Facebook: og:description likes upgrade failed — ${err && err.message ? err.message : String(err)}`);
  }

  if (ogFetchFailed) {
    tracker.warn(
      'FACEBOOK_OG_FETCH_FAILED',
      'Facebook og:description exact-followers upgrade returned nothing (network/timeout/parse failure) — falling back to the rounded DOM value.',
      { step: 'facebook_og_followers' }
    );
  }
  if (ogUpgradeUnavailable) {
    tracker.warn(
      'FACEBOOK_OG_UPGRADE_UNAVAILABLE',
      'Facebook og:description was fetched but exposed no parseable followers/likes count — falling back to the rounded DOM value.',
      { step: 'facebook_og_followers' }
    );
  }
  if (ogPlausibilityFailed) {
    tracker.warn(
      'FACEBOOK_OG_PLAUSIBILITY_MISMATCH',
      'Facebook og:description exact value is wildly inconsistent with the rounded DOM value — discarded rather than risk poisoning the follower series.',
      { step: 'facebook_og_followers' }
    );
  }

  return { exactFollowers, followersSource, ogImage };
}

async function _scrapeInner(context, page, pageId, maxPosts, signal, tracker, userData, fullConfig = {}) {
  const sessionCookie = await tracker.step('verify_session', async () => {
    const allCookies = [
      ...(await context.cookies('https://www.facebook.com')),
      ...(await context.cookies('https://mbasic.facebook.com')),
    ];
    return allCookies.find(c => c.name === FB_AUTH_COOKIE && c.value);
  }, { signal });
  if (!sessionCookie) {
    throw new Error('FACEBOOK_AUTH_REQUIRED — connect Facebook in Settings');
  }
  logger.info(`Facebook: session OK (c_user: ${sessionCookie.value.slice(0, 6)}...)`);
  checkAborted(signal);

  const pageUrl = `https://www.facebook.com/${pageId}`;
  await tracker.step('load_profile', async () => {
    logger.info(`Facebook: navigating to ${pageUrl}`);
    await page.goto(pageUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await delay(4000, signal);
  }, { signal });

  const currentUrl = page.url();
  if (currentUrl.includes('/login') || currentUrl.includes('/checkpoint')) {
    throw new Error('FACEBOOK_AUTH_REQUIRED — session expired, reconnect Facebook in Settings');
  }
  logger.info(`Facebook: loaded ${currentUrl}`);

  // Remove the "unsupported browser" overlay — it is a CSS z-index cover only;
  // the full page content is already rendered in the DOM beneath it.
  await page.evaluate(() => {
    const interstitial = document.querySelector('[id*="unsupported"], [id*="interstitial"]');
    if (interstitial) interstitial.remove();
  });
  await delay(500, signal);

  const { followers, following, pageName, avatar } = await tracker.step(
    'extract_profile_stats',
    () => extractPageStats(page),
    {
      critical: false,
      fallbackValue: { followers: 0, following: 0, pageName: '', avatar: '' },
      signal,
      warningCode: 'FACEBOOK_PROFILE_STATS_FAILED',
    }
  );
  // extractPageStats catches its own parse errors and returns zeros. That
  // makes the scrape look successful while the follower card quietly reads
  // "0 followers" — surface it explicitly so the UI can show the warning.
  const parsedFollowers = parseMetric(followers);
  const parsedFollowing = parseMetric(following);
  if (!parsedFollowers && !parsedFollowing && !pageName) {
    tracker.warn(
      'FACEBOOK_STATS_ZERO',
      `Could not extract follower/following counts for "${pageId}" — Facebook markup may have shifted.`,
      { page_id: pageId }
    );
  }
  logger.info(`Facebook: "${pageName}" | followers: ${followers} | following: ${following}`);
  checkAborted(signal);

  // Bug 6.5: prefer an exact source over the rounded DOM `parsedFollowers`.
  //
  // Order of precedence (the dashboard surfaces this via followers_source):
  //   1. 'graph'    — a Page Access Token configured + Graph API succeeds
  //   2. 'manual'   — the user typed an exact integer into Settings for this page
  //   3a.'exact'    — EXACT follower count parsed from the public page's
  //                   og:description ("13,910 followers" / "13,910 people
  //                   follow this"). This is the TRUE follower integer (the
  //                   value FB rounds to "13K" in the DOM), so it ranks with
  //                   graph/manual as an exact source. A6 (3.5).
  //   3b.'og_likes' — exact LIKE count parsed from the og:description when no
  //                   follower figure is present (a follower PROXY; likes ≈
  //                   followers but not identical; see facebook-og.js). Zero-
  //                   setup automated upgrade over "13K".
  //   4. 'rounded'  — the DOM aria-label scrape (`13K followers` → 13_000)
  //   5. 'unknown'  — even the DOM scrape returned empty
  //
  // The token / manual map travel through scraper-runner via `fullConfig`.
  // A missing token + missing manual entry is the common case — we don't
  // warn, the DOM result is still valid (just rounded). What we DO warn on
  // is a configured token that errors at the API layer: that's a config
  // problem the user can fix.
  //
  // 3.2.0: the initial `followersSource` only commits to 'rounded' when a
  // follower number was actually parsed. Previously the truthy `pageName`
  // alone was enough to claim 'rounded' even on a 0/0 page (Gemini A.6).
  let followersSource = parsedFollowers || parsedFollowing
    ? 'rounded'
    : 'unknown';
  let exactFollowers = null;
  const fbToken = (fullConfig.facebookAccessToken || '').trim();
  const manualMap = fullConfig.facebookManualFollowers || {};
  // 3.2.0: the manual override map is keyed by whatever the user typed into
  // the Settings UI — which may be the page handle (e.g. "eliasthornemusic")
  // OR the numeric page ID, while the scraper resolves `pageId` from either
  // `platform.pageId` or `platform.username` depending on the artist config.
  // Try every plausible identifier so an override saved against the handle
  // still applies when the scraper config carries the numeric ID, and vice
  // versa (Gemini A.4).
  const manualCandidates = new Set();
  if (pageId) manualCandidates.add(pageId);
  const platformUsername = (fullConfig.platform?.username || '').trim();
  const platformPageId = (fullConfig.platform?.pageId || '').trim();
  if (platformUsername) manualCandidates.add(platformUsername);
  if (platformPageId) manualCandidates.add(platformPageId);
  // Case-insensitive fallback: scan all keys, see if any normalize-equal.
  let manualValue;
  for (const key of manualCandidates) {
    if (Number.isInteger(manualMap[key]) && manualMap[key] >= 0) {
      manualValue = manualMap[key];
      break;
    }
  }
  if (manualValue == null) {
    const lcCandidates = [...manualCandidates].map((c) => c.toLowerCase());
    for (const key of Object.keys(manualMap)) {
      if (lcCandidates.includes(key.toLowerCase()) && Number.isInteger(manualMap[key]) && manualMap[key] >= 0) {
        manualValue = manualMap[key];
        break;
      }
    }
  }

  let graphError = null;
  if (fbToken) {
    // Run Graph API outside tracker.step so we have direct access to the
    // error object — the previous wrapper swallowed it with critical:false
    // and the UI never learned the user's token was misconfigured
    // (Gemini A.3). We still log via tracker.warn so it shows up in the
    // run history, but we *also* keep the error string for the result so
    // the dashboard can surface a "Graph token invalid" pill.
    try {
      const graph = await fetchPageFollowers(pageId, fbToken);
      if (graph && Number.isFinite(graph.followers)) {
        exactFollowers = graph.followers;
        followersSource = 'graph';
        logger.info(`Facebook: graph API exact followers=${graph.followers}`);
      }
    } catch (err) {
      graphError = err && err.message ? err.message : String(err);
      tracker.warn(
        'FACEBOOK_GRAPH_API_FAILED',
        `Graph API rejected the request: ${graphError}. Check the Page Access Token in Settings.`,
        { step: 'facebook_graph_followers' }
      );
      logger.warn(`Facebook: graph API failed — ${graphError}`);
    }
  }

  if (exactFollowers == null && Number.isInteger(manualValue) && manualValue >= 0) {
    exactFollowers = manualValue;
    followersSource = 'manual';
    logger.info(`Facebook: manual override followers=${manualValue}`);
  }

  // 3.5 (Stage 3b): og:description exact-likes upgrade. Only attempt when we
  // still don't have an exact value (no graph, no manual) — graph/manual are
  // the true follower count and outrank this likes proxy. Best-effort: a null
  // result (any failure / abort / missing tag) leaves us on the rounded DOM
  // value. We do NOT run this when the DOM scrape found nothing at all
  // (`unknown`) — an og proxy without a page to anchor it adds no trust, and
  // the all-empty guard below should fail the scrape instead.
  let ogImage = null;
  if (exactFollowers == null && (parsedFollowers || parsedFollowing)) {
    const ogResult = await _runOgFollowersUpgrade({
      pageId,
      signal,
      parsedFollowers,
      tracker,
    });
    ogImage = ogResult.ogImage;
    if (ogResult.exactFollowers != null) {
      exactFollowers = ogResult.exactFollowers;
      followersSource = ogResult.followersSource;
    }
  }

  // When source is rounded, surface the original displayed integer so the
  // dashboard can mark the card and show the un-rounded label string.
  const finalFollowers = exactFollowers != null ? exactFollowers : (parsedFollowers || 0);
  const followersDisplayed = followersSource === 'rounded' ? finalFollowers : null;

  // Anchor relative-date resolution ("3 days ago") to the scrape's OWN start
  // time rather than `new Date()` at whatever moment each post happens to be
  // parsed. A single scrape can take minutes (scrolling/collection/URL
  // resolution); anchoring per-call would let the same scrape resolve
  // straddling posts to different calendar days. tracker.startedAt is a
  // single ISO timestamp captured once, at the top of this scrape.
  const scrapeReferenceDate = new Date(tracker.startedAt);

  const collectedPosts = await tracker.step(
    'collect_posts',
    () => collectPosts(page, maxPosts, signal, pageId, scrapeReferenceDate, pageName),
    {
      critical: false,
      fallbackValue: [],
      signal,
      warningCode: 'FACEBOOK_POST_COLLECTION_FAILED',
    }
  );
  logger.info(`Facebook: collected ${collectedPosts.length} raw posts`);

  await tracker.step(
    'resolve_post_urls',
    () => resolvePostUrls(page, collectedPosts, pageId, signal, userData),
    {
      critical: false,
      fallbackValue: undefined,
      signal,
      warningCode: 'FACEBOOK_URL_RESOLUTION_FAILED',
    }
  );

  // Reject url-less FB "posts" that are actually UI chrome (comment-count
  // labels, event date-badge chips, a bare page-name label) mistakenly
  // captured as a caption. Runs AFTER resolvePostUrls so `url` is final — a
  // post that acquired a real permalink is never dropped, even if its caption
  // still matches one of these shapes (id-711's class).
  const junkFilteredPosts = _filterJunkFbPosts(collectedPosts, pageName);

  let posts = await tracker.step(
    'finalize_posts',
    () => finalizeRecentPosts(junkFilteredPosts, { maxPosts, referenceDate: scrapeReferenceDate }),
    { signal }
  );
  logger.info(`Facebook: finalized ${posts.length}/${maxPosts} posts`);

  // Bug 6.5 part 2: when a Page Access Token is configured, overlay exact
  // engagement (likes/comments/shares/views) from Graph onto the
  // DOM-scraped posts. The DOM aria-label values are rounded — overlaying
  // happens by matching the pfbid segment of the post URL.
  if (fbToken && posts.length > 0) {
    try {
      const graphPosts = await tracker.step(
        'facebook_graph_posts_overlay',
        () => fetchPagePosts(pageId, fbToken, Math.min(maxPosts, 50)),
        {
          critical: false,
          fallbackValue: [],
          signal,
          warningCode: 'FACEBOOK_GRAPH_POSTS_FAILED',
        }
      );
      if (Array.isArray(graphPosts) && graphPosts.length > 0) {
        posts = _overlayGraphMetrics(posts, graphPosts);
        logger.info(`Facebook: overlaid exact engagement on ${graphPosts.length} graph posts`);
      }
    } catch (err) {
      logger.warn(`Facebook: graph post overlay failed — ${err.message}`);
    }
  }

  // V5 view counts: fill video/reel posts that still have no view figure from
  // the public desktop Videos tab (exact play_count — see overlayVideoViews
  // header comment for the evidence and provenance semantics). Runs AFTER the
  // Graph overlay so an exact insights figure is never clobbered. Non-fatal.
  await tracker.step(
    'overlay_video_views',
    () => overlayVideoViews(posts, pageId, signal, userData),
    {
      critical: false,
      fallbackValue: undefined,
      signal,
      warningCode: 'FACEBOOK_VIDEO_VIEWS_FAILED',
    }
  );

  // Truthful-failure guard: if every signal came back empty — no followers, no
  // following, no page name, and no posts — we did not actually scrape Facebook
  // successfully. Returning a zero-everything result was masking DOM-selector
  // regressions as "success" and leaving the dashboard card stuck at 0.
  if (!parsedFollowers && !parsedFollowing && !pageName && posts.length === 0) {
    throw new Error(
      `FACEBOOK_NO_DATA — no profile stats or posts extracted for "${pageId}". ` +
      `The page may be unavailable, the session may have expired, or Facebook's ` +
      `markup may have shifted. Reconnect Facebook in Settings or try again.`
    );
  }

  if (posts.length === 0) {
    tracker.warn('FACEBOOK_NO_POSTS_DISCOVERED', 'Profile loaded but no posts were extracted');
  } else if (posts.length < maxPosts) {
    tracker.warn(
      'FACEBOOK_PARTIAL_POST_COLLECTION',
      `Collected ${posts.length} of ${maxPosts} requested posts`,
      { requested_posts: maxPosts, collected_posts: posts.length }
    );
  }

  const postCount = posts.length;
  let avgLikes = 0, avgComments = 0, avgViews = 0;
  if (postCount > 0) {
    avgLikes = posts.reduce((s, p) => s + p.likes, 0) / postCount;
    avgComments = posts.reduce((s, p) => s + p.comments, 0) / postCount;
    // HARD-026: compute avg_views_recent from the DOM-scraped post views instead
    // of hardcoding 0. Only posts that actually carry a finite view count count
    // toward the average (null/absent views are excluded, never treated as 0).
    const viewVals = posts
      .map((p) => p.views)
      .filter((v) => typeof v === 'number' && Number.isFinite(v));
    if (viewVals.length > 0) {
      avgViews = viewVals.reduce((s, v) => s + v, 0) / viewVals.length;
    }
  }

  return {
    platform: 'Facebook',
    followers: finalFollowers,
    followers_source: followersSource,
    ...(followersDisplayed != null ? { followers_displayed: followersDisplayed } : {}),
    ...(graphError ? { followers_graph_error: graphError } : {}),
    following: parsedFollowing,
    total_posts: postCount,
    avg_likes_recent: avgLikes,
    avg_comments_recent: avgComments,
    avg_views_recent: avgViews,
    recent_posts_sampled: postCount,
    profile_url: `https://www.facebook.com/${pageId}`,
    recent_posts: posts,
    // Prefer the DOM header avatar; fall back to the reliable og:image when the
    // lazy-loaded DOM scan missed it (common on FB creator profiles).
    ...((avatar || ogImage) ? { avatar: avatar || ogImage } : {}),
  };
}

// ─── Page stats ───────────────────────────────────────────────────────────────

async function extractPageStats(page) {
  try {
    return await page.evaluate(() => {
      let followers = '';
      let following = '';
      let pageName = '';
      let avatar = '';

      // Page name: first h1 or h2 that isn't the interstitial header
      const headings = document.querySelectorAll('h1, h2');
      for (const h of headings) {
        const t = h.textContent.trim();
        if (t && t.length > 1 && t.length < 100 && !t.toLowerCase().includes('unsupported')) {
          pageName = t;
          break;
        }
      }

      // Page profile image: the real profile photo is served from the
      // scontent*.fbcdn.net CDN. Collect candidate <img>s, REJECTING Facebook's
      // static UI assets (static.*.fbcdn.net / rsrc.php sprites — the generic
      // logo, never a profile pic) and wide cover/hero photos (aspect guard,
      // when dimensions are known — lazy images report 0 and are kept). Prefer a
      // real scontent image (the header profile photo is the first one); fall
      // back to any other content image. None qualifying → no avatar (the row
      // shows the platform glyph rather than a junk logo).
      const imgs = Array.from(document.querySelectorAll('img'));
      const candidates = [];
      for (const im of imgs) {
        const src = im.currentSrc || im.src || '';
        if (!/^https?:\/\//i.test(src)) continue;
        if (/\/rsrc\.php\//i.test(src)) continue;
        if (/^https?:\/\/static\.[^/]*\.fbcdn\.net/i.test(src)) continue;
        const w = im.naturalWidth || im.width || 0;
        const h = im.naturalHeight || im.height || 0;
        if (w && h && Math.max(w, h) / Math.min(w, h) > 1.6) continue; // skip wide covers
        if (w && (w > 600 || h > 600)) continue; // skip large hero images
        candidates.push({ src, isContent: /scontent[^/]*\.fbcdn\.net/i.test(src) });
      }
      const chosen = candidates.find((c) => c.isContent) || candidates[0];
      if (chosen) avatar = chosen.src;

      // FB Lite Web: follower/following counts are in aria-labels
      // Patterns: "13K followers", "24 following"
      const allAriaLabels = Array.from(document.querySelectorAll('[aria-label]'))
        .map(el => el.getAttribute('aria-label') || '');

      for (const label of allAriaLabels) {
        if (!followers) {
          const m = label.match(/^([\d,.]+[KMBkmb]?)\s+followers?$/i);
          if (m) followers = m[1];
        }
        if (!following) {
          const m = label.match(/^([\d,.]+[KMBkmb]?)\s+following$/i);
          if (m) following = m[1];
        }
        if (followers && following) break;
      }

      return { followers, following, pageName, avatar };
    });
  } catch (err) {
    logger.warn(`Facebook: extractPageStats error: ${err.message}`);
    return { followers: 0, following: 0, pageName: '', avatar: '' };
  }
}

// ─── Post collection ──────────────────────────────────────────────────────────

const FACEBOOK_MAX_ITERATIONS = 100;

async function collectPosts(page, maxPosts, signal, pageId, referenceDate, pageName) {
  const posts = [];
  const seenIds = new Set();
  let scrollAttempts = 0;
  const maxScrollAttempts = Math.min(Math.max(Math.ceil(maxPosts / 2) + 8, 20), FACEBOOK_MAX_ITERATIONS);
  let noNewStreak = 0;
  let partialFailure = null;

  while (posts.length < maxPosts && scrollAttempts < maxScrollAttempts) {
    checkAborted(signal);
    let extracted;
    try {
      extracted = await extractPostsFromPage(page, pageId, referenceDate, pageName);
    } catch (error) {
      if (error && error.code === 'CANCELLED') throw error;
      partialFailure = error;
      logger.warn(`Facebook: post extraction failed after ${posts.length} collected posts — ${error.message}`);
      if (posts.length === 0) throw error;
      break;
    }
    let newThisRound = 0;

    for (const post of extracted) {
      if (!seenIds.has(post.id)) {
        seenIds.add(post.id);
        posts.push(post);
        newThisRound++;
        logger.info(
          `Facebook: post ${posts.length}: ` +
          `likes=${post.likes} comments=${post.comments} shares=${post.shares} ` +
          `date="${post.date}"`
        );
        if (posts.length >= maxPosts) break;
      }
    }

    if (posts.length >= maxPosts) break;

    if (newThisRound === 0) {
      noNewStreak++;
      if (noNewStreak >= 4) {
        logger.info(`Facebook: no new posts after ${noNewStreak} scrolls — stopping`);
        break;
      }
    } else {
      noNewStreak = 0;
    }

    // Trigger Facebook's infinite-scroll loader by scrolling the "Loading more…"
    // sentinel into view. window.scrollTo() does not fire the IntersectionObserver
    // that Facebook's loader is bound to in headless Chromium — scrollIntoView does.
    try {
      const beforeDomPostCount = await page.evaluate((datePatSrc) => {
        const datePat = new RegExp(datePatSrc, 'i');
        return Array.from(document.querySelectorAll('[aria-label]'))
          .filter(el => datePat.test((el.getAttribute('aria-label') || '').trim()))
          .length;
      }, DATE_PAT_SRC);
      const sentinelFound = await page.evaluate(() => {
        const sentinel = Array.from(document.querySelectorAll('*')).find(
          el => el.children.length === 0 && /loading more/i.test(el.textContent.trim())
        );
        if (sentinel) {
          sentinel.scrollIntoView({ behavior: 'instant', block: 'end' });
          return true;
        }
        // Fallback: plain scroll to bottom
        window.scrollTo(0, document.body.scrollHeight);
        return false;
      });
      const waitMs = sentinelFound ? 3000 : 2000;
      const hardCap = delay(waitMs, signal);
      hardCap.catch(() => {});
      await Promise.race([
        page.waitForFunction(
          ({ datePatSrc, previousCount }) => {
            const datePat = new RegExp(datePatSrc, 'i');
            return Array.from(document.querySelectorAll('[aria-label]'))
              .filter(el => datePat.test((el.getAttribute('aria-label') || '').trim()))
              .length > previousCount;
          },
          { datePatSrc: DATE_PAT_SRC, previousCount: beforeDomPostCount },
          { timeout: waitMs }
        ).catch(() => null),
        hardCap,
      ]);
      if (!sentinelFound) {
        // Extra mouse wheel nudge when sentinel isn't present
        await page.mouse.wheel(0, 2000);
        await delay(750, signal);
      }
    } catch (error) {
      if (error && error.code === 'CANCELLED') throw error;
      partialFailure = error;
      logger.warn(`Facebook: scroll failed after ${posts.length} collected posts — ${error.message}`);
      if (posts.length === 0) throw error;
      break;
    }

    scrollAttempts++;
    logger.info(`Facebook: scroll ${scrollAttempts}/${maxScrollAttempts} — ${posts.length}/${maxPosts} posts`);
  }

  if (partialFailure && posts.length > 0) {
    logger.warn(`Facebook: returning ${posts.length} posts after partial collection failure`);
  }

  return posts;
}

async function extractPostsFromPage(page, pageId, referenceDate, pageName) {
  const rawPosts = await page.evaluate(([datePat_src, pid, pgName]) => {
    // FB Lite Web aria-label patterns per post (DOM order):
    //   Date:       "3 days ago, Public"  |  "Apr 2, Public"
    //   Reactions:  "432 reacted. Tap to see comments and reactions"
    //   Comments:   "󰍹 23comments"   (icon prefix — variable unicode)
    //   Shares:     "󰍺 9share"
    // Post captions live in div[dir="auto"] elements AFTER the date element.

    // Handles: "3 days ago, Public" | "Apr 2, Public" | "April 2 at 3:00 PM, Public"
    //          "Apr 2, 2024 at 3:00 PM · Public" (· = U+00B7, used in some FB Lite variants)
    const datePat = new RegExp(datePat_src, 'i');

    // Extract a view/play figure from a piece of text, supporting the wordings
    // FB uses across surfaces (classic Pages, creator profiles, Reels):
    //   "12K views" / "1,234 views"   "12K plays" / "1,234 plays"
    //   "Viewed 1,234 times"          "· 12K views" (icon/separator prefix)
    // Returns the raw figure string ("12K", "1,234") or '' when none is found.
    // Photos and text posts legitimately carry no such phrase — those return ''
    // so we never fabricate a view count for them.
    function matchViewPhrase(text) {
      if (!text) return '';
      // "Viewed N times" — number comes BEFORE the trailing keyword.
      const viewedTimes = text.match(/viewed\s+([\d][\d,.]*\s*[KMBkmb]?)\s+times?/i);
      if (viewedTimes) return viewedTimes[1].trim();
      // "N views" / "N plays" — number comes BEFORE the keyword.
      const trailing = text.match(/([\d][\d,.]*\s*[KMBkmb]?)\s*(?:views?|plays?)\b/i);
      if (trailing) return trailing[1].trim();
      return '';
    }

    const ariaEls = Array.from(document.querySelectorAll('[aria-label]'));
    const posts = [];
    let cur = null;

    for (const el of ariaEls) {
      const label = (el.getAttribute('aria-label') || '').trim();
      if (!label) continue;

      if (datePat.test(label)) {
        // HARD-001: seed metrics to null, not 0. A field that never matches an
        // aria-label below must stay absent — 0 is a real, distinct value (a
        // post that genuinely got zero reactions) and must not be confused
        // with "this scraper never found a label for this metric."
        cur = { dateLabel: label, dateEl: el, likes: null, comments: null, shares: null, views: null, url: '', postId: '', cover: '' };
        posts.push(cur);
        continue;
      }

      if (!cur) continue;

      // Reactions: "432 reacted. Tap to see comments and reactions"
      if (/^\d[\d,]*\s+reacted/i.test(label)) {
        const m = label.match(/^(\d[\d,]*)/);
        if (m) cur.likes = parseInt(m[1].replace(/,/g, ''), 10);
        continue;
      }

      // Strip non-ASCII prefix characters (icon bytes before metric text)
      const stripped = label.replace(/[^\x20-\x7E]/g, '').trim();

      // Comments: "23comments" after stripping
      if (/^\d+\s*comments?/i.test(stripped)) {
        const m = stripped.match(/^(\d+)/);
        if (m) cur.comments = parseInt(m[1], 10);
        continue;
      }

      // Shares: "9share" or "3 shares"
      if (/^\d+\s*shares?/i.test(stripped)) {
        const m = stripped.match(/^(\d+)/);
        if (m) cur.shares = parseInt(m[1], 10);
        continue;
      }

      // Views: "1,234 views" or "12K views". Accept the figure when "views"
      // appears anywhere in the label, not only at the start — FB Lite
      // sometimes prefixes the count with an icon or a separator
      // ("· 12K views", "Reel · 1,234 views").
      //
      // Creator PROFILES (professional/creator mode, not classic Pages) render
      // video metrics with extra phrasings the older `\bviews?\b` matcher
      // missed entirely: "12K plays", "Viewed 1,234 times". Accept all three
      // wordings. We still require a numeric figure adjacent to the keyword so
      // a stray "views" word in surrounding chrome can't set a bogus count.
      if (cur.views == null) {
        const v = matchViewPhrase(stripped);
        if (v) { cur.views = v; continue; }
      }
    }

    const allDirAuto = Array.from(document.querySelectorAll('div[dir="auto"]'));

    for (let i = 0; i < posts.length; i++) {
      const post = posts[i];
      const dateEl = post.dateEl;
      const nextDateEl = posts[i + 1]?.dateEl || null;

      // Walk up to find the post container (smallest ancestor that contains
      // a reaction label but only one date label — isolates a single post)
      let container = dateEl.parentElement;
      for (let j = 0; j < 20 && container && container.tagName !== 'BODY'; j++) {
        const innerLabels = Array.from(container.querySelectorAll('[aria-label]'))
          .map(el => el.getAttribute('aria-label') || '');
        const hasReaction = innerLabels.some(l => /reacted/i.test(l));
        const dateCount = innerLabels.filter(l => datePat.test(l)).length;
        if (hasReaction && dateCount <= 1) break;
        container = container.parentElement;
      }
      if (!container) container = dateEl;

      // Post URL & ID — first try anchor hrefs within the container
      const links = container.querySelectorAll('a[href]');
      for (const a of links) {
        const href = a.getAttribute('href') || '';
        const idMatch =
          href.match(/\/posts\/(\d+|pfbid[A-Za-z0-9]+)/) ||
          href.match(/story_fbid=(\d+|pfbid[A-Za-z0-9]+)/) ||
          href.match(/[?&]fbid=(\d+)/) ||
          href.match(/\/videos\/(\d+)/) ||
          href.match(/\/photos\/(\d+)/);
        if (idMatch) {
          post.postId = idMatch[1];
          post.url = href.startsWith('http') ? href : `https://www.facebook.com${href}`;
          break;
        }
      }

      // Caption — find div[dir="auto"] elements that are:
      //   1. AFTER the date element in DOM order
      //   2. BEFORE the next post's date element
      //   3. Inside the current post's container
      //
      // ORDER FIX (Delia junk class NP-page-name, id-711): the page's own
      // display name renders in its own div[dir="auto"] inside the post
      // container (e.g. a byline "Delia Marsh" ABOVE the real caption). The
      // old loop took the FIRST candidate that passed the length/numeric/date
      // guards and broke immediately — if the page-name div came first in DOM
      // order, the real caption right after it was never even considered. Fix:
      // don't accept a candidate that exactly equals the page's own name;
      // keep scanning for a real caption, and only fall back to the page-name
      // text if truly nothing else qualified (so a post whose ONLY div[dir]
      // text is the page name — no real caption exists — still gets SOME
      // caption rather than none, preserving prior behavior for that case).
      let pageNameFallback = null;
      for (const el of allDirAuto) {
        if (!(dateEl.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING)) continue;
        if (nextDateEl && !(el.compareDocumentPosition(nextDateEl) & Node.DOCUMENT_POSITION_FOLLOWING)) continue;
        if (!container.contains(el)) continue;

        const t = el.textContent.trim();
        if (t.length < 10) continue;
        if (/^\d+$/.test(t)) continue;
        if (datePat.test(t)) continue;

        // Strip non-printable chars then check if it's an icon-decorated date line
        // e.g. "‎Apr 2‎󲄭‎󳆖‎" → printable "Apr 2"
        //      "‎3d‎󲄭󳈒CG5󲄭FLY󲄭‎󳆖‎" → printable "3dCG5FLY" (date + tagged handles)
        const printable = t.replace(/[^\x20-\x7E]/g, '').trim();
        if (/^(\d+[dhmsw]|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\w*\.?\s+\d+(?:,\s*\d{4})?)$/i.test(printable)) continue;
        const printableWords = printable.split(/\s+/).filter(w => /[a-z]/i.test(w));
        if (/^(\d+[dhmsw]|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec))/i.test(printable) && printableWords.length < 2) continue;

        if (pgName && t.toLowerCase() === String(pgName).trim().toLowerCase()) {
          // Candidate IS the bare page name — hold it as a last-resort
          // fallback but keep scanning for a real caption after it.
          if (!pageNameFallback) pageNameFallback = t;
          continue;
        }

        post.caption = t.substring(0, 500);
        break;
      }
      if (!post.caption && pageNameFallback) post.caption = pageNameFallback.substring(0, 500);

      // Views fallback: most FB video posts render the view count as plain
      // span text ("12K views", "1,234 views") rather than an aria-label, so
      // the aria-only scan above misses them and the post lands at 0 views.
      // Scan the post container's text nodes for a "N views" phrase when we
      // still have no view count. Bounded to the container so we don't borrow
      // another post's number.
      if (post.views == null) {
        const spans = container.querySelectorAll('span, div[dir="auto"], a');
        for (const s of spans) {
          // Skip nodes that wrap other elements — we want a leaf-ish label,
          // not a paragraph that merely contains the word "views".
          if (s.children.length > 2) continue;
          // Bound to THIS post the same way the caption loop does: a
          // reaction-less post can make `container` balloon to an ancestor that
          // spans sibling posts, so without these document-position guards we
          // could borrow the next post's "N views". Accept only spans that sit
          // after this post's date and before the next post's date.
          if (!(dateEl.compareDocumentPosition(s) & Node.DOCUMENT_POSITION_FOLLOWING)) continue;
          if (nextDateEl && !(s.compareDocumentPosition(nextDateEl) & Node.DOCUMENT_POSITION_FOLLOWING)) continue;
          const st = (s.textContent || '').trim();
          if (st.length > 40) continue;
          // Reuse the shared phrase matcher (views / plays / "Viewed N times")
          // so creator-profile video posts that only render their count as
          // plain span text are picked up. matchViewPhrase requires a numeric
          // figure adjacent to the keyword, so a label that merely contains
          // "views" with no number won't set a bogus count.
          const vm = matchViewPhrase(st);
          if (vm) { post.views = vm; break; }
        }
      }

      // Cover / thumbnail — the post's attachment image. Bound it to THIS post
      // the same way the caption/views scans are: after this post's date and
      // before the next post's date, inside the container. Skip tiny images
      // (profile photos / reaction icons) and obvious avatar/profile URLs so we
      // don't pick a neighbor's chrome instead of the real post image.
      if (!post.cover) {
        const imgs = container.querySelectorAll('img');
        for (const img of imgs) {
          if (!(dateEl.compareDocumentPosition(img) & Node.DOCUMENT_POSITION_FOLLOWING)) continue;
          if (nextDateEl && !(img.compareDocumentPosition(nextDateEl) & Node.DOCUMENT_POSITION_FOLLOWING)) continue;
          const src = img.currentSrc || img.src || '';
          if (!src || !/^https?:/i.test(src)) continue;
          if (/profile|avatar/i.test(src)) continue;
          const w = img.naturalWidth || img.width || 0;
          const h = img.naturalHeight || img.height || 0;
          if ((w && w < 60) || (h && h < 60)) continue;
          post.cover = src;
          break;
        }
      }

      if (!post.postId) {
        const fallbackParts = [
          post.dateLabel,
          post.likes,
          post.comments,
          post.caption || '',
        ];
        post.postId = `fb_${fallbackParts.join('_').replace(/[^a-z0-9]+/gi, '_').toLowerCase().substring(0, 120)}`;
      }
    }

    // ── Video tracking URL + view-count extraction ───────────────────────────
    // FB embeds data-video-tracking JSON on video post elements containing
    // top_level_post_id, video_id, and page_id.  Match each video tracking
    // element to a post by DOM order (the vtEl must appear AFTER this post's
    // date element and BEFORE the next post's date element).
    //
    // For creator PROFILES (professional/creator mode, not classic Pages) the
    // feed frequently omits a visible "N views" label on video posts, but the
    // video-tracking JSON often still carries a play/view count under one of
    // several keys. We harvest it here (best-effort) so those posts stop
    // landing at 0 views. We only ASSIGN it when the post still has no view
    // count from the aria/span scans above, and only for the post the vtEl is
    // bounded to — so we never borrow an adjacent post's number.
    const vtEls = Array.from(document.querySelectorAll('[data-video-tracking]'));
    if (vtEls.length > 0) {
      const FOLLOWING = Node.DOCUMENT_POSITION_FOLLOWING;
      const PRECEDING = Node.DOCUMENT_POSITION_PRECEDING;

      // Pull the first finite, non-negative integer found under any of the
      // known view/play count keys in the tracking JSON. Returns null when the
      // JSON carries no recognisable count (e.g. it only had ids).
      const readVtViews = (d) => {
        if (!d || typeof d !== 'object') return null;
        const candidates = [
          d.play_count, d.playCount, d.view_count, d.viewCount,
          d.video_view_count, d.total_view_count, d.views, d.plays,
          d.playback_count,
        ];
        for (const c of candidates) {
          const n = typeof c === 'string' ? Number(c.replace(/,/g, '')) : c;
          if (Number.isFinite(n) && n >= 0) return Math.round(n);
        }
        return null;
      };

      for (let i = 0; i < posts.length; i++) {
        const dateEl = posts[i].dateEl;
        const nextDateEl = posts[i + 1] ? posts[i + 1].dateEl : null;

        for (const vtEl of vtEls) {
          const afterDate  = (dateEl.compareDocumentPosition(vtEl) & FOLLOWING) !== 0;
          const beforeNext = !nextDateEl || (nextDateEl.compareDocumentPosition(vtEl) & PRECEDING) !== 0;
          if (!afterDate || !beforeNext) continue;

          try {
            const d = JSON.parse(vtEl.getAttribute('data-video-tracking'));
            const vid   = String(d.video_id || '');
            const topId = String(d.top_level_post_id || '');
            const pgId  = String(d.page_id || d.content_owner_id_new || '');

            // URL backfill only when the anchor scan didn't already find one.
            if (!posts[i].url) {
              if (vid) {
                // video_id may differ from top_level_post_id for embedded clips
                posts[i].url = `https://www.facebook.com/${pid}/videos/${vid}`;
                if (topId) posts[i].postId = topId;
              } else if (topId && pgId) {
                posts[i].url = `https://www.facebook.com/permalink.php?story_fbid=${topId}&id=${pgId}`;
                posts[i].postId = topId;
              }
            }

            // View backfill — only when the aria/span scans found nothing, so a
            // visible "N views" label always wins over the tracking-JSON guess.
            if (posts[i].views == null) {
              const vtViews = readVtViews(d);
              if (vtViews != null) posts[i].views = vtViews;
            }
          } catch (_) {}
          break; // stop scanning vtEls for this post
        }
      }
    }

    return posts.map(p => ({
      id: p.postId,
      caption: p.caption || '',
      date: p.dateLabel,
      _rawDateLabel: p.dateLabel,
      likes: p.likes,
      comments: p.comments,
      shares: p.shares,
      views: p.views,
      url: p.url,
      cover: p.cover || '',
    }));
  }, [DATE_PAT_SRC, pageId, pageName || '']);

  const seenFallbackIds = new Set();
  return rawPosts.map(p => {
    // Anchor relative-date resolution ("3 days ago") to the scrape's own start
    // time (referenceDate), not to `new Date()` at parse time. Two scrapes of
    // the same post that straddle local midnight would otherwise resolve to
    // two different calendar days, defeating the FB content-dedup signature
    // (fb-post-dedup.js) which embeds the resolved day. `parseDateToISO`
    // itself falls back to `new Date()` when referenceDate is absent, so
    // passing `undefined` here preserves prior behavior for any caller that
    // doesn't have a scrape context yet.
    const isoDate = parseDateToISO(p.date, referenceDate ? { referenceDate } : undefined);
    // Fallback IDs (fb_*) are built inside page.evaluate() from the relative date
    // label ("3 days ago, Public") which changes every scrape. U9 (2026-10-12):
    // the old rebase hashed the RESOLVED day, which still drifts between sweeps
    // ("3d" on Oct 4 vs "6d" on Oct 7 can land on different days), so the same
    // post got a new id each sweep. Rebase to caption core + media identity
    // instead — see _stableFbFallbackIdFor / fb-post-dedup.stableFbFallbackId.
    // A post with NO id at all (the old _deriveFbPostId path, a 16-hex hash of
    // the raw relative label — unstable by construction) now takes the same
    // fb_ stable id; it was never stable, so no stored id is worth keeping.
    let id = p.id || '';
    const idInfo = {};
    if (!id || id.startsWith('fb_')) {
      id = _stableFbFallbackIdFor(p, isoDate, seenFallbackIds, idInfo);
    }
    // HARD-018: a parsed numeric view count wins; otherwise keep null (never a
    // fabricated 0 for a view count the DOM never surfaced). parseMetric of a
    // string may itself return null, which we preserve.
    let views;
    if (typeof p.views === 'string') {
      views = parseMetric(p.views);
    } else if (typeof p.views === 'number' && Number.isFinite(p.views)) {
      views = p.views;
    } else {
      views = null;
    }
    // HARD-027: the legacy DOM path never assigned a type, so /videos/ posts
    // fell into the 'Posts' bucket instead of 'Videos'. Infer it from the
    // resolved permalink: /reel/ → reel, /videos/ → video, else post.
    const url = p.url || '';
    let type;
    if (/\/reel(s)?\//i.test(url)) {
      type = 'reel';
    } else if (/\/videos?\//i.test(url)) {
      type = 'video';
    } else {
      type = 'post';
    }
    return {
      id,
      caption: p.caption,
      date: isoDate || p.date,
      type,
      likes: p.likes,
      comments: p.comments,
      views,
      shares: p.shares,
      saves: null, // HARD-009/HARD-018: FB pages have no saves concept — null, not 0
      url: p.url,
      ...(p.cover ? { cover: p.cover } : {}),
      ...(idInfo.fallbackIdBase ? { fallbackIdBase: idInfo.fallbackIdBase } : {}),
      top_comments: [],
      _rawDateLabel: p._rawDateLabel,
    };
  });
}

// ─── Post URL resolution (anonymous context fallback) ─────────────────────────

/**
 * For posts still without a URL after video-tracking extraction: launches a
 * clean (no-cookie) Chromium context, navigates to the public profile page,
 * and collects pfbid-style post anchor links.  Matches them to the URL-less
 * posts by their position in the full post array (both sides are ordered
 * newest-first).  Mutates posts[] in place.
 */
async function resolvePostUrls(page, posts, pageId, signal, userData) {
  // Clean up temp field regardless of outcome
  posts.forEach(p => delete p._rawDateLabel);

  const postsNeedingUrl = posts.filter(p => !p.url);
  if (postsNeedingUrl.length === 0) {
    logger.info('Facebook: all posts have URLs (from video-tracking extraction)');
    return;
  }
  if (postsNeedingUrl.length < Math.ceil(posts.length * 0.5)) {
    logger.info(
      `Facebook: ${postsNeedingUrl.length}/${posts.length} posts missing URLs — skipping anonymous fallback ` +
      `(cost > expected benefit)`
    );
    return;
  }

  logger.info(`Facebook: resolving ${postsNeedingUrl.length} remaining post URLs via anonymous context`);

  const { chromium } = require('playwright-core');
  const fs = require('fs');
  const path = require('path');

  // The main context already called ensureChromium so PLAYWRIGHT_BROWSERS_PATH is set.
  // Explicitly re-set it here in case the env var was reset since then.
  process.env.PLAYWRIGHT_BROWSERS_PATH = path.join(userData, 'playwright-browsers');
  const execPath = chromium.executablePath();
  if (!execPath || !fs.existsSync(execPath)) {
    logger.warn('Facebook: chromium executable not found, skipping anonymous URL resolution');
    return;
  }

  // DEEP-002: route the anonymous launch through launchEphemeralContext(), which
  // holds GLOBAL_LAUNCH_KEY — the global mutex that serializes Chromium forks so
  // concurrent launches don't race the Mach rendezvous port (SIGTRAP on arm64).
  // The previous direct chromium.launch() bypassed it.
  //
  // Anti-ban posture is UNCHANGED: a non-existent throwaway storagePath means no
  // storageState (cookies) is loaded → the context is anonymous exactly as before;
  // persistOnClose:false guarantees we never write those cookies to disk; the
  // Googlebot UA / locale pass through verbatim. context.close() also closes the
  // owning browser, so the single finally cleanly tears everything down (no leak).
  const { launchEphemeralContext } = require('../../electron/browser-launch');
  const anonStoragePath = path.join(
    userData, 'fb-sessions', '_anon-url-resolve', `${Date.now()}-${process.pid}.json`
  );

  let anonCtx;
  try {
    const launched = await launchEphemeralContext({
      storagePath: anonStoragePath,
      executablePath: execPath,
      headless: true,
      locale: 'en-US',
      userAgent: 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
      extraArgs: ['--no-sandbox'],
      persistOnClose: false,
    });
    anonCtx = launched.context;
    const anonPage = launched.page;
    checkAborted(signal);

    await anonPage.goto(`https://www.facebook.com/${pageId}`, {
      waitUntil: 'domcontentloaded',
      timeout: 20000,
    });
    // Facebook renders post anchor links via JavaScript; wait for the first
    // render pass to complete before extracting hrefs.
    await delay(3000, signal);

    // Extract all post anchor links in DOM order
    const anonLinks = await anonPage.evaluate((pid) => {
      const anchors = Array.from(document.querySelectorAll('a[href]'));
      const seen = new Set();
      const links = [];
      for (const a of anchors) {
        const href = a.getAttribute('href') || '';
        const url = href.startsWith('http') ? href : `https://www.facebook.com${href}`;
        if (
          url.includes(`/${pid}/posts/`) &&
          !url.includes('comment_id=') &&
          !url.includes('/comments/') &&
          !seen.has(url)
        ) {
          seen.add(url);
          links.push(url);
        }
      }
      return links;
    }, pageId);

    logger.info(`Facebook: anonymous context found ${anonLinks.length} pfbid URLs`);

    // Position-based matching assumes auth and anon feeds have identical order.
    // Only apply when anonymous link count matches total post count (same feed)
    // or exactly matches the URL-less subset. Otherwise the mapping is unreliable.
    const canMatchByPosition =
      anonLinks.length === posts.length ||
      anonLinks.length === postsNeedingUrl.length;

    if (!canMatchByPosition) {
      logger.warn(
        `Facebook: anonymous link count (${anonLinks.length}) does not match ` +
        `posts (${posts.length}) or URL-less posts (${postsNeedingUrl.length}) — skipping position match`
      );
      return;
    }

    let resolved = 0;
    if (canMatchByPosition) {
      // When anonLinks matches total posts, index into the full array.
      // When it matches only the URL-less subset, index sequentially.
      const useFullIndex = anonLinks.length === posts.length;
      for (let i = 0; i < postsNeedingUrl.length; i++) {
        const post = postsNeedingUrl[i];
        const linkIdx = useFullIndex ? posts.indexOf(post) : i;
        if (linkIdx >= 0 && linkIdx < anonLinks.length) {
          post.url = anonLinks[linkIdx];
          const pfbidMatch = post.url.match(/\/posts\/(pfbid[^?/#]+)/);
          if (pfbidMatch && post.id.startsWith('fb_')) {
            post.id = pfbidMatch[1];
          }
          resolved++;
        }
      }
    }

    logger.info(`Facebook: resolved ${resolved}/${postsNeedingUrl.length} additional URLs via anonymous context`);
  } catch (err) {
    if (err.code === 'CANCELLED') throw err;
    logger.warn(`Facebook: anonymous URL resolution failed: ${err.message}`);
  } finally {
    // DEEP-002: closing the ephemeral context also closes its owning browser
    // (launchEphemeralContext wires that into context.close), so this single
    // close tears down both — no leaked context on a failed browser teardown.
    if (anonCtx) try { await anonCtx.close(); } catch (_) {}
  }
}

// Node-scope mirrors of the in-page view-extraction helpers. The browser-side
// copies live inside extractPostsFromPage's page.evaluate() (they must, since
// that code runs in the page context); these duplicates exist so the parsing
// logic is unit-testable without a real DOM. Keep the two in sync.
//
// _matchViewPhrase: pull the raw figure ("12K", "1,234") out of a FB view/play
// label, supporting "N views", "N plays", and "Viewed N times". Returns '' for
// labels with no adjacent number (e.g. photo/text posts) so we never fabricate.
function _matchViewPhrase(text) {
  if (!text) return '';
  const viewedTimes = text.match(/viewed\s+([\d][\d,.]*\s*[KMBkmb]?)\s+times?/i);
  if (viewedTimes) return viewedTimes[1].trim();
  const trailing = text.match(/([\d][\d,.]*\s*[KMBkmb]?)\s*(?:views?|plays?)\b/i);
  if (trailing) return trailing[1].trim();
  return '';
}

// _readVtViews: pull a play/view count out of a parsed data-video-tracking JSON
// object, trying the several keys FB has used. Returns null when no count is
// present (the JSON only carried ids) so the caller leaves views untouched.
function _readVtViews(d) {
  if (!d || typeof d !== 'object') return null;
  const candidates = [
    d.play_count, d.playCount, d.view_count, d.viewCount,
    d.video_view_count, d.total_view_count, d.views, d.plays,
    d.playback_count,
  ];
  for (const c of candidates) {
    const n = typeof c === 'string' ? Number(c.replace(/,/g, '')) : c;
    if (Number.isFinite(n) && n >= 0) return Math.round(n);
  }
  return null;
}

// ─── Video/Reel view counts (desktop Videos-tab overlay) ─────────────────────
//
// Evidence (July 2026 live probe, see PROGRESS): Facebook DOES publicly expose
// per-video view counts — but ONLY on the desktop "Videos" tab
// (facebook.com/<pageId>/videos/), and only for video/reel content. The mobile
// (iPhone-UA) surface this scraper reads never renders them, which is why the
// in-feed view-phrase matcher and data-video-tracking extraction found nothing:
// the vt JSON carries only routing ids, and `should_show_play_count:false`
// suppresses the chip in feed stories. Photo/status posts expose NO public
// view/reach metric anywhere without a Page admin session or a Page token with
// read_insights — that part of the old "not possible" conclusion stands.
//
// The Videos-tab SSR payload embeds, per video object:
//   "canonical_uri_with_fallback":"…\/reel\/<id>\/"  (or …\/videos\/<slug>\/<id>\/)
//   "play_count":<exact integer>        ← the figure FB renders as "N views"
//   "post_play_count":<exact integer>   ← plays attributed to the timeline post
// This works ANONYMOUSLY (no cookies) with a desktop UA, so the overlay never
// touches the logged-in session.
//
// Provenance honesty: `play_count` is what Facebook publicly labels "views" for
// video/reel content (a play ≠ a unique viewer, and it is NOT reach/impressions).
// We store it in post.views with views_source='play_count' so downstream
// consumers know exactly what the number is; post_play_count rides along as
// views_post_plays for auditability.

// Extract videoId → {plays, postPlays} from the raw Videos-tab HTML (the SSR
// JSON is embedded in script tags, so page.content() carries it verbatim).
// Pure and unit-testable. `play_count` appears within the same JSON object,
// shortly after canonical_uri_with_fallback — a bounded forward window keeps
// the match inside that object.
function _extractVideoPlayCounts(html) {
  const map = new Map();
  if (typeof html !== 'string' || html.length === 0) return map;
  const uriRe = /"canonical_uri_with_fallback":"((?:[^"\\]|\\.)*)"/g;
  let m;
  while ((m = uriRe.exec(html)) !== null) {
    const uri = m[1].replace(/\\\//g, '/');
    const idMatch = uri.match(/\/(?:reel|videos)\/(?:[^/?#]*\/)?(\d+)\/?(?:[?#]|$)/i);
    const videoId = idMatch ? idMatch[1] : null;
    if (!videoId) continue;
    const win = html.slice(uriRe.lastIndex, uriRe.lastIndex + 2000);
    const pc = win.match(/"play_count":(\d+)/);
    if (!pc) continue;
    const plays = Number(pc[1]);
    if (!Number.isFinite(plays)) continue;
    const ppc = win.match(/"post_play_count":(\d+)/);
    const postPlays = ppc ? Number(ppc[1]) : null;
    if (!map.has(videoId)) map.set(videoId, { plays, postPlays });
  }
  return map;
}

// Derive the numeric video id from a scraped post's permalink. Handles both
// URL shapes FB serves: /reel/<id>/ and /<page>/videos/<optional-slug>/<id>/.
function _deriveFbVideoId(post) {
  const url = (post && post.url) || '';
  const m = url.match(/\/(?:reel|videos)\/(?:[^/?#]*\/)?(\d+)\/?(?:[?#]|$)/i);
  return m ? m[1] : null;
}

// Overlay extracted play counts onto the scraped posts. Mutates posts in
// place (matches resolvePostUrls' contract) and returns how many were applied.
// A real Graph-insights view figure (views > 0 from the token overlay) always
// outranks the public play_count, so we only fill posts whose views are still
// null/0 — we upgrade "nothing" to "public figure", never clobber exact data.
function _overlayVideoPlayCounts(posts, playMap) {
  if (!Array.isArray(posts) || !(playMap instanceof Map) || playMap.size === 0) return 0;
  let applied = 0;
  for (const p of posts) {
    const videoId = _deriveFbVideoId(p);
    if (!videoId || !playMap.has(videoId)) continue;
    if (typeof p.views === 'number' && Number.isFinite(p.views) && p.views > 0) continue;
    const entry = playMap.get(videoId);
    p.views = entry.plays;
    p.views_source = 'play_count';
    if (Number.isFinite(entry.postPlays)) p.views_post_plays = entry.postPlays;
    applied++;
  }
  return applied;
}

/**
 * Fetches the page's desktop Videos tab in a throwaway ANONYMOUS context
 * (no cookies — verified to serve exact play counts without a session) and
 * overlays per-video view counts onto the scraped posts. Mirrors the
 * resolvePostUrls ephemeral-context pattern: launchEphemeralContext holds the
 * global launch mutex, persistOnClose:false guarantees nothing is written to
 * disk, and closing the context also closes its owning browser. Non-fatal:
 * any failure leaves posts exactly as they were.
 */
async function overlayVideoViews(posts, pageId, signal, userData) {
  const videoPosts = (posts || []).filter(p => _deriveFbVideoId(p));
  if (videoPosts.length === 0) {
    logger.info('Facebook: no video/reel posts in this batch — skipping Videos-tab view overlay');
    return;
  }

  const { chromium } = require('playwright-core');
  const fs = require('fs');
  const path = require('path');
  process.env.PLAYWRIGHT_BROWSERS_PATH = path.join(userData, 'playwright-browsers');
  const execPath = chromium.executablePath();
  if (!execPath || !fs.existsSync(execPath)) {
    logger.warn('Facebook: chromium executable not found, skipping Videos-tab view overlay');
    return;
  }

  const { launchEphemeralContext } = require('../../electron/browser-launch');
  const anonStoragePath = path.join(
    userData, 'fb-sessions', '_anon-video-views', `${Date.now()}-${process.pid}.json`
  );

  let ctx;
  try {
    const launched = await launchEphemeralContext({
      storagePath: anonStoragePath,
      executablePath: execPath,
      headless: true,
      locale: 'en-US',
      viewport: { width: 1280, height: 900 },
      // Desktop UA is REQUIRED: the mobile surface never exposes play counts.
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      extraArgs: ['--no-sandbox'],
      persistOnClose: false,
    });
    ctx = launched.context;
    const vidPage = launched.page;
    checkAborted(signal);

    await vidPage.goto(`https://www.facebook.com/${pageId}/videos/`, {
      waitUntil: 'domcontentloaded',
      timeout: 30000,
    });
    // The SSR payload with play_count ships in the initial document, but give
    // the first client render a beat so late-injected script tags are present.
    await delay(4000, signal);

    const html = await vidPage.content();
    const playMap = _extractVideoPlayCounts(html);
    const applied = _overlayVideoPlayCounts(posts, playMap);
    logger.info(
      `Facebook: Videos-tab overlay found ${playMap.size} play counts, ` +
      `applied views to ${applied}/${videoPosts.length} video posts`
    );
  } catch (err) {
    if (err.code === 'CANCELLED') throw err;
    logger.warn(`Facebook: Videos-tab view overlay failed: ${err.message}`);
  } finally {
    if (ctx) try { await ctx.close(); } catch (_) {}
  }
}

// Overlay exact Graph API engagement onto DOM-scraped posts. The match key is
// the pfbid segment of the post URL — Graph and DOM both surface the same
// pfbid for the same post. Posts without a matching Graph entry are kept
// untouched so the dashboard still has a row for them (better stale than
// missing). Returns a new array; does not mutate inputs.
function _overlayGraphMetrics(domPosts, graphPosts) {
  const byPfbid = new Map();
  for (const gp of graphPosts) {
    const m = (gp.permalink_url || '').match(/\/posts\/(pfbid[^/?#]+)/);
    if (m) byPfbid.set(m[1], gp);
    // Also key by the raw id with the "<pageId>_<postId>" form so a post
    // that doesn't have a pfbid URL still matches if the DOM grabbed
    // story_fbid from the link.
    const idTail = (gp.id || '').split('_').pop();
    if (idTail) byPfbid.set(idTail, gp);
  }
  return domPosts.map((p) => {
    const pfbidMatch = (p.url || '').match(/\/posts\/(pfbid[^/?#]+)/);
    const key = pfbidMatch ? pfbidMatch[1] : (p.id || '').replace(/^fb_/, '');
    const gp = byPfbid.get(key);
    if (!gp) return p;
    // Graph likes/comments/shares are always exact, so they win outright.
    // Views are special: the Graph `views` value comes from the insights call
    // (post_video_views / post_impressions), which silently returns 0 when the
    // token lacks the read_insights scope. In that case a real DOM view count
    // (visible "N views" label or the video-tracking JSON) is BETTER than the
    // Graph 0 — so keep the DOM view when Graph reports nothing. We never
    // fabricate: if both are absent the post stays null (HARD-001 — a missing
    // view count must never render as a fabricated 0).
    const graphViews = Number(gp.views) || 0;
    return {
      ...p,
      likes: gp.likes,
      comments: gp.comments,
      shares: gp.shares,
      views: graphViews > 0 ? graphViews : (p.views ?? null),
      engagement_source: 'graph',
      // D4 (DB-AUDIT §2): carry the exact reaction-type breakdown
      // (like/love/haha/wow/sad/angry) that facebook-graph.js's
      // fetchPagePosts already builds, so it survives into payload_json
      // instead of being computed then dropped. Only set when Graph
      // actually returned at least one reaction count — never fabricate
      // a reactions object for posts Graph didn't cover.
      ...(gp.reactions && Object.keys(gp.reactions).length > 0 ? { reactions: gp.reactions } : {}),
    };
  });
}

// U9: stable id for a post with no permalink. Two DIFFERENT posts in one
// extraction can share a caption core (a repeated sign-off); the second one is
// salted with fb-post-dedup.saltFbFallbackId(base, day) — the SAME formula the
// write path's cross-sweep guard uses (posts.js _guardSyntheticIdCollision), so
// a recurring-caption post salted here in one sweep and by the guard in the
// next lands on one id. Only when two same-caption posts also share a day is
// the media identity added. `out` (optional) receives { fallbackIdBase } when
// the id was salted, so the write path can find this sibling next sweep.
function _stableFbFallbackIdFor(p, isoDate, seen, out) {
  const caption = p.caption || p.message || '';
  const base = stableFbFallbackId({ caption, cover: p.cover, isoDate });
  let id = base;
  if (seen) {
    if (seen.has(id)) {
      id = saltFbFallbackId(base, isoDate);
      if (seen.has(id)) {
        const media = mediaIdentity(p.cover);
        const extra = media ? `m:${media}` : `n:${seen.size}`;
        id = `fb_${crypto.createHash('sha1').update(`${id}|${extra}`).digest('hex').slice(0, 12)}`;
      }
      if (out) out.fallbackIdBase = base;
    }
    seen.add(id);
  }
  return id;
}

module.exports = {
  scrape,
  _stableFbFallbackIdFor,
  _overlayGraphMetrics,
  _matchViewPhrase,
  _readVtViews,
  _extractVideoPlayCounts,
  _deriveFbVideoId,
  _overlayVideoPlayCounts,
  _isJunkFbCaption,
  _filterJunkFbPosts,
  _isPlausibleAgainstRounded,
  _runOgFollowersUpgrade,
};
