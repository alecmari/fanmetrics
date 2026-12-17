'use strict';

/**
 * workspace-transfer.js
 *
 * Full-workspace backup/restore for migrating Fanmetrics between
 * machines.
 *
 * This module is deliberately separate from `setup-profile.js`:
 *   - `setup-profile.js` exports a lightweight, shareable roster (accounts +
 *     handles + non-secret schedule settings). Safe to hand to a coworker.
 *   - `workspace-transfer.js` exports the *entire* historical workspace —
 *     the SQLite database plus the JSON stores that still back compatibility
 *     paths — so a user can move their install to a new machine and have it
 *     come up with the same history, accounts, and IDs.
 *
 * Included in the bundle (zipped):
 *   - fanmetrics.sqlite            (canonical v2 store)
 *   - accounts.json                       (roster + tombstones compat)
 *   - tombstones.json
 *   - analytics-data/**                   (legacy snapshots, history, post-index, comments)
 *   - sqlite-import-state.json            (keeps bootstrap importer from re-running)
 *   - pitching-ledger.json                (pitching-CSV file_hash dedup ledger — keeps
 *                                          a restored workspace from re-importing the
 *                                          same Groover/SubmitHub/DailyPlaylists CSV)
 *   - settings.sanitized.json             (allowlisted non-secret preferences)
 *   - board.json                          (optional — the exporting Mac's Today
 *                                          layout and pins, handed in by the
 *                                          renderer from its local storage;
 *                                          decision 18, optimize-16 w1e)
 *   - workspace-transfer.manifest.json    (schema/version/includedSections/counts,
 *                                          plus `ownerObjects`: where each thing the
 *                                          owner creates lives inside the bundle)
 *
 * Intentionally EXCLUDED (never written into the bundle):
 *   - settings.json raw (contains the secret keys apifyToken / youtubeApiKey /
 *     facebookAccessToken / twitchClientSecret) — replaced by
 *     `settings.sanitized.json` with secrets scrubbed.
 *   - ig-sessions/ fb-sessions/ tt-sessions/ (browser sessions / cookies)
 *   - ai-cache/ (AI report cache, fingerprints)
 *   - usage-log.json (machine-local usage / debug history)
 *   - scheduler-state.json (machine-local scheduler timing)
 *   - sheets-sync-state.json (machine-local Google Sheets sync cursor / last-sync
 *     status — a per-machine progress marker, not cross-machine state)
 *   - *.corrupt.* quarantine backups from prior parse failures
 *   - electron-updater caches, Chromium profile caches, playwright temp dirs
 *
 * On import:
 *   - The zip is unpacked into a temp dir and validated against the manifest
 *     before any destructive action.
 *   - If the destination already has a workspace, the caller is expected to
 *     have gotten explicit user confirmation first. An optional safety backup
 *     (a zip of the current workspace) can be produced before replacement.
 *   - Replace semantics: transferable paths are deleted then overwritten.
 *     Browser-session directories, API secrets, AI cache, usage log, and
 *     scheduler state on the destination are preserved (or in the case of
 *     secrets and usage log, explicitly cleared if they existed).
 *   - After success, the caller should relaunch the app so every subsystem
 *     reopens against the imported workspace.
 */

const fs = require('fs');
const path = require('path');
const log = require('electron-log');
const { writeZip, readZipEntries } = require('./shared/zip');
const { atomicWriteSync } = require('./atomic-write');

// Dotfile names for the durable import protocol. Neither name appears in
// TRANSFERABLE_FILES / TRANSFERABLE_DIRS, and the leading '.' matches
// EXCLUDE_NAME_PATTERNS (/^\./), so they are never cleared by
// _clearTransferablePaths and never included in export bundles.
const IMPORT_MARKER_FILENAME = '.import-in-progress.json';
const IMPORT_ROLLBACK_FILENAME = '.import-rollback.zip';

const BUNDLE_SCHEMA = 'fanmetrics-workspace-transfer';
const BUNDLE_SCHEMA_VERSION = 1;
const MANIFEST_FILENAME = 'workspace-transfer.manifest.json';
const SANITIZED_SETTINGS_FILENAME = 'settings.sanitized.json';

// ── board.json (decision 18, optimize-16 w1e 2026-09-25) ───────────────────
// Pins and each Today layout stay per-Mac by design (renderer localStorage),
// but travel in the export. The renderer hands main a snapshot of exactly
// these local-storage keys; main validates it, writes board.json, and on
// import returns it (unknown keys dropped) for the renderer to restore. It is
// never written into userData: it is not machine state main reads.
const BOARD_FILENAME = 'board.json';
const BOARD_SCHEMA = 'fanmetrics-board';
const BOARD_SCHEMA_VERSION = 1;
// 2026-09-27 optimize-16 w2c: ask.pins.v1 (pinned answers, screens/explore/ask-pins.js) travels too.
const BOARD_KEY_RE = /^(?:today\.(?:boards\.v1|workspace\.v1|layout\.v2|pins\.v1|tasks\.v1\.[A-Za-z0-9_-]{1,64})|ask\.pins\.v1)$/;
const BOARD_VALUE_MAX = 512 * 1024;
const BOARD_TOTAL_MAX = 2 * 1024 * 1024;
const BOARD_KEYS_MAX = 64;
// The largest board.json this module writes or reads (audit fix 2026-09-25).
// The values total at most BOARD_TOTAL_MAX characters; JSON escaping and UTF-8
// can roughly double that, so 8 MiB is room for any board we wrote. Export
// skips a board whose file would be larger; import skips a larger entry
// BEFORE JSON.parse, so a hand-made bundle cannot make main parse a huge blob.
const BOARD_FILE_MAX = 8 * 1024 * 1024;

/**
 * sanitizeBoard(board) → { v, storage: { key: string } } | null.
 * Accepts `{ storage: { key: string } }` (or a bare `{ key: string }` map).
 * Keys outside the allowlist are DROPPED (import ignores unknown keys);
 * non-string values are dropped. Throws a readable Error when the board is
 * too large to be a board. null when nothing survives.
 */
function sanitizeBoard(board) {
  if (board == null) return null;
  if (typeof board !== 'object' || Array.isArray(board)) throw new Error('The Today layout could not be read, so it was not exported.');
  const src = board.storage && typeof board.storage === 'object' && !Array.isArray(board.storage) ? board.storage : board;
  const storage = {};
  let total = 0;
  let n = 0;
  for (const [key, value] of Object.entries(src)) {
    if (!BOARD_KEY_RE.test(key) || typeof value !== 'string') continue;
    if (value.length > BOARD_VALUE_MAX) throw new Error(`The Today layout entry "${key}" is too large to export.`);
    total += value.length;
    n += 1;
    if (total > BOARD_TOTAL_MAX || n > BOARD_KEYS_MAX) throw new Error('The Today layout is too large to export.');
    storage[key] = value;
  }
  return n ? { v: BOARD_SCHEMA_VERSION, storage } : null;
}

// Where each thing the owner creates lives inside a bundle (manifest.ownerObjects).
function _ownerObjects(hasBoard) {
  return {
    journal: 'fanmetrics.sqlite: journal_notes (Journal notes and tasks)',
    goals: 'fanmetrics.sqlite: goals',
    releaseWindows: 'fanmetrics.sqlite: release_windows',
    hiddenSpans: 'fanmetrics.sqlite: chart_hidden_spans (spans hidden on charts; readings are never removed)',
    savedQuestions: 'fanmetrics.sqlite: saved_investigations',
    board: hasBoard ? `${BOARD_FILENAME} (the Today layout and pins of the Mac that exported)` : null,
  };
}

// Top-level transferable files. Order matters only for the manifest / logs.
const TRANSFERABLE_FILES = Object.freeze([
  'fanmetrics.sqlite',
  'accounts.json',
  'tombstones.json',
  'sqlite-import-state.json',
  // file_hash dedup ledger for pitching-CSV imports (Groover/SubmitHub/
  // DailyPlaylists). Lives at the userData root (electron/store/pitching-ledger-store.js).
  // Must travel so a restored workspace doesn't re-import — and double-count — a
  // pitching CSV it has already committed.
  'pitching-ledger.json',
]);

// Top-level transferable directories (recursive). All files inside are carried
// verbatim except dot-files and files matching EXCLUDE_NAME_PATTERNS below.
const TRANSFERABLE_DIRS = Object.freeze([
  'analytics-data',
]);

// Dirs under userData that must never appear in a transfer bundle, matched by
// top-level name on export (and intentionally skipped by the importer when it
// clears the destination).
const EXCLUDED_TOP_LEVEL = Object.freeze(new Set([
  // Browser sessions (platform-scoped; machine-local by design)
  'ig-sessions',
  'fb-sessions',
  'tt-sessions',
  // AI cache and model artifacts
  'ai-cache',
  'ai-models',
  // Updater cache
  'pending',
  '__update__',
  // Chromium / Electron runtime state (if userData points at a full profile)
  'Cache',
  'Code Cache',
  'GPUCache',
  'Session Storage',
  'Local Storage',
  'IndexedDB',
  'Service Worker',
  'blob_storage',
  'Shared Dictionary',
  'DawnGraphiteCache',
  'DawnWebGPUCache',
]));

// Top-level files that must never be transferred (usage/debug history, raw
// settings with secrets, machine-local scheduler state, corruption backups).
const EXCLUDED_TOP_LEVEL_FILES = Object.freeze(new Set([
  'settings.json',         // replaced by settings.sanitized.json
  'usage-log.json',        // Usage & Debug local history
  'scheduler-state.json',  // machine-local timing
  'mesh-keys.enc',         // mesh device identity; excluded by allowlist, listed for clarity
  // Google Sheets last-sync status/cursor (electron/sheets-sync-state.js). It is
  // a per-machine progress marker — it records whether THIS machine's auto/manual
  // Sheets sync last succeeded and what failed, and pairs with the machine-local
  // sheetsServiceAccountJsonPath. It carries no cross-machine state worth moving,
  // so it is excluded explicitly rather than left silently undeclared.
  'sheets-sync-state.json',
]));

// Regex applied to the basename of every file we'd otherwise include.
const EXCLUDE_NAME_PATTERNS = Object.freeze([
  /\.corrupt(\.|$)/i,    // *.corrupt.<ts>.<ext> quarantine backups
  /\.tmp(\.|$)/i,        // atomic-write temporaries
  /\.lock(file)?$/i,     // proper-lockfile markers
  /^\./,                 // dotfiles (.DS_Store, .shared is handled at dir level)
]);

// Explicit allowlist of settings keys that are safe to transfer. Anything not
// on this list is dropped during sanitization (deny-by-default), so a future
// secret added to the settings schema cannot silently leak into a bundle. This
// is the non-secret, machine-PORTABLE subset of ALLOWED_SETTINGS_KEYS
// (electron/shared/validate.js) — when a new portable preference is added there,
// add it here too.
//
// Deliberately NOT transferable (deny-by-default already keeps them out — listed
// here so the omissions are intentional, not forgotten):
//   - Secrets: apifyToken, youtubeApiKey, facebookAccessToken, twitchClientSecret
//     (also scrubbed on import — see SECRET_SETTINGS_KEYS / SECRET_KEY_PATTERN).
//   - Machine-local hardware tuning: aiGpuLayers, aiContextSize (GPU/RAM-specific).
//   - Local filesystem paths that won't resolve on the destination machine:
//     aiLoraAdapters ([{ filePath }]) and sheetsServiceAccountJsonPath.
//   - Machine-local sync switches (1.7): editionSync, observationDrain. Whether THIS Mac
//     shares/receives team numbers must not follow a workspace bundle to another Mac.
//   - The collector switch (1.8.4): collectorMode. Which Mac sweeps for the team is a
//     per-Mac decision; moving data to another Mac must never make it a collector.
const TRANSFERABLE_SETTINGS_KEYS = Object.freeze([
  // Scheduler / auto-scrape preferences
  'autoScrapeEnabled',
  'autoScrapeHour',
  'autoScrapePerArtist',
  'scrapingFrequency',
  'scrapingDayOfWeek',
  // Scraping-accuracy toggles + user-curated overrides (accuracy/provenance work)
  'scrapingPreferExact',
  'scrapingAlertDrop',
  'scrapingFlagRounded',
  'roundedConfirmed',
  'facebookManualFollowers',
  // UI / theme / display + retention preferences
  'theme',
  'uiTheme',
  'notificationsEnabled',
  'checkForUpdates',
  'analyticsRetentionDays',
  // Workspace identity + export defaults (W1 cluster)
  'organizationMode',
  'workspaceName',
  'workspaceTimezone',
  'exportDefaults',
  // Per-artist capture-session scoping. The browser sessions themselves are
  // excluded (machine-local cookies); only the scope *preference* travels.
  'captureSessionScopes',
  // Local AI lab preferences — non-secret, non-hardware. The model selection is
  // portable; GPU layers / context size / LoRA file paths are not.
  //
  // RETIRED 2026-08-27 (U7): 'aiRunOnBattery' — the "power policy" half of this
  // pair. Its only reader was `electron/ai/auto-analysis.js`, retired under the
  // owner's U7 ruling, so transferring it would carry a preference the receiving
  // machine has no code to honour. An existing bundle that still contains the
  // key is unaffected: an unlisted key is simply dropped on import.
  'aiEnabled',
  'aiModel',
  'creativeAnalysisEnabled',
  'creativeAnalysisAutoQueue',
  // Google Sheets sync: the non-secret target spreadsheet id + the auto-sync
  // toggle travel. The service-account JSON PATH is machine-local (excluded), and
  // the sync cursor lives in sheets-sync-state.json (also excluded as machine-local).
  'sheetsSpreadsheetId',
  'sheetsAutoSyncEnabled',
  // Twitch: the client ID is non-secret (ships a default, readable by the
  // renderer). The client SECRET is never transferred.
  'twitchClientId',
]);

// Keys whose values on the destination must be cleared after import even if
// they were previously set locally. Keeps a destination from retaining the old
// owner's API secrets. Mirrors settings-store.js SECRET_KEYS exactly so the two
// lists cannot drift apart.
const SECRET_SETTINGS_KEYS = Object.freeze([
  'apifyToken',
  'youtubeApiKey',
  'facebookAccessToken',
  'twitchClientSecret',
]);
// Defensive pattern — any future key that looks secret-like is also scrubbed.
const SECRET_KEY_PATTERN = /token|secret|password|apikey|api_key/i;

// -----------------------------------------------------------------------------
// Helpers
// -----------------------------------------------------------------------------

function _safeStat(p) {
  try { return fs.statSync(p); } catch (_) { return null; }
}

function _readFileSafe(p) {
  try { return fs.readFileSync(p); } catch (_) { return null; }
}

function _isExcludedBasename(name) {
  for (const re of EXCLUDE_NAME_PATTERNS) {
    if (re.test(name)) return true;
  }
  return false;
}

// Recursively enumerate files under `dir` (absolute), returning
// [{ abs, rel }] where `rel` is relative to `dir`. Skips excluded basenames.
function _walkDir(dir, baseRel) {
  const out = [];
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); }
  catch (_) { return out; }
  for (const ent of entries) {
    if (_isExcludedBasename(ent.name)) continue;
    const abs = path.join(dir, ent.name);
    const rel = baseRel ? path.posix.join(baseRel, ent.name) : ent.name;
    if (ent.isDirectory()) {
      out.push(..._walkDir(abs, rel));
    } else if (ent.isFile()) {
      out.push({ abs, rel });
    }
  }
  return out;
}

// Before copying the live SQLite file we MUST fold its write-ahead log into the
// main .sqlite, otherwise committed-but-uncheckpointed writes (which live only
// in the -wal sidecar that the bundle does NOT carry) are silently missing from
// the export. TRUNCATE leaves one self-contained file. This is scoped to the
// LIVE workspace: it only runs when the open DB's path is the file we're about
// to read, and it is a hard no-op (lazy require, fully guarded) when no DB is
// initialized — e.g. unit tests that export placeholder directories.
function _checkpointLiveDbForExport(userDataDir) {
  try {
    const conn = require('./v2/db/connection');
    const livePath = typeof conn.getDatabasePath === 'function' ? conn.getDatabasePath() : null;
    const exportedDbPath = path.join(userDataDir, 'fanmetrics.sqlite');
    if (!livePath || path.resolve(livePath) !== path.resolve(exportedDbPath)) {
      _foldClosedDbWal(exportedDbPath);
      return;
    }
    const res = conn.checkpointDatabase('TRUNCATE');
    if (!res || !res.ok) {
      log.warn(`[workspace-transfer] pre-export WAL checkpoint did not fully complete: ${JSON.stringify(res)}`);
    }
  } catch (err) {
    log.warn('[workspace-transfer] pre-export WAL checkpoint failed:', err.message);
  }
}

// fix16 ipc-guard (ipc-surface-r2-1): a CLOSED database can still have
// committed rows only in its -wal (the app died before a checkpoint). Now that
// an import removes the sidecars, the snapshots taken before it (the safety
// backup and the rollback bundle, which carry the main file only) must hold
// those rows, so fold the -wal in with a short-lived connection first.
// Best-effort: a corrupt database (the rescue case) just stays as it is.
function _foldClosedDbWal(dbPath) {
  try {
    const wal = `${dbPath}-wal`;
    if (!fs.existsSync(dbPath) || !fs.existsSync(wal) || fs.statSync(wal).size === 0) return;
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(dbPath);
    try { db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } finally { db.close(); }
  } catch (err) {
    log.warn('[workspace-transfer] could not fold a closed database\'s WAL:', err.message);
  }
}

function _sanitizeSettings(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const key of TRANSFERABLE_SETTINGS_KEYS) {
    if (Object.prototype.hasOwnProperty.call(raw, key)) {
      out[key] = raw[key];
    }
  }
  return out;
}

// IMP-1 / IMP-31: a bundle without a real, non-empty SQLite DB is useless — an
// export that produced one would leave a coworker's import permanently empty,
// and an import that accepted one would wipe the destination's real DB for
// nothing. Both directions check the same shape: an entry named
// 'fanmetrics.sqlite' whose data is a non-empty Buffer.
function _hasUsableSqliteEntry(entries) {
  const entry = entries.find((e) => e.name === 'fanmetrics.sqlite');
  return Boolean(entry && entry.data && entry.data.length > 0);
}

function _exportMissingDbError(userDataDir) {
  const error = new Error(
    `workspace export refused: fanmetrics.sqlite could not be read (missing, unreadable, or empty) `
    + `in "${userDataDir}" — a bundle without the canonical database would leave an importer permanently empty.`
  );
  error.code = 'E_EXPORT_MISSING_DB';
  return error;
}

function _importMissingDbError() {
  const error = new Error(
    'workspace import refused: bundle does not contain a non-empty fanmetrics.sqlite — '
    + 'importing it would leave the destination without a database. The destination was NOT modified.'
  );
  error.code = 'E_IMPORT_MISSING_DB';
  return error;
}

function _stripSecretKeys(settingsObj) {
  if (!settingsObj || typeof settingsObj !== 'object') return settingsObj;
  const cleared = { ...settingsObj };
  for (const k of SECRET_SETTINGS_KEYS) {
    if (k in cleared) cleared[k] = '';
  }
  for (const k of Object.keys(cleared)) {
    if (SECRET_SETTINGS_KEYS.includes(k)) continue;
    if (SECRET_KEY_PATTERN.test(k) && typeof cleared[k] === 'string' && cleared[k].length > 0) {
      cleared[k] = '';
    } else if (cleared[k] && typeof cleared[k] === 'object') {
      cleared[k] = _scrubNested(cleared[k], 1);
    } else if (typeof cleared[k] === 'string') {
      cleared[k] = _scrubString(cleared[k]);
    }
  }
  return cleared;
}

// fix16 mop-up (edition-write-r2-6): a transferable setting's VALUE can be an
// object (per-artist maps, export defaults). Inside one, a secret-shaped key is
// dropped and a machine-local absolute path becomes '' at every depth, so
// neither a bundle nor a signed edition carries one. Depth-bounded.
const LOCAL_PATH_RE = /^(?:~[\/]|\/(?:Users|home|Volumes|private|var|tmp)\/|[A-Za-z]:[\/])/;
function _isLocalPath(v) {
  return typeof v === 'string' && LOCAL_PATH_RE.test(v.trim());
}
// Nested keys are free-form (no fixed list to check against), so the secret
// test is wider than the top-level one: password/bearer/cookie/credential
// stems anywhere, short stems (pw, pwd, pass, auth, sid) as a whole key
// segment (fix16 mop-up C9).
const NESTED_SECRET_KEY_PATTERN = /token|secret|passw|api[_-]?key|apikey|bearer|cookie|credential|(?:^|[_.-])(?:pw|pwd|pass|auth|sid)(?:$|[_.-])/i;
// A home directory named inside a longer string ('see /Users/alec/x.json')
// becomes '~', so the account name never travels.
function _scrubString(x) {
  if (_isLocalPath(x)) return '';
  if (typeof x !== 'string') return x;
  return x.replace(/\/(?:Users|home)\/[^/\s"')]+/gi, '~').replace(/\b[A-Za-z]:[\\/]+Users[\\/]+[^\\/\s"')]+/gi, '~');
}
function _scrubNested(v, depth) {
  if (depth > 8) return Array.isArray(v) ? [] : {};
  if (Array.isArray(v)) {
    return v.map((x) => (x && typeof x === 'object' ? _scrubNested(x, depth + 1) : _scrubString(x)));
  }
  const out = {};
  for (const [k, x] of Object.entries(v)) {
    if (SECRET_KEY_PATTERN.test(k) || NESTED_SECRET_KEY_PATTERN.test(k)) continue;
    if (x && typeof x === 'object') out[k] = _scrubNested(x, depth + 1);
    else out[k] = _scrubString(x);
  }
  return out;
}

// -----------------------------------------------------------------------------
// Export
// -----------------------------------------------------------------------------

/**
 * Build and write a workspace-transfer zip for the given userData dir.
 *
 * @param {string} userDataDir - absolute path to the source workspace
 * @param {string} outPath     - absolute path where the .zip should be written
 * @param {object} [opts]
 * @param {string} [opts.appVersion] - stored in the manifest for diagnostics
 * @param {boolean} [opts.requireDb] - default true. When true (the normal,
 *   user-facing export/backup path), refuse with a typed error (IMP-1) rather
 *   than silently produce a bundle whose fanmetrics.sqlite is missing,
 *   unreadable, or empty. Pass false only for the internal always-taken
 *   pre-import rollback snapshot (importWorkspace Step 3.5), which legitimately
 *   runs against a brand-new destination that has never had a DB yet.
 * @param {object} [opts.board] - the renderer's per-Mac Today layout and pins
 *   (decision 18). Never blocks the export: a board that fails sanitizeBoard
 *   or is too large is left out and named in `boardSkipped`.
 * @returns {{ ok: true, path: string, counts: object, manifest: object, bytes: number, boardSkipped: string|null }}
 */
function exportWorkspace(userDataDir, outPath, opts = {}) {
  if (!userDataDir || typeof userDataDir !== 'string') throw new Error('userDataDir is required');
  if (!outPath || typeof outPath !== 'string') throw new Error('outPath is required');

  const entries = [];
  const included = { files: [], dirs: [] };
  const counts = { files: 0, bytes: 0 };

  // 0. Fold the live DB's WAL into the main file BEFORE reading any bytes, so a
  //    busy session's committed writes are captured in the bundle.
  _checkpointLiveDbForExport(userDataDir);

  // 1. Top-level transferable files (raw copy).
  for (const name of TRANSFERABLE_FILES) {
    const abs = path.join(userDataDir, name);
    if (EXCLUDED_TOP_LEVEL_FILES.has(name)) continue; // defensive
    const stat = _safeStat(abs);
    if (!stat || !stat.isFile()) continue;
    const data = _readFileSafe(abs);
    if (!data) continue;
    entries.push({ name, data });
    included.files.push(name);
    counts.files += 1;
    counts.bytes += data.length;
  }

  // IMP-1: fail typed (not silently succeed) when the canonical SQLite DB
  // could not be read or is missing/empty. Without this, the loop above
  // simply `continue`s past a stat/read failure and the export would return
  // { ok: true } for a bundle that has no usable database at all.
  if (opts.requireDb !== false && !_hasUsableSqliteEntry(entries)) {
    throw _exportMissingDbError(userDataDir);
  }

  // 2. Sanitized settings (allowlisted keys only; secrets never written).
  let sanitizedSettings = {};
  try {
    const rawPath = path.join(userDataDir, 'settings.json');
    if (fs.existsSync(rawPath)) {
      const parsed = JSON.parse(fs.readFileSync(rawPath, 'utf8'));
      sanitizedSettings = _sanitizeSettings(parsed);
    }
  } catch (err) {
    log.warn('[workspace-transfer] settings.json parse failed — exporting empty settings:', err.message);
  }
  const sanitizedBuf = Buffer.from(JSON.stringify(sanitizedSettings, null, 2), 'utf8');
  entries.push({ name: SANITIZED_SETTINGS_FILENAME, data: sanitizedBuf });
  included.files.push(SANITIZED_SETTINGS_FILENAME);
  counts.files += 1;
  counts.bytes += sanitizedBuf.length;

  // 2b. board.json — the per-Mac Today layout and pins the renderer handed in.
  // Audit fix 2026-09-25: a board that fails its check never blocks the
  // export. It is left out, and `boardSkipped` says why, so the caller can
  // tell the owner the database was exported without the layout.
  let board = null;
  let boardSkipped = null;
  try {
    board = sanitizeBoard(opts.board == null ? null : opts.board);
  } catch (err) {
    board = null;
    boardSkipped = err.message;
  }
  if (board) {
    const boardBuf = Buffer.from(JSON.stringify({ schema: BOARD_SCHEMA, ...board }, null, 2), 'utf8');
    if (boardBuf.length > BOARD_FILE_MAX) {
      board = null;
      boardSkipped = 'The Today layout is too large to export.';
    } else {
      entries.push({ name: BOARD_FILENAME, data: boardBuf });
      included.files.push(BOARD_FILENAME);
      counts.files += 1;
      counts.bytes += boardBuf.length;
    }
  }
  if (boardSkipped) log.warn('[workspace-transfer] board.json left out of the export:', boardSkipped);

  // 3. Top-level transferable directories (recursive).
  for (const dirName of TRANSFERABLE_DIRS) {
    const abs = path.join(userDataDir, dirName);
    const stat = _safeStat(abs);
    if (!stat || !stat.isDirectory()) continue;
    const found = _walkDir(abs, dirName);
    for (const entry of found) {
      const data = _readFileSafe(entry.abs);
      if (!data) continue;
      entries.push({ name: entry.rel, data });
      counts.files += 1;
      counts.bytes += data.length;
    }
    included.dirs.push(dirName);
  }

  // 4. Manifest — appended last so validators can see counts and section list.
  const manifest = {
    schema: BUNDLE_SCHEMA,
    version: BUNDLE_SCHEMA_VERSION,
    exportedAt: new Date().toISOString(),
    appVersion: opts.appVersion || null,
    includedSections: {
      files: included.files.slice().sort(),
      dirs: included.dirs.slice().sort(),
    },
    ownerObjects: _ownerObjects(!!board),
    excludedSections: {
      dirs: Array.from(EXCLUDED_TOP_LEVEL).sort(),
      files: Array.from(EXCLUDED_TOP_LEVEL_FILES).sort(),
      notes: [
        'Browser sessions (ig-sessions/fb-sessions/tt-sessions) are intentionally omitted.',
        'API secrets (apifyToken, youtubeApiKey, facebookAccessToken, twitchClientSecret) and any key matching token/secret/password/apikey are scrubbed from the sanitized settings file.',
        'AI cache (ai-cache/) and usage/debug log (usage-log.json) are intentionally omitted.',
        'sheets-sync-state.json is omitted as a machine-local Google Sheets sync cursor.',
      ],
    },
    counts: {
      files: counts.files + 1, // +1 for the manifest itself
      bytes: counts.bytes,
    },
  };
  const manifestBuf = Buffer.from(JSON.stringify(manifest, null, 2), 'utf8');
  entries.push({ name: MANIFEST_FILENAME, data: manifestBuf });

  const bytes = writeZip(outPath, entries);

  log.info(`[workspace-transfer] export complete: ${counts.files + 1} files, ${bytes} bytes → ${outPath}`);
  return { ok: true, path: outPath, counts, manifest, bytes, boardSkipped };
}

// -----------------------------------------------------------------------------
// Import
// -----------------------------------------------------------------------------

/**
 * readBundleBoard(entries) → { v, storage } | null. The bundle's board.json,
 * validated with unknown keys dropped. A missing, unreadable or oversized
 * board is null — it never fails an import (the database is what matters).
 */
function readBundleBoard(entries) {
  const entry = (Array.isArray(entries) ? entries : []).find((e) => e && e.name === BOARD_FILENAME);
  if (!entry || !entry.data) return null;
  // Audit fix 2026-09-25: size first, parse second.
  const size = typeof entry.data.length === 'number' ? entry.data.length : Infinity;
  if (size > BOARD_FILE_MAX) {
    log.warn(`[workspace-transfer] board.json ignored: ${size} bytes is larger than any board this app writes`);
    return null;
  }
  try {
    const parsed = JSON.parse(entry.data.toString('utf8'));
    if (!parsed || typeof parsed !== 'object' || parsed.schema !== BOARD_SCHEMA) return null;
    if (Number.isFinite(parsed.v) && parsed.v > BOARD_SCHEMA_VERSION) return null;
    return sanitizeBoard({ storage: parsed.storage });
  } catch (err) {
    log.warn('[workspace-transfer] board.json ignored:', err.message);
    return null;
  }
}

function _validateManifest(manifest) {
  if (!manifest || typeof manifest !== 'object') return 'manifest missing or not an object';
  if (manifest.schema !== BUNDLE_SCHEMA) return `unexpected schema "${manifest.schema}" (wanted "${BUNDLE_SCHEMA}")`;
  if (!Number.isFinite(manifest.version) || manifest.version < 1) return 'manifest version missing or invalid';
  if (manifest.version > BUNDLE_SCHEMA_VERSION) {
    return `bundle version ${manifest.version} is newer than this app supports (${BUNDLE_SCHEMA_VERSION})`;
  }
  if (!manifest.includedSections || typeof manifest.includedSections !== 'object') return 'manifest.includedSections missing';
  return null;
}

/**
 * Inspect a zip without touching the live workspace. Returns
 * { manifest, entries } or throws if the bundle is malformed.
 */
function inspectBundle(zipPath) {
  const entries = readZipEntries(zipPath);
  const manifestEntry = entries.find((e) => e.name === MANIFEST_FILENAME);
  if (!manifestEntry) throw new Error(`bundle is missing ${MANIFEST_FILENAME}`);
  let manifest;
  try { manifest = JSON.parse(manifestEntry.data.toString('utf8')); }
  catch (err) { throw new Error(`manifest is not valid JSON: ${err.message}`); }
  const problem = _validateManifest(manifest);
  if (problem) throw new Error(`invalid bundle: ${problem}`);
  return { manifest, entries };
}

// Returns true if the destination looks non-empty (has any transferable
// content that would be clobbered). Used to decide whether to prompt.
function destinationHasWorkspace(userDataDir) {
  if (!userDataDir) return false;
  for (const f of TRANSFERABLE_FILES) {
    if (_safeStat(path.join(userDataDir, f))) return true;
  }
  for (const d of TRANSFERABLE_DIRS) {
    const abs = path.join(userDataDir, d);
    const st = _safeStat(abs);
    if (st && st.isDirectory()) {
      try {
        if (fs.readdirSync(abs).some((n) => !_isExcludedBasename(n))) return true;
      } catch (_) { /* fall through */ }
    }
  }
  return false;
}

// Build a safety-backup zip from the current workspace. Separate from the
// normal export so a caller can take the snapshot even when the import is
// going to be cancelled afterwards for unrelated reasons.
// SQLite sidecars of fanmetrics.sqlite. Never transferred; removed with
// the database whenever an import (or its rollback / boot recovery) replaces it.
const DB_SIDECAR_FILES = Object.freeze([
  'fanmetrics.sqlite-wal',
  'fanmetrics.sqlite-shm',
  'fanmetrics.sqlite-journal',
]);

function buildSafetyBackup(userDataDir, outPath, opts = {}) {
  return exportWorkspace(userDataDir, outPath, opts);
}

// Delete every transferable file/dir from the destination. Everything else
// (browser sessions, ai-cache, usage-log, scheduler state, anything not on
// our transferable lists) is left untouched.
// The database's sidecars. Throws when one cannot be removed: a -wal left from
// the replaced database is replayed by SQLite onto the IMPORTED file at the next
// open, so the owner would see the old data after a "successful" import.
// backup-service's restore removes them for the same reason.
function _removeDbSidecars(userDataDir) {
  for (const name of DB_SIDECAR_FILES) {
    fs.rmSync(path.join(userDataDir, name), { force: true });
  }
}

function _clearTransferablePaths(userDataDir) {
  // fix16 ipc-guard (ipc-surface-r2-1): sidecars first, so a failure to remove
  // one throws before the database itself is gone.
  _removeDbSidecars(userDataDir);
  for (const name of TRANSFERABLE_FILES) {
    const abs = path.join(userDataDir, name);
    try { if (fs.existsSync(abs)) fs.rmSync(abs, { force: true }); }
    catch (err) { log.warn(`[workspace-transfer] failed to remove ${name}:`, err.message); }
  }
  for (const dir of TRANSFERABLE_DIRS) {
    const abs = path.join(userDataDir, dir);
    try { if (fs.existsSync(abs)) fs.rmSync(abs, { recursive: true, force: true }); }
    catch (err) { log.warn(`[workspace-transfer] failed to remove ${dir}/:`, err.message); }
  }
  // Also drop settings.json — we'll write a fresh, secret-scrubbed one below.
  try {
    const sp = path.join(userDataDir, 'settings.json');
    if (fs.existsSync(sp)) fs.rmSync(sp, { force: true });
  } catch (err) {
    log.warn('[workspace-transfer] failed to remove settings.json:', err.message);
  }
}

function _writeEntryToUserData(userDataDir, entry) {
  // Reject path traversal. Archive entries were already normalized by the
  // writer, but a hand-crafted bundle could still try '..' — defense in depth.
  const normalized = entry.name.replace(/\\/g, '/').replace(/^\/+/, '');
  if (normalized.split('/').some((seg) => seg === '..' || seg === '')) {
    throw new Error(`refusing to extract suspicious path "${entry.name}"`);
  }
  // Manifest + sanitized-settings are consumed specially, not copied raw.
  if (normalized === MANIFEST_FILENAME) return false;
  if (normalized === SANITIZED_SETTINGS_FILENAME) return false;
  // board.json is handed back to the renderer (readBundleBoard), never written.
  if (normalized === BOARD_FILENAME) return false;

  // Only allow entries whose top-level component is on our transferable list.
  const top = normalized.split('/')[0];
  if (!TRANSFERABLE_FILES.includes(top) && !TRANSFERABLE_DIRS.includes(top)) {
    log.warn(`[workspace-transfer] skipping unexpected entry "${normalized}"`);
    return false;
  }

  const dest = path.join(userDataDir, normalized);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  atomicWriteSync(dest, entry.data);
  return true;
}

// Materialize settings.json from a bundle's sanitized-settings entry, with all
// secrets explicitly scrubbed. Always writes the file so the destination never
// inherits the previous owner's tokens.
function _materializeSettings(userDataDir, entries) {
  const sanitizedEntry = entries.find((e) => e.name === SANITIZED_SETTINGS_FILENAME);
  let incomingSettings = {};
  if (sanitizedEntry) {
    try { incomingSettings = JSON.parse(sanitizedEntry.data.toString('utf8')); }
    catch (err) { log.warn('[workspace-transfer] sanitized settings was not valid JSON:', err.message); }
  }
  const finalSettings = _stripSecretKeys(_sanitizeSettings(incomingSettings));
  // Force every known secret key to empty so the destination never inherits the
  // previous owner's tokens, even in the degraded/legacy path where a secret
  // somehow survived sanitization. (The real secrets live encrypted in the
  // secret-store; settings.json holds only blanks.)
  for (const k of SECRET_SETTINGS_KEYS) finalSettings[k] = '';
  atomicWriteSync(path.join(userDataDir, 'settings.json'), Buffer.from(JSON.stringify(finalSettings, null, 2), 'utf8'));
}

// Extract a validated bundle's entries into the destination (write transferable
// files/dirs + materialize settings). Caller is responsible for clearing the
// destination first. Returns the write tally.
function _extractBundle(userDataDir, entries) {
  let writtenFiles = 0;
  let writtenBytes = 0;
  for (const entry of entries) {
    if (_writeEntryToUserData(userDataDir, entry)) {
      writtenFiles += 1;
      writtenBytes += entry.data.length;
    }
  }
  _materializeSettings(userDataDir, entries);
  return { writtenFiles, writtenBytes };
}

/**
 * Import a workspace-transfer zip into `userDataDir`, replacing the current
 * transferable workspace state.
 *
 * The caller is responsible for obtaining user confirmation BEFORE calling
 * this function — this function does not prompt.
 *
 * @param {string} zipPath
 * @param {string} userDataDir
 * @param {object} [opts]
 * @param {string} [opts.backupPath] - if provided, write a safety backup zip here before replacing
 * @param {object} [opts.backupBoard] - this Mac's board ({ storage }) to include in that backup as board.json
 * @param {() => void} [opts.onBeforeReplace] - hook to close DB handles etc. before files are swapped
 * @returns {{ ok: true, reloadRequired: true, backupPath: string|null, manifest: object, counts: object }}
 */
function importWorkspace(zipPath, userDataDir, opts = {}) {
  if (!zipPath || typeof zipPath !== 'string') throw new Error('zipPath is required');
  if (!userDataDir || typeof userDataDir !== 'string') throw new Error('userDataDir is required');

  // Step 1: validate the bundle entirely before touching the destination.
  const { manifest, entries } = inspectBundle(zipPath);

  // Step 1.5 (IMP-31): a rollback zip protects against a MID-FLIGHT failure
  // once the destructive clear has started, but it does nothing for a bundle
  // that is simply missing its DB — that would clear+extract "successfully"
  // and land a db-less workspace. Verify the extracted bundle actually
  // contains a non-empty sqlite BEFORE any destructive step (before even the
  // safety backup / onBeforeReplace DB-close hook), so a db-less bundle
  // aborts with the destination completely untouched.
  if (!_hasUsableSqliteEntry(entries)) {
    throw _importMissingDbError();
  }

  // Step 2: optional safety backup. Do this BEFORE onBeforeReplace so we
  // capture the live state while DB handles are still open on the old files.
  let backupPath = null;
  if (opts.backupPath) {
    try {
      // W1: requireDb: false. IMP-1's missing-DB guard exists to stop a
      // user-facing EXPORT from silently shipping a workspace with no database
      // in it. This backup is the opposite situation: it is a snapshot of what
      // is being REPLACED, and the headline reason to import a workspace at all
      // is that the destination's DB is missing or corrupt. Requiring a usable
      // DB here aborted the import — with "safety backup failed — workspace was
      // NOT modified" — precisely in the rescue scenario, and the user had
      // explicitly asked for the backup. A backup of a broken workspace is
      // still worth taking; refusing to take one helps nobody.
      // Audit fix 2026-09-25: the backup also carries THIS Mac's Today layout
      // and pins when the renderer handed them in (opts.backupBoard), so a
      // restore from the backup brings the layout back too. A board that fails
      // its check is left out of the backup; it never aborts the import.
      buildSafetyBackup(userDataDir, opts.backupPath, {
        appVersion: manifest.appVersion || null,
        requireDb: false,
        board: opts.backupBoard == null ? null : opts.backupBoard,
      });
      backupPath = opts.backupPath;
    } catch (err) {
      log.error('[workspace-transfer] safety backup failed:', err.message);
      // Per contract: if user requested a backup and it fails, we abort.
      throw new Error(`safety backup failed — workspace was NOT modified: ${err.message}`);
    }
  }

  // Step 3: caller-provided hook — close SQLite, flush stores, etc.
  if (typeof opts.onBeforeReplace === 'function') {
    try { opts.onBeforeReplace(); }
    catch (err) {
      throw new Error(`onBeforeReplace failed — workspace was NOT modified: ${err.message}`);
    }
  }

  // Step 3.5: ALWAYS snapshot the current transferable workspace to a DURABLE
  // rollback bundle inside userDataDir BEFORE the destructive clear.
  // Stored as a dotfile so it is never included in exports and never cleared by
  // _clearTransferablePaths (which only removes TRANSFERABLE_FILES/DIRS).
  // If we cannot snapshot, abort without modifying anything.
  // requireDb: false — this snapshot legitimately runs against a destination
  // that has never had a DB (e.g. the very first import into a fresh install);
  // IMP-1's missing-DB guard is for user-facing export/backup, not this
  // internal bookkeeping artifact.
  const rollbackPath = path.join(userDataDir, IMPORT_ROLLBACK_FILENAME);
  const markerPath = path.join(userDataDir, IMPORT_MARKER_FILENAME);
  try {
    buildSafetyBackup(userDataDir, rollbackPath, { appVersion: manifest.appVersion || null, requireDb: false });
  } catch (err) {
    throw new Error(`pre-import rollback snapshot failed — workspace was NOT modified: ${err.message}`);
  }

  // Write the interrupted-import marker AFTER the rollback snapshot is durable
  // and BEFORE the destructive clear. A hard KILL after this point is recoverable
  // via recoverInterruptedImport() on the next boot.
  try {
    atomicWriteSync(markerPath, Buffer.from(JSON.stringify({ rollbackPath, startedAt: Date.now() }), 'utf8'));
  } catch (err) {
    // Marker write failed — clean up the rollback zip and abort; workspace untouched.
    try { fs.rmSync(rollbackPath, { force: true }); } catch (_) { /* best-effort */ }
    throw new Error(`pre-import marker write failed — workspace was NOT modified: ${err.message}`);
  }

  // The old database's sidecars go before anything else. Its -wal was folded
  // into the main file when the rollback snapshot was taken, so this loses
  // nothing; a sidecar that cannot be removed aborts here with the workspace
  // still whole (no rollback needed).
  try {
    _removeDbSidecars(userDataDir);
  } catch (err) {
    try { fs.rmSync(markerPath, { force: true }); } catch (_) { /* best-effort */ }
    try { fs.rmSync(rollbackPath, { force: true }); } catch (_) { /* best-effort */ }
    throw new Error(`could not remove the old database's journal files — workspace was NOT modified: ${err.message}`);
  }

  // Step 4-6: clear + extract + materialize settings + drop machine-local state.
  // Wrapped so any failure rolls the workspace back to the snapshot (it is never
  // left half-wiped). `onAfterClear` is a hook/seam fired right after the
  // destructive clear; a throw from it exercises the rollback path.
  let writtenFiles = 0;
  let writtenBytes = 0;
  try {
    _clearTransferablePaths(userDataDir);
    if (typeof opts.onAfterClear === 'function') opts.onAfterClear();
    ({ writtenFiles, writtenBytes } = _extractBundle(userDataDir, entries));

    // Clear machine-local usage/debug and scheduler state so the imported
    // workspace doesn't inherit cross-machine usage accounting.
    for (const local of ['usage-log.json', 'scheduler-state.json']) {
      const abs = path.join(userDataDir, local);
      try { if (fs.existsSync(abs)) fs.rmSync(abs, { force: true }); }
      catch (err) { log.warn(`[workspace-transfer] failed to clear ${local}:`, err.message); }
    }
  } catch (importErr) {
    log.error('[workspace-transfer] import failed mid-extract — rolling back:', importErr.message);
    let rollbackOk = false;
    try {
      const { entries: backupEntries } = inspectBundle(rollbackPath);
      _clearTransferablePaths(userDataDir);
      _extractBundle(userDataDir, backupEntries);
      rollbackOk = true;
    } catch (rollbackErr) {
      // Could not restore — keep BOTH marker and rollback zip for boot recovery.
      throw new Error(
        `import failed AND rollback failed; recover manually from ${rollbackPath}: ` +
        `${importErr.message} / rollback: ${rollbackErr.message}`,
      );
    }
    // Rollback succeeded in the catch block — clean up both dotfiles.
    if (rollbackOk) {
      try { fs.rmSync(markerPath, { force: true }); } catch (_) { /* best-effort */ }
      try { fs.rmSync(rollbackPath, { force: true }); } catch (_) { /* best-effort */ }
    }
    throw new Error(`import failed and was rolled back (workspace unchanged): ${importErr.message}`);
  }

  // Success — discard the rollback snapshot and the marker.
  try { fs.rmSync(markerPath, { force: true }); } catch (_) { /* best-effort */ }
  try { fs.rmSync(rollbackPath, { force: true }); } catch (_) { /* best-effort */ }

  log.info(`[workspace-transfer] import complete: ${writtenFiles} files, ${writtenBytes} bytes from ${zipPath}`);
  return {
    ok: true,
    reloadRequired: true,
    backupPath,
    manifest,
    counts: { files: writtenFiles, bytes: writtenBytes },
    board: readBundleBoard(entries),
  };
}

/**
 * Boot-time recovery for a workspace that was left half-wiped by a hard KILL
 * (SIGKILL / power loss) during a previous importWorkspace call.
 *
 * Call this BEFORE bootstrapDb() on every boot. The common path (no marker)
 * is a single stat check and returns immediately. This function never throws —
 * it catches all errors internally so a recovery failure cannot block startup.
 *
 * @param {string} userDataDir
 * @returns {{ recovered: boolean, reason?: string, error?: string }}
 */
function recoverInterruptedImport(userDataDir) {
  const markerPath = path.join(userDataDir, IMPORT_MARKER_FILENAME);
  // Fast path: no interrupted import.
  if (!fs.existsSync(markerPath)) {
    return { recovered: false, reason: 'no-marker' };
  }

  try {
    // Read the marker to find the rollback zip path.
    let marker;
    try {
      marker = JSON.parse(fs.readFileSync(markerPath, 'utf8'));
    } catch (parseErr) {
      log.error('[workspace-transfer] recovery: marker file is unreadable:', parseErr.message);
      // Leave the marker for manual recovery — do not silently delete it.
      return { recovered: false, reason: 'marker-unreadable', error: parseErr.message };
    }

    const rollbackPath = marker.rollbackPath;
    if (!rollbackPath || !fs.existsSync(rollbackPath)) {
      log.error('[workspace-transfer] recovery: rollback zip missing or path not in marker:', rollbackPath);
      // Leave marker in place for manual recovery.
      return { recovered: false, reason: 'rollback-missing' };
    }

    // Validate the rollback zip before touching the workspace.
    let backupEntries;
    try {
      const { entries } = inspectBundle(rollbackPath);
      backupEntries = entries;
    } catch (inspectErr) {
      log.error('[workspace-transfer] recovery: rollback zip is invalid:', inspectErr.message);
      // Leave marker + zip for manual recovery.
      return { recovered: false, reason: 'rollback-missing', error: inspectErr.message };
    }

    // Restore the OLD workspace from the rollback zip.
    log.warn('[workspace-transfer] recovery: restoring workspace from rollback zip after interrupted import');
    _clearTransferablePaths(userDataDir);
    _extractBundle(userDataDir, backupEntries);

    // Recovery succeeded — clean up both dotfiles.
    try { fs.rmSync(markerPath, { force: true }); } catch (_) { /* best-effort */ }
    try { fs.rmSync(rollbackPath, { force: true }); } catch (_) { /* best-effort */ }

    log.info('[workspace-transfer] recovery: workspace restored successfully');
    return { recovered: true };
  } catch (err) {
    log.error('[workspace-transfer] recovery: unexpected error during boot recovery:', err.message);
    // Never throw — boot must continue even if recovery fails.
    return { recovered: false, error: err.message };
  }
}

// -----------------------------------------------------------------------------
// Relaunch after an import (audit fix M1, 2026-09-25)
// -----------------------------------------------------------------------------

const RELAUNCH_FLUSH_DELAY_MS = 3000;
const RELAUNCH_EXIT_DELAY_MS = 750;

/**
 * scheduleImportRelaunch({ flush, relaunch, setTimer?, flushDelayMs?, exitDelayMs?, onError? })
 *
 * After a successful import the renderer writes the bundle's board into its
 * local storage, and main then restarts the app. `app.exit()` skips Chromium's
 * normal shutdown, so local storage must be flushed to disk first, and
 * `Session.flushStorageData()` returns void: the write it starts cannot be
 * awaited. So the order is fixed and spaced by time:
 *
 *   t = flushDelayMs                 flush()     (the renderer has had 3 s to
 *                                                 receive the result and write)
 *   t = flushDelayMs + exitDelayMs   relaunch()  (0.75 s for the flush to land)
 *
 * A flush that throws is reported and the relaunch still happens: the
 * database import has already succeeded, and a lost layout must not strand
 * the app. Timer-only by choice: a renderer "board restored" handshake would
 * add an IPC channel and still need this same timer as its fallback.
 * Returns { flushAt, exitAt } (ms after the call).
 */
function scheduleImportRelaunch({
  flush,
  relaunch,
  setTimer = setTimeout,
  flushDelayMs = RELAUNCH_FLUSH_DELAY_MS,
  exitDelayMs = RELAUNCH_EXIT_DELAY_MS,
  onError = null,
} = {}) {
  if (typeof relaunch !== 'function') throw new Error('relaunch is required');
  const report = (stage, err) => {
    if (typeof onError === 'function') {
      try { onError(stage, err); } catch (_) { /* reporting must not throw */ }
      return;
    }
    log.warn(`[workspace-transfer] ${stage} failed:`, err && err.message ? err.message : String(err));
  };
  setTimer(() => {
    try { if (typeof flush === 'function') flush(); } catch (err) { report('flush', err); }
    setTimer(() => {
      try { relaunch(); } catch (err) { report('relaunch', err); }
    }, exitDelayMs);
  }, flushDelayMs);
  return { flushAt: flushDelayMs, exitAt: flushDelayMs + exitDelayMs };
}

module.exports = {
  BUNDLE_SCHEMA,
  BUNDLE_SCHEMA_VERSION,
  MANIFEST_FILENAME,
  SANITIZED_SETTINGS_FILENAME,
  TRANSFERABLE_FILES,
  TRANSFERABLE_DIRS,
  TRANSFERABLE_SETTINGS_KEYS,
  EXCLUDED_TOP_LEVEL,
  EXCLUDED_TOP_LEVEL_FILES,
  SECRET_SETTINGS_KEYS,
  SECRET_KEY_PATTERN,
  exportWorkspace,
  importWorkspace,
  inspectBundle,
  sanitizeBoard,
  readBundleBoard,
  scheduleImportRelaunch,
  RELAUNCH_FLUSH_DELAY_MS,
  RELAUNCH_EXIT_DELAY_MS,
  BOARD_FILENAME,
  BOARD_FILE_MAX,
  buildSafetyBackup,
  destinationHasWorkspace,
  recoverInterruptedImport,
  _sanitizeSettings,
  _stripSecretKeys,
  _hasUsableSqliteEntry,
};
