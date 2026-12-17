'use strict';

// Fixture: a NAMED re-export spelled with a computed string-literal key —
// `exports['mint'] = mint` (S2-P4-F1, round-3 residual R3-2). Statically this is
// the same publication as `exports.mint = mint`; the derivation used to skip it
// silently, dropping the provider's proof at this boundary. Parse-only — never
// required or executed.

const p = require('./provider');
const mint = p.mint;

exports['mint'] = mint;
