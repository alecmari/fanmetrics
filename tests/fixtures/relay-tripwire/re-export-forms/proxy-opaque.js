'use strict';

// Fixture: an exported binding whose value came from another module by a route
// the linker cannot resolve. Nothing here proves `mint`, nothing across a
// boundary does either, and its initializer reaches into another module — a
// forwarding form wearing a local name. Parse-only — never required or executed.

const { mint } = require('./provider')();

module.exports = { mint };
