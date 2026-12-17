'use strict';

// Fixture: the consumer of the namespace-local re-export.
// Parse-only — never required or executed.

const { mint } = require('./proxy-namespace');

function make() {
  async function readOrgs() {
    const client = mint();
    return client.from('orgs').select('id');
  }

  return { readOrgs };
}

module.exports = { make };
