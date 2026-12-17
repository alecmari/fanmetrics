'use strict';

// Fixture: a SPREAD re-export. Which keys it contributes — and, when mixed with
// explicit keys, which of them win — is not statically known, so the surface
// cannot be proven and the form must be a VISIBLE escape rather than an empty
// surface. Parse-only — never required or executed.

module.exports = { ...require('./provider') };
