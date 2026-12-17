'use strict';

// Fixture: a COMPUTED export key and a CONDITIONAL whole-module export. Both
// decide at load time what this module publishes, so neither can carry a proof.
// Parse-only — never required or executed.

const p = require('./provider');
const key = 'mi' + 'nt';

module.exports = { [key]: p.mint };
module.exports = process.env.RELAY_PROXY ? p : {};
