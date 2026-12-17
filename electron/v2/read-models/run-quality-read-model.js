'use strict';

// Run quality read model (1.9 Plan C, C12).
//
// A capture run's quality is stored with its import, as payload_json.quality
// on the stream_imports row (electron/sync-import/index.js). This reads it
// back.
//
//   latestRunQuality(accountId, service, { db }) -> quality | null
//     The quality of the newest import for that artist and site.
//   runQualityForImport(importId, { db })        -> quality | null
//     The quality of one import.
//   isRunSaved(accountId, service, startedAt, { db }) -> boolean | null
//     1.9 C7 (R69): true when a clean import of the capture run that started
//     at `startedAt` is on the ledger for that artist and site: a row with
//     file_hash not null whose stored quality.startedAt is that instant. A
//     partial import (errors, file_hash null) does not count. null (R78) when
//     the check could not run (no database, or the read failed): unknown,
//     never "not saved".
//   isRunSavedWithErrors(accountId, service, startedAt, { db }) -> boolean | null
//     1.9 C7 (R95): true when a partial import of that run is on the ledger:
//     a row with file_hash null (a commit that wrote some rows and reported
//     errors) whose stored quality.startedAt is that instant. null when the
//     check could not run. Read-only, like isRunSaved.
//
// null means "Not recorded": every import from before 1.9, an import from the
// browser extension or a CSV, a row whose record is unreadable or of another
// version, or no import at all. A reader shows null as "Not recorded", never as
// complete. Every record is passed through the same guard the import uses
// (normalizeQuality), so a row that arrived from another Mac reads the same way.

const { getDbSafe } = require('../db/helpers/db-safe');
const { normalizeQuality } = require('../../capture/run-quality');

function qualityOf(row) {
  if (!row || typeof row.payload_json !== 'string') return null;
  let payload;
  try { payload = JSON.parse(row.payload_json); } catch (_) { return null; }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  return normalizeQuality(payload.quality);
}

/**
 * @param {string} accountId
 * @param {string} service  the stream_imports service key ('spotify', 'groover', ...)
 * @param {{ db?: object }} [opts]
 * @returns {object|null}
 */
function latestRunQuality(accountId, service, { db } = {}) {
  const handle = db || getDbSafe();
  if (!handle || !accountId || !service) return null;
  try {
    const row = handle.prepare(`
      SELECT payload_json FROM stream_imports
       WHERE account_id = ? AND service = ?
       ORDER BY created_at DESC, rowid DESC
       LIMIT 1
    `).get(accountId, service);
    return qualityOf(row);
  } catch (_) {
    return null;
  }
}

/**
 * @param {string} importId  stream_imports.id
 * @param {{ db?: object }} [opts]
 * @returns {object|null}
 */
function runQualityForImport(importId, { db } = {}) {
  const handle = db || getDbSafe();
  if (!handle || !importId) return null;
  try {
    const row = handle.prepare('SELECT payload_json FROM stream_imports WHERE id = ?').get(importId);
    return qualityOf(row);
  } catch (_) {
    return null;
  }
}

/**
 * @param {string} accountId
 * @param {string} service    the stream_imports service key
 * @param {string} startedAt  the run's own start (an ISO instant)
 * @param {{ db?: object }} [opts]
 * @returns {boolean|null} null when the check could not run
 */
function isRunSaved(accountId, service, startedAt, { db } = {}) {
  return runOnLedger(accountId, service, startedAt, 'file_hash IS NOT NULL', db);
}

/**
 * @param {string} accountId
 * @param {string} service    the stream_imports service key
 * @param {string} startedAt  the run's own start (an ISO instant)
 * @param {{ db?: object }} [opts]
 * @returns {boolean|null} null when the check could not run
 */
function isRunSavedWithErrors(accountId, service, startedAt, { db } = {}) {
  return runOnLedger(accountId, service, startedAt, 'file_hash IS NULL', db);
}

/** True when a ledger row of this artist and site, of the given hash state, holds the run that started at startedAt. */
function runOnLedger(accountId, service, startedAt, hashClause, db) {
  if (!accountId || !service || typeof startedAt !== 'string') return false;
  const handle = db || getDbSafe();
  if (!handle) return null;
  const ms = Date.parse(startedAt);
  if (!Number.isFinite(ms)) return false;
  const want = new Date(ms).toISOString();
  try {
    // The LIKE only narrows the rows read; each one is checked through the guard.
    const rows = handle.prepare(`
      SELECT payload_json FROM stream_imports
       WHERE account_id = ? AND service = ? AND ${hashClause}
         AND payload_json LIKE ?
    `).all(accountId, service, `%${want}%`);
    return rows.some((row) => {
      const q = qualityOf(row);
      return !!(q && q.startedAt === want);
    });
  } catch (_) {
    return null;
  }
}

module.exports = { latestRunQuality, runQualityForImport, isRunSaved, isRunSavedWithErrors };
