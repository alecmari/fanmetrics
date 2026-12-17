'use strict';

// TRAILER SEAM — desktop-side collection.
// This module is part of the desktop collector "trailer": it is bolted on, not
// welded in, and is REMOVED WHOLESALE when server-side collection lands.
// Replaced by: Supabase Vault token custody + pg_cron refresh + server-side
// collectors, reached only through the versioned HTTP client.
// Rule: docs/alpha/INTERNAL-OPERATIONAL-PLAN.md (Trailer Contract, seam markers).

const client = require('../../electron/bluesky/client');
const { resolveFollowerCount } = require('./resolve-followers');

// HARD-053: derive the public bsky.app permalink from an AT URI + handle.
// AT URI shape: at://<did>/app.bsky.feed.post/<rkey>. The web permalink is
// https://bsky.app/profile/<handle>/post/<rkey>. Returns '' if the rkey can't
// be extracted (never a misleading link).
function _bskyPermalink(atUri, handle) {
  if (typeof atUri !== 'string' || !atUri.startsWith('at://') || !handle) return '';
  const rkey = atUri.split('/').pop();
  if (!rkey || rkey.includes(':')) return '';
  return `https://bsky.app/profile/${handle}/post/${rkey}`;
}

async function scrape(config) {
  // SHARED-2: isConfigured() guard before any network call.
  // Bluesky is keyless so this always returns true; the guard follows the
  // house pattern and makes the contract explicit.
  if (!client.isConfigured()) {
    throw new Error('BLUESKY_NOT_CONFIGURED — public AppView unavailable');
  }

  const signal = config.signal;
  const rawUsername = (config.platform.username || config.platform.handle || '').replace(/^@/, '');
  const handle = rawUsername.includes('.') ? rawUsername : `${rawUsername}.bsky.social`;

  if (signal?.aborted) throw Object.assign(new Error('Scrape cancelled'), { code: 'CANCELLED' });

  // Fetch profile (followers, following, total posts)
  const profileResult = await client.getProfile(handle);
  if (profileResult.error) {
    throw new Error(`bluesky_${profileResult.error}: profile fetch failed`);
  }

  if (signal?.aborted) throw Object.assign(new Error('Scrape cancelled'), { code: 'CANCELLED' });

  // Fetch recent posts
  const maxPosts = config.maxPosts || 20;
  const feedResult = await client.getAuthorFeed(handle, maxPosts);
  if (feedResult.error) {
    throw new Error(`bluesky_${feedResult.error}: feed fetch failed`);
  }

  // Map profile data
  const { value: followers, known: hasKnownFollowers } = resolveFollowerCount([
    profileResult.followersCount,
  ]);

  // HARD-053/018: client.js already returns null for an unavailable count, so
  // coalesce with ?? null (not || 0) to keep the honest "unavailable" value and
  // avoid clobbering a real prior count via DO UPDATE.
  const following = profileResult.followsCount ?? null;
  const totalPosts = profileResult.postsCount ?? null;

  // Fetch top comments for up to 5 posts via getPostThread (BS-VAL-3 / §4.6 optional NEW).
  // Only attempt for posts that have at least one reply to keep the request count minimal.
  const TOP_COMMENT_POSTS = 5;
  const postsRaw = (feedResult.posts || []).slice(0, maxPosts);
  const threadMap = {};
  for (let i = 0; i < Math.min(postsRaw.length, TOP_COMMENT_POSTS); i++) {
    const p = postsRaw[i];
    if (!p.uri || p.replyCount === 0) continue;
    if (signal && signal.aborted) break;
    const threadResult = await client.getPostThread(p.uri, 5);
    if (!threadResult.error && Array.isArray(threadResult.comments)) {
      threadMap[p.uri] = threadResult.comments;
    }
  }

  // Map posts to standard envelope
  const recentPosts = postsRaw.map((p) => {
    if (!p.uri) {
      return null;
    }
    return {
      id: p.uri,
      caption: (p.text || '').substring(0, 200),
      date: p.createdAt || '',
      likes: p.likeCount ?? 0,
      comments: p.replyCount ?? 0,
      views: 0, // Bluesky has no view metric (platform limitation)
      shares: p.repostCount ?? 0,
      // HARD-053: Bluesky has no save concept — honest null, not a fabricated 0.
      saves: null,
      quote_count: typeof p.quoteCount === 'number' ? p.quoteCount : 0,
      // HARD-053: derive the public permalink from the AT URI + handle so
      // post-detail can offer "Open original".
      url: _bskyPermalink(p.uri, handle),
      top_comments: threadMap[p.uri] || [],
    };
  }).filter(Boolean).slice(0, maxPosts);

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
    platform: 'Bluesky',
    followers,
    // Stamp provenance rank: exact API value (rank 4) or unresolvable (rank 0).
    // PARITY-CRITERIA §0.1: Bluesky(non-null) → 'exact'; null/drifted → 'unknown'.
    followers_source: hasKnownFollowers ? 'exact' : 'unknown',
    following,
    total_posts: totalPosts,
    avg_likes_recent: avgLikes,
    avg_comments_recent: avgComments,
    avg_views_recent: avgViews,
    recent_posts_sampled: postCount,
    profile_url: `https://bsky.app/profile/${handle}`,
    recent_posts: recentPosts,
  };
}

module.exports = { scrape };
