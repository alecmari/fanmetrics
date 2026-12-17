'use strict';

const { DatabaseSync } = require('node:sqlite');
const path = require('path');
const log = require('electron-log');
const { applyPragmas } = require('./pragmas');

let _db = null;
let _dbPath = null;

// Pass an explicit dbPath for tests or alternate boot paths.
// Without dbPath, derives the path from Electron's userData.
function initDatabase(dbPath) {
  if (_db) return _db;

  if (!dbPath) {
    try {
      const { app } = require('electron');
      dbPath = path.join(app.getPath('userData'), 'fanmetrics.sqlite');
    } catch (_) {
      throw new Error('[db] initDatabase() requires an explicit dbPath when Electron is unavailable');
    }
  }

  try {
    _db = new DatabaseSync(dbPath);
    _dbPath = dbPath;
    applyPragmas(_db);
    log.info(`[db] SQLite opened: ${dbPath}`);
    return _db;
  } catch (err) {
    log.error('[db] Failed to open SQLite database:', err.message);
    throw err;
  }
}

// PLAN-TEAM-SYNC §5.3b: an owner tool run by team/bundle-run against its
// private working copy sees that copy (team/tool-sandbox, async-scoped).
function _sandbox() { try { return require('../../team/tool-sandbox'); } catch (_) { return null; } }

function getDb() {
  const sb = _sandbox();
  const own = sb && sb.db();
  if (own) return own;
  if (!_db) throw new Error('[db] Database not initialized. Call initDatabase() first.');
  return _db;
}

// Absolute path of the open database file, or null when no DB is initialized.
// Used by workspace-transfer to decide whether an export is folding the WAL of
// the LIVE workspace (vs some unrelated directory).
function getDatabasePath() {
  const sb = _sandbox();
  const own = sb && sb.dbPath();
  if (own) return own;
  return _dbPath;
}

// Valid wal_checkpoint modes. TRUNCATE folds all committed WAL frames into the
// main db file AND empties the -wal sidecar, leaving one self-contained file.
const CHECKPOINT_MODES = new Set(['PASSIVE', 'FULL', 'RESTART', 'TRUNCATE']);

// Fold the write-ahead log into the main database file. Safe to call anytime
// (it never loses data); a no-op when no DB is open. Returns the PRAGMA result
// row { busy, log, checkpointed } plus an `ok` flag. `busy !== 0` means another
// reader/writer prevented a full checkpoint — the caller should treat that as a
// soft failure (some frames may still live only in the WAL).
function checkpointDatabase(mode = 'TRUNCATE') {
  const m = CHECKPOINT_MODES.has(mode) ? mode : 'TRUNCATE';
  if (!_db) return { ok: false, reason: 'no-db' };
  try {
    const row = _db.prepare(`PRAGMA wal_checkpoint(${m})`).get() || {};
    const ok = !row.busy;
    if (ok) log.info(`[db] WAL checkpoint(${m}): ${JSON.stringify(row)}`);
    else log.warn(`[db] WAL checkpoint(${m}) busy — not fully folded: ${JSON.stringify(row)}`);
    return { ok, ...row };
  } catch (err) {
    log.warn('[db] WAL checkpoint failed:', err.message);
    return { ok: false, error: err.message };
  }
}

function closeDatabase() {
  if (_db) {
    try {
      _db.close();
      log.info('[db] SQLite database closed');
    } catch (err) {
      log.warn('[db] Error closing SQLite:', err.message);
    } finally {
      _db = null;
      _dbPath = null;
    }
  }
}

module.exports = { initDatabase, getDb, getDatabasePath, checkpointDatabase, closeDatabase };
