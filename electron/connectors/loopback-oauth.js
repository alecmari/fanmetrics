'use strict';

// TRAILER SEAM — desktop-side collection.
// This module is part of the desktop collector "trailer": it is bolted on, not
// welded in, and is REMOVED WHOLESALE when server-side collection lands.
// Replaced by: Supabase Vault token custody + pg_cron refresh + server-side
// collectors, reached only through the versioned HTTP client.
// Rule: docs/alpha/INTERNAL-OPERATIONAL-PLAN.md (Trailer Contract, seam markers).

// ─────────────────────────────────────────────────────────────────────────────
// Hardened loopback OAuth helper (MAIN process) — WU-B0f / TRACK-B §4.7.1 (M3)
// Used by the YouTube Analytics + TikTok Login Kit per-artist authorization-code
// flows. This is the ONE place attacker-controllable input (?code=, ?state=)
// reaches the main process, so the hardening below is mandatory and exact.
//
// Hardening (all of §4.7.1):
//   • 32-byte crypto.randomBytes `state`; constant-time compare via
//     crypto.timingSafeEqual over equal-length buffers. A mismatched OR absent
//     `state` REJECTS the flow with a typed '<prefix>_oauth_state_mismatch' and
//     NEVER triggers a code exchange.
//   • server.listen(0, '127.0.0.1') ONLY — never 0.0.0.0. The callback is
//     unreachable from the LAN.
//   • Accepts EXACTLY ONE request on the callback path, responds, then closes.
//   • A flow timeout (default 5 min, injectable) closes the server and fails
//     typed if no redirect arrives.
//   • redirect_uri is built from server.address().port and the SAME value is
//     echoed in BOTH the authorization URL and the token-exchange body.
//   • PKCE S256: code_verifier / code_challenge generation. The challenge is
//     base64url(SHA256(verifier)) per RFC 7636 by default; a provider may opt
//     into `hex` encoding via opts.pkceChallengeEncoding (TikTok's desktop
//     Login Kit verifies hex(SHA256(verifier)) — see tiktok/oauth.js).
//   • Token exchange goes through the shared _fetchWithTimeout (no secret leak).
//   • Everything injectable (openBrowser fn, fetch fn) so tests never open a real
//     browser nor a socket beyond localhost.
// ─────────────────────────────────────────────────────────────────────────────

const crypto = require('crypto');
const http = require('http');
const { _fetchWithTimeout } = require('./fetch');

const DEFAULT_FLOW_TIMEOUT_MS = 5 * 60 * 1000; // 5 minutes
const STATE_BYTES = 32;
const PKCE_VERIFIER_BYTES = 32;

/**
 * URL-safe base64 (RFC 4648 §5) of a buffer — no '+', '/', or '=' padding.
 * @param {Buffer} buf
 * @returns {string}
 */
function _base64url(buf) {
  return buf
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

// Challenge encodings. RFC 7636 §4.2 mandates base64url; TikTok's desktop
// Login Kit documents `code_challenge = hex(SHA256(code_verifier))` instead
// ("hashing the code verifier using hex encoding of SHA256") and rejects the
// token exchange when the two disagree. Unknown values fall back to base64url
// so a typo can never silently downgrade a provider that expects the standard.
const PKCE_CHALLENGE_ENCODINGS = Object.freeze(['base64url', 'hex']);

function _normalizeChallengeEncoding(enc) {
  return PKCE_CHALLENGE_ENCODINGS.includes(enc) ? enc : 'base64url';
}

/**
 * Generate a PKCE code_verifier + S256 code_challenge pair.
 *
 * The verifier is 43 URL-safe base64 characters (32 random bytes), which sits
 * inside every provider's unreserved-character set and the RFC's 43–128 bound.
 *
 * @param {{ challengeEncoding?: 'base64url'|'hex' }} [opts]
 * @returns {{ codeVerifier: string, codeChallenge: string, codeChallengeMethod: 'S256' }}
 */
function generatePkce(opts = {}) {
  const encoding = _normalizeChallengeEncoding(opts && opts.challengeEncoding);
  const codeVerifier = _base64url(crypto.randomBytes(PKCE_VERIFIER_BYTES));
  const digest = crypto.createHash('sha256').update(codeVerifier).digest();
  const codeChallenge = encoding === 'hex' ? digest.toString('hex') : _base64url(digest);
  return { codeVerifier, codeChallenge, codeChallengeMethod: 'S256' };
}

/**
 * Generate a 32-byte CSRF `state` value (URL-safe base64).
 * @returns {string}
 */
function generateState() {
  return _base64url(crypto.randomBytes(STATE_BYTES));
}

/**
 * Constant-time `state` compare. Returns true ONLY when both values are present,
 * decode to equal-length buffers, and are byte-identical. timingSafeEqual throws
 * on unequal lengths, so we guard length first (a length difference is itself a
 * mismatch and is reported as false, never thrown).
 *
 * @param {string} expected
 * @param {string} received
 * @returns {boolean}
 */
function _statesMatch(expected, received) {
  if (typeof expected !== 'string' || typeof received !== 'string') return false;
  if (!expected || !received) return false;
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(received, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/**
 * Build the authorization URL (state + PKCE challenge + redirect_uri echoed).
 *
 * @param {object} p
 * @param {string} p.authorizeUrl - provider authorization endpoint.
 * @param {string} p.clientId
 * @param {string} p.redirectUri  - the bound loopback redirect_uri.
 * @param {string} p.state
 * @param {string} p.codeChallenge
 * @param {string} [p.scope]
 * @param {Record<string,string>} [p.extraParams]
 * @returns {string}
 */
function _buildAuthorizationUrl(p) {
  const u = new URL(p.authorizeUrl);
  u.searchParams.set('client_id', p.clientId);
  u.searchParams.set('redirect_uri', p.redirectUri);
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('state', p.state);
  u.searchParams.set('code_challenge', p.codeChallenge);
  u.searchParams.set('code_challenge_method', 'S256');
  if (p.scope) u.searchParams.set('scope', p.scope);
  if (p.extraParams && typeof p.extraParams === 'object') {
    for (const [k, v] of Object.entries(p.extraParams)) {
      if (v !== undefined && v !== null) u.searchParams.set(k, String(v));
    }
  }
  return u.toString();
}

/**
 * Run a hardened loopback authorization-code + PKCE flow. Never throws; resolves
 * to `{ tokens }` (the raw token-endpoint JSON) on success, or `{ error: '<code>' }`.
 *
 * @param {object} opts
 * @param {string}  opts.errorPrefix   - platform prefix for typed errors, e.g. 'yt' | 'tt'.
 * @param {string}  opts.authorizeUrl  - provider authorization endpoint.
 * @param {string}  opts.tokenUrl      - provider token endpoint.
 * @param {string}  opts.clientId
 * @param {string}  [opts.clientSecret] - included in exchange body when present.
 * @param {string}  [opts.scope]
 * @param {string}  [opts.callbackPath='/callback'] - the single accepted path.
 * @param {Record<string,string>} [opts.extraAuthParams]
 * @param {Record<string,string>} [opts.extraTokenParams]
 * @param {number}  [opts.timeoutMs=300000] - flow timeout (injectable small for tests).
 * @param {(url:string)=>void|Promise<void>} [opts.openBrowser] - injectable; defaults to a no-op
 *        in this module (the renderer/main shell wires the real opener).
 * @param {Function} [opts.fetchImpl] - injectable fetch wrapper matching _fetchWithTimeout's
 *        contract; defaults to the shared _fetchWithTimeout.
 * @param {'base64url'|'hex'} [opts.pkceChallengeEncoding='base64url'] - how the
 *        S256 code_challenge is encoded. RFC 7636 base64url by default (YouTube,
 *        Meta); 'hex' for providers that verify hex(SHA256(verifier)) — TikTok's
 *        desktop Login Kit. The verifier itself is unchanged either way.
 * @param {AbortSignal} [opts.abortSignal] - CK-1 FIX 3: an external cancel (e.g.
 *        the renderer's "Cancel" button) aborts this signal. On abort the
 *        loopback server is closed IMMEDIATELY (not left listening until the
 *        5-minute timeout) and the flow resolves `{ error: '<prefix>_oauth_cancelled' }`.
 *        Idempotent — aborting an already-settled flow is a no-op.
 * @returns {Promise<{ tokens: any }|{ error: string }>}
 */
function runLoopbackFlow(opts = {}) {
  const errorPrefix = String(opts.errorPrefix || 'oauth');
  const callbackPath = opts.callbackPath || '/callback';
  const flowTimeoutMs =
    typeof opts.timeoutMs === 'number' && opts.timeoutMs > 0
      ? opts.timeoutMs
      : DEFAULT_FLOW_TIMEOUT_MS;
  const openBrowser = typeof opts.openBrowser === 'function' ? opts.openBrowser : () => {};
  const fetchImpl = typeof opts.fetchImpl === 'function' ? opts.fetchImpl : _fetchWithTimeout;
  const abortSignal = opts.abortSignal;

  const err = (code) => ({ error: `${errorPrefix}_${code}` });

  return new Promise((resolve) => {
    const state = generateState();
    const { codeVerifier, codeChallenge } = generatePkce({
      challengeEncoding: opts.pkceChallengeEncoding,
    });

    let settled = false;
    let handled = false; // guards single-request acceptance on the callback path
    let timer = null;
    let onAbort = null;

    const server = http.createServer();

    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      // CK-1 FIX 3: unbind the abort listener so a later, unrelated abort of
      // the same (already-settled) signal is a pure no-op, never a second
      // finish() call.
      if (abortSignal && onAbort) {
        try {
          abortSignal.removeEventListener('abort', onAbort);
        } catch {
          /* ignore */
        }
      }
      // Always close the server so no dangling listener survives the flow.
      try {
        server.close();
      } catch {
        /* ignore */
      }
      resolve(result);
    };

    // CK-1 FIX 3: an external cancel closes the server + settles the pending
    // promise right away, instead of leaving it listening until a suspended
    // caller's own timeout (or the flow's 5-minute ceiling) eventually fires.
    if (abortSignal) {
      onAbort = () => finish(err('oauth_cancelled'));
      if (abortSignal.aborted) {
        // Already cancelled before the flow even started listening — settle
        // on the next microtask so callers always observe a Promise, never a
        // synchronous throw, and never open the browser for a dead flow.
        queueMicrotask(() => finish(err('oauth_cancelled')));
        return;
      }
      abortSignal.addEventListener('abort', onAbort, { once: true });
    }

    server.on('error', () => finish(err('loopback_listen_failed')));

    server.on('request', async (req, res) => {
      let reqUrl;
      try {
        // Host header is irrelevant for loopback; base on the bound address.
        const addr = server.address();
        const port = addr && typeof addr === 'object' ? addr.port : 0;
        reqUrl = new URL(req.url, `http://127.0.0.1:${port}`);
      } catch {
        res.statusCode = 400;
        res.end('Bad request');
        return;
      }

      // Only the registered callback path participates. Anything else (favicon,
      // probes) gets a 404 and does NOT consume the single-request budget.
      if (reqUrl.pathname !== callbackPath) {
        res.statusCode = 404;
        res.end('Not found');
        return;
      }

      // Single-request-then-close: accept exactly one callback request.
      if (handled) {
        res.statusCode = 409;
        res.end('Already handled');
        return;
      }
      handled = true;

      const returnedState = reqUrl.searchParams.get('state');
      const code = reqUrl.searchParams.get('code');
      const oauthError = reqUrl.searchParams.get('error');

      // Respond + close immediately; the rest happens off the socket.
      res.statusCode = 200;
      res.setHeader('Content-Type', 'text/plain');
      res.end('You can close this window and return to the app.');

      if (oauthError) {
        finish(err('oauth_denied'));
        return;
      }

      // CSRF / code-injection defence: mismatched OR absent state → reject with
      // NO code exchange.
      if (!_statesMatch(state, returnedState)) {
        finish(err('oauth_state_mismatch'));
        return;
      }

      if (!code) {
        finish(err('oauth_no_code'));
        return;
      }

      // Build the redirect_uri from the ACTUAL bound port — the same value that
      // was echoed in the authorization URL — and echo it in the exchange body.
      const addr = server.address();
      const port = addr && typeof addr === 'object' ? addr.port : 0;
      const redirectUri = `http://127.0.0.1:${port}${callbackPath}`;

      const tokenBody = new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        client_id: opts.clientId,
        redirect_uri: redirectUri,
        code_verifier: codeVerifier,
      });
      if (opts.clientSecret) tokenBody.set('client_secret', opts.clientSecret);
      if (opts.extraTokenParams && typeof opts.extraTokenParams === 'object') {
        for (const [k, v] of Object.entries(opts.extraTokenParams)) {
          if (v !== undefined && v !== null) tokenBody.set(k, String(v));
        }
      }

      const exchange = await fetchImpl(opts.tokenUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: tokenBody.toString(),
      });

      if (exchange && exchange.error) {
        finish(err('token_exchange_failed'));
        return;
      }
      if (!exchange || !exchange.ok || !exchange.json || !exchange.json.access_token) {
        finish(err('token_exchange_failed'));
        return;
      }
      finish({ tokens: exchange.json });
    });

    // Bind to loopback ONLY. Never 0.0.0.0.
    // opts.port: optional fixed port for providers that require a registered
    // redirect URI (e.g. TikTok sandbox). 0 = OS-assigned ephemeral port.
    const listenPort =
      typeof opts.port === 'number' && opts.port > 0 && opts.port <= 65535
        ? opts.port
        : 0;
    server.listen(listenPort, '127.0.0.1', () => {
      const addr = server.address();
      const port = addr && typeof addr === 'object' ? addr.port : 0;
      const redirectUri = `http://127.0.0.1:${port}${callbackPath}`;

      const authUrl = _buildAuthorizationUrl({
        authorizeUrl: opts.authorizeUrl,
        clientId: opts.clientId,
        redirectUri,
        state,
        codeChallenge,
        scope: opts.scope,
        extraParams: opts.extraAuthParams,
      });

      // Flow timeout: close + fail typed if no usable redirect arrives.
      timer = setTimeout(() => finish(err('oauth_timeout')), flowTimeoutMs);

      // Fire the (injectable) browser opener. Swallow any opener failure — the
      // flow still times out cleanly if the browser never comes back.
      try {
        Promise.resolve(openBrowser(authUrl)).catch(() => {});
      } catch {
        /* ignore opener throw */
      }
    });
  });
}

module.exports = {
  DEFAULT_FLOW_TIMEOUT_MS,
  generatePkce,
  generateState,
  runLoopbackFlow,
  PKCE_CHALLENGE_ENCODINGS,
  // exported for unit assertions
  _base64url,
  _statesMatch,
  _buildAuthorizationUrl,
};
