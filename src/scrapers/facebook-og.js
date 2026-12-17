// TRAILER SEAM — desktop-side collection.
// This module is part of the desktop collector "trailer": it is bolted on, not
// welded in, and is REMOVED WHOLESALE when server-side collection lands.
// Replaced by: Supabase Vault token custody + pg_cron refresh + server-side
// collectors, reached only through the versioned HTTP client.
// Rule: docs/alpha/INTERNAL-OPERATIONAL-PLAN.md (Trailer Contract, seam markers).

// src/scrapers/facebook-og.js
//
// Stage 3b (3.5): "exact followers / exact likes" upgrade for Facebook
// follower provenance.
//
// The public page's Open Graph card exposes exact integers in its
// `og:description` meta tag. A6 (3.5) investigation of what FB actually emits:
//
//   * MANY pages now publish BOTH clauses, e.g.
//       "Elias Thorne. 13,659 likes · 13,910 followers. ..."
//       "... 13,659 likes, 412 talking about this, 13,910 people follow this."
//     When a "followers" / "people follow this" figure is present it is the
//     EXACT, TRUE follower integer (what FB rounds to "13K followers" in the
//     DOM). We parse it and label the result `'og_followers'` — provenance
//     `exact`, because it is the real follower count, just sourced from the og
//     card instead of the Graph API.
//
//   * Some pages publish ONLY the likes clause, e.g.
//       "Elias Thorne. 13,659 likes · 412 talking about this."
//     Here 13,659 is the exact LIKE / fan_count, NOT the follower count.
//     Likes ≈ followers (close, not identical), so this is an exact-ish PROXY.
//     Provenance source `'og_likes'`, ranked between `rounded` and `manual`
//     (see SOURCE_RANK in electron/store/shared/analytics-entry.js). We label
//     it clearly as likes-derived and DO NOT call it the follower count.
//
//   * Some pages publish only a rounded "13K"-style string (no og card / no
//     exact integer). The caller keeps the rounded DOM value.
//
// Reachability: the og card is served to crawlers. We request it with the
// `facebookexternalhit` user-agent against the lightweight `m.facebook.com`
// endpoint — the same surface FB itself uses to render link previews — so no
// login session is needed and the response is a small static HTML document.
//
// This path is BEST-EFFORT and CANCELLATION-AWARE: any failure (network,
// non-200, missing/garbled tag, abort) resolves to `null` and the caller
// degrades to the rounded DOM value. It never throws into the scrape and
// never bypasses the scrape's pagination/retry budget — it is a single GET.

'use strict';

const logger = require('../utils/logger');

// FB serves the OG link-preview card to its own crawler UA. Using it (a) gets
// the canonical og card without a session and (b) is the documented surface
// for this metadata, so it is markup-stable relative to the logged-in DOM.
const FACEBOOK_EXTERNAL_HIT_UA =
  'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)';

// m.facebook.com is the mobile/basic surface — small static HTML, fastest to
// fetch and parse, and it carries the same og:description card.
const M_FACEBOOK_BASE = 'https://m.facebook.com';

// Hard cap on the fetch so a hung request can't stall the scrape. The scrape
// already has its own overall SCRAPE_TIMEOUT_MS; this is a tight inner bound.
const OG_FETCH_TIMEOUT_MS = 8000;

/**
 * Extract the exact like/fan count from a Facebook `og:description` string.
 *
 * Handles the common shapes (any locale-ish ordering of the clauses):
 *   "Elias Thorne. 13,659 likes · 412 talking about this."
 *   "13,659 likes, 87 talking about this, 4 were here. ..."
 *   "1.2M likes" / "1,234,567 likes"
 *
 * Returns a non-negative integer, or `null` when no like count is present or
 * the string is malformed.
 *
 * @param {string} description  raw og:description content
 * @returns {number|null}
 */
/**
 * Extract the exact FOLLOWER count from a Facebook `og:description` string.
 *
 * FB phrases the follower clause a few ways; we match the common ones:
 *   "... · 13,910 followers."
 *   "... 13,910 people follow this."
 *   "... 13,910 follow this ..."
 *   "1.2M followers"
 *
 * IMPORTANT: this must NOT be confused with the "talking about this" or the
 * "likes" clause. The patterns anchor specifically on "follower(s)" or
 * "follow this", so "412 talking about this" never matches.
 *
 * Returns a non-negative integer, or `null` when no follower count is present
 * or the figure is malformed. When present this is the EXACT, TRUE follower
 * count (the value FB rounds to "13K followers" in the DOM) — the caller may
 * therefore label it provenance `exact`, NOT the `og_likes` proxy.
 *
 * FB-1 (1.0.2 og plausibility guard): the character class that accumulates the
 * digit run must NOT include a bare ASCII space. A page-name/address prefix
 * ending in a number and separated by ", " (e.g. "Suite 4, 13,910 followers")
 * used to be swallowed into the match because plain " " was accepted as if it
 * were a legitimate thousands-grouping character, producing 413910 instead of
 * 13910. Real FB thousands-grouping only ever uses a bare comma directly
 * against the digits ("13,910"), never a comma+space or a run that spans an
 * unrelated preceding number. This mirrors parseLikesFromOgDescription below,
 * which accepts only the locale-formatting NBSP variants (U+00A0/U+202F/
 * U+2009), never a bare ASCII space, for exactly this reason. Dropping the
 * ASCII space here closes the asymmetry that let a preceding digit run merge
 * into the real one.
 *
 * Number coercion mirrors parseLikesFromOgDescription: strip comma/space-style
 * grouping separators and parse a plain integer; accept SI suffixes (K/M/B);
 * reject a surviving "." (decimal point / dot-grouped locale form) by falling
 * through to null so we never emit a wrong exact integer.
 *
 * FB-2: the SI-suffixed branch ("13.9K" / "13,9K") must not treat a comma as
 * thousands-grouping when it precedes a suffix — a suffixed mantissa is
 * always a small number (1-3 significant digits), so a comma there is either
 * a European decimal separator ("13,9K" meaning 13900, not 139000) or simply
 * ambiguous. Per this module's own "better null than a wrong exact integer"
 * rule (see the no-suffix branch's dot-rejection above), any comma in the
 * suffixed mantissa now bails to null rather than being silently stripped and
 * mis-parsed as grouping (which previously turned "13,9K" into 139000, a 10x
 * inflation).
 *
 * @param {string} description  raw og:description content
 * @returns {number|null}
 */
function parseFollowersFromOgDescription(description) {
  if (typeof description !== 'string' || !description) return null;
  const m =
    description.match(/([\d][\d.,\u00A0\u202F\u2009]*?)\s*([KMB])?\s*followers?\b/i) ||
    description.match(/([\d][\d.,\u00A0\u202F\u2009]*?)\s*([KMB])?\s*(?:people\s+)?follow\s+this\b/i);
  if (!m) return null;

  const rawNumber = m[1];
  const suffix = (m[2] || '').toUpperCase();

  if (suffix) {
    // FB-2: a comma in a suffixed mantissa is ambiguous (decimal vs grouping)
    // — bail to null instead of guessing wrong.
    if (rawNumber.includes(',')) return null;
    const base = parseFloat(rawNumber.replace(/[\u00A0\u202F\u2009]/g, ''));
    if (!Number.isFinite(base)) return null;
    const mult = suffix === 'B' ? 1e9 : suffix === 'M' ? 1e6 : 1e3;
    const scaled = Math.round(base * mult);
    return scaled >= 0 ? scaled : null;
  }

  const digitsOnly = rawNumber.replace(/[,\u00A0\u202F\u2009]/g, '');
  if (!/^\d+$/.test(digitsOnly)) return null;
  const n = parseInt(digitsOnly, 10);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function parseLikesFromOgDescription(description) {
  if (typeof description !== 'string' || !description) return null;
  // Match "<number> like(s)" where <number> may carry thousands separators
  // (commas/dots used as grouping) or an SI suffix (K/M/B). We deliberately
  // do NOT use parseMetric for the grouped-integer case because FB writes the
  // EXACT integer with commas ("13,659") — that is the whole point of this
  // path — so we strip separators and parse it as a plain integer. SI-suffixed
  // forms ("1.2M likes") are an approximation FB only uses for very large
  // pages; we accept them but they're inherently less exact.
  //
  // FB-1 (same defect class, likes path): the character class that
  // accumulates the digit run must NOT include a bare ASCII space, for the
  // identical reason documented on parseFollowersFromOgDescription above. A
  // page-name/address prefix ending in a number and separated by ", " (e.g.
  // "Suite 4, 13,659 likes") would otherwise be swallowed into the match
  // because plain " " was accepted as if it were legitimate thousands-
  // grouping, producing 413659 instead of 13659. Real FB thousands-grouping
  // only ever uses a bare comma directly against the digits ("13,659"), or
  // one of the locale NBSP variants (U+00A0/U+202F/U+2009) \u2014 never a bare
  // ASCII space, and never a run that spans an unrelated preceding number.
  const m = description.match(
    /([\d][\d.,\u00A0\u202F\u2009]*?)\s*([KMB])?\s*likes?\b/i
  );
  if (!m) return null;

  const rawNumber = m[1];
  const suffix = (m[2] || '').toUpperCase();

  if (suffix) {
    // SI-suffixed (large page): "1.2M likes". Treat the numeric part as a
    // decimal and scale. This branch is rare and approximate.
    //
    // FB-2: identical flaw to parseFollowersFromOgDescription's suffix branch --
    // a comma in a suffixed mantissa ("13,9K") is ambiguous between a
    // European decimal separator (13900) and thousands-grouping (139000, a
    // 10x inflation if guessed wrong). Bail to null rather than guess.
    if (rawNumber.includes(',')) return null;
    const base = parseFloat(rawNumber.replace(/[ \u00A0\u202F\u2009]/g, ''));
    if (!Number.isFinite(base)) return null;
    const mult = suffix === 'B' ? 1e9 : suffix === 'M' ? 1e6 : 1e3;
    const scaled = Math.round(base * mult);
    return scaled >= 0 ? scaled : null;
  }

  // Exact grouped integer: an exact like count is an INTEGER. FB writes the
  // exact value with comma/space-style thousands separators ("13,659" /
  // "1,234,567"), so we strip ONLY those grouping separators: comma, regular
  // space, NBSP (\u00A0), and narrow-NBSP (\u202F). We deliberately do NOT
  // strip a dot here. In this no-suffix branch a remaining "." is a decimal
  // point ("13.6"), i.e. a malformed/locale-decimal, NOT an exact integer; if
  // a "." survives the grouping-strip, /^\d+$/ fails and we return null so
  // "13.6 likes" degrades to null and the caller falls back to the rounded
  // DOM value rather than silently reading it as 136.
  //
  // Tradeoff: dot-grouped European thousands forms ("13.659" meaning 13659)
  // also degrade to null here. That is acceptable — better to lose the exact
  // proxy and fall back to rounded than risk emitting a wrong exact integer.
  const digitsOnly = rawNumber.replace(/[,\u00A0\u202F\u2009 ]/g, '');
  if (!/^\d+$/.test(digitsOnly)) return null;
  const n = parseInt(digitsOnly, 10);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/**
 * Extract the `og:description` content from a raw HTML document.
 * Tolerant of attribute ordering (`property` before or after `content`) and
 * single/double quotes. Returns the first match, or `null`.
 *
 * @param {string} html
 * @returns {string|null}
 */
function extractOgDescription(html) {
  if (typeof html !== 'string' || !html) return null;
  // <meta property="og:description" content="...">  (content after property)
  let m = html.match(
    /<meta[^>]+property=["']og:description["'][^>]+content=["']([^"']*)["']/i
  );
  if (m) return _decodeHtmlEntities(m[1]);
  // content before property (some renderers emit attributes the other way)
  m = html.match(
    /<meta[^>]+content=["']([^"']*)["'][^>]+property=["']og:description["']/i
  );
  if (m) return _decodeHtmlEntities(m[1]);
  return null;
}

// Extract the og:image URL (the page's profile/share image) from raw HTML. This
// is a STABLE source for the Facebook avatar — far more reliable than scanning
// the lazy-loaded DOM for the header <img>, which frequently misses on
// creator-profile pages. Returns an http(s) URL or null.
function extractOgImage(html) {
  if (typeof html !== 'string' || !html) return null;
  let m = html.match(
    /<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']*)["']/i
  );
  if (!m) {
    m = html.match(
      /<meta[^>]+content=["']([^"']*)["'][^>]+property=["']og:image["']/i
    );
  }
  if (!m) return null;
  const url = _decodeHtmlEntities(m[1]).trim();
  if (!/^https?:\/\//i.test(url)) return null;
  // Reject Facebook's STATIC UI assets — pages without a custom share image fall
  // back to a generic FB logo/default served from static.*.fbcdn.net/rsrc.php/…,
  // which is NOT the profile photo. Real profile/content images come from the
  // scontent*.fbcdn.net CDN. Returning null here keeps a junk logo out of the
  // avatar (the row shows the platform glyph instead).
  if (/\/rsrc\.php\//i.test(url) || /^https?:\/\/static\.[^/]*\.fbcdn\.net/i.test(url)) {
    return null;
  }
  return url;
}

// Minimal HTML-entity decode for the handful that appear in og descriptions
// (&amp; &#39; &quot; &middot; numeric). We do NOT pull in a full HTML parser
// for one meta tag.
function _decodeHtmlEntities(s) {
  if (typeof s !== 'string') return s;
  return s
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#0*39;/g, "'")
    .replace(/&#x27;/gi, "'")
    .replace(/&middot;/g, '·')
    .replace(/&#0*183;/g, '·')
    .replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_, code) => {
      const n = parseInt(code, 10);
      return Number.isFinite(n) ? String.fromCodePoint(n) : _;
    });
}

/**
 * Fetch a Facebook public page's og:description and extract the most precise
 * follower figure it exposes.
 *
 * A6 (3.5): the og card may carry an EXACT follower count ("13,910 followers" /
 * "13,910 people follow this") AND/OR an exact like count ("13,659 likes"). We
 * prefer the true follower figure when present and label it accordingly; only
 * if the page exposes likes alone do we fall back to the likes proxy.
 *
 * BEST-EFFORT + CANCELLATION-AWARE. Resolves to one of:
 *   { followers: <int>, likes: <int|null>, source: 'og_followers', raw }
 *       — a REAL exact follower count was parsed. The caller should treat this
 *         as provenance `exact`.
 *   { likes: <int>, followers: null, source: 'og_likes', raw }
 *       — only the exact like count was available (a follower proxy). The
 *         caller should treat this as provenance `og_likes`.
 *   null
 *       — any failure (network, non-200, missing tag, malformed number, abort).
 *
 * Never throws: a rejected fetch, non-200, missing tag, malformed number, or
 * an aborted signal all resolve to `null` so the caller falls back to rounded.
 *
 * The legacy `{ likes, source: 'og_likes', raw }` shape is preserved for the
 * likes-only case so existing callers/tests keep working; the new `followers`
 * key is additive.
 *
 * @param {string}      pageId   handle (e.g. 'eliasthornemusic') or numeric id
 * @param {Object}      [opts]
 * @param {AbortSignal} [opts.signal]  honored — aborts the underlying fetch
 * @param {Function}    [opts.fetchImpl]  injectable fetch (tests); defaults to global fetch
 * @returns {Promise<{ followers?: number, likes: number|null, source: 'og_followers'|'og_likes', raw: string }|null>}
 */
async function fetchExactLikes(pageId, opts = {}) {
  if (!pageId || typeof pageId !== 'string') return null;
  const signal = opts.signal;
  if (signal && signal.aborted) return null;

  const fetchImpl = typeof opts.fetchImpl === 'function'
    ? opts.fetchImpl
    : (typeof fetch === 'function' ? fetch : null);
  if (!fetchImpl) {
    logger.warn('facebook-og: global fetch is not available in this runtime');
    return null;
  }

  const url = `${M_FACEBOOK_BASE}/${encodeURIComponent(pageId.replace(/^\/+|\/+$/g, ''))}`;

  // Combine the caller's AbortSignal with an inner timeout so a hung request
  // cannot outlive OG_FETCH_TIMEOUT_MS, and a caller abort propagates
  // immediately. We never bypass the caller's cancellation.
  //
  // FB-4: track WHICH controller fired the abort. Both a caller cancellation
  // and our own OG_FETCH_TIMEOUT_MS firing surface identically as an
  // AbortError from fetch/res.text() — but they are not the same event. A
  // caller cancellation is expected (info-worthy); our own timeout firing
  // mid-request (including mid-body-read, since res.text() runs before
  // clearTimeout in the finally below) is a genuine, diagnosable failure: the
  // exact-followers/likes upgrade silently degrades to the rounded DOM value
  // and that must be visible, not folded into the "cancelled" log line.
  let timedOut = false;
  const timeoutController = new AbortController();
  const onAbort = () => timeoutController.abort();
  if (signal) signal.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    timeoutController.abort();
  }, OG_FETCH_TIMEOUT_MS);

  try {
    const res = await fetchImpl(url, {
      method: 'GET',
      redirect: 'follow',
      signal: timeoutController.signal,
      headers: {
        'User-Agent': FACEBOOK_EXTERNAL_HIT_UA,
        'Accept': 'text/html,application/xhtml+xml',
      },
    });
    if (!res || !res.ok) {
      logger.warn(`facebook-og: non-OK response for "${pageId}" (status ${res && res.status})`);
      return null;
    }
    const html = await res.text();
    // The og:image (profile/share picture) is a reliable avatar source — grab it
    // even when the follower/like parse below fails, so the caller can still set
    // a Facebook avatar.
    const image = extractOgImage(html);
    const description = extractOgDescription(html);
    if (!description) {
      logger.info(`facebook-og: no og:description tag found for "${pageId}"`);
      return image ? { followers: null, likes: null, source: 'og_image_only', image, raw: '' } : null;
    }
    // A6: prefer a real, exact follower count when the og card exposes one.
    const followers = parseFollowersFromOgDescription(description);
    const likes = parseLikesFromOgDescription(description);
    if (followers != null) {
      logger.info(`facebook-og: exact followers for "${pageId}" = ${followers}`);
      return { followers, likes: likes == null ? null : likes, source: 'og_followers', image, raw: description };
    }
    if (likes == null) {
      logger.info(`facebook-og: og:description present but no follower/like count parsed for "${pageId}"`);
      return image ? { followers: null, likes: null, source: 'og_image_only', image, raw: description } : null;
    }
    logger.info(`facebook-og: exact likes proxy for "${pageId}" = ${likes}`);
    return { likes, followers: null, source: 'og_likes', image, raw: description };
  } catch (err) {
    // Aborts surface as AbortError; every error degrades to null.
    //
    // FB-4: a caller cancellation (signal.aborted) is expected and stays at
    // info. Our OWN OG_FETCH_TIMEOUT_MS firing (timedOut) is NOT a caller
    // cancellation — it means an otherwise-reachable request (headers or a
    // 0.5-5MB body) didn't finish inside 8s, and the caller silently falls
    // back to the rounded DOM value. That is diagnosable and was previously
    // indistinguishable from a routine cancellation at `info`; log it at
    // `warn` so a run of silent FB exact-follower misses is visible.
    const callerAborted = !!(signal && signal.aborted);
    const isAbortError = err && err.name === 'AbortError';
    if (callerAborted) {
      logger.info(`facebook-og: fetch aborted for "${pageId}" (caller cancellation)`);
    } else if (timedOut) {
      logger.warn(`facebook-og: fetch timed out after ${OG_FETCH_TIMEOUT_MS}ms for "${pageId}" — falling back to rounded DOM value`);
    } else if (isAbortError) {
      // AbortError but neither controller we track fired it (e.g. a test
      // double or an environment-level abort) — keep the old best-effort info
      // log rather than mis-classify it as a warn-worthy failure.
      logger.info(`facebook-og: fetch aborted for "${pageId}"`);
    } else {
      logger.warn(`facebook-og: fetch/parse failed for "${pageId}" — ${err && err.message ? err.message : String(err)}`);
    }
    return null;
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onAbort);
  }
}

module.exports = {
  fetchExactLikes,
  // Exported for unit tests.
  parseLikesFromOgDescription,
  parseFollowersFromOgDescription,
  extractOgDescription,
  extractOgImage,
};
