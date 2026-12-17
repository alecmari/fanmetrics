'use strict';

// Pitching-path bind sanitizer (release 3.6 hardening).
//
// node:sqlite (DatabaseSync) throws TypeError when a parameter bound to a
// prepared statement is `undefined` or a `boolean`. Every other JS value
// (null, NaN, Infinity, BigInt, objects, arrays, floats) binds fine —
// ONLY undefined and boolean are fatal. This helper coerces those two
// before they reach .run():
//   undefined → null
//   true/false → 1/0
//
// Applied at the write-model boundary for the three pitching-path functions
// (upsertPitchSubmission, upsertPitchBandStats, insertStreamImport) — NOT
// blanket-patched across the whole DB layer. When a coercion occurs, a single
// named warn is emitted per call so the field name(s) appear in the log.

/**
 * Sanitize a named-params object before it is destructured and bound to a
 * prepared statement. Returns a shallow copy with coercions applied.
 *
 * @param {object} opts   - Named params object (as received by the write-model)
 * @param {string} label  - Write-model name for the warning prefix
 * @returns {object} Sanitized copy
 */
function sanitizeBindParams(opts, label) {
  if (!opts || typeof opts !== 'object') return opts || {};
  const coerced = [];
  const result = {};
  for (const [k, v] of Object.entries(opts)) {
    if (v === undefined) {
      result[k] = null;
      coerced.push(`${k}(undefined)`);
    } else if (typeof v === 'boolean') {
      result[k] = v ? 1 : 0;
      coerced.push(`${k}(boolean)`);
    } else {
      result[k] = v;
    }
  }
  if (coerced.length > 0) {
    try {
      require('electron-log').warn(
        `[sync-import] coerced non-bindable values in ${label}: ${coerced.join(', ')}`
      );
    } catch (_) {}
  }
  return result;
}

module.exports = { sanitizeBindParams };
