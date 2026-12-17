// TRAILER SEAM — desktop-side collection.
// This module is part of the desktop collector "trailer": it is bolted on, not
// welded in, and is REMOVED WHOLESALE when server-side collection lands.
// Replaced by: Supabase Vault token custody + pg_cron refresh + server-side
// collectors, reached only through the versioned HTTP client.
// Rule: docs/alpha/INTERNAL-OPERATIONAL-PLAN.md (Trailer Contract, seam markers).

const { ApifyClient } = require('apify-client');
const crypto = require('crypto');
const logger = require('../utils/logger');
const { resolveFollowerCount } = require('./resolve-followers');

const TIMEOUT_MS = 90_000;
function checkAborted(signal) {
  if (signal?.aborted) throw Object.assign(new Error('Scrape cancelled'), { code: 'CANCELLED' });
}

async function runActor(client, actorId, input, signal) {
  checkAborted(signal);
  const run = await client.actor(actorId).call(input, { waitSecs: 0 });

  // If signal fires while polling, abort the Apify actor to save credits
  const abortHandler = () => { client.run(run.id).abort().catch(() => {}); };
  if (signal) signal.addEventListener('abort', abortHandler, { once: true });

  try {
    const startTime = Date.now();

    while (true) {
      checkAborted(signal);
      const runInfo = await client.run(run.id).get();
      if (runInfo.status === 'SUCCEEDED') break;
      if (runInfo.status === 'FAILED' || runInfo.status === 'ABORTED' || runInfo.status === 'TIMED-OUT') {
        throw new Error(`Actor ${actorId} finished with status: ${runInfo.status}`);
      }
      if (Date.now() - startTime > TIMEOUT_MS) {
        await client.run(run.id).abort();
        throw new Error('Actor timeout: Twitter exceeded 90s');
      }
      await new Promise((r) => setTimeout(r, 3000));
    }

    checkAborted(signal);
    const { items } = await client.dataset(run.defaultDatasetId).listItems();
    return items;
  } finally {
    if (signal) signal.removeEventListener('abort', abortHandler);
  }
}

function _deriveTweetId(post) {
  if (post.id_str) return post.id_str;
  if (post.id) return String(post.id);
  // Derive a deterministic pseudo-ID from content (last resort)
  const key = `${post.author_id || post.username || ''}|${post.created_at || ''}|${(post.text || '').slice(0, 64)}`;
  if (!key.trim() || key === '||') return null;
  return crypto.createHash('sha1').update(key).digest('hex').slice(0, 16);
}

async function scrape(config) {
  if (!config.apifyToken) throw new Error('Apify API token is required');
  const signal = config.signal;
  const client = new ApifyClient({ token: config.apifyToken });
  const username = config.platform.username;

  logger.info(`Twitter: fetching data for ${username}`);
  checkAborted(signal);
  const items = await runActor(client, 'apidojo/twitter-user-scraper', {
    startUrls: [{ url: `https://twitter.com/${username}` }],
    tweetsDesired: config.maxPosts,
  }, signal);

  if (!items || !items.length) {
    throw new Error('Twitter scraper returned 0 results');
  }

  const firstWithMeta = items.find((item) => item.user || item.author || item.follower_count != null);
  const meta = firstWithMeta?.user || firstWithMeta?.author || firstWithMeta || {};

  // Do NOT coerce an unresolved follower count to 0: a drifted meta shape that
  // exposes no recognized follower field would otherwise persist a fake 0
  // (rounded tier) that can clobber a real prior count. A legitimately reported
  // value — including an explicit 0 for a brand-new account — is preserved.
  const { value: followers, known: hasKnownFollowers } = resolveFollowerCount([
    meta.follower_count, meta.followers_count, meta.followersCount,
  ]);
  // HARD-052/018: never fabricate 0 for missing profile counts. A drifted actor
  // shape that exposes no following/post-count field must emit null (honest
  // "unavailable"), not a 0 that could clobber a real prior value via DO UPDATE.
  const following = meta.following_count ?? meta.friends_count ?? meta.followingCount ?? null;
  const totalPosts = meta.tweet_count ?? meta.statuses_count ?? meta.tweetsCount ?? null;

  const posts = items.filter((item) => item.id || item.id_str || item.text || item.full_text);

  const recentPosts = posts.map((p) => {
    const id = _deriveTweetId(p);
    if (!id) {
      logger.warn('[twitter] Post has no ID and no content for derivation — dropping');
      return null;
    }
    // HARD-052/018: a drifted actor shape that omits a metric must surface null
    // (honest "not collected"), never a fabricated 0. `?? null` only falls
    // through on absent fields; a real reported 0 is preserved.
    const isVideo = Boolean(
      p.type === 'video' || p.is_video || p.video_url ||
      (Array.isArray(p.media) && p.media.some((m) => m && (m.type === 'video' || m.type === 'animated_gif')))
    );
    return {
      id,
      caption: (p.text || p.full_text || '').substring(0, 200),
      date: p.date || p.created_at || p.createdAt || '',
      ...(isVideo ? { type: 'video' } : {}),
      likes: p.favorite_count ?? p.favouriteCount ?? p.likeCount ?? null,
      comments: p.reply_count ?? p.replyCount ?? null,
      views: p.view_count ?? p.viewCount ?? p.views?.count ?? null,
      shares: p.retweet_count ?? p.retweetCount ?? null,
      saves: null,
      url: p.url || (p.id_str ? `https://twitter.com/${username}/status/${p.id_str}` : ''),
      top_comments: [],
    };
  }).filter(Boolean);

  const postCount = recentPosts.length;
  let avgLikes = 0;
  let avgComments = 0;
  let avgViews = 0;

  if (postCount > 0) {
    // HARD-052/018: metric fields may now be null (uncollected). Treat null as 0
    // for the recent-engagement average so a missing metric doesn't NaN the mean.
    avgLikes = recentPosts.reduce((sum, p) => sum + (p.likes ?? 0), 0) / postCount;
    avgComments = recentPosts.reduce((sum, p) => sum + (p.comments ?? 0), 0) / postCount;
    avgViews = recentPosts.reduce((sum, p) => sum + (p.views ?? 0), 0) / postCount;
  }

  return {
    platform: 'Twitter',
    followers,
    // Mirror the Twitch pattern: when the count is unresolved, mark provenance
    // 'unknown' (null followers + lowest tier) instead of emitting a fake 0.
    ...(hasKnownFollowers ? {} : { followers_source: 'unknown' }),
    following,
    total_posts: totalPosts,
    avg_likes_recent: avgLikes,
    avg_comments_recent: avgComments,
    avg_views_recent: avgViews,
    recent_posts_sampled: postCount,
    profile_url: `https://twitter.com/${username}`,
    recent_posts: recentPosts,
  };
}

module.exports = { scrape };
