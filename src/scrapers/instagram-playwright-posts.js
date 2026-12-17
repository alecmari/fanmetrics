// TRAILER SEAM — desktop-side collection.
// This module is part of the desktop collector "trailer": it is bolted on, not
// welded in, and is REMOVED WHOLESALE when server-side collection lands.
// Replaced by: Supabase Vault token custody + pg_cron refresh + server-side
// collectors, reached only through the versioned HTTP client.
// Rule: docs/alpha/INTERNAL-OPERATIONAL-PLAN.md (Trailer Contract, seam markers).

/**
 * instagram-playwright-posts.js
 *
 * Browser-based Instagram scraping via authenticated Playwright sessions.
 *
 * All functions accept a live { context, page } — caller controls the browser lifecycle.
 *
 * Extraction strategy:
 *   1. Direct authenticated API fetch (/api/v1/media/{id}/info/) — exact counts
 *   2. Passive network capture of GraphQL responses
 *   3. Embedded <script type="application/json"> tags
 *   4. DOM fallback (last resort)
 */

const logger = require('../utils/logger');
const { parseMetric } = require('../utils/normalize');
const { checkAborted, delay, abortableGoto } = require('./custom-scraper-helpers');

const POST_DELAY_MS = 250;
const NAV_TIMEOUT_MS = 20000;
const RESPONSE_WAIT_MS = 6000;
const MEDIA_INFO_TIMEOUT_MS = 10000;

// How long we are willing to sit on a waitForResponse before giving up on it.
const GRAPHQL_WAIT_MS = 10000;
// The TOTAL window scrapeProfile spends letting the profile's response burst
// land. See awaitGraphqlBurst for why this is a floor, not an addition.
const PROFILE_CAPTURE_WINDOW_MS = GRAPHQL_WAIT_MS + 3000;

// ─── GraphQL endpoint drift ─────────────────────────────────────────────────
//
// Instagram serves the profile/timeline payloads from TWO endpoints, and which
// one it uses has moved:
//
//   /graphql/query   — the legacy path this module was written against.
//   /api/graphql     — what the web app actually uses now. Measured live
//                      2026-08-10 on an authenticated profile load: ~14 hits on
//                      /api/graphql against 2 late hits on /graphql/query, and
//                      the ONLY response carrying the user node (follower_count)
//                      came from /api/graphql.
//
// Matching only the legacy path made `userNode` null on every run, which threw
// the "Session may be invalid" error below even though the session was healthy
// (HTTP 200, no login/challenge redirect, valid cookies) — a 3-week silent
// outage on @themrsynthman.
//
// The generic `content-type: json` catch-all in createResponseCapture did NOT
// rescue it: Instagram serves /api/graphql as `text/javascript`, so the
// catch-all never fired. The endpoint has to be matched by PATH.
//
// This is a read-site change only: these responses were already being fetched
// by the page we already load. Nothing here issues an extra request.
function isGraphqlResponseUrl(url) {
  if (typeof url !== 'string') return false;
  return url.includes('/graphql/query') || url.includes('/api/graphql');
}

/**
 * Wait for the profile/post GraphQL burst to land.
 *
 * `windowMs` is a FLOOR on the total time spent here, not an addition to it.
 * Before the endpoint fix the predicate never matched, so this wait ALWAYS ran
 * to its full budget (10s timeout + 3s settle for the profile, 6s for a post).
 * Widening the predicate makes it resolve in ~2s — which would silently SHRINK
 * the capture window and lose the timeline burst (the grid is not rendered
 * until ~8s). Holding the same floor keeps collection volume, depth and
 * duration exactly where they were: the fix restores the number, it does not
 * collect more, longer, or more often.
 */
async function awaitGraphqlBurst(page, { windowMs, signal }) {
  const startedAt = Date.now();
  await Promise.race([
    page.waitForResponse(r => isGraphqlResponseUrl(r.url()), { timeout: GRAPHQL_WAIT_MS }).catch(() => null),
    delay(windowMs, signal),
  ]);
  const remaining = windowMs - (Date.now() - startedAt);
  if (remaining > 0) await delay(remaining, signal);
}

// ─── Shortcode ↔ media ID ───────────────────────────────────────────────────

const IG_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

function shortcodeToMediaId(shortcode) {
  let id = BigInt(0);
  for (const char of shortcode) {
    const index = IG_ALPHABET.indexOf(char);
    if (index === -1) {
      throw new Error(`shortcodeToMediaId: unknown character '${char}' in shortcode '${shortcode}'`);
    }
    id = id * BigInt(64) + BigInt(index);
  }
  return id.toString();
}

// ─── Response capture ────────────────────────────────────────────────────────

const MAX_CAPTURED_RESPONSES = 500;

function createResponseCapture(page) {
  const parsePromises = [];
  const capturedResponses = [];

  const onResponse = (response) => {
    const url = response.url();
    if (
      isGraphqlResponseUrl(url) ||
      url.includes('/api/v1/media/') ||
      url.includes('/api/v1/feed/') ||
      url.includes('web_profile_info') ||
      url.includes('/api/v1/users/') ||
      (url.includes('instagram.com') && response.headers()['content-type']?.includes('json'))
    ) {
      const p = response.json()
        .then(json => {
          if (!json) return;
          if (capturedResponses.length >= MAX_CAPTURED_RESPONSES) {
            capturedResponses.shift(); // drop oldest to cap memory
          }
          capturedResponses.push(json);
        })
        .catch(() => {});
      parsePromises.push(p);
    }
  };

  const getResults = async () => {
    await Promise.allSettled(parsePromises);
    return capturedResponses;
  };

  const cleanup = () => {
    try { page.off('response', onResponse); } catch (_) {}
    capturedResponses.length = 0; // release references
    parsePromises.length = 0;
  };

  return { onResponse, getResults, cleanup };
}

async function extractEmbeddedJSON(page) {
  try {
    return await page.evaluate(() => {
      const results = [];
      for (const s of document.querySelectorAll('script[type="application/json"]')) {
        try {
          const t = s.textContent?.trim();
          if (t && t.length > 2) results.push(JSON.parse(t));
        } catch (_) {}
      }
      return results;
    });
  } catch (_) {
    return [];
  }
}

// ─── Recursive finders ──────────────────────────────────────────────────────

/**
 * Finds a media node by shortcode.
 * Instagram uses both `shortcode` and `code` as field names.
 */
function findMediaNode(obj, shortcode, depth = 0) {
  if (!obj || typeof obj !== 'object' || depth > 15) return null;
  if (obj.shortcode === shortcode || obj.code === shortcode) return obj;
  if (Array.isArray(obj)) {
    for (const item of obj) {
      const f = findMediaNode(item, shortcode, depth + 1);
      if (f) return f;
    }
    return null;
  }
  for (const key of Object.keys(obj)) {
    const f = findMediaNode(obj[key], shortcode, depth + 1);
    if (f) return f;
  }
  return null;
}

/**
 * Finds all media nodes in a response (posts with `code` or `shortcode` + `like_count` or similar).
 * Used to discover posts from profile page GraphQL timeline responses.
 */
function findAllMediaNodes(obj, depth = 0) {
  if (!obj || typeof obj !== 'object' || depth > 15) return [];
  const results = [];

  // A media node: has a shortcode/code field and engagement data
  if (
    (typeof obj.code === 'string' || typeof obj.shortcode === 'string') &&
    (obj.like_count !== undefined || obj.edge_media_preview_like !== undefined || obj.comment_count !== undefined)
  ) {
    results.push(obj);
  }

  if (Array.isArray(obj)) {
    for (const item of obj) results.push(...findAllMediaNodes(item, depth + 1));
  } else {
    for (const val of Object.values(obj)) results.push(...findAllMediaNodes(val, depth + 1));
  }
  return results;
}

/**
 * Finds a user profile node. Instagram's GraphQL now uses `follower_count` / `media_count`
 * in the v1-style responses, while the legacy web_profile_info uses `edge_followed_by`.
 * We accept either format.
 */
function findUserNode(obj, username, depth = 0) {
  if (!obj || typeof obj !== 'object' || depth > 12) return null;
  if (
    typeof obj.username === 'string' &&
    obj.username.toLowerCase() === username.toLowerCase() &&
    (obj.follower_count !== undefined || obj.edge_followed_by !== undefined)
  ) {
    // Require at least one more profile-level field to avoid matching comment authors
    if (
      obj.following_count !== undefined || obj.edge_follow !== undefined ||
      obj.media_count !== undefined || obj.edge_owner_to_timeline_media !== undefined ||
      obj.is_private !== undefined || obj.biography !== undefined ||
      obj.full_name !== undefined
    ) {
      return obj;
    }
  }
  if (Array.isArray(obj)) {
    for (const item of obj) {
      const f = findUserNode(item, username, depth + 1);
      if (f) return f;
    }
    return null;
  }
  for (const key of Object.keys(obj)) {
    const f = findUserNode(obj[key], username, depth + 1);
    if (f) return f;
  }
  return null;
}

// ─── Extraction helpers ──────────────────────────────────────────────────────

function extractTopComments(node) {
  const legacyEdges = node.edge_media_to_parent_comment?.edges || node.edge_media_to_comment?.edges;
  if (legacyEdges && legacyEdges.length > 0) {
    return legacyEdges.slice(0, 5).map(e => ({
      user: e.node?.owner?.username || '',
      text: (e.node?.text || '').substring(0, 200),
      likes: e.node?.edge_liked_by?.count || 0,
    }));
  }
  const modernComments = node.preview_comments || node.comments;
  if (Array.isArray(modernComments) && modernComments.length > 0) {
    return modernComments.slice(0, 5).map(c => ({
      user: c.user?.username || c.owner?.username || '',
      text: (c.text || '').substring(0, 200),
      likes: c.comment_like_count || c.like_count || 0,
    }));
  }
  return [];
}

// True when the media node carries any of the field shapes Instagram uses to
// mark a post as pinned on the profile grid. The manual workflow we are
// replacing skips pinned posts in "recent posts" because they are anchored
// at the top of the grid and skew the engagement averages.
function _isPinned(node) {
  if (!node) return false;
  if (node.is_pinned === true) return true;
  if (node.pinned_for_users === true) return true;
  if (Array.isArray(node.clips_tab_pinned_user_ids) && node.clips_tab_pinned_user_ids.length > 0) return true;
  // `timeline_pinned_user_ids` is a top-level field on the GraphQL timeline
  // response. We don't see it on a per-node basis, so the *caller* must
  // also consult it; this helper handles the field shapes that ARE per-node.
  return false;
}

// Largest candidate in an array of { url|src, width|config_width } entries.
// Neither IG response shape guarantees a sort order (mobile API candidates
// are usually largest-first; GraphQL display_resources are usually
// smallest-first), so we pick by width explicitly instead of trusting index.
function _largestCandidate(list, urlKey, widthKey) {
  if (!Array.isArray(list) || list.length === 0) return '';
  let best = null;
  let bestWidth = -1;
  for (const entry of list) {
    const url = entry?.[urlKey];
    if (!url) continue;
    const width = Number(entry?.[widthKey]) || 0;
    if (best === null || width > bestWidth) {
      best = url;
      bestWidth = width;
    }
  }
  return best || '';
}

// Best static thumbnail URL for an IG media node, across the several response
// shapes IG ships (GraphQL display_url/thumbnail_src/display_resources vs the
// mobile API image_versions2.candidates). Prefers the LARGEST variant we
// already have in hand over the smallest — this picks a different URL out of
// data already fetched, it does not fetch anything new. Returns '' when none
// is present.
function mediaNodeCover(node) {
  if (!node || typeof node !== 'object') return '';
  return node.display_url
    || _largestCandidate(node.image_versions2?.candidates, 'url', 'width')
    || _largestCandidate(node.display_resources, 'src', 'config_width')
    || node.thumbnail_src
    || '';
}

function mediaNodeToPost(node) {
  const sc = node.code || node.shortcode || '';
  const isVideo = node.media_type === 2 || node.is_video;
  const isReel = node.product_type === 'clips';
  const caption = (node.caption?.text || node.edge_media_to_caption?.edges?.[0]?.node?.text || '').substring(0, 200);
  const takenAt = node.taken_at ?? node.taken_at_timestamp ?? null;
  const date = takenAt ? new Date(takenAt * 1000).toISOString() : '';
  const cover = mediaNodeCover(node);

  return {
    shortcode: sc,
    caption,
    date,
    ...(cover ? { cover } : {}),
    // Reels are a distinct category from plain videos so the Posts/Calendar
    // type filter can separate them (E2). Fall back to 'video'/'image'.
    type: isReel ? 'reel' : (isVideo ? 'video' : 'image'),
    likes: node.like_count ?? node.edge_media_preview_like?.count ?? node.edge_liked_by?.count ?? 0,
    comments: node.comment_count ?? node.edge_media_to_comment?.count ?? 0,
    // HARD-003/HARD-018: when no view candidate exists (IG image/photo/carousel
    // posts never expose a play/view count) the honest value is null, not a
    // fabricated 0. Videos/Reels that DO carry a count return it via the ?? chain.
    views: node.play_count ?? node.video_view_count ?? node.view_count ?? null,
    permalink: node.permalink || null,
    isReel,
    isPinned: _isPinned(node),
  };
}

/**
 * Deduplicates media nodes by shortcode, drops pinned items, filters to only
 * posts owned by the given username, and sorts by `taken_at` desc so the
 * caller can slice the head of the array to get the actual newest posts.
 *
 * Pinned posts often have an older `taken_at` than the post the user just
 * uploaded — IG anchors them at the top of the grid regardless of recency,
 * so the raw timeline order is misleading even before the pinned ones are
 * dropped. Sorting AFTER the drop guarantees the slice returns chronological
 * recents.
 */
function dedupeAndFilterPosts(allNodes, username, pinnedIds = null) {
  const pinnedSet = pinnedIds instanceof Set
    ? pinnedIds
    : new Set(Array.isArray(pinnedIds) ? pinnedIds.map(String) : []);
  const byShortcode = new Map();
  const pinnedShortcodes = new Set();
  for (const node of allNodes) {
    const sc = node.code || node.shortcode;
    if (!sc) continue;
    const isPinned = _isPinned(node) || pinnedSet.has(String(sc))
      || (node.pk != null && pinnedSet.has(String(node.pk)))
      || (node.id != null && pinnedSet.has(String(node.id)));
    if (isPinned) {
      pinnedShortcodes.add(sc);
      byShortcode.delete(sc);
      continue;
    }
    if (pinnedShortcodes.has(sc)) continue;
    const existing = byShortcode.get(sc);
    if (!existing) {
      byShortcode.set(sc, node);
      continue;
    }
    // Preserve a prior exact value unless this response fills an absent field.
    // Date hydration is the exception: it must replace the incomplete grid
    // timestamp so the merged candidate is sorted at its real publication time.
    for (const [key, value] of Object.entries(node)) {
      if (value != null && existing[key] == null) existing[key] = value;
    }
    const existingDate = Number(existing.taken_at ?? existing.taken_at_timestamp ?? 0) || 0;
    const incomingDate = Number(node.taken_at ?? node.taken_at_timestamp ?? 0) || 0;
    if (incomingDate > existingDate) existing.taken_at = incomingDate;
  }
  const owned = [...byShortcode.values()].filter((node) => {
    const owner = node.user?.username || node.owner?.username;
    if (owner && owner.toLowerCase() === username.toLowerCase()) return true;
    if (owner && owner.toLowerCase() !== username.toLowerCase()) return false;
    return true;
  });
  return owned.sort((a, b) => {
    const ta = Number(a.taken_at ?? a.taken_at_timestamp ?? 0) || 0;
    const tb = Number(b.taken_at ?? b.taken_at_timestamp ?? 0) || 0;
    return tb - ta;
  });
}

function profileUserId(node) {
  const id = node?.pk ?? node?.id;
  return id == null ? null : String(id);
}

// The Reels tab response also contains recommendation media. A raw Reel node
// does not reliably include username, so accepting ownerless nodes here would
// let unrelated recommendations enter this profile's recent-post sample. Its
// mobile-style `user.pk` is the stable scope key we obtain from the profile.
function findOwnedReelNodes(responses, ownerId) {
  if (!ownerId) return [];
  const owner = String(ownerId);
  const byCode = new Map();
  const pinnedCodes = new Set();
  for (const json of Array.isArray(responses) ? responses : []) {
    for (const node of findAllMediaNodes(json)) {
      if (node.product_type !== 'clips') continue;
      const nodeOwner = profileUserId(node.user || node.owner);
      if (nodeOwner !== owner) continue;
      const code = node.code || node.shortcode;
      if (!code) continue;
      if (_isPinned(node)) {
        pinnedCodes.add(code);
        byCode.delete(code);
        continue;
      }
      if (!pinnedCodes.has(code) && !byCode.has(code)) byCode.set(code, node);
    }
  }
  return [...byCode.values()];
}

function hasReelsTabPayload(obj, depth = 0) {
  if (!obj || typeof obj !== 'object' || depth > 12) return false;
  if (Array.isArray(obj)) return obj.some((item) => hasReelsTabPayload(item, depth + 1));
  // Do not infer tab success from profile counters (total_clips_count) or
  // unrelated surfaces such as reels_tray. The live tab payload is a
  // clips_connection with an edges array, including [] for a valid empty tab.
  if (Array.isArray(obj.clips_connection?.edges)) return true;
  // Older responses sometimes expose the equivalent list directly.
  if (Array.isArray(obj.clips?.items) || Array.isArray(obj.reels?.items)) return true;
  return Object.values(obj).some((value) => hasReelsTabPayload(value, depth + 1));
}

async function collectReelsPosts(page, username, ownerId, maxPosts, signal) {
  const { onResponse, getResults, cleanup } = createResponseCapture(page);
  page.on('response', onResponse);
  try {
    checkAborted(signal);
    await abortableGoto(page, `https://www.instagram.com/${username}/reels/`,
      { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT_MS }, signal);
    checkAuthRedirect(page);
    await awaitGraphqlBurst(page, { windowMs: PROFILE_CAPTURE_WINDOW_MS, signal });
    checkAuthRedirect(page);

    if (!ownerId) throw new Error('Profile owner id was unavailable for Reels scoping');
    const initialResponses = await getResults();
    if (await checkPageNotFound(page)) throw new Error('Reels tab page was unavailable');
    if (!initialResponses.some((json) => hasReelsTabPayload(json))) {
      throw new Error('No Reels tab payload was captured');
    }
    let reels = findOwnedReelNodes(initialResponses, ownerId);
    // Reels-tab discovery has no taken_at/caption. Hydrate a bounded head via
    // the existing authenticated media-info API BEFORE the combined list is
    // sorted and sliced, so a newly published Reel cannot disappear merely
    // because its tab payload is incomplete.
    // The initial tab commonly exposes only 12 items. Page only until the
    // bounded recent-post target is met (or two pages add nothing), matching
    // the profile-grid depth controls without an unbounded Reels crawl.
    const MAX_REELS_SCROLLS = 10;
    let staleRounds = 0;
    for (let i = 0; i < MAX_REELS_SCROLLS && reels.length < maxPosts; i += 1) {
      checkAborted(signal);
      const before = reels.length;
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
      await delay(i === 0 ? 3500 : 2500, signal);
      reels = findOwnedReelNodes(await getResults(), ownerId);
      if (reels.length <= before) {
        staleRounds += 1;
        if (staleRounds >= 2) break;
      } else {
        staleRounds = 0;
      }
    }
    const hydrationLimit = Math.min(reels.length, Math.max(1, maxPosts));
    let unresolvedDates = 0;
    const details = {};
    for (let i = 0; i < hydrationLimit; i += 1) {
      checkAborted(signal);
      const reel = reels[i];
      const shortcode = reel.code || reel.shortcode;
      const detail = shortcode ? await fetchMediaInfoDirect(page, shortcode, signal) : null;
      if (detail) details[shortcode] = detail;
      if (detail?.date) {
        const takenAt = Math.floor(new Date(detail.date).getTime() / 1000);
        if (Number.isFinite(takenAt)) reel.taken_at = takenAt;
      } else {
        unresolvedDates += 1;
      }
      // Direct media info sometimes omits play_count while the tab has it.
      // Preserve the tab's exact observed view count in that case.
      if (detail?.caption && !reel.caption?.text) reel.caption = { text: detail.caption };
      if (detail?.likes != null) reel.like_count = detail.likes;
      if (detail?.comments != null) reel.comment_count = detail.comments;
      if (detail?.views != null) reel.play_count = detail.views;
      if (detail?.cover && !mediaNodeCover(reel)) reel.display_url = detail.cover;
    }
    return { reels, details, partial: unresolvedDates > 0, detail: {
      discovered_reels: reels.length,
      hydrated_reels: hydrationLimit - unresolvedDates,
      unresolved_dates: unresolvedDates,
      hydration_cap: hydrationLimit,
    } };
  } finally {
    cleanup();
  }
}

// Walks every captured response for the top-level `timeline_pinned_user_ids`
// field and returns a flat set of the pinned media identifiers it lists.
// Instagram surfaces this on the timeline GraphQL response separately from
// the per-node `is_pinned` flag — we accept either signal.
function _collectTimelinePinnedIds(responses) {
  const out = new Set();
  const walk = (obj, depth = 0) => {
    if (!obj || typeof obj !== 'object' || depth > 12) return;
    if (Array.isArray(obj)) {
      for (const item of obj) walk(item, depth + 1);
      return;
    }
    const arr = obj.timeline_pinned_user_ids;
    if (Array.isArray(arr)) {
      for (const v of arr) {
        if (v != null) out.add(String(v));
      }
    }
    for (const v of Object.values(obj)) walk(v, depth + 1);
  };
  for (const r of Array.isArray(responses) ? responses : []) {
    walk(r);
  }
  return out;
}

function mergeEngagement(existing, incoming) {
  if (!existing) return incoming;
  if (!incoming) return existing;
  return {
    likes: existing.likes ?? incoming.likes,
    comments: existing.comments ?? incoming.comments,
    views: existing.views ?? incoming.views,
    date: existing.date ?? incoming.date,
    type: existing.type ?? incoming.type,
    cover: existing.cover || incoming.cover || '',
    top_comments: existing.top_comments?.length ? existing.top_comments : (incoming.top_comments || []),
  };
}

// ─── DOM fallback ────────────────────────────────────────────────────────────

async function extractEngagementFromDOM(page) {
  try {
    const dateAttr = await page.$eval('time[datetime]', el => el.getAttribute('datetime')).catch(() => null);
    const date = dateAttr ? new Date(dateAttr).toISOString() : null;

    const likeLabel = await page.evaluate(() => {
      for (const el of document.querySelectorAll('[aria-label]')) {
        const label = el.getAttribute('aria-label') || '';
        if (/like/i.test(label)) {
          const m = label.match(/([\d,]+(?:\.\d+)?[KMBkmb]?)\s*like/i);
          if (m) return m[1];
        }
      }
      return null;
    });
    const commentLabel = await page.evaluate(() => {
      for (const el of document.querySelectorAll('[aria-label]')) {
        const label = el.getAttribute('aria-label') || '';
        if (/comment/i.test(label)) {
          const m = label.match(/([\d,]+(?:\.\d+)?[KMBkmb]?)\s*comment/i);
          if (m) return m[1];
        }
      }
      return null;
    });

    const likes = likeLabel != null ? parseMetric(likeLabel) : null;
    const comments = commentLabel != null ? parseMetric(commentLabel) : null;
    if (!date && likes === null) return null;
    return { likes, comments, views: null, date, type: null, top_comments: [] };
  } catch (_) {
    return null;
  }
}

// ─── Auth checks ─────────────────────────────────────────────────────────────

function checkAuthRedirect(page) {
  const url = page.url();
  if (url.includes('/accounts/login') || url.includes('/challenge')) {
    throw new Error('INSTAGRAM_AUTH_REQUIRED');
  }
}

async function checkPageNotFound(page) {
  if (page.url().includes('/404')) return true;
  try {
    const text = await page.evaluate(() => document.body?.innerText || '');
    if (text.includes("Sorry, this page isn't available")) return true;
  } catch (_) {}
  return false;
}

// ─── Direct authenticated API fetches ────────────────────────────────────────

/**
 * Fetches exact media info via /api/v1/media/{id}/info/.
 * Returns { likes, comments, views, date, type, top_comments } or null.
 */
async function fetchMediaInfoDirect(page, shortcode, signal = null) {
  checkAborted(signal);
  let mediaId;
  try {
    mediaId = shortcodeToMediaId(shortcode);
  } catch (err) {
    logger.warn(`Instagram [${shortcode}]: invalid shortcode — ${err.message}`);
    return null;
  }

  try {
    const request = page.evaluate(async ({ mid, timeoutMs }) => {
      try {
        const csrf = document.cookie.match(/csrftoken=([^;]+)/)?.[1] || '';
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
        try {
          const r = await fetch(`/api/v1/media/${mid}/info/`, {
            headers: { 'X-IG-App-ID': '936619743392459', 'X-Requested-With': 'XMLHttpRequest', 'X-CSRFToken': csrf },
            credentials: 'include', signal: controller.signal,
          });
          if (!r.ok) return { _error: r.status };
          return await r.json();
        } finally {
          clearTimeout(timeoutId);
        }
      } catch (e) { return { _error: e.message }; }
    }, { mid: mediaId, timeoutMs: MEDIA_INFO_TIMEOUT_MS });
    let data;
    if (signal) {
      checkAborted(signal);
      let onAbort;
      const aborted = new Promise((_, reject) => {
        onAbort = () => reject(Object.assign(new Error('Scrape cancelled'), { code: 'CANCELLED' }));
        signal.addEventListener('abort', onAbort, { once: true });
      });
      try {
        data = await Promise.race([request, aborted]);
      } finally {
        signal.removeEventListener('abort', onAbort);
      }
    } else {
      data = await request;
    }

    if (!data || data._error) {
      logger.warn(`Instagram [${shortcode}]: direct API returned ${data?._error}`);
      return null;
    }

    const node = data.items?.[0] || data;
    const likes = node.like_count ?? null;
    const comments = node.comment_count ?? null;
    const views = node.play_count ?? node.video_view_count ?? null;
    const takenAt = node.taken_at ?? null;
    const date = takenAt ? new Date(takenAt * 1000).toISOString() : null;
    const isVideo = node.media_type === 2 || node.is_video;
    const isReel = node.product_type === 'clips';
    const top_comments = extractTopComments(node);
    const caption = (node.caption?.text || '').substring(0, 200);

    if (likes === null && comments === null) return null;
    return { likes, comments, views, date, caption, type: isReel ? 'reel' : (isVideo ? 'video' : 'image'), cover: mediaNodeCover(node), top_comments };
  } catch (err) {
    if (err?.code === 'CANCELLED') throw err;
    logger.warn(`Instagram [${shortcode}]: direct API exception — ${err.message}`);
    return null;
  }
}

// ─── meta[name="description"] fallback (ROUNDED provenance) ─────────────────
//
// Instagram renders a summary of the profile into the page's own description
// meta tag, and it is present in the initial HTML — no API call, no extra
// request, available at t+3s while the app shell is still hydrating:
//
//   "347K Followers, 848 Following, 709 Posts - Elias Thorne (@themrsynthman)
//    on Instagram: …"
//
// This is a LAST-RESORT source, used only when neither the captured GraphQL
// responses nor the direct profile endpoint produced a user node. Its whole
// point is that an outage degrades to an honest approximate number instead of
// a hard failure.
//
// PROVENANCE RULING — everything parsed here is labelled `rounded`, never
// `exact`, even when the string happens to carry a plain grouped integer
// ("1,234 Followers", which Instagram uses below ~10K). Two reasons:
//   1. Above ~10K the figure IS truncated ("347K" for 347,333) and nothing in
//      the string distinguishes a truncated value from an exact one.
//   2. Under-stating precision is the only safe direction. A `rounded` entry
//      (SOURCE_RANK 1) can lose to a real exact/graph value but can never
//      clobber one — see choosePreferredEntry in
//      electron/store/shared/analytics-entry.js and the same-day rank guard in
//      electron/v2/write-models/snapshots.js. Over-stating it would let 347000
//      permanently displace 347,333.
// The caller therefore also sets `followers_displayed`, which by house
// invariant is populated ONLY for `rounded` sources.

// Coerce one count token from the meta string. Accepts SI-suffixed forms
// ("347K", "1.2M") and grouped integers ("1,234"). Mirrors the conservative
// coercion in src/scrapers/facebook-og.js: in the NO-suffix branch a surviving
// "." is a decimal point or a dot-grouped locale form, not an integer we can
// trust, so it degrades to null rather than emitting a wrong number.
function _metaCountToken(rawNumber, suffix) {
  // JS \s already matches NBSP, narrow-NBSP and thin space — the grouping
  // separators Instagram emits per locale — so one class covers them all.
  const stripGrouping = (v) => String(v).replace(/[,\s]/g, '');
  const sfx = (suffix || '').toUpperCase();
  if (sfx) {
    const base = parseFloat(stripGrouping(rawNumber));
    if (!Number.isFinite(base)) return null;
    const mult = sfx === 'B' ? 1e9 : sfx === 'M' ? 1e6 : 1e3;
    const scaled = Math.round(base * mult);
    return scaled >= 0 ? scaled : null;
  }
  const digitsOnly = stripGrouping(rawNumber);
  if (!/^\d+$/.test(digitsOnly)) return null;
  const n = parseInt(digitsOnly, 10);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function _metaCount(description, label) {
  const re = new RegExp(`([\\d][\\d.,\\s]*?)\\s*([KMB])?\\s*${label}\\b`, 'i');
  const m = description.match(re);
  if (!m) return null;
  return _metaCountToken(m[1], m[2]);
}

/**
 * Parse "347K Followers, 848 Following, 709 Posts - …" out of the profile
 * page's meta description.
 *
 * Returns `null` when no follower figure can be read (a missing tag, a
 * different locale/phrasing, or a malformed number) so the caller can fail
 * honestly rather than store a guess. `following`/`posts` are best-effort and
 * may be null even on a successful parse.
 *
 * @param {string} description  raw meta[name="description"] content
 * @returns {{ followers: number, following: number|null, posts: number|null }|null}
 */
function parseProfileMetaDescription(description) {
  if (typeof description !== 'string' || !description) return null;
  const followers = _metaCount(description, 'Followers?');
  if (followers == null) return null;
  return {
    followers,
    following: _metaCount(description, 'Following'),
    posts: _metaCount(description, 'Posts?'),
  };
}

// Read the meta description off the page we have ALREADY loaded. No navigation,
// no fetch — this is the same document the profile scrape is standing on.
async function readProfileMetaDescription(page) {
  try {
    return await page.evaluate(() => {
      const m = document.querySelector('meta[name="description"]');
      return m ? m.getAttribute('content') : null;
    });
  } catch (_) {
    return null;
  }
}

// ─── Profile scraping ────────────────────────────────────────────────────────

/**
 * Scrapes profile stats + discovers recent posts from a profile page.
 * Uses the live authenticated page passed by the caller.
 *
 * Instagram's profile page loads data via multiple GraphQL responses:
 *   - One response has the user node (follower_count, media_count, etc.)
 *   - A separate response has the timeline posts under
 *     `data.xdt_api__v1__feed__user_timeline_graphql_connection.edges[].node`
 *     with exact like_count, comment_count, code, caption, etc.
 */
async function scrapeProfile(page, username, maxPosts = 10, signal = null) {
  const { onResponse, getResults, cleanup } = createResponseCapture(page);
  page.on('response', onResponse);

  try {
    checkAborted(signal);
    logger.info(`Instagram [profile]: navigating to /${username}/`);
    await abortableGoto(
      page,
      `https://www.instagram.com/${username}/`,
      { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT_MS },
      signal,
    );

    checkAuthRedirect(page);

    await awaitGraphqlBurst(page, { windowMs: PROFILE_CAPTURE_WINDOW_MS, signal });

    const capturedResponses = await getResults();

    logger.info(`Instagram [profile]: captured ${capturedResponses.length} responses`);

    if (await checkPageNotFound(page)) {
      throw new Error(`Instagram account @${username} not found or page unavailable`);
    }
    checkAuthRedirect(page);

    let followers = 0, following = 0, totalPosts = 0, avatar = '';

    // Provenance for the headline `followers` integer (SOURCE_RANK in
    // electron/store/shared/analytics-entry.js). Left null when we resolve
    // nothing, so normalizeResult omits the key rather than inventing a tier.
    let followersSource = null;
    let followersDisplayed = null;

    let userNode = null;
    let profileOwnerId = null;
    for (const json of capturedResponses) {
      userNode = findUserNode(json, username);
      if (userNode) break;
    }

    if (userNode) {
      profileOwnerId = profileUserId(userNode);
      followers = userNode.follower_count ?? userNode.edge_followed_by?.count ?? 0;
      following = userNode.following_count ?? userNode.edge_follow?.count ?? 0;
      totalPosts = userNode.media_count ?? userNode.edge_owner_to_timeline_media?.count ?? 0;
      avatar = userNode.profile_pic_url_hd || userNode.profile_pic_url || '';
      // The user node carries Instagram's own integer (e.g. 347333, the value
      // the UI renders as "347K"). Stamping it 'exact' is what stops the
      // meta-description fallback below — or any other rounded capture — from
      // replacing it on a later run.
      followersSource = 'exact';
      logger.info(`Instagram [profile]: user node from passive capture — ${followers} followers, ${totalPosts} posts`);
    }

    if (!userNode) {
      logger.info('Instagram [profile]: no user node in passive capture, trying direct API');
      const directUser = await page.evaluate(async (uname) => {
        try {
          const csrf = document.cookie.match(/csrftoken=([^;]+)/)?.[1] || '';
          const r = await fetch(`/api/v1/users/web_profile_info/?username=${encodeURIComponent(uname)}`, {
            headers: { 'X-IG-App-ID': '936619743392459', 'X-Requested-With': 'XMLHttpRequest', 'X-CSRFToken': csrf },
            credentials: 'include',
          });
          if (!r.ok) return null;
          return await r.json();
        } catch { return null; }
      }, username);

      const u = directUser?.data?.user || directUser?.user;
      if (u) {
        profileOwnerId = profileUserId(u);
        followers = u.follower_count ?? u.edge_followed_by?.count ?? 0;
        following = u.following_count ?? u.edge_follow?.count ?? 0;
        totalPosts = u.media_count ?? u.edge_owner_to_timeline_media?.count ?? 0;
        if (!avatar) avatar = u.profile_pic_url_hd || u.profile_pic_url || '';
        // Same exact integer, different transport.
        followersSource = 'exact';
        logger.info(`Instagram [profile]: user from direct API — ${followers} followers, ${totalPosts} posts`);
      }
    }

    // ── Last resort: the page's own meta description (ROUNDED) ──────────────
    // Reached only when neither the captured responses nor the direct endpoint
    // produced a user node. Reads the document we already loaded — no extra
    // request. The number is written as `rounded` so it can never displace an
    // exact value; see parseProfileMetaDescription for the full ruling.
    let metaProfile = null;
    if (!followersSource) {
      const description = await readProfileMetaDescription(page);
      metaProfile = parseProfileMetaDescription(description);
      if (metaProfile) {
        followers = metaProfile.followers;
        if (metaProfile.following != null) following = metaProfile.following;
        if (metaProfile.posts != null) totalPosts = metaProfile.posts;
        followersSource = 'rounded';
        // House invariant: followers_displayed is populated ONLY for `rounded`.
        // It preserves the non-exact figure the page showed, so a later exact
        // scrape can be compared against what the user actually saw.
        followersDisplayed = followers;
        logger.warn(
          `Instagram [profile]: no user node — fell back to the meta description `
          + `(ROUNDED ${followers} followers). The exact count was not available this run.`
        );
      }
    }

    if (followers === 0 && totalPosts === 0 && !userNode && !metaProfile) {
      // A genuinely new account (0 followers, 0 posts) is only
      // indistinguishable from a failed extraction when userNode is also absent
      // AND the meta description gave us nothing — a successful meta parse is
      // real data, so 0/0 from it is a real new account, not a failure.
      //
      // TRUTHFULNESS: this used to end "Session may be invalid.", which was a
      // guess, and a wrong one — the 3-week @themrsynthman outage ran with a
      // perfectly valid session (HTTP 200, no login/challenge redirect, live
      // cookies) and this message sent the owner to reconnect an account that
      // was never disconnected. It also classified the run as
      // INSTAGRAM_AUTH_REQUIRED (electron/shared/error-codes.js), so the whole
      // health chain repeated the guess. State only what we actually know: what
      // was searched, and that nothing in it carried a follower count.
      // E_SCRAPER_NO_DATA is embedded so classifyError pins the code by token
      // match instead of re-guessing from prose.
      throw new Error(
        `Instagram: no profile data for @${username} in any source this run — E_SCRAPER_NO_DATA. `
        + `Searched ${capturedResponses.length} captured API responses (/api/graphql + /graphql/query), `
        + `the direct profile endpoint, and the page's meta description; none carried a follower count. `
        + `The profile page itself loaded, so this is an extraction failure, not a credential one.`
      );
    }

    let allMediaNodes = [];
    for (const json of capturedResponses) {
      allMediaNodes.push(...findAllMediaNodes(json));
    }

    const timelinePinnedIds = _collectTimelinePinnedIds(capturedResponses);
    let profilePosts = dedupeAndFilterPosts(allMediaNodes, username, timelinePinnedIds);
    logger.info(`Instagram [profile]: initial load — ${profilePosts.length} posts from @${username}`);

    if (profilePosts.length < maxPosts) {
      logger.info(`Instagram [profile]: need ${maxPosts} posts, scrolling for more...`);
      const { onResponse: onScroll, getResults: getScrollResults, cleanup: cleanupScroll } = createResponseCapture(page);
      page.on('response', onScroll);

      // DEEP-029: the scroll body can throw CANCELLED (checkAborted/delay) mid-loop.
      // Wrap in try/finally so cleanupScroll() detaches the 'response' listener on
      // normal exit, break, OR a thrown abort — otherwise onScroll leaks until the
      // context closes.
      try {
        // Bounded scroll loop: keep paging until we have enough posts OR we hit
        // the max-iterations cap OR two consecutive scrolls fail to surface any
        // new post. Two hard-coded scrolls used to cap IG at ~14 posts when the
        // request was for 20 — drift that looked like data loss.
        const MAX_SCROLL_ITERATIONS = 10;
        const MAX_STALE_ROUNDS = 2;
        let staleRounds = 0;
        let lastCount = profilePosts.length;

        for (let i = 0; i < MAX_SCROLL_ITERATIONS && profilePosts.length < maxPosts; i += 1) {
          checkAborted(signal);
          await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
          // 2.5s is enough for GraphQL pagination to fire + settle. Keep it
          // slightly staggered on the first round to let the initial burst land.
          await delay(i === 0 ? 3500 : 2500, signal);

          const scrollResponses = await getScrollResults();
          const scrollNodes = [];
          for (const json of scrollResponses) scrollNodes.push(...findAllMediaNodes(json));
          allMediaNodes = allMediaNodes.concat(scrollNodes);
          // Re-extract pinned IDs from the merged response stream so a pinned
          // post that only appears in a later scroll page is still dropped.
          for (const id of _collectTimelinePinnedIds(scrollResponses)) timelinePinnedIds.add(id);
          profilePosts = dedupeAndFilterPosts(allMediaNodes, username, timelinePinnedIds);

          if (profilePosts.length <= lastCount) {
            staleRounds += 1;
            if (staleRounds >= MAX_STALE_ROUNDS) {
              logger.info(`Instagram [profile]: no new posts after ${staleRounds} scrolls — stopping at ${profilePosts.length}`);
              break;
            }
          } else {
            staleRounds = 0;
            lastCount = profilePosts.length;
          }
        }
      } finally {
        cleanupScroll();
      }
      logger.info(`Instagram [profile]: after scroll — ${profilePosts.length} posts from @${username}`);
    }

    let reelsPartial = null;
    let reelDetails = {};
    try {
      const reelsResult = await collectReelsPosts(page, username, profileOwnerId, maxPosts, signal);
      allMediaNodes = allMediaNodes.concat(reelsResult.reels);
      reelDetails = reelsResult.details;
      profilePosts = dedupeAndFilterPosts(allMediaNodes, username, timelinePinnedIds);
      if (reelsResult.partial) reelsPartial = reelsResult.detail;
      logger.info(`Instagram [profile]: Reels tab added ${reelsResult.reels.length} owned candidates`);
    } catch (err) {
      // A cancelled scrape and an authentication redirect must keep their
      // established control-flow semantics. Other Reels-tab failures are a
      // partial collection: profile-grid posts remain useful, but the result
      // must tell the tracker that recent-post coverage is incomplete.
      checkAborted(signal);
      if (err?.message === 'INSTAGRAM_AUTH_REQUIRED') throw err;
      reelsPartial = { reason: err?.message || 'Reels tab discovery failed' };
      logger.warn(`Instagram [profile]: Reels tab discovery failed — ${reelsPartial.reason}`);
    }

    const recentPosts = profilePosts.slice(0, maxPosts).map(mediaNodeToPost);
    const scrollTruncated = recentPosts.length < maxPosts && totalPosts > recentPosts.length;

    logger.info(`Instagram [profile]: returning ${recentPosts.length} posts`);
    return {
      followers,
      following,
      totalPosts,
      recentPosts,
      ...(followersSource ? { followersSource } : {}),
      ...(followersDisplayed != null ? { followersDisplayed } : {}),
      ...(avatar ? { avatar } : {}),
      ...(scrollTruncated ? { truncated: true } : {}),
      ...(reelsPartial ? { reelsPartial } : {}),
      ...(Object.keys(reelDetails).length > 0 ? { reelDetails } : {}),
    };
  } finally {
    cleanup();
  }
}

// ─── Per-post enrichment ─────────────────────────────────────────────────────

/**
 * Visits each post URL and extracts detailed engagement via direct API fetch.
 * Returns map of shortcode → { likes, comments, views, date, type, top_comments }.
 */
async function enrichPosts(page, postUrls, signal = null, progressCb = null) {
  if (!postUrls || postUrls.length === 0) return {};
  const results = {};
  const total = postUrls.length;

  for (let i = 0; i < postUrls.length; i += 1) {
    const url = postUrls[i];
    checkAborted(signal);
    const match = url.match(/\/(p|reel)\/([A-Za-z0-9_-]+)/);
    if (!match) continue;
    const shortcode = match[2];

    if (typeof progressCb === 'function') {
      try { progressCb({ phase: 'enrich', current: i + 1, total }); } catch (_) {}
    }

    let engagement = null;
    const { onResponse, getResults, cleanup: cleanupCapture } = createResponseCapture(page);
    page.on('response', onResponse);

    try {
      logger.info(`Instagram [${shortcode}]: navigating to post`);
      await abortableGoto(page, url, { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT_MS }, signal);
      checkAuthRedirect(page);

      // Layer 0: Direct authenticated API — exact counts
      engagement = await fetchMediaInfoDirect(page, shortcode);
      if (engagement && engagement.likes !== null) {
        logger.info(`Instagram [${shortcode}]: exact counts from direct API`);
      }

      // Layer 1: Passive network capture
      if (!engagement || (engagement.likes === null && engagement.comments === null)) {
        await awaitGraphqlBurst(page, { windowMs: RESPONSE_WAIT_MS, signal });
        const capturedResponses = await getResults();

        for (const json of capturedResponses) {
          const node = findMediaNode(json, shortcode);
          if (node && (node.like_count !== undefined || node.edge_media_preview_like)) {
            const e = {
              likes: node.like_count ?? node.edge_media_preview_like?.count ?? null,
              comments: node.comment_count ?? node.edge_media_to_comment?.count ?? null,
              views: node.play_count ?? node.video_view_count ?? null,
              date: node.taken_at ? new Date(node.taken_at * 1000).toISOString() : null,
              type: node.product_type === 'clips' ? 'reel' : ((node.media_type === 2 || node.is_video) ? 'video' : 'image'),
              cover: mediaNodeCover(node),
              top_comments: extractTopComments(node),
            };
            logger.info(`Instagram [${shortcode}]: engagement from passive network`);
            engagement = mergeEngagement(engagement, e);
            break;
          }
        }
      }

      // Layer 2: Embedded JSON
      if (!engagement || (engagement.likes === null && engagement.comments === null)) {
        const embeddedData = await extractEmbeddedJSON(page);
        for (const json of embeddedData) {
          const node = findMediaNode(json, shortcode);
          if (node && (node.like_count !== undefined || node.edge_media_preview_like)) {
            const e = {
              likes: node.like_count ?? node.edge_media_preview_like?.count ?? null,
              comments: node.comment_count ?? null,
              views: node.play_count ?? node.video_view_count ?? null,
              date: node.taken_at ? new Date(node.taken_at * 1000).toISOString() : null,
              type: node.product_type === 'clips' ? 'reel' : ((node.media_type === 2 || node.is_video) ? 'video' : 'image'),
              cover: mediaNodeCover(node),
              top_comments: extractTopComments(node),
            };
            logger.info(`Instagram [${shortcode}]: engagement from embedded JSON`);
            engagement = mergeEngagement(engagement, e);
            break;
          }
        }
      }

      // Layer 3: DOM fallback
      if (!engagement || (engagement.likes === null && engagement.comments === null)) {
        logger.info(`Instagram [${shortcode}]: trying DOM fallback`);
        const domData = await extractEngagementFromDOM(page);
        if (domData) engagement = mergeEngagement(engagement, domData);
      }

      if (engagement) {
        results[shortcode] = engagement;
        logger.info(`Instagram [${shortcode}]: likes=${engagement.likes} comments=${engagement.comments} views=${engagement.views}`);
      } else {
        logger.warn(`Instagram [${shortcode}]: no engagement data extracted`);
      }
    } catch (err) {
      if (err.message === 'INSTAGRAM_AUTH_REQUIRED') throw err;
      logger.warn(`Instagram [${shortcode}]: error — ${err.message}`);
    } finally {
      cleanupCapture();
    }

    await delay(POST_DELAY_MS, signal);
  }

  return results;
}

module.exports = {
  scrapeProfile,
  enrichPosts,
  shortcodeToMediaId,
  // Exported for unit tests; not part of the public scraper API.
  __test: {
    _isPinned,
    _collectTimelinePinnedIds,
    dedupeAndFilterPosts,
    mediaNodeToPost,
    mediaNodeCover,
    isGraphqlResponseUrl,
    parseProfileMetaDescription,
    findOwnedReelNodes,
    profileUserId,
    hasReelsTabPayload,
  },
};
