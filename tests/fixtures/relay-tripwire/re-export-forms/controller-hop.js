'use strict';

// Fixture: the same consumer TWO whole-module forwards from the factory.
// Parse-only — never required or executed.

const { mint } = require('./proxy-hop');

function make() {
  async function readOrgs() {
    const client = mint();
    return client.from('orgs').select('id');
  }

  return { readOrgs };
}

module.exports = { make };
