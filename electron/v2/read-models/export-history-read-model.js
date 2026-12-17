'use strict';

// Export-history read model (3.5 rewrite, W-3 campaign layer).
//
// Returns the export ledger — append-only rows recording every PDF, spreadsheet,
// CSV, or Google Sheets export the system has produced. Newest-first order.
//
// Scoping rules:
//  - Pass accountId (UUID string) to retrieve exports for one artist.
//  - Pass accountId = null (or omit) to retrieve only workspace-wide rows
//    (rows where account_id IS NULL in the DB). This mirrors listExports() in
//    the write-model exactly so callers stay consistent.
//  - limit defaults to 20 (matches the write-model default), hard-capped at 500.
//
// House conventions (mirrored from discography-read-model / dashboard-read-model):
//  - `tryDb()` swallows a missing/un-bootstrapped DB and returns null.
//  - Every early-exit returns a FRESH spread of a frozen EMPTY (never the frozen
//    object itself) so a caller cannot mutate shared state.
//  - Synchronous, parameterized SQL only. No async, no string-built SQL.
//  - Honest empty: no exports → { exports: [], generatedAt }.
//
// Source table (migration 006): export_history
// Write-model: electron/v2/write-models/export-history.js

const { tryDb } = require('../db/helpers/db-safe');

const EMPTY = Object.freeze({
  exports: Object.freeze([]),  // [{ id, kind, format, rangeLabel, filePath, artistName, createdAt }] newest-first
  generatedAt: null,
});

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 500;


/**
 * loadExportHistory({ accountId?, limit? }) → { exports, generatedAt }
 *
 * Returns export records newest-first. Honest empty: no rows → { exports: [] }.
 * Returns a frozen EMPTY spread when the DB is unavailable.
 *
 * @param {object}        [opts]
 * @param {string|null}   [opts.accountId]  - Artist UUID to scope; null = workspace-wide rows only
 * @param {number}        [opts.limit]      - Max rows returned (default 20, cap 500)
 * @returns {{ exports: Array<{ id: string, kind: string, format: string, rangeLabel: string|null, filePath: string|null, artistName: string|null, createdAt: string }>, generatedAt: string }}
 */
function loadExportHistory({ accountId = null, limit = DEFAULT_LIMIT } = {}) {
  const db = tryDb();
  if (!db) return { exports: [], generatedAt: null };

  const cap = Math.max(1, Math.min(Number(limit) || DEFAULT_LIMIT, MAX_LIMIT));

  // LEFT JOIN accounts so each per-account export row carries the artist's name
  // (HARD-040): multi-artist users can otherwise not tell which artist an export
  // belongs to. LEFT (not INNER) preserves workspace-wide rows and rows whose
  // account was deleted (account_id SET NULL) — those get artist_name = NULL.
  let rows;
  if (accountId) {
    rows = db.prepare(`
      SELECT eh.id, eh.account_id, eh.kind, eh.format, eh.range_label, eh.file_path, eh.created_at,
             a.name AS artist_name
        FROM export_history eh
        LEFT JOIN accounts a ON a.id = eh.account_id
       WHERE eh.account_id = ?
       ORDER BY eh.created_at DESC
       LIMIT ?
    `).all(accountId, cap);
  } else {
    // Workspace-wide: rows where account_id IS NULL (mirrors listExports behaviour).
    rows = db.prepare(`
      SELECT eh.id, eh.account_id, eh.kind, eh.format, eh.range_label, eh.file_path, eh.created_at,
             a.name AS artist_name
        FROM export_history eh
        LEFT JOIN accounts a ON a.id = eh.account_id
       WHERE eh.account_id IS NULL
       ORDER BY eh.created_at DESC
       LIMIT ?
    `).all(cap);
  }

  const exports_ = rows.map(r => ({
    id: r.id,
    kind: r.kind,
    format: r.format,
    rangeLabel: r.range_label != null ? r.range_label : null,
    filePath: r.file_path != null ? r.file_path : null,
    artistName: r.artist_name != null ? r.artist_name : null,  // HARD-040: null for workspace-wide / deleted-account rows
    createdAt: r.created_at,
  }));

  return {
    exports: exports_,
    generatedAt: new Date().toISOString(),
  };
}

module.exports = { loadExportHistory, EMPTY };
