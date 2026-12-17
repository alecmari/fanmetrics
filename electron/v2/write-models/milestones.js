'use strict';

const crypto = require('crypto');
const { getDbSafe } = require('../db/helpers/db-safe');
const { nowIso, toDateKey } = require('../db/helpers/timestamps');

// Milestones are SQLite-native (no JSON source of truth). Scope is artist
// (account_id), NEVER persona-scoped. Callers serialize via
// withLock(LOCK_MILESTONES(accountId)) from electron/shared/locks.js.
//
// createMilestone is intentionally NOT idempotent — each call mints a new row
// (a user marking the same event on the same day is a valid duplicate from the
// product's perspective). listMilestones and deleteMilestone are pure read /
// single-row-delete and need no transaction wrapper.

const DEFAULT_LIMIT = 200;

/**
 * Create a new milestone for an account. Returns { ok, id, accountId, date,
 * label, createdAt } or null when SQLite is unavailable or required fields are
 * missing.
 *
 * @param {object} opts
 * @param {string}  opts.accountId   - UUID of the owning account (required)
 * @param {string}  opts.date        - 'YYYY-MM-DD' local date (required)
 * @param {string}  opts.label       - Human-readable event label (required)
 * @param {string} [opts.id]         - Explicit UUID (auto-minted when omitted)
 * @param {string} [opts.createdAt]  - ISO timestamp (nowIso() when omitted)
 */
function createMilestone({ id, accountId, date, label, createdAt } = {}) {
  const db = getDbSafe();
  if (!db) return null;
  if (!accountId || !date || !label) return null;

  const milestoneId = id || crypto.randomUUID();
  const created = createdAt || nowIso();
  // Normalise to bare date. toDateKey() converts a Date object using LOCAL time,
  // which is correct for full ISO timestamps (e.g. '2026-06-07T12:00:00.000Z').
  // But a bare 'YYYY-MM-DD' string passed to new Date() is treated as UTC midnight,
  // which can shift to the previous local calendar day for west-of-UTC timezones.
  // So: if the value is already a bare date (10 chars, matches YYYY-MM-DD), use it
  // directly; only call toDateKey for values that include time information.
  const dateStr = String(date);
  const dateKey = /^\d{4}-\d{2}-\d{2}$/.test(dateStr) ? dateStr : (toDateKey(date) || dateStr.slice(0, 10));

  db.prepare(`
    INSERT INTO milestones (id, account_id, milestone_date, label, created_at)
    VALUES (?, ?, ?, ?, ?)
  `).run(milestoneId, accountId, dateKey, String(label), created);

  return { ok: true, id: milestoneId, accountId, date: dateKey, label: String(label), createdAt: created };
}

/**
 * List milestones for an account, ordered chronologically (oldest first within
 * the same date; tie-broken by rowid for stable ordering). Returns an array of
 * rows (may be empty). Returns null when SQLite is unavailable.
 *
 * @param {string} accountId
 * @param {object} [opts]
 * @param {number} [opts.limit]  - Max rows returned (default 200)
 */
function listMilestones(accountId, { limit = DEFAULT_LIMIT } = {}) {
  const db = getDbSafe();
  if (!db || !accountId) return null;

  // Clamp the limit so a caller-supplied negative/garbage value can't become a
  // SQLite "LIMIT -1" full table scan (mirrors export-history.js listExports).
  const cap = Math.max(1, Math.min(Number(limit) || DEFAULT_LIMIT, 500));

  return db.prepare(`
    SELECT id, account_id, milestone_date, label, created_at
      FROM milestones
     WHERE account_id = ?
     ORDER BY milestone_date ASC, rowid ASC
     LIMIT ?
  `).all(accountId, cap);
}

/**
 * Delete a single milestone by id. Returns { ok, removed } where removed is
 * 1 if the row was found and deleted, 0 if it did not exist (idempotent delete).
 * Returns null when SQLite is unavailable.
 *
 * @param {string} id - UUID of the milestone to delete
 */
function deleteMilestone(id) {
  const db = getDbSafe();
  if (!db || !id) return null;
  const result = db.prepare('DELETE FROM milestones WHERE id = ?').run(id);
  return { ok: true, removed: result.changes };
}

module.exports = {
  createMilestone,
  listMilestones,
  deleteMilestone,
};
