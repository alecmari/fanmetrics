// TRAILER SEAM — desktop-side collection.
// This module is part of the desktop collector "trailer": it is bolted on, not
// welded in, and is REMOVED WHOLESALE when server-side collection lands.
// Replaced by: Supabase Vault token custody + pg_cron refresh + server-side
// collectors, reached only through the versioned HTTP client.
// Rule: docs/alpha/INTERNAL-OPERATIONAL-PLAN.md (Trailer Contract, seam markers).

// SoundCloud scraper (MAIN-process, network-only — no Apify, no login, no key).
//
// Phase 2 of the sheet-migration replaced the rented `epctex/soundcloud-scraper`
// Apify actor (free trial expired → every run failed) with this CUSTOM PUBLIC
// scraper. It reads the same public surface a logged-out browser sees, modelled
// on src/scrapers/youtubemusic.js (public-JSON parsing, combined abort/timeout,
// honest empty states — a missing count stays null, never a fabricated 0).
//
// How it works (all three steps verified live against soundcloud.com):
//   1. Profile + audience: GET https://soundcloud.com/{slug} with a browser UA.
//      The HTML embeds `window.__sc_hydration = [ … ];` — a JSON array whose
//      item with "hydratable":"user" carries { id, username, permalink,
//      followers_count, followings_count, track_count, … }. A 404 page has
//      hydration but NO user item → "profile not found".
//   2. client_id: the profile HTML references a-v2.sndcdn.com/assets/<n>-<hash>.js
//      bundles. One of them embeds `client_id:"<28-40 char token>"`. We fetch
//      them and regex it out. The token rotates, so we cache it in-process and
//      re-extract once if an api-v2 call returns 401/403.
//   3. Per-track plays: GET api-v2.soundcloud.com/users/{id}/tracks?client_id=…
//      → { collection:[{ id, title, permalink_url, playback_count, likes_count,
//      comment_count, reposts_count, created_at }], next_href }. Paginate via
//      next_href up to a hard 100-track cap (matches the soundcloud history
//      limit in ipc-handlers.js).
//
// Output is the SAME object shape the old Apify version returned, so the
// scraper-runner / snapshot mirror consume it unchanged. The per-track
// playback_count additionally feeds the Discography: scraper-runner routes a
// soundcloud result through electron/v2/ingest/soundcloud-discography.js, which
// maps each track's plays onto a release_metric_point (platform_key
// 'soundcloud'). SoundCloud stays follower-based (NOT a STREAMING_BASE), so the
// trends/dashboard classification is unchanged.

const logger = require('../utils/logger');

// ── Official-API client (Track B / WU-B5) ────────────────────────────────────
// Loaded lazily so the module can be required in the legacy path without the
// electron runtime (the client module itself does require electron lazily).
function _loadClient() {
  return require('../../electron/soundcloud/client');
}

// ── ToS guard (fallback rule) ─────────────────────────────────────────────────
function _loadTosGuard() {
  return require('../../electron/tos-guard');
}

const SC_BASE = 'https://soundcloud.com';
const API_BASE = 'https://api-v2.soundcloud.com';

// Hard cap per request so a hung fetch can't stall the whole scrape run.
const FETCH_TIMEOUT_MS = 15000;

// Never paginate past this many tracks regardless of config.maxPosts — matches
// the soundcloud history limit in ipc-handlers.js so a deep backfill can't loop
// forever against an artist with thousands of uploads.
const HARD_TRACK_CAP = 100;
const PAGE_SIZE = 50;

// A desktop browser UA — soundcloud.com serves the hydration bootstrap to it.
const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/124.0 Safari/537.36';

// In-process client_id cache (rotates occasionally; re-extracted on 401/403).
let _cachedClientId = null;

// ---------------------------------------------------------------------------
// HTTP helpers (global fetch + combined abort/timeout, per youtubemusic pattern)
// ---------------------------------------------------------------------------

function _resolveFetch(opts) {
  if (opts && typeof opts.fetchImpl === 'function') return opts.fetchImpl;
  return typeof fetch === 'function' ? fetch : null;
}

// Run `fetchImpl(url, init)` with the caller's signal merged into an inner
// timeout controller. Returns the Response, or throws (AbortError on cancel).
async function _fetch(url, { method = 'GET', headers = {} } = {}, opts = {}) {
  const fetchImpl = _resolveFetch(opts);
  if (!fetchImpl) throw new Error('global fetch is not available in this runtime');

  const callerSignal = opts.signal;
  if (callerSignal && callerSignal.aborted) {
    throw Object.assign(new Error('aborted'), { name: 'AbortError' });
  }

  const timeoutController = new AbortController();
  const onAbort = () => timeoutController.abort();
  if (callerSignal) callerSignal.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => timeoutController.abort(), FETCH_TIMEOUT_MS);

  try {
    return await fetchImpl(url, {
      method,
      headers: { 'User-Agent': BROWSER_UA, 'Accept-Language': 'en-US,en;q=0.9', ...headers },
      signal: timeoutController.signal,
      redirect: 'follow',
    });
  } finally {
    clearTimeout(timer);
    if (callerSignal) callerSignal.removeEventListener('abort', onAbort);
  }
}

// ---------------------------------------------------------------------------
// Slug resolution
// ---------------------------------------------------------------------------

// Resolve the raw profile reference into { slug, url } or null. Accepts a full
// soundcloud URL or a bare slug. A value with spaces or path-unsafe chars is NOT
// a slug (e.g. the stored display name "Elias Thorne III") — return null so the
// caller can emit a clear "set the real handle" error instead of guessing.
function resolveProfileRef(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;

  // Full soundcloud URL → pull the first path segment as the slug.
  const urlMatch = s.match(/^https?:\/\/(?:www\.|m\.)?soundcloud\.com\/([^/?#\s]+)/i);
  if (urlMatch) {
    const slug = urlMatch[1];
    return { slug, url: `${SC_BASE}/${slug}` };
  }

  // Reject anything that is clearly NOT a bare slug: spaces, slashes, or a
  // protocol that wasn't soundcloud.com above.
  if (/\s/.test(s) || s.includes('/') || /^https?:/i.test(s)) return null;

  // A bare slug. SoundCloud slugs are lowercase alphanumerics + _ and - .
  if (!/^[A-Za-z0-9_-]+$/.test(s)) return null;
  return { slug: s, url: `${SC_BASE}/${s}` };
}

// ---------------------------------------------------------------------------
// Hydration parsing
// ---------------------------------------------------------------------------

// Extract the `window.__sc_hydration = [ … ];` JSON array from profile HTML.
// Returns the parsed array, or null when absent / unparseable.
function extractHydration(html) {
  const s = String(html || '');
  const m = s.match(/window\.__sc_hydration\s*=\s*(\[[\s\S]*?\]);/);
  if (!m) return null;
  try {
    const arr = JSON.parse(m[1]);
    return Array.isArray(arr) ? arr : null;
  } catch (_err) {
    return null;
  }
}

// Parse a hydration array into the user object, or null when there is no user
// item (e.g. a 404 profile page still embeds hydration but no user).
function parseHydrationUser(hydration) {
  if (!Array.isArray(hydration)) return null;
  const item = hydration.find((x) => x && x.hydratable === 'user' && x.data && x.data.id != null);
  if (!item) return null;
  const d = item.data;
  // followers/following/track_count are exact integers when present; null when
  // SoundCloud omits them (never coerced to 0 here — that is the honest state).
  const intOrNull = (v) => (Number.isFinite(v) ? v : null);
  return {
    id: d.id,
    username: d.username || d.permalink || '',
    permalink: d.permalink || '',
    followers_count: intOrNull(d.followers_count),
    followings_count: intOrNull(d.followings_count),
    track_count: intOrNull(d.track_count),
    likes_count: intOrNull(d.likes_count),
    avatar_url: typeof d.avatar_url === 'string' ? d.avatar_url : '',
    permalink_url: d.permalink_url || '',
  };
}

// ---------------------------------------------------------------------------
// client_id extraction
// ---------------------------------------------------------------------------

// Pull the a-v2.sndcdn.com/assets bundle URLs out of profile HTML. The
// client_id usually lives in one of the higher-numbered bundles, so return them
// sorted descending by their leading number (try those first).
function extractAssetBundleUrls(html) {
  const s = String(html || '');
  const urls = [...new Set(s.match(/https:\/\/a-v2\.sndcdn\.com\/assets\/[\w-]+\.js/g) || [])];
  return urls.sort((a, b) => {
    const na = parseInt((a.match(/assets\/(\d+)-/) || [])[1] || '0', 10);
    const nb = parseInt((b.match(/assets\/(\d+)-/) || [])[1] || '0', 10);
    return nb - na;
  });
}

// Regex a client_id out of a JS bundle's source. Returns the token or null.
function extractClientIdFromBundle(js) {
  const m = String(js || '').match(/client_id[:=]"?([A-Za-z0-9]{28,40})"?/);
  return m ? m[1] : null;
}

// Fetch the asset bundles referenced by the profile HTML and return the first
// client_id found. Throws when none of the bundles expose one.
async function fetchClientId(html, opts = {}) {
  const urls = extractAssetBundleUrls(html);
  if (!urls.length) throw new Error('SoundCloud: no asset bundles found in profile HTML');
  for (const url of urls) {
    try {
      const res = await _fetch(url, {}, opts);
      if (!res.ok) continue;
      const js = await res.text();
      const cid = extractClientIdFromBundle(js);
      if (cid) return cid;
    } catch (err) {
      if (err && err.name === 'AbortError') throw err;
      // try the next bundle
    }
  }
  throw new Error('SoundCloud: could not extract a client_id from any asset bundle');
}

// ---------------------------------------------------------------------------
// api-v2 tracks
// ---------------------------------------------------------------------------

// Map one api-v2 track object onto a recent-post row (the shared scraper shape).
// playback_count/likes/comments stay null when SoundCloud omits them — the
// normalizer coerces nulls to 0 for the stored snapshot, but the RAW post keeps
// `plays: null` so the discography ingest never fabricates a 0-stream point.
function mapTrackToPost(t) {
  if (!t || t.id == null) return null;
  const intOrNull = (v) => (Number.isFinite(v) ? v : null);
  const plays = intOrNull(t.playback_count);
  return {
    id: String(t.id),
    caption: String(t.title || '').substring(0, 200),
    title: String(t.title || '').substring(0, 200),
    date: t.created_at || '',
    likes: intOrNull(t.likes_count),
    comments: intOrNull(t.comment_count),
    views: plays,
    shares: intOrNull(t.reposts_count),
    saves: null, // HARD-009/HARD-018: SoundCloud tracks have no saves concept — null, not a fabricated 0
    url: t.permalink_url || '',
    top_comments: [],
    // Extra fields read off the RAW result by the discography ingest
    // (normalizeResult strips them from the stored snapshot).
    plays,
    created_at: t.created_at || '',
  };
}

// Append the client_id query param to a next_href that SoundCloud returns
// without one.
function _withClientId(href, clientId) {
  const sep = href.includes('?') ? '&' : '?';
  return href.includes('client_id=') ? href : `${href}${sep}client_id=${encodeURIComponent(clientId)}`;
}

// Page through a user's tracks up to `cap`. Throws an object with
// `{ authError: true }` on a 401/403 so the caller can re-extract the client_id
// once. Honors the abort signal between pages.
async function fetchUserTracks(userId, clientId, cap, opts = {}) {
  const limit = Math.min(PAGE_SIZE, cap);
  let url = `${API_BASE}/users/${encodeURIComponent(userId)}/tracks?client_id=${encodeURIComponent(clientId)}&limit=${limit}&offset=0&linked_partitioning=1`;
  const posts = [];
  let pages = 0;

  while (url && posts.length < cap) {
    // Re-check cancellation between pages (in addition to the per-fetch check).
    if (opts.signal && opts.signal.aborted) {
      throw Object.assign(new Error('aborted'), { name: 'AbortError' });
    }
    const res = await _fetch(url, { headers: { Accept: 'application/json' } }, opts);
    if (res.status === 401 || res.status === 403) {
      throw Object.assign(new Error(`SoundCloud api-v2 auth error HTTP ${res.status}`), { authError: true });
    }
    if (!res.ok) {
      // First page failing is fatal; a later page failing just stops pagination
      // with what we already have (best-effort, like youtubemusic).
      if (pages === 0) throw new Error(`SoundCloud api-v2 tracks returned HTTP ${res.status}`);
      break;
    }
    const json = await res.json();
    const collection = Array.isArray(json && json.collection) ? json.collection : [];
    for (const t of collection) {
      const post = mapTrackToPost(t);
      if (post) posts.push(post);
      if (posts.length >= cap) break;
    }
    pages += 1;
    // Hard page cap as a belt-and-suspenders guard against a pathological
    // next_href loop, independent of the track cap.
    if (pages >= Math.ceil(HARD_TRACK_CAP / PAGE_SIZE) + 1) break;
    url = json && json.next_href ? _withClientId(json.next_href, clientId) : null;
  }

  return posts.slice(0, cap);
}

// ---------------------------------------------------------------------------
// Public scrape entry
// ---------------------------------------------------------------------------

// ── Shared envelope builder ────────────────────────────────────────────────────
// Given a user object and a list of posts (both from either the official API
// or the legacy hydration path), produce the standard scraper-result envelope.
// This is the single source of truth for the output shape so both paths are
// byte-identical (SC-VAL-1).
function _buildEnvelope(user, recentPosts, profileUrl) {
  const postCount = recentPosts.length;
  let avgLikes = 0;
  let avgComments = 0;
  let avgViews = 0;
  if (postCount > 0) {
    avgLikes    = recentPosts.reduce((sum, p) => sum + (p.likes    || 0), 0) / postCount;
    avgComments = recentPosts.reduce((sum, p) => sum + (p.comments || 0), 0) / postCount;
    avgViews    = recentPosts.reduce((sum, p) => sum + (p.views    || 0), 0) / postCount;
  }
  return {
    platform:             'SoundCloud',
    username:             user.username || user.permalink || '',
    artist_id:            user.id != null ? String(user.id) : '',
    followers:            user.followers_count,
    followers_source:     user.followers_count == null ? 'unknown' : 'exact',
    following:            user.followings_count,
    total_posts:          user.track_count,
    avg_likes_recent:     avgLikes,
    avg_comments_recent:  avgComments,
    avg_views_recent:     avgViews,
    recent_posts_sampled: postCount,
    ...(user.avatar_url ? { avatar: user.avatar_url } : {}),
    profile_url:          user.permalink_url || profileUrl || '',
    recent_posts:         recentPosts,
  };
}

// ── Official-API scrape path ───────────────────────────────────────────────────
// Uses electron/soundcloud/client.js (process-global token-cache, secret-store
// credentials). No hydration, no unofficial client_id, no browser UA.
async function _scrapeViaApi(config) {
  const client = _loadClient();
  const platformCfg = (config && config.platform) || {};
  const userId =
    typeof platformCfg.artist_id === 'string' ? platformCfg.artist_id.trim() : '';

  if (!userId) {
    throw new Error('SOUNDCLOUD_NOT_CONFIGURED — artist_id is required for the official API path');
  }

  const maxPosts =
    Number.isFinite(config.maxPosts) && config.maxPosts > 0
      ? Math.min(config.maxPosts, HARD_TRACK_CAP)
      : 20;

  logger.info(`SoundCloud(api): fetching user ${userId}`);

  const userResult = await client.getUser(userId);
  if (userResult && userResult.error) {
    if (userResult.error === 'sc_auth_required') {
      throw new Error('SOUNDCLOUD_AUTH_REQUIRED — reconnect in Settings');
    }
    if (userResult.error === 'sc_not_configured') {
      throw new Error('SOUNDCLOUD_NOT_CONFIGURED — add credentials in Settings');
    }
    throw new Error(`SOUNDCLOUD_ERROR — ${userResult.error}`);
  }

  const tracksResult = await client.getUserTracks(userId, maxPosts);
  if (tracksResult && tracksResult.error) {
    if (tracksResult.error === 'sc_auth_required') {
      throw new Error('SOUNDCLOUD_AUTH_REQUIRED — reconnect in Settings');
    }
    if (tracksResult.error === 'sc_not_configured') {
      throw new Error('SOUNDCLOUD_NOT_CONFIGURED — add credentials in Settings');
    }
    throw new Error(`SOUNDCLOUD_ERROR — ${tracksResult.error}`);
  }

  const recentPosts = Array.isArray(tracksResult) ? tracksResult : [];
  return _buildEnvelope(userResult, recentPosts, userResult.permalink_url || '');
}

// ── Legacy scrape path (ALLOW_LEGACY_COLLECTION=1 only) ───────────────────────
/**
 * Scrape a SoundCloud profile: follower/track audience + per-track plays.
 *
 * FALLBACK RULE:
 *   1. If the official API client is configured → use the API path (production).
 *   2. Else if isLegacyCollectionAllowed() → use the legacy unofficial path below.
 *   3. Else → throw SOUNDCLOUD_NOT_CONFIGURED.
 *
 * tos-guard truth (3.6 internal posture, electron/tos-guard.js): SoundCloud is
 * NOT in BLOCKED_PLATFORMS. Only `twitter` is permanently DROPPED; fb/ig/
 * tiktok/soundcloud all reach production collection, gated solely by
 * isLegacyCollectionAllowed() (off by default, opt in with SA_ENABLE_SCRAPERS=1; SANCTIONED_PLATFORMS —
 * youtube/twitch/bluesky/spotify — are the official-API-only tier, which
 * SoundCloud is not part of). This function IS reached in production whenever
 * the official client isn't configured.
 *
 * @param {object} config - scraper-runner config.
 *   config.platform.username|url|profile_url : profile URL or bare slug (legacy).
 *   config.platform.artist_id                : numeric SoundCloud user id (api).
 *   config.maxPosts : cap on tracks returned (default 20, hard-capped at 100).
 *   config.signal   : AbortSignal (honored — aborts the underlying fetch).
 *   config.onProgress, config.fetchImpl (tests) : optional.
 * @returns {Promise<object>} shared scraper-result shape
 */
async function scrape(config = {}) {
  // Official-API path: if the client module is configured, use it.
  try {
    const client = _loadClient();
    if (client.isConfigured()) {
      return await _scrapeViaApi(config);
    }
  } catch (loadErr) {
    // If the client module itself cannot load (e.g. in a minimal test env where
    // electron is not available and no injection exists), fall through gracefully.
    if (loadErr && loadErr.code === 'MODULE_NOT_FOUND') {
      // client module missing — fall through to legacy path
    } else if (loadErr && (loadErr.message || '').includes('SOUNDCLOUD_')) {
      // A properly-typed error from the API path — re-throw it.
      throw loadErr;
    }
    // Any other error during client.isConfigured() = fall through gracefully.
  }

  // Legacy path: only allowed when ALLOW_LEGACY_COLLECTION=1.
  const tosGuard = _loadTosGuard();
  if (!tosGuard.isLegacyCollectionAllowed()) {
    throw new Error('SOUNDCLOUD_NOT_CONFIGURED — add credentials in Settings');
  }

  // ── Legacy implementation (unchanged) ──────────────────────────────────────
  const platform = (config && config.platform) || {};
  const raw =
    (typeof platform.username === 'string' && platform.username.trim()) ||
    (typeof platform.url === 'string' && platform.url.trim()) ||
    (typeof platform.profile_url === 'string' && platform.profile_url.trim()) ||
    '';

  const ref = resolveProfileRef(raw);
  if (!ref) {
    throw new Error(
      `SoundCloud handle not configured (got display name '${raw}'); set the profile URL/slug`
    );
  }

  const opts = { signal: config.signal, fetchImpl: config.fetchImpl };
  const onProgress = typeof config.onProgress === 'function' ? config.onProgress : () => {};

  logger.info(`SoundCloud: fetching public data for ${ref.slug}`);

  // 1. Profile HTML → hydration → user.
  onProgress({ phase: 'profile' });
  const profileRes = await _fetch(ref.url, {}, opts);
  if (profileRes.status === 404) {
    throw new Error(`SoundCloud profile not found: ${ref.slug}`);
  }
  if (!profileRes.ok) {
    throw new Error(`SoundCloud profile returned HTTP ${profileRes.status}`);
  }
  const html = await profileRes.text();
  const hydration = extractHydration(html);
  const user = parseHydrationUser(hydration);
  if (!user) {
    // Hydration present but no user item == 404-style "profile not found".
    throw new Error(`SoundCloud profile not found: ${ref.slug}`);
  }

  // 2. client_id (cached in-process; re-extract once on api-v2 auth failure).
  onProgress({ phase: 'client_id' });
  if (!_cachedClientId) {
    _cachedClientId = await fetchClientId(html, opts);
  }

  // 3. Per-track plays.
  onProgress({ phase: 'tracks' });
  const maxPosts =
    Number.isFinite(config.maxPosts) && config.maxPosts > 0
      ? Math.min(config.maxPosts, HARD_TRACK_CAP)
      : 20;

  let recentPosts;
  try {
    recentPosts = await fetchUserTracks(user.id, _cachedClientId, maxPosts, opts);
  } catch (err) {
    if (err && err.authError) {
      // client_id rotated — re-extract once and retry.
      _cachedClientId = await fetchClientId(html, opts);
      recentPosts = await fetchUserTracks(user.id, _cachedClientId, maxPosts, opts);
    } else {
      throw err;
    }
  }

  // Legacy path uses the shared envelope builder for byte-identical output.
  return _buildEnvelope(user, recentPosts, user.permalink_url || ref.url);
}

module.exports = {
  scrape,
  // Exposed for tests + the discography ingest.
  resolveProfileRef,
  extractHydration,
  parseHydrationUser,
  extractAssetBundleUrls,
  extractClientIdFromBundle,
  mapTrackToPost,
  // Test-only: reset the in-process client_id cache between cases.
  _resetClientIdCache() { _cachedClientId = null; },
};
