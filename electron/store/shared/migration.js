// Corruption tracking shared across all store domain modules.
// When any domain's JSON.parse throws, it calls _backupCorrupt(filePath)
// which backs up the bad file, records a warning, and blocks further
// writes until the renderer drains + acknowledges the warning.

const fs = require('fs');
const log = require('electron-log');
const { atomicWriteSync } = require('../../atomic-write');

// Populated when a JSON.parse fails on a critical file. The file is backed up
// and writes are blocked until the user acknowledges the banner.
const _corruptWarnings = []; // [{ filePath, backupPath, ts }]
const _blockedFiles = new Set(); // set of filePaths whose writes are blocked

// Bound the warning queue so an attacker or a sync tool that repeatedly
// corrupts a file cannot OOM the main process. Oldest wins eviction.
const MAX_CORRUPT_WARNINGS = 100;

function _backupCorrupt(filePath) {
  const ts = Date.now();
  const backupPath = `${filePath}.bak-${ts}`;
  try {
    const raw = fs.readFileSync(filePath);
    atomicWriteSync(backupPath, raw);
    log.error(`[store] Corrupt file backed up: ${backupPath}`);
  } catch (e) {
    log.error('[store] Failed to back up corrupt file:', e.message);
  }
  // Dedupe: keep only the newest warning per filePath so repeat failures on
  // the same file don't inflate the queue.
  for (let i = _corruptWarnings.length - 1; i >= 0; i--) {
    if (_corruptWarnings[i].filePath === filePath) _corruptWarnings.splice(i, 1);
  }
  _corruptWarnings.push({ filePath, backupPath, ts });
  while (_corruptWarnings.length > MAX_CORRUPT_WARNINGS) _corruptWarnings.shift();
  _blockedFiles.add(filePath);
}

/**
 * Returns all pending corrupt-file warnings without removing them.
 * Safe to call repeatedly — warnings persist until individually acknowledged.
 */
function peekCorruptWarnings() {
  return _corruptWarnings.slice();
}

/**
 * Returns all pending corrupt-file warnings and clears them from the queue.
 * Retains a copy in _lastDrained so a renderer crash doesn't lose warnings
 * permanently — peekCorruptWarnings() still returns the live array, and
 * unacknowledged warnings remain in _corruptWarnings until acknowledged.
 *
 * NOTE: kept for backward compatibility; callers that only need to read
 * should prefer peekCorruptWarnings().
 */
function drainCorruptWarnings() {
  // Return a copy without mutating — items stay until individually acknowledged
  return _corruptWarnings.slice();
}

/**
 * Acknowledge corruption for a specific file: unblock writes and allow
 * the user to re-enter data (e.g. re-type their API key after settings reset).
 */
function acknowledgeCorruptFile(filePath) {
  _blockedFiles.delete(filePath);
  const idx = _corruptWarnings.findIndex(w => w.filePath === filePath);
  if (idx !== -1) _corruptWarnings.splice(idx, 1);
}

function isBlocked(filePath) {
  return _blockedFiles.has(filePath);
}

// ---------------------------------------------------------------------------
// Schema migrations (additive only — never delete v3 keys)
// ---------------------------------------------------------------------------

const DEFAULT_UI_THEME = Object.freeze({
  mode:         'system',
  preset:       'indigo',
  customHue:    null,
  customChroma: null,
  cardStyle:    'outlined',
});

function migrateSettingsToV4(settings) {
  if (!('uiTheme' in settings)) {
    settings.uiTheme = { ...DEFAULT_UI_THEME };
  }
  if (settings.creativeAnalysisModel === 'gemma-3n') {
    settings.creativeAnalysisModel = 'gemma4:e4b';
  }
  if (settings.schemaVersion >= 4) return settings;
  settings.schemaVersion = 4;
  return settings;
}

module.exports = {
  _backupCorrupt,
  peekCorruptWarnings,
  drainCorruptWarnings,
  acknowledgeCorruptFile,
  isBlocked,
  _blockedFiles,
  _corruptWarnings,
  migrateSettingsToV4,
  DEFAULT_UI_THEME,
};
