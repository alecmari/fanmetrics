'use strict';

// Fixture: the consumer half. The client is constructed on the other side of a
// module boundary, so every site below is only visible if provenance is traced
// across that boundary. Parse-only — never required or executed.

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
