'use strict';

// Relay health & per-peer sync-error lane (Phase 7 §11).
//
// loadMeshHealth({ relay, peerLiveness, nowSyncedIso, silentDays }) → MeshHealthVM
// folds TWO sources into one view:
//   - LOCAL mesh diagnostics — this peer's own E_MESH_* / mesh-source rows in
//     health_events (reused via loadRecentHealthEvents; health_events is on the
//     NEVER-SYNC list, so a peer only ever sees its OWN failures locally).
//   - LOCAL peer roster — sync_peers (032) for label + revocation; the SELF peer
//     (sync_local_identity) is excluded from the cross-peer lane.
//   - INJECTED cross-peer liveness + relay status — owned by the transport/relay
//     section (Phase 5); the Phase 6 controller passes them in from the relay
//     client. We NEVER query the relay here (no coupling to relay-client.js).
//
// House conventions (match the other read-models):
//   - getDbSafe() swallows a missing/un-bootstrapped DB; never throws.
//   - Honest empty: no DB / no peers / no errors → empty arrays, not null.
//   - peerLabel + message are user/peer-supplied → returned RAW; the renderer
//     escapeHtml's them (§11.4).
//
// SYNCED-CLOCK SEAM (§5): nowSyncedIso is INJECTED. electron/shared/sync-clock.js
// (the relay Date-header authority, re-homed there when FU-SY-4 excised
// electron/mesh/**) is not imported here; absent an injected value we fall back
// to OS clock (still canonical ISO).

const { getDbSafe } = require('../db/helpers/db-safe');
const { loadRecentHealthEvents } = require('../write-models/health-events');

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_SILENT_DAYS = 3;

// Mesh diagnostics live under these health_events.source values (§11.3:
// 'mesh-relay' / 'mesh-merge' / 'mesh-clock') OR carry an E_MESH_* error code
// (the merge engine records source 'mesh'). Anything else is unrelated and must
// NOT appear in the mesh health lane.
function isMeshHealthRow(row) {
  if (!row) return false;
  const src = String(row.source || '');
  const code = String(row.errorCode || '');
  return src === 'mesh' || src.startsWith('mesh-') || code.startsWith('E_MESH_');
}

function defaultRelay() {
  return { online: false, lastReachableSyncedAt: null, pausedSuspected: false, budget: null };
}

function ageDays(fromIso, nowMs) {
  const t = Date.parse(fromIso);
  if (!Number.isFinite(t)) return Infinity;
  return (nowMs - t) / DAY_MS;
}

// status: 'revoked' (ex-teammate) | 'degraded' (last push carried an error) |
// 'silent' (no push in > silentDays, or never pushed) | 'ok'. Order is
// load-bearing — revoked wins, then an explicit error, then staleness.
function peerStatus({ revoked, lastError, lastPushSyncedAt, nowMs, silentDays }) {
  if (revoked) return 'revoked';
  if (lastError) return 'degraded';
  if (!lastPushSyncedAt || ageDays(lastPushSyncedAt, nowMs) > silentDays) return 'silent';
  return 'ok';
}

function loadMeshHealth(opts = {}) {
  const {
    relay = null,
    peerLiveness = [],
    nowSyncedIso = new Date().toISOString(),
    silentDays = DEFAULT_SILENT_DAYS,
  } = opts || {};

  const parsedNow = Date.parse(nowSyncedIso);
  const nowMs = Number.isFinite(parsedNow) ? parsedNow : Date.now();

  // --- local mesh errors (this peer's own diagnostics; unacked, newest-first) ---
  const allEvents = loadRecentHealthEvents({ includeAcknowledged: false }) || [];
  const localErrors = allEvents.filter(isMeshHealthRow);

  // --- cross-peer liveness map (injected from the relay) ---
  const livenessByPeer = new Map();
  for (const l of Array.isArray(peerLiveness) ? peerLiveness : []) {
    if (l && l.peerId != null) livenessByPeer.set(String(l.peerId), l);
  }

  // --- peer roster (local sync_peers, excluding self) ---
  const peers = [];
  const db = getDbSafe();
  if (db) {
    let selfPeerId = null;
    try {
      const self = db.prepare("SELECT peer_id FROM sync_local_identity WHERE id = 'self'").get();
      selfPeerId = self ? self.peer_id : null;
    } catch (_) { /* table may be absent pre-pairing */ }

    let roster = [];
    try {
      roster = db.prepare(
        'SELECT peer_id, device_label, last_seen_at, is_current_member, revoked_at FROM sync_peers'
      ).all();
    } catch (_) { roster = []; }

    for (const p of roster) {
      if (selfPeerId != null && p.peer_id === selfPeerId) continue; // cross-peer lane
      const live = livenessByPeer.get(String(p.peer_id)) || {};
      const revoked = p.revoked_at != null || Number(p.is_current_member) === 0;
      const lastPushSyncedAt = live.lastPushSyncedAt || null;
      const lastError = live.lastError || null;
      peers.push({
        peerId: p.peer_id,
        peerLabel: p.device_label || null,
        online: !!live.online,
        lastPushSyncedAt,
        lastPullSyncedAt: live.lastPullSyncedAt || null,
        appVersion: live.appVersion || null,
        status: peerStatus({ revoked, lastError, lastPushSyncedAt, nowMs, silentDays }),
        lastError,
      });
    }
  }

  return {
    relay: { ...defaultRelay(), ...(relay || {}) },
    peers,
    localErrors,
    generatedSyncedAt: nowSyncedIso,
  };
}

module.exports = { loadMeshHealth, isMeshHealthRow };
