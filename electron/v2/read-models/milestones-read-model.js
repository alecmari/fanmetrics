'use strict';

// Milestones read model (3.5 rewrite, W-3 campaign layer).
//
// Milestones are ARTIST-LEVEL: they FK to accounts(id), NEVER persona-scoped.
// The renderer/trends adapter converts each date to a chart 'frac' 0..1 against
// the active chart window — this model returns real dates + labels only.
//
// House conventions (mirrored from discography-read-model / dashboard-read-model):
//  - `tryDb()` swallows a missing/un-bootstrapped DB and returns null.
//  - Every early-exit returns a FRESH spread of a frozen EMPTY (never the frozen
//    object itself) so a caller cannot mutate shared state.
//  - Synchronous, parameterized SQL only. No async, no string-built SQL.
//  - Sorted by milestone_date ASC, rowid ASC (stable, matches listMilestones).
//
// Source table (migration 006): milestones
// Write-model: electron/v2/write-models/milestones.js

const { tryDb } = require('../db/helpers/db-safe');

const EMPTY = Object.freeze({
  milestones: Object.freeze([]),  // [{ id, date, label }] sorted by date ASC
  generatedAt: null,
});


/**
 * loadMilestones(accountId) → { milestones, generatedAt }
 *
 * Returns milestones for the account sorted by date ascending. Honest empty:
 * no milestones → { milestones: [], generatedAt }.
 * Returns a frozen EMPTY spread when the DB is unavailable or the account is
 * missing/archived.
 *
 * @param {string} accountId - UUID of the owning account (required)
 * @returns {{ milestones: Array<{ id: string, date: string, label: string }>, generatedAt: string }}
 */
function loadMilestones(accountId) {
  const db = tryDb();
  if (!db) return { milestones: [], generatedAt: null };

  const account = db.prepare(
    'SELECT id FROM accounts WHERE id = ? AND archived_at IS NULL'
  ).get(accountId);
  if (!account) return { milestones: [], generatedAt: null };

  const rows = db.prepare(`
    SELECT id, milestone_date, label
      FROM milestones
     WHERE account_id = ?
     ORDER BY milestone_date ASC, rowid ASC
  `).all(accountId);

  const milestones = rows.map(r => ({
    id: r.id,
    date: r.milestone_date,  // bare 'YYYY-MM-DD' — the renderer converts to frac
    label: r.label,
  }));

  return {
    milestones,
    generatedAt: new Date().toISOString(),
  };
}

module.exports = { loadMilestones, EMPTY };
