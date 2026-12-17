// TRAILER SEAM — desktop-side collection.
// This module is part of the desktop collector "trailer": it is bolted on, not
// welded in, and is REMOVED WHOLESALE when server-side collection lands.
// Replaced by: Supabase Vault token custody + pg_cron refresh + server-side
// collectors, reached only through the versioned HTTP client.
// Rule: docs/alpha/INTERNAL-OPERATIONAL-PLAN.md (Trailer Contract, seam markers).

// src/scrapers/facebook-graph.js
//
// Thin wrapper around Facebook Graph API v18 for the "exact followers"
// path (Bug 6.5). The DOM-scrape path is fundamentally rounded (aria-label
// reads "13K followers" and parseMetric inflates that to 13_000 — never to
// the real 13_487). When the user has a Page Access Token configured, we
// hit `/v18.0/{page-id}?fields=followers_count,fan_count,name` instead so
// the dashboard surfaces the exact integer.
//
// Personal profiles do NOT have a Graph API equivalent — there's no way
// to read a personal profile's exact followers from the platform. Those
// pages fall through to the manual-entry override (also Bug 6.5).
//
// Error handling: a Graph API error is surfaced verbatim to the caller as
// an Error object. The caller decides whether to retry, fall back to DOM,
// or fail loudly — this module never silently swallows.

'use strict';

const GRAPH_BASE = 'https://graph.facebook.com/v18.0';

/**
 * Fetch exact follower counts for a Facebook Page.
 *
 * @param {string} pageId   handle (e.g. 'eliasthornemusic') or numeric page ID
 * @param {string} token    Page Access Token (long-lived recommended)
 * @returns {Promise<{ followers: number, fanCount: number, name: string, source: 'graph' }>}
 * @throws when the API returns a non-200 response, missing fields, or the
 *         provided pageId/token is invalid.
 */
async function fetchPageFollowers(pageId, token) {
  if (!pageId || typeof pageId !== 'string') {
    throw new Error('facebook-graph: pageId is required');
  }
  if (!token || typeof token !== 'string') {
    throw new Error('facebook-graph: access token is required');
  }
  const url = `${GRAPH_BASE}/${encodeURIComponent(pageId)}?fields=followers_count,fan_count,name&access_token=${encodeURIComponent(token)}`;
  const data = await _httpGetJson(url);
  if (data.error) {
    // Graph API errors are returned with HTTP 200 + an `error` envelope; we
    // surface the human-readable message verbatim.
    const msg = data.error.message || `code ${data.error.code}`;
    const err = new Error(`Graph API error: ${msg}`);
    err.code = data.error.code;
    err.type = data.error.type;
    throw err;
  }
  const followers = data.followers_count;
  const fanCount = data.fan_count;
  // Either field can be missing for unverified pages; we prefer
  // followers_count (it's the value the platform itself surfaces), and
  // fall back to fan_count when followers_count isn't returned.
  const chosen = Number.isFinite(followers) ? followers : (Number.isFinite(fanCount) ? fanCount : null);
  if (chosen == null) {
    throw new Error('facebook-graph: response missing followers_count and fan_count');
  }
  return {
    followers: chosen,
    fanCount: Number.isFinite(fanCount) ? fanCount : null,
    name: typeof data.name === 'string' ? data.name : '',
    source: 'graph',
  };
}

/**
 * Fetch the latest N posts for a page with exact engagement counts. Used by
 * the post-refresh path so the dashboard's per-post likes/comments/shares
 * stop reading the rounded aria-label parses.
 *
 * @param {string} pageId
 * @param {string} token
 * @param {number} [limit=20]
 * @returns {Promise<Array<{ id, message, permalink_url, created_time, likes, comments, shares, views }>>}
 */
async function fetchPagePosts(pageId, token, limit = 20) {
  if (!pageId || !token) throw new Error('facebook-graph: pageId and token required');
  // 3.2.0: split the fields into two requests so a missing `read_insights`
  // scope (very common for public Page Access Tokens) does not crash the
  // whole posts call. Core fields always work; insights are best-effort.
  // Gemini B.2.
  const reactionTypes = ['LIKE', 'LOVE', 'HAHA', 'WOW', 'SAD', 'ANGRY'];
  const reactionFields = reactionTypes
    .map(t => `reactions.type(${t}).summary(total_count).as(reactions_${t.toLowerCase()})`)
    .join(',');
  const coreFields = [
    'id',
    'created_time',
    'message',
    'permalink_url',
    'attachments{media_type}',
    'likes.summary(true)',
    'comments.summary(true)',
    'shares',
    reactionFields,
  ].join(',');
  const postLimit = Number(limit) || 20;
  const coreUrl = `${GRAPH_BASE}/${encodeURIComponent(pageId)}/posts?fields=${encodeURIComponent(coreFields)}&limit=${postLimit}&access_token=${encodeURIComponent(token)}`;
  const data = await _httpGetJson(coreUrl);
  if (data.error) {
    throw new Error(`Graph API error: ${data.error.message || `code ${data.error.code}`}`);
  }
  const items = Array.isArray(data.data) ? data.data : [];

  // Fetch insights separately — if this fails we keep the core data and
  // just leave `views` at 0. Most callers can tolerate missing view counts;
  // none can tolerate losing all engagement metrics.
  const ids = items.map((p) => p.id).filter(Boolean);
  let insightsById = {};
  if (ids.length > 0) {
    try {
      insightsById = await _fetchPostInsightsByIds(ids, token);
    } catch (err) {
      // Log + continue — the caller already has likes/comments/shares.
      // The only loss is post-impressions / post-video-views, which we'll
      // backfill from `views` defaulting to 0.
      // eslint-disable-next-line no-console
      console.warn(`[facebook-graph] insights fetch failed, continuing without views: ${err.message}`);
    }
  }

  return items.map((p) => {
    const insights = insightsById[p.id] || {};
    const views = insights.video_views ?? insights.impressions ?? 0;
    const reactions = {};
    for (const t of reactionTypes) {
      const key = `reactions_${t.toLowerCase()}`;
      const count = p[key]?.summary?.total_count;
      if (typeof count === 'number') reactions[t.toLowerCase()] = count;
    }
    return {
      id: String(p.id || ''),
      message: typeof p.message === 'string' ? p.message : '',
      permalink_url: typeof p.permalink_url === 'string' ? p.permalink_url : '',
      created_time: typeof p.created_time === 'string' ? p.created_time : '',
      likes: Number(p.likes?.summary?.total_count) || 0,
      comments: Number(p.comments?.summary?.total_count) || 0,
      shares: Number(p.shares?.count) || 0,
      views: Number(views) || 0,
      attachments: p.attachments?.data || [],
      ...(Object.keys(reactions).length > 0 ? { reactions } : {}),
    };
  });
}

// Fetch post_impressions + post_video_views for each post id in a single
// batched URL. Returns a map { postId: { impressions, video_views } }.
// Throws on auth / scope errors so the caller can decide whether to
// silently degrade.
async function _fetchPostInsightsByIds(postIds, token) {
  const out = {};
  // Graph API supports the `?ids=` batch form for up to ~50 ids per call.
  // We use it so a 20-post page is one request instead of 20.
  const batchSize = 25;
  for (let i = 0; i < postIds.length; i += batchSize) {
    const batch = postIds.slice(i, i + batchSize);
    const url =
      `${GRAPH_BASE}/?ids=${encodeURIComponent(batch.join(','))}` +
      `&fields=insights.metric(post_impressions,post_video_views)` +
      `&access_token=${encodeURIComponent(token)}`;
    const data = await _httpGetJson(url);
    if (data.error) {
      throw new Error(`Graph insights error: ${data.error.message || `code ${data.error.code}`}`);
    }
    for (const id of batch) {
      const entry = data[id];
      if (!entry || !Array.isArray(entry.insights?.data)) {
        out[id] = {};
        continue;
      }
      const impressions = entry.insights.data.find((m) => m.name === 'post_impressions');
      const videoViews = entry.insights.data.find((m) => m.name === 'post_video_views');
      out[id] = {
        impressions: impressions?.values?.[0]?.value,
        video_views: videoViews?.values?.[0]?.value,
      };
    }
  }
  return out;
}

// Lightweight HTTPS GET that returns parsed JSON. Uses Node's built-in
// `fetch` (Node 21+, also present in 20.x as experimental). The scraper
// already runs under Electron's Node which always satisfies this.
async function _httpGetJson(url) {
  if (typeof fetch !== 'function') {
    throw new Error('facebook-graph: global fetch is not available in this runtime');
  }
  const res = await fetch(url, { method: 'GET' });
  if (!res.ok) {
    // Drain the body so we can include the error envelope (Graph returns
    // 400 + JSON for invalid token / missing permission).
    let body;
    try { body = await res.text(); } catch (_) { body = ''; }
    const err = new Error(`facebook-graph: HTTP ${res.status} — ${body.slice(0, 300)}`);
    err.status = res.status;
    throw err;
  }
  return res.json();
}

module.exports = { fetchPageFollowers, fetchPagePosts };
