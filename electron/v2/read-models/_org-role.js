'use strict';

// Shared local-role resolver for org identity + minimal roles (migration 040,
// DESIGN-SPEC §4.8/§4.9 foundation). This module answers ONE question — "what
// role does THIS device act as, locally, right now?" — and nothing else. It
// does not know about IPC, does not enforce anything by itself, and does not
// reach across peers.
//
// SECURITY STANCE: resolveLocalRole() is a LOCAL, ADVISORY signal for gating
// UI (e.g. hiding an "Invite" or "Remove member" action from a non-admin).
// It is NOT the enforcement boundary. The actual security boundary is
// SERVER-SIDE at the IPC handler level (S8, downstream of this migration) —
// every mutating handler that only an admin should be able to invoke MUST
// re-check the caller's role against org_members itself (or reject when the
// mesh says the caller isn't the admin), because a compromised/patched
// renderer could call resolveLocalRole() and get a stale or spoofed answer.
// This module exists so that check has one shared, correct implementation to
// call from both the UI-gating path and (eventually) the handler-gating path
// — not so the handler can skip its own check.
//
// THE SINGLE-USER RULE (mirrors the comment in
// electron/v2/db/schema/040_org_identity_roles.sql — read that file's header
// first): an EMPTY org_members table means single-user mode, and this device
// reads as 'admin'. Rationale: before the mesh (Team/Devices) is initialized
// there are no peers to be confused about, and a lockout with no recovery
// device would be strictly worse than defaulting to admin. Once org_members
// has rows (mesh has been initialized and at least the seed admin row from
// migration 040 exists), the table is authoritative: this device's own
// peer_id (from sync_local_identity) is looked up and its role wins. If this
// device's peer_id is present as 'member', it reads as 'member' — even
// though it will almost always ALSO be true that other rows exist. If this
// device's peer_id is present as 'admin', it reads as 'admin'. If org_members
// is non-empty but this device's peer_id has no row at all (e.g. a device
// that was removed from the org, or a race before its own seed row landed),
// this resolver falls back to 'member' — the safe, least-privileged answer;
// it never invents admin for a peer_id absent from a non-empty table.
//
// DEFENSIVE PRE-040 CASE: on a DB that has not yet applied migration 040 (or
// 032, which introduces sync_local_identity), org_members / sync_local_identity
// may not exist yet. Reading from a missing table would throw; instead this
// resolver treats "table absent" the same as "table empty" and returns
// 'admin' — a DB that predates this concept entirely must never be able to
// lock its own (necessarily single) user out.

const ROLE_ADMIN = 'admin';
const ROLE_MEMBER = 'member';

function _tableExists(db, name) {
  try {
    const row = db.prepare(
      "SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name = ?"
    ).get(name);
    return !!row;
  } catch (_) {
    return false;
  }
}

/**
 * Resolve the role this local device should act as.
 *
 * @param {object} db - an open v2 SQLite connection (e.g. from getDbSafe()/getDb())
 * @returns {'admin'|'member'} — see module header for the exact rule.
 */
function resolveLocalRole(db) {
  if (!db) return ROLE_ADMIN; // defensive: no DB at all, never lock out.

  if (!_tableExists(db, 'org_members') || !_tableExists(db, 'sync_local_identity')) {
    // Pre-040 (or pre-032) DB — the concept doesn't exist yet on this schema.
    return ROLE_ADMIN;
  }

  const countRow = db.prepare('SELECT COUNT(*) AS n FROM org_members').get();
  const memberCount = countRow ? countRow.n : 0;
  if (memberCount === 0) {
    // Single-user rule: empty table === single-user mode === admin.
    return ROLE_ADMIN;
  }

  const self = db.prepare("SELECT peer_id FROM sync_local_identity WHERE id = 'self'").get();
  if (!self || !self.peer_id) {
    // Mesh has members recorded but this device has no local identity yet
    // (shouldn't normally happen once org_members is non-empty, since the
    // seed row in 040 is derived FROM sync_local_identity — but stay
    // conservative rather than assume admin for an unidentified device).
    return ROLE_MEMBER;
  }

  const row = db.prepare(
    'SELECT role FROM org_members WHERE peer_id = ? LIMIT 1'
  ).get(self.peer_id);

  if (!row) {
    // This device's peer_id has no row in a non-empty table (removed member,
    // or a race before its own seed landed) — least-privileged fallback.
    return ROLE_MEMBER;
  }

  return row.role === ROLE_ADMIN ? ROLE_ADMIN : ROLE_MEMBER;
}

module.exports = { resolveLocalRole, ROLE_ADMIN, ROLE_MEMBER };
