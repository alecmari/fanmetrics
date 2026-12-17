'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// Bluesky AppView connector (public keyless) — WU-B8 / TRACK-B §4.6
// ─────────────────────────────────────────────────────────────────────────────
// Public AppView API to `public.api.bsky.app` (keyless, no auth required).
// Returns follower/engagement data; no credential storage or refresh needed.
//
// HARD RULES (WU-B0f pattern):
//   • Never throws to callers — every public fn resolves to data or { error: '<code>' }
//   • Uses electron/connectors/fetch.js (never logs secrets, 15s timeout)
//   • Returns standard envelope shape for src/scrapers/bluesky.js consumption
// ─────────────────────────────────────────────────────────────────────────────

const { _fetchWithTimeout } = require('../connectors/fetch');

const APPVIEW_BASE = 'https://public.api.bsky.app/xrpc';
const REQUEST_TIMEOUT_MS = 15_000;

/**
 * Returns true — Bluesky AppView is always available (keyless public API).
 * @returns {boolean}
 */
function isConfigured() {
  return true;
}

/**
 * Fetch a Bluesky profile via app.bsky.actor.getProfile (AppView).
 * Never throws; resolves to { followersCount, followsCount, postsCount, handle, displayName }
 * or { error: '<code>' }.
 *
 * @param {string} handle - Bluesky handle (e.g., 'eliasthorne.bsky.social')
 * @returns {Promise<{followersCount?:number, followsCount?:number, postsCount?:number, handle?:string, displayName?:string} | {error:string}>}
 */
async function getProfile(handle) {
  if (!handle || typeof handle !== 'string') {
    return { error: 'bluesky_invalid_handle' };
  }

  const url = `${APPVIEW_BASE}/app.bsky.actor.getProfile?actor=${encodeURIComponent(
    handle,
  )}`;
  const result = await _fetchWithTimeout(url, { timeoutMs: REQUEST_TIMEOUT_MS });

  if (result.error) {
    return { error: result.error === 'timeout' ? 'bluesky_timeout' : 'bluesky_network_error' };
  }

  if (!result.ok) {
    // Handle common non-2xx responses
    if (result.status === 404) {
      return { error: 'bluesky_not_found' };
    }
    if (result.status === 429) {
      return { error: 'bluesky_rate_limited' };
    }
    if (result.status >= 500) {
      return { error: 'bluesky_server_error' };
    }
    return { error: `bluesky_http_${result.status}` };
  }

  const profile = result.json || {};
  return {
    followersCount: typeof profile.followersCount === 'number' ? profile.followersCount : null,
    followsCount: typeof profile.followsCount === 'number' ? profile.followsCount : null,
    postsCount: typeof profile.postsCount === 'number' ? profile.postsCount : null,
    handle: profile.handle || handle,
    displayName: profile.displayName || '',
  };
}

/**
 * Fetch direct replies for a post via app.bsky.feed.getPostThread (AppView).
 * Returns top N replies (by likeCount) as top_comments entries. Never throws.
 *
 * Resolves to { comments: [ { id, user, text, likes } ] }
 * or { error: '<code>' }.
 *
 * @param {string} uri - AT Protocol URI of the post (e.g. 'at://did:plc:.../app.bsky.feed.post/...')
 * @param {number} [maxComments=5] - max top-level replies to return
 * @returns {Promise<{comments?:Array, error?:string}>}
 */
async function getPostThread(uri, maxComments = 5) {
  if (!uri || typeof uri !== 'string') {
    return { error: 'bluesky_invalid_uri' };
  }

  const params = new URLSearchParams({ uri, depth: '1' });
  const url = `${APPVIEW_BASE}/app.bsky.feed.getPostThread?${params.toString()}`;
  const result = await _fetchWithTimeout(url, { timeoutMs: REQUEST_TIMEOUT_MS });

  if (result.error) {
    return { error: result.error === 'timeout' ? 'bluesky_timeout' : 'bluesky_network_error' };
  }

  if (!result.ok) {
    if (result.status === 404) return { error: 'bluesky_not_found' };
    if (result.status === 429) return { error: 'bluesky_rate_limited' };
    if (result.status >= 500) return { error: 'bluesky_server_error' };
    return { error: `bluesky_http_${result.status}` };
  }

  const thread = (result.json && result.json.thread) || {};
  const replies = Array.isArray(thread.replies) ? thread.replies : [];

  // Extract direct replies: each item is a threadViewPost with a .post property
  const comments = replies
    .filter((r) => r && r.post && r.post.record)
    .map((r) => ({
      id: r.post.uri || '',
      user: (r.post.author && r.post.author.handle) || '',
      text: (r.post.record && r.post.record.text) || '',
      likes: typeof r.post.likeCount === 'number' ? r.post.likeCount : 0,
    }))
    // Sort descending by likes so the most-liked replies surface first
    .sort((a, b) => b.likes - a.likes)
    .slice(0, maxComments);

  return { comments };
}

/**
 * Fetch an author's recent posts via app.bsky.feed.getAuthorFeed (AppView).
 * Assembles up to maxPosts by following cursors. Never throws.
 *
 * Resolves to { posts: [ { uri, text, createdAt, likeCount, replyCount, repostCount, quoteCount } ], ... }
 * or { error: '<code>' }.
 *
 * @param {string} actor - Bluesky DID or handle
 * @param {number} [maxPosts=20] - max posts to return
 * @returns {Promise<{posts?:Array, error?:string}>}
 */
async function getAuthorFeed(actor, maxPosts = 20) {
  if (!actor || typeof actor !== 'string') {
    return { error: 'bluesky_invalid_actor' };
  }

  const posts = [];
  let cursor = null;
  const limit = 100; // AppView allows up to 100 per page

  // Assemble posts across pages until we have enough or hit an error.
  while (posts.length < maxPosts) {
    const params = new URLSearchParams({ actor, limit: Math.min(limit, maxPosts - posts.length) });
    if (cursor) {
      params.append('cursor', cursor);
    }

    const url = `${APPVIEW_BASE}/app.bsky.feed.getAuthorFeed?${params.toString()}`;
    const result = await _fetchWithTimeout(url, { timeoutMs: REQUEST_TIMEOUT_MS });

    if (result.error) {
      // Transient on first page = hard error; after first page, partial is ok.
      if (posts.length === 0) {
        return { error: result.error === 'timeout' ? 'bluesky_timeout' : 'bluesky_network_error' };
      }
      // Otherwise fall through with what we have.
      break;
    }

    if (!result.ok) {
      if (posts.length === 0) {
        if (result.status === 404) {
          return { error: 'bluesky_not_found' };
        }
        if (result.status === 429) {
          return { error: 'bluesky_rate_limited' };
        }
        if (result.status >= 500) {
          return { error: 'bluesky_server_error' };
        }
        return { error: `bluesky_http_${result.status}` };
      }
      break;
    }

    const feed = result.json || {};
    const feedPosts = feed.feed || [];

    if (!feedPosts.length) {
      break;
    }

    // Extract post data (stored in post.post.* or post.* depending on response shape)
    for (const feedItem of feedPosts) {
      if (posts.length >= maxPosts) break;
      const post = feedItem.post || feedItem;
      if (!post) continue;
      posts.push({
        uri: post.uri || null,
        text: post.record?.text || post.text || '',
        createdAt: post.record?.createdAt || post.createdAt || '',
        likeCount: typeof post.likeCount === 'number' ? post.likeCount : 0,
        replyCount: typeof post.replyCount === 'number' ? post.replyCount : 0,
        repostCount: typeof post.repostCount === 'number' ? post.repostCount : 0,
        quoteCount: typeof post.quoteCount === 'number' ? post.quoteCount : 0,
      });
    }

    cursor = feed.cursor;
    if (!cursor) break;
  }

  return { posts: posts.slice(0, maxPosts) };
}

module.exports = {
  isConfigured,
  getProfile,
  getAuthorFeed,
  getPostThread,
};
