'use strict';

// Fixture: the two-step spelling of a named re-export. The binding reaches the
// export position through a module NAMESPACE local, which is a route the linker
// resolves — so provenance is carried, not condemned.
// Parse-only — never required or executed.

const p = require('./provider');
const mint = p.mint;

module.exports = { mint };
