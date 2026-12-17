// TRAILER SEAM — desktop-side collection.
// This module is part of the desktop collector "trailer": it is bolted on, not
// welded in, and is REMOVED WHOLESALE when server-side collection lands.
// Replaced by: Supabase Vault token custody + pg_cron refresh + server-side
// collectors, reached only through the versioned HTTP client.
// Rule: docs/alpha/INTERNAL-OPERATIONAL-PLAN.md (Trailer Contract, seam markers).

/**
 * tiktok-posts.js
 *
 * Extracts recent posts and engagement metrics from a TikTok profile.
 *
 * Extraction strategy:
 *   1. Captured API responses (the /api/post/item_list/ call TikTok makes on page load)
 *   2. Embedded rehydration / SIGI_STATE data (fallback if capture missed it)
 *   3. Scroll the page to trigger a fresh API call and capture that response
 *   4. Direct pagination via /api/post/item_list/ if more posts are needed
 *
 * Cross-account guard: _extractFromCaptures only accepts responses that are
 * provably scoped to the target account (secUid in URL, or at least one item
 * positively matching the target username/secUid). Items with an unknown or
 * mismatching author are dropped — a feed of all-unknown-author items (e.g. a
 * suggested/related-creator carousel TikTok injects on a profile page) is
 * rejected outright rather than attributed to the target, which previously
 * inflated views/likes/comments for accounts like mrsynthman/eliasthorneiii.
 */

const logger = require('../utils/logger');
const {
  extractRehydrationData,
  extractSigiState,
  browserFetch,
  buildApiUrl,
  createResponseCapture,
  delay,
} = require('./tiktok-client');
const { checkAborted, resolveMaxPosts, finalizeRecentPosts } = require('./custom-scraper-helpers');
const { _safeInt } = require('../shared/_safe-int'); // DEEP-045: single shared _safeInt

const PAGINATION_DELAY_MS = 1000;
const SCROLL_WAIT_MS = 4000;
const NAV_TIMEOUT_MS = 20000;

/**
 * Scrapes recent posts for a TikTok profile.
 *
 * @param {import('playwright-core').Page} page - already on the profile page
 * @param {string} username
 * @param {string} secUid
 * @param {number} maxPosts
 * @param {Array} capturedResponses - API responses captured during profile navigation
 * @returns {Array<Post>}
 */
async function scrapePosts(page, username, secUid, maxPosts, capturedResponses = [], signal = null) {
  const resolvedMaxPosts = resolveMaxPosts(maxPosts);
  checkAborted(signal);
  logger.info(`TikTok posts: extracting up to ${resolvedMaxPosts} posts for @${username}`);

  // Step 1: Check captured responses (most reliable — TikTok's own signed requests)
  // Returns { posts, cursor } — items and cursor are guaranteed from the same response.
  const captured = _extractFromCaptures(capturedResponses, username, secUid);
  let posts = captured.posts;
  if (posts.length > 0) {
    logger.info(`TikTok posts: found ${posts.length} posts from captured API responses`);
  }

  // Step 2: Try embedded page data (rehydration / SIGI_STATE)
  if (posts.length === 0) {
    posts = await _extractPostsFromPage(page, username);
    if (posts.length > 0) {
      logger.info(`TikTok posts: found ${posts.length} posts from page rehydration data`);
    }
  }

  // Step 3: Scroll the page to trigger a fresh /api/post/item_list/ call, capture it
  if (posts.length === 0) {
    logger.info('TikTok posts: no posts found yet — scrolling to trigger API call');
    try {
      const scrollPosts = await _scrollAndCapturePosts(page, username, secUid, signal);
      if (scrollPosts.length > 0) {
        logger.info(`TikTok posts: found ${scrollPosts.length} posts via scroll capture`);
        posts = scrollPosts;
      }
    } catch (e) {
      logger.warn(`TikTok posts: scroll capture failed — ${e.message}`);
    }
  }

  // Step 4: Paginate via direct API — also serves as the last-resort fallback when
  // Steps 1–3 all return empty (TikTok served a degraded/cached page with no post data).
  if (secUid && posts.length < resolvedMaxPosts) {
    const paginated = await _paginatePosts(page, username, secUid, resolvedMaxPosts, posts.length, captured.cursor, signal);
    if (paginated.length > 0) {
      posts = _dedupeById([...posts, ...paginated]);
      logger.info(`TikTok posts: ${posts.length} posts after direct API pagination`);
    }
  }

  if (posts.length === 0) {
    logger.warn(`TikTok posts: 0 posts found for @${username} after all extraction attempts`);
    return [];
  }

  return finalizeRecentPosts(posts, { maxPosts: resolvedMaxPosts });
}

/**
 * Fetches current metrics for a single TikTok video.
 * Used by post-refresh flow.
 */
async function enrichPost(page, videoId, username) {
  logger.info(`TikTok enrichPost: loading video ${videoId}`);

  const url = `https://www.tiktok.com/@${username}/video/${videoId}`;
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT_MS });
  await page.waitForTimeout(1500);

  const data = await extractRehydrationData(page);
  if (data) {
    const metrics = _extractVideoMetrics(data);
    if (metrics) return metrics;
  }

  const sigi = await extractSigiState(page);
  if (sigi) {
    const metrics = _extractVideoMetricsFromSigi(sigi, videoId);
    if (metrics) return metrics;
  }

  return null;
}

// ─── Step 1: Extract from captured responses ────────────────────────────────

/**
 * Returns true if the captured response is provably owned by the target account.
 *
 * Positive ownership (tightened): accept ONLY when
 *   (a) the request URL is scoped to the profile's secUid, OR
 *   (b) at least one item positively matches the target — author.uniqueId /
 *       authorMeta.uniqueId equals the target username, or author.secUid /
 *       authorMeta.secUid equals the target secUid — AND no item carries a
 *       mismatching known author.
 *
 * A response where every item has an unknown/empty author (no uniqueId and no
 * matching secUid) is REJECTED. TikTok injects suggested/related-creator feeds
 * on profile pages whose items either belong to other creators or omit author
 * data; the old "no mismatch" rule treated those as the target's own posts and
 * inflated the account's metrics. Requiring a positive match closes that hole.
 */
function _itemAuthorUniqueId(item) {
  return (item.author?.uniqueId || item.authorMeta?.uniqueId || '').toLowerCase();
}

function _itemAuthorSecUid(item) {
  return item.author?.secUid || item.authorMeta?.secUid || '';
}

function _itemMatchesTarget(item, targetLower, secUid) {
  const uid = _itemAuthorUniqueId(item);
  if (uid && uid === targetLower) return true;
  if (secUid) {
    const itemSec = _itemAuthorSecUid(item);
    if (itemSec && itemSec === secUid) return true;
  }
  return false;
}

function _itemMismatchesTarget(item, targetLower, secUid) {
  const uid = _itemAuthorUniqueId(item);
  if (uid && uid !== targetLower) return true;
  if (secUid) {
    const itemSec = _itemAuthorSecUid(item);
    // A non-empty secUid that disagrees with the target is a hard mismatch.
    if (itemSec && itemSec !== secUid && _itemAuthorUniqueId(item) === '') return true;
  }
  return false;
}

// Returns an ownership decision: { owned, urlScoped }.
//   owned     — whether this response should be accepted at all
//   urlScoped — true when ownership was proven by the secUid in the request
//               URL. In that case TikTok's item_list items are trusted even if
//               they omit per-item author data (the endpoint itself is scoped
//               to the target). Otherwise, per-item author matching is required.
function _ownershipOf(url, rawItems, username, secUid) {
  if (secUid && (
    url.includes(`secUid=${secUid}`) ||
    url.includes(`secUid=${encodeURIComponent(secUid)}`)
  )) {
    return { owned: true, urlScoped: true };
  }

  if (!rawItems || rawItems.length === 0) return { owned: false, urlScoped: false };

  const targetLower = (username || '').toLowerCase();

  // Reject if ANY item carries a mismatching known author.
  if (rawItems.some(item => _itemMismatchesTarget(item, targetLower, secUid))) {
    return { owned: false, urlScoped: false };
  }

  // Require POSITIVE proof: at least one item must match the target. An
  // all-unknown-author response (suggested/related feed) has no positive
  // match and is rejected.
  const owned = rawItems.some(item => _itemMatchesTarget(item, targetLower, secUid));
  return { owned, urlScoped: false };
}

function _isOwnedByTarget(url, rawItems, username, secUid) {
  return _ownershipOf(url, rawItems, username, secUid).owned;
}

/**
 * Extracts posts and the pagination cursor from captured API responses.
 * The items and cursor are always from the same accepted response so pagination
 * never starts from a FYP/recommendation cursor.
 *
 * @returns {{ posts: Array, cursor: number }}
 */
function _extractFromCaptures(capturedResponses, username, secUid) {
  for (const { url, json } of capturedResponses) {
    if (!url.includes('/api/') || !json) continue;

    if (
      !url.includes('/api/post/item_list') &&
      !url.includes('/api/item_list') &&
      !url.includes('/api/user/post')
    ) {
      continue;
    }

    const rawItems = json.itemList || json.items || [];
    if (rawItems.length === 0) continue;

    const ownership = _ownershipOf(url, rawItems, username, secUid);
    if (!ownership.owned) {
      logger.info(`TikTok posts: skipping capture from ${url.substring(0, 80)} — not owned by @${username}`);
      continue;
    }

    // URL-scoped (secUid in request) responses are trusted wholesale; for
    // username-only ownership, require each item to positively match the
    // target so an unknown-author item that slipped past the response-level
    // guard can't be attributed to this account.
    const posts = _normalizeItems(rawItems, username, {
      targetUsername: username,
      targetSecUid: secUid,
      requireAuthorMatch: !ownership.urlScoped,
    });
    if (posts.length > 0) {
      return { posts, cursor: json.cursor || 0 };
    }
  }
  return { posts: [], cursor: 0 };
}

// ─── Step 2: Extract from page data ─────────────────────────────────────────

async function _extractPostsFromPage(page, username) {
  const rehydration = await extractRehydrationData(page);
  if (rehydration) {
    const posts = _extractPostsFromRehydration(rehydration, username);
    if (posts.length > 0) return posts;
  }

  const sigi = await extractSigiState(page);
  if (sigi) {
    const posts = _extractPostsFromSigi(sigi, username);
    if (posts.length > 0) return posts;
  }

  return [];
}

function _extractPostsFromRehydration(data, username) {
  try {
    const scope = data?.__DEFAULT_SCOPE__;
    if (!scope) return [];

    const userDetail = scope['webapp.user-detail'];
    if (userDetail?.itemList?.length > 0) {
      return _normalizeItems(userDetail.itemList, username, username);
    }

    return _findItemsRecursive(data, username, 0, username);
  } catch (_) {
    return [];
  }
}

function _extractPostsFromSigi(data, username) {
  try {
    const itemModule = data?.ItemModule;
    if (itemModule && typeof itemModule === 'object') {
      const items = Object.values(itemModule).filter(
        v => v && typeof v === 'object' && (v.id || v.video) && v.desc !== undefined
      );
      if (items.length > 0) return _normalizeItems(items, username, username);
    }
    return [];
  } catch (_) {
    return [];
  }
}

// ─── Step 3: Scroll to trigger API call ─────────────────────────────────────

async function _scrollAndCapturePosts(page, username, secUid, signal = null) {
  const capture = createResponseCapture(page);
  page.on('response', capture.onResponse);

  try {
    checkAborted(signal);
    // Scroll down to trigger TikTok's lazy-load post fetch
    await page.evaluate(() => {
      window.scrollBy(0, 800);
    });
    await delay(SCROLL_WAIT_MS, signal);

    // Scroll more in case first scroll wasn't enough
    await page.evaluate(() => {
      window.scrollBy(0, 800);
    });
    await delay(2000, signal);
  } finally {
    page.off('response', capture.onResponse);
  }

  const responses = await capture.getResults();
  logger.info(`TikTok scroll: captured ${responses.length} responses`);
  return _extractFromCaptures(responses, username, secUid).posts;
}

// ─── Step 4: Paginate via API ────────────────────────────────────────────────

const TIKTOK_MAX_PAGINATION_ITERATIONS = 50;

async function _paginatePosts(page, username, secUid, maxPosts, alreadyHave, startCursor = 0, signal = null) {
  const posts = [];
  let cursor = startCursor;
  let prevCursor = null;
  let hasMore = true;
  let iterations = 0;
  let iterationRetried = false;
  const needed = maxPosts - alreadyHave;

  while (hasMore && posts.length < needed && iterations++ < TIKTOK_MAX_PAGINATION_ITERATIONS) {
    // Stale-cursor guard: prevCursor is only advanced after a SUCCESSFUL fetch
    // (see below), so a transient-error retry re-issuing the SAME cursor does
    // not trip this. It only fires when TikTok successfully returns the same
    // cursor twice — a genuinely stuck cursor.
    if (cursor !== null && cursor === prevCursor) {
      logger.warn(`TikTok posts: stale cursor detected (cursor=${cursor}) — aborting pagination`);
      break;
    }
    checkAborted(signal);
    try {
      const url = buildApiUrl('/api/post/item_list/', {
        secUid,
        cursor: String(cursor),
        count: '30',
        coverFormat: '2',
      });

      const data = await browserFetch(page, url);

      const paginationStatus = data?.statusCode ?? data?.status_code;
      if (!data || paginationStatus !== 0) {
        logger.warn(`TikTok posts: pagination returned status ${paginationStatus ?? 'unknown'} — stopping`);
        break;
      }

      const items = data.itemList || [];
      if (items.length === 0) break;

      posts.push(..._normalizeItems(items, username, username));

      hasMore = data.hasMore === true || data.hasMore === 1;
      // Advance the stale-cursor marker only on success, so a failed fetch that
      // gets retried (same cursor re-issued) is never misread as "stuck".
      prevCursor = cursor;
      cursor = data.cursor || (cursor + items.length);
      iterationRetried = false;

      if (hasMore && posts.length < needed) {
        await delay(PAGINATION_DELAY_MS, signal);
      }
    } catch (e) {
      // A cancel arriving during a pagination delay must propagate immediately
      // rather than fall through to a clean break (which would let scrapePosts
      // run one extra finalize pass). Matches the comments dispatchers' pattern.
      if (e && e.code === 'CANCELLED') throw e;
      const transient = /empty_body|empty body|ECONNRESET|ETIMEDOUT|status=2\d\d/i.test(e.message || '');
      if (transient && !iterationRetried) {
        iterationRetried = true;
        logger.warn(`TikTok posts: pagination transient error — retrying once: ${e.message}`);
        await delay(750, signal);
        iterations--;
        continue;
      }
      logger.warn(`TikTok posts: pagination failed — ${e.message}`);
      break;
    }
  }

  return posts;
}

// ─── Normalizers ─────────────────────────────────────────────────────────────

/**
 * Normalize a batch of raw TikTok items.
 *
 * @param {Array} items - raw TikTok API items
 * @param {string} username - fallback author username
 * @param {string|Object|null} [filter] - either a legacy `targetUsername`
 *   string (items with a non-matching KNOWN uniqueId are dropped; unknown-author
 *   items are kept) OR an options object:
 *     { targetUsername, targetSecUid, requireAuthorMatch }
 *   When `requireAuthorMatch` is true, an item must POSITIVELY match the target
 *   (by uniqueId or secUid) to survive — unknown-author items are dropped. This
 *   is the tightened guard for username-only ownership (A2): it stops a
 *   suggested/related-creator item with no author from being counted as the
 *   target's own post.
 */
function _coerceFilterOpts(filter) {
  if (filter && typeof filter === 'object') {
    return {
      targetUsername: filter.targetUsername || null,
      targetSecUid: filter.targetSecUid || '',
      requireAuthorMatch: !!filter.requireAuthorMatch,
    };
  }
  // Legacy string form: drop known mismatches only, keep unknown authors.
  return { targetUsername: filter || null, targetSecUid: '', requireAuthorMatch: false };
}

function _normalizeItems(items, username, filter = null) {
  const opts = _coerceFilterOpts(filter);
  return items.map(item => _normalizeItem(item, username, opts)).filter(Boolean);
}

function _normalizeItem(item, username, filter = null) {
  if (!item) return null;

  const id = item.id || item.video?.id;
  if (!id) return null;

  const stats = item.stats || item.statistics || {};
  // TikTok rounds large counts in `stats` (e.g. playCount 4_700_000 for a
  // 4_723_xxx video) but exposes the EXACT integer as a string in `statsV2`.
  // Prefer statsV2 (parsed by _safeInt) so big view/like numbers aren't rounded.
  const statsV2 = item.statsV2 || {};
  const author = item.author || item.authorMeta || {};
  const itemUsername = author.uniqueId || username;

  // Drop pinned posts. The manual workflow we are replacing intentionally
  // excludes pinned highlights from "recent posts" because they live at the
  // top of the profile forever and skew averages. TikTok marks them with
  // `isPinnedToTop` (modern web/mobile API) or `isPinned` (legacy SIGI_STATE
  // and some embedded JSON variants).
  if (_isPinned(item, stats)) return null;

  const { targetUsername, targetSecUid, requireAuthorMatch } = _coerceFilterOpts(filter);
  if (targetUsername || targetSecUid) {
    const targetLower = (targetUsername || '').toLowerCase();
    // Drop items from a verifiably different author.
    if (_itemMismatchesTarget(item, targetLower, targetSecUid)) return null;
    // Tightened mode: require a positive author match. An unknown-author item
    // (no uniqueId, no matching secUid) is dropped rather than attributed to
    // the target.
    if (requireAuthorMatch && !_itemMatchesTarget(item, targetLower, targetSecUid)) {
      return null;
    }
  }

  const likes = _safeInt(statsV2.diggCount ?? stats.diggCount ?? stats.likeCount ?? item.diggCount ?? item.likeCount);
  const comments = _safeInt(statsV2.commentCount ?? stats.commentCount ?? item.commentCount);
  const views = _safeInt(statsV2.playCount ?? stats.playCount ?? stats.viewCount ?? item.playCount ?? item.viewCount);
  const shares = _safeInt(statsV2.shareCount ?? stats.shareCount ?? item.shareCount);
  const saves = _safeInt(statsV2.collectCount ?? stats.collectCount ?? item.collectCount);

  const createTime = item.createTime || item.createTimeISO;
  let date = '';
  if (typeof createTime === 'number') {
    date = new Date(createTime * 1000).toISOString();
  } else if (typeof createTime === 'string') {
    date = createTime.includes('T')
      ? createTime
      : new Date(parseInt(createTime, 10) * 1000).toISOString();
  }

  const topComments = _extractTopComments(item);

  // Prefer the STATIC cover image. originCover is also static; dynamicCover is
  // an animated webp (only use as a last image-bearing resort). item.cover is a
  // legacy top-level fallback some embedded JSON variants expose.
  const cover = item.video?.cover
    || item.video?.originCover
    || item.video?.dynamicCover
    || item.cover
    || '';

  return {
    id: String(id),
    caption: (item.desc || item.text || '').substring(0, 200),
    date,
    // TikTok content is all short-form — tag it 'short' so it lands in the
    // short-form/Reels bucket of the Posts/Calendar type filter (previously
    // tagged 'video', which the new grouping reserves for long-form YouTube).
    type: 'short',
    likes,
    comments,
    views,
    shares,
    saves,
    url: `https://www.tiktok.com/@${itemUsername}/video/${id}`,
    ...(cover ? { cover } : {}),
    top_comments: topComments,
  };
}

function _isPinned(item, stats) {
  if (!item) return false;
  // Modern web API + rehydration:
  if (item.isPinnedToTop === true) return true;
  // SIGI_STATE variant — sometimes nests the flag inside stats.
  if (stats && stats.isPinnedToTop === true) return true;
  // Legacy / mobile responses.
  if (item.isPinned === true) return true;
  // Some embedded JSON variants surface a `pinnedToTop` boolean (no "is"
  // prefix) — accept it for safety.
  if (item.pinnedToTop === true) return true;
  return false;
}

function _extractTopComments(item) {
  const raw = item.comments || [];
  if (!Array.isArray(raw) || raw.length === 0) return [];
  return raw.slice(0, 5).map(c => ({
    user: c.uniqueId || c.nickName || c.user || '',
    text: (c.text || c.commentText || '').substring(0, 200),
    likes: _safeInt(c.diggCount || c.likeCount || c.likes),
  })).filter(c => c.text);
}

function _extractVideoMetrics(data) {
  try {
    const scope = data?.__DEFAULT_SCOPE__;
    if (!scope) return null;
    const itemStruct = scope['webapp.video-detail']?.itemInfo?.itemStruct;
    if (!itemStruct) return null;
    const stats = itemStruct.stats || itemStruct.statistics || {};
    const statsV2 = itemStruct.statsV2 || {};
    return {
      likes: _safeInt(statsV2.diggCount ?? stats.diggCount ?? stats.likeCount),
      comments: _safeInt(statsV2.commentCount ?? stats.commentCount),
      views: _safeInt(statsV2.playCount ?? stats.playCount ?? stats.viewCount),
      shares: _safeInt(statsV2.shareCount ?? stats.shareCount),
      saves: _safeInt(statsV2.collectCount ?? stats.collectCount),
    };
  } catch (_) { return null; }
}

function _extractVideoMetricsFromSigi(data, videoId) {
  try {
    const item = data?.ItemModule?.[videoId];
    if (!item) return null;
    const stats = item.stats || item.statistics || {};
    const statsV2 = item.statsV2 || {};
    return {
      likes: _safeInt(statsV2.diggCount ?? stats.diggCount ?? stats.likeCount),
      comments: _safeInt(statsV2.commentCount ?? stats.commentCount),
      views: _safeInt(statsV2.playCount ?? stats.playCount ?? stats.viewCount),
      shares: _safeInt(statsV2.shareCount ?? stats.shareCount),
      saves: _safeInt(statsV2.collectCount ?? stats.collectCount),
    };
  } catch (_) { return null; }
}

// ─── Utilities ────────────────────────────────────────────────────────────────

function _dedupeById(posts) {
  const seen = new Set();
  return posts.filter(p => {
    if (seen.has(p.id)) return false;
    seen.add(p.id);
    return true;
  });
}

// _safeInt moved to ../shared/_safe-int (DEEP-045): one shared, Math.trunc, null-preserving.

function _findItemsRecursive(obj, username, depth, targetUsername = null) {
  if (!obj || typeof obj !== 'object' || depth > 6) return [];
  if (Array.isArray(obj)) {
    if (obj.length > 0 && obj[0]?.id && (obj[0]?.stats || obj[0]?.diggCount !== undefined)) {
      return _normalizeItems(obj, username, targetUsername);
    }
    const results = [];
    for (const item of obj) {
      results.push(..._findItemsRecursive(item, username, depth + 1, targetUsername));
      if (results.length >= 50) return results;
    }
    return results;
  }
  for (const [key, val] of Object.entries(obj)) {
    if (key === 'itemList' || key === 'items' || key === 'videoList') {
      if (Array.isArray(val) && val.length > 0) {
        return _normalizeItems(val, username, targetUsername);
      }
    }
    const results = _findItemsRecursive(val, username, depth + 1, targetUsername);
    if (results.length > 0) return results;
  }
  return [];
}

module.exports = {
  scrapePosts,
  enrichPost,
  // Exported for unit tests; not part of the public scraper API.
  __test: { _isPinned, _normalizeItem, _normalizeItems, _paginatePosts, _isOwnedByTarget, _ownershipOf, _extractFromCaptures },
};
