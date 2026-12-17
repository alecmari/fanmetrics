'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// Pitching import ledger — atomic JSON store (WU-B10)
// ─────────────────────────────────────────────────────────────────────────────
// Tracks which SubmitHub CSV files have already been fully committed so that
// re-importing the identical file is a no-op BEFORE any row write.
//
// Design constraints (Track-B §4.9 "Pitching-specific file_hash backstop"):
//   • Separate from stream_imports (which is a streaming-platform ledger).
//   • No SQL migration — stores as an atomic JSON file in userData.
//   • No secrets — just SHA-256 hashes and metadata.
//   • Mirrors settings-store.js discipline: LOCK key, atomicWriteSync, read-
//     modify-write, one-file-per-concern layout.
//
// Shape:
//   { "<accountId>": { "<sha256hex>": { importedAt: ISO, rowCount: number } } }
// ─────────────────────────────────────────────────────────────────────────────

const fs   = require('fs');
const path = require('path');

const { atomicWriteSync } = require('../atomic-write');

// Dependency injection so tests can supply a fake userDataDir without needing
// a real Electron process. If no override is given the real Electron path is
// used (lazy require so this module loads cleanly in node:test).
let _userDataDirOverride = null;

function _getUserDataDir() {
  if (_userDataDirOverride) return _userDataDirOverride;
  const { app } = require('electron');
  return app.getPath('userData');
}

function _ledgerPath(userDataDir) {
  return path.join(userDataDir || _getUserDataDir(), 'pitching-ledger.json');
}

function _readLedger(userDataDir) {
  const p = _ledgerPath(userDataDir);
  try {
    if (fs.existsSync(p)) {
      const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed;
      }
    }
  } catch (_) {
    // Corrupt ledger — treat as empty; the next commit will overwrite it.
  }
  return {};
}

/**
 * Returns true when (accountId, fileHash) has already been committed.
 * @param {{ accountId: string, fileHash: string, userDataDir?: string }} opts
 */
function findPitchingImportByHash({ accountId, fileHash, userDataDir } = {}) {
  if (!accountId || !fileHash) return false;
  const ledger = _readLedger(userDataDir);
  return !!(ledger[accountId] && ledger[accountId][fileHash]);
}

/**
 * Record a committed pitching import in the ledger (synchronous).
 * Pitching CSV imports are sequential IPC calls — no concurrent write race is
 * possible, so a simple synchronous read-modify-write is sufficient.
 * @param {{ accountId: string, fileHash: string, rowCount?: number, userDataDir?: string }} opts
 */
function insertPitchingImport({ accountId, fileHash, rowCount = 0, userDataDir } = {}) {
  if (!accountId || !fileHash) return;
  const dir = userDataDir || _getUserDataDir();
  const p = _ledgerPath(dir);
  const ledger = _readLedger(dir);
  if (!ledger[accountId]) ledger[accountId] = {};
  ledger[accountId][fileHash] = {
    importedAt: new Date().toISOString(),
    rowCount,
  };
  atomicWriteSync(p, JSON.stringify(ledger, null, 2));
}

/** Test helper: override the userData directory. Pass null to reset. */
function _setUserDataDirOverride(dir) {
  _userDataDirOverride = dir || null;
}

module.exports = {
  findPitchingImportByHash,
  insertPitchingImport,
  _setUserDataDirOverride,
};
