'use strict';

// Fixture: the same cloud-session, except `restore` performs its relay call
// with no classification at all. This is the defect the second inventoried file
// exists to catch — before the boundary was traced, this call was invisible.
// Parse-only — never required or executed.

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
    return sb.auth.setSession({
      access_token: stored.access_token,
      refresh_token: stored.refresh_token,
    });
  }

  return { getClient, restore };
}

module.exports = { createCloudSession };
