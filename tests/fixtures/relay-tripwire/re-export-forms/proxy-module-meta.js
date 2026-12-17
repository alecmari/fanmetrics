'use strict';

// Fixture: the EXCLUDED half of the same rule (S2-P4-F1, round-4 review). These
// writes are rooted at `module` too, but their first segment off the root is
// statically known and is not 'exports', so they are provably not the export
// surface and must stay out of scope — no binding, and no FALSE escape either.
// The real surface below is an ordinary named re-export and must still carry the
// provider's proof. Parse-only — never required or executed.

const p = require('./provider');
const mint = p.mint;

module.id = 'proxy-module-meta';
module.paths[0] = '/nowhere';
module.filename = 'proxy-module-meta.js';

module.exports = { mint };
