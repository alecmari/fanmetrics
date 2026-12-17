'use strict';

/**
 * electron/shared/log-redactor.js
 *
 * An electron-log hook that recursively scrubs secret values from every
 * logged object or string BEFORE they hit any transport.
 *
 * Install once in main.js (before any connector/scraper loads):
 *   const { makeRedactHook } = require('./shared/log-redactor');
 *   log.hooks.push(makeRedactHook());
 *
 * The hook is exported separately so tests can call it directly without
 * loading electron or electron-log.
 */

// ---------------------------------------------------------------------------
// Pattern from ipc-handlers.js:115 — matches token|secret|password|apikey|api_key
// Plus the explicit secret-store field names mandated by Track-B §2.2 (M1).
// ---------------------------------------------------------------------------
const SECRET_KEY_PATTERN = /token|secret|password|apikey|api_key/i;

const EXPLICIT_SECRET_KEYS = new Set([
  'systemUserToken',
  'accessToken',
  'refreshToken',
  'clientSecret',
  'code_verifier',
  'x25519PrivateKeySecret',
  'dekSecret',
  'signPrivPkcs8',
  'sealPrivPkcs8',
  'privateKey',
]);

const REDACTED = '[redacted]';

// Regex to scrub "Bearer <value>" substrings inside plain strings.
// Matches "Bearer " followed by one or more non-whitespace chars.
const BEARER_RE = /Bearer\s+\S+/gi;

// Regex to scrub sensitive token VALUES that appear as `name=value` pairs in
// URLs (query/fragment), cookie headers, and bare strings. Only the value is
// redacted; the param name + surrounding delimiters are preserved so the line
// stays legible (e.g. "...?access_token=abc&x=1" -> "...?access_token=[redacted]&x=1",
// and "Cookie: sp_dc=abc; foo=bar" -> "Cookie: sp_dc=[redacted]; foo=bar").
// The leading group anchors on start-of-string or a real delimiter so we don't
// match substrings like "mypassword=" inside a larger word.
const URL_TOKEN_RE = /((?:^|[?&#;,\s])(?:access_token|refresh_token|id_token|token|sp_dc|sp_key|api[_-]?key|secret|password|passwd|pwd|code|client_secret|auth|sig|signature|session|sid|X-Amz-Signature|X-Amz-Security-Token)=)[^&#;,\s"']+/gi;

/**
 * Scrub a plain string of "Bearer <token>" substrings AND sensitive
 * name=value token pairs (URL/cookie/bare). NEVER throws — returns the
 * original string on any unexpected error.
 * @param {string} str
 * @returns {string}
 */
function scrubString(str) {
  try {
    return str.replace(BEARER_RE, 'Bearer [redacted]').replace(URL_TOKEN_RE, '$1[redacted]');
  } catch (_) {
    return str;
  }
}

/**
 * Returns true when the key name matches a secret pattern.
 * @param {string} key
 * @returns {boolean}
 */
function isSecretKey(key) {
  return EXPLICIT_SECRET_KEYS.has(key) || SECRET_KEY_PATTERN.test(key);
}

/**
 * Recursively scrub secret fields from a value.
 *
 * Handles:
 *   - plain objects (recursive, circular-ref-safe)
 *   - arrays (element-wise)
 *   - Error objects (message and stack scrubbed, trace shape preserved)
 *   - strings (Bearer + sensitive URL/cookie token redaction)
 *   - primitives (passed through)
 *
 * NEVER throws — if an unexpected error occurs the original value is returned.
 *
 * @param {*} value    The value to scrub.
 * @param {WeakSet}    seen  Accumulator for circular-ref detection (internal).
 * @returns {*}        The scrubbed value (new object/array, same primitive).
 */
function scrubValue(value, seen) {
  try {
    if (seen === undefined) {
      seen = new WeakSet();
    }

    if (value === null || value === undefined) {
      return value;
    }

    // String: redact "Bearer <token>" substrings and sensitive URL/cookie tokens.
    if (typeof value === 'string') {
      return scrubString(value);
    }

    // Primitives that are not strings pass through unchanged.
    if (typeof value !== 'object' && typeof value !== 'function') {
      return value;
    }

    // Circular-ref guard — return a placeholder to break the cycle.
    if (seen.has(value)) {
      return '[circular]';
    }
    seen.add(value);

    // Arrays — scrub elements; never scrub by "key" (index is not a secret key).
    if (Array.isArray(value)) {
      const result = value.map((item) => scrubValue(item, seen));
      return result;
    }

    // Error objects — scrub the message AND the stack (frames can carry the
    // original auth URL/header with the token still attached), but keep
    // constructor and name so traces remain useful. (DEEP-021/DEEP-022)
    if (value instanceof Error) {
      const copy = new Error(typeof value.message === 'string'
        ? scrubString(value.message)
        : value.message);
      copy.name = value.name;
      copy.stack = typeof value.stack === 'string' ? scrubString(value.stack) : value.stack;
      return copy;
    }

    // Plain objects — shallow-copy, recurse into each value; redact secret keys.
    const result = {};
    for (const key of Object.keys(value)) {
      if (isSecretKey(key)) {
        result[key] = REDACTED;
      } else {
        result[key] = scrubValue(value[key], seen);
      }
    }
    return result;
  } catch (_) {
    // Never throw from inside a log hook.
    return value;
  }
}

/**
 * Build and return the electron-log hook function.
 *
 * electron-log hook signature:
 *   (message, transport) => message | false
 *
 * `message.data` is an array of the arguments passed to log.info/warn/error/…
 * We mutate it in-place, replacing each element with its scrubbed form.
 *
 * @returns {Function} Hook suitable for `log.hooks.push(...)`.
 */
function makeRedactHook() {
  return function redactHook(message /*, transport */) {
    try {
      if (message && Array.isArray(message.data)) {
        message.data = message.data.map((item) => scrubValue(item, undefined));
      }
    } catch (_) {
      // Never let the hook throw — a crashing log hook would break all logging.
    }
    return message;
  };
}

module.exports = { makeRedactHook, scrubValue, scrubString, isSecretKey, SECRET_KEY_PATTERN, REDACTED };
