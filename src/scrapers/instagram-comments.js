// TRAILER SEAM — desktop-side collection.
// This module is part of the desktop collector "trailer": it is bolted on, not
// welded in, and is REMOVED WHOLESALE when server-side collection lands.
// Replaced by: Supabase Vault token custody + pg_cron refresh + server-side
// collectors, reached only through the versioned HTTP client.
// Rule: docs/alpha/INTERNAL-OPERATIONAL-PLAN.md (Trailer Contract, seam markers).

/**
 * Instagram Comment Scraper
 *
 * Uses the same Playwright persistent browser session as the main Instagram scraper.
 * Scrapes full comment threads (not just top 5) for each recent post.
 *
 * Strategy:
 * 1. Load profile to discover recent posts (reuses existing scrapeProfile)
 * 2. For each post, use the Instagram Comments API to paginate through ALL comments
 * 3. Store as a separate comments dataset per account
 */

const logger = require('../utils/logger');
const { createContext } = require('../../electron/instagram-browser');
const { scrapeProfile } = require('./instagram-playwright-posts');

const SCRAPE_TIMEOUT_MS = 10 * 60 * 1000; // 10 minute limit (comments take longer)
// Iteration 14 (deep audit, dead code): `COMMENT_BATCH_SIZE = 50` was
// kept as a doc-only constant — the API page size isn't a parameter
// any code path actually reads. Deleted; the API caps each page itself.
const MAX_COMMENTS_PER_POST = 200; // cap per post to avoid infinite scroll
const POST_DELAY_MS = 1500; // delay between posts (anti-rate-limit)
const PAGE_DELAY_MS = 800; // delay between comment pages
const PER_POST_CONCURRENCY = 3;
const RATE_LIMIT_BACKOFF_MS = 5000;
const CACHE_MAX_AGE_MS = 24 * 60 * 60 * 1000;

const IG_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

function shortcodeToMediaId(shortcode) {
  let id = BigInt(0);
  for (const char of shortcode) {
    const idx = IG_ALPHABET.indexOf(char);
    if (idx < 0) continue;
    id = id * BigInt(64) + BigInt(idx);
  }
  return id.toString();
}

function _cancelledError() {
  return Object.assign(new Error('Scrape cancelled'), { code: 'CANCELLED' });
}

function _isRateLimitError(message) {
  return /429|rate.?limit|too many requests/i.test(String(message || ''));
}

function _delay(ms, signal) {
  if (signal && signal.aborted) return Promise.reject(_cancelledError());
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(t);
      reject(_cancelledError());
    };
    const t = setTimeout(() => {
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
  });
}

function _shortcodeFromUrl(url) {
  const match = String(url || '').match(/instagram\.com\/(?:p|reel|tv)\/([^/?#]+)/i);
  return match ? match[1] : null;
}

function _normalizeCachedPost(post) {
  if (!post || typeof post !== 'object') return null;
  const shortcode = post.shortcode || _shortcodeFromUrl(post.url) || post.id;
  if (!shortcode) return null;
  return {
    shortcode,
    caption: post.caption || post.title || '',
    date: post.date || post.timestamp || '',
    type: post.type || '',
    likes: post.likes || 0,
    commentCount: post.commentCount ?? post.comments ?? 0,
    url: post.url || `https://www.instagram.com/p/${shortcode}/`,
  };
}

async function _ensureInstagramOrigin(page, username, onProgress) {
  const currentUrl = typeof page.url === 'function' ? page.url() : '';
  if (/^https:\/\/www\.instagram\.com\//i.test(currentUrl)) return;
  const handle = String(username || '').replace(/^@/, '');
  onProgress('Opening Instagram for cached comment API...');
  await page.goto(`https://www.instagram.com/${encodeURIComponent(handle)}/`, {
    waitUntil: 'domcontentloaded',
    timeout: 30000,
  });
}

function _cacheHit(commentCache, key, declaredCount) {
  if (!commentCache || !commentCache.posts || !commentCache.scrapedAt) return null;
  if (!Number.isInteger(declaredCount) || declaredCount <= 0) return null;
  const ageMs = Date.now() - new Date(commentCache.scrapedAt).getTime();
  if (!Number.isFinite(ageMs) || ageMs < 0 || ageMs >= CACHE_MAX_AGE_MS) return null;
  const entry = commentCache.posts.get(key);
  if (!entry) return null;
  if (typeof entry.commentCount !== 'number') return null;
  if (entry.commentCount !== declaredCount) return null;
  if (!Array.isArray(entry.comments)) return null;
  // Cap-aware: a hit needs enough cached comments to match what THIS run
  // would have fetched. If the post has 500 comments and our cap is 200,
  // last run capped at 200 and so would this one — those 200 are still the
  // same top-200-by-popular as long as the declared count is unchanged
  // (already enforced above).
  const requiredLength = Math.min(declaredCount, MAX_COMMENTS_PER_POST);
  if (entry.comments.length < requiredLength) return null;
  return entry;
}

function _buildPostResult(post, comments, error, truncated) {
  return {
    shortcode: post.shortcode,
    caption: post.caption,
    date: post.date,
    type: post.type,
    likes: post.likes,
    commentCount: post.commentCount,
    url: post.url,
    comments,
    ...(error ? { error } : {}),
    ...(truncated ? { truncated: true } : {}),
  };
}

/**
 * Scrape comments for all recent posts of an Instagram user.
 *
 * @param {Object} config - { platform: { username }, userDataPath, maxPosts }
 * @param {Function} onProgress - (message) => void
 * @returns {Object} { platform, username, posts: [{ shortcode, caption, commentCount, comments: [...] }], scrapedAt }
 */
async function scrapeComments(config, onProgress = () => {}) {
  const username = config.platform.username;
  const userData = config.userDataPath || null;

  if (!userData) {
    throw new Error('Instagram session required — connect Instagram in Settings');
  }

  const maxPosts = config.maxPosts || 20;
  const signal = config.signal || null;
  const commentCache = config.commentCache || null;

  logger.info(`Instagram Comments: launching session for @${username}`);
  onProgress(`Launching browser session for @${username}...`);

  const { context, page } = await createContext(username, userData, { headless: true });

  let timeoutId;
  const timeoutPromise = new Promise((_, reject) => {
    timeoutId = setTimeout(() => reject(new Error('Comment scrape timed out after 10 minutes')), SCRAPE_TIMEOUT_MS);
  });

  try {
    const result = await Promise.race([
      _scrapeCommentsInner(context, page, username, maxPosts, onProgress, config.posts || null, signal, commentCache),
      timeoutPromise,
    ]);
    return result;
  } finally {
    clearTimeout(timeoutId);
    try { await context.close(); } catch (_) {}
  }
}

async function _scrapeCommentsInner(context, page, username, maxPosts, onProgress, cachedPosts, signal, commentCache, testOverrides = null) {
  const fetchAllCommentsFn = (testOverrides && testOverrides._fetchAllComments) || _fetchAllComments;
  const ensureOriginFn = (testOverrides && testOverrides._ensureInstagramOrigin) || _ensureInstagramOrigin;
  const delayFn = (testOverrides && testOverrides._delay) || _delay;
  const skipSessionCheck = !!(testOverrides && testOverrides._skipSessionCheck);

  if (!skipSessionCheck) {
    const cookies = await context.cookies('https://www.instagram.com');
    const sessionCookie = cookies.find(c => c.name === 'sessionid' && c.value);
    if (!sessionCookie) {
      throw new Error('INSTAGRAM_AUTH_REQUIRED');
    }
  }

  let posts;
  if (Array.isArray(cachedPosts) && cachedPosts.length > 0) {
    onProgress(`Using ${cachedPosts.length} cached posts — skipping discovery...`);
    posts = cachedPosts
      .map(_normalizeCachedPost)
      .filter(Boolean)
      .slice(0, maxPosts);
    logger.info(`Instagram Comments: using ${posts.length} cached posts for @${username}`);
    if (posts.length > 0) {
      await ensureOriginFn(page, username, onProgress);
    }
  }

  if (!posts || posts.length === 0) {
    onProgress('Discovering recent posts...');
    const profile = await scrapeProfile(page, username, maxPosts);

    posts = profile.recentPosts.map(p => ({
      shortcode: p.shortcode,
      caption: p.caption,
      date: p.date,
      type: p.type,
      likes: p.likes,
      commentCount: p.comments,
      url: p.isReel
        ? `https://www.instagram.com/reel/${p.shortcode}/`
        : `https://www.instagram.com/p/${p.shortcode}/`,
    }));

    logger.info(`Instagram Comments: found ${posts.length} posts for @${username}`);
  }

  // Phase 2: Scrape comments for each post via API
  const results = new Array(posts.length);
  let totalComments = 0;
  let nextIdx = 0;
  let concurrency = Math.min(PER_POST_CONCURRENCY, posts.length);

  const fetchOne = async (i) => {
    if (signal && signal.aborted) throw _cancelledError();

    const post = posts[i];

    // Strict === 0 + sanity guard: only skip when the count is explicitly
    // zero AND the post shows other signs of activity. If likes AND views
    // are both 0, the previous post-scrape probably failed to extract this
    // post — refetch instead of caching a permanent gap.
    const looksMissing = (post.likes === 0) && ((post.views ?? 0) === 0);
    if (post.commentCount === 0 && !looksMissing) {
      results[i] = { ..._buildPostResult(post, []), skipped_reason: 'zero_commentCount' };
      logger.info(`Instagram Comments: post ${post.shortcode} declared 0 comments — skipping fetch`);
      return { rateLimited: false };
    }

    const cached = _cacheHit(commentCache, String(post.shortcode || ''), post.commentCount);
    if (cached) {
      results[i] = cached;
      totalComments += cached.comments.length;
      logger.info(`Instagram Comments: post ${post.shortcode} unchanged since cache — reusing ${cached.comments.length} comments`);
      return { rateLimited: false };
    }

    onProgress(`Scraping comments for post ${i + 1}/${posts.length} (${totalComments} comments so far)...`, { step: { phase: 'comments', current: i + 1, total: posts.length } });

    try {
      const { comments, error: fetchError } = await fetchAllCommentsFn(page, post.shortcode);
      totalComments += comments.length;
      const igTruncated = comments.length >= MAX_COMMENTS_PER_POST;
      results[i] = _buildPostResult(post, comments, fetchError, igTruncated);

      logger.info(`Instagram Comments: post ${post.shortcode} — ${comments.length} comments${fetchError ? ` (${fetchError})` : ''}`);
      // Per-worker inter-post jitter. With 3 concurrent workers and no
      // jitter, IG's GraphQL endpoint gets a continuous burst; a 200–500 ms
      // pause per worker costs less than a single 5 s rate-limit backoff.
      const jitter = 200 + Math.floor(Math.random() * 300);
      await delayFn(jitter, signal);
      return { rateLimited: _isRateLimitError(fetchError) };
    } catch (err) {
      if (err && err.code === 'CANCELLED') throw err;
      logger.warn(`Instagram Comments: failed for ${post.shortcode} — ${err.message}`);
      results[i] = _buildPostResult(post, [], err.message);
      return { rateLimited: _isRateLimitError(err.message) };
    }
  };

  const initialConcurrency = concurrency;
  const worker = async (workerIdx) => {
    while (true) {
      if (workerIdx >= concurrency) return; // dropped below this slot via backoff
      if (signal && signal.aborted) throw _cancelledError();
      const i = nextIdx++;
      if (i >= posts.length) return;
      const result = await fetchOne(i);
      if (result.rateLimited) {
        concurrency = Math.max(1, Math.floor(concurrency / 2));
        logger.info(`Instagram comments: 429 detected — backing off to ${concurrency} concurrent`);
        await delayFn(RATE_LIMIT_BACKOFF_MS, signal);
      }
    }
  };
  await Promise.all(Array.from({ length: initialConcurrency }, (_, idx) => worker(idx)));

  onProgress(`Done! Scraped ${totalComments} comments from ${results.length} posts.`);

  return {
    platform: 'instagram',
    username,
    postCount: results.length,
    totalComments,
    posts: results,
    scraped_at: new Date().toISOString(),
  };
}

/**
 * Fetch all comments for a single post using the Instagram Comments API.
 * Paginates through using min_id cursor.
 */
async function _fetchAllComments(page, shortcode) {
  const mediaId = shortcodeToMediaId(shortcode);
  const allComments = [];
  let cursor = null;
  let prevCursor = null;
  let hasMore = true;
  let pages = 0;
  // Hard pagination ceiling: even if the API keeps returning has_more with a
  // stable or empty-page cursor, the loop must terminate. 50 pages far exceeds
  // the MAX_COMMENTS_PER_POST cap under any normal page size.
  const MAX_PAGES = 50;

  while (hasMore && allComments.length < MAX_COMMENTS_PER_POST) {
    const result = await page.evaluate(async ({ mid, cur }) => {
      try {
        const csrf = document.cookie.match(/csrftoken=([^;]+)/)?.[1] || '';
        let url = `/api/v1/media/${mid}/comments/?can_support_threading=true&sort_order=popular`;
        if (cur) url += `&min_id=${cur}`;

        const r = await fetch(url, {
          headers: {
            'X-IG-App-ID': '936619743392459',
            'X-Requested-With': 'XMLHttpRequest',
            'X-CSRFToken': csrf,
          },
          credentials: 'include',
        });
        if (!r.ok) return { _error: r.status };
        return await r.json();
      } catch (e) {
        return { _error: e.message };
      }
    }, { mid: mediaId, cur: cursor });

    if (!result || result._error) {
      const reason = result?._error ?? 'unknown';
      logger.warn(`Instagram Comments API [${shortcode}]: HTTP ${reason}`);
      return { comments: allComments, error: `HTTP ${reason}` };
    }

    // Extract comments from response
    const comments = result.comments || [];
    for (const c of comments) {
      allComments.push({
        id: c.pk || c.id || '',
        user: c.user?.username || '',
        text: (c.text || '').substring(0, 500),
        likes: c.comment_like_count || 0,
        date: c.created_at ? new Date(c.created_at * 1000).toISOString() : '',
        replies: (c.child_comment_count || 0),
      });
    }

    // Check for next page.
    // Instagram sets has_more_comments=false on page 1 even when there are thousands of
    // comments — has_more_headload_comments is the correct signal for pagination.
    cursor = result.next_min_id || null;
    hasMore = (result.has_more_comments === true || result.has_more_headload_comments === true) && cursor !== null;

    // Stale-cursor / hard-cap guard: stop if the cursor stops advancing or we
    // hit the page ceiling, so a stuck or repeating cursor cannot spin forever.
    if (cursor !== null && cursor === prevCursor) break;
    if (++pages >= MAX_PAGES) break;
    prevCursor = cursor;

    if (hasMore) {
      await new Promise(r => setTimeout(r, PAGE_DELAY_MS));
    }
  }

  return { comments: allComments, error: null };
}

module.exports = {
  scrapeComments,
  __test: {
    _cacheHit,
    _scrapeCommentsInner,
    _fetchAllComments,
    _buildPostResult,
    MAX_COMMENTS_PER_POST,
    CACHE_MAX_AGE_MS,
    PER_POST_CONCURRENCY,
  },
};
