'use strict';

// Fixture: the module that PROVES the provenance every proxy in this directory
// either carries or drops — `mint` is a client factory because of what it does.
// Parse-only — never required or executed.

const { createClient } = require('@supabase/supabase-js');

function mint() {
  return createClient('https://relay.invalid', 'anon');
}

module.exports = { mint };
