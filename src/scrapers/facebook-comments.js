// TRAILER SEAM — desktop-side collection.
// This module is part of the desktop collector "trailer": it is bolted on, not
// welded in, and is REMOVED WHOLESALE when server-side collection lands.
// Replaced by: Supabase Vault token custody + pg_cron refresh + server-side
// collectors, reached only through the versioned HTTP client.
// Rule: docs/alpha/INTERNAL-OPERATIONAL-PLAN.md (Trailer Contract, seam markers).

/**
 * Facebook Comment Scraper
 *
 * Uses the same Playwright persistent browser session as the main Facebook scraper.
 * Navigates to each post URL and extracts comments from the DOM.
 *
 * Strategy:
 * 1. Load cached post data to get post URLs (or scrape fresh if needed)
 * 2. For each post with a URL, navigate to it and extract visible comments
 * 3. Scroll to load more comments up to maxComments per post
 * 4. Return in the same shape as instagram-comments / tiktok-comments
 */

const crypto = require('crypto');
const logger = require('../utils/logger');
const { createContext } = require('../../electron/facebook-browser');
const { checkAborted, delay, abortableGoto } = require('./custom-scraper-helpers');

const SCRAPE_TIMEOUT_MS = 10 * 60 * 1000; // 10 minute limit
const MAX_COMMENTS_PER_POST = 50;          // cap per post — FB DOM extraction is slower
const POST_DELAY_MS = 1000;                // delay between posts (anti-rate-limit)
const SCROLL_DELAY_MS = 750;               // delay between scroll attempts within a post
const MAX_SCROLL_ATTEMPTS = 5;             // max scroll rounds per post to load more comments
// Load-more/expand rounds allowed while extraction is STILL empty. On the
// mobile-web variant (iPhone Safari UA) comments frequently render below the
// fold or behind a "View comments" expander, so a first-pass zero is expected
// and must not abort the post immediately.
const EMPTY_EXTRACTION_MAX_ATTEMPTS = 3;
const NAV_TIMEOUT_MS = 30000;
const FB_AUTH_COOKIE = 'c_user';
const CACHE_MAX_AGE_MS = 24 * 60 * 60 * 1000;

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
  // would have fetched. If the post has 200 comments and our cap is 50,
  // last run capped at 50 and so would this one — those 50 are still the
  // same top-50-by-DOM-order as long as the declared count is unchanged
  // (already enforced above).
  const requiredLength = Math.min(declaredCount, MAX_COMMENTS_PER_POST);
  if (entry.comments.length < requiredLength) return null;
  return entry;
}

/**
 * Scrape comments for recent posts of a Facebook page.
 *
 * @param {Object} config - { platform: { pageId, ... }, userDataPath, maxPosts, signal? }
 * @param {Function} onProgress - (message) => void
 * @returns {Object} { platform, username, postCount, totalComments, posts, scraped_at }
 */
async function scrapeComments(config, onProgress = () => {}) {
  const pageId = (config.platform?.pageId || config.platform?.username || '').trim();
  const userData = config.userDataPath;
  const maxPosts = config.maxPosts || 20;
  const signal = config.signal;
  const commentCache = config.commentCache || null;

  if (!pageId) {
    throw new Error('Facebook comments: page identifier is required — open the artist drawer and set the Facebook page ID/username.');
  }
  if (!userData) {
    throw new Error('Facebook session required — connect Facebook from the artist drawer or Usage & Debug → Browser sessions.');
  }

  logger.info(`Facebook Comments: launching session for "${pageId}"`);
  onProgress(`Launching browser session for "${pageId}"...`);

  const { context, page } = await createContext(pageId, userData, { headless: true });

  let timeoutId;
  const timeoutPromise = new Promise((_, reject) => {
    timeoutId = setTimeout(
      () => reject(new Error('Facebook comment scrape timed out after 10 minutes')),
      SCRAPE_TIMEOUT_MS
    );
  });

  try {
    const injectedPosts = config.posts || [];
    const result = await Promise.race([
      _scrapeCommentsInner(context, page, pageId, maxPosts, signal, onProgress, injectedPosts, commentCache),
      timeoutPromise,
    ]);
    return result;
  } finally {
    clearTimeout(timeoutId);
    try { await context.close(); } catch (_e) { /* ignore */ }
  }
}

async function _scrapeCommentsInner(context, page, pageId, maxPosts, signal, onProgress, injectedPosts, commentCache, testOverrides = null) {
  const fetchCommentsForPostFn =
    (testOverrides && testOverrides._fetchCommentsForPost) || _fetchCommentsForPost;
  const skipSessionCheck = !!(testOverrides && testOverrides._skipSessionCheck);

  if (!skipSessionCheck) {
    const allCookies = [
      ...(await context.cookies('https://www.facebook.com')),
      ...(await context.cookies('https://mbasic.facebook.com')),
    ];
    const sessionCookie = allCookies.find(c => c.name === FB_AUTH_COOKIE && c.value);
    if (!sessionCookie) {
      throw new Error('FACEBOOK_AUTH_REQUIRED — connect Facebook in Settings');
    }
    logger.info(`Facebook Comments: session OK (c_user: ${sessionCookie.value.slice(0, 6)}...)`);
  }
  checkAborted(signal);

  // Use posts pre-loaded by the IPC handler (from cached analytics data),
  // or discover them by navigating to the page profile.
  let posts = injectedPosts || [];

  if (!posts || posts.length === 0) {
    // Discover posts by navigating to the page profile
    onProgress('Discovering recent posts...');
    posts = await _discoverPosts(page, pageId, maxPosts, signal);
  }

  if (posts.length === 0) {
    onProgress('No posts found — nothing to scrape.');
    return {
      platform: 'facebook',
      username: pageId,
      postCount: 0,
      totalComments: 0,
      posts: [],
      scraped_at: new Date().toISOString(),
    };
  }

  // Limit to maxPosts
  const targetPosts = posts.slice(0, maxPosts);
  logger.info(`Facebook Comments: processing ${targetPosts.length} posts for "${pageId}"`);
  onProgress(`Found ${targetPosts.length} posts. Fetching comments...`);

  // Phase 2: Scrape comments for each post
  const results = [];
  let totalComments = 0;

  for (let i = 0; i < targetPosts.length; i++) {
    checkAborted(signal);
    const post = targetPosts[i];
    const postUrl = post.url;

    onProgress(`Scraping comments for post ${i + 1}/${targetPosts.length} (${totalComments} comments so far)...`, { step: { phase: 'comments', current: i + 1, total: targetPosts.length } });

    // Strict === 0 + sanity guard: only skip when the count is explicitly
    // zero AND the post has nonzero likes. FB cached posts don't carry a
    // views field, so likes is our only "this post extracted OK" signal.
    // Runs before the URL-presence check so an URL-less but zero-count post
    // is recorded as a clean skip rather than as a fake "no URL" error.
    if (post.comments === 0 && (post.likes || 0) > 0) {
      logger.info(`Facebook Comments: post ${post.id || i} declared 0 comments — skipping fetch`);
      results.push({ ..._buildPostResult(post, []), skipped_reason: 'zero_commentCount' });
      continue;
    }

    const cached = _cacheHit(commentCache, String(post.id || ''), post.comments);
    if (cached) {
      results.push(cached);
      totalComments += cached.comments.length;
      logger.info(`Facebook Comments: post ${post.id} unchanged since cache — reusing ${cached.comments.length} comments`);
      continue;
    }

    if (!postUrl) {
      logger.info(`Facebook Comments: post ${post.id || i} has no URL — skipping`);
      results.push(_buildPostResult(post, [], 'no post URL available'));
      continue;
    }

    let postComments = [];
    let error;

    try {
      postComments = await fetchCommentsForPostFn(page, postUrl, signal);
    } catch (e) {
      if (e && e.code === 'CANCELLED') throw e;
      error = e.message;
      logger.warn(`Facebook Comments: post ${post.id || postUrl} failed — ${e.message}`);
    }

    totalComments += postComments.length;
    logger.info(`Facebook Comments: post ${post.id} — ${postComments.length} comments${error ? ` (${error})` : ''}`);

    const fbTruncated = postComments.length >= MAX_COMMENTS_PER_POST;
    results.push(_buildPostResult(post, postComments, error, fbTruncated));

    // Anti-rate-limit delay between posts
    if (i < targetPosts.length - 1) {
      await delay(POST_DELAY_MS, signal);
    }
  }

  onProgress(`Done! Scraped ${totalComments} comments from ${results.length} posts.`);

  return {
    platform: 'facebook',
    username: pageId,
    postCount: results.length,
    totalComments,
    posts: results,
    scraped_at: new Date().toISOString(),
  };
}

/**
 * Build a result entry for a single post (matches IG/TT shape).
 */
function _buildPostResult(post, comments, error, truncated) {
  return {
    shortcode: post.id || '',
    caption: post.caption || '',
    date: post.date || '',
    type: post.type || 'post',
    likes: post.likes || 0,
    commentCount: post.comments || post.commentCount || 0,
    url: post.url || '',
    comments,
    ...(error ? { error } : {}),
    ...(truncated ? { truncated: true } : {}),
  };
}

/**
 * Navigate to a single post URL and extract comments from the DOM.
 * Scrolls to load more comments up to MAX_COMMENTS_PER_POST.
 *
 * Returns an array of normalized comment objects.
 */
/**
 * DEEP-007: short stable hash of a post URL used to namespace its comment ids.
 */
function _postHash(postUrl) {
  return crypto
    .createHash('sha1')
    .update(String(postUrl || ''))
    .digest('hex')
    .slice(0, 10);
}

/**
 * DEEP-007: build a per-post-scoped external comment id. Two different posts can
 * have a comment at the same index without colliding because postHash differs.
 *
 * ST-12 (1.0.2 register) fix: the id used to be `fb_c_${postHash}_${index}`,
 * where `index` was the ORDINAL position in `allComments` (a Map rebuilt fresh
 * every scrape) at insertion time — i.e. DOM discovery order, not a property
 * of the comment itself. FB's own DOM order is not stable across scrapes
 * (edits, new comments, deletions, and the "Most relevant" vs "All comments"
 * filter all reorder or resize the list) — so ordinal N could name a totally
 * different real-world comment on the next scrape. Because the write model
 * upserts on (platform_key, external_comment_id, external_post_id), a reused
 * ordinal silently overwrote the PREVIOUS comment's text/author in place —
 * live-measured: 47 of 96 current-era FB comment ids carried more than one
 * distinct text across captures — while being reported as a normal, healthy
 * "skipped" (already-exists) upsert. Displaced comments were never lost from
 * the API; they were just relabeled onto the wrong stored identity.
 *
 * The fix derives the id from the comment's own CONTENT (author + text) —
 * the same (user, text-prefix) signature already used one line below to
 * dedup entries WITHIN a single scrape pass — hashed and scoped to the post.
 * The same comment (same author, same visible text) reappearing in a later
 * scrape, regardless of where FB now renders it, maps to the SAME id (correct
 * upsert-in-place). A genuinely different comment — including one that now
 * occupies a position a stale ordinal used to name — mints its OWN id and can
 * never again collide with or overwrite an unrelated comment's row. An edited
 * comment (same author, changed text) is treated as a new identity rather
 * than silently mutating history under someone else's id; that is the
 * correct tradeoff per this module's "never fabricate" posture.
 */
function _deriveCommentId(postHash, user, text) {
  const contentHash = crypto
    .createHash('sha1')
    .update(`${user || ''}\0${text || ''}`)
    .digest('hex')
    .slice(0, 16);
  return `fb_c_${postHash}_${contentHash}`;
}

async function _fetchCommentsForPost(page, postUrl, signal, timing = {}) {
  // `timing` is an internal knob so tests can drive the loop without real waits.
  const initialWaitMs = Number.isFinite(timing.initialWaitMs) ? timing.initialWaitMs : 3000;
  const scrollDelayMs = Number.isFinite(timing.scrollDelayMs) ? timing.scrollDelayMs : SCROLL_DELAY_MS;

  await abortableGoto(page, postUrl, { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT_MS }, signal);
  await delay(initialWaitMs, signal); // Wait for comments to render

  // Remove the "unsupported browser" overlay if present
  await page.evaluate(() => {
    const interstitial = document.querySelector('[id*="unsupported"], [id*="interstitial"]');
    if (interstitial) interstitial.remove();
  });

  // Reels surface (live-verified 2026-07-05): /PageName/videos/<id> permalinks
  // redirect to facebook.com/reel/<id> — the mcomponent (FB Lite web) markup.
  // There, comments are NOT in the DOM at all until a
  // div[role=button][aria-label="Comment, N comments"] opener is clicked,
  // which mounts a comment sheet. Detect the surface, open the sheet, and
  // wait patiently for its content before the extraction loop below runs.
  let sheetMode = false;
  if (await _detectReelSurface(page)) {
    const openedLabel = await _openReelCommentSheet(page);
    if (openedLabel) {
      sheetMode = true;
      const mounted = await _waitForSheetCommentNodes(page, signal, timing);
      // FB's "Most relevant" filter can hide comments in the sheet. Best-effort
      // switch to "All comments" when a control is reachable; if not, we accept
      // partial extraction (never fabricate).
      await _trySwitchCommentFilter(page, signal, timing);
      if (!mounted) {
        // Sheet opened but nothing rendered yet — give it one more beat before
        // the loop starts scrolling inside the sheet.
        await _waitForSheetCommentNodes(page, signal, timing);
      }
    }
  }

  const allComments = new Map();
  let scrollAttempts = 0;
  let emptyPasses = 0;       // consecutive-from-start passes that extracted nothing
  let extractionPasses = 0;  // total extraction rounds (diagnostics only)
  let lastRoot = '';         // which root selector the last extraction anchored to

  // DEEP-007: the stored comment id used to be `fb_c_${allComments.size}`, a
  // per-post counter that RESETS to 0 for every post (allComments is fresh per
  // post). All posts in a session share one captured_at, and the comments UNIQUE
  // is (platform_key, external_comment_id, captured_at) — so post 2's fb_c_0
  // collided with post 1's fb_c_0 and was silently dropped by ON CONFLICT DO
  // NOTHING. Scope the id to the post (a short stable hash of the post URL) so
  // ids from different posts can never collide.
  //
  // ST-12: the id's SECOND component also used to be `allComments.size` — the
  // ordinal insertion position — which is unstable across scrapes (see
  // _deriveCommentId's docstring). It is now a hash of the comment's own
  // (user, text) content instead, so the id no longer depends on discovery
  // order at all.
  const postHash = _postHash(postUrl);

  // Extract comments, scroll, and repeat
  while (scrollAttempts <= MAX_SCROLL_ATTEMPTS && allComments.size < MAX_COMMENTS_PER_POST) {
    checkAborted(signal);

    const { comments: extracted, root: extractionRoot } = await _extractCommentsOnce(page);
    lastRoot = extractionRoot || 'unknown';
    extractionPasses++;

    // Merge newly extracted comments (dedup by user+text)
    const sizeBefore = allComments.size;
    for (const c of extracted) {
      const key = `${c.user}\0${c.text.substring(0, 80)}`;
      if (!allComments.has(key) && allComments.size < MAX_COMMENTS_PER_POST) {
        allComments.set(key, {
          // DEEP-007: scope the id to this post so two posts' comments at the
          // same index cannot collide on the (platform_key, id, captured_at) UNIQUE.
          // ST-12: derive from (user, text) content, not insertion order.
          id: _deriveCommentId(postHash, c.user, c.text),
          user: c.user,
          text: c.text,
          likes: c.likes,
          date: c.date,
          replies: 0,
        });
      }
    }

    const newCount = allComments.size - sizeBefore;
    logger.info(`Facebook Comments: scroll ${scrollAttempts} — extracted ${extracted.length}, new: ${newCount}, total: ${allComments.size}`);

    if (newCount === 0 && allComments.size > 0) {
      // We already had comments and a further pass found nothing new — done.
      break;
    }

    if (newCount === 0 && allComments.size === 0) {
      // Empty extraction. This used to break IMMEDIATELY on the first pass,
      // which meant a post whose comments sit below the fold (or behind a
      // "View comments" expander on the mobile-web variant) never got a
      // single scroll or load-more attempt — every post extracted 0. Allow a
      // bounded number of load-more/expand rounds before giving up.
      emptyPasses++;
      if (emptyPasses > EMPTY_EXTRACTION_MAX_ATTEMPTS) break;
    }

    if (allComments.size >= MAX_COMMENTS_PER_POST) break;

    if (sheetMode) {
      // Reels comment sheet: there is no "view more comments" button — more
      // comments mount as the sheet's scrollable container is scrolled.
      await _scrollCommentSheet(page);
    } else {
      const loadedMore = await _tryLoadMoreComments(page);
      if (!loadedMore) {
        if (allComments.size > 0) break;
        // No "more comments" control matched while we still have ZERO comments —
        // the section may be collapsed behind a "View comments" expander, or the
        // comments render below the fold. Nudge the page before the next pass
        // (mirrors the overlay-strip cleanup above).
        await _tryExpandCommentsSection(page);
      }
    }

    scrollAttempts++;
    if (scrollAttempts <= MAX_SCROLL_ATTEMPTS) {
      await delay(scrollDelayMs, signal);
    }
  }

  if (allComments.size === 0) {
    // Single structured diagnostics line so future selector drift is
    // diagnosable from logs alone: which root selector the extraction chain
    // resolved to on its last pass, and how many passes were attempted.
    logger.info(
      `Facebook Comments: diagnostics — 0 comments after ${extractionPasses} extraction pass(es); ` +
      `commentRoot=${lastRoot || 'none'}; sheetMode=${sheetMode}; url=${postUrl}`
    );
  }

  return Array.from(allComments.values());
}

/**
 * Run ONE extraction pass in the page and return `{ comments, root }`, where
 * `root` names which selector the extraction anchored to ('aria-comments-region',
 * 'article-parent', or 'document') — surfaced for the zero-comment diagnostics.
 */
async function _extractCommentsOnce(page) {
  const result = await page.evaluate(() => {
    const comments = [];

    // ── Strategy 0: Reels/mcomponent comment sheet (FB Lite web) ──
    // Live-verified markup (2026-07-05): each comment's text node is a
    // div[role=button] whose aria-label is
    //   "<comment text>, Double tap and hold to interact with this comment"
    // and the author is the sibling TextArea (aria-hidden, span.f20) inside
    // the same MContainer. This surface has NO role=article / data-sigil /
    // id^=comment_ hooks, so it must run before the anchored strategies.
    // The suffix match is deliberately tolerant (optional comma, flexible
    // whitespace, optional "double").
    const SHEET_SUFFIX_RE =
      /[,，]?\s*(?:double\s+)?tap\s+and\s+hold\s+to\s+interact\s+with\s+this\s+comment\s*[.!]?\s*$/i;
    for (const el of document.querySelectorAll('[aria-label]')) {
      const label = el.getAttribute('aria-label') || '';
      const m = label.match(SHEET_SUFFIX_RE);
      if (!m) continue;
      // Text = the aria-label prefix (instruction phrase stripped); fall back
      // to the node's rendered text when the prefix is empty.
      let text = label.slice(0, m.index).trim();
      if (!text) text = (el.textContent || '').trim();
      if (!text) continue;

      // Author = the first OTHER TextArea in the same MContainer (the
      // aria-hidden name row precedes the comment-text row).
      let user = '';
      const container = el.closest('[data-mcomponent="MContainer"]');
      if (container) {
        for (const area of container.querySelectorAll('[data-mcomponent="TextArea"]')) {
          if (area === el || area.contains(el) || el.contains(area)) continue;
          const name = (area.textContent || '').trim();
          if (name && name.length < 100) { user = name; break; }
        }
      }
      if (!user && el.previousElementSibling) {
        const name = (el.previousElementSibling.textContent || '').trim();
        if (name && name.length < 100) user = name;
      }

      comments.push({
        user,
        text: text.substring(0, 500),
        likes: _getCommentLikes(container || el),
        date: '',
      });
    }
    if (comments.length > 0) {
      return {
        comments: comments.filter(c => c && typeof c.user === 'string' && c.user.trim().length > 0),
        root: 'mcomponent-sheet',
      };
    }

    // A3 (3.5): anchor extraction to the comments-list region rather than
    // the whole document. FB marks the comment feed with
    // aria-label="Comments" (role list/feed) or role="feed"; scope all
    // strategies inside it when present so the post body, related-post
    // captions, and chrome can't leak in as "comments". Falls back to the
    // document when no anchor is found (older markup).
    //
    // Root-anchor fall-through fix (live-verified): on the Reels comment
    // sheet the FIRST match for [aria-label="Comments" i] is the sheet's
    // empty h1 title — anchoring there scopes extraction into a node with no
    // comment children and returns 0 forever. Only accept an anchor that has
    // comment-shaped descendants; otherwise fall through to the next anchor
    // candidate, then to article-parent, then to the document.
    let root = 'document';
    let commentRoot = null;
    const anchorCandidates = document.querySelectorAll(
      '[aria-label="Comments" i] , [role="feed"][aria-label*="comment" i]'
    );
    for (const cand of anchorCandidates) {
      const hasCommentShapedChild = cand.querySelector(
        '[role="article"], div[id^="comment_"], div[data-sigil*="comment"], [data-e2e*="comment" i]'
      );
      if (hasCommentShapedChild) {
        commentRoot = cand;
        root = 'aria-comments-region';
        break;
      }
    }
    if (!commentRoot) {
      const articleParent = document.querySelector('div[role="article"]')?.parentElement;
      if (articleParent) {
        commentRoot = articleParent;
        root = 'article-parent';
      } else {
        commentRoot = document;
      }
    }

    // ── Strategy 1: role="article" elements (Facebook desktop + mobile) ──
    // On FB Lite / mobile, comments are often wrapped in elements with
    // role="article" inside the comments section. Each article typically
    // contains the commenter name, text, and reaction count.
    const articles = commentRoot.querySelectorAll('[role="article"]');
    for (const article of articles) {
      const comment = _tryExtractFromArticle(article);
      if (comment) comments.push(comment);
    }

    // ── Strategy 2: aria-label based extraction ──
    // FB Lite uses aria-labels like "Comment by John Doe" or comment
    // containers with specific data attributes
    if (comments.length === 0) {
      const ariaEls = commentRoot.querySelectorAll('[aria-label*="comment" i], [aria-label*="Comment" i]');
      for (const el of ariaEls) {
        const label = el.getAttribute('aria-label') || '';
        // Skip non-comment labels like "Comments" button, "23 comments" etc.
        if (/^\d+\s*comments?$/i.test(label.trim())) continue;
        if (/^comments?$/i.test(label.trim())) continue;

        const comment = _tryExtractFromContainer(el);
        if (comment) comments.push(comment);
      }
    }

    // ── Strategy 3: mobile-web / mbasic structural hooks ──
    // The browser context uses an iPhone Safari UA, so facebook.com can serve
    // mobile markup where comments carry id="comment_..." (mbasic) or
    // data-sigil="comment" (m.facebook) instead of the desktop semantic roles.
    if (comments.length === 0) {
      const mobileEls = commentRoot.querySelectorAll(
        'div[id^="comment_"], div[data-sigil*="comment"]'
      );
      for (const el of mobileEls) {
        const comment = _tryExtractFromContainer(el);
        if (comment) comments.push(comment);
      }
    }

    // ── Strategy 4: data-e2e test hooks (FB Lite / mobile-web experiments) ──
    if (comments.length === 0) {
      const e2eEls = commentRoot.querySelectorAll('[data-e2e*="comment" i]');
      for (const el of e2eEls) {
        const comment = _tryExtractFromContainer(el);
        if (comment) comments.push(comment);
      }
    }

    // A3 (3.5): the old "scoop every div[dir=auto] near a reply button" last
    // resort stays REMOVED. It produced author-less junk: post bodies, "See
    // translation" chrome, and nested/quoted text all landed in the comments
    // list with `user: ''`. Garbage that looks authoritative is worse than a
    // missing comment. We only accept comments that have a resolved commenter
    // name (enforced below), so there is no value in a strategy that can't
    // produce one.

    // Drop any entry without a resolved commenter name. A real FB comment
    // always renders an author link/name; an empty user means we grabbed
    // chrome or quoted content, not a comment.
    return {
      comments: comments.filter(c => c && typeof c.user === 'string' && c.user.trim().length > 0),
      root,
    };

    // ── Helper functions (inside page.evaluate) ──

    function _tryExtractFromArticle(article) {
      // Skip the main post article (usually the first/outermost one)
      // Comment articles are typically nested deeper
      const text = _getCommentText(article);
      if (!text || text.length < 2) return null;

      const user = _getCommentUser(article);
      const likes = _getCommentLikes(article);

      return {
        user: user || '',
        text: text.substring(0, 500),
        likes: likes || 0,
        date: _getCommentDate(article),
      };
    }

    function _tryExtractFromContainer(container) {
      const text = _getCommentText(container);
      if (!text || text.length < 2) return null;

      const user = _getCommentUser(container);
      const likes = _getCommentLikes(container);

      return {
        user: user || '',
        text: text.substring(0, 500),
        likes: likes || 0,
        date: _getCommentDate(container),
      };
    }

    function _getCommentText(el) {
      // Look for dir="auto" divs which typically hold the comment text.
      const dirAuto = el.querySelectorAll('div[dir="auto"]');
      let longestText = '';
      for (const d of dirAuto) {
        // A3 (3.5): skip text that belongs to a NESTED comment (reply) — a
        // descendant [role="article"] is a reply thread, and grabbing its
        // text would attribute a reply's words to the parent comment. Only
        // accept dir="auto" nodes that are not inside a deeper article than
        // `el` itself.
        const ownArticle = d.closest('[role="article"]');
        if (ownArticle && ownArticle !== el && el.contains(ownArticle)) continue;
        const t = d.textContent.trim();
        // Skip very short strings (likely names/dates) and very long ones (nested threads)
        if (t.length >= 2 && t.length <= 2000 && t.length > longestText.length) {
          // Skip if it looks like a name (single line, short, no spaces or very few)
          // or a date/time label
          if (/^(\d+\s*(second|minute|hour|day|week|month|year)s?\s*ago|just now)$/i.test(t)) continue;
          if (/^(like|reply|share|hide|report|see\s+more|see\s+translation|view\s+\d+\s+repl)/i.test(t)) continue;
          longestText = t;
        }
      }
      if (longestText) return longestText;

      // Mobile/mbasic fallback: comment text is often a LEAF div/span with no
      // dir attribute. Only consider childless nodes so a container's
      // concatenated textContent can never masquerade as the comment body.
      for (const d of el.querySelectorAll('div:not([dir]), span')) {
        if (d.children.length > 0) continue;
        const ownArticle = d.closest('[role="article"]');
        if (ownArticle && ownArticle !== el && el.contains(ownArticle)) continue;
        const t = d.textContent.trim();
        if (t.length >= 2 && t.length <= 2000 && t.length > longestText.length) {
          if (/^(\d+\s*(second|minute|hour|day|week|month|year)s?\s*ago|just now)$/i.test(t)) continue;
          if (/^(like|reply|share|hide|report|see\s+more|see\s+translation|view\s+\d+\s+repl)/i.test(t)) continue;
          longestText = t;
        }
      }
      return longestText;
    }

    function _getCommentUser(el) {
      // The commenter name is often the first link or strong/bold element.
      // Mobile markup uses RELATIVE profile hrefs, hence the a[href^="/"] arm.
      const link = el.querySelector('a[role="link"], a[href*="facebook.com"], a[href^="/"]');
      if (link) {
        const name = link.textContent.trim();
        if (name && name.length < 100 && !/^(like|reply|share|see\s|view\s|hide|report)/i.test(name)) {
          return name;
        }
      }
      // Fallback: first bold/strong text
      const bold = el.querySelector('strong, b, [style*="font-weight"]');
      if (bold) {
        const name = bold.textContent.trim();
        if (name && name.length < 100) return name;
      }
      return '';
    }

    function _getCommentLikes(el) {
      // Look for reaction count — usually a small number near reaction emoji
      const ariaLabels = el.querySelectorAll('[aria-label]');
      for (const labelEl of ariaLabels) {
        const label = labelEl.getAttribute('aria-label') || '';
        // Matches "1 reaction" or "23 reactions" or "5 likes"
        const m = label.match(/^(\d+)\s*(reaction|like)/i);
        if (m) return parseInt(m[1], 10);
      }
      // Also check for inline text like "1" next to a reaction emoji
      const spans = el.querySelectorAll('span');
      for (const span of spans) {
        const t = span.textContent.trim();
        if (/^\d+$/.test(t) && parseInt(t, 10) > 0 && parseInt(t, 10) < 100000) {
          // Only count if it's near a reaction indicator
          const parent = span.parentElement;
          if (parent && /react|like|👍|❤|😂|😮|😢|😡/i.test(parent.textContent)) {
            return parseInt(t, 10);
          }
        }
      }
      return 0;
    }

    function _getCommentDate(el) {
      // Look for relative time strings
      const allText = el.querySelectorAll('*');
      for (const node of allText) {
        if (node.children.length > 2) continue; // Skip containers
        const t = node.textContent.trim();
        if (/^\d+\s*(second|minute|hour|day|week|month|year)s?\s*ago$/i.test(t)) {
          return t;
        }
        if (/^just now$/i.test(t)) return t;
        // ISO-like dates
        if (/^\d{4}-\d{2}-\d{2}/.test(t)) return t;
      }
      return '';
    }
  });

  if (!result || !Array.isArray(result.comments)) return { comments: [], root: 'unknown' };
  return result;
}

// Patterns for the collapsed-comments expander ("View comments", the "12
// comments" count strip). Deliberately narrow: anything broader (e.g. "Most
// relevant") opens sort menus instead of expanding the list.
const COMMENTS_EXPANDER_PATTERNS = [
  /^view\s+(all\s+)?comments?$/i,
  /^see\s+(all\s+)?comments?$/i,
  /^\d+([.,]\d+)?\s*[km]?\s+comments?$/i,
  /^comments?$/i,
];

/**
 * When extraction finds nothing, try to EXPAND the comments section: click a
 * "View comments" / "N comments" control if one exists, otherwise scroll the
 * window so lazily-rendered comments below the fold get mounted.
 *
 * Returns true when an expander control was clicked.
 */
async function _tryExpandCommentsSection(page) {
  return page.evaluate((patterns) => {
    const candidates = document.querySelectorAll(
      'div[role="button"], span[role="button"], a[role="button"], [role="link"]'
    );
    for (const el of candidates) {
      const text = (el.textContent || '').trim();
      const label = (el.getAttribute('aria-label') || '').trim();
      for (const pat of patterns) {
        if ((text && pat.test(text)) || (label && pat.test(label))) {
          el.click();
          return true;
        }
      }
    }
    // No expander found — scroll to trigger lazy rendering below the fold.
    window.scrollBy(0, Math.max(600, window.innerHeight || 0));
    return false;
  }, COMMENTS_EXPANDER_PATTERNS);
}

// ── Reels comment-sheet helpers (mcomponent / FB Lite web surface) ──────────
//
// Live evidence (2026-07-05): /videos/ permalinks redirect to
// facebook.com/reel/<id>. Comments live behind a
// div[role=button][aria-label="Comment, N comments"] opener; clicking it
// mounts a comment sheet whose per-comment nodes carry an aria-label ending
// "…interact with this comment".

// Marker args passed to page.evaluate so stubbed test pages can dispatch on
// argument identity (same technique as LOAD_MORE_COMMENT_PATTERNS below).
const REEL_SURFACE_PROBE = { step: 'detect-reel-surface' };
const SHEET_WAIT_PROBE = { step: 'wait-sheet-comment-nodes' };
const SHEET_SCROLL_ARGS = { step: 'scroll-comment-sheet' };
const SHEET_FILTER_OPEN_ARGS = { step: 'open-comment-filter' };
const SHEET_FILTER_PICK_ARGS = { step: 'pick-all-comments' };

// Opener patterns are SUBSTRING-tolerant (not whole-string anchored like
// COMMENTS_EXPANDER_PATTERNS): the live control's aria-label is
// "Comment, 3 comments" / "Comment, 4 thousand comments", and locales vary.
const REEL_COMMENT_OPENER = {
  patterns: [
    /^comment[,，:]?\s/i,                                              // "Comment, 3 comments"
    /\d+([.,]\d+)?\s*(k|m|thousand|million)?\s*comments?\b/i,          // "… 15 thousand comments"
    /\d+([.,]\d+)?\s*(k|m|mil|tsd|mio)?\s*(comentario|commentaire|kommentar|coment[aá]rio)/i,
  ],
  exclusions: [
    /post\s+a\s+comment/i,
    /write\s+a\s+comment/i,
    /add\s+a\s+comment/i,
    /comment\s+menu/i,
    /interact\s+with\s+this\s+comment/i,
  ],
};

/**
 * Detect the Reels/mcomponent surface: the post URL redirected to
 * facebook.com/reel/<id>, or the DOM is an MScreen with no role=article.
 * Pages without a url() method (legacy test stubs) always take the classic path.
 */
async function _detectReelSurface(page) {
  if (typeof page.url !== 'function') return false;
  let current = '';
  try { current = page.url() || ''; } catch (_e) { /* ignore */ }
  if (/\/reel\//i.test(current)) return true;
  try {
    return await page.evaluate((probe) => {
      void probe;
      if (!document.querySelector('[data-mcomponent="MScreen"]')) return false;
      return !document.querySelector('[role="article"]');
    }, REEL_SURFACE_PROBE);
  } catch (_e) {
    return false;
  }
}

/**
 * Click the reel's comment-sheet opener. Returns the clicked control's
 * aria-label, or null when no opener matched.
 */
async function _openReelCommentSheet(page) {
  return page.evaluate(({ patterns, exclusions }) => {
    const candidates = document.querySelectorAll(
      'div[role="button"], span[role="button"], a[role="button"], [role="button"]'
    );
    for (const el of candidates) {
      const label = (el.getAttribute('aria-label') || '').trim();
      if (!label) continue;
      if (exclusions.some((p) => p.test(label))) continue;
      if (patterns.some((p) => p.test(label))) {
        el.click();
        return label;
      }
    }
    return null;
  }, REEL_COMMENT_OPENER);
}

/**
 * Patient wait for the comment sheet's content: poll until at least one node
 * whose aria-label ends with the "interact with this comment" instruction is
 * mounted, up to timing.sheetWaitMs. Returns the node count (0 on timeout).
 */
async function _waitForSheetCommentNodes(page, signal, timing = {}) {
  const waitMs = Number.isFinite(timing.sheetWaitMs) ? timing.sheetWaitMs : 8000;
  const pollMs = Number.isFinite(timing.sheetPollMs) ? timing.sheetPollMs : 500;
  const deadline = Date.now() + waitMs;
  for (;;) {
    checkAborted(signal);
    const count = await page.evaluate((probe) => {
      void probe;
      let n = 0;
      for (const el of document.querySelectorAll('[aria-label]')) {
        const label = el.getAttribute('aria-label') || '';
        if (/(?:double\s+)?tap\s+and\s+hold\s+to\s+interact\s+with\s+this\s+comment\s*[.!]?\s*$/i.test(label)) n++;
      }
      return n;
    }, SHEET_WAIT_PROBE);
    if (count > 0) return count;
    const remaining = deadline - Date.now();
    if (remaining <= 0) return 0;
    await delay(Math.min(pollMs, Math.max(1, remaining)), signal);
  }
}

/**
 * Scroll INSIDE the comment sheet (window scrolling does not move it): walk up
 * from the last comment node (or the MScreen) to the nearest scrollable
 * container and scroll it. Falls back to scrollIntoView / window scroll.
 * Returns true when a scrollable container actually moved.
 */
async function _scrollCommentSheet(page) {
  return page.evaluate((args) => {
    void args;
    const nodes = document.querySelectorAll('[aria-label*="interact with this comment" i]');
    let el = nodes.length
      ? nodes[nodes.length - 1]
      : document.querySelector('[data-mcomponent="MScreen"]');
    while (el && el !== document.documentElement) {
      if (el.scrollHeight > el.clientHeight + 10) {
        const before = el.scrollTop;
        el.scrollTop = before + Math.max(400, el.clientHeight || 0);
        if (el.scrollTop !== before) return true;
      }
      el = el.parentElement;
    }
    if (nodes.length) nodes[nodes.length - 1].scrollIntoView({ block: 'end' });
    else window.scrollBy(0, Math.max(600, window.innerHeight || 0));
    return false;
  }, SHEET_SCROLL_ARGS);
}

/**
 * Best-effort switch of the sheet's comment filter from "Most relevant" to
 * "All comments" (Most-relevant hides comments — live sheet showed 1 of 3
 * declared). Never throws (except cancellation); when the control is not
 * reachable we accept partial extraction rather than fabricate.
 */
async function _trySwitchCommentFilter(page, signal, timing = {}) {
  const waitMs = Number.isFinite(timing.filterWaitMs) ? timing.filterWaitMs : 1000;
  try {
    const opened = await page.evaluate((args) => {
      void args;
      const els = document.querySelectorAll('[role="button"], [aria-haspopup="true"], [aria-haspopup="menu"]');
      for (const el of els) {
        const s = `${el.getAttribute('aria-label') || ''} ${el.textContent || ''}`.trim();
        if (!s || s.length > 120) continue;
        // "Most relevant is selected, so some comments may have been filtered
        // out." is an informational notice, not the control.
        if (/filtered\s+out/i.test(s)) continue;
        if (/most\s+relevant/i.test(s)) {
          el.click();
          return true;
        }
      }
      return false;
    }, SHEET_FILTER_OPEN_ARGS);
    if (!opened) return false;

    await delay(waitMs, signal);

    const picked = await page.evaluate((args) => {
      void args;
      const els = document.querySelectorAll(
        '[role="button"], [role="menuitem"], [role="menuitemradio"], [role="radio"], [role="option"], div, span'
      );
      for (const el of els) {
        if (el.childElementCount > 3) continue;
        const s = ((el.getAttribute('aria-label') || el.textContent) || '').trim();
        if (/^all\s+comments?$/i.test(s)) {
          el.click();
          return true;
        }
      }
      return false;
    }, SHEET_FILTER_PICK_ARGS);

    if (picked) {
      await delay(waitMs, signal);
    } else if (page.keyboard && typeof page.keyboard.press === 'function') {
      // A menu opened but "All comments" was not found — close it so the
      // overlay can't cover the comment nodes we can already extract.
      try { await page.keyboard.press('Escape'); } catch (_e) { /* ignore */ }
    }
    return picked;
  } catch (e) {
    if (e && e.code === 'CANCELLED') throw e;
    return false;
  }
}

// Patterns for "view more comments" buttons, English-first with es/fr/de/pt.
// Defined at module level so they can be tested without a browser context.
// Playwright serializes RegExp via structured clone when passed as evaluate() arg.
const LOAD_MORE_COMMENT_PATTERNS = [
  // English
  /view\s+more\s+comment/i,
  /see\s+more\s+comment/i,
  /view\s+\d+\s+more\s+comment/i,
  /view\s+previous\s+comment/i,
  /see\s+previous\s+comment/i,
  /view\s+\d+\s+more\s+repl/i,
  /more\s+comments?/i,
  // Spanish (es)
  /ver\s+m[aá]s\s+comentarios?/i,
  /ver\s+\d+\s+comentarios?\s+m[aá]s/i,
  /m[aá]s\s+comentarios?/i,
  // French (fr)
  /voir\s+plus\s+de\s+commentaires?/i,
  /afficher\s+plus\s+de\s+commentaires?/i,
  /\d+\s+commentaires?\s+de\s+plus/i,
  // German (de)
  /mehr\s+kommentare\s+anzeigen/i,
  /\d+\s+weitere\s+kommentare/i,
  /weitere\s+kommentare/i,
  // Portuguese (pt)
  /ver\s+mais\s+coment[aá]rios?/i,
  /\d+\s+coment[aá]rios?\s+a\s+mais/i,
  /mais\s+coment[aá]rios?/i,
];

/**
 * Try to click "View more comments" / "See more comments" buttons or scroll
 * the comments section to trigger lazy-loading of additional comments.
 *
 * Returns true if an action was taken that might load more comments.
 */
async function _tryLoadMoreComments(page) {
  // Try clicking "View more comments" or similar buttons
  // LOAD_MORE_COMMENT_PATTERNS is passed as an arg — Playwright serializes RegExps.
  const clicked = await page.evaluate((patterns) => {

    const clickables = document.querySelectorAll(
      'div[role="button"], span[role="button"], a[role="button"], [aria-expanded="false"]'
    );

    for (const el of clickables) {
      const text = el.textContent.trim().toLowerCase();
      for (const pat of patterns) {
        if (pat.test(text)) {
          el.click();
          return true;
        }
      }
    }

    // Also check aria-labels
    const ariaEls = document.querySelectorAll('[aria-label]');
    for (const el of ariaEls) {
      const label = el.getAttribute('aria-label') || '';
      for (const pat of patterns) {
        if (pat.test(label)) {
          el.click();
          return true;
        }
      }
    }

    return false;
  }, LOAD_MORE_COMMENT_PATTERNS);

  return clicked;
}

/**
 * Discover posts by loading the Facebook page profile.
 * This is a lightweight version — we just need post URLs and basic metadata.
 * Used only if the IPC handler doesn't pre-inject posts.
 */
async function _discoverPosts(page, pageId, maxPosts, signal) {
  const pageUrl = `https://www.facebook.com/${pageId}`;
  await abortableGoto(page, pageUrl, { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT_MS }, signal);
  await delay(4000, signal);

  // Remove overlay
  await page.evaluate(() => {
    const interstitial = document.querySelector('[id*="unsupported"], [id*="interstitial"]');
    if (interstitial) interstitial.remove();
  });

  // Extract post links from the page
  const postLinks = await page.evaluate((_pid) => {
    const anchors = document.querySelectorAll('a[href]');
    const seen = new Set();
    const posts = [];

    for (const a of anchors) {
      const href = a.getAttribute('href') || '';
      const url = href.startsWith('http') ? href : `https://www.facebook.com${href}`;

      const idMatch =
        url.match(/\/posts\/(\d+|pfbid[A-Za-z0-9]+)/) ||
        url.match(/story_fbid=(\d+|pfbid[A-Za-z0-9]+)/) ||
        url.match(/\/videos\/(\d+)/) ||
        url.match(/\/photos\/(\d+)/);

      if (idMatch && !seen.has(idMatch[1])) {
        seen.add(idMatch[1]);
        posts.push({
          id: idMatch[1],
          url,
          caption: '',
          date: '',
          likes: 0,
          comments: 0,
        });
      }
    }

    return posts;
  }, pageId);

  logger.info(`Facebook Comments: discovered ${postLinks.length} post links from profile`);
  return postLinks.slice(0, maxPosts);
}

module.exports = {
  scrapeComments,
  __test: {
    _cacheHit,
    _scrapeCommentsInner,
    _postHash,
    _deriveCommentId,
    _fetchCommentsForPost,
    _extractCommentsOnce,
    _tryLoadMoreComments,
    _tryExpandCommentsSection,
    _detectReelSurface,
    _openReelCommentSheet,
    _waitForSheetCommentNodes,
    _scrollCommentSheet,
    _trySwitchCommentFilter,
    REEL_SURFACE_PROBE,
    SHEET_WAIT_PROBE,
    SHEET_SCROLL_ARGS,
    SHEET_FILTER_OPEN_ARGS,
    SHEET_FILTER_PICK_ARGS,
    REEL_COMMENT_OPENER,
    MAX_COMMENTS_PER_POST,
    MAX_SCROLL_ATTEMPTS,
    EMPTY_EXTRACTION_MAX_ATTEMPTS,
    CACHE_MAX_AGE_MS,
    LOAD_MORE_COMMENT_PATTERNS,
    COMMENTS_EXPANDER_PATTERNS,
  },
};
