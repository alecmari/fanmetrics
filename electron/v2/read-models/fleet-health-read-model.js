'use strict';

// Admin "Fleet" view (DESIGN-SPEC §4.9 data side, B5).
//
// loadFleetHealth({ db, meshHealth, nowMs }) → { devices: FleetDeviceVM[] }
// composes THREE local sources into one per-device row for the admin fleet
// screen:
//   - sync_peers (032_mesh_meta.sql)              → label, lastSeen, schemaVersion, revoked
//   - connection_freshness (034_mesh_freshness.sql) → per-peer platform_key
//     coverage counts (how many connections THIS peer has heartbeat-reported)
//   - loadMeshHealth() (mesh-health-read-model.js)  → online/degraded/silent
//     status per peer (folds in cross-peer liveness + local mesh errors)
//
// READ-ONLY. This module never writes, never reaches the relay directly (it
// takes an already-computed `meshHealth` VM, exactly like mesh-health-read-
// model.js takes an injected `relay` — no coupling to relay-client.js here).
//
// House conventions (match mesh-health-read-model.js / freshness-board-read-
// model.js):
//   - Honest empty: no DB / no peers → { devices: [] }, never throws.
//   - peerLabel is user/peer-supplied — returned RAW; renderer escapeHtml's it.
//   - Self (this device) IS included in the fleet list (unlike the cross-peer
//     mesh-health lane) — an admin fleet view should show every device,
//     including the one it's running on.

const { getDbSafe } = require('../db/helpers/db-safe');
const { getBaseService } = require('../db/helpers/base-platform');

const EMPTY_FLEET = Object.freeze({ devices: Object.freeze([]) });

function _tryDb(db) {
  if (db) return db;
  try { return getDbSafe(); } catch (_) { return null; }
}

function _selfPeerId(db) {
  try {
    const row = db.prepare("SELECT peer_id FROM sync_local_identity WHERE id = 'self'").get();
    return row ? row.peer_id : null;
  } catch (_) {
    return null;
  }
}

function _readPeers(db) {
  try {
    return db.prepare(
      'SELECT peer_id, org_id, device_label, schema_version, last_seen_at, first_seen_at, is_current_member, revoked_at FROM sync_peers'
    ).all();
  } catch (_) {
    return [];
  }
}

// One row per (peer_id, base_platform) with a DISTINCT count of CONNECTIONS
// (account_id + platform_key pairs) that peer has ever reported a heartbeat
// for — "platform-coverage counts" per the brief. Deliberately coarse
// (base_platform, not platform_key) so e.g. two Instagram accounts fold into
// one 'instagram' bucket while still counting as 2 connections within it.
// MUST distinct on (account_id, platform_key) — NOT on platform_key alone —
// or two different artists on the same base platform undercount to 1.
function _readPlatformCoverageByPeer(db) {
  const out = new Map(); // peer_id -> Map(base_platform -> count)
  let rows = [];
  try {
    rows = db.prepare(
      'SELECT DISTINCT peer_id, account_id, platform_key, base_platform FROM connection_freshness'
    ).all();
  } catch (_) {
    rows = [];
  }
  for (const r of rows) {
    const base = r.base_platform || getBaseService(r.platform_key) || 'unknown';
    if (!out.has(r.peer_id)) out.set(r.peer_id, new Map());
    const perBase = out.get(r.peer_id);
    perBase.set(base, (perBase.get(base) || 0) + 1);
  }
  return out;
}

function _statusForPeer({ peerId, revoked, meshHealthByPeer, selfPeerId }) {
  if (revoked) return 'revoked';
  if (peerId === selfPeerId) return 'ok'; // this device is trivially "online" to itself
  const mh = meshHealthByPeer.get(peerId);
  return mh ? mh.status : 'silent'; // no cross-peer liveness data at all → unseen/silent
}

/**
 * @param {object}   opts
 * @param {object}   [opts.db]          - injected db (defaults to getDbSafe())
 * @param {object}   [opts.meshHealth]  - a MeshHealthVM from loadMeshHealth() (optional)
 * @returns {{ devices: Array }}
 */
function loadFleetHealth(opts = {}) {
  const { db: injectedDb = null, meshHealth = null } = opts || {};
  const db = _tryDb(injectedDb);
  if (!db) return { devices: [] };

  const selfPeerId = _selfPeerId(db);
  const peers = _readPeers(db);
  if (!peers.length) return { devices: [] };

  const coverageByPeer = _readPlatformCoverageByPeer(db);

  const meshHealthByPeer = new Map();
  if (meshHealth && Array.isArray(meshHealth.peers)) {
    for (const p of meshHealth.peers) {
      if (p && p.peerId != null) meshHealthByPeer.set(String(p.peerId), p);
    }
  }

  const devices = peers.map((p) => {
    const revoked = p.revoked_at != null || Number(p.is_current_member) === 0;
    const perBase = coverageByPeer.get(p.peer_id) || new Map();
    const platformCoverage = Object.fromEntries(perBase.entries());
    return {
      peerId: p.peer_id,
      label: p.device_label || null,
      isSelf: p.peer_id === selfPeerId,
      lastSeen: p.last_seen_at || null,
      firstSeen: p.first_seen_at || null,
      schemaVersion: p.schema_version != null ? Number(p.schema_version) : null,
      status: _statusForPeer({ peerId: p.peer_id, revoked, meshHealthByPeer, selfPeerId }),
      revoked,
      platformCoverage,
    };
  });

  // Self first (if present), then newest-seen first — a stable, useful default
  // ordering for an admin scanning a small roster.
  devices.sort((a, b) => {
    if (a.isSelf !== b.isSelf) return a.isSelf ? -1 : 1;
    const at = Date.parse(a.lastSeen || '') || 0;
    const bt = Date.parse(b.lastSeen || '') || 0;
    return bt - at;
  });

  return { devices };
}

module.exports = { loadFleetHealth, EMPTY_FLEET };
