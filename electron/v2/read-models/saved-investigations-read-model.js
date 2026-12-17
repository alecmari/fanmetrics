'use strict';

// Saved-investigations read model (migration 047).
//
// Saved investigations are ARTIST-LEVEL records of a QUESTION. This model
// returns the question and its scope; it computes no answer and reads no
// capture. The answer is re-run by the renderer against the current captures
// every time a saved question is opened or pinned, which is what makes a pinned
// figure honest — see the migration header.
//
// House conventions (mirrored from milestones-read-model / goals-read-model):
//  - `tryDb()` swallows a missing/un-bootstrapped DB and returns null.
//  - Every early-exit returns a FRESH spread of a frozen EMPTY (never the frozen
//    object itself) so a caller cannot mutate shared state.
//  - Synchronous, parameterized SQL only. No async, no string-built SQL.
//  - Newest first, then id — stable across equal timestamps.
//
// THE ONE DERIVED FIELD: `personaMissing`. The persona FK is ON DELETE SET NULL,
// so a deleted persona leaves persona_id NULL while payload_json still carries
// the name the question was scoped to. NULL persona_id + a recorded persona name
// is therefore NOT the same state as "saved for all personas" — it is a question
// whose scope no longer exists, and the surface must be able to say so instead
// of silently widening the answer to the whole artist.

const { tryDb } = require('../db/helpers/db-safe');

const EMPTY = Object.freeze({
  investigations: Object.freeze([]),
  generatedAt: null,
});

function _parseJson(raw, fallback) {
  if (raw == null || raw === '') return fallback;
  try {
    const v = JSON.parse(raw);
    return v == null ? fallback : v;
  } catch (_) {
    // A row whose JSON will not parse is a corrupt row, not an empty one. The
    // fallback keeps the LIST readable (the analyst can still see and delete the
    // record) rather than taking the whole read down for one bad blob.
    return fallback;
  }
}

function _rowToVm(r) {
  const payload = _parseJson(r.payload_json, {});
  const personaName = typeof payload.personaName === 'string' ? payload.personaName : '';
  const params = _parseJson(r.params_json, {});
  const hidden = _parseJson(r.hidden_platforms_json, []);
  return {
    id: r.id,
    accountId: r.account_id,
    name: r.name,
    family: r.family,
    params: (params && typeof params === 'object' && !Array.isArray(params)) ? params : {},
    segment: r.segment || 'investigations',
    personaId: r.persona_id || null,
    personaName,
    // The scope this question was saved under is gone. Reported, never repaired.
    // Two ways to be gone: the FK's SET NULL after a persona delete (persona_id
    // NULL, name recorded), and a persona_id that no longer resolves FOR THIS
    // ACCOUNT (defense-in-depth against pre-ownership-check rows: the family
    // resolver would miss it and silently widen to artist scope — this flag
    // routes it into the same honest "scope removed" state instead).
    personaMissing:
      (!r.persona_id && personaName !== '') ||
      (!!r.persona_id && !r.persona_resolved),
    hiddenPlatforms: Array.isArray(hidden) ? hidden.filter((k) => typeof k === 'string') : [],
    question: typeof payload.question === 'string' ? payload.question : '',
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

/**
 * loadSavedInvestigations(accountId) → { investigations, generatedAt }
 *
 * Honest empty: an artist with no saved questions returns an empty list with a
 * real `generatedAt` (the read ran and found nothing). A frozen EMPTY spread —
 * `generatedAt: null` — means the read could NOT run (no DB, or the account is
 * missing/archived), which is a different fact and prints differently.
 *
 * @param {string} accountId - UUID of the owning account (required)
 */
function loadSavedInvestigations(accountId) {
  const db = tryDb();
  if (!db) return { ...EMPTY };

  const account = db.prepare(
    'SELECT id FROM accounts WHERE id = ? AND archived_at IS NULL'
  ).get(accountId);
  if (!account) return { ...EMPTY };

  const rows = db.prepare(`
    SELECT si.id, si.account_id, si.name, si.family, si.params_json, si.segment,
           si.persona_id, si.hidden_platforms_json, si.created_at, si.updated_at,
           si.payload_json,
           (p.id IS NOT NULL) AS persona_resolved
      FROM saved_investigations si
      LEFT JOIN personas p
        ON p.id = si.persona_id AND p.account_id = si.account_id
     WHERE si.account_id = ?
     ORDER BY si.created_at DESC, si.id ASC
  `).all(accountId);

  return {
    investigations: rows.map(_rowToVm),
    generatedAt: new Date().toISOString(),
  };
}

/**
 * loadSavedInvestigation(accountId, id) → the one record, or null when it does
 * not exist for this account. Used by the write handlers to return the freshly
 * persisted row (so the caller never echoes back its own unvalidated input).
 */
function loadSavedInvestigation(accountId, id) {
  const db = tryDb();
  if (!db) return null;
  const row = db.prepare(`
    SELECT si.id, si.account_id, si.name, si.family, si.params_json, si.segment,
           si.persona_id, si.hidden_platforms_json, si.created_at, si.updated_at,
           si.payload_json,
           (p.id IS NOT NULL) AS persona_resolved
      FROM saved_investigations si
      LEFT JOIN personas p
        ON p.id = si.persona_id AND p.account_id = si.account_id
     WHERE si.account_id = ? AND si.id = ?
  `).get(accountId, id);
  return row ? _rowToVm(row) : null;
}

module.exports = { loadSavedInvestigations, loadSavedInvestigation, EMPTY };
