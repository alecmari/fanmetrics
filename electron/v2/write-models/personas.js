'use strict';

const crypto = require('crypto');
const { getDbSafe } = require('../db/helpers/db-safe');
const { nowIso } = require('../db/helpers/timestamps');
const { jsonStringify } = require('../db/helpers/json');
const { withTransaction } = require('../db/index');
const { insertCorrectionRow } = require('./corrections');

function _correctionsReady(db) {
  try {
    return Boolean(db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'corrections'").get());
  } catch (_) { return false; }
}

// Personas are SQLite-native (no JSON source of truth). Writes are parameterized
// and, where multi-statement, wrapped in withTransaction() for all-or-nothing
// replication. Every function early-returns null when SQLite never bootstrapped
// so a DB failure never breaks the rest of the app. Callers serialize via
// withLock(LOCK_PERSONAS(accountId)) before invoking these.

/**
 * Upsert a persona for an account. Identity is (account_id, name) — passing an
 * existing name updates that persona rather than creating a duplicate. On a
 * fresh insert a UUID id is generated; created_at is preserved across upserts.
 *
 * `isPrimary` is OPTIONAL and tri-state: `true`/`false` sets is_primary
 * explicitly; `undefined` (the key omitted entirely, e.g. a rename payload of
 * `{ name }` with no isPrimary) means "don't touch it" — the existing row's
 * is_primary is preserved on update, and a fresh insert defaults to false
 * (SETT-01: a rename must never silently flip is_primary to 0).
 *
 * Returns { ok, id, isPrimary } or null when SQLite is unavailable.
 */
function upsertPersona({ id, accountId, name, isPrimary, payload = {}, createdAt, updatedAt }) {
  const db = getDbSafe();
  if (!db) return null;
  if (!accountId || !name) return null;

  const now = nowIso();
  const created = createdAt || now;
  const updated = updatedAt || now;

  // Resolve the id deterministically: an explicit id wins; otherwise reuse the
  // existing persona for (account_id, name); otherwise mint a new UUID. This
  // keeps upsert-by-name stable without relying on ON CONFLICT to return the id.
  let personaId = id || null;
  if (!personaId) {
    const existing = db.prepare(
      'SELECT id FROM personas WHERE account_id = ? AND name = ?'
    ).get(accountId, name);
    personaId = existing ? existing.id : crypto.randomUUID();
  }

  // #14: if this id already exists, route through a primary-key UPDATE. A rename
  // keeps `id` and changes `name`, so the INSERT...ON CONFLICT(account_id, name)
  // path below would NOT see a (account_id, name) conflict and would instead collide
  // on the `id` PRIMARY KEY -> "UNIQUE constraint failed: personas.id" (rename was
  // structurally impossible). UPDATE-by-id fixes that. The UNIQUE(account_id, name)
  // index still guards renaming onto another persona's name (surfaced as a constraint
  // error to the caller). CREATE passes a fresh uuid, which never matches here, so the
  // INSERT/upsert-by-name path below is preserved unchanged.
  const existingById = db.prepare('SELECT id, is_primary FROM personas WHERE id = ?').get(personaId);
  if (existingById) {
    // SETT-01: isPrimary undefined => preserve the row's current value instead
    // of coercing to false (a rename payload of { name } must not demote the
    // PRIMARY persona).
    const nextIsPrimary = isPrimary === undefined ? existingById.is_primary === 1 : isPrimary;
    db.prepare(`
      UPDATE personas
         SET name = ?, is_primary = ?, payload_json = ?, updated_at = ?
       WHERE id = ?
    `).run(name, nextIsPrimary ? 1 : 0, jsonStringify(payload), updated, personaId);
    return { ok: true, id: personaId, isPrimary: nextIsPrimary };
  }

  // Upsert-by-name: preserve the existing row's is_primary on conflict when
  // isPrimary was omitted (same tri-state rule as above); default to false on
  // a genuinely fresh insert.
  const existingByName = db.prepare(
    'SELECT is_primary FROM personas WHERE account_id = ? AND name = ?'
  ).get(accountId, name);
  const insertIsPrimary = isPrimary === undefined ? false : isPrimary;
  const conflictIsPrimary = isPrimary === undefined
    ? (existingByName ? existingByName.is_primary === 1 : false)
    : isPrimary;

  db.prepare(`
    INSERT INTO personas (id, account_id, name, is_primary, payload_json, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(account_id, name) DO UPDATE SET
      is_primary   = ?,
      payload_json = excluded.payload_json,
      updated_at   = excluded.updated_at
  `).run(
    personaId, accountId, name, insertIsPrimary ? 1 : 0, jsonStringify(payload), created, updated,
    conflictIsPrimary ? 1 : 0,
  );

  return { ok: true, id: personaId, isPrimary: existingByName ? conflictIsPrimary : insertIsPrimary };
}

/**
 * Delete a persona. account_platforms.persona_id is ON DELETE SET NULL, so the
 * platform accounts survive and fall back to the unassigned/primary bucket.
 * releases.persona_id is also SET NULL, preserving the release.
 *
 * NAV-3: the delete is scoped by account_id (a persona id from another tenant
 * can never be deleted) and refuses to remove the PRIMARY persona (which would
 * orphan the account's platform assignments). Pass accountId from the handler.
 */
function deletePersona({ id, accountId = null }) {
  const db = getDbSafe();
  if (!db || !id) return null;
  // Resolve the row scoped to its account so a cross-tenant id can't match.
  const row = accountId
    ? db.prepare('SELECT is_primary FROM personas WHERE id = ? AND account_id = ?').get(id, accountId)
    : db.prepare('SELECT is_primary FROM personas WHERE id = ?').get(id);
  if (!row) return { ok: false, removed: 0, error: 'Persona not found' };
  if (row.is_primary === 1) {
    return { ok: false, removed: 0, error: 'Cannot delete the primary persona' };
  }
  const result = accountId
    ? db.prepare('DELETE FROM personas WHERE id = ? AND account_id = ?').run(id, accountId)
    : db.prepare('DELETE FROM personas WHERE id = ?').run(id);
  return { ok: true, removed: result.changes };
}

/**
 * Assign (or clear) a platform account's persona. personaId = null clears it
 * (moves the platform back to the unassigned/primary bucket). Verifies the
 * platform row exists; returns { ok:false } if not so callers can detect a
 * stale id rather than silently no-op.
 */
function assignPlatformToPersona({ accountId, platformKey, personaId = null }) {
  const db = getDbSafe();
  if (!db || !accountId || !platformKey) return null;
  // 2026-09-25 optimize-16 w1e (u15): the persona must belong to THIS artist.
  // The FK only proves the persona exists somewhere, so a stale id (e.g. an
  // Undo pressed after another artist's sheet opened) could otherwise file one
  // artist's account under another artist's persona.
  if (personaId != null) {
    const owned = db.prepare('SELECT 1 FROM personas WHERE id = ? AND account_id = ?').get(personaId, accountId);
    if (!owned) return { ok: false, changed: 0, reason: 'persona-not-owned', error: 'That persona belongs to a different artist.' };
  }
  // D18 (2026-09-27, migration 063): a real move is recorded in the corrections
  // ledger in the SAME transaction, so the move and its record land together.
  return withTransaction((tx) => {
    const before = tx.prepare('SELECT persona_id FROM account_platforms WHERE account_id = ? AND platform_key = ?')
      .get(accountId, platformKey);
    const result = tx.prepare(`
      UPDATE account_platforms
         SET persona_id = ?, updated_at = ?
       WHERE account_id = ? AND platform_key = ?
    `).run(personaId, nowIso(), accountId, platformKey);
    const fromPersonaId = before ? (before.persona_id || null) : null;
    if (result.changes > 0 && fromPersonaId !== (personaId || null) && _correctionsReady(tx)) {
      insertCorrectionRow(tx, {
        kind: 'persona_move', accountId, platformKey, metric: 'persona',
        payload: { fromPersonaId, toPersonaId: personaId || null },
      });
    }
    return { ok: result.changes > 0, changed: result.changes };
  });
}

/**
 * Idempotent, guarded one-shot backfill (needs JS for UUIDs, so it cannot be
 * pure-SQL in the migration). Safe to run on every boot:
 *   (a) ensures exactly one is_primary=1 persona per account — SKIPS any
 *       account that already has a primary persona (re-run = no-op);
 *   (b) assigns every account_platforms row with NULL persona_id to its
 *       account's primary persona.
 * Wrapped in withTransaction() so a partial failure rolls back cleanly. Intended
 * to be called once from the app's DB-bootstrap path (after bootstrap()), guarded
 * by the checks below — not from the SQL migration.
 */
function backfillPersonas({ defaultNameFor } = {}) {
  const db = getDbSafe();
  if (!db) return null;

  return withTransaction(() => {
    const now = nowIso();
    // Only live (non-archived) accounts get a primary persona; archived ones
    // keep their historical rows untouched.
    const accounts = db.prepare(
      'SELECT id, name FROM accounts WHERE archived_at IS NULL'
    ).all();

    const findPrimary = db.prepare(
      'SELECT id FROM personas WHERE account_id = ? AND is_primary = 1 LIMIT 1'
    );
    const insertPersona = db.prepare(`
      INSERT INTO personas (id, account_id, name, is_primary, payload_json, created_at, updated_at)
      VALUES (?, ?, ?, 1, '{}', ?, ?)
      ON CONFLICT(account_id, name) DO NOTHING
    `);
    const assignNulls = db.prepare(`
      UPDATE account_platforms
         SET persona_id = ?, updated_at = ?
       WHERE account_id = ? AND persona_id IS NULL
    `);

    let createdPersonas = 0;
    let assignedPlatforms = 0;

    for (const account of accounts) {
      // (a) Guard: skip accounts that already have a primary persona.
      let primary = findPrimary.get(account.id);
      if (!primary) {
        const name = (typeof defaultNameFor === 'function' && defaultNameFor(account))
          || account.name
          || 'Primary';
        const personaId = crypto.randomUUID();
        insertPersona.run(personaId, account.id, name, now, now);
        // Re-read: the INSERT may have been a DO NOTHING no-op if a same-named
        // non-primary persona already existed, so trust the table, not the run.
        primary = findPrimary.get(account.id)
          || db.prepare('SELECT id FROM personas WHERE account_id = ? AND name = ?').get(account.id, name);
        if (primary && primary.id === personaId) createdPersonas++;
      }
      if (!primary) continue;

      // (b) Assign any unassigned platform accounts to the primary persona.
      const res = assignNulls.run(primary.id, now, account.id);
      assignedPlatforms += res.changes;
    }

    return { ok: true, createdPersonas, assignedPlatforms };
  });
}

/**
 * Scoped, idempotent equivalent of backfillPersonas for a SINGLE account — run
 * after an account save. New platforms are mirrored into account_platforms with
 * persona_id = NULL (upsertPlatform never sets it), and the Personas read model
 * only surfaces rows WHERE persona_id IS NOT NULL — so a freshly-added account
 * (e.g. Twitch, YouTube Music) would vanish from the Personas screen and from
 * every persona-scoped view. This ensures the account has a primary persona
 * (creating one named after the account if none exists) and assigns every
 * NULL-persona_id platform for the account to it. No-op when there is nothing
 * unassigned. Wrapped in withTransaction() for all-or-nothing replication.
 * Callers serialize via withLock(LOCK_PERSONAS(accountId)).
 */
function assignUnassignedPlatformsToPrimary({ accountId, accountName } = {}) {
  const db = getDbSafe();
  if (!db || !accountId) return null;

  return withTransaction(() => {
    const now = nowIso();
    const findPrimary = db.prepare(
      'SELECT id FROM personas WHERE account_id = ? AND is_primary = 1 LIMIT 1',
    );
    let primary = findPrimary.get(accountId);

    if (!primary) {
      // No primary yet (e.g. a brand-new artist) — create one, named after the
      // account, mirroring backfillPersonas's primary-creation.
      let name = accountName;
      if (!name) {
        const acct = db.prepare('SELECT name FROM accounts WHERE id = ?').get(accountId);
        name = (acct && acct.name) || 'Primary';
      }
      db.prepare(`
        INSERT INTO personas (id, account_id, name, is_primary, payload_json, created_at, updated_at)
        VALUES (?, ?, ?, 1, '{}', ?, ?)
        ON CONFLICT(account_id, name) DO NOTHING
      `).run(crypto.randomUUID(), accountId, name, now, now);
      // Re-read: the INSERT may have been a DO NOTHING no-op if a same-named
      // non-primary persona already existed, so trust the table, not the run.
      primary = findPrimary.get(accountId)
        || db.prepare('SELECT id FROM personas WHERE account_id = ? AND name = ?').get(accountId, name);
    }
    if (!primary) return { ok: true, assigned: 0 };

    const res = db.prepare(`
      UPDATE account_platforms
         SET persona_id = ?, updated_at = ?
       WHERE account_id = ? AND persona_id IS NULL
    `).run(primary.id, now, accountId);
    return { ok: true, assigned: res.changes };
  });
}

module.exports = {
  upsertPersona,
  deletePersona,
  assignPlatformToPersona,
  backfillPersonas,
  assignUnassignedPlatformsToPrimary,
};
