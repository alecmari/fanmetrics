'use strict';

// Fixture: the S2-P4 round-1 review F1 repro. The factory seed is imported from
// an uninventoried module UNDER ANOTHER NAME. Deciding provenance on the local
// alias alone found no seed to demote and no factory to follow, so `mint()` and
// the relay call made through its result both disappeared — zero sites, zero
// escapes. The rename must not be a way out: the uncorroborated origin is
// reported. Parse-only — never required or executed.

const { createClient: mint } = require('./outside');

function make() {
  async function readOrgs() {
    const client = mint();
    return client.from('orgs').select('id');
  }

  return { readOrgs };
}

module.exports = { make };
