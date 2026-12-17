'use strict';

const { getDbSafe } = require('../db/helpers/db-safe');
const { nowIso } = require('../db/helpers/timestamps');

// Org identity + minimal roles (migration 040, DESIGN-SPEC §4.8/§4.9
// foundation). No existing organizations write-model existed before this file
// (grepped electron/v2/write-models/ first) — organizations rows were only
// ever upserted inline wherever accounts.json's org linkage was mirrored.
// This file is additive: it does not replace that path, it only adds the two
// new identity columns (avatar_path, accent) and the org_members roster.
//
// LOCAL-ONLY, NOT MESH-SYNCED: grepped 031_mesh_provenance.sql before writing
// this — organizations was never added to that migration's origin_peer_id /
// sync_updated_at / sync_synced_at attribution list, unlike personas/releases/
// goals/etc. So these writes stay local-only here; no sync_updated_at is
// stamped, and no mesh-merge conflict logic is invoked. If organizations ever
// becomes mesh-synced, whoever does that should extend both this file and
// org_members together, not just one.
//
// ROLE ENFORCEMENT: setMemberRole() mirrors the CHECK(role IN ('admin',
// 'member')) constraint in app code so a caller gets an early, clear
// { ok: false } instead of a thrown SQLITE_CONSTRAINT from deep inside a
// transaction. The DB-level CHECK remains the actual backstop (defense in
// depth) — this validation is a courtesy, not a replacement for it.

const VALID_ROLES = new Set(['admin', 'member']);

/**
 * Additive partial-update of an organization's identity fields. Never nulls
 * out a field the caller didn't pass — mirrors the COALESCE pattern used
 * elsewhere in the house write-models (e.g. accounts.json partial merges):
 * an omitted (undefined) field keeps its current DB value; passing an
 * explicit `null` for a nullable field IS honored (that's a deliberate clear,
 * not an omission) via SQL COALESCE(?, current) — so to make "clear this
 * field" work with COALESCE we read the existing row first and only fall
 * back to it for fields that are `undefined`, not for fields explicitly set
 * to `null`.
 *
 * @param {object} opts
 * @param {string}  opts.orgId       - organization id (required; must already exist)
 * @param {string} [opts.name]       - new display name (omit to leave unchanged)
 * @param {string} [opts.avatarPath] - new avatar path (omit to leave unchanged; pass null to clear)
 * @param {string} [opts.accent]    - new accent color token (omit to leave unchanged; pass null to clear)
 * @returns {{ok:true,id:string}|{ok:false,reason:string}|null} null when SQLite unavailable
 */
function setOrgIdentity({ orgId, name, avatarPath, accent } = {}) {
  const db = getDbSafe();
  if (!db) return null;
  if (!orgId) return { ok: false, reason: 'missing-org-id' };

  const existing = db.prepare(
    'SELECT id, name, avatar_path, accent FROM organizations WHERE id = ?'
  ).get(orgId);
  if (!existing) return { ok: false, reason: 'not-found' };

  const nextName = name === undefined ? existing.name : name;
  const nextAvatarPath = avatarPath === undefined ? existing.avatar_path : avatarPath;
  const nextAccent = accent === undefined ? existing.accent : accent;

  db.prepare(`
    UPDATE organizations
       SET name = ?, avatar_path = ?, accent = ?, updated_at = ?
     WHERE id = ?
  `).run(nextName, nextAvatarPath, nextAccent, nowIso(), orgId);

  return { ok: true, id: orgId };
}

/**
 * Upsert (set-or-change) a member's role within an org. CHECK-mirrored:
 * rejects anything outside ('admin', 'member') before touching SQLite, same
 * invariant the CHECK constraint enforces at the DB level.
 *
 * @param {object} opts
 * @param {string} opts.orgId
 * @param {string} opts.peerId
 * @param {string} opts.role  - 'admin' | 'member'
 * @param {string} [opts.addedAt] - ISO timestamp (nowIso() when omitted; only
 *   used on first insert — an existing row's added_at is preserved on a role
 *   change, since added_at records when the peer JOINED the org, not when
 *   their role last changed).
 * @returns {{ok:true,orgId:string,peerId:string,role:string}|{ok:false,reason:string}|null}
 */
function setMemberRole({ orgId, peerId, role, addedAt } = {}) {
  const db = getDbSafe();
  if (!db) return null;
  if (!orgId || !peerId) return { ok: false, reason: 'missing-args' };
  if (!VALID_ROLES.has(role)) return { ok: false, reason: 'invalid-role' };

  const added = addedAt || nowIso();
  db.prepare(`
    INSERT INTO org_members (org_id, peer_id, role, added_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(org_id, peer_id) DO UPDATE SET
      role = excluded.role
  `).run(orgId, peerId, role, added);

  return { ok: true, orgId, peerId, role };
}

module.exports = { setOrgIdentity, setMemberRole, VALID_ROLES };
