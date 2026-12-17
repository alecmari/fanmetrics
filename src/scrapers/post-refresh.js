// TRAILER SEAM — desktop-side collection.
// This module is part of the desktop collector "trailer": it is bolted on, not
// welded in, and is REMOVED WHOLESALE when server-side collection lands.
// Replaced by: Supabase Vault token custody + pg_cron refresh + server-side
// collectors, reached only through the versioned HTTP client.
// Rule: docs/alpha/INTERNAL-OPERATIONAL-PLAN.md (Trailer Contract, seam markers).

/**
 * post-refresh.js — Refresh metrics for a single post by platform.
 *
 * Supported: youtube (free API), instagram (Playwright session), tiktok (local browser), twitter (Apify)
 */

const logger = require('../utils/logger');
const { getBasePlatform } = require('../../electron/v2/db/helpers/platform');
const { _safeInt } = require('../shared/_safe-int'); // DEEP-045: single shared _safeInt

async function refreshPost(platform, post, config) {
  // Normalize compound keys like "instagram_2" → "instagram".
  const base = getBasePlatform(typeof platform === 'string' ? platform : '');
  switch (base) {
    case 'youtube':
      return refreshYouTube(post, config);
    case 'instagram':
      return refreshInstagram(post, config);
    case 'tiktok':
      return refreshTikTok(post, config);
    case 'twitter':
      return refreshTwitter(post, config);
    case 'facebook':
      // B2 (§4e disposition): Facebook single-post refresh is not implemented
      // — each FB post lives on its own permalink page and re-extracting
      // metrics requires a full browser session, so this is a soft-skip, not
      // an error. The shape below is deliberately honest rather than a bare
      // `{ error, skipped }`: `error: null` signals "this is not a failure"
      // (every OTHER platform's success shape has no `error` key at all, and
      // a caller checking `if (result.error)` must not treat this skip as a
      // failure), `reason` is a stable machine code, and `hint` is the
      // renderer-facing copy telling the user Facebook posts refresh only
      // during a full collect. Renderer copy consumption of `hint` is a NOTED
      // HANDOFF — see deviations.
      return {
        error: null,
        skipped: true,
        reason: 'facebook-full-collect-only',
        hint: 'Facebook posts refresh during a full collect — run Collect for this artist.',
      };
    default:
      throw new Error(`Single-post refresh not supported for ${platform}`);
  }
}

async function refreshYouTube(post, config) {
  const { youtube: youtubeApi } = require('@googleapis/youtube');
  const youtube = youtubeApi({ version: 'v3', auth: config.youtubeApiKey });

  const videoId = post.id;
  if (!videoId) throw new Error('No video ID');

  logger.info(`YouTube post-refresh: fetching stats for ${videoId}`);
  const res = await youtube.videos.list({ part: 'statistics', id: videoId });
  const video = res.data.items?.[0];
  if (!video) throw new Error('Video not found');

  const stats = video.statistics;
  return {
    likes: parseInt(stats.likeCount || '0', 10),
    comments: parseInt(stats.commentCount || '0', 10),
    views: parseInt(stats.viewCount || '0', 10),
  };
}

async function refreshInstagram(post, config) {
  const { createContext } = require('../../electron/instagram-browser');
  const { app } = require('electron');

  // Determine username from the platform config
  const username = config.platformUsername;
  const userData = config.userDataPath || app.getPath('userData');

  if (!username) throw new Error('Instagram username not configured');

  // Extract shortcode from post
  const shortcode = post.id;
  if (!shortcode) throw new Error('No post shortcode');

  logger.info(`Instagram post-refresh: fetching metrics for ${shortcode}`);

  const { context, page } = await createContext(username, userData, { headless: true });

  try {
    // Navigate to the post to establish session
    const url = post.url || `https://www.instagram.com/p/${shortcode}/`;
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 20000 });

    // Use direct API to get exact counts
    const { shortcodeToMediaId } = require('./instagram-playwright-posts');
    const mediaId = shortcodeToMediaId(shortcode);

    const data = await page.evaluate(async (mid) => {
      try {
        const csrf = document.cookie.match(/csrftoken=([^;]+)/)?.[1] || '';
        const r = await fetch(`/api/v1/media/${mid}/info/`, {
          headers: { 'X-IG-App-ID': '936619743392459', 'X-Requested-With': 'XMLHttpRequest', 'X-CSRFToken': csrf },
          credentials: 'include',
        });
        if (!r.ok) return null;
        return await r.json();
      } catch (e) { return null; }
    }, mediaId);

    if (!data) throw new Error('Could not fetch post data from Instagram API');

    const node = data.items?.[0] || data;
    return {
      likes: node.like_count ?? post.likes,
      comments: node.comment_count ?? post.comments,
      views: node.play_count ?? node.video_view_count ?? post.views,
    };
  } finally {
    try { await context.close(); } catch (_) {}
  }
}

async function refreshTikTok(post, config) {
  const { createContext } = require('../../electron/tiktok-browser');
  const { extractRehydrationData, extractSigiState } = require('./tiktok-client');
  const { app } = require('electron');

  const username = config.platformUsername;
  const userData = config.userDataPath || app.getPath('userData');

  const videoId = post.id;
  const videoUrl = post.url || (username && videoId
    ? `https://www.tiktok.com/@${username}/video/${videoId}`
    : null);

  if (!videoUrl) throw new Error('TikTok post-refresh: no post URL or ID available');

  logger.info(`TikTok post-refresh: fetching ${videoUrl}`);

  const { context, page } = await createContext(username || '_default', userData, { headless: true });

  try {
    await page.goto(videoUrl, { waitUntil: 'domcontentloaded', timeout: 20000 });
    await page.waitForTimeout(1500);

    // Try __UNIVERSAL_DATA_FOR_REHYDRATION__ first
    const data = await extractRehydrationData(page);
    if (data) {
      const scope = data?.__DEFAULT_SCOPE__;
      const itemStruct = scope?.['webapp.video-detail']?.itemInfo?.itemStruct;
      if (itemStruct) {
        const stats = itemStruct.stats || itemStruct.statistics || {};
        return {
          likes: _safeInt(stats.diggCount ?? stats.likeCount) ?? post.likes,
          comments: _safeInt(stats.commentCount) ?? post.comments,
          views: _safeInt(stats.playCount ?? stats.viewCount) ?? post.views,
          shares: _safeInt(stats.shareCount) ?? post.shares,
          saves: _safeInt(stats.collectCount) ?? post.saves,
        };
      }
    }

    // Fallback: SIGI_STATE
    const sigi = await extractSigiState(page);
    if (sigi && videoId) {
      const item = sigi.ItemModule?.[videoId];
      if (item) {
        const stats = item.stats || item.statistics || {};
        return {
          likes: _safeInt(stats.diggCount ?? stats.likeCount) ?? post.likes,
          comments: _safeInt(stats.commentCount) ?? post.comments,
          views: _safeInt(stats.playCount ?? stats.viewCount) ?? post.views,
          shares: _safeInt(stats.shareCount) ?? post.shares,
          saves: _safeInt(stats.collectCount) ?? post.saves,
        };
      }
    }

    throw new Error('Could not extract video metrics from page');
  } finally {
    try { await context.close(); } catch (_) {}
  }
}

// _safeInt moved to ../shared/_safe-int (DEEP-045): one shared, Math.trunc, null-preserving.

async function refreshTwitter(post, config) {
  const { ApifyClient } = require('apify-client');

  if (!config.apifyToken) throw new Error('Apify token required for Twitter refresh');
  if (!post.url) throw new Error('No post URL');

  logger.info(`Twitter post-refresh: fetching ${post.url}`);
  const client = new ApifyClient({ token: config.apifyToken });

  const run = await client.actor('apidojo/tweet-scraper-v2').call({
    startUrls: [{ url: post.url }],
    maxItems: 1,
  }, { waitSecs: 0 });

  const startTime = Date.now();
  while (true) {
    const runInfo = await client.run(run.id).get();
    if (runInfo.status === 'SUCCEEDED') break;
    if (runInfo.status === 'FAILED' || runInfo.status === 'ABORTED' || runInfo.status === 'TIMED-OUT') {
      throw new Error(`Twitter refresh failed: ${runInfo.status}`);
    }
    if (Date.now() - startTime > 60000) {
      await client.run(run.id).abort();
      throw new Error('Twitter refresh timed out');
    }
    await new Promise(r => setTimeout(r, 2000));
  }

  const { items } = await client.dataset(run.defaultDatasetId).listItems();
  const item = items?.[0];
  if (!item) throw new Error('Twitter returned no data');

  return {
    likes: item.favorite_count ?? item.favouriteCount ?? item.likeCount ?? post.likes,
    comments: item.reply_count ?? item.replyCount ?? post.comments,
    views: item.view_count ?? item.viewCount ?? post.views,
    shares: item.retweet_count ?? item.retweetCount ?? post.shares,
  };
}

module.exports = { refreshPost };
