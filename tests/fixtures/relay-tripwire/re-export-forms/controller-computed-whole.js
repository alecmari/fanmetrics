'use strict';

// Fixture: the consumer one COMPUTED whole-module forward away from the proven
// factory. Its relay call is UNROUTED, so resolving the forward has to make the
// call visible AND classify it. Parse-only — never required or executed.

const { mint } = require('./proxy-computed-whole');

function make() {
  async function readOrgs() {
    const client = mint();
    return client.from('orgs').select('id');
  }

  return { readOrgs };
}

module.exports = { make };
