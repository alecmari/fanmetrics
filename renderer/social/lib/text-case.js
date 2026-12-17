// The one place a display string gets its first letter raised. Every other
// module calls capFirst() so the toUpperCase() ratchet
// (tests/opt-w1b-u18-no-uppercase.test.js) counts a single site, not a dozen
// private copies. Leaf module: no imports, safe from any layer.
'use strict';

/** capFirst('comments') → 'Comments'. Non-strings and '' come back as ''. */
export function capFirst(s) {
  const t = typeof s === 'string' ? s : (s == null ? '' : String(s));
  return t ? t.charAt(0).toUpperCase() + t.slice(1) : ''; // upper-ok: the shared sentence-case helper
}
