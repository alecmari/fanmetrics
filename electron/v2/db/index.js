'use strict';

const log = (process.versions && process.versions.electron)
  ? require('electron-log')
  : { info: () => {}, warn: () => {}, error: () => {} };
const { initDatabase, getDb, getDatabasePath, checkpointDatabase, closeDatabase } = require('./connection');
const { runMigrations } = require('./migrate');

// bootstrap() is the single entry point called by the main process.
// Pass an explicit dbPath only in tests/non-standard boot paths.
function bootstrap(dbPath) {
  const db = initDatabase(dbPath);
  runMigrations(db);
  // Migration 060 (2026-09-27 optimize-16 held-writes): guarded one-shot JS
  // data repairs, each at most once per database (data_repairs ledger). Never
  // throws — a failed repair stays pending and boot continues. Required lazily
  // (repairs → read-models → nothing in db/index.js, but keep load order flat).
  require('./repairs').runDataRepairs(db);
  // Migration 091: every pitch carries a stable global uid. Fills only NULLs
  // (the upgrade backfill, then a no-op), so it runs on every boot. Not fatal.
  try {
    require('./repairs/pitch-uid').fillPitchUids(db);
  } catch (err) {
    log.warn('[db] pitch uid backfill not applied (will retry next boot):', err && err.message);
  }
  log.info('[db] Database bootstrap complete');
  return db;
}

// withTransaction wraps synchronous work in BEGIN/COMMIT/ROLLBACK.
// Throws on error (after rolling back), so callers can surface failures cleanly.
function withTransaction(fn) {
  const db = getDb();
  db.exec('BEGIN');
  try {
    const result = fn(db);
    db.exec('COMMIT');
    return result;
  } catch (err) {
    // ROLLBACK can legitimately fail when SQLite already aborted the txn —
    // the caller's `err` remains authoritative. Log rollback failures at warn
    // so they surface in production logs if they start clustering.
    try { db.exec('ROLLBACK'); } catch (rollbackErr) {
      log.warn('[db] ROLLBACK after failed transaction also failed:', rollbackErr.message);
    }
    throw err;
  }
}

module.exports = {
  bootstrap,
  getDb,
  getDatabasePath,
  checkpointDatabase,
  closeDatabase,
  withTransaction,
};
