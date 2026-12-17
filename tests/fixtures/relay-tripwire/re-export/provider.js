'use strict';

// Fixture: the module that PROVES the provenance — `mint` is a client factory
// because of what it does, not what it is called.
// Parse-only — never required or executed.

const { createClient } = require('@supabase/supabase-js');

function mint() {
  return createClient('https://relay.invalid', 'anon');
}

module.exports = { mint };
