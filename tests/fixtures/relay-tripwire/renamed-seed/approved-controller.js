'use strict';

// Fixture: the same rename, from the REAL supabase-js. Provenance is decided by
// the EXPORT KEY and the resolved module path, so the real factory keeps its
// standing under its local alias and the call made through it is derived and
// classified — the rename is tracked, not merely condemned.
// Parse-only — never required or executed.

const { createClient: mint } = require('@supabase/supabase-js');

function make() {
  async function readOrgs() {
    const client = mint('https://relay.invalid', 'anon');
    try {
      return await client.from('orgs').select('id');
    } catch (err) {
      throw _relayOpError(err, {});
    }
  }

  return { readOrgs };
}

module.exports = { make };
