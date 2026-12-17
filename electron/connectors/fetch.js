'use strict';

// TRAILER SEAM — desktop-side collection.
// This module is part of the desktop collector "trailer": it is bolted on, not
// welded in, and is REMOVED WHOLESALE when server-side collection lands.
// Replaced by: Supabase Vault token custody + pg_cron refresh + server-side
// collectors, reached only through the versioned HTTP client.
// Rule: docs/alpha/INTERNAL-OPERATIONAL-PLAN.md (Trailer Contract, seam markers).

// ─────────────────────────────────────────────────────────────────────────────
// Shared connector fetch helper (MAIN process) — WU-B0f / TRACK-B §2.2 (M2)
// ─────────────────────────────────────────────────────────────────────────────
// The single fetch primitive every Track B connector client uses. It is the
// belt-and-braces guarantee that a request that builds an `Authorization: Bearer
// <token>` header or puts `client_secret`/`refresh_token`/`code`/`code_verifier`
// in a body can NEVER leak those values through a log line.
//
// HARD RULES (do not relax):
//   • NEVER accepts a logger argument.
//   • NEVER stringifies/inspects/logs `options`, headers, or the body.
//   • Does not call console.* / electron-log at all. On failure it returns a
//     TYPED shape so the caller decides what (non-secret) code to log.
//   • Never throws to callers — resolves to either { ok, status, json } or a
//     typed error shape.
//
// Mirrors the helix.js `_fetchWithTimeout` pattern, generalized: the typed error
// uses GENERIC codes ('timeout' | 'network') and a `status` passthrough for
// non-2xx; each platform client maps these to its own platform-prefixed code.
// ─────────────────────────────────────────────────────────────────────────────

const DEFAULT_TIMEOUT_MS = 15_000;

// Response headers passed on to callers, by lowercase name. An ALLOW-LIST:
// only rate-limit hints a client needs to back off politely. Never a cookie,
// never anything that could echo a credential.
const PASSED_HEADERS = Object.freeze(['retry-after']);

// The allow-listed response headers as a plain frozen object ({} when none).
function _passedHeaders(res) {
  const out = {};
  const h = res && res.headers;
  if (!h || typeof h.get !== 'function') return Object.freeze(out);
  for (const name of PASSED_HEADERS) {
    let v = null;
    try { v = h.get(name); } catch { v = null; }
    if (typeof v === 'string' && v) out[name] = v;
  }
  return Object.freeze(out);
}

/**
 * fetch() with an AbortController timeout. Never throws; never logs.
 *
 * On success resolves `{ ok: <bool>, status: <number>, json: <parsed|null>,
 * headers: <object> }`. `headers` holds only the PASSED_HEADERS present on the
 * response (lowercase names, e.g. `{ 'retry-after': '7' }`), so a 429/503
 * caller can honour Retry-After.
 * `ok` follows `res.ok` (2xx). A non-2xx response is NOT an error here — it
 * resolves with `ok:false` + the real `status` so the caller can branch (e.g.
 * 401 → reauth, 429 → backoff). A transport failure resolves with a typed
 * `{ error, status }` shape:
 *   - AbortError / timeout  → { error: 'timeout', status: 0 }
 *   - any other network err → { error: 'network', status: 0 }
 *
 * @param {string} url
 * @param {object} [options] - passed straight to fetch (method/headers/body/...).
 *   `options.timeoutMs` (optional) overrides the 15s default and is stripped
 *   before reaching fetch.
 * @returns {Promise<{ok:boolean,status:number,json:any,headers:object}|{error:string,status:number}>}
 */
async function _fetchWithTimeout(url, options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const timeoutMs =
    typeof opts.timeoutMs === 'number' && opts.timeoutMs > 0
      ? opts.timeoutMs
      : DEFAULT_TIMEOUT_MS;

  // Strip our private knob so it never reaches fetch().
  let fetchOpts = opts;
  if ('timeoutMs' in opts) {
    fetchOpts = { ...opts };
    delete fetchOpts.timeoutMs;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...fetchOpts, signal: controller.signal });
    let json = null;
    try {
      json = await res.json();
    } catch {
      json = null;
    }
    return { ok: res.ok, status: res.status, json, headers: _passedHeaders(res) };
  } catch (e) {
    const aborted = e && (e.name === 'AbortError' || e.code === 'ABORT_ERR');
    // NB: `e` (which can embed url/headers in some runtimes) is NEVER logged or
    // returned — only a generic typed code escapes this function.
    return { error: aborted ? 'timeout' : 'network', status: 0 };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Classify a result/status as a TRANSIENT failure that is worth retrying with
 * backoff (vs a permanent failure like 401/invalid_grant which must not retry).
 * Transient = a timeout, a network error, HTTP 429, or any 5xx.
 *
 * @param {{error?:string,status?:number}|number} resultOrStatus
 * @returns {boolean}
 */
function isTransient(resultOrStatus) {
  if (typeof resultOrStatus === 'number') {
    const s = resultOrStatus;
    return s === 429 || (s >= 500 && s <= 599);
  }
  if (!resultOrStatus || typeof resultOrStatus !== 'object') return false;
  if (resultOrStatus.error === 'timeout' || resultOrStatus.error === 'network') {
    return true;
  }
  const s = resultOrStatus.status;
  return typeof s === 'number' && (s === 429 || (s >= 500 && s <= 599));
}

/**
 * Exponential backoff delay (ms) with full jitter and a small cap, for clients
 * to reuse when `isTransient(...)` is true. Deterministic in tests via an
 * injectable rng.
 *
 *   base * 2^attempt, capped, then jittered into [0, capped] (full jitter).
 *
 * @param {number} attempt - 0-based retry index.
 * @param {object} [opts]
 * @param {number} [opts.baseMs=250]
 * @param {number} [opts.capMs=8000]
 * @param {() => number} [opts.rng=Math.random]
 * @returns {number} delay in ms
 */
function backoffDelay(attempt, opts = {}) {
  const baseMs = typeof opts.baseMs === 'number' && opts.baseMs > 0 ? opts.baseMs : 250;
  const capMs = typeof opts.capMs === 'number' && opts.capMs > 0 ? opts.capMs : 8_000;
  const rng = typeof opts.rng === 'function' ? opts.rng : Math.random;
  const n = Number.isFinite(attempt) && attempt > 0 ? Math.floor(attempt) : 0;
  const exp = Math.min(capMs, baseMs * Math.pow(2, n));
  // Full jitter: uniform in [0, exp].
  return Math.floor(rng() * exp);
}

module.exports = {
  DEFAULT_TIMEOUT_MS,
  PASSED_HEADERS,
  _fetchWithTimeout,
  isTransient,
  backoffDelay,
};
