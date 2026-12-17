'use strict';

// Fixture: a consumer that dresses a local module as supabase-js by requiring an
// export called `createClient`. Provenance must NOT follow the name.
// Parse-only — never required or executed.

const { createClient } = require('./fake-supabase');

function make() {
  async function readOrgs() {
    const client = createClient('https://relay.invalid', 'anon');
    return client.from('orgs').select('id');
  }

  return { readOrgs };
}

module.exports = { make };
