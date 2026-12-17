'use strict';

const fs = require('fs');
const path = require('path');
const log = require('electron-log');
const { atomicWriteSync } = require('../../atomic-write');

let _statePath = null;

function _getStatePath() {
  if (_statePath) return _statePath;
  try {
    const { app } = require('electron');
    _statePath = path.join(app.getPath('userData'), 'sqlite-import-state.json');
  } catch (_) {
    // Non-Electron context (tests pass an explicit path via init)
    throw new Error('import-state: call init(userDataPath) before use in tests');
  }
  return _statePath;
}

function init(userDataPath) {
  _statePath = path.join(userDataPath, 'sqlite-import-state.json');
}

function _read() {
  try {
    if (fs.existsSync(_getStatePath())) {
      return JSON.parse(fs.readFileSync(_getStatePath(), 'utf8'));
    }
  } catch (err) {
    // Corrupt import-state rolls back the bootstrap flag to "never ran" so
    // the importer re-runs — surface the cause so we don't silently redo work
    // every launch with a permanently-corrupt state file.
    log.warn('[import-state] read failed, resetting to empty:', err.message);
  }
  return { bootstrap_started_at: null, accounts: {} };
}

function _write(state) {
  try {
    // Atomic (tmp + fsync + rename): a torn write here would parse-fail on the
    // next boot and silently discard every account's watermark → an implicit
    // full re-import, exactly what the freshness gate exists to avoid. A
    // swallowed write failure leaves the old state in place (safe direction).
    atomicWriteSync(_getStatePath(), JSON.stringify(state, null, 2));
  } catch (e) {
    log.error('[import-state] write failed:', e.message);
  }
}

function getAccountStatus(accountId) {
  const state = _read();
  return state.accounts[accountId] || null;
}

// FIX-154: `watermark` is OPTIONAL and additive. Entries written by older
// builds have no watermark keys at all and must keep loading unchanged — the
// gate infers a baseline for them (see bootstrap-import._watermarkFor) rather
// than treating "no watermark" as "never imported", which would trigger an
// implicit full re-import of all history.
//   watermark.lastImportedThrough — 'YYYY-MM-DD', the newest dated JSON file
//     this account has been imported through (null when it has no dated files).
//   watermark.lastImportedAt — ISO stamp taken at the START of the import run,
//     used only to notice a same-dated file rewritten after that run.
function markAccountComplete(accountId, counts, watermark) {
  const state = _read();
  const entry = {
    status: 'complete',
    last_attempt_at: new Date().toISOString(),
    counts: counts || {},
  };
  if (watermark && typeof watermark === 'object') {
    entry.last_imported_through = watermark.lastImportedThrough || null;
    entry.last_imported_at = watermark.lastImportedAt || entry.last_attempt_at;
  }
  state.accounts[accountId] = entry;
  _write(state);
}

function markAccountFailed(accountId, errorMessage) {
  const state = _read();
  state.accounts[accountId] = {
    status: 'failed',
    last_attempt_at: new Date().toISOString(),
    error: errorMessage,
  };
  _write(state);
}

function setBootstrapStarted() {
  const state = _read();
  state.bootstrap_started_at = new Date().toISOString();
  _write(state);
}

function getAllAccountStatuses() {
  return _read().accounts;
}

module.exports = { init, getAccountStatus, markAccountComplete, markAccountFailed, setBootstrapStarted, getAllAccountStatuses };
