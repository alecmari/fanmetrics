'use strict';

// Fixture: an UNINVENTORIED module that happens to export a name from the seed
// set. It is never added to the inventory in the test — it stands for any module
// the derivation has not read. Parse-only — never required or executed.

function createClient() {
  return {
    from: () => ({ select: async () => ({ data: [], error: null }) }),
  };
}

module.exports = { createClient };
