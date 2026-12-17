'use strict';

// TRAILER SEAM — desktop-side collection.
// This module is part of the desktop collector "trailer": it is bolted on, not
// welded in, and is REMOVED WHOLESALE when server-side collection lands.
// Replaced by: Supabase Vault token custody + pg_cron refresh + server-side
// collectors, reached only through the versioned HTTP client.
// Rule: docs/alpha/INTERNAL-OPERATIONAL-PLAN.md (Trailer Contract, seam markers).

// ─────────────────────────────────────────────────────────────────────────────
// TikTok Login Kit OAuth — MAIN process (B7)
//
// Drives runLoopbackFlow (connectors/loopback-oauth.js) with TikTok's
// authorize + token endpoints. Single-step: the token response includes
// open_id, so no page-picker is needed.
//
// API (DI-testable, lazy electron import):
//   startFlow({accountId, [fixedPort]})  → {flowId} | {error}
//   completeFlow({flowId})              → {openId} | {error}
//   cancelFlow({flowId})               → {ok:true}
//
// SECRET DISCIPLINE:
//   • clientId/clientSecret read from secretStore `tiktok.client` ONLY.
//   • Tokens persist to secretStore namespace 'tiktok' keyed by open_id.
//   • In-memory flow records are zeroed on completeFlow / cancelFlow.
//   • Tokens never cross IPC — only the openId flows to the renderer.
//
// TikTok sandbox note:
//   TikTok sandbox apps may require a fixed registered redirect URI. Pass
//   fixedPort to pin the loopback server to a known port and register
//   http://127.0.0.1:<fixedPort>/callback in the app settings. (The Desktop
//   platform also accepts a wildcard port: http://127.0.0.1:*/callback.)
//
// PKCE encoding (2026-09-01):
//   TikTok's desktop Login Kit verifies `code_challenge = hex(SHA256(verifier))`
//   — NOT the RFC 7636 base64url form the shared loopback helper emits by
//   default (and which Meta/YouTube expect). With base64url the browser
//   authorization succeeds, then the token exchange fails in-band and the user
//   sees "sign-in didn't complete". TikTok is the only provider on the hex
//   path; the option is per-flow so no other connector changes.
// ─────────────────────────────────────────────────────────────────────────────

const crypto = require('crypto');

const { _fetchWithTimeout } = require('../connectors/fetch');
const { runLoopbackFlow } = require('../connectors/loopback-oauth');

const TT_AUTHORIZE_URL = 'https://www.tiktok.com/v2/auth/authorize/';
const TT_TOKEN_URL = 'https://open.tiktokapis.com/v2/oauth/token/';
// `user.info.stats` is REQUIRED: client.js requests follower_count /
// following_count / video_count from /v2/user/info/, and without this scope
// TikTok denies the field set. Existing connections were authorized before this
// was added and must re-authorize to pick it up — client.js classifies that
// denial as `tt_scope_required` so the UI can say so.
const TT_SCOPE = 'user.info.basic,user.info.stats,video.list';

// Compare granted scopes as a SET. TikTok does not promise an order and may
// return them space- or comma-separated, so string equality is not a valid
// check.
const TT_REQUIRED_SCOPES = Object.freeze(['user.info.basic', 'user.info.stats', 'video.list']);

// TikTok desktop Login Kit: code_challenge is the HEX digest, not base64url.
const TT_PKCE_CHALLENGE_ENCODING = 'hex';

function parseScopes(scopeStr) {
  return String(scopeStr || '').split(/[,\s]+/).filter(Boolean);
}

function missingRequiredScopes(granted) {
  const have = new Set(Array.isArray(granted) ? granted : parseScopes(granted));
  return TT_REQUIRED_SCOPES.filter((s) => !have.has(s));
}

function hasRequiredScopes(granted) {
  return missingRequiredScopes(granted).length === 0;
}

// Default refresh token TTL (TikTok grants ~365 days; used as fallback when
// expires_in fields are absent from the token response).
const TT_ACCESS_TOKEN_TTL_MS = 24 * 60 * 60 * 1000;        // 24 h
const TT_REFRESH_TOKEN_TTL_MS = 365 * 24 * 60 * 60 * 1000; // 365 d

// ─────────────────────────────────────────────────────────────────────────────
// createTiktokOauth — factory (DI for tests). Module-level exports wrap a
// default instance that lazily binds the real electron shell + secret store.
// ─────────────────────────────────────────────────────────────────────────────
function createTiktokOauth(deps = {}) {
  const fetchImpl =
    typeof deps.fetchImpl === 'function' ? deps.fetchImpl : _fetchWithTimeout;
  const runLoopbackFlowImpl =
    typeof deps.runLoopbackFlowImpl === 'function'
      ? deps.runLoopbackFlowImpl
      : runLoopbackFlow;
  const now = typeof deps.now === 'function' ? deps.now : () => Date.now();

  function _store() {
    if (deps.secretStore) return deps.secretStore;
    // eslint-disable-next-line global-require
    const { createSecretStore } = require('../store/secret-store');
    return createSecretStore();
  }

  function _openBrowser(url) {
    if (typeof deps.openBrowser === 'function') return deps.openBrowser(url);
    // eslint-disable-next-line global-require
    const { shell } = require('electron');
    return shell.openExternal(url);
  }

  // In-memory flow records keyed by flowId. Zeroed on completeFlow / cancelFlow.
  const _flows = new Map();

  /**
   * Read clientId + clientSecret from the encrypted secret-store `tiktok.client`
   * slot. Mirrors meta/oauth.js _readClientCreds. Never throws.
   * @returns {{ clientId?: string, clientSecret?: string }}
   */
  function _readClientCreds() {
    try {
      const ns = _store().getNamespace('tiktok') || {};
      const client = ns.client && typeof ns.client === 'object' ? ns.client : {};
      const clientId = typeof client.clientId === 'string' ? client.clientId : undefined;
      const clientSecret =
        typeof client.clientSecret === 'string' ? client.clientSecret : undefined;
      return { clientId, clientSecret };
    } catch (_) {
      return {};
    }
  }

  // ── startFlow ────────────────────────────────────────────────────────────
  /**
   * Begin the TikTok Login Kit loopback flow. Returns a flowId immediately;
   * the loopback promise runs in the background until the user completes
   * browser authorization. Call completeFlow({flowId}) to await + persist.
   *
   * @param {{ accountId: string, fixedPort?: number, platformKey?: string }} args
   *   platformKey (2026-09-01): the artist's platform row being connected —
   *   'tiktok' or a linked 'tiktok_<n>' persona. Persisted on the entry so
   *   api-identity can map each row to its own open_id.
   * @returns {Promise<{flowId:string}|{error:string}>}
   */
  async function startFlow(args = {}) {
    const accountId = args.accountId;
    if (!accountId || typeof accountId !== 'string') {
      return { error: 'tt_oauth_bad_account' };
    }
    const platformKey = (typeof args.platformKey === 'string' && /^tiktok(_\d+)?$/.test(args.platformKey))
      ? args.platformKey
      : null;

    let store;
    try {
      store = _store();
    } catch (_) {
      return { error: 'tt_secrets_unavailable' };
    }
    if (typeof store.isAvailable === 'function' && !store.isAvailable()) {
      return { error: 'tt_secrets_unavailable' };
    }

    const { clientId, clientSecret } = _readClientCreds();
    if (!clientId || !clientSecret) {
      return { error: 'tt_oauth_no_client' };
    }

    const flowId = _newFlowId();
    const fixedPort =
      typeof args.fixedPort === 'number' && args.fixedPort > 0
        ? args.fixedPort
        : undefined;

    const loopbackOpts = {
      errorPrefix: 'tt',
      authorizeUrl: TT_AUTHORIZE_URL,
      tokenUrl: TT_TOKEN_URL,
      clientId,
      clientSecret,
      scope: TT_SCOPE,
      callbackPath: '/callback',
      extraAuthParams: { client_key: clientId },
      extraTokenParams: { client_key: clientId, client_secret: clientSecret },
      // TikTok desktop verifies hex(SHA256(verifier)) — see header note.
      pkceChallengeEncoding: TT_PKCE_CHALLENGE_ENCODING,
      openBrowser: (url) => _openBrowser(url),
      fetchImpl,
    };
    if (fixedPort !== undefined) loopbackOpts.port = fixedPort;

    // CK-1 FIX 3: an AbortController per flow lets cancelFlow close the
    // loopback server immediately instead of leaving it listening — mirrors
    // the same fix in meta/oauth.js. Zeroing/deleting the flow record alone
    // does not reach the server (it lives in runLoopbackFlow's own closure).
    const abortController = new AbortController();
    loopbackOpts.abortSignal = abortController.signal;

    const loopbackPromise = runLoopbackFlowImpl(loopbackOpts);

    _flows.set(flowId, {
      accountId,
      platformKey,
      clientId,
      clientSecret,
      loopbackPromise,
      abortController,
      createdAt: now(),
    });

    return { flowId };
  }

  // ── completeFlow ─────────────────────────────────────────────────────────
  /**
   * Await the loopback callback, extract tokens (including open_id from the
   * TikTok token response), and persist to the secret-store keyed by open_id.
   * Zeros the in-memory flow record regardless of outcome.
   *
   * @param {{ flowId: string }} args
   * @returns {Promise<{openId:string}|{error:string}>}
   */
  async function completeFlow(args = {}) {
    const flowId = args && args.flowId;
    const flow = _flows.get(flowId);
    if (!flow) return { error: 'tt_oauth_unknown_flow' };

    let loopback;
    try {
      loopback = await flow.loopbackPromise;
    } catch (_) {
      _flows.delete(flowId);
      return { error: 'tt_oauth_failed' };
    }

    _flows.delete(flowId);

    if (!loopback || loopback.error) {
      return { error: _mapLoopbackError(loopback && loopback.error) };
    }

    const tokens = (loopback.tokens && typeof loopback.tokens === 'object')
      ? loopback.tokens
      : {};
    const refreshToken =
      typeof tokens.refresh_token === 'string' && tokens.refresh_token
        ? tokens.refresh_token
        : null;
    const openId =
      typeof tokens.open_id === 'string' && tokens.open_id
        ? tokens.open_id
        : null;

    if (!refreshToken || !openId) {
      return { error: 'tt_oauth_incomplete_token' };
    }

    const accessToken =
      typeof tokens.access_token === 'string' ? tokens.access_token : '';
    const nowMs = now();
    const accessExpiresAt =
      typeof tokens.expires_in === 'number' && tokens.expires_in > 0
        ? nowMs + tokens.expires_in * 1000
        : nowMs + TT_ACCESS_TOKEN_TTL_MS;
    const refreshExpiresAt =
      typeof tokens.refresh_expires_in === 'number' && tokens.refresh_expires_in > 0
        ? nowMs + tokens.refresh_expires_in * 1000
        : nowMs + TT_REFRESH_TOKEN_TTL_MS;

    const scopeStr = typeof tokens.scope === 'string' ? tokens.scope : TT_SCOPE;
    const scopes = parseScopes(scopeStr);

    const entry = {
      refreshToken,
      accessToken,
      accessExpiresAt,
      refreshExpiresAt,
      // A freshly completed authorization IS a refresh for scheduling purposes.
      // Without this the entry has no lastRefreshedAt, refresh-job's _isDue
      // treats that as "due", and a brand-new connection is queued for a
      // warm-up refresh on the very next tick. Stamping it gives the first due
      // date a deterministic starting point.
      lastRefreshedAt: nowMs,
      scopes,
      openId,
      // WU-B11 completion: persist the artist-account linkage so
      // scraper-runner's api-identity resolver can hand this openId to the
      // Display API dispatch for THIS artist's tiktok scrapes only.
      accountId: flow.accountId,
      connectedAt: nowMs,
    };
    // Linked accounts: which of the artist's TikTok rows this open_id serves.
    // Absent on entries connected before 2026-09-01 — api-identity treats an
    // untagged entry as the base 'tiktok' row.
    if (flow.platformKey) entry.platformKey = flow.platformKey;

    try {
      await _store().setEntry('tiktok', openId, entry);
    } catch (_) {
      return { error: 'tt_oauth_persist_failed' };
    }

    return { openId };
  }

  // ── cancelFlow ────────────────────────────────────────────────────────────
  /**
   * Abort the underlying loopback server (CK-1 FIX 3 — previously only the
   * flow record's map entry was deleted; the server itself kept listening on
   * 127.0.0.1 until its own 5-minute timeout) and zero the in-memory flow
   * record's secrets so nothing lingers. Idempotent — cancelling twice, or an
   * unknown/already-cancelled flowId, is always `{ ok: true }` and never
   * throws.
   * @param {{ flowId: string }} args
   * @returns {{ ok: true }}
   */
  function cancelFlow(args = {}) {
    const flowId = args && args.flowId;
    const flow = flowId ? _flows.get(flowId) : null;
    if (flow) {
      if (flow.abortController) {
        try {
          flow.abortController.abort();
        } catch {
          /* AbortController.abort() is documented never to throw — mirror
             the outer channel handler's defensive swallow anyway. */
        }
      }
      flow.clientSecret = null;
      flow.loopbackPromise = null;
      flow.abortController = null;
      _flows.delete(flowId);
    }
    return { ok: true };
  }

  return {
    startFlow,
    completeFlow,
    cancelFlow,
    _readClientCreds,
    TT_AUTHORIZE_URL,
    TT_TOKEN_URL,
    TT_SCOPE,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Pure stateless helpers
// ─────────────────────────────────────────────────────────────────────────────
function _newFlowId() {
  return crypto.randomBytes(16).toString('hex');
}

function _mapLoopbackError(loopbackError) {
  const e = String(loopbackError || '');
  if (e.endsWith('_oauth_denied')) return 'tt_oauth_declined';
  if (e.endsWith('_oauth_state_mismatch')) return 'tt_oauth_state_mismatch';
  return 'tt_oauth_failed';
}

// ─────────────────────────────────────────────────────────────────────────────
// Default singleton
// ─────────────────────────────────────────────────────────────────────────────
let _default = null;
function _defaultOauth() {
  if (!_default) _default = createTiktokOauth();
  return _default;
}

module.exports = {
  createTiktokOauth,
  startFlow: (...a) => _defaultOauth().startFlow(...a),
  completeFlow: (...a) => _defaultOauth().completeFlow(...a),
  cancelFlow: (...a) => _defaultOauth().cancelFlow(...a),
  _mapLoopbackError,
  TT_AUTHORIZE_URL,
  TT_TOKEN_URL,
  TT_SCOPE,
  TT_REQUIRED_SCOPES,
  TT_PKCE_CHALLENGE_ENCODING,
  parseScopes,
  missingRequiredScopes,
  hasRequiredScopes,
};
