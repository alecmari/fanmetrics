'use strict';

// Fixture: a local module whose export is NAMED `createClient` — the evasion the
// seed set used to admit, because it matched the name without regard to the
// module it came from. Nothing here mints a Supabase client.
// Parse-only — never required or executed.

function createClient() {
  return {
    from: () => ({ select: async () => ({ data: [], error: null }) }),
  };
}

module.exports = { createClient };
