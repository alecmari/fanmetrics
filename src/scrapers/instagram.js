'use strict';

// TRAILER SEAM — desktop-side collection.
// This module is part of the desktop collector "trailer": it is bolted on, not
// welded in, and is REMOVED WHOLESALE when server-side collection lands.
// Replaced by: Supabase Vault token custody + pg_cron refresh + server-side
// collectors, reached only through the versioned HTTP client.
// Rule: docs/alpha/INTERNAL-OPERATIONAL-PLAN.md (Trailer Contract, seam markers).

// ─────────────────────────────────────────────────────────────────────────────
// Instagram scraper — WU-B1 (TRACK-B §4.1, instagram.md parity contract)
// ─────────────────────────────────────────────────────────────────────────────
//
// FALLBACK RULE (TRACK-B §1 "FIXTURE-READY" note):
//   if (client.isConfigured(config))  → official Graph API path (this file)
//   else if (isLegacyCollectionAllowed()) → existing Playwright body (UNCHANGED)
//   else throw 'INSTAGRAM_NOT_CONFIGURED'
//
// tos-guard truth (3.6 internal posture, electron/tos-guard.js): Instagram is
// NOT in BLOCKED_PLATFORMS. Only `twitter` is permanently DROPPED; fb/ig/
// tiktok/soundcloud all reach production collection, gated solely by
// isLegacyCollectionAllowed() above (off by default, opt in with SA_ENABLE_SCRAPERS=1; SANCTIONED_PLATFORMS —
// youtube/twitch/bluesky/spotify — are the official-API-only tier, which
// Instagram is not part of). This file's own dispatch (isConfigured → Graph,
// else legacy Playwright) is unchanged and is the real gate for this platform.
//
// API path mapping (§4.1):
//   followers_source  constant 'graph' — THE trap (instagram.md §8)
//   post.type         media_product_type=REELS → 'reel'; media_type=VIDEO → 'video'; else 'image'
//   post.views        from insights 'views' metric (replaced impressions Apr 2025)
//   top_comments      ranked limit 5 → { user: from.username, text: message, likes: like_count }
//   comment.id        real Graph comment id → synthesizeCommentId preserves it (no syn: prefix)
//   profile_url       'https://www.instagram.com/<username>'
//   avatar            GET /{ig-user-id}?fields=profile_picture_url
//
// Demographics/geo (NEW, optional — §4.1, IG-PROV-1 / IG-EMPTY-2):
//   client.getIgDemographics → follower_demographics insight (age/gender/country/city)
//   client.mapIgDemographics → canonical { demographics, geo, suppressed } shape.
//   The envelope carries `demographics`, `geo`, and `demographics_source:'api'`
//   ONLY when Meta returns data. Meta SUPPRESSES this metric for accounts under
//   100 followers — in that case the shape is empty/suppressed and the connector
//   emits NO demographics keys (read-model shows "demographics unavailable", not 0).
// ─────────────────────────────────────────────────────────────────────────────

const tosGuard = require('../../electron/tos-guard');
const metaClient = require('../../electron/meta/client');

// ── API path ──────────────────────────────────────────────────────────────────

/**
 * Build the scraper result envelope from Graph API fixtures.
 *
 * @param {object} config   scraper config from scraper-runner
 * @returns {Promise<object>}  standard scraper envelope
 */
async function _scrapeViaApi(config) {
  // In production the default module-level singleton is used (config.metaClient
  // is undefined). Tests inject a fake client via config.metaClient.
  // IMPORTANT: use the injected client when present; do NOT call the module-level
  // metaClient directly in this path (tests run offline without the electron app).
  const client = config.metaClient || metaClient;

  const assetId = config.platform && config.platform.assetId;
  const igUserId = config.platform && config.platform.igUserId;
  const username = config.platform && config.platform.username;

  if (!assetId) {
    throw new Error('INSTAGRAM_NOT_CONFIGURED: assetId missing from platform config');
  }

  // ── Profile ────────────────────────────────────────────────────────────────
  const userRes = await client.getIgUser(assetId, igUserId || assetId);
  if (userRes && userRes.error) {
    if (userRes.error === 'meta_token_invalid') {
      throw new Error('INSTAGRAM_AUTH_REQUIRED — Meta token invalid; reconnect in Settings');
    }
    if (userRes.error === 'meta_not_configured' || userRes.error === 'meta_invalid_asset') {
      throw new Error('INSTAGRAM_NOT_CONFIGURED');
    }
    throw new Error(`INSTAGRAM_API_ERROR: ${userRes.error}`);
  }

  const followers = typeof userRes.followers_count === 'number' ? userRes.followers_count : null;
  const following = typeof userRes.follows_count === 'number' ? userRes.follows_count : 0;
  const totalPosts = typeof userRes.media_count === 'number' ? userRes.media_count : 0;
  const resolvedUsername = userRes.username || username || '';
  const avatar = userRes.profile_picture_url || null;

  // ── Media list ─────────────────────────────────────────────────────────────
  const maxPosts = typeof config.maxPosts === 'number' && config.maxPosts > 0 ? config.maxPosts : 25;
  const mediaRes = await client.getIgMedia(assetId, igUserId || assetId, maxPosts);
  const mediaItems = (mediaRes && !mediaRes.error && Array.isArray(mediaRes.data))
    ? mediaRes.data
    : [];

  // ── Per-post insights (views) + top comments ───────────────────────────────
  // scraper-efficiency-2: insights and comments for a post are independent Graph
  // calls, and posts are independent of one another. Fetch both per-post calls in
  // parallel (Promise.all) and fan out across posts with a small concurrency cap
  // so total latency is ~O(N/CONCURRENCY) instead of 2 serial round-trips × N.
  // This is a pure speedup: no added delays/throttles, call ORDER within a post
  // is irrelevant, and a failed insights call still leaves views null (HARD-003).
  const POST_FETCH_CONCURRENCY = 5;

  async function enrichOnePost(node) {
    // Map media node → base post shape (type, fields) using client helper.
    const post = client.mapIgMedia(node);

    const [insightsRes, commentsRes] = await Promise.all([
      // A missing/failed insights call is acceptable (images return an error —
      // views stays null per extractIgViews).
      client.getIgMediaInsights(assetId, post.id),
      client.getIgComments(assetId, post.id, 5),
    ]);

    post.views = client.extractIgViews(insightsRes);

    const topComments = [];
    if (commentsRes && !commentsRes.error && Array.isArray(commentsRes.data)) {
      for (const c of commentsRes.data.slice(0, 5)) {
        const mapped = client.mapComment(c, 'ig');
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
  const recentPosts = new Array(mediaItems.length);
  for (let start = 0; start < mediaItems.length; start += POST_FETCH_CONCURRENCY) {
    const batch = mediaItems.slice(start, start + POST_FETCH_CONCURRENCY);
    const mapped = await Promise.all(batch.map((node) => enrichOnePost(node)));
    for (let j = 0; j < mapped.length; j += 1) recentPosts[start + j] = mapped[j];
  }

  // ── Averages ───────────────────────────────────────────────────────────────
  const postCount = recentPosts.length;
  const avgLikes = client.mean(recentPosts.map((p) => p.likes));
  const avgComments = client.mean(recentPosts.map((p) => p.comments));
  const avgViews = client.mean(recentPosts.map((p) => p.views));

  const profileUrl = resolvedUsername
    ? `https://www.instagram.com/${resolvedUsername}`
    : (username ? `https://www.instagram.com/${username}` : '');

  // ── Audience demographics / geo (NEW, optional — §4.1, IG-PROV-1) ───────────
  // Fetch follower demographics. Meta SUPPRESSES this for <100-follower accounts
  // (returns an error or empty total_value). A failure here MUST NOT fail the
  // whole scrape — demographics are optional. When present, they are stamped
  // source:'api'. When suppressed/empty, NO demographics/geo keys are emitted so
  // the read-model can honestly report "demographics unavailable" (IG-EMPTY-2).
  let demographicsEnvelope = {};
  if (typeof client.getIgDemographics === 'function') {
    let demoMapped = null;
    try {
      const demoRes = await client.getIgDemographics(assetId, igUserId || assetId, 'age,gender,country,city');
      demoMapped = client.mapIgDemographics(demoRes);
    } catch (_) {
      demoMapped = null; // optional path — never propagate
    }
    if (demoMapped && demoMapped.suppressed !== true) {
      const hasDemo = demoMapped.demographics && Object.keys(demoMapped.demographics).length > 0;
      const hasGeo =
        demoMapped.geo &&
        ((demoMapped.geo.countries && demoMapped.geo.countries.length > 0) ||
          (demoMapped.geo.cities && demoMapped.geo.cities.length > 0));
      if (hasDemo || hasGeo) {
        demographicsEnvelope = {
          // IG-PROV-1: demographics/geo rows carry source:'api'.
          demographics_source: 'api',
          ...(hasDemo ? { demographics: demoMapped.demographics } : {}),
          ...(hasGeo ? { geo: demoMapped.geo } : {}),
        };
      }
    }
  }

  return {
    platform: 'Instagram',
    followers,
    // IG-VAL-1 / IG-PROV-1: MUST be 'graph' (rank 4). This is the §8 trap —
    // without this stamp, followersQuality() falls back to 'rounded' (rank 1)
    // and a stale rounded value on the same day can clobber the API value.
    followers_source: 'graph',
    following,
    total_posts: totalPosts,
    avg_likes_recent: avgLikes,
    avg_comments_recent: avgComments,
    avg_views_recent: avgViews,
    recent_posts_sampled: postCount,
    profile_url: profileUrl,
    recent_posts: recentPosts,
    ...(avatar ? { avatar } : {}),
    // Demographics/geo (NEW, optional — §4.1, IG-PROV-1). Empty object when
    // suppressed (<100 followers) so NO demographics keys appear on the envelope.
    ...demographicsEnvelope,
  };
}

// ── Legacy body (Playwright — PRESERVED UNCHANGED, behind fallback guard) ────

async function _scrapeViaLegacy(config) {
  const logger = require('../utils/logger');
  const { createContext } = require('../../electron/instagram-browser');
  const { scrapeProfile, enrichPosts } = require('./instagram-playwright-posts');
  const {
    SCRAPE_TIMEOUT_MS,
    checkAborted,
    runWithTimeout,
    createScrapeTracker,
    resolveMaxPosts,
    finalizeRecentPosts,
    postCacheHit,
  } = require('./custom-scraper-helpers');

  const ENRICHMENT_CAP = 20;

  const username = config.platform && config.platform.username;
  if (!username) {
    throw new Error('Instagram: username is required — open the artist drawer and set the Instagram handle.');
  }

  const userData = config.userDataPath;
  const maxPosts = resolveMaxPosts(config.maxPosts);
  const tracker = createScrapeTracker('instagram', username);

  logger.info(`Instagram: launching browser session for @${username}`);

  let context;
  try {
    return await runWithTimeout('Instagram', async () => {
      const ctxResult = await tracker.step(
        'launch_context',
        () => createContext(username, userData, { headless: true }),
        { signal: config.signal }
      );
      checkAborted(config.signal);
      context = ctxResult.context;
      const { page } = ctxResult;
      return tracker.build(await _legacyInner(context, page, username, maxPosts, config.signal, tracker, config.onProgress, config.postIndex, checkAborted, finalizeRecentPosts, scrapeProfile, enrichPosts, postCacheHit, logger, ENRICHMENT_CAP));
    }, SCRAPE_TIMEOUT_MS);
  } finally {
    if (context) try { await context.close(); } catch (_) {}
  }
}

async function _legacyInner(context, page, username, maxPosts, signal, tracker, onProgress, postIndex, checkAborted, finalizeRecentPosts, scrapeProfile, enrichPosts, postCacheHit, logger, ENRICHMENT_CAP) {
  const cookies = await tracker.step('verify_session', () => context.cookies('https://www.instagram.com'), { signal });
  const sessionCookie = cookies.find(c => c.name === 'sessionid' && c.value);
  if (!sessionCookie) {
    throw new Error('INSTAGRAM_AUTH_REQUIRED');
  }
  logger.info(`Instagram: session cookie verified (expires ${new Date(sessionCookie.expires * 1000).toISOString()})`);
  checkAborted(signal);

  const profile = await tracker.step(
    'load_profile',
    () => scrapeProfile(page, username, maxPosts, signal),
    { signal }
  );

  const recentPosts = profile.recentPosts.map(p => {
    let url = p.permalink || '';
    if (!url) {
      url = p.isReel
        ? `https://www.instagram.com/reel/${p.shortcode}/`
        : `https://www.instagram.com/p/${p.shortcode}/`;
    }
    return {
      id: p.shortcode,
      caption: p.caption,
      date: p.date,
      type: p.type,
      likes: p.likes,
      comments: p.comments,
      views: p.views,
      url,
      top_comments: [],
      ...(p.cover ? { cover: p.cover } : {}),
    };
  });

  checkAborted(signal);

  const enrichCandidates = recentPosts.filter(p => p.url).slice(0, ENRICHMENT_CAP);
  let reusedCount = 0;
  let freshReelCount = 0;
  const postsToEnrich = [];
  for (const post of enrichCandidates) {
    const fresh = profile.reelDetails?.[post.id];
    const freshComplete = fresh && fresh.date && Number.isFinite(fresh.likes)
      && Number.isFinite(fresh.comments) && Number.isFinite(post.views);
    if (freshComplete) {
      if (fresh.likes != null) post.likes = fresh.likes;
      if (fresh.comments != null) post.comments = fresh.comments;
      if (fresh.views != null) post.views = fresh.views;
      if (fresh.date) post.date = fresh.date;
      if (fresh.type && post.type !== 'reel') post.type = fresh.type;
      if (!post.cover && fresh.cover) post.cover = fresh.cover;
      if (Array.isArray(fresh.top_comments) && fresh.top_comments.length > 0) post.top_comments = fresh.top_comments;
      post.lastEnrichedAt = new Date().toISOString();
      freshReelCount++;
      continue;
    }
    const cached = postCacheHit(postIndex, post.id);
    if (cached) {
      if (Number.isFinite(cached.likes) && !(post.type === 'reel' && Number.isFinite(post.likes))) post.likes = cached.likes;
      if (Number.isFinite(cached.comments) && !(post.type === 'reel' && Number.isFinite(post.comments))) post.comments = cached.comments;
      // The Reels-tab response can carry a newer exact play_count than a
      // previously saved index entry. A cache hit is only a fallback here; it
      // must never erase the finite view count observed in this run.
      if (Number.isFinite(cached.views) && !(post.type === 'reel' && Number.isFinite(post.views))) {
        post.views = cached.views;
      }
      if (cached.date) post.date = cached.date;
      if (cached.type && post.type !== 'reel') post.type = cached.type;
      if (Array.isArray(cached.top_comments) && cached.top_comments.length > 0) {
        post.top_comments = cached.top_comments;
      }
      post.lastEnrichedAt = cached.lastCaptured || post.lastEnrichedAt || null;
      reusedCount++;
    } else {
      postsToEnrich.push(post);
    }
  }
  if (reusedCount > 0) {
    logger.info(`Instagram: reused cached metrics for ${reusedCount} known posts (skipping their per-post visit)`);
  }
  if (freshReelCount > 0) {
    logger.info(`Instagram: reused fresh Reels detail for ${freshReelCount} posts (skipping their per-post visit)`);
  }

  const postUrls = postsToEnrich.map(p => p.url);
  if (postUrls.length > 0) {
    logger.info(`Instagram: enriching ${postUrls.length} posts with per-post visits`);
    const enriched = await tracker.step(
      'enrich_posts',
      () => enrichPosts(page, postUrls, signal, typeof onProgress === 'function' ? onProgress : null),
      {
        critical: false,
        fallbackValue: {},
        signal,
        warningCode: 'INSTAGRAM_POST_ENRICHMENT_FAILED',
        shouldRethrow: err => err && err.message === 'INSTAGRAM_AUTH_REQUIRED',
      }
    );

    for (const post of recentPosts) {
      const match = post.url.match(/\/(p|reel)\/([A-Za-z0-9_-]+)/);
      if (!match) continue;
      const data = enriched[match[2]];
      if (!data) continue;
      post.lastEnrichedAt = new Date().toISOString();
      if (data.likes !== null) post.likes = data.likes;
      if (data.comments !== null) post.comments = data.comments;
      if (data.views !== null) post.views = data.views;
      if (data.date) post.date = data.date;
      if (data.type && post.type !== 'reel') post.type = data.type;
      if (!post.cover && data.cover) post.cover = data.cover;
      if (data.top_comments && data.top_comments.length > 0) {
        post.top_comments = data.top_comments;
      }
    }

    if (Object.keys(enriched).length > 0) {
      logger.info(`Instagram: enrichment complete — ${Object.keys(enriched).length}/${postUrls.length} posts`);
    }
  }

  const finalizedPosts = await tracker.step(
    'finalize_posts',
    () => finalizeRecentPosts(recentPosts, { maxPosts }),
    { signal }
  );

  if (profile.reelsPartial) {
    tracker.warn(
      'INSTAGRAM_REELS_PARTIAL_COLLECTION',
      'Profile posts were collected, but Reels discovery or date hydration was incomplete.',
      profile.reelsPartial,
    );
  }

  if (profile.totalPosts > 0 && finalizedPosts.length === 0) {
    tracker.warn('INSTAGRAM_NO_POSTS_DISCOVERED', `Profile reports ${profile.totalPosts} posts but none were extracted`, {
      total_posts_reported: profile.totalPosts,
    });
  } else if (profile.totalPosts > finalizedPosts.length && finalizedPosts.length < maxPosts) {
    tracker.warn(
      'INSTAGRAM_PARTIAL_POST_COLLECTION',
      `Collected ${finalizedPosts.length} of ${Math.min(profile.totalPosts, maxPosts)} expected recent posts`,
      {
        total_posts_reported: profile.totalPosts,
        requested_posts: maxPosts,
        collected_posts: finalizedPosts.length,
      }
    );
  }

  const postCount = finalizedPosts.length;
  let avgLikes = 0;
  let avgComments = 0;
  let avgViews = 0;

  if (postCount > 0) {
    avgLikes = finalizedPosts.reduce((sum, p) => sum + p.likes, 0) / postCount;
    avgComments = finalizedPosts.reduce((sum, p) => sum + p.comments, 0) / postCount;
    avgViews = finalizedPosts.reduce((sum, p) => sum + p.views, 0) / postCount;
  }

  return {
    platform: 'Instagram',
    followers: profile.followers,
    // Provenance for the headline integer. The legacy path used to emit NO
    // followers_source at all, which followersQuality() treats as 'rounded'
    // (rank 1) — so the exact count Instagram actually returns sat in the same
    // tier as a rounded fallback and could be traded for one. scrapeProfile now
    // stamps 'exact' when it read Instagram's own integer and 'rounded' when it
    // could only read the page's meta description ("347K"), which is what makes
    // the no-clobber rule in choosePreferredEntry able to protect the number.
    ...(profile.followersSource ? { followers_source: profile.followersSource } : {}),
    // House invariant: followers_displayed exists ONLY for 'rounded'. Enforced
    // here as well as at the source so a future scrapeProfile change can't leak
    // a displayed value onto an exact entry.
    ...(profile.followersSource === 'rounded' && profile.followersDisplayed != null
      ? { followers_displayed: profile.followersDisplayed }
      : {}),
    following: profile.following,
    total_posts: profile.totalPosts,
    avg_likes_recent: avgLikes,
    avg_comments_recent: avgComments,
    avg_views_recent: avgViews,
    recent_posts_sampled: postCount,
    profile_url: `https://www.instagram.com/${username}`,
    recent_posts: finalizedPosts,
    ...(profile.avatar ? { avatar: profile.avatar } : {}),
  };
}

// ── Main entry (FALLBACK RULE) ────────────────────────────────────────────────

async function scrape(config) {
  // Official Graph API path (primary). Config must carry assetId + igUserId
  // (supplied by scraper-runner scraperConfig build after wiring WU-B11).
  // In tests, config.metaClient is injected directly.

  // Determine which client to check — injected fake (tests) or real singleton.
  // We call isConfigured on the INJECTED client when available to avoid touching
  // the default singleton's electron dep (app.getPath) in offline test environments.
  const clientToCheck = (config && config.metaClient) ? config.metaClient : metaClient;
  const assetId = config && config.platform && config.platform.assetId;

  if (assetId && clientToCheck.isConfigured(assetId)) {
    return _scrapeViaApi(config);
  }

  // Legacy Playwright path — kept INTACT for test harness (ALLOW_LEGACY_COLLECTION=1)
  // and for production until this platform is wired to SANCTIONED_PLATFORMS.
  if (tosGuard.isLegacyCollectionAllowed()) {
    return _scrapeViaLegacy(config);
  }

  // Neither path available in production without proper wiring.
  throw new Error('INSTAGRAM_NOT_CONFIGURED');
}

module.exports = { scrape };
