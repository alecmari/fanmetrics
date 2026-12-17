// TRAILER SEAM — desktop-side collection.
// This module is part of the desktop collector "trailer": it is bolted on, not
// welded in, and is REMOVED WHOLESALE when server-side collection lands.
// Replaced by: Supabase Vault token custody + pg_cron refresh + server-side
// collectors, reached only through the versioned HTTP client.
// Rule: docs/alpha/INTERNAL-OPERATIONAL-PLAN.md (Trailer Contract, seam markers).

/**
 * tiktok-comments.js
 *
 * Dedicated deep comment scraper for TikTok.
 *
 * Strategy (hybrid):
 *   Page 1  — Click the "Comments" tab so TikTok's own JS fires /api/comment/list/
 *             with its own signed parameters; capture via waitForResponse.
 *   Pages 2+ — Paginate via browserFetch (in-browser fetch with session cookies);
 *              the tab click initializes TikTok's comment state so these succeed.
 *
 * Background: TikTok's video page defaults to a "You may like" panel. The Comments
 * panel — and therefore the /api/comment/list/ API call — only fires after clicking
 * the Comments tab. Pure waitForResponse without a click never triggers. Direct
 * browserFetch to a cold endpoint returns HTTP 200 with an empty body.
 */

const logger = require('../utils/logger');
const { createContext } = require('../../electron/tiktok-browser');
const { captureFailureArtifact } = require('../../electron/tiktok-debug-capture');
const { scrapeProfile } = require('./tiktok-profile');
const { _safeInt } = require('../shared/_safe-int'); // DEEP-045: single shared _safeInt
const { scrapePosts } = require('./tiktok-posts');
const {
  browserFetch,
  createResponseCapture,
  delay,
  rewriteUrlParams,
  extractRehydrationData,
} = require('./tiktok-client');

const SCRAPE_TIMEOUT_MS = 10 * 60 * 1000;
const MAX_COMMENTS_PER_POST = 200;
const NAV_TIMEOUT_MS = 25000;
// TikTok auth/session cookie names used by the fast-path preflight
// (scraper-efficiency-15) to confirm a logged-in session without a page load.
const SESSION_COOKIE_NAMES = new Set([
  'sessionid',
  'sessionid_ss',
  'sid_tt',
  'sid_guard',
  'uid_tt',
]);
// Reduced from 3 to lower simultaneous TikTok page pressure and reduce
// the chance of all workers hitting a degraded page at the same moment.
const PER_POST_CONCURRENCY = 2;
const RATE_LIMIT_BACKOFF_MS = 5000;
const CACHE_MAX_AGE_MS = 24 * 60 * 60 * 1000;
// How long to wait for /api/comment/list/ to fire after clicking the Comments tab
const FIRST_PAGE_TIMEOUT_MS = 10000;
// Patient timeout for the serial retry pass — give TikTok more time to recover
const FIRST_PAGE_TIMEOUT_MS_PATIENT = 15000;
// How long to wait for the Comments tab selector to appear (normal vs patient)
const COMMENTS_TAB_WAIT_MS = 5000;
const COMMENTS_TAB_WAIT_MS_PATIENT = 8000;
// Backoff between posts during the serial retry pass
const SERIAL_RETRY_BACKOFF_MS = 2000;
// Courtesy delay between pagination requests
const PAGINATION_DELAY_MS = 500;
// DOM-scroll fallback caps (used only when page-1 capture fails)
const DOM_FALLBACK_MAX_SCROLLS = 6;
const DOM_FALLBACK_SCROLL_GAP_MS = 600;
const DOM_FALLBACK_TOTAL_BUDGET_MS = 10000;
// How many posts must fail with empty_body / status!=0 before we classify the
// whole run as an auth/signing failure and short-circuit.
const STRUCTURAL_FAILURE_THRESHOLD = 3;

function classifiedAuthError(message) {
  const err = new Error(message);
  err.code = 'TIKTOK_AUTH_OR_SIGNING';
  err.userMessage =
    'TikTok session looks logged out or signing-blocked. Reconnect TikTok and retry.';
  return err;
}

/**
 * Used when the Comments tab never rendered even after the serial retry pass.
 * The session IS still valid (preflight passed) but TikTok throttled/challenged
 * our scrape. Distinct from auth failure so callers can advise appropriately.
 */
function classifiedThrottleError(message) {
  const err = new Error(message);
  err.code = 'TIKTOK_THROTTLED_OR_CHALLENGED';
  err.userMessage =
    'TikTok is rate-limiting comment fetches right now (too many simultaneous scrapes). ' +
    'Your existing comments were kept — wait a few minutes and retry, or run TikTok on its own.';
  return err;
}

// TikTok sometimes serialises has_more / status_code / cursor as strings
// ('1', 'true', '0'). Strict === checks silently ended pagination after page 1.
function _truthyFlag(v) {
  if (v === true || v === 1) return true;
  if (typeof v === 'string') {
    const t = v.trim().toLowerCase();
    return t === '1' || t === 'true';
  }
  return false;
}

function _isOkStatus(v) {
  if (v === 0) return true;
  return typeof v === 'string' && v.trim() !== '' && Number(v) === 0;
}

// A usable pagination cursor: non-zero number or non-empty, non-"0" string.
function _normCursor(v) {
  if (typeof v === 'number') return Number.isFinite(v) && v !== 0 ? v : 0;
  if (typeof v === 'string') {
    const t = v.trim();
    return t === '' || Number(t) === 0 ? 0 : t;
  }
  return 0;
}

function _cancelledError() {
  return Object.assign(new Error('Scrape cancelled'), { code: 'CANCELLED' });
}

function _isRateLimitError(message) {
  return /429|rate.?limit|too many requests/i.test(String(message || ''));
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

// Sleep that resolves after `ms` or rejects with CANCELLED if `signal` aborts.
// Used in pagination loops so a 500ms courtesy delay can't block cancellation.
// In-flight Playwright waits (page.goto, page.waitForResponse) are NOT tied to
// the signal — they unblock via their own timeouts (max NAV_TIMEOUT_MS = 25s),
// so a cancel may take up to one timeout window to take effect. Acceptable
// vs. the complexity of tearing down the browser context mid-wait.
function _abortableDelay(ms, signal) {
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

/**
 * Scrapes dedicated comments for all recent posts of a TikTok account.
 */
async function scrapeComments(config, onProgress) {
  const username = config.platform?.username;
  const userData = config.userDataPath;
  const maxPosts = config.maxPosts || 20;
  const signal = config.signal || null;
  const commentCache = config.commentCache || null;
  // Optional pre-discovered posts from the caller (typically the previous
  // successful post-scrape result from the store). TikTok's /api/post/item_list/
  // endpoint requires a request-signing algorithm we don't implement, so in
  // practice fresh post discovery returns 0 items — but per-video comment
  // fetching works fine when we already know the video IDs. Pass cached posts
  // to bypass the discovery step entirely.
  const cachedPosts = Array.isArray(config.posts) ? config.posts : null;

  if (!username) throw new Error('TikTok comments: username is required');

  const progress = (msg, extra) => {
    logger.info(`TikTok comments: ${msg}`);
    if (typeof onProgress === 'function') onProgress(msg, extra);
  };

  if (signal && signal.aborted) throw _cancelledError();

  progress(`Starting comment scrape for @${username}...`);

  const { context, page } = await createContext(username, userData, { headless: true });

  let timeoutId;
  const timeoutPromise = new Promise((_, reject) => {
    timeoutId = setTimeout(
      () => reject(new Error('TikTok comment scrape timed out after 10 minutes')),
      SCRAPE_TIMEOUT_MS
    );
  });

  try {
    return await Promise.race([
      _scrapeCommentsInner(context, page, username, maxPosts, progress, cachedPosts, signal, commentCache, null, userData),
      timeoutPromise,
    ]);
  } finally {
    clearTimeout(timeoutId);
    try { await context.close(); } catch (_) { /* best-effort close */ }
  }
}

async function _scrapeCommentsInner(context, page, username, maxPosts, progress, cachedPosts, signal, commentCache, testOverrides = null, userDataPath = null) {
  if (signal && signal.aborted) throw _cancelledError();
  const fetchCommentsForVideoFn =
    (testOverrides && testOverrides._fetchCommentsForVideo) || _fetchCommentsForVideo;
  const preflightFn =
    (testOverrides && testOverrides._preflightSession) || _preflightSession;
  let posts;

  if (cachedPosts && cachedPosts.length > 0) {
    // Fast-path: caller supplied known posts (e.g. from the last successful
    // post-scrape wave). Normalize to the shape _fetchCommentsForVideo expects.
    progress(`Using ${cachedPosts.length} cached posts — skipping discovery...`);
    posts = cachedPosts.slice(0, maxPosts).map((p) => ({
      id: p.id || p.external_post_id || p.shortcode || '',
      url: p.url || (p.id ? `https://www.tiktok.com/@${username}/video/${p.id}` : ''),
      caption: p.caption || '',
      date: p.date || p.published_at || '',
      likes: p.likes || 0,
      comments: (typeof p.comments === 'number') ? p.comments : (p.commentCount || 0),
    })).filter((p) => p.id);
  } else {
    // Phase 1 fallback: discover posts live. Only works if TikTok's
    // /api/post/item_list/ isn't currently blocked by request-signing
    // requirements (see tiktok-posts.js comments).
    progress('Loading profile and discovering posts...');

    const profileCapture = createResponseCapture(page);
    page.on('response', profileCapture.onResponse);
    let profileData;
    try {
      profileData = await scrapeProfile(page, username);
      await delay(3000);
    } finally {
      page.off('response', profileCapture.onResponse);
    }

    const capturedResponses = await profileCapture.getResults();
    const { secUid } = profileData;
    posts = await scrapePosts(page, username, secUid, maxPosts, capturedResponses);
  }

  if (posts.length === 0) {
    progress('No posts found — nothing to scrape.');
    return {
      platform: 'tiktok', username, postCount: 0, totalComments: 0,
      posts: [], scraped_at: new Date().toISOString(),
    };
  }

  // Lightweight session/auth preflight. If the profile shell doesn't render
  // recognizable rehydration data, classify as auth/signing failure and abort
  // before we burn time per-post.
  //
  // scraper-efficiency-15: in the fast-path (cachedPosts supplied) the profile
  // page was never loaded, so the old preflight issued a full page.goto (up to
  // NAV_TIMEOUT_MS=25s) purely to re-check session validity. Since we launched
  // with a stored session, a cookie-existence check is enough — it avoids the
  // redundant navigation. The full rehydration preflight stays for the live
  // fallback path, where scrapeProfile() already loaded the page above, so the
  // rehydration data is present without an extra navigation.
  if (signal && signal.aborted) throw _cancelledError();
  const usedCachedPosts = !!(cachedPosts && cachedPosts.length > 0);
  await preflightFn(page, username, progress, { context, fast: usedCachedPosts });

  progress(`Found ${posts.length} posts. Fetching comments...`);

  // Phase 2: For each post, click Comments tab + capture first response + paginate
  const results = new Array(posts.length);
  let totalComments = 0;
  let structuralFailures = 0; // empty_body or status!=0 / no API response
  let postsWithComments = 0;
  let nextIdx = 0;
  let concurrency = Math.min(PER_POST_CONCURRENCY, posts.length);
  const workerPages = [page];

  // Tracks which post indices failed structurally in the first pass so the
  // serial retry pass knows what to revisit.
  const structurallyFailedIndices = [];

  const fetchOne = async (i, workerPage, opts = {}) => {
    if (signal && signal.aborted) throw _cancelledError();
    const post = posts[i];
    const videoUrl = post.url || `https://www.tiktok.com/@${username}/video/${post.id}`;

    // Strict === 0 + sanity guard: only skip when the count is explicitly
    // zero AND the post shows other signs of activity. If likes AND views
    // are both 0, the previous post-scrape probably failed to extract this
    // post — refetch instead of caching a permanent gap.
    const looksMissing = ((post.likes || 0) === 0) && ((post.views ?? 0) === 0);
    if (post.comments === 0 && !looksMissing) {
      results[i] = { ..._buildPostResult(post, videoUrl, [], null), skipped_reason: 'zero_commentCount' };
      logger.info(`TikTok comments: post ${post.id} declared 0 comments — skipping fetch`);
      return { rateLimited: false };
    }

    const cached = _cacheHit(commentCache, String(post.id || ''), post.comments);
    if (cached) {
      results[i] = cached;
      postsWithComments++;
      totalComments += cached.comments.length;
      logger.info(`TikTok comments: post ${post.id} unchanged since cache — reusing ${cached.comments.length} comments`);
      return { rateLimited: false };
    }

    progress(`Post ${i + 1}/${posts.length}: "${(post.caption || post.id).substring(0, 50)}"`, { step: { phase: 'comments', current: i + 1, total: posts.length } });

    let postComments = [];
    let error;
    let structural = false;

    try {
      const result = await fetchCommentsForVideoFn(workerPage, post.id, videoUrl, signal, opts);
      postComments = result.comments;
      if (result.error) error = result.error;
      if (result.structural) structural = true;
    } catch (e) {
      if (e && e.code === 'CANCELLED') throw e;
      error = e.message;
      structural = true;
      logger.warn(`TikTok comments: post ${post.id} failed — ${e.message}`);
    }

    // Flag posts where we expected comments but got none (and no other error is set)
    if (!error && post.comments > 0 && postComments.length === 0) {
      error = 'no comments returned despite commentCount > 0';
    }

    if (postComments.length > 0) postsWithComments++;
    if (structural) {
      structuralFailures++;
      structurallyFailedIndices.push(i);
    }

    totalComments += postComments.length;
    progress(`  → ${postComments.length} comments${error ? ` (${error})` : ''}`);

    const ttTruncated = postComments.length >= MAX_COMMENTS_PER_POST;
    results[i] = _buildPostResult(post, videoUrl, postComments, error, ttTruncated);
    return {
      rateLimited: _isRateLimitError(error),
    };
  };

  const worker = async (workerIdx, workerPage) => {
    // Per-worker stagger: prevents all workers from hitting TikTok simultaneously
    // on start. Use a deterministic index-based delay (no Math.random).
    if (workerIdx > 0) {
      await _abortableDelay(150 * workerIdx, signal);
    }
    while (true) {
      if (workerIdx >= concurrency) return; // dropped below this slot via backoff
      if (signal && signal.aborted) throw _cancelledError();
      const i = nextIdx++;
      if (i >= posts.length) return;

      const result = await fetchOne(i, workerPage);

      // NOTE: Do NOT throw the classified error here mid-loop. Let the first
      // (concurrent) pass complete fully so we record all structural failures.
      // The decision to throw (or retry) is made after the pass, below.

      if (result.rateLimited) {
        concurrency = Math.max(1, Math.floor(concurrency / 2));
        logger.info(`TikTok comments: 429 detected — backing off to ${concurrency} concurrent`);
        await _abortableDelay(RATE_LIMIT_BACKOFF_MS, signal);
      }
    }
  };

  try {
    // Spawn extra worker pages inside the try so a mid-loop newPage() throw
    // still hits the finally and closes the partial pages it created.
    if (context && typeof context.newPage === 'function') {
      const workerCount = Math.min(PER_POST_CONCURRENCY, posts.length);
      for (let i = 1; i < workerCount; i++) {
        workerPages.push(await context.newPage());
      }
    } else {
      concurrency = 1;
    }

    const initialConcurrency = concurrency;
    await Promise.all(
      workerPages.slice(0, initialConcurrency).map((workerPage, idx) => worker(idx, workerPage)),
    );

    // -----------------------------------------------------------------------
    // Serial retry pass: if all structurally-failed posts yielded 0 successes
    // in the concurrent pass, retry them one-at-a-time with patient timing.
    // This handles TikTok throttling the degraded page under concurrent load.
    // -----------------------------------------------------------------------
    if (postsWithComments === 0 && structuralFailures >= STRUCTURAL_FAILURE_THRESHOLD) {
      logger.warn(
        `TikTok comments: ${structuralFailures} structural failures, 0 successes — ` +
        `starting serial retry pass over ${structurallyFailedIndices.length} posts (patient=true)`
      );

      // Reset structural counters so the retry can tally fresh results.
      // postsWithComments accumulates inside fetchOne which we reuse.
      // We must NOT reset postsWithComments here because fetchOne increments it.
      const retryIndices = structurallyFailedIndices.slice(); // snapshot

      // Remove retried indices from the structurallyFailedIndices list so that
      // we can accurately detect if the retry pass itself yields all-structural.
      structurallyFailedIndices.length = 0;
      const retryStructuralFailures = { count: 0 };

      for (const i of retryIndices) {
        if (signal && signal.aborted) throw _cancelledError();
        await _abortableDelay(SERIAL_RETRY_BACKOFF_MS, signal);
        logger.info(`TikTok comments: serial retry post index ${i} (${posts[i].id}) — patient mode`);
        try {
          await fetchOne(i, page, { patient: true, attempt: 2 });
          // fetchOne already updates postsWithComments / structuralFailures /
          // structurallyFailedIndices via closures — check after each retry.
        } catch (e) {
          if (e && e.code === 'CANCELLED') throw e;
          retryStructuralFailures.count++;
          logger.warn(`TikTok comments: serial retry post ${posts[i].id} threw — ${e.message}`);
        }
      }

      if (postsWithComments > 0) {
        logger.info(
          `TikTok comments: serial retry recovered ${postsWithComments} posts with comments`
        );
      } else {
        // Both passes failed. Capture a debug artifact and throw a throttle error.
        const failedId = retryIndices.length > 0 ? String(posts[retryIndices[0]].id) : 'unknown';
        logger.warn(
          `TikTok comments: serial retry failed — capturing artifact and throwing throttle error`
        );
        const artifactDir = await captureFailureArtifact(page, {
          username,
          videoId: failedId,
          reason: 'comments-tab-never-rendered-after-retry',
          userDataPath,
        });
        if (artifactDir) {
          logger.info(`TikTok comments: serial retry failed — capturing artifact at ${artifactDir}`);
        }
        throw classifiedThrottleError(
          `TikTok comments: Comments tab never rendered on ${structuralFailures} posts even after serial retry — ` +
          `TikTok is likely throttling or challenging this session.`
        );
      }
    }
  } finally {
    await Promise.all(workerPages.slice(1).map(p => p.close().catch(() => {})));
  }

  progress(`Done. ${totalComments} comments across ${results.length} posts.`);

  return {
    platform: 'tiktok',
    username,
    postCount: results.length,
    totalComments,
    posts: results,
    scraped_at: new Date().toISOString(),
  };
}

function _buildPostResult(post, videoUrl, comments, error, truncated) {
  return {
    shortcode: post.id,
    caption: post.caption || '',
    date: post.date || '',
    type: post.type || 'video',
    likes: post.likes || 0,
    ...(post.shares != null ? { shares: post.shares } : {}),
    ...(post.saves != null ? { saves: post.saves } : {}),
    commentCount: post.comments || 0,
    url: videoUrl,
    comments,
    ...(error ? { error } : {}),
    ...(truncated ? { truncated: true } : {}),
  };
}

/**
 * Navigates to a video page, clicks the Comments tab so TikTok's JS fires
 * /api/comment/list/ with its own signed parameters, captures that first-page
 * response, then paginates by reusing the captured signed URL (only swapping
 * cursor/count) so signing/session params survive.
 *
 * Returns { comments: Array, error: string|null, structural: boolean }
 *   - structural=true means the failure shape (empty_body, status!=0, missing
 *     first response) suggests auth/signing trouble; the runner uses this to
 *     decide whether to short-circuit the whole run.
 *
 * opts.patient  — use longer timeouts (serial retry pass)
 * opts.attempt  — attempt number, for logging
 */
async function _fetchCommentsForVideo(page, videoId, videoUrl, signal, opts = {}) {
  if (signal && signal.aborted) throw _cancelledError();
  const isCommentUrl = (url) =>
    url.includes('/api/comment/list') || url.includes('/comment/list/');

  const patient = Boolean(opts.patient);
  const attemptNum = opts.attempt || 1;
  const firstPageTimeout = patient ? FIRST_PAGE_TIMEOUT_MS_PATIENT : FIRST_PAGE_TIMEOUT_MS;
  const tabWaitMs = patient ? COMMENTS_TAB_WAIT_MS_PATIENT : COMMENTS_TAB_WAIT_MS;

  // Register BEFORE navigation so we don't miss responses that fire during load
  const firstPagePromise = page.waitForResponse(
    (r) => isCommentUrl(r.url()),
    { timeout: firstPageTimeout }
  ).catch(() => null);

  await page.goto(videoUrl, { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT_MS });

  // Nudge lazy-render: a small scroll down helps TikTok's JS initialize the
  // Comments panel even when the page is still hydrating.
  try {
    await page.mouse.wheel(0, 600);
  } catch (_) { /* best-effort */ }

  // Try to click the Comments tab using multiple selectors in priority order.
  // We wait for each selector to become visible before clicking, with a shared
  // budget (tabWaitMs). Longer budget on patient/retry pass to handle slow pages.
  const COMMENTS_TAB_SELECTORS = [
    // Primary: aria role (most stable across TikTok redesigns)
    async () => {
      const el = page.getByRole('button', { name: 'Comments' }).first();
      await el.waitFor({ state: 'visible', timeout: tabWaitMs });
      return el;
    },
    // Fallback 1: dedicated comment icon e2e tag
    async () => {
      const el = page.locator('[data-e2e="comment-icon"]').first();
      await el.waitFor({ state: 'visible', timeout: tabWaitMs });
      return el;
    },
    // Fallback 2: browse-comment button
    async () => {
      const el = page.locator('[data-e2e="browse-comment"]').first();
      await el.waitFor({ state: 'visible', timeout: tabWaitMs });
      return el;
    },
    // Fallback 3: any element with "comment" in data-e2e (broadest)
    async () => {
      const el = page.locator('[data-e2e*="comment"]').first();
      await el.waitFor({ state: 'visible', timeout: tabWaitMs });
      return el;
    },
  ];

  let tabClicked = false;
  for (const trySelector of COMMENTS_TAB_SELECTORS) {
    try {
      const el = await trySelector();
      await el.click({ timeout: 3000 });
      tabClicked = true;
      break;
    } catch (_) { /* try next selector */ }
  }

  if (!tabClicked) {
    logger.info(
      `TikTok comments: Comments tab not found for ${videoId} (attempt ${attemptNum}), waiting for API response anyway`
    );
  }

  // Wait for TikTok's JS to fire /api/comment/list/
  const firstResponse = await firstPagePromise;

  if (!firstResponse) {
    logger.warn(
      `TikTok comments: no comment API response after click for ${videoId} (attempt ${attemptNum})`
    );
    // Last-resort: best-effort bounded DOM scroll. Never replaces signed API capture.
    const fallback = await _domScrollFallback(page, videoId).catch((e) => ({
      comments: [],
      error: `DOM fallback failed: ${e.message}`,
    }));
    if (fallback.comments && fallback.comments.length > 0) {
      return { comments: fallback.comments, error: null, structural: false };
    }
    return {
      comments: [],
      error: 'no comment API response after clicking Comments tab',
      structural: true,
    };
  }

  const signedUrl = firstResponse.url();

  const firstJson = await firstResponse.json().catch(() => null);
  if (!firstJson) {
    return {
      comments: [],
      error: 'could not parse first comment page response',
      structural: true,
    };
  }

  // TikTok comment payloads use status_code; post payloads use statusCode — check both
  const firstStatus = firstJson.status_code ?? firstJson.statusCode;
  if (!_isOkStatus(firstStatus)) {
    return {
      comments: [],
      error: `status ${firstStatus ?? 'unknown'}`,
      structural: true,
    };
  }

  const allComments = new Map();
  _mergeComments(allComments, firstJson.comments || []);
  logger.info(`TikTok comments: page 1 for ${videoId}: ${allComments.size} comments, cursor=${firstJson.cursor}`);

  const hasMoreAfterFirst = _truthyFlag(firstJson.has_more);
  if (!hasMoreAfterFirst || allComments.size >= MAX_COMMENTS_PER_POST) {
    return { comments: Array.from(allComments.values()), error: null, structural: false };
  }

  // Pages 2+ reuse the signed page-1 URL so msToken/X-Bogus/_signature/aweme_id
  // and any other TikTok-injected params survive — we only mutate cursor/count.
  let cursor = _normCursor(firstJson.cursor);
  let pageNum = 1;
  let fetchError = null;

  while (cursor && allComments.size < MAX_COMMENTS_PER_POST) {
    if (signal && signal.aborted) throw _cancelledError();
    const url = rewriteUrlParams(signedUrl, {
      cursor: String(cursor),
      count: '20',
    });

    let data;
    try {
      data = await browserFetch(page, url);
    } catch (e) {
      fetchError = `paginated fetch truncated at page ${pageNum + 1}: ${e.message}`;
      logger.warn(`TikTok comments: ${fetchError} for ${videoId}`);
      break;
    }

    const status = data?.status_code ?? data?.statusCode;
    if (!_isOkStatus(status)) {
      fetchError = `paginated fetch truncated at page ${pageNum + 1}: status ${status ?? 'unknown'}`;
      logger.warn(`TikTok comments: ${fetchError} for ${videoId}`);
      break;
    }

    const before = allComments.size;
    _mergeComments(allComments, data.comments || []);
    logger.info(
      `TikTok comments: page ${pageNum + 1} for ${videoId}: +${allComments.size - before} comments, cursor=${data.cursor}`
    );

    const hasMore = _truthyFlag(data.has_more);
    cursor = _normCursor(data.cursor);
    pageNum++;

    if (!hasMore) break;
    if (allComments.size < MAX_COMMENTS_PER_POST) await _abortableDelay(PAGINATION_DELAY_MS, signal);
  }

  return {
    comments: Array.from(allComments.values()).slice(0, MAX_COMMENTS_PER_POST),
    error: fetchError,
    structural: false,
  };
}

/**
 * Lightweight session/auth preflight. Loads the profile page and checks
 * whether TikTok served a recognizable logged-in shell (rehydration data with
 * a user object). If absent we throw a classified TIKTOK_AUTH_OR_SIGNING
 * error so the runner surfaces it cleanly without saving zero-comment data.
 */
async function _preflightSession(page, username, progress, opts = {}) {
  progress(`Preflight: checking TikTok session for @${username}...`);

  // scraper-efficiency-15 fast-path: when posts were supplied from cache, the
  // profile page was never loaded. Rather than burn a full page.goto (up to
  // NAV_TIMEOUT_MS=25s) purely to re-verify the session, check that the
  // launched context carries TikTok auth cookies. If they're present the
  // session is valid by definition, so we skip the navigation entirely. If
  // they're absent we fall through to the full rehydration preflight — the
  // auth gate is never weakened, only made faster on the happy path.
  if (opts.fast && opts.context && typeof opts.context.cookies === 'function') {
    let hasSessionCookie = false;
    try {
      const cookies = await opts.context.cookies('https://www.tiktok.com');
      hasSessionCookie = Array.isArray(cookies) && cookies.some(
        (c) => c && SESSION_COOKIE_NAMES.has(c.name) && c.value
      );
    } catch (_) {
      hasSessionCookie = false; // cookie read failed → fall through to full check
    }
    if (hasSessionCookie) return;
  }

  try {
    await page.goto(`https://www.tiktok.com/@${username}`, {
      waitUntil: 'domcontentloaded',
      timeout: NAV_TIMEOUT_MS,
    });
  } catch (e) {
    throw classifiedAuthError(`TikTok preflight: failed to load profile page (${e.message}).`);
  }

  const rehydration = await extractRehydrationData(page);
  if (!_rehydrationLooksLoggedIn(rehydration, username)) {
    throw classifiedAuthError(
      'TikTok preflight: profile shell missing rehydration data — likely logged out, region-blocked, or signing-blocked.'
    );
  }
}

function _rehydrationLooksLoggedIn(rehydration, username) {
  if (!rehydration || typeof rehydration !== 'object') return false;
  // TikTok stuffs page state under __DEFAULT_SCOPE__ → "webapp.user-detail" etc.
  // We accept the preflight if any nested object names the requested user,
  // exposes a secUid, or carries a userInfo/user shape — those only appear on
  // a healthy profile render.
  const needle = String(username || '').toLowerCase();
  let looksLoggedIn = false;
  const visit = (node, depth) => {
    if (looksLoggedIn || !node || depth > 6) return;
    if (typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item, depth + 1);
      return;
    }
    if (node.secUid && typeof node.secUid === 'string') {
      looksLoggedIn = true;
      return;
    }
    if (node.userInfo && typeof node.userInfo === 'object') {
      looksLoggedIn = true;
      return;
    }
    if (
      needle &&
      typeof node.uniqueId === 'string' &&
      node.uniqueId.toLowerCase() === needle
    ) {
      looksLoggedIn = true;
      return;
    }
    for (const v of Object.values(node)) visit(v, depth + 1);
  };
  visit(rehydration, 0);
  return looksLoggedIn;
}

/**
 * Best-effort, bounded DOM-scroll fallback. Used only when page-1 API capture
 * fails. Never replaces signed API capture — TikTok's DOM is volatile, so this
 * is intentionally minimal and capped on iterations and wall-time.
 *
 * Tests cover the helper's caps and early-return shape via stubbed page.evaluate;
 * we do not assert against TikTok's live DOM.
 */
async function _domScrollFallback(page, videoId) {
  const startedAt = Date.now();
  const scrolled = await page.evaluate(
    async ({ maxScrolls, gapMs, budgetMs }) => {
      const SELECTORS = [
        '[data-e2e="comment-list"]',
        // Substring match — also covers class hashes like DivCommentListContainer-xyz.
        '[class*="CommentListContainer"]',
        // Broader structural fallbacks for markup drift:
        '[class*="DivCommentList"]',
        '[id*="comment"] [class*="List"]',
      ];
      let container = null;
      for (const sel of SELECTORS) {
        const el = document.querySelector(sel);
        if (el) { container = el; break; }
      }
      // Include the tried selectors in the reason so live selector drift is
      // diagnosable straight from the log line.
      if (!container) {
        return { items: [], reason: `container-not-found (tried: ${SELECTORS.join(', ')})` };
      }

      const startedAt = Date.now();
      const seen = new Map();
      const collect = () => {
        const nodes = container.querySelectorAll(
          '[data-e2e="comment-level-1"], [data-e2e="comment-item"], [class*="CommentItemContainer"]'
        );
        for (const n of nodes) {
          const text = (n.textContent || '').trim().slice(0, 500);
          const userEl = n.querySelector('[data-e2e="comment-username-1"], a[href^="/@"]');
          const user = userEl ? (userEl.textContent || '').trim() : '';
          const key = `${user}:${text.slice(0, 60)}`;
          if (text && !seen.has(key)) seen.set(key, { id: '', user, text, likes: 0, date: '', replies: 0 });
        }
      };

      collect();
      for (let i = 0; i < maxScrolls; i++) {
        if (Date.now() - startedAt > budgetMs) break;
        container.scrollTop = container.scrollHeight;
        await new Promise((r) => setTimeout(r, gapMs));
        collect();
      }
      return { items: Array.from(seen.values()), reason: 'scrolled' };
    },
    {
      maxScrolls: DOM_FALLBACK_MAX_SCROLLS,
      gapMs: DOM_FALLBACK_SCROLL_GAP_MS,
      budgetMs: DOM_FALLBACK_TOTAL_BUDGET_MS,
    }
  );
  const elapsed = Date.now() - startedAt;
  logger.info(
    `TikTok comments: DOM fallback for ${videoId}: ${
      (scrolled && scrolled.items && scrolled.items.length) || 0
    } items in ${elapsed}ms (${scrolled?.reason})`
  );
  return { comments: (scrolled && scrolled.items) || [] };
}


function _mergeComments(map, items) {
  for (const c of items) {
    const comment = _normalizeComment(c);
    if (comment) {
      const key = comment.id || `${comment.user}:${comment.text.substring(0, 30)}`;
      map.set(key, comment);
    }
  }
}

function _normalizeComment(c) {
  if (!c) return null;

  const id = c.cid || c.comment_id || c.id || '';
  const user =
    c.user?.unique_id ||
    c.user?.nickname ||
    c.author?.unique_id ||
    c.author?.nickname ||
    c.nickname ||
    '';
  const text = (c.text || c.content || '').substring(0, 500);
  const likes = _safeInt(c.digg_count ?? c.like_count ?? 0);
  const replyCount = _safeInt(c.reply_comment_total ?? c.reply_count ?? 0);

  let date = '';
  const ts = c.create_time || c.createTime;
  if (ts) date = new Date(Number(ts) * 1000).toISOString();

  if (!text && !user) return null;

  return { id, user, text, likes, date, replies: replyCount };
}

// _safeInt moved to ../shared/_safe-int (DEEP-045): one shared, Math.trunc, null-preserving.

module.exports = {
  scrapeComments,
  // exported for unit tests; not part of the public scraper API
  __test: {
    _domScrollFallback,
    _rehydrationLooksLoggedIn,
    _abortableDelay,
    _cacheHit,
    _fetchCommentsForVideo,
    _normalizeComment,
    _mergeComments,
    _scrapeCommentsInner: (...args) => {
      if (args.length === 6) return _scrapeCommentsInner(null, ...args);
      return _scrapeCommentsInner(...args);
    },
    DOM_FALLBACK_MAX_SCROLLS,
    DOM_FALLBACK_SCROLL_GAP_MS,
    DOM_FALLBACK_TOTAL_BUDGET_MS,
    MAX_COMMENTS_PER_POST,
    CACHE_MAX_AGE_MS,
    PER_POST_CONCURRENCY,
    _buildPostResult,
  },
};
