'use strict';

// Fixture: the consumer of the nested-computed-module-target proxy. Its relay
// call is what the silent skip made disappear, so it exists to be counted.
// Parse-only — never required or executed.

const { mint } = require('./proxy-computed-module');

function make() {
  async function readOrgs() {
    const client = mint();
    return client.from('orgs').select('id');
  }

  return { readOrgs };
}

module.exports = { make };
