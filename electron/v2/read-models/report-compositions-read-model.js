'use strict';

// Saved report-compositions read model (migration 048).
//
// A saved composition is an ARTIST-LEVEL record of a DOCUMENT RECIPE. This model
// returns the recipe and its scope; it composes nothing, reads no capture and
// computes no figure. The document is re-composed by electron/v2/report/compose.js
// against the current captures every time a composition is opened or exported —
// see the migration header's "NO NUMBERS" law.
//
// House conventions (mirrored from saved-investigations-read-model):
//  - `tryDb()` swallows a missing/un-bootstrapped DB and returns null.
//  - Every early-exit returns a FRESH spread of a frozen EMPTY (never the frozen
//    object itself) so a caller cannot mutate shared state.
//  - Synchronous, parameterized SQL only. No async, no string-built SQL.
//  - Newest first, then id — stable across equal timestamps.
//
// THE ONE DERIVED FIELD: `personaMissing`. The persona FK is ON DELETE SET NULL,
// so a deleted persona leaves persona_id NULL while payload_json still carries
// the name the composition was scoped to. NULL persona_id + a recorded persona
// name is therefore NOT the same state as "composed for all personas" — it is a
// document whose scope no longer exists, and the composer must be able to say so
// rather than silently reprinting the whole artist under a persona scope line.

const { tryDb } = require('../db/helpers/db-safe');

const EMPTY = Object.freeze({
  compositions: Object.freeze([]),
  generatedAt: null,
});

function _parseJson(raw, fallback) {
  if (raw == null || raw === '') return fallback;
  try {
    const v = JSON.parse(raw);
    return v == null ? fallback : v;
  } catch (_) {
    // A row whose JSON will not parse is a corrupt row, not an empty one. The
    // fallback keeps the RAIL readable (the analyst can still see and delete the
    // entry) rather than taking the whole read down for one bad blob.
    return fallback;
  }
}

function _normalizeSections(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const sectionId = typeof entry.sectionId === 'string' ? entry.sectionId : '';
    if (!sectionId) continue;
    const params = (entry.params && typeof entry.params === 'object' && !Array.isArray(entry.params))
      ? entry.params : {};
    out.push({ sectionId, params });
  }
  return out;
}

function _rowToVm(r) {
  const payload = _parseJson(r.payload_json, {});
  const personaName = typeof payload.personaName === 'string' ? payload.personaName : '';
  const win = _parseJson(r.window_json, {});
  return {
    id: r.id,
    accountId: r.account_id,
    name: r.name,
    // Stored PICK order. The print order is the canonical arc and is imposed by
    // compose.js — this is the rail's order, not the document's.
    sections: _normalizeSections(_parseJson(r.sections_json, [])),
    preset: r.preset || '',
    personaId: r.persona_id || null,
    personaName,
    // The scope this document was composed under is gone. Reported, never
    // repaired. Two ways to be gone: the FK's SET NULL after a persona delete
    // (persona_id NULL, name recorded), and a persona_id that no longer resolves
    // FOR THIS ACCOUNT (defense-in-depth against rows written before the
    // ownership check: compose would miss it and silently widen to artist scope
    // while printing a persona scope line).
    personaMissing:
      (!r.persona_id && personaName !== '') ||
      (!!r.persona_id && !r.persona_resolved),
    window: (win && typeof win === 'object' && !Array.isArray(win)) ? win : {},
    scopeLine: typeof payload.scopeLine === 'string' ? payload.scopeLine : '',
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

const _SELECT = `
    SELECT rc.id, rc.account_id, rc.name, rc.sections_json, rc.preset,
           rc.persona_id, rc.window_json, rc.created_at, rc.updated_at,
           rc.payload_json,
           (p.id IS NOT NULL) AS persona_resolved
      FROM report_compositions rc
      LEFT JOIN personas p
        ON p.id = rc.persona_id AND p.account_id = rc.account_id`;

/**
 * loadReportCompositions(accountId) → { compositions, generatedAt }
 *
 * Honest empty: an artist with no saved compositions returns an empty list with
 * a real `generatedAt` (the read ran and found nothing). A frozen EMPTY spread —
 * `generatedAt: null` — means the read could NOT run (no DB, or the account is
 * missing/archived), which is a different fact and prints differently.
 *
 * @param {string} accountId - UUID of the owning account (required)
 */
function loadReportCompositions(accountId) {
  const db = tryDb();
  if (!db) return { ...EMPTY };

  const account = db.prepare(
    'SELECT id FROM accounts WHERE id = ? AND archived_at IS NULL'
  ).get(accountId);
  if (!account) return { ...EMPTY };

  const rows = db.prepare(`${_SELECT}
     WHERE rc.account_id = ?
     ORDER BY rc.created_at DESC, rc.id ASC
  `).all(accountId);

  return {
    compositions: rows.map(_rowToVm),
    generatedAt: new Date().toISOString(),
  };
}

/**
 * loadReportComposition(accountId, id) → the one record, or null when it does not
 * exist for this account. Used by the write handlers to return the freshly
 * persisted row (so the caller never echoes back its own unvalidated input) and
 * by the compose handler to resolve a saved recipe.
 */
function loadReportComposition(accountId, id) {
  const db = tryDb();
  if (!db) return null;
  const row = db.prepare(`${_SELECT}
     WHERE rc.account_id = ? AND rc.id = ?
  `).get(accountId, id);
  return row ? _rowToVm(row) : null;
}

module.exports = { loadReportCompositions, loadReportComposition, EMPTY };
