'use strict';

// Fixture: the consumer of the computed-string-key named re-export. Parse-only —
// never required or executed.

const { mint } = require('./proxy-computed-named');

function make() {
  async function readOrgs() {
    const client = mint();
    return client.from('orgs').select('id');
  }

  return { readOrgs };
}

module.exports = { make };
