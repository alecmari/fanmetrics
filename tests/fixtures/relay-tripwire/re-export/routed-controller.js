'use strict';

// Fixture: the same consumer with the same call routed through the shared
// classification point. Pinned so the re-export trace is shown to TRACK the
// client rather than to condemn every re-exported name on sight.
// Parse-only — never required or executed.

const { mint } = require('./proxy');

function make() {
  async function readOrgs() {
    const client = mint();
    try {
      return await client.from('orgs').select('id');
    } catch (err) {
      throw _relayOpError(err, {});
    }
  }

  return { readOrgs };
}

module.exports = { make };
