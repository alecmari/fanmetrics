'use strict';

// Fixture: the consumer, two module boundaries away from the factory that was
// proven. Its relay call is UNROUTED, so recovering provenance through the
// re-export has to make it visible AND classify it.
// Parse-only — never required or executed.

const { mint } = require('./proxy');

function make() {
  async function readOrgs() {
    const client = mint();
    return client.from('orgs').select('id');
  }

  return { readOrgs };
}

module.exports = { make };
