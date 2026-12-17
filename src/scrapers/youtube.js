// TRAILER SEAM — desktop-side collection.
// This module is part of the desktop collector "trailer": it is bolted on, not
// welded in, and is REMOVED WHOLESALE when server-side collection lands.
// Replaced by: Supabase Vault token custody + pg_cron refresh + server-side
// collectors, reached only through the versioned HTTP client.
// Rule: docs/alpha/INTERNAL-OPERATIONAL-PLAN.md (Trailer Contract, seam markers).

const { youtube: youtubeApi } = require('@googleapis/youtube');
const logger = require('../utils/logger');

// ── Official Analytics-API client (Track B / WU-B7) ───────────────────────────
// Loaded lazily so this scraper module can be required without the electron
// runtime present (the client itself lazily requires electron/secret-store).
// The Analytics path COEXISTS with the existing Data-API-key path and the Studio
// CSV parser (source:'imported') — they are distinguished by distinct source
// values, never replaced. When a channel is connected (refresh token in the
// google secret-store namespace) the subscriber count is taken as an exact
// Analytics value and the snapshot stamps followers_source:'exact' (rank-4 —
// NEVER 'api', which is absent from SOURCE_RANK and would rank 0; see
// PARITY-CRITERIA §0.3 / TRACK-B §3.1 / §1.4 watch item).
function _loadAnalyticsClient() {
  try {
    return require('../../electron/youtube/analytics-client');
  } catch (_) {
    return null;
  }
}

function checkAborted(signal) {
  if (signal?.aborted) throw Object.assign(new Error('Scrape cancelled'), { code: 'CANCELLED' });
}

// Google API client surfaces error `reason` in several places depending on
// transport: direct `e.errors[0].reason`, nested inside the HTTP response
// body at `e.response.data.error.errors[0].reason`, or on the JSON error
// object itself. Walk every known slot so we never misclassify a per-video
// "commentsDisabled" as a fatal scrape failure.
function extractGoogleErrorReason(err) {
  if (!err || typeof err !== 'object') return '';
  const candidates = [
    err.errors?.[0]?.reason,
    err.response?.data?.error?.errors?.[0]?.reason,
    err.response?.data?.error?.status,
    err.data?.error?.errors?.[0]?.reason,
    err.error?.errors?.[0]?.reason,
    err.reason,
  ];
  for (const c of candidates) {
    if (typeof c === 'string' && c) return c;
  }
  return '';
}

// Message-text fallback: some error paths carry the reason only in the
// human-readable message (e.g. "The video identified by the videoId
// parameter has disabled comments."). Keep this conservative — only patterns
// we can confidently classify.
function classifyByMessage(message) {
  const m = String(message || '').toLowerCase();
  if (m.includes('disabled comments') || m.includes('comments are disabled')) return 'commentsDisabled';
  if (m.includes('video not found') || m.includes('videonotfound')) return 'videoNotFound';
  return '';
}

const NON_FATAL_COMMENT_REASONS = new Set([
  'commentsDisabled',
  'videoNotFound',
  'commentsNotAvailable', // undocumented but observed for private videos
]);

const FATAL_REASONS = new Set([
  'quotaExceeded',
  'rateLimitExceeded',
  'userRateLimitExceeded',
  'keyInvalid',
  'forbidden',
  'dailyLimitExceeded',
  'accessNotConfigured',
  'authError',
]);

// Parse an ISO 8601 duration ("PT1M5S", "PT45S", "PT1H2M3S") to seconds.
// Returns null when the string is missing/unparseable so callers don't treat an
// unknown duration as 0 (which would mislabel every video a Short).
function parseIsoDurationSeconds(iso) {
  if (!iso || typeof iso !== 'string') return null;
  const m = iso.match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/);
  if (!m) return null;
  const h = parseInt(m[1] || '0', 10);
  const min = parseInt(m[2] || '0', 10);
  const s = parseInt(m[3] || '0', 10);
  return h * 3600 + min * 60 + s;
}

// Classify a YouTube video object as a Short vs a long-form video.
// A Short is the vertical, <=60s format YouTube surfaces under /shorts/. The
// Data API doesn't expose a "isShort" flag, so we infer it from the canonical
// signals available: a URL containing "/shorts/" (definitive) and/or a duration
// strictly under 60 seconds. Unknown durations default to 'video' (long-form)
// rather than guessing Short.
function classifyYouTubeType(video) {
  const url = String(video?.url || '');
  if (url.includes('/shorts/')) return 'short';
  const seconds = parseIsoDurationSeconds(video?.duration);
  if (seconds != null && seconds > 0 && seconds < 60) return 'short';
  return 'video';
}

async function scrape(config) {
  if (!config.youtubeApiKey) throw new Error('YouTube API key is required');
  const signal = config.signal;
  const youtube = youtubeApi({ version: 'v3', auth: config.youtubeApiKey });
  // Accept either a UC-prefixed channel id or a @handle/username. The drawer
  // collects handles under `username`, so fall back to that when channelId
  // isn't explicitly set.
  const channelRef = (config.platform.channelId || config.platform.username || '').trim();
  if (!channelRef) {
    throw new Error('YouTube: channel handle or ID is required — set one in the artist drawer.');
  }

  logger.info(`YouTube: fetching channel data for ${channelRef}`);

  checkAborted(signal);
  const channelParams = { part: 'statistics,snippet' };
  if (channelRef.startsWith('UC')) {
    channelParams.id = channelRef;
  } else {
    channelParams.forHandle = channelRef.replace(/^@/, '');
  }

  const channelRes = await youtube.channels.list(channelParams);
  const channel = channelRes.data.items?.[0];

  if (!channel) {
    throw new Error(`YouTube channel not found: ${channelRef}`);
  }

  const stats = channel.statistics;
  const resolvedChannelId = channel.id;
  const profileUrl = channel.snippet?.customUrl
    ? `https://youtube.com/${channel.snippet.customUrl}`
    : `https://youtube.com/channel/${resolvedChannelId}`;

  checkAborted(signal);
  logger.info('YouTube: fetching recent videos');
  // 3.2.0 (Gemini B.5): the Data API caps `maxResults` at 50 per
  // search.list call. The app exposes maxPosts up to 200, which used to
  // crash the entire scrape with a 400 Bad Request. Page through the
  // results in chunks of 50 until we have what was asked for, the channel
  // runs out, or we hit a defensive iteration cap.
  const requested = Math.max(1, Number(config.maxPosts) || 20);
  const MAX_PAGES = 8; // 8 × 50 = 400 videos absolute upper bound
  const videoIds = [];
  let pageToken;
  for (let page = 0; page < MAX_PAGES && videoIds.length < requested; page += 1) {
    checkAborted(signal);
    const pageRes = await youtube.search.list({
      part: 'id',
      channelId: resolvedChannelId,
      order: 'date',
      maxResults: Math.min(50, requested - videoIds.length),
      type: 'video',
      ...(pageToken ? { pageToken } : {}),
    });
    for (const item of (pageRes.data.items || [])) {
      if (item.id?.videoId) videoIds.push(item.id.videoId);
      if (videoIds.length >= requested) break;
    }
    pageToken = pageRes.data.nextPageToken;
    if (!pageToken) break;
  }

  let avgLikes = 0;
  let avgComments = 0;
  let avgViews = 0;
  let videoCount = 0;

  let recentPosts = [];

  if (videoIds.length > 0) {
    checkAborted(signal);
    // 3.2.0 (Gemini B.5): videos.list also caps `id` to 50 per call.
    // Chunk the ids and concatenate the responses so the scrape stays
    // intact when the user asks for >50 posts.
    const videos = [];
    for (let i = 0; i < videoIds.length; i += 50) {
      checkAborted(signal);
      const chunk = videoIds.slice(i, i + 50);
      const videosRes = await youtube.videos.list({
        // contentDetails carries `duration` (ISO 8601) — needed to tell a
        // <60s Short from a long-form video for the short-form/Reels bucket.
        part: 'statistics,snippet,contentDetails',
        id: chunk.join(','),
      });
      if (Array.isArray(videosRes.data.items)) videos.push(...videosRes.data.items);
    }
    videoCount = videos.length;

    // Build the post objects first (cheap, no I/O), preserving channel order.
    // Comment fetching is the expensive part — up to ~50 commentThreads.list
    // round-trips that were previously issued one-at-a-time inside this loop,
    // adding seconds of serial latency to a manual refresh (scraper-efficiency-14).
    for (const v of videos) {
      checkAborted(signal);

      // Best static thumbnail, highest resolution first. Not every video has
      // maxres/standard, so fall through to the always-present default.
      const thumbs = v.snippet?.thumbnails || {};
      const cover = thumbs.maxres?.url
        || thumbs.standard?.url
        || thumbs.high?.url
        || thumbs.medium?.url
        || thumbs.default?.url
        || '';

      const url = `https://youtube.com/watch?v=${v.id}`;
      // Tag Shorts as 'short' (short-form/Reels bucket) and long-form clips as
      // 'video'. Detected from the /shorts/ URL marker and/or a sub-60s duration.
      const type = classifyYouTubeType({ url, duration: v.contentDetails?.duration });

      recentPosts.push({
        id: v.id,
        title: (v.snippet?.title || '').substring(0, 200),
        caption: (v.snippet?.title || '').substring(0, 200),
        description: (v.snippet?.description || '').substring(0, 500),
        date: v.snippet?.publishedAt || '',
        type,
        likes: parseInt(v.statistics?.likeCount || '0', 10),
        comments: parseInt(v.statistics?.commentCount || '0', 10),
        views: parseInt(v.statistics?.viewCount || '0', 10),
        url,
        ...(cover ? { cover } : {}),
        top_comments: [],
      });
    }

    // Fetch top comments. Skip videos with commentCount === 0 entirely — there
    // is nothing to fetch, so we spend zero quota and zero round-trips on them.
    // The rest are fanned out with a bounded concurrency so the wall-clock cost
    // is ~(N/limit) round-trips instead of N serial ones, while staying well
    // under the API's 100-units/s burst (scraper-efficiency-14). Posts default
    // to top_comments:[], so a skipped/failed fetch needs no further work.
    const COMMENT_FETCH_CONCURRENCY = 12;
    const commentTargets = recentPosts.filter((p) => p.comments > 0);
    let fetchIndex = 0;
    const fetchOne = async (post) => {
      checkAborted(signal);
      try {
        const commentsRes = await youtube.commentThreads.list({
          part: 'snippet',
          videoId: post.id,
          order: 'relevance',
          maxResults: 5,
        });
        post.top_comments = (commentsRes.data.items || []).map((c) => ({
          user: c.snippet?.topLevelComment?.snippet?.authorDisplayName || '',
          text: (c.snippet?.topLevelComment?.snippet?.textDisplay || '').substring(0, 200),
          likes: c.snippet?.topLevelComment?.snippet?.likeCount || 0,
        }));
      } catch (e) {
        if (e && e.code === 'CANCELLED') throw e;
        const extracted = extractGoogleErrorReason(e);
        const reason = extracted || classifyByMessage(e && e.message) || '';
        if (NON_FATAL_COMMENT_REASONS.has(reason)) {
          // Per-video comment failure (disabled / private / not found). Leave
          // top_comments empty and keep scraping the rest of the channel — a
          // single video shouldn't abort the whole run.
          logger.info(`[youtube] Skipping comments for video ${post.id} (reason: ${reason})`);
        } else if (FATAL_REASONS.has(reason)) {
          // Real key/quota/config issue — surface to the caller.
          logger.error(`[youtube] Fatal API error (reason: ${reason}): ${e.message}`);
          throw e;
        } else {
          // Unknown comments-endpoint error. The channel-level scrape already
          // succeeded; dropping comments for one video beats failing the
          // whole run when we don't understand the error.
          logger.warn(`[youtube] Skipping comments for video ${post.id} (unknown reason: ${reason || 'unclassified'}): ${e.message}`);
        }
      }
    };
    // Worker pool: each worker pulls the next target until the queue drains.
    // A fatal error thrown by fetchOne rejects its worker, and Promise.all
    // surfaces it — preserving the original "fatal reason aborts the run".
    const worker = async () => {
      while (true) {
        const i = fetchIndex++;
        if (i >= commentTargets.length) break;
        await fetchOne(commentTargets[i]);
      }
    };
    if (commentTargets.length > 0) {
      const workerCount = Math.min(COMMENT_FETCH_CONCURRENCY, commentTargets.length);
      await Promise.all(Array.from({ length: workerCount }, () => worker()));
    }

    if (videoCount > 0) {
      avgViews = recentPosts.reduce((sum, p) => sum + p.views, 0) / videoCount;
      avgLikes = recentPosts.reduce((sum, p) => sum + p.likes, 0) / videoCount;
      avgComments = recentPosts.reduce((sum, p) => sum + p.comments, 0) / videoCount;
    }
  }

  // Channel avatar — prefer the largest thumbnail variant available.
  const channelThumbs = channel.snippet?.thumbnails || {};
  const avatar = channelThumbs.high?.url
    || channelThumbs.medium?.url
    || channelThumbs.default?.url
    || '';

  const result = {
    platform: 'YouTube',
    followers: parseInt(stats.subscriberCount || '0', 10),
    following: 0,
    total_posts: parseInt(stats.videoCount || '0', 10),
    avg_likes_recent: avgLikes,
    avg_comments_recent: avgComments,
    avg_views_recent: avgViews,
    recent_posts_sampled: videoCount,
    profile_url: profileUrl,
    recent_posts: recentPosts,
    ...(avatar ? { avatar } : {}),
  };

  // ── Analytics-API coexistence (WU-B7) ───────────────────────────────────────
  // When THIS channel is OAuth-connected, stamp the snapshot as an exact,
  // API-grade follower source so choosePreferredEntry keeps it over any stale
  // rounded same-day entry. We stamp 'exact' (rank-4) — the channel-scoped
  // Analytics subscriber count is exact and 'api' is not in SOURCE_RANK. The
  // Data-API subscriber count above is already exact, so the value is unchanged;
  // the stamp only fixes provenance ranking. Best-effort + never fatal: a client
  // hiccup leaves the legacy (unstamped) result intact.
  stampAnalyticsProvenance(result, resolvedChannelId, config);

  return result;
}

/**
 * Stamp followers_source:'exact' on the result when the channel is OAuth-connected
 * via the Analytics client. Mutates `result` in place. Never throws. Exposed +
 * dependency-injectable (config.__analyticsClient) so the unit test can drive the
 * connected vs unconnected branches without the electron runtime.
 *
 * @param {object} result - the scraper-result envelope.
 * @param {string} resolvedChannelId - the UC… id resolved from the channel lookup.
 * @param {object} config - scraper config (carries platform + optional injected client).
 * @returns {object} the same result.
 */
function stampAnalyticsProvenance(result, resolvedChannelId, config = {}) {
  try {
    const client = config.__analyticsClient || _loadAnalyticsClient();
    if (!client || typeof client.isConfigured !== 'function') return result;
    // Prefer the explicit channelId from config, else the resolved UC id.
    const channelId = (config.platform && config.platform.channelId) || resolvedChannelId;
    if (channelId && client.isConfigured(channelId)) {
      // Exact, API-grade subscriber count — rank-4 provenance (NEVER 'api').
      result.followers_source = 'exact';
    }
  } catch (_) {
    /* provenance stamp is best-effort; never fail the run for it */
  }
  return result;
}

module.exports = {
  scrape,
  stampAnalyticsProvenance,
  extractGoogleErrorReason,
  classifyByMessage,
  parseIsoDurationSeconds,
  classifyYouTubeType,
  NON_FATAL_COMMENT_REASONS,
  FATAL_REASONS,
};
