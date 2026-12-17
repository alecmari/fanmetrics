'use strict';

const crypto = require('crypto');
const { getDbSafe } = require('../db/helpers/db-safe');
const { nowIso } = require('../db/helpers/timestamps');

// export_history is SQLite-native (no JSON source of truth). It is an
// append-only ledger: rows are never updated or hard-deleted. account_id is
// nullable — workspace-wide exports (covering all artists) have no single
// owning account. The W5 export generator is the primary caller of
// recordExport(); this module provides the store contract that layer wires to.
//
// Callers serialize via withLock(LOCK_EXPORT_HISTORY) from
// electron/shared/locks.js (a single global lock is sufficient because export
// operations are infrequent and the table is account-scoped only on reads).

const DEFAULT_LIST_LIMIT = 20;

/**
 * Record a completed export. Returns { ok, id, accountId, kind, format,
 * rangeLabel, filePath, createdAt } or null when SQLite is unavailable or
 * required fields are missing.
 *
 * @param {object} opts
 * @param {string|null} [opts.accountId]  - Owning account UUID; null for workspace-wide exports
 * @param {string}       opts.kind        - 'report' | 'spreadsheet'
 * @param {string}       opts.format      - 'pdf' | 'excel' | 'csv' | 'web' | 'google-sheets'
 * @param {string|null} [opts.rangeLabel] - Human-readable date range, e.g. 'Jan–Mar 2026'
 * @param {string|null} [opts.filePath]   - Saved file path or share URL; null = no artifact
 * @param {string}      [opts.id]         - Explicit UUID (auto-minted when omitted)
 * @param {string}      [opts.createdAt]  - ISO timestamp (nowIso() when omitted)
 */
function recordExport({ id, accountId = null, kind, format, rangeLabel = null, filePath = null, createdAt } = {}) {
  const db = getDbSafe();
  if (!db) return null;
  if (!kind || !format) return null;

  const exportId = id || crypto.randomUUID();
  const created = createdAt || nowIso();

  db.prepare(`
    INSERT INTO export_history (id, account_id, kind, format, range_label, file_path, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(exportId, accountId || null, String(kind), String(format), rangeLabel || null, filePath || null, created);

  return {
    ok: true,
    id: exportId,
    accountId: accountId || null,
    kind: String(kind),
    format: String(format),
    rangeLabel: rangeLabel || null,
    filePath: filePath || null,
    createdAt: created,
  };
}

/**
 * List recent exports, newest-first. Optionally scoped to a single account;
 * pass accountId = null (or omit) to include workspace-wide exports only
 * (account_id IS NULL rows); pass accountId to scope to that account. Returns
 * an array of rows or null when SQLite is unavailable.
 *
 * Pruning is done at read-time via LIMIT — no rows are ever deleted — so the
 * full audit trail is preserved. Default limit is 20; callers may override.
 *
 * @param {object} [opts]
 * @param {string|null} [opts.accountId]  - Filter to this account; null returns workspace-wide rows
 * @param {number}      [opts.limit]      - Max rows (default 20)
 */
function listExports({ accountId = null, limit = DEFAULT_LIST_LIMIT } = {}) {
  const db = getDbSafe();
  if (!db) return null;

  const cap = Math.max(1, Math.min(Number(limit) || DEFAULT_LIST_LIMIT, 500));

  if (accountId) {
    return db.prepare(`
      SELECT id, account_id, kind, format, range_label, file_path, created_at
        FROM export_history
       WHERE account_id = ?
       ORDER BY created_at DESC
       LIMIT ?
    `).all(accountId, cap);
  }

  // Workspace-wide: rows where account_id IS NULL.
  return db.prepare(`
    SELECT id, account_id, kind, format, range_label, file_path, created_at
      FROM export_history
     WHERE account_id IS NULL
     ORDER BY created_at DESC
     LIMIT ?
  `).all(cap);
}

/**
 * Fetch a single export record by id. Returns the row object or null when the
 * row does not exist or SQLite is unavailable.
 *
 * @param {string} id - UUID of the export record
 */
function getExport(id) {
  const db = getDbSafe();
  if (!db || !id) return null;
  return db.prepare(`
    SELECT id, account_id, kind, format, range_label, file_path, created_at
      FROM export_history
     WHERE id = ?
  `).get(id) || null;
}

module.exports = {
  recordExport,
  listExports,
  getExport,
};
