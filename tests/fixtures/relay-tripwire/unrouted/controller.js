'use strict';

// Fixture: the consumer is identical to `routed/controller.js`. Only the module
// on the other side of the boundary differs, so a red result here is a finding
// about the SECOND inventoried file. Parse-only — never required or executed.

const cloudSession = require('./cloud-session').createCloudSession({ secretStore: null });

function make() {
  function _getSupabase() {
    return cloudSession.getClient();
  }

  async function _restoreSession(sb) {
    await cloudSession.restore(sb);
    return sb;
  }

  async function readOrgs() {
    const supabase = _getSupabase();
    await _restoreSession(supabase);
    try {
      return await supabase.from('orgs').select('id');
    } catch (err) {
      throw _relayOpError(err, {});
    }
  }

  return { readOrgs };
}

module.exports = { make };
