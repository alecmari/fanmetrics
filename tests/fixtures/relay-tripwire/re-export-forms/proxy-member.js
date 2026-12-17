'use strict';

// Fixture: a MEMBER-valued export property. Reads like the object form and is
// not: the value is an expression, not a binding the linker resolved.
// Parse-only — never required or executed.

const p = require('./provider');

module.exports = { mint: p.mint };
