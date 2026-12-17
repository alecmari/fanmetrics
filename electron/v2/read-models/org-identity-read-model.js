'use strict';

// Org identity read model (S8 D2, DESIGN-SPEC §4.8 Settings → Organization
// mini-route). Backs ORG.IDENTITY_GET and is reused by the ORG.IDENTITY_SET /
// ORG.AVATAR_PICK handlers to resolve "the org" before writing to it.
//
// THE ORG-RESOLUTION PROBLEM: there is no single always-populated "current
// org" pointer in this schema. organizations rows are ONLY ever created by
// electron/team/controller.js's _insertOrgRows, which fires the first time a
// device completes _finalizePairing (create-org or join-org) — see that
// file's header. A fresh, never-paired, single-user app therefore has ZERO
// rows in `organizations`. This mirrors exactly the single-user rule
// _org-role.js already documents for roles: pre-mesh, there is no org
// concept to speak of yet, and this read model must say so honestly rather
// than fabricate one.
//
// RESOLUTION ORDER (first match wins):
//   1. sync_local_identity.org_id (this device's own mesh-assigned org — the
//      authoritative pointer once mesh has ever been initialized on this
//      device, matching how _org-role.js resolves peer_id).
//   2. The first non-null accounts.organization_id (a DB that has organization-
//      linked accounts but, for whatever reason, no local mesh identity row —
//      defensive fallback, should be rare in practice).
//   3. The first row in `organizations` by created_at (last-resort fallback
//      for a DB with an org row but no accounts linked to it yet).
//   4. null — no org exists on this device at all. IDENTITY_GET returns
//      { ok: true, org: null } (never an error — an honest "nothing to show
//      yet" state, exactly like the workspace read model's empty-DB branch).
//
// READ-ONLY. Never writes. Never throws — every SELECT is guarded the same
// way _org-role.js guards its table-existence checks (pre-migration-040 DBs
// must not crash this read model either).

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

function _resolveOrgId(db) {
  if (_tableExists(db, 'sync_local_identity')) {
    try {
      const row = db.prepare("SELECT org_id FROM sync_local_identity WHERE id = 'self'").get();
      if (row && row.org_id) return row.org_id;
    } catch (_) { /* fall through */ }
  }

  if (_tableExists(db, 'accounts')) {
    try {
      const row = db.prepare(
        'SELECT organization_id FROM accounts WHERE organization_id IS NOT NULL ORDER BY created_at LIMIT 1'
      ).get();
      if (row && row.organization_id) return row.organization_id;
    } catch (_) { /* fall through */ }
  }

  if (_tableExists(db, 'organizations')) {
    try {
      const row = db.prepare('SELECT id FROM organizations ORDER BY created_at LIMIT 1').get();
      if (row && row.id) return row.id;
    } catch (_) { /* fall through */ }
  }

  return null;
}

/**
 * Resolve the org row this device should read/write, or null if none exists
 * yet. Exported separately from loadOrgIdentity so the IDENTITY_SET /
 * AVATAR_PICK handlers can resolve the same orgId without re-deriving the
 * logic (and without a round-trip through the full VM shape).
 *
 * @param {object} db
 * @returns {string|null}
 */
function resolveCurrentOrgId(db) {
  if (!db) return null;
  return _resolveOrgId(db);
}

/**
 * @param {object} [opts]
 * @param {object} [opts.db] - injected db (defaults to db-safe's getDbSafe())
 * @returns {{ ok: true, org: { id, name, avatarPath, accent } | null }}
 */
function loadOrgIdentity(opts = {}) {
  const { db: injectedDb = null } = opts || {};
  let db = injectedDb;
  if (!db) {
    try { db = require('../db/helpers/db-safe').getDbSafe(); } catch (_) { db = null; }
  }
  if (!db) return { ok: true, org: null };

  const orgId = _resolveOrgId(db);
  if (!orgId) return { ok: true, org: null };

  try {
    const row = db.prepare(
      'SELECT id, name, avatar_path, accent FROM organizations WHERE id = ?'
    ).get(orgId);
    if (!row) return { ok: true, org: null };
    return {
      ok: true,
      org: {
        id: row.id,
        name: row.name,
        avatarPath: row.avatar_path ?? null,
        accent: row.accent ?? null,
      },
    };
  } catch (_) {
    return { ok: true, org: null };
  }
}

module.exports = { loadOrgIdentity, resolveCurrentOrgId };
