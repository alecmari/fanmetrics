'use strict';

// Fixture: WHOLE-MODULE FORWARDING SPELLED WITH A COMPUTED TARGET (S2-P4-F1,
// round-3 residual R3-2). `module['exports']` is the same export target as
// `module.exports` — the key is a string literal, so it IS statically known —
// but the derivation used to bail out on `left.computed` before it ever asked,
// and a bail-out is a SILENT SKIP: this module published an empty surface and
// the consumer's relay call two boundaries away vanished with sites:[] and
// ESCAPE:0. Parse-only — never required or executed.

module['exports'] = require('./provider');
