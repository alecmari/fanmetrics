'use strict';

// Fixture: an inventoried cloud-session that MINTS the client and performs one
// relay call of its own, routed. Parse-only — never required or executed.

function createCloudSession({ secretStore } = {}) {
  let _cachedSupabase = null;

  function getClient() {
    if (_cachedSupabase) return _cachedSupabase;
    const { createClient } = require('@supabase/supabase-js');
    _cachedSupabase = createClient('https://relay.invalid', 'anon', {
      auth: { persistSession: false, autoRefreshToken: true },
    });
    return _cachedSupabase;
  }

  async function restore(sb) {
    if (!sb || !sb.auth) return null;
    const stored = secretStore ? secretStore.getEntry('team', 'authSession') : null;
    if (!stored) return null;
    try {
      return await sb.auth.setSession({
        access_token: stored.access_token,
        refresh_token: stored.refresh_token,
      });
    } catch (err) {
      throw _relayOpError(err, {});
    }
  }

  return { getClient, restore };
}

module.exports = { createCloudSession };
