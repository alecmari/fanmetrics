'use strict';

// 1.7 (U0b): who adds / deletes a file on THIS Mac (files addedBy / deletedBy).
//
// The team label for this Mac is deviceLabels[<this Mac's devices.id>], where
// the id is the heartbeat's own device_touch answer (status().heartbeat.deviceId).
// It is never status().writerLabel: that is the signer of the newest APPLIED
// edition, read from receiver state that survives on disk, so after a writer
// handoff it names the previous writer (critic U0b-C2-1).
// Falls back to the macOS account name, else null. Never another device's label.

const MAX = 120;

function _clean(v) {
  return typeof v === 'string' && v.trim() ? v.trim().slice(0, MAX) : null;
}

function _defaultOsUser() {
  try { return require('os').userInfo().username; } catch (_) { return null; }
}

/**
 * @param {object} st   edition-sync status() ({ heartbeat, deviceLabels, ... }), or {}.
 * @param {{ osUser?: () => string|null }} [opts]
 * @returns {string|null}
 */
function v17ActorName(st, opts = {}) {
  try {
    const selfId = st && st.heartbeat && typeof st.heartbeat.deviceId === 'string' ? st.heartbeat.deviceId : null;
    const labels = st && st.deviceLabels && typeof st.deviceLabels === 'object' ? st.deviceLabels : null;
    if (selfId && labels && Object.prototype.hasOwnProperty.call(labels, selfId)) {
      const own = _clean(labels[selfId]);
      if (own) return own;
    }
  } catch (_) { /* fall through */ }
  try {
    const osUser = typeof opts.osUser === 'function' ? opts.osUser : _defaultOsUser;
    return _clean(osUser());
  } catch (_) { return null; }
}

module.exports = { v17ActorName };
