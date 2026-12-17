'use strict';

// Fixture: EXPORT TARGETS THE DERIVATION CANNOT PROVE (S2-P4-F1, round-3
// residual R3-2). Each assignment below publishes something off `module` /
// `exports` through a target that is not statically known — a computed key, a
// computed key on `module.exports`, and a nested export path. Under the old
// shape every one of them hit a `left.computed` / non-root early return and was
// SKIPPED IN SILENCE, which is the disposition the export position is not
// allowed to have. Parse-only — never required or executed.

const p = require('./provider');
const key = 'mi' + 'nt';

exports[key] = p.mint;
module.exports[key] = p.mint;
module.exports.inner.mint = p.mint;
