// TRAILER SEAM — desktop-side collection.
// This module is part of the desktop collector "trailer": it is bolted on, not
// welded in, and is REMOVED WHOLESALE when server-side collection lands.
// Replaced by: Supabase Vault token custody + pg_cron refresh + server-side
// collectors, reached only through the versioned HTTP client.
// Rule: docs/alpha/INTERNAL-OPERATIONAL-PLAN.md (Trailer Contract, seam markers).

const logger = require('../utils/logger');
const { parseDateString } = require('../shared/date-parse');

const SCRAPE_TIMEOUT_MS = 5 * 60 * 1000;
const DEFAULT_MAX_POSTS = 20;
const MAX_ALLOWED_POSTS = 200;

// A1 (3.5): freshness window for the known-post metrics-only refresh. Mirrors
// facebook-comments' CACHE_MAX_AGE_MS. A post that was fully enriched within
// this window does not need its page re-visited every run — we reuse the prior
// likes/comments/views and skip the per-post navigation. Outside the window
// (or with no prior metrics) we fall back to a full enrich.
const POST_CACHE_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/**
 * Decide whether a discovered post can skip its per-post enrichment visit and
 * reuse the metrics from a prior scrape (`postIndex` entry).
 *
 * Returns the reusable prior-metrics entry (so the caller can copy
 * likes/comments/views/date/type/top_comments) when ALL of:
 *   - a postIndex was injected (config.postIndex) and contains this id,
 *   - the entry carries at least one concrete metric (not all null),
 *   - the entry's lastCaptured timestamp is within POST_CACHE_MAX_AGE_MS.
 * Otherwise returns null — the caller must do a full enrich. This is
 * deliberately conservative: when in doubt we re-enrich rather than risk
 * serving stale or absent metrics, and a genuinely-new post (absent from the
 * index) always returns null and is fully enriched.
 *
 * @param {Object|null} postIndex  id → { likes, comments, views, date, type, top_comments, lastCaptured }
 * @param {string} id              discovered post id (shortcode / video id)
 * @param {number} [maxAgeMs]
 * @returns {Object|null}
 */
function postCacheHit(postIndex, id, maxAgeMs = POST_CACHE_MAX_AGE_MS) {
  if (!postIndex || typeof postIndex !== 'object') return null;
  const key = id == null ? '' : String(id);
  if (!key) return null;
  const entry = postIndex[key];
  if (!entry || typeof entry !== 'object') return null;
  // Require at least one POSITIVE prior metric. Persisted metrics are coerced to
  // 0 (never null), so an all-zero entry — a brand-new post, or one whose prior
  // enrichment partially failed and recorded zeros — must NOT satisfy the cache:
  // those are exactly the posts that move fastest, and caching them would freeze
  // them at zero for the whole freshness window. Mirror the per-post all-zero
  // skip guard's "looks healthy if a count is > 0" philosophy.
  const hasMetric =
    (Number.isFinite(entry.likes) && entry.likes > 0) ||
    (Number.isFinite(entry.comments) && entry.comments > 0) ||
    (Number.isFinite(entry.views) && entry.views > 0);
  if (!hasMetric) return null;
  // Freshness gate.
  if (!entry.lastCaptured) return null;
  const ageMs = Date.now() - new Date(entry.lastCaptured).getTime();
  if (!Number.isFinite(ageMs) || ageMs < 0 || ageMs >= maxAgeMs) return null;
  return entry;
}

function checkAborted(signal) {
  if (signal && signal.aborted) {
    throw Object.assign(new Error('Scrape cancelled'), { code: 'CANCELLED' });
  }
}

function delay(ms, signal) {
  checkAborted(signal);
  return new Promise((resolve, reject) => {
    const timeoutId = setTimeout(() => {
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);

    const onAbort = () => {
      clearTimeout(timeoutId);
      if (signal) signal.removeEventListener('abort', onAbort);
      reject(Object.assign(new Error('Scrape cancelled'), { code: 'CANCELLED' }));
    };

    if (signal) signal.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Race a Playwright navigation against the scrape AbortSignal. Playwright's
 * `page.goto` does not honor external AbortSignals; without this wrapper, a
 * user-initiated cancel leaves the navigation running in the background while
 * our code tries to close the context — producing unhandled rejections and
 * occasional orphaned Chromium processes.
 */
async function abortableGoto(page, url, options = {}, signal = null) {
  checkAborted(signal);
  if (!signal) return page.goto(url, options);

  let onAbort;
  const abortPromise = new Promise((_, reject) => {
    onAbort = () => reject(Object.assign(new Error('Scrape cancelled'), { code: 'CANCELLED' }));
    signal.addEventListener('abort', onAbort, { once: true });
  });

  try {
    return await Promise.race([page.goto(url, options), abortPromise]);
  } finally {
    if (signal) signal.removeEventListener('abort', onAbort);
  }
}

async function runWithTimeout(platformLabel, work, timeoutMs = SCRAPE_TIMEOUT_MS) {
  let timeoutId;
  const timeoutPromise = new Promise((_, reject) => {
    timeoutId = setTimeout(
      () => reject(new Error(`${platformLabel} scrape timed out after ${Math.round(timeoutMs / 60000)} minutes`)),
      timeoutMs
    );
  });

  try {
    return await Promise.race([work(), timeoutPromise]);
  } finally {
    clearTimeout(timeoutId);
  }
}

function createScrapeTracker(platform, target) {
  const startedAt = new Date().toISOString();
  const warnings = [];
  const steps = [];

  function warn(code, message, details = {}) {
    const warning = {
      code,
      message,
      ...details,
      logged_at: new Date().toISOString(),
    };
    warnings.push(warning);
    logger.warn(`${platform}: ${code} — ${message}`);
    return warning;
  }

  async function step(name, work, options = {}) {
    const {
      critical = true,
      fallbackValue,
      signal,
      warningCode = `${String(platform).toUpperCase()}_${String(name).toUpperCase()}_FAILED`,
      shouldRethrow,
    } = options;

    const startedMs = Date.now();
    checkAborted(signal);

    try {
      const value = await work();
      checkAborted(signal);
      steps.push({
        name,
        status: 'success',
        duration_ms: Date.now() - startedMs,
      });
      return value;
    } catch (error) {
      if (error && error.code === 'CANCELLED') throw error;
      if (typeof shouldRethrow === 'function' && shouldRethrow(error)) throw error;

      const errorMessage = error && error.message ? error.message : 'Unknown error';
      steps.push({
        name,
        status: critical ? 'failed' : 'warning',
        duration_ms: Date.now() - startedMs,
        error: errorMessage,
      });

      if (critical) throw error;

      warn(warningCode, errorMessage, { step: name });
      return typeof fallbackValue === 'function' ? fallbackValue(error) : fallbackValue;
    }
  }

  function build(result = {}) {
    const existingWarnings = Array.isArray(result.warnings) ? result.warnings : [];
    const existingMeta = result.scrape_meta && typeof result.scrape_meta === 'object'
      ? result.scrape_meta
      : {};

    return {
      ...result,
      warnings: [...existingWarnings, ...warnings],
      scrape_meta: {
        scraper_family: 'custom_browser',
        platform,
        target,
        started_at: startedAt,
        completed_at: new Date().toISOString(),
        warning_count: existingWarnings.length + warnings.length,
        steps,
        ...existingMeta,
      },
    };
  }

  // startedAt (ISO string) is the scrape's own context anchor — callers that
  // parse relative date labels ("3 days ago") during this scrape should anchor
  // to this timestamp instead of `new Date()` at parse time. Two scrapes of the
  // same post minutes/hours apart but straddling local midnight would otherwise
  // resolve "3 days ago" to two different calendar days, defeating the FB
  // content-dedup signature (electron/v2/db/helpers/fb-post-dedup.js) and the
  // legacy same-day duplicate scan (electron/v2/write-models/posts.js).
  return { warn, step, build, startedAt };
}

function resolveMaxPosts(maxPosts, fallback = DEFAULT_MAX_POSTS) {
  const parsed = Number(maxPosts);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return Math.min(Math.floor(parsed), MAX_ALLOWED_POSTS);
}

function finalizeRecentPosts(posts, options = {}) {
  const {
    maxPosts = DEFAULT_MAX_POSTS,
    referenceDate = new Date(),
  } = options;

  const limit = resolveMaxPosts(maxPosts, DEFAULT_MAX_POSTS);
  const merged = new Map();
  const firstSeenOrder = new Map();
  let order = 0;

  for (const rawPost of Array.isArray(posts) ? posts : []) {
    const post = _normalizeRecentPost(rawPost);
    if (!post) continue;

    if (!firstSeenOrder.has(post.id)) {
      firstSeenOrder.set(post.id, order++);
    }

    const existing = merged.get(post.id);
    merged.set(post.id, existing ? _mergeRecentPost(existing, post, referenceDate) : post);
  }

  return Array.from(merged.values())
    .sort((a, b) => _compareRecentPosts(a, b, firstSeenOrder, referenceDate))
    .slice(0, limit);
}

function _normalizeRecentPost(post) {
  if (!post || typeof post !== 'object') return null;

  const id = _safeString(post.id);
  if (!id) return null;

  return {
    id,
    caption: _safeString(post.caption, 500),
    title: _safeString(post.title, 200),
    date: _safeString(post.date),
    likes: _safeNumber(post.likes),
    comments: _safeNumber(post.comments),
    views: _safeNumber(post.views),
    shares: _safeNumber(post.shares),
    saves: _safeNumber(post.saves),
    url: _safeString(post.url, 2000),
    top_comments: _normalizeTopComments(post.top_comments),
    ...(post.type ? { type: _safeString(post.type, 100) } : {}),
    ...(post.duration != null ? { duration: post.duration } : {}),
    // Preserve the post cover/thumbnail URL through dedup (TikTok/IG/FB route
    // their posts through finalizeRecentPosts; without this it was stripped here
    // and only YouTube — which skips this path — kept its cover).
    ...(typeof post.cover === 'string' && /^https?:\/\//i.test(post.cover.trim())
      ? { cover: post.cover.trim() }
      : {}),
    // PER-POST last-enriched timestamp (ISO). Preserved through finalize so it
    // persists into recent_posts and drives the skip-cache freshness gate per post,
    // instead of a single snapshot timestamp that any 10-minute run would refresh.
    ...(post.lastEnrichedAt ? { lastEnrichedAt: _safeString(post.lastEnrichedAt, 40) } : {}),
  };
}

// Null-preserving max: when both sides are null the metric stays null (never a
// fabricated 0); otherwise the present (or larger) value wins.
function _maxMetric(a, b) {
  if (a == null) return b == null ? null : b;
  if (b == null) return a;
  return Math.max(a, b);
}

function _mergeRecentPost(existing, incoming, referenceDate) {
  return {
    ...existing,
    caption: _pickLonger(existing.caption, incoming.caption),
    title: _pickLonger(existing.title, incoming.title),
    date: _pickBetterDate(existing.date, incoming.date, referenceDate),
    likes: _maxMetric(existing.likes, incoming.likes),
    comments: _maxMetric(existing.comments, incoming.comments),
    views: _maxMetric(existing.views, incoming.views),
    shares: _maxMetric(existing.shares, incoming.shares),
    saves: _maxMetric(existing.saves, incoming.saves),
    url: _pickPreferredUrl(existing.url, incoming.url),
    top_comments: _mergeTopComments(existing.top_comments, incoming.top_comments),
    ...(existing.type || incoming.type ? { type: existing.type || incoming.type } : {}),
    ...(existing.duration != null || incoming.duration != null ? { duration: existing.duration ?? incoming.duration } : {}),
    // Keep the LATER enrich stamp (ISO strings sort chronologically) so a merge never
    // resurrects a stale capture time.
    ...((existing.lastEnrichedAt || incoming.lastEnrichedAt)
      ? { lastEnrichedAt: [existing.lastEnrichedAt, incoming.lastEnrichedAt].filter(Boolean).sort().slice(-1)[0] }
      : {}),
  };
}

/**
 * Build the scraper skip-cache index (id → prior metrics + capture time) from a
 * platform's previous `recent_posts`. Each entry's `lastCaptured` is that post's OWN
 * `lastEnrichedAt` (when it was last actually fetched), NOT the snapshot's scraped_at —
 * so frequent followers/snapshot runs can't keep a post "fresh" and freeze its metrics.
 * A post with no `lastEnrichedAt` (legacy, or never truly enriched) yields a null
 * `lastCaptured`, which the freshness gate treats as a miss → full re-enrich.
 * Returns null when there's nothing usable. Pure — exported for tests + the runner.
 */
function buildPostIndexFromRecent(recentPosts) {
  if (!Array.isArray(recentPosts) || recentPosts.length === 0) return null;
  const index = {};
  for (const p of recentPosts) {
    if (!p || !p.id) continue;
    index[String(p.id)] = {
      likes: p.likes ?? null,
      comments: p.comments ?? null,
      views: p.views ?? null,
      date: p.date || '',
      type: p.type || '',
      top_comments: Array.isArray(p.top_comments) ? p.top_comments : [],
      lastCaptured: p.lastEnrichedAt || null,
    };
  }
  return Object.keys(index).length ? index : null;
}

function _compareRecentPosts(a, b, firstSeenOrder, referenceDate) {
  const aMs = _getSortableDateMs(a.date, referenceDate);
  const bMs = _getSortableDateMs(b.date, referenceDate);

  if (aMs != null && bMs != null && aMs !== bMs) return bMs - aMs;
  if (aMs != null) return -1;
  if (bMs != null) return 1;

  const aEngagement = (a.likes ?? 0) + (a.comments ?? 0) + (a.views ?? 0) + (a.shares ?? 0) + (a.saves ?? 0);
  const bEngagement = (b.likes ?? 0) + (b.comments ?? 0) + (b.views ?? 0) + (b.shares ?? 0) + (b.saves ?? 0);
  if (aEngagement !== bEngagement) return bEngagement - aEngagement;

  const aOrder = firstSeenOrder.get(a.id) ?? 0;
  const bOrder = firstSeenOrder.get(b.id) ?? 0;
  if (aOrder !== bOrder) return aOrder - bOrder;

  return a.id.localeCompare(b.id);
}

function _getSortableDateMs(rawDate, referenceDate) {
  if (!rawDate) return null;

  const parsedMs = Date.parse(rawDate);
  if (Number.isFinite(parsedMs)) return parsedMs;

  const parsed = parseDateString(rawDate, { referenceDate });
  return parsed ? parsed.getTime() : null;
}

function _pickLonger(existing, incoming) {
  if (!incoming) return existing;
  if (!existing) return incoming;
  return incoming.length > existing.length ? incoming : existing;
}

function _pickBetterDate(existing, incoming, referenceDate) {
  if (!incoming) return existing;
  if (!existing) return incoming;

  const existingMs = _getSortableDateMs(existing, referenceDate);
  const incomingMs = _getSortableDateMs(incoming, referenceDate);

  if (existingMs == null && incomingMs != null) return incoming;
  if (incomingMs == null) return existing;
  return incomingMs > existingMs ? incoming : existing;
}

function _pickPreferredUrl(existing, incoming) {
  if (!incoming) return existing;
  if (!existing) return incoming;
  if (/^https?:\/\//i.test(incoming) && !/^https?:\/\//i.test(existing)) return incoming;
  return incoming.length > existing.length ? incoming : existing;
}

function _mergeTopComments(existing = [], incoming = []) {
  const merged = [];
  const seen = new Set();

  for (const comment of [...existing, ...incoming]) {
    const normalized = _normalizeComment(comment);
    if (!normalized) continue;
    const key = `${normalized.user}\u0000${normalized.text}`;
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(normalized);
    if (merged.length >= 5) break;
  }

  return merged;
}

function _normalizeTopComments(topComments) {
  if (!Array.isArray(topComments)) return [];
  return _mergeTopComments([], topComments);
}

function _normalizeComment(comment) {
  if (!comment || typeof comment !== 'object') return null;
  const text = _safeString(comment.text, 200);
  if (!text) return null;
  return {
    user: _safeString(comment.user, 200),
    text,
    likes: _safeNumber(comment.likes),
  };
}

function _safeString(value, maxLength = 500) {
  if (value == null) return '';
  return String(value).trim().substring(0, maxLength);
}

function _safeNumber(value) {
  if (value == null || value === '') return null;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) return null;
  return Math.round(parsed);
}

module.exports = {
  SCRAPE_TIMEOUT_MS,
  DEFAULT_MAX_POSTS,
  POST_CACHE_MAX_AGE_MS,
  checkAborted,
  delay,
  abortableGoto,
  runWithTimeout,
  createScrapeTracker,
  resolveMaxPosts,
  finalizeRecentPosts,
  postCacheHit,
  buildPostIndexFromRecent,
};
