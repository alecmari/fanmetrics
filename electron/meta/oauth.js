'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// Meta (Facebook + Instagram) OAuth — MAIN process (Phase A + Phase B)
// Build plan: docs/handoffs/FACEBOOK-GRAPH-OAUTH-BUILD.md §4 Phase A/B.
//
// Runs the documented, durable Facebook Login flow: SYSTEM browser + 127.0.0.1
// loopback + PKCE + 32-byte constant-time state (reusing the hardened
// connectors/loopback-oauth.js helper — NOT an embedded BrowserWindow, which
// Meta actively blocks via `disallowed_useragent`).
//
// The future IPC handler (Phase C) calls this clean module API:
//   startFlow({platform, accountId})   → {flowId} | {error}
//   getPages({flowId})                 → {pages:[{pageId,name,hasIg,igUsername}]} | {error}
//   buildEntry({flowId, pageId})       → secret-store entry object | {error}
//   cancelFlow({flowId})               → {ok:true}
//
// SECRET DISCIPLINE:
//   • App secret (appId/appSecret) is read from the encrypted secret-store
//     `meta.client` slot via getNamespace('meta') — NEVER embedded in source.
//   • Raw user/page access tokens live ONLY in an in-memory flow record keyed by
//     flowId. They never cross IPC. getPages returns a token-FREE page list built
//     field-by-field (explicit allowlist projection, never delete-from-passthrough).
//   • buildEntry returns an entry whose token leaf names all match
//     secret-store.SECRET_LEAF_RE so they auto-redact under redactSecrets().
//
// CSRF / declines:
//   • Absent OR mismatched `state` → hard abort `meta_oauth_state_mismatch`,
//     never an exchange (enforced inside the loopback helper; surfaced here).
//   • error=access_denied → `meta_oauth_declined`.
//
// Everything injectable for unit tests: fetchImpl, runLoopbackFlowImpl,
// openBrowser, secretStore, now. No live Meta call is made by tests.
// ─────────────────────────────────────────────────────────────────────────────

const crypto = require('crypto');

const { _fetchWithTimeout } = require('../connectors/fetch');
const { runLoopbackFlow } = require('../connectors/loopback-oauth');
const { GRAPH_VERSION } = require('./client');

// OAuth scope set (Standard Access, auto-granted to app role-holders/Testers in
// Development Mode — no App Review / Business Verification). Build-plan §2.5.
const OAUTH_SCOPE =
  'pages_show_list,pages_read_engagement,read_insights,instagram_basic,instagram_manage_insights';

// Facebook Login dialog + token endpoints, pinned to the SAME Graph version as
// the client's GRAPH_BASE (imported, never hardcoded divergent — Phase A).
const FB_AUTHORIZE_URL = `https://www.facebook.com/${GRAPH_VERSION}/dialog/oauth`;
const FB_TOKEN_URL = `https://graph.facebook.com/${GRAPH_VERSION}/oauth/access_token`;
const FB_GRAPH_BASE = `https://graph.facebook.com/${GRAPH_VERSION}`;

const VALID_PLATFORMS = new Set(['facebook', 'instagram']);

// Long-lived user token lifetime fallback when Meta omits `expires_in`
// (~60 days). Used only for the amber "reconnect soon" surface, never to block
// the never-expiring Page token.
const DEFAULT_USER_TOKEN_TTL_MS = 60 * 24 * 60 * 60 * 1000;

// "Expiring soon" window for the amber reconnect surface (B6).
const USER_TOKEN_EXPIRY_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

// ─────────────────────────────────────────────────────────────────────────────
// createMetaOauth — factory (DI for tests). The module-level exports wrap a
// default instance that lazily binds the real electron shell + secret store.
// ─────────────────────────────────────────────────────────────────────────────
function createMetaOauth(deps = {}) {
  const fetchImpl =
    typeof deps.fetchImpl === 'function' ? deps.fetchImpl : _fetchWithTimeout;
  const runLoopbackFlowImpl =
    typeof deps.runLoopbackFlowImpl === 'function'
      ? deps.runLoopbackFlowImpl
      : runLoopbackFlow;
  const now = typeof deps.now === 'function' ? deps.now : () => Date.now();

  // Lazily resolve the secret store (so requiring this module in node:test
  // without electron never throws). A test injects deps.secretStore.
  function _store() {
    if (deps.secretStore) return deps.secretStore;
    // eslint-disable-next-line global-require
    const { createSecretStore } = require('../store/secret-store');
    return createSecretStore();
  }

  // The system-browser opener. Injected in tests; defaults to shell.openExternal
  // in production (resolved lazily so tests never require electron).
  function _openBrowser(url) {
    if (typeof deps.openBrowser === 'function') return deps.openBrowser(url);
    // eslint-disable-next-line global-require
    const { shell } = require('electron');
    return shell.openExternal(url);
  }

  // In-memory flow records, keyed by flowId. Each holds the raw tokens + page
  // nodes for the lifetime of the flow ONLY. cancelFlow / buildEntry-after-save
  // zero these out so no token lingers in memory.
  const _flows = new Map();

  /**
   * Read appId + appSecret from the encrypted secret-store `meta.client` slot.
   * Mirrors youtube/analytics-client.js `_readClient` (google.client). Never
   * throws — a missing store/slot yields {}.
   * @returns {{ appId?: string, appSecret?: string }}
   */
  function _readClientCreds() {
    try {
      const ns = _store().getNamespace('meta') || {};
      const client = ns.client && typeof ns.client === 'object' ? ns.client : {};
      // Accept both {clientId,clientSecret} (setClient convention) and
      // {appId,appSecret} (Meta's own naming) so either provisioning path works.
      const appId =
        typeof client.clientId === 'string'
          ? client.clientId
          : typeof client.appId === 'string'
            ? client.appId
            : undefined;
      const appSecret =
        typeof client.clientSecret === 'string'
          ? client.clientSecret
          : typeof client.appSecret === 'string'
            ? client.appSecret
            : undefined;
      return { appId, appSecret };
    } catch (_) {
      return {};
    }
  }

  // ── startFlow ──────────────────────────────────────────────────────────────
  /**
   * Open the Facebook Login dialog in the system browser and begin the loopback
   * authorization-code + PKCE flow. Returns a flowId the renderer carries into
   * getPages/buildEntry/cancelFlow. The loopback promise (which resolves only
   * once the user completes consent and the 127.0.0.1 callback fires) is stashed
   * on the flow record and awaited inside getPages.
   *
   * B5 pre-flight: secretStore.isAvailable() is checked FIRST; if encryption is
   * unavailable we abort with typed `meta_secrets_unavailable` before opening any
   * dialog, so the user is never sent through a flow that cannot be saved.
   *
   * @param {{ platform: 'facebook'|'instagram', accountId: string }} args
   * @returns {Promise<{ flowId: string }|{ error: string }>}
   */
  async function startFlow(args = {}) {
    const platform = args.platform;
    const accountId = args.accountId;
    if (!VALID_PLATFORMS.has(platform)) {
      return { error: 'meta_oauth_bad_platform' };
    }
    if (!accountId || typeof accountId !== 'string') {
      return { error: 'meta_oauth_bad_account' };
    }

    // B5 — refuse the dance up front if the store can't persist the result.
    let store;
    try {
      store = _store();
    } catch (_) {
      return { error: 'meta_secrets_unavailable' };
    }
    if (typeof store.isAvailable === 'function' && !store.isAvailable()) {
      return { error: 'meta_secrets_unavailable' };
    }

    const { appId, appSecret } = _readClientCreds();
    if (!appId || !appSecret) {
      return { error: 'meta_oauth_no_client' };
    }

    const flowId = _newFlowId();

    // CK-1 FIX 3: an AbortController per flow lets cancelFlow close the
    // loopback server immediately instead of leaving it listening — the
    // controller (not just the flow record) is what the server is actually
    // watching, so zeroing the flow record alone can't reach it.
    const abortController = new AbortController();

    // Kick off the hardened loopback flow. It opens the system browser, binds
    // 127.0.0.1, captures ?code&state (constant-time), and resolves to
    // { tokens: { access_token: <short-lived user token> } } or { error }.
    const loopbackPromise = runLoopbackFlowImpl({
      errorPrefix: 'meta_oauth',
      authorizeUrl: FB_AUTHORIZE_URL,
      tokenUrl: FB_TOKEN_URL,
      clientId: appId,
      clientSecret: appSecret,
      scope: OAUTH_SCOPE,
      openBrowser: (url) => _openBrowser(url),
      fetchImpl,
      abortSignal: abortController.signal,
    });

    _flows.set(flowId, {
      platform,
      accountId,
      appId,
      appSecret,
      loopbackPromise,
      abortController,
      // Populated by getPages:
      userAccessToken: null,
      userTokenIssuedAt: null,
      userTokenExpiresAt: null,
      pageNodes: null, // raw /me/accounts nodes incl. per-Page access_token (token-bearing)
      createdAt: now(),
    });

    return { flowId };
  }

  // ── getPages ─────────────────────────────────────────────────────────────
  /**
   * Await the loopback callback, run short→long user-token exchange, then
   * GET /me/accounts, and return a TOKEN-FREE page list.
   *
   *   pages: [{ pageId, name, hasIg, igUsername }]   ← explicit allowlist
   *
   * The raw long-lived user token and per-Page access tokens stay ONLY in the
   * in-memory flow record (consumed later by buildEntry). They never appear in
   * the returned list.
   *
   * @param {{ flowId: string }} args
   * @returns {Promise<{ pages: Array }|{ error: string }>}
   */
  async function getPages(args = {}) {
    const flowId = args && args.flowId;
    const flow = _flows.get(flowId);
    if (!flow) return { error: 'meta_oauth_unknown_flow' };

    // 1) Await the loopback callback → short-lived user token (or typed error).
    let loopback;
    try {
      loopback = await flow.loopbackPromise;
    } catch (_) {
      return { error: 'meta_oauth_failed' };
    }
    if (!loopback || loopback.error) {
      // Map the helper's typed errors to the documented public codes.
      return { error: _mapLoopbackError(loopback && loopback.error) };
    }
    const shortToken =
      loopback.tokens && typeof loopback.tokens.access_token === 'string'
        ? loopback.tokens.access_token
        : null;
    if (!shortToken) return { error: 'meta_oauth_failed' };

    // 2) short → long-lived user token (fb_exchange_token; needs the app secret).
    const exchangeUrl = _buildLongTokenExchangeUrl({
      appId: flow.appId,
      appSecret: flow.appSecret,
      shortToken,
    });
    const exchange = await fetchImpl(exchangeUrl, { method: 'GET' });
    if (!exchange || exchange.error || !exchange.ok || !exchange.json) {
      return { error: 'meta_oauth_exchange_failed' };
    }
    const longToken =
      typeof exchange.json.access_token === 'string' ? exchange.json.access_token : null;
    if (!longToken) return { error: 'meta_oauth_exchange_failed' };

    const issuedAt = now();
    const expiresInMs =
      typeof exchange.json.expires_in === 'number' && exchange.json.expires_in > 0
        ? exchange.json.expires_in * 1000
        : DEFAULT_USER_TOKEN_TTL_MS;

    // 3) GET /me/accounts → per-Page entries (each carries a non-expiring Page
    //    token derived from the long-lived user token).
    const accountsUrl = _buildMeAccountsUrl(longToken);
    const accountsRes = await fetchImpl(accountsUrl, { method: 'GET' });
    if (!accountsRes || accountsRes.error || !accountsRes.ok || !accountsRes.json) {
      return { error: 'meta_oauth_pages_failed' };
    }
    const rawNodes = Array.isArray(accountsRes.json.data) ? accountsRes.json.data : [];

    // Stash the token-bearing material in the in-memory flow record ONLY.
    flow.userAccessToken = longToken;
    flow.userTokenIssuedAt = issuedAt;
    flow.userTokenExpiresAt = issuedAt + expiresInMs;
    flow.pageNodes = rawNodes;

    // TOKEN-FREE projection — build each field explicitly. NEVER spread/passthrough
    // and NEVER `delete access_token` (future fields could also carry tokens).
    const pages = rawNodes.map((node) => _projectPage(node));

    return { pages };
  }

  // ── buildEntry ─────────────────────────────────────────────────────────────
  /**
   * Build the secret-store entry object for the chosen Page. Derives the
   * non-expiring Page token from the in-memory flow record. Does NOT persist —
   * the Phase C handler calls setEntry('meta', assetId, entry) and stamps the
   * account record. assetId namespacing (personaId:pageId) is Phase E and is the
   * caller's concern; this returns a plain entry keyed by the chosen pageId.
   *
   * Returns { error } when the flow/pageId is unknown or getPages has not run.
   *
   * @param {{ flowId: string, pageId: string }} args
   * @returns {{ ...entry }|{ error: string }}
   */
  function buildEntry(args = {}) {
    const flowId = args && args.flowId;
    const pageId = args && args.pageId;
    const flow = _flows.get(flowId);
    if (!flow) return { error: 'meta_oauth_unknown_flow' };
    if (!flow.pageNodes || !flow.userAccessToken) {
      return { error: 'meta_oauth_pages_not_loaded' };
    }
    const node = flow.pageNodes.find((n) => n && String(n.id) === String(pageId));
    if (!node) return { error: 'meta_oauth_unknown_page' };

    const pageAccessToken =
      typeof node.access_token === 'string' && node.access_token ? node.access_token : null;
    if (!pageAccessToken) return { error: 'meta_oauth_no_page_token' };

    const ig = node.instagram_business_account || null;
    const igUserId = ig && ig.id ? String(ig.id) : null;

    // B2 entry shape. Token leaves (pageAccessToken / userAccessToken) match
    // SECRET_LEAF_RE → auto-redact under redactSecrets(). All other leaves are
    // non-secret metadata preserved for status DTOs.
    return {
      source: 'oauth',
      pageAccessToken,
      userAccessToken: flow.userAccessToken,
      userTokenExpiresAt: flow.userTokenExpiresAt,
      userTokenIssuedAt: flow.userTokenIssuedAt,
      igUserId,
      // Non-secret metadata: the linked IG handle, used by the scraper-runner
      // api-identity resolver to disambiguate multiple IG assets on one artist
      // (e.g. instagram vs instagram_2) by matching the account's username.
      igUsername: ig && ig.username ? String(ig.username) : null,
      pageId: String(pageId),
      platform: flow.platform,
      grantedScopes: OAUTH_SCOPE.split(','),
      displayName: typeof node.name === 'string' ? node.name : '',
      connectedAt: now(),
    };
  }

  // ── cancelFlow ───────────────────────────────────────────────────────────
  /**
   * Abort the underlying loopback server (CK-1 FIX 3 — without this the
   * server kept listening on 127.0.0.1 until its own 5-minute timeout, even
   * though the flow record was already zeroed) and zero the in-memory flow
   * record so no token lingers. Idempotent — cancelling twice, or an unknown/
   * already-cancelled flowId, is always `{ ok: true }` and never throws.
   * @param {{ flowId: string }} args
   * @returns {{ ok: true }}
   */
  function cancelFlow(args = {}) {
    const flowId = args && args.flowId;
    const flow = _flows.get(flowId);
    if (flow) {
      if (flow.abortController) {
        try {
          flow.abortController.abort();
        } catch {
          /* ignore — AbortController.abort() is documented never to throw,
             but the outer channel handler already swallows cancel errors as
             a graceful no-op, so mirror that defensiveness here too. */
        }
      }
      _zeroFlow(flow);
      _flows.delete(flowId);
    }
    return { ok: true };
  }

  // ── Internal helpers ─────────────────────────────────────────────────────
  function _zeroFlow(flow) {
    flow.appSecret = null;
    flow.userAccessToken = null;
    if (Array.isArray(flow.pageNodes)) {
      for (const n of flow.pageNodes) {
        if (n && typeof n === 'object') n.access_token = null;
      }
    }
    flow.pageNodes = null;
    flow.loopbackPromise = null;
    flow.abortController = null;
  }

  return {
    startFlow,
    getPages,
    buildEntry,
    cancelFlow,
    // Exposed for test introspection / handler reuse.
    _readClientCreds,
    _buildLongTokenExchangeUrl,
    _buildMeAccountsUrl,
    _projectPage,
    _mapLoopbackError,
    OAUTH_SCOPE,
    FB_AUTHORIZE_URL,
    FB_TOKEN_URL,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Pure, stateless helpers (exported for unit assertions). Kept module-level so
// the factory and tests share ONE implementation.
// ─────────────────────────────────────────────────────────────────────────────

function _newFlowId() {
  return crypto.randomBytes(16).toString('hex');
}

/**
 * Build the short→long user-token exchange URL (GET fb_exchange_token).
 * @param {{ appId, appSecret, shortToken }} p
 * @returns {string}
 */
function _buildLongTokenExchangeUrl(p) {
  const u = new URL(FB_TOKEN_URL);
  u.searchParams.set('grant_type', 'fb_exchange_token');
  u.searchParams.set('client_id', p.appId);
  u.searchParams.set('client_secret', p.appSecret);
  u.searchParams.set('fb_exchange_token', p.shortToken);
  return u.toString();
}

/**
 * Build the GET /me/accounts URL with the Page→IG link fields.
 * @param {string} userAccessToken
 * @returns {string}
 */
function _buildMeAccountsUrl(userAccessToken) {
  const u = new URL(`${FB_GRAPH_BASE}/me/accounts`);
  u.searchParams.set(
    'fields',
    'id,name,access_token,instagram_business_account{id,username}'
  );
  u.searchParams.set('access_token', userAccessToken);
  return u.toString();
}

/**
 * Project ONE raw /me/accounts node into the token-free public shape via an
 * explicit allowlist. NEVER spreads the node or deletes a token field.
 * @param {object} node
 * @returns {{ pageId, name, hasIg, igUsername }}
 */
function _projectPage(node) {
  const n = node || {};
  const ig = n.instagram_business_account || null;
  return {
    pageId: n.id ? String(n.id) : '',
    name: typeof n.name === 'string' ? n.name : '',
    hasIg: !!ig,
    igUsername: ig && typeof ig.username === 'string' ? ig.username : null,
  };
}

/**
 * Map the loopback helper's typed errors (prefixed 'meta_oauth_…') to the
 * documented public codes. Declines and state mismatches get their dedicated
 * codes; everything else collapses to a generic failure.
 * @param {string|undefined} loopbackError
 * @returns {string}
 */
function _mapLoopbackError(loopbackError) {
  const e = String(loopbackError || '');
  if (e.endsWith('_oauth_denied')) return 'meta_oauth_declined';
  if (e.endsWith('_oauth_state_mismatch')) return 'meta_oauth_state_mismatch';
  return 'meta_oauth_failed';
}

// ─────────────────────────────────────────────────────────────────────────────
// B6 — token lifecycle helpers (pure where possible, unit-testable).
// ─────────────────────────────────────────────────────────────────────────────

/**
 * True when the long-lived USER token is within 7 days of expiry (drives the
 * amber "reconnect soon" surface). False when there is no expiry stamp (the
 * Page token is non-expiring, so absence is not "expiring").
 *
 * @param {{ userTokenExpiresAt?: number }} entry
 * @param {number} [nowMs=Date.now()]
 * @returns {boolean}
 */
function isUserTokenExpiringSoon(entry, nowMs) {
  const t = nowMs == null ? Date.now() : nowMs;
  if (!entry || typeof entry.userTokenExpiresAt !== 'number') return false;
  return entry.userTokenExpiresAt - t <= USER_TOKEN_EXPIRY_WINDOW_MS;
}

/**
 * Single-attempt SILENT refresh of the Page token from a still-valid user token.
 * Re-calls /me/accounts with the stored `userAccessToken`, re-derives the Page
 * token for `entry.pageId`, and returns a refreshed entry. NEVER persists — the
 * CALLER (the connections handler, single-owner under LOCK_SECRETS) persists via
 * setEntry + invalidate.
 *
 * On ANY code-190 (or a missing/invalid user token, or the Page disappearing
 * from /me/accounts) it returns { fallToDialog: true, error } — the caller must
 * fall through to the full dialog and NEVER retry silently (password change /
 * app removal / role loss revoke the user token too).
 *
 * @param {object} entry  the persisted secret-store entry (carries userAccessToken,pageId)
 * @param {{ fetchImpl?: Function, now?: Function }} [deps]
 * @returns {Promise<{ entry: object }|{ fallToDialog: true, error: string }>}
 */
async function silentRefreshPageToken(entry, deps = {}) {
  const fetchImpl =
    typeof deps.fetchImpl === 'function' ? deps.fetchImpl : _fetchWithTimeout;
  const now = typeof deps.now === 'function' ? deps.now : () => Date.now();

  if (!entry || typeof entry !== 'object') {
    return { fallToDialog: true, error: 'meta_oauth_no_entry' };
  }
  const userToken =
    typeof entry.userAccessToken === 'string' && entry.userAccessToken
      ? entry.userAccessToken
      : null;
  const pageId = entry.pageId ? String(entry.pageId) : null;
  if (!userToken || !pageId) {
    return { fallToDialog: true, error: 'meta_oauth_no_user_token' };
  }

  const accountsUrl = _buildMeAccountsUrl(userToken);
  const res = await fetchImpl(accountsUrl, { method: 'GET' });

  // Transport failure is NOT a revocation — surface a fall-through so the caller
  // can decide, but keep the typed transient code so it is distinguishable.
  if (!res || res.error) {
    return { fallToDialog: true, error: 'meta_oauth_refresh_failed' };
  }
  // Code-190 (or any Graph error) on the silent call → unconditional dialog
  // fall-through, single attempt, never retry silently.
  if (res.json && res.json.error) {
    const code = res.json.error.code;
    if (code === 190) return { fallToDialog: true, error: 'meta_token_invalid' };
    return { fallToDialog: true, error: 'meta_oauth_refresh_failed' };
  }
  if (!res.ok || !res.json) {
    return { fallToDialog: true, error: 'meta_oauth_refresh_failed' };
  }

  const nodes = Array.isArray(res.json.data) ? res.json.data : [];
  const node = nodes.find((n) => n && String(n.id) === pageId);
  if (!node || typeof node.access_token !== 'string' || !node.access_token) {
    // Page gone (role loss) → behave like a revocation: full dialog.
    return { fallToDialog: true, error: 'meta_token_invalid' };
  }

  const ig = node.instagram_business_account || null;
  const refreshed = {
    ...entry,
    pageAccessToken: node.access_token,
    igUserId: ig && ig.id ? String(ig.id) : (entry.igUserId || null),
    displayName: typeof node.name === 'string' ? node.name : entry.displayName,
    connectedAt: now(),
  };
  return { entry: refreshed };
}

// ─────────────────────────────────────────────────────────────────────────────
// Default singleton — lazily binds to real electron deps on first call.
// ─────────────────────────────────────────────────────────────────────────────
let _default = null;
function _defaultOauth() {
  if (!_default) _default = createMetaOauth();
  return _default;
}

module.exports = {
  createMetaOauth,
  // Thin delegators to the default (electron-backed) singleton.
  startFlow: (...a) => _defaultOauth().startFlow(...a),
  getPages: (...a) => _defaultOauth().getPages(...a),
  buildEntry: (...a) => _defaultOauth().buildEntry(...a),
  cancelFlow: (...a) => _defaultOauth().cancelFlow(...a),
  // Pure helpers + lifecycle (stateless; safe to call directly).
  isUserTokenExpiringSoon,
  silentRefreshPageToken,
  _buildLongTokenExchangeUrl,
  _buildMeAccountsUrl,
  _projectPage,
  _mapLoopbackError,
  // Constants for handler reuse / assertions.
  OAUTH_SCOPE,
  USER_TOKEN_EXPIRY_WINDOW_MS,
  GRAPH_VERSION,
};
