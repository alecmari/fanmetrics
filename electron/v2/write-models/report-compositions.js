'use strict';

// Saved report-composition writes (migration 048) — SQLite-native, no JSON
// source of truth, artist-scoped (account_id FK CASCADE). Callers serialize
// through withLock(LOCK_REPORT_COMPOSITIONS(accountId)).
//
// WHAT IS STORED IS THE RECIPE, NEVER THE REPORT. Nothing here writes a figure,
// a headline, a capture date or a chart. The document is re-composed against the
// current captures every time the composition is opened or exported, which is
// the only reason an exported PDF can carry an honest as-of date: the app can
// re-date a number it re-reads, and can never re-date a number someone froze
// into a row (E-8, and the migration header's "NO NUMBERS" law).
//
// EVERY INPUT THE DOCUMENT DEPENDS ON IS PERSISTED — the sections, their
// per-section params, and the composer-global scope (persona + as-of window).
// This mirrors 047's lesson: a saved artifact that keeps the visible knobs and
// drops the hidden ones reopens claiming a scope it is not actually under.

const crypto = require('crypto');
const { getDbSafe } = require('../db/helpers/db-safe');
const { nowIso } = require('../db/helpers/timestamps');

function _json(value, fallback) {
  try { return JSON.stringify(value == null ? fallback : value); } catch (_) { return JSON.stringify(fallback); }
}

/**
 * saveComposition(opts) → { ok, composition } | { error } | null.
 *   null  — SQLite unavailable or a required field missing.
 *   error — business-rule rejection (duplicate name, persona owned by another
 *           artist).
 *
 * @param {object}   opts
 * @param {string}   opts.accountId          (required)
 * @param {string}   opts.name               (required, unique per account)
 * @param {object[]} [opts.sections]         [{ sectionId, params }] in PICK order
 * @param {string}   [opts.preset]           preset the recipe started from
 * @param {string}   [opts.personaId]        null = all personas (artist total)
 * @param {string}   [opts.personaName]      persona label at save time (provenance)
 * @param {object}   [opts.window]           { preset, start, end } as-of window
 * @param {string}   [opts.scopeLine]        the scope sentence as it read when saved
 * @param {string}   [opts.id]               caller-supplied id (tests); uuid otherwise
 * @param {string}   [opts.createdAt]        nowIso() default
 */
function saveComposition({
  accountId, name, sections = [], preset = '',
  personaId = null, personaName = '', window = {}, scopeLine = '',
  id, createdAt,
} = {}) {
  const db = getDbSafe();
  if (!db) return null;
  if (!accountId || !name) return null;

  // Persona OWNERSHIP, not mere existence (the 047 hardening, verbatim): the FK
  // only proves the persona row exists somewhere. A persona belonging to a
  // different artist would pass the FK, then miss the account-scoped resolver at
  // compose time and silently widen the document to the whole artist while its
  // scope line still reads as persona-scoped. Reject it here, in the write
  // model, so every caller is covered.
  if (personaId) {
    const owned = db.prepare(
      'SELECT 1 FROM personas WHERE id = ? AND account_id = ?'
    ).get(personaId, accountId);
    if (!owned) {
      return { error: 'That persona does not belong to this artist, so the composition was not saved.' };
    }
  }

  const rowId = id || crypto.randomUUID();
  const ts = createdAt || nowIso();
  // personaName/scopeLine are PROVENANCE, not scope: they record how the
  // composition read at save time so a persona that is later deleted can be
  // named in the rail rather than silently becoming "all personas".
  const payload = { personaName: personaName || '', scopeLine: scopeLine || '' };

  try {
    db.prepare(`INSERT INTO report_compositions
      (id, account_id, name, sections_json, preset, persona_id, window_json,
       created_at, updated_at, payload_json)
      VALUES (?,?,?,?,?,?,?,?,?,?)`)
      .run(
        rowId, accountId, String(name),
        _json(Array.isArray(sections) ? sections : [], []),
        String(preset || ''), personaId || null,
        _json(window && typeof window === 'object' ? window : {}, {}),
        ts, ts, _json(payload, {}),
      );
  } catch (err) {
    if (/UNIQUE/i.test(err.message)) {
      return { error: `A saved composition named “${name}” already exists for this artist.` };
    }
    throw err;
  }

  return {
    ok: true,
    composition: {
      id: rowId,
      accountId,
      name: String(name),
      sections: Array.isArray(sections) ? sections.slice() : [],
      preset: String(preset || ''),
      personaId: personaId || null,
      personaName: personaName || '',
      personaMissing: false,
      window: (window && typeof window === 'object') ? { ...window } : {},
      scopeLine: scopeLine || '',
      createdAt: ts,
      updatedAt: ts,
    },
  };
}

/**
 * updateComposition({ accountId, id, sections?, preset?, personaId?, personaName?,
 *                     window?, scopeLine? }) → { ok, updated } | { error } | null.
 *
 * Editing a document is the normal case here (unlike 047, where a question is
 * re-saved rather than edited): the composer's affordances are "remove ×" and
 * "+ Add section", so the section set changes constantly and a rename-only
 * update channel would force a delete+recreate that loses the row id a rail
 * entry addresses. `updated` is 0 when the id names nothing for this account —
 * idempotent, not an error.
 *
 * Only the keys actually supplied are written; `undefined` means "leave alone",
 * while an explicit `null` personaId means "widen to all personas" and IS
 * written. Those are different intents and the boundary keeps them apart.
 */
function updateComposition({
  accountId, id, sections, preset, personaId, personaName, window, scopeLine, updatedAt,
} = {}) {
  const db = getDbSafe();
  if (!db) return null;
  if (!accountId || !id) return null;

  if (personaId) {
    const owned = db.prepare(
      'SELECT 1 FROM personas WHERE id = ? AND account_id = ?'
    ).get(personaId, accountId);
    if (!owned) {
      return { error: 'That persona does not belong to this artist, so the composition was not changed.' };
    }
  }

  const sets = [];
  const params = [];
  if (sections !== undefined) {
    sets.push('sections_json = ?');
    params.push(_json(Array.isArray(sections) ? sections : [], []));
  }
  if (preset !== undefined) { sets.push('preset = ?'); params.push(String(preset || '')); }
  if (personaId !== undefined) { sets.push('persona_id = ?'); params.push(personaId || null); }
  if (window !== undefined) {
    sets.push('window_json = ?');
    params.push(_json(window && typeof window === 'object' ? window : {}, {}));
  }
  if (personaName !== undefined || scopeLine !== undefined) {
    // payload_json is a whole-value column; read-modify-write it so setting one
    // provenance field cannot erase the other.
    const cur = db.prepare('SELECT payload_json FROM report_compositions WHERE id = ? AND account_id = ?')
      .get(id, accountId);
    let existing = {};
    try { existing = cur && cur.payload_json ? (JSON.parse(cur.payload_json) || {}) : {}; } catch (_) { existing = {}; }
    const next = {
      personaName: personaName !== undefined ? (personaName || '') : (existing.personaName || ''),
      scopeLine: scopeLine !== undefined ? (scopeLine || '') : (existing.scopeLine || ''),
    };
    sets.push('payload_json = ?');
    params.push(_json(next, {}));
  }

  if (!sets.length) return { ok: true, updated: 0 };

  sets.push('updated_at = ?');
  params.push(updatedAt || nowIso());

  const res = db.prepare(
    `UPDATE report_compositions SET ${sets.join(', ')} WHERE id = ? AND account_id = ?`
  ).run(...params, id, accountId);
  return { ok: true, updated: res.changes };
}

/**
 * renameComposition({ accountId, id, name }) → { ok, renamed } | { error } | null.
 * `renamed` is 1 when a row changed, 0 when the id names nothing for this
 * account (idempotent — renaming a deleted composition is a no-op the caller can
 * report honestly, not an error).
 */
function renameComposition({ accountId, id, name, updatedAt } = {}) {
  const db = getDbSafe();
  if (!db) return null;
  if (!accountId || !id || !name) return null;
  const ts = updatedAt || nowIso();
  try {
    const res = db.prepare(
      'UPDATE report_compositions SET name = ?, updated_at = ? WHERE id = ? AND account_id = ?'
    ).run(String(name), ts, id, accountId);
    return { ok: true, renamed: res.changes };
  } catch (err) {
    if (/UNIQUE/i.test(err.message)) {
      return { error: `A saved composition named “${name}” already exists for this artist.` };
    }
    throw err;
  }
}

/**
 * deleteComposition({ accountId, id }) → { ok, removed } | null.
 * Hard delete — a saved composition is the analyst's own artifact and nothing
 * derived hangs off it (exports are recorded separately in the export ledger, by
 * file path, and survive independently). `removed` is 0 when it was already gone.
 */
function deleteComposition({ accountId, id } = {}) {
  const db = getDbSafe();
  if (!db) return null;
  if (!accountId || !id) return null;
  const res = db.prepare(
    'DELETE FROM report_compositions WHERE id = ? AND account_id = ?'
  ).run(id, accountId);
  return { ok: true, removed: res.changes };
}

module.exports = {
  saveComposition, updateComposition, renameComposition, deleteComposition,
};
