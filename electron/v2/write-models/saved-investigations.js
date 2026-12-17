'use strict';

// Saved-investigation writes (migration 047) — SQLite-native, no JSON source of
// truth, artist-scoped (account_id FK CASCADE). Callers serialize through
// withLock(LOCK_INVESTIGATIONS(accountId)).
//
// WHAT IS STORED IS THE QUESTION, NEVER THE ANSWER. Nothing here writes a
// figure, a count or a capture date derived from an analysis. The answer is
// re-run against the current captures at read time, which is the whole reason a
// pinned answer on Today is safe to print: the same chips over the same captures
// return the same answer, so an answer that changed means the captures changed.
//
// EVERY INPUT THE ANSWER DEPENDS ON IS PERSISTED. The old app's saved views kept
// the visible knobs and dropped the hidden ones (muted platforms, persona
// scope), so reopening a view silently answered a different question. Here the
// persona scope is a column (an ANSWER input) and the muted platform set is a
// column (CHART-DISPLAY state — no derivation reads it today; it is persisted so
// reopening restores the canvas exactly, and so a future scope-aware redesign
// has it). See the migration's per-column notes.

const crypto = require('crypto');
const { getDbSafe } = require('../db/helpers/db-safe');
const { nowIso } = require('../db/helpers/timestamps');

function _json(value, fallback) {
  try { return JSON.stringify(value == null ? fallback : value); } catch (_) { return JSON.stringify(fallback); }
}

/**
 * saveInvestigation(opts) → { ok, investigation } | { error } | null.
 *   null  — SQLite unavailable or a required field missing.
 *   error — business-rule rejection (duplicate name for this artist).
 *
 * @param {object}  opts
 * @param {string}  opts.accountId              (required)
 * @param {string}  opts.name                   (required, unique per account)
 * @param {string}  opts.family                 (required) question-grammar family id
 * @param {object}  [opts.params]               chip values for THIS family only
 * @param {string}  [opts.segment]              'investigations' default
 * @param {string}  [opts.personaId]            null = all personas (artist total)
 * @param {string}  [opts.personaName]          persona label at save time (provenance)
 * @param {string[]}[opts.hiddenPlatforms]      platform keys muted on the canvas
 * @param {string}  [opts.question]             the question sentence as it read when saved
 * @param {string}  [opts.id]                   caller-supplied id (tests); uuid otherwise
 * @param {string}  [opts.createdAt]            nowIso() default
 */
function saveInvestigation({
  accountId, name, family, params = {}, segment = 'investigations',
  personaId = null, personaName = '', hiddenPlatforms = [], question = '',
  id, createdAt,
} = {}) {
  const db = getDbSafe();
  if (!db) return null;
  if (!accountId || !name || !family) return null;

  // Persona OWNERSHIP, not mere existence: the 047 FK only proves the persona
  // row exists somewhere. A persona belonging to a different artist would pass
  // the FK, then miss the account-scoped resolver at re-run time and silently
  // widen the question to the whole artist while still reading as scoped.
  // Reject it here, in the write model, so every caller is covered.
  if (personaId) {
    const owned = db.prepare(
      'SELECT 1 FROM personas WHERE id = ? AND account_id = ?'
    ).get(personaId, accountId);
    if (!owned) {
      return { error: 'That persona does not belong to this artist, so the question was not saved.' };
    }
  }

  const rowId = id || crypto.randomUUID();
  const ts = createdAt || nowIso();
  // personaName/question are PROVENANCE, not scope: they record how the question
  // read at save time so a persona that is later deleted can be named in the
  // list rather than silently becoming "all personas".
  const payload = { personaName: personaName || '', question: question || '' };

  try {
    db.prepare(`INSERT INTO saved_investigations
      (id, account_id, name, family, params_json, segment, persona_id,
       hidden_platforms_json, created_at, updated_at, payload_json)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
      .run(
        rowId, accountId, String(name), String(family),
        _json(params, {}), String(segment), personaId || null,
        _json(Array.isArray(hiddenPlatforms) ? hiddenPlatforms : [], []),
        ts, ts, _json(payload, {}),
      );
  } catch (err) {
    if (/UNIQUE/i.test(err.message)) {
      return { error: `A saved question named “${name}” already exists for this artist.` };
    }
    throw err;
  }

  return {
    ok: true,
    investigation: {
      id: rowId,
      accountId,
      name: String(name),
      family: String(family),
      params: params || {},
      segment: String(segment),
      personaId: personaId || null,
      personaName: personaName || '',
      personaMissing: false,
      hiddenPlatforms: Array.isArray(hiddenPlatforms) ? hiddenPlatforms.slice() : [],
      question: question || '',
      createdAt: ts,
      updatedAt: ts,
    },
  };
}

/**
 * renameInvestigation({ accountId, id, name }) → { ok, renamed } | { error } | null.
 * `renamed` is 1 when a row changed, 0 when the id names nothing for this
 * account (idempotent — a rename of a deleted question is not an error, it is a
 * no-op the caller can report honestly).
 */
function renameInvestigation({ accountId, id, name, updatedAt } = {}) {
  const db = getDbSafe();
  if (!db) return null;
  if (!accountId || !id || !name) return null;
  const ts = updatedAt || nowIso();
  try {
    const res = db.prepare(
      'UPDATE saved_investigations SET name = ?, updated_at = ? WHERE id = ? AND account_id = ?'
    ).run(String(name), ts, id, accountId);
    return { ok: true, renamed: res.changes };
  } catch (err) {
    if (/UNIQUE/i.test(err.message)) {
      return { error: `A saved question named “${name}” already exists for this artist.` };
    }
    throw err;
  }
}

/**
 * deleteInvestigation({ accountId, id }) → { ok, removed } | null.
 * Hard delete — a saved question is the analyst's own artifact and there is no
 * derived record hanging off it, so there is nothing an archive flag would
 * preserve. `removed` is 0 when it was already gone (idempotent).
 */
function deleteInvestigation({ accountId, id } = {}) {
  const db = getDbSafe();
  if (!db) return null;
  if (!accountId || !id) return null;
  const res = db.prepare(
    'DELETE FROM saved_investigations WHERE id = ? AND account_id = ?'
  ).run(id, accountId);
  return { ok: true, removed: res.changes };
}

module.exports = { saveInvestigation, renameInvestigation, deleteInvestigation };
