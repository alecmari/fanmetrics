'use strict';

// Fixture: WHOLE-MODULE FORWARDING (S2-P4 round-2 review F2). The export surface
// used to be read only from `module.exports = { … }` object literals, so this
// published NOTHING: the provider's proof died here and the consumer's relay call
// vanished with sites:[] / ESCAPE:0. The target is inventoried, so its surface IS
// this module's surface. Parse-only — never required or executed.

module.exports = require('./provider');
