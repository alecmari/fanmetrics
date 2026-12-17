'use strict';

// Fixture: the S2-P4 round-1 review F2 repro. An inventoried module that imports
// a proven factory and passes it straight back out. The export surface used to be
// computed from LOCAL functions only, so this published nothing, provenance died
// here, and the consumer's relay call vanished with ESCAPE:0 — a plain re-export
// turned the guard off. Parse-only — never required or executed.

const { mint } = require('./provider');

module.exports = { mint };
