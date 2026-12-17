'use strict';

// Persisted "last Google Sheets sync" status (hardening fix #9).
//
// runSheetsSync collects per-artist/per-tab failures into a results array with
// `ok:false` and only THROWS on a hard error (missing config / serialized-chain
// rejection). The scrape-triggered auto-sync previously only console.warn'd on a
// thrown error and ignored partial failures entirely — so the coworker could
// believe the sheet was current while it had silently stopped updating days ago.
//
// This module records a compact status after every real auto/manual sync
// (success clears a prior failure; any failure is recorded with the error), and
// the sheets:load-config IPC returns it so the settings UI can surface a
// "Last sync failed …" line instead of an always-green "Last synced …".

const path = require('path');
const fs = require('fs');
const log = require('electron-log');
const { atomicWriteSync } = require('./atomic-write');

function _statePath() {
  // Lazy require: store/shared/paths resolves app.getPath('userData') at load,
  // which is unavailable headless. Tests pass an explicit statePath instead.
  const { userDataPath } = require('./store/shared/paths');
  return path.join(userDataPath, 'sheets-sync-state.json');
}

// Pure: normalize a runSheetsSync outcome into the persisted status shape.
// `error` (a thrown/hard failure) takes precedence; otherwise any results entry
// with ok:false is a partial failure.
function _summarize({ accountId = null, results = null, error = null, at } = {}) {
  const stamp = at || new Date().toISOString();
  if (error) {
    const msg = String(error && error.message ? error.message : error);
    return { at: stamp, ok: false, accountId, failedCount: 1, syncedCount: 0, failures: [{ artist: null, error: msg }], error: msg };
  }
  const list = Array.isArray(results) ? results : [];
  const failures = list
    .filter((r) => r && r.ok === false)
    .map((r) => ({ artist: r.artist || null, error: String(r.error || 'unknown') }));
  return {
    at: stamp,
    ok: failures.length === 0,
    accountId,
    failedCount: failures.length,
    syncedCount: list.filter((r) => r && r.ok).length,
    failures: failures.slice(0, 20),
    ...(failures.length ? { error: failures[0].error } : {}),
  };
}

function recordSheetsSync({ accountId = null, results = null, error = null, at = null, statePath = null } = {}) {
  const record = _summarize({ accountId, results, error, at });
  try {
    atomicWriteSync(statePath || _statePath(), JSON.stringify(record, null, 2));
  } catch (e) {
    log.warn('[sheets-sync-state] failed to persist last-sync state:', e.message);
  }
  return record;
}

function readSheetsSyncState(statePath = null) {
  try {
    const p = statePath || _statePath();
    if (!fs.existsSync(p)) return null;
    const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch (e) {
    log.warn('[sheets-sync-state] failed to read last-sync state:', e.message);
    return null;
  }
}

module.exports = { recordSheetsSync, readSheetsSyncState, _summarize, _statePath };
