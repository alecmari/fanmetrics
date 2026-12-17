'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// Meta Graph API client — shared IG + FB (WU-B0e)
// TRACK-B §4.1 (Instagram) + §4.2 (Facebook) + §2.4 (transient vs revocation)
// ─────────────────────────────────────────────────────────────────────────────
//
// Authentication model (D3, DECISIONS.md):
//   System User tokens — never-expiring, stored in secret-store under the
//   'meta' namespace keyed by assetId. No per-artist OAuth loopback; no 60-day
//   refresh scheduler. One call to _readCredentials() per public function.
//
// Error taxonomy (TRACK-B §2.4 M6 / §8 shared criterion 10):
//   Authoritative revocation — Graph error code 190 → 'meta_token_invalid'
//     (maps to META_AUTH_REQUIRED in scraper layer; spawns reconnect task).
//   Transient backoff — Graph error codes 4, 17, 32 (rate / throttle) →
//     'meta_rate_limited'. HTTP 429 / 5xx / timeout → 'meta_transient'.
//     BOTH kept the cached credential; NO reconnect task on these paths.
//
// NEVER THROWS: every public export resolves to data OR { error: '<typed>' }.
// Credentials are re-read from the secret store on EVERY call (no restart after
// reconnect). Cache is keyed per FULL credential tuple (assetId + token hash)
// per TRACK-B §1.1 / S1.
//
// Pure mapping helpers (mapIgMedia, mapFbPost, mapComment) are exported so the
// B1/B2 scraper layers stay thin; they do NOT make network calls.
// ─────────────────────────────────────────────────────────────────────────────

const { _fetchWithTimeout, isTransient } = require('../connectors/fetch');
const { makeKey, getOrMint, invalidate: _tokenCacheInvalidate, invalidatePlatform } = require('../connectors/token-cache');
const { createSecretStore } = require('../store/secret-store');

// Single source of truth for the Graph API version. `oauth.js` imports
// GRAPH_VERSION so the dialog/exchange/insights URLs can never diverge from the
// client's GRAPH_BASE. Bump both together by editing this one constant.
const GRAPH_VERSION = 'v22.0';
const GRAPH_BASE = `https://graph.facebook.com/${GRAPH_VERSION}`;
const REQUEST_TIMEOUT_MS = 15_000;
const TOKEN_REFRESH_SKEW_MS = 60_000; // unused for System User (never-expiring) but kept for cache consistency

// Graph error codes that constitute authoritative revocation.
const REVOCATION_CODES = new Set([190]);
// Graph error codes that constitute transient / rate-limit conditions.
const TRANSIENT_GRAPH_CODES = new Set([4, 17, 32]);

// ─────────────────────────────────────────────────────────────────────────────
// createMetaClient — factory (for DI in tests). The module-level exports wrap
// a default instance that lazily reads real electron deps.
// ─────────────────────────────────────────────────────────────────────────────

function createMetaClient(deps) {
  // Allow injecting a fake secret-store for tests.
  const store = (deps && deps.store) ? deps.store : createSecretStore();

  // ── Credential read ────────────────────────────────────────────────────────
  /**
   * Read credentials for a specific Meta asset from the secret store.
   * Returns null when nothing is stored for the asset.
   *
   * @param {string} assetId  key under secret-store 'meta' namespace
   * @returns {{ systemUserToken: string, igUserId?: string, pageId?: string }|null}
   */
  function _readCredentials(assetId) {
    try {
      const entry = store.getEntry('meta', assetId);
      if (!entry) return null;
      // Dual-source resolve (B4): OAuth entries carry a non-expiring `pageAccessToken`;
      // legacy entries carry a never-expiring `systemUserToken`. Either resolves to the
      // SAME working shape so isConfigured/_getToken/graphGet stay byte-for-byte identical.
      // The field stays named `systemUserToken` downstream only to avoid touching every
      // call path — for OAuth entries it carries the Page token.
      const token =
        (typeof entry.pageAccessToken === 'string' && entry.pageAccessToken)
          ? entry.pageAccessToken
          : (typeof entry.systemUserToken === 'string' && entry.systemUserToken)
            ? entry.systemUserToken
            : null;
      if (!token) return null;
      return {
        systemUserToken: token,
        igUserId: entry.igUserId || null,
        pageId: entry.pageId || null,
      };
    } catch (_) {
      return null;
    }
  }

  // ── isConfigured ──────────────────────────────────────────────────────────
  /**
   * Returns true when a System User token is stored for the given assetId.
   * Does NOT make any network call.
   *
   * @param {string} assetId
   * @returns {boolean}
   */
  function isConfigured(assetId) {
    return Boolean(_readCredentials(assetId));
  }

  // ── Cache key ─────────────────────────────────────────────────────────────
  // For System User tokens (never-expiring), we still cache the resolved token
  // per assetId+token-hash so a reconnect/rotation invalidates on the next call.
  // Cache stores { accessToken: <the system user token>, expiresAt: Infinity }.
  function _cacheKey(assetId, token) {
    return makeKey('meta', [assetId, token]);
  }

  /**
   * Invalidate the in-memory cache for a specific assetId. Call this on
   * connections:disconnect (TRACK-B §1.1 / S1).
   *
   * @param {string} [assetId]  if omitted, drops ALL meta entries.
   */
  function invalidate(assetId) {
    if (!assetId) {
      invalidatePlatform('meta');
      return;
    }
    // We don't have the exact token hash here, so drop all meta entries —
    // this is correct because assetId rotation is a disconnect event.
    invalidatePlatform('meta');
  }

  // ── Token resolution ──────────────────────────────────────────────────────
  // System User tokens don't expire, but we still run through the cache pattern
  // so that a credential change (rotation) invalidates automatically.
  /**
   * Resolve the access token for a given assetId.
   * Returns { accessToken, assetId } or { error: '<code>' }.
   *
   * @param {string} assetId
   * @returns {Promise<{accessToken:string,assetId:string}|{error:string}>}
   */
  async function _getToken(assetId) {
    if (!assetId || typeof assetId !== 'string') {
      return { error: 'meta_invalid_asset' };
    }
    const creds = _readCredentials(assetId);
    if (!creds) {
      return { error: 'meta_not_configured' };
    }
    const { systemUserToken } = creds;
    const key = _cacheKey(assetId, systemUserToken);
    // For System User tokens there is no real "mint" — we simply cache the token
    // with a far-future expiry. The skew is passed as 0 so the cache is always
    // valid (never-expiring token). If the token stored in the secret-store ever
    // changes, makeKey produces a DIFFERENT key, so the stale entry is bypassed.
    const result = await getOrMint(
      key,
      async () => ({
        accessToken: systemUserToken,
        expiresAt: Number.MAX_SAFE_INTEGER,
      }),
      0 // no skew — never expires
    );
    if (result && result.error) return { error: result.error };
    return { accessToken: result.accessToken, assetId };
  }

  // ── Graph API helpers ─────────────────────────────────────────────────────
  /**
   * Classify a Graph API JSON error into a typed code.
   * Returns null when the response is not an error.
   *
   * @param {{ error?: { code?: number, type?: string, message?: string } }|null} json
   * @returns {string|null}  typed error code, or null if not an error
   */
  function _classifyGraphError(json) {
    if (!json || typeof json !== 'object' || !json.error) return null;
    const code = json.error.code;
    if (typeof code === 'number') {
      if (REVOCATION_CODES.has(code)) return 'meta_token_invalid';
      if (TRANSIENT_GRAPH_CODES.has(code)) return 'meta_rate_limited';
    }
    // Unknown Graph error — treat as transient to avoid spurious reconnect tasks.
    return 'meta_transient';
  }

  /**
   * Authenticated Graph GET. Returns the parsed JSON body on success or a typed
   * error shape. Never throws.
   *
   * @param {string} assetId
   * @param {string} path  Graph path, e.g. '/me' or '/123456789'
   * @param {Record<string,string>} [params]
   * @returns {Promise<object|{error:string}>}
   */
  async function graphGet(assetId, path, params = {}) {
    const tok = await _getToken(assetId);
    if (tok.error) return { error: tok.error };

    const url = new URL(GRAPH_BASE + path);
    url.searchParams.set('access_token', tok.accessToken);
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
    }

    const res = await _fetchWithTimeout(url.toString(), {
      method: 'GET',
      timeoutMs: REQUEST_TIMEOUT_MS,
    });

    if (res.error === 'timeout') return { error: 'meta_transient' };
    if (res.error === 'network') return { error: 'meta_transient' };

    const graphErr = _classifyGraphError(res.json);
    if (graphErr) {
      // On authoritative revocation, bust the cache so the next call re-reads
      // from secret-store (where the token may be updated by the user).
      if (graphErr === 'meta_token_invalid') {
        invalidatePlatform('meta');
      }
      return { error: graphErr };
    }

    if (!res.ok) {
      return { error: isTransient(res.status) ? 'meta_transient' : 'meta_request_failed' };
    }

    return res.json || {};
  }

  /**
   * Authenticated Graph POST to a batch or insights endpoint. Never throws.
   *
   * @param {string} assetId
   * @param {string} path
   * @param {Record<string,string>} [params]
   * @returns {Promise<object|{error:string}>}
   */
  async function graphGetPaged(assetId, path, params = {}) {
    return graphGet(assetId, path, params);
  }

  // ── IG-specific helpers ───────────────────────────────────────────────────

  /**
   * Fetch IG user profile fields (followers_count, follows_count, media_count,
   * profile_picture_url, username).
   *
   * @param {string} assetId
   * @param {string} igUserId
   * @returns {Promise<{followers_count,follows_count,media_count,profile_picture_url?,username?}|{error:string}>}
   */
  async function getIgUser(assetId, igUserId) {
    if (!igUserId) return { error: 'meta_missing_ig_user_id' };
    return graphGet(assetId, `/${igUserId}`, {
      fields: 'followers_count,follows_count,media_count,profile_picture_url,username',
    });
  }

  /**
   * Fetch IG media list for a user.
   *
   * @param {string} assetId
   * @param {string} igUserId
   * @param {number} [limit=25]
   * @returns {Promise<{data:Array,paging?:{cursors?,next?}}|{error:string}>}
   */
  async function getIgMedia(assetId, igUserId, limit = 25) {
    if (!igUserId) return { error: 'meta_missing_ig_user_id' };
    return graphGet(assetId, `/${igUserId}/media`, {
      fields:
        'id,caption,media_type,media_product_type,permalink,timestamp,like_count,comments_count,thumbnail_url,media_url',
      limit: String(limit),
    });
  }

  /**
   * Fetch insights for a single IG media object (views metric).
   * May return a Graph error when insights are unavailable for images/static.
   *
   * @param {string} assetId
   * @param {string} mediaId
   * @returns {Promise<{data:Array}|{error:string}>}
   */
  async function getIgMediaInsights(assetId, mediaId) {
    if (!mediaId) return { error: 'meta_missing_media_id' };
    return graphGet(assetId, `/${mediaId}/insights`, { metric: 'views' });
  }

  /**
   * Fetch top comments for a single IG media object.
   *
   * @param {string} assetId
   * @param {string} mediaId
   * @param {number} [limit=5]
   * @returns {Promise<{data:Array}|{error:string}>}
   */
  async function getIgComments(assetId, mediaId, limit = 5) {
    if (!mediaId) return { error: 'meta_missing_media_id' };
    return graphGet(assetId, `/${mediaId}/comments`, {
      limit: String(limit),
      order: 'ranked',
      fields: 'id,message,username,like_count,timestamp',
    });
  }

  /**
   * Fetch follower demographics + geo for an IG user (NEW, optional — §4.1).
   * Uses the v22 `follower_demographics` insight with the `metric_type=total_value`
   * breakdown form (age / gender / country / city). Suppressed by Meta for
   * accounts under 100 followers → the Graph API returns an error or an empty
   * `total_value`; both resolve to a typed/empty shape, never throw.
   *
   * @param {string} assetId
   * @param {string} igUserId
   * @param {string} [breakdown='age,gender']  comma list: age|gender|country|city
   * @returns {Promise<{data:Array}|{error:string}>}
   */
  async function getIgDemographics(assetId, igUserId, breakdown = 'age,gender') {
    if (!igUserId) return { error: 'meta_missing_ig_user_id' };
    return graphGet(assetId, `/${igUserId}/insights`, {
      metric: 'follower_demographics',
      period: 'lifetime',
      metric_type: 'total_value',
      breakdown,
    });
  }

  // ── FB-specific helpers ───────────────────────────────────────────────────

  /**
   * Fetch Facebook Page fields (id, followers_count, fan_count, name).
   *
   * `id` is listed EXPLICITLY as self-documentation (U3b, dossier §5.4 path C).
   * Meta's Graph API overview states that specifying `fields` "overrides the
   * defaults and returns only the fields you specify, and the ID of the object,
   * which is always returned" — so this changes NO response and costs nothing.
   * It is here so the next reader can see that the caller's use of the node id
   * as an identity capture rests on a field this call actually asks for,
   * instead of on an undocumented-looking implicit.
   *
   * @param {string} assetId
   * @param {string} pageId
   * @returns {Promise<{id?,followers_count?,fan_count?,name?}|{error:string}>}
   */
  async function getFbPage(assetId, pageId) {
    if (!pageId) return { error: 'meta_missing_page_id' };
    return graphGet(assetId, `/${pageId}`, {
      fields: 'id,followers_count,fan_count,name',
    });
  }

  /**
   * Fetch Facebook Page profile picture URL.
   * Calls GET /{pageId}/picture?redirect=false which returns JSON (not a redirect)
   * with shape { data: { url, width, height, is_silhouette } }.
   * Returns { url: string } on success, { url: null } for silhouette/missing,
   * or { error: string } on API failure.
   *
   * @param {string} assetId
   * @param {string} pageId
   * @returns {Promise<{url:string|null}|{error:string}>}
   */
  async function getFbPagePicture(assetId, pageId) {
    if (!pageId) return { error: 'meta_missing_page_id' };
    const res = await graphGet(assetId, `/${pageId}/picture`, {
      redirect: 'false',
      type: 'large',
    });
    if (res && res.error) return { error: res.error };
    // Successful response shape: { data: { url, width, height, is_silhouette } }
    const url =
      res && res.data && typeof res.data.url === 'string' && !res.data.is_silhouette
        ? res.data.url
        : null;
    return { url };
  }

  /**
   * Fetch Facebook Page posts.
   *
   * @param {string} assetId
   * @param {string} pageId
   * @param {number} [limit=25]
   * @returns {Promise<{data:Array,paging?:object}|{error:string}>}
   */
  async function getFbPosts(assetId, pageId, limit = 25) {
    if (!pageId) return { error: 'meta_missing_page_id' };
    return graphGet(assetId, `/${pageId}/posts`, {
      fields:
        'id,message,created_time,permalink_url,attachments,likes.summary(true),comments.summary(true),shares,full_picture',
      limit: String(limit),
    });
  }

  /**
   * Fetch insights for a single FB post (video views / impressions).
   *
   * @param {string} assetId
   * @param {string} postId
   * @returns {Promise<{data:Array}|{error:string}>}
   */
  async function getFbPostInsights(assetId, postId) {
    if (!postId) return { error: 'meta_missing_post_id' };
    return graphGet(assetId, `/${postId}/insights`, {
      metric: 'post_impressions,post_video_views',
    });
  }

  /**
   * Fetch top comments for a single FB post.
   *
   * @param {string} assetId
   * @param {string} postId
   * @param {number} [limit=5]
   * @returns {Promise<{data:Array}|{error:string}>}
   */
  async function getFbComments(assetId, postId, limit = 5) {
    if (!postId) return { error: 'meta_missing_post_id' };
    return graphGet(assetId, `/${postId}/comments`, {
      limit: String(limit),
      summary: 'true',
      order: 'ranked',
      fields: 'id,message,from,like_count,created_time,comment_count',
    });
  }

  // ── Pure mapping helpers (exported so scraper layers stay thin) ───────────

  /**
   * Map an IG Graph media node to a scraper-result Post object.
   * Handles reel/video/image type mapping (§4.1).
   * `views` defaults to 0 — caller populates from insights.
   *
   * @param {object} mediaNode  raw Graph media node
   * @returns {object}  Post-shaped object
   */
  function mapIgMedia(mediaNode) {
    const node = mediaNode || {};
    const productType = (node.media_product_type || '').toUpperCase();
    const mediaType = (node.media_type || '').toUpperCase();

    let type;
    if (productType === 'REELS') {
      type = 'reel';
    } else if (mediaType === 'VIDEO') {
      type = 'video';
    } else {
      type = 'image';
    }

    const caption = String(node.caption || '').slice(0, 200);
    const id = String(node.id || '');
    const permalink = node.permalink || '';
    const timestamp = node.timestamp || '';
    const dateIso = timestamp ? new Date(timestamp).toISOString() : '';
    const thumbnailUrl = node.thumbnail_url || node.media_url || '';

    return {
      id,
      caption,
      date: dateIso,
      type,
      likes: typeof node.like_count === 'number' ? node.like_count : 0,
      comments: typeof node.comments_count === 'number' ? node.comments_count : 0,
      views: 0, // populated from insights by caller
      shares: null, // HARD-004/HARD-018: IG exposes no per-post shares → null
      saves: null, // HARD-004/HARD-018: IG exposes no per-post saves → null
      url: permalink,
      cover: thumbnailUrl,
      top_comments: [],
    };
  }

  /**
   * Extract the `views` value from an IG insights response body.
   * Returns 0 when insights are absent/unavailable (images, etc.).
   *
   * @param {object|null} insightsBody  result of getIgMediaInsights
   * @returns {number}
   */
  function extractIgViews(insightsBody) {
    // HARD-003/HARD-018: absent/errored/empty insights → null, never a fabricated
    // 0 (an image post has no view count; claiming "0 views" is dishonest).
    if (!insightsBody || insightsBody.error || !Array.isArray(insightsBody.data)) return null;
    const entry = insightsBody.data.find((d) => d.name === 'views');
    if (!entry || !Array.isArray(entry.values) || !entry.values.length) return null;
    const val = entry.values[0];
    return typeof val === 'object' && val !== null
      ? (typeof val.value === 'number' ? val.value : null)
      : (typeof val === 'number' ? val : null);
  }

  /**
   * Map an IG `follower_demographics` insights response (total_value breakdown
   * form) into the canonical audience envelope shape used across the codebase
   * (matches sync-import demographicRows/geoRows §):
   *
   *   demographics: { age: { '18-24': <pct>, ... }, gender: { F: <pct>, ... } }
   *   geo:          { countries: [{ code, name, listeners }], cities: [{ name, region, listeners }] }
   *
   * Percentages are derived from the absolute follower breakdown values
   * (value ÷ total × 100, 1-decimal) so the shape matches other platforms whose
   * demographics are percentages. Raw counts are preserved as `listeners` on geo.
   *
   * Meta suppresses this metric for accounts under 100 followers — in that case
   * the response is an error or carries an empty `total_value`, and this returns
   * an EMPTY shape ({ demographics:{}, geo:{countries:[],cities:[]}, suppressed:true }).
   * NEVER throws.
   *
   * @param {object|null} body  result of getIgDemographics
   * @returns {{ demographics: object, geo: { countries: Array, cities: Array }, suppressed: boolean }}
   */
  function mapIgDemographics(body) {
    const EMPTY = () => ({
      demographics: {},
      geo: { countries: [], cities: [] },
      suppressed: true,
    });
    if (!body || body.error || !Array.isArray(body.data) || !body.data.length) {
      return EMPTY();
    }
    const entry = body.data.find((d) => d && d.name === 'follower_demographics');
    if (!entry) return EMPTY();

    // total_value form: { total_value: { breakdowns: [ { dimension_keys:[...], results:[ { dimension_values:[...], value } ] } ] } }
    const totalValue = entry.total_value;
    const breakdowns = totalValue && Array.isArray(totalValue.breakdowns) ? totalValue.breakdowns : null;
    if (!breakdowns || !breakdowns.length) return EMPTY();

    const demographics = {};
    const countries = [];
    const cities = [];

    const round1 = (n) => Math.round(n * 10) / 10;

    for (const bd of breakdowns) {
      const keys = Array.isArray(bd.dimension_keys) ? bd.dimension_keys.map((k) => String(k).toLowerCase()) : [];
      const results = Array.isArray(bd.results) ? bd.results : [];
      if (!keys.length || !results.length) continue;

      // Sum for percentage derivation (age/gender dimensions only).
      const total = results.reduce((s, r) => s + (typeof r.value === 'number' ? r.value : 0), 0);
      const dimKey = keys[0];

      if (dimKey === 'age' || dimKey === 'gender') {
        const bucketMap = {};
        for (const r of results) {
          const dv = Array.isArray(r.dimension_values) ? r.dimension_values : [];
          const bucket = dv.length ? String(dv[0]) : null;
          if (!bucket) continue;
          const v = typeof r.value === 'number' ? r.value : 0;
          bucketMap[bucket] = total > 0 ? round1((v / total) * 100) : 0;
        }
        if (Object.keys(bucketMap).length) demographics[dimKey] = bucketMap;
      } else if (dimKey === 'country') {
        for (const r of results) {
          const dv = Array.isArray(r.dimension_values) ? r.dimension_values : [];
          const code = dv.length ? String(dv[0]) : null;
          if (!code) continue;
          countries.push({
            code,
            name: code, // Graph returns ISO-3166 code; display name resolved downstream
            listeners: typeof r.value === 'number' ? r.value : null,
          });
        }
      } else if (dimKey === 'city') {
        for (const r of results) {
          const dv = Array.isArray(r.dimension_values) ? r.dimension_values : [];
          const name = dv.length ? String(dv[0]) : null;
          if (!name) continue;
          cities.push({
            code: null,
            name,
            region: null,
            listeners: typeof r.value === 'number' ? r.value : null,
          });
        }
      }
    }

    const suppressed =
      Object.keys(demographics).length === 0 && countries.length === 0 && cities.length === 0;

    return { demographics, geo: { countries, cities }, suppressed };
  }

  /**
   * Map a Facebook Graph post to a scraper-result Post object.
   * Handles video/post type mapping (§4.2).
   * `views` defaults to 0 — caller populates from post insights.
   *
   * @param {object} postNode  raw Graph post node
   * @returns {object}  Post-shaped object
   */
  function mapFbPost(postNode) {
    const node = postNode || {};
    const attachments = (node.attachments && Array.isArray(node.attachments.data) && node.attachments.data[0]) || null;
    const mediaType = attachments && attachments.media_type
      ? String(attachments.media_type).toLowerCase()
      : '';
    // HARD-027: infer post type. media_product_type REELS → reel; a video
    // attachment OR a /videos/ permalink → video; otherwise a plain post.
    const productType = String(node.media_product_type || '').toUpperCase();
    const permalinkForType = node.permalink_url || '';
    let type;
    if (productType === 'REELS') {
      type = 'reel';
    } else if (mediaType === 'video' || /\/videos\//.test(permalinkForType)) {
      type = 'video';
    } else {
      type = 'post';
    }

    const id = String(node.id || '');
    const caption = String(node.message || '').slice(0, 500);
    const createdTime = node.created_time || '';
    const dateIso = createdTime ? new Date(createdTime).toISOString() : '';
    const url = node.permalink_url || '';

    // Cover image: attachment media image src or full_picture fallback.
    const cover =
      (attachments && attachments.media && attachments.media.image && attachments.media.image.src)
        || node.full_picture
        || '';

    const likes =
      (node.likes && node.likes.summary && typeof node.likes.summary.total_count === 'number')
        ? node.likes.summary.total_count
        : 0;
    const comments =
      (node.comments && node.comments.summary && typeof node.comments.summary.total_count === 'number')
        ? node.comments.summary.total_count
        : 0;
    const shares =
      (node.shares && typeof node.shares.count === 'number')
        ? node.shares.count
        : 0;

    return {
      id,
      caption,
      date: dateIso,
      type,
      likes,
      comments,
      views: 0, // populated from insights by caller
      shares,
      saves: null, // HARD-009/HARD-018: FB has no saves concept → null, not a fabricated 0
      url,
      cover,
      top_comments: [],
    };
  }

  /**
   * Extract the views value from a FB post insights response.
   * Prefers post_video_views; falls back to post_impressions.
   *
   * Returns null — NOT 0 — when views are unavailable: a failed/errored call, a
   * missing insights scope, or a post that carries no view metric at all (e.g. a
   * photo/text post). A fabricated 0 here used to be blanket-nulled downstream by
   * PLATFORMS_NO_VIEWS; now that Facebook genuinely reports views, an honest null
   * lets the read models show "—" while a real measured value flows through.
   *
   * @param {object|null} insightsBody  result of getFbPostInsights
   * @returns {number|null}
   */
  function extractFbViews(insightsBody) {
    if (!insightsBody || insightsBody.error || !Array.isArray(insightsBody.data)) return null;
    const video = insightsBody.data.find((d) => d.name === 'post_video_views');
    if (video && Array.isArray(video.values) && video.values.length) {
      const v = video.values[0];
      const n = typeof v === 'object' && v !== null ? v.value : v;
      if (typeof n === 'number' && n > 0) return n;
    }
    const impr = insightsBody.data.find((d) => d.name === 'post_impressions');
    if (impr && Array.isArray(impr.values) && impr.values.length) {
      const v = impr.values[0];
      const n = typeof v === 'object' && v !== null ? v.value : v;
      if (typeof n === 'number') return n;
    }
    return null;
  }

  /**
   * Map a Graph comment node (IG or FB) to the standard comment shape.
   *
   * @param {object} commentNode
   * @param {'ig'|'fb'} platform
   * @returns {{ id, user, text, likes, date, replies }}
   */
  function mapComment(commentNode, platform) {
    const c = commentNode || {};
    const id = String(c.id || '');
    // IG uses 'username'; FB uses 'from.name' or 'from.username'
    const user = platform === 'ig'
      ? String(c.username || '')
      : (c.from ? String(c.from.name || c.from.username || '') : '');
    // IG uses 'text'; FB uses 'message'
    const rawText = platform === 'ig' ? (c.text || c.message || '') : (c.message || c.text || '');
    const text = String(rawText).slice(0, 500);
    const likes = typeof c.like_count === 'number' ? c.like_count : 0;
    const rawTimestamp = c.timestamp || c.created_time || '';
    const date = rawTimestamp ? new Date(rawTimestamp).toISOString() : '';
    const replies = typeof c.comment_count === 'number' ? c.comment_count : 0;
    return { id, user, text, likes, date, replies };
  }

  /**
   * Compute the arithmetic mean of an array of numbers.
   * Returns 0 for an empty array.
   *
   * @param {number[]} values
   * @returns {number}
   */
  function mean(values) {
    if (!Array.isArray(values) || values.length === 0) return 0;
    const nums = values.filter((v) => typeof v === 'number' && Number.isFinite(v));
    if (nums.length === 0) return 0;
    return nums.reduce((s, v) => s + v, 0) / nums.length;
  }

  return {
    // Core
    isConfigured,
    invalidate,
    graphGet,
    graphGetPaged,
    // IG helpers
    getIgUser,
    getIgMedia,
    getIgMediaInsights,
    getIgComments,
    getIgDemographics,
    // FB helpers
    getFbPage,
    getFbPagePicture,
    getFbPosts,
    getFbPostInsights,
    getFbComments,
    // Pure mapping helpers (exported for scraper layers)
    mapIgMedia,
    extractIgViews,
    mapIgDemographics,
    mapFbPost,
    extractFbViews,
    mapComment,
    mean,
    // Expose for test introspection
    _readCredentials,
    _classifyGraphError,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Default singleton — lazily binds to real electron deps on first call.
// ─────────────────────────────────────────────────────────────────────────────
let _default = null;
function _defaultClient() {
  if (!_default) _default = createMetaClient();
  return _default;
}

module.exports = {
  createMetaClient,
  // Graph version constants — the single source of truth for the API version,
  // imported by oauth.js so dialog/exchange URLs never diverge from GRAPH_BASE.
  GRAPH_VERSION,
  GRAPH_BASE,
  // Thin delegators to the default (electron-backed) singleton.
  isConfigured: (...a) => _defaultClient().isConfigured(...a),
  invalidate: (...a) => _defaultClient().invalidate(...a),
  graphGet: (...a) => _defaultClient().graphGet(...a),
  graphGetPaged: (...a) => _defaultClient().graphGetPaged(...a),
  getIgUser: (...a) => _defaultClient().getIgUser(...a),
  getIgMedia: (...a) => _defaultClient().getIgMedia(...a),
  getIgMediaInsights: (...a) => _defaultClient().getIgMediaInsights(...a),
  getIgComments: (...a) => _defaultClient().getIgComments(...a),
  getIgDemographics: (...a) => _defaultClient().getIgDemographics(...a),
  getFbPage: (...a) => _defaultClient().getFbPage(...a),
  getFbPagePicture: (...a) => _defaultClient().getFbPagePicture(...a),
  getFbPosts: (...a) => _defaultClient().getFbPosts(...a),
  getFbPostInsights: (...a) => _defaultClient().getFbPostInsights(...a),
  getFbComments: (...a) => _defaultClient().getFbComments(...a),
  mapIgMedia: (...a) => _defaultClient().mapIgMedia(...a),
  extractIgViews: (...a) => _defaultClient().extractIgViews(...a),
  mapIgDemographics: (...a) => _defaultClient().mapIgDemographics(...a),
  mapFbPost: (...a) => _defaultClient().mapFbPost(...a),
  extractFbViews: (...a) => _defaultClient().extractFbViews(...a),
  mapComment: (...a) => _defaultClient().mapComment(...a),
  mean: (...a) => _defaultClient().mean(...a),
};
