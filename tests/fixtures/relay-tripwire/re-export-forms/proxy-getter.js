'use strict';

// Fixture: a GETTER-valued export. What it hands out is decided at call time, so
// a proven factory can be forwarded through it with nothing to inspect.
// Parse-only — never required or executed.

const p = require('./provider');

module.exports = {
  get mint() { return p.mint; },
};
