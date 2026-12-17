'use strict';

// electron/v2/storage/census.js
//
// On-disk census of the app's userData directory, for Settings › Data & storage.
//
// Why this exists:
//   Until now the Data & storage section had no read model at all — it could
//   describe what the app stores but not how much of it is actually on disk.
//   The owner's userData is ~12 GB, and the great majority of it (models,
//   browser binaries, session partitions) is legitimately large. An honest
//   breakdown is the whole point: report the truth, name what the app manages,
//   and be explicit about what it does NOT manage.
//
// Design constraints:
//   - On demand only. This walks a multi-gigabyte tree; it must never run on
//     the boot path. It is invoked by the renderer, once, when the section is
//     opened or refreshed.
//   - ASYNCHRONOUS. The walk uses fs.promises and yields to the event loop
//     every YIELD_EVERY entries, so a multi-gigabyte tree cannot freeze the
//     main process (and with it every timer, IPC reply and window paint) for
//     the duration of the walk. `buildStorageCensus` returns a Promise;
//     `ipcMain.handle` resolves it for the renderer automatically.
//   - lstat semantics everywhere. Directory entries are read with
//     `withFileTypes`, so a symlink reports isSymbolicLink() and is never
//     followed and never sized beyond its own lstat. A symlink into ~/Music
//     must not make the census claim the app is storing an album.
//   - Bounded. A pathological tree (deep nesting, millions of entries, a
//     directory cycle created by hard-linked dirs) must produce a truncated
//     result, not a hang. Depth and entry budgets are hard caps; exceeding
//     either sets `truncated: true` and stops the walk cleanly.
//   - Read-only. Nothing here creates, moves, or deletes a single byte.
//
// Ownership vocabulary used in the result:
//   `managedByApp: true`  — the app (or the Electron/Chromium runtime it
//                           embeds) created it. Only `backups` has a code path
//                           that can remove or bound it today; the `runtime`
//                           category (Chromium/Electron caches, session state,
//                           crash-handler files — never owner-authored) is
//                           managed in the sense of "not the owner's", not in
//                           the sense of "prunable".
//   `notManagedByApp: true` on an `other` entry — this app has no record of
//                           creating it and no recognised category for it.
//                           This is NOT a claim that the owner put it there;
//                           the census cannot know that. It is surfaced and
//                           never touched either way.
//
// Name lookups:
//   Every name-keyed map in this file is null-prototype, and every lookup goes
//   through Object.hasOwn or a Set. A directory literally named `constructor`,
//   `toString`, `valueOf` or `__proto__` exists as far as the filesystem is
//   concerned, and a plain-object lookup would resolve an inherited member and
//   crash (or silently misfile) the whole census.

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');

// Shared with backup.js's retention pass — the prune only deletes snapshots
// that pass this header check, so the census must only COUNT the ones the
// prune could actually remove. Importing it (rather than re-implementing the
// check here) is what keeps the two in step.
const { preMigrationPrunable } = require('../db/backup');

// Hard caps. Exceeding either stops the walk and sets `truncated`.
//
// MAX_DEPTH was 12, which is shallower than Chromium's own cache tree (its
// Code Cache / Cache_Data hierarchies reach 14 levels under a session
// partition), so a stock install reported `truncated: true` on every single
// pass and under-counted real bytes. 24 clears the deepest tree the runtime
// actually produces with room to spare; MAX_ENTRIES remains the real budget
// against a pathological or cyclic tree.
const MAX_DEPTH = 24;
const MAX_ENTRIES = 250000;

// How many directory entries the walk processes before handing the event loop
// back. fs.promises already yields on every readdir/lstat, so this is a
// belt-and-braces bound on the synchronous accounting work between I/O.
const YIELD_EVERY = 256;

// How many file lstats may be in flight at once. One awaited lstat per file
// costs a full promise + threadpool round trip each, which made the async walk
// ~50x slower than the synchronous one it replaced; batching them keeps the
// threadpool busy and brings the wall time back in line. The batch is filled in
// readdir order and flushed in order, so the totals are identical either way.
const LSTAT_BATCH = 64;

// Top-level names the app owns, mapped to a category key. Matching is exact and
// case-sensitive except where a platform is known to differ (Partitions is
// Electron's own name and is stable).
//
// `lora-adapters` (created by the retired electron/ai/llama-engine.js) is the app's own
// directory for local-LLM LoRA adapter files it downloads/manages — it is
// app-created, so it is grouped with `models` rather than falling to `other`.
//
// The `*-sessions` directories (electron/sessions.js `sessionDirPath`) hold
// Playwright storage-state for the logged-in scraper sessions, which is exactly
// what the `partitions` category already means ("Login sessions").
//
// `ai-cache` (from the retired electron/ai/cache.js) and `cover-cache` (electron/ipc-handlers.js,
// swept on boot) are app-written derived caches, so they belong with the other
// re-derivable cache bytes under `runtime`.
//
// The rest are the app's own state directories and land in `appState`.
const DIR_CATEGORIES = Object.freeze({
  __proto__: null,
  backups: 'backups',
  models: 'models',
  'lora-adapters': 'models',
  'playwright-browsers': 'browsers',
  Partitions: 'partitions',
  'ig-sessions': 'partitions',
  'fb-sessions': 'partitions',
  'tt-sessions': 'partitions',
  logs: 'logs',
  'ai-cache': 'runtime',
  'cover-cache': 'runtime',
  'analytics-data': 'appState',
  'creative-analysis': 'appState',
  'tiktok-debug': 'appState',
});

// Top-level FILES this app writes directly into userData. Before this existed,
// every one of them fell into `other` and was reported to the owner as "not
// part of this app's inventory" — on the owner's machine that was ~1.8 GB of
// the app's own state being disowned.
//
// Each name is anchored to the code that writes it:
//   settings.json / accounts.json / tombstones.json  electron/store/shared/paths.js
//   scheduler-state.json                             electron/main.js
//   usage-log.json                                   electron/usage-tracker.js
//   sqlite-import-state.json                         electron/v2/import/import-state.js
//   sheets-sync-state.json                           electron/sheets-sync-state.js
//   pitching-ledger.json                             electron/store/pitching-ledger-store.js
//   secrets.enc                                      electron/store/secret-store.js
//   mesh-keys.enc                                    electron/store/device-key-store.js
//   .import-in-progress.json / .import-rollback.zip  electron/workspace-transfer.js
//     (the rollback zip is a full workspace copy and can be gigabytes — it is
//      the single largest thing the app leaves at the top level, and it must be
//      named as the app's own rather than blamed on the owner.)
const APP_STATE_FILES = Object.freeze(new Set([
  'settings.json',
  'accounts.json',
  'tombstones.json',
  'scheduler-state.json',
  'usage-log.json',
  'sqlite-import-state.json',
  'sheets-sync-state.json',
  'pitching-ledger.json',
  'secrets.enc',
  'mesh-keys.enc',
  '.import-in-progress.json',
  '.import-rollback.zip',
]));

// `.<basename>.<8 hex>.tmp` — an atomicWriteSync temporary (electron/atomic-write.js).
// One of these at the top level means a write was interrupted; it is the app's,
// and electron/main.js sweeps them on boot.
const ATOMIC_TMP_RE = /^\.(.+)\.[0-9a-f]{8}\.tmp$/;

// `<name>.bak-<epochMs>` — a corrupt-file quarantine copy written next to the
// original by electron/store/shared/migration.js `_backupCorrupt`. Only counted
// as the app's when the base name is one of the files the app actually writes,
// so the owner's own `something.bak-1` is never claimed.
const CORRUPT_QUARANTINE_RE = /^(.+)\.bak-\d+$/;

// Chromium/Electron runtime artifacts that live directly under userData for
// the DEFAULT session (named partitions live under Partitions/ and are
// already covered above). These are created and managed entirely by the
// Electron/Chromium runtime, never by the owner — the owner never put a
// GPUCache folder there themselves. Verified against a fresh scratch profile
// booted from this app (see storage-census campaign notes); matched by exact
// top-level name so an owner-created directory that happens to share a
// generic word never gets swept in here by accident.
const RUNTIME_NAMES = Object.freeze(new Set([
  // GPU/graphics caches
  'GPUCache',
  'DawnCache',
  'DawnGraphiteCache',
  'DawnWebGPUCache',
  'GrShaderCache',
  'ShaderCache',
  // Script/asset caches
  'Code Cache',
  'Cache',
  'CacheStorage',
  // Storage backends
  'blob_storage',
  'Local Storage',
  'Session Storage',
  'IndexedDB',
  'databases',
  'WebStorage',
  'Shared Dictionary',
  'SharedStorage',
  'shared_proto_db',
  'Dictionaries',
  'VideoDecodeStats',
  'Service Worker',
  'optimization_guide_model_store',
  'OriginTrials',
  'segmentation_platform',
  'BudgetDatabase',
  'AutofillStrikeDatabase',
  'ClientCertificates',
  // Crash handling
  'Crashpad',
  // Privacy/tracking-protection state (files, not dirs, but harmless to also
  // catch here if a platform ever nests them in a folder)
  'DIPS',
  // Loose top-level FILES Chromium writes next to the above directories.
  'Cookies',
  'Cookies-journal',
  'Network Persistent State',
  'Preferences',
  'Local State',
  'TransportSecurity',
  'Trust Tokens',
  'Trust Tokens-journal',
  'SingletonLock',
  'SingletonCookie',
  'SingletonSocket',
  // Chromium's remote-debugging-port marker, written whenever a devtools
  // client can attach (dev/debug launches).
  'DevToolsActivePort',
  // This app's own losing-instance marker (electron/runtime-identity.js
  // RUNNING_BUILD_MARKER) — written to the profile a second launch loses the
  // single-instance lock against, so the loser can name the build it collided
  // with. App-authored, not the owner's.
  'running-build.json',
]));

const CATEGORY_LABELS = Object.freeze({
  __proto__: null,
  database: 'Database',
  backups: 'Backups',
  models: 'Local models',
  browsers: 'Browser engines',
  partitions: 'Login sessions',
  logs: 'Logs',
  runtime: 'App caches & runtime',
  appState: 'Settings & app data',
  other: 'Other files',
});

// Emitted in this order so the renderer never has to sort to be stable.
const CATEGORY_ORDER = Object.freeze([
  'database',
  'backups',
  'models',
  'browsers',
  'partitions',
  'logs',
  'runtime',
  'appState',
  'other',
]);

// The only category the app has a prune path for (pre-migration retention).
const PRUNABLE_CATEGORIES = Object.freeze(new Set(['backups']));

// Sidecars that belong to the live database file and are counted with it.
const DB_SIDECAR_SUFFIXES = Object.freeze(['-wal', '-shm', '-journal']);

// Same shape backup.js writes for pre-migration snapshots. Counted separately
// so the renderer can say "N pre-migration snapshots, retention keeps 3".
const PRE_MIGRATION_FILE_RE = /^\d{8}-\d{6}-pre-migration(-\d{4})?\.sqlite$/;

function _emptyCategory(key) {
  return {
    key,
    label: Object.hasOwn(CATEGORY_LABELS, key) ? CATEGORY_LABELS[key] : key,
    bytes: 0,
    files: 0,
    managedByApp: key !== 'other',
    prunable: PRUNABLE_CATEGORIES.has(key),
    truncated: false,
  };
}

/** Category for a top-level DIRECTORY name, or null. Own-property only. */
function _dirCategory(name) {
  return Object.hasOwn(DIR_CATEGORIES, name) ? DIR_CATEGORIES[name] : null;
}

/**
 * True when a top-level FILE name is one this app itself writes into userData
 * — an exact name, an interrupted atomic-write temporary, or a corrupt-file
 * quarantine copy of one of those names.
 */
function _isAppStateFile(name) {
  if (APP_STATE_FILES.has(name)) return true;

  const tmp = ATOMIC_TMP_RE.exec(name);
  if (tmp && APP_STATE_FILES.has(tmp[1])) return true;

  const quarantined = CORRUPT_QUARANTINE_RE.exec(name);
  if (quarantined && APP_STATE_FILES.has(quarantined[1])) return true;

  return false;
}

/** Yield to the event loop so timers and IPC replies are not starved. */
function _yield() {
  return new Promise((resolve) => { setImmediate(resolve); });
}

/**
 * Recursively total a directory's regular files.
 *
 * Never follows symlinks (entries are read with file types = lstat semantics).
 * Resolves to { bytes, files, truncated }. `budget` is a shared mutable counter
 * so the entry cap applies to the whole census, not per-directory; it also
 * carries the yield countdown so the pause cadence is global, not per-directory.
 */
async function _walkDir(dirPath, depth, budget) {
  const out = { bytes: 0, files: 0, truncated: false };
  if (depth > MAX_DEPTH) {
    out.truncated = true;
    return out;
  }

  let entries;
  try {
    entries = await fsp.readdir(dirPath, { withFileTypes: true });
  } catch (_) {
    // Unreadable directory (permissions, race with a delete). Report zero for
    // it rather than failing the whole census.
    return out;
  }

  // Files whose lstat has been issued but not yet totalled. Flushed whenever it
  // reaches LSTAT_BATCH, before descending into a subdirectory, and once more
  // before returning — so the accumulated totals are complete and in order.
  let pending = [];
  const flush = async () => {
    if (pending.length === 0) return;
    const settled = await Promise.all(pending);
    pending = [];
    for (const st of settled) {
      if (!st || !st.isFile()) continue;
      out.bytes += st.size;
      out.files += 1;
    }
  };

  for (const entry of entries) {
    if (budget.remaining <= 0) {
      out.truncated = true;
      await flush();
      return out;
    }
    budget.remaining--;

    if (--budget.untilYield <= 0) {
      budget.untilYield = YIELD_EVERY;
      await _yield();
    }

    // A symlink is neither sized nor descended into, at any depth.
    if (entry.isSymbolicLink()) continue;

    const full = path.join(dirPath, entry.name);

    if (entry.isDirectory()) {
      await flush();
      const sub = await _walkDir(full, depth + 1, budget);
      out.bytes += sub.bytes;
      out.files += sub.files;
      if (sub.truncated) out.truncated = true;
      continue;
    }

    if (!entry.isFile()) continue; // sockets, fifos, devices

    // A file that vanished between readdir and lstat resolves to null and is
    // simply skipped; the walk never fails over one racing delete.
    pending.push(fsp.lstat(full).catch(() => null));
    if (pending.length >= LSTAT_BATCH) await flush();
  }

  await flush();
  return out;
}

async function _safeLstat(p) {
  try {
    return await fsp.lstat(p);
  } catch (_) {
    return null;
  }
}

/**
 * True for a name in RUNTIME_NAMES, or a -wal/-shm/-journal sidecar of one
 * (e.g. `DIPS-wal` alongside `DIPS`, `Trust Tokens-journal` alongside
 * `Trust Tokens`). Sidecars share their base file's lifecycle and ownership,
 * so they belong in the same category as the base name.
 */
function _isRuntimeName(name) {
  if (RUNTIME_NAMES.has(name)) return true;
  for (const suffix of DB_SIDECAR_SUFFIXES) {
    if (name.length > suffix.length && name.endsWith(suffix)) {
      const base = name.slice(0, -suffix.length);
      if (RUNTIME_NAMES.has(base)) return true;
    }
  }
  return false;
}

/**
 * Count the pre-migration snapshots the prune would remove: exactly
 * preMigrationPrunable(backupsDir).length, the dry run of the heads-based
 * keep-3 retention (header-invalid copies, the newest per schema head and the
 * mtime-newest copy are never counted).
 *
 * Counting every regex match instead would arm the renderer's prune button over
 * a set the prune deliberately refuses to touch — one snapshot truncated by a
 * crash mid-VACUUM would leave "1 snapshot can be freed" on screen forever, and
 * pressing the button would free nothing.
 */
async function _countPreMigration(backupsDir) {
  try {
    return preMigrationPrunable(backupsDir).length;
  } catch (_) {
    return 0;
  }
}

/**
 * The directory electron-log writes to, resolved the way electron-log itself
 * resolves it: `app.getPath('logs')` (on macOS, ~/Library/Logs/<productName>).
 *
 * The app never creates a top-level `logs/` directory inside userData, so
 * without this the `logs` category was structurally always zero. Returns null
 * outside Electron (tests, tooling), where there is nothing to resolve.
 */
function _defaultLogDir() {
  try {
    // eslint-disable-next-line global-require
    const { app } = require('electron');
    if (app && typeof app.getPath === 'function') {
      const p = app.getPath('logs');
      return typeof p === 'string' && p ? p : null;
    }
  } catch (_) { /* not running under Electron */ }
  return null;
}

/**
 * Build an honest per-category breakdown of a userData directory.
 *
 * Asynchronous: the walk yields to the event loop, so the main process stays
 * responsive while a multi-gigabyte tree is measured. Never rejects — a
 * structural failure resolves to `{ error }`.
 *
 * @param {object} opts
 * @param {string} opts.userDataPath  absolute path to the directory to census
 * @param {string|null} [opts.dbPath] absolute path of the live SQLite file; its
 *                                    -wal/-shm/-journal sidecars are counted
 *                                    with it. When null, no database category
 *                                    bytes are attributed (the file, if any,
 *                                    still shows up under `other`).
 * @param {string|null} [opts.logDirPath] the log directory to walk as an extra
 *                                    root feeding the `logs` category. Defaults
 *                                    to electron-log's own directory; pass null
 *                                    to skip it entirely (tests always pass an
 *                                    explicit fixture path or null, so the real
 *                                    ~/Library/Logs tree is never read).
 * @param {boolean} [opts.includeOther=true] when false, the `other` category
 *                                    still reports bytes/files but omits the
 *                                    per-entry list (the owner's file NAMES).
 * @returns {Promise<object>} census result, or { error } on a structural failure.
 */
async function buildStorageCensus(opts) {
  try {
    return await _buildStorageCensus(opts);
  } catch (err) {
    // The contract callers rely on is "resolves to a result or to { error }".
    // A rejection here would escape ipc-handlers' synchronous try/catch.
    return { error: (err && err.message) ? String(err.message) : 'census failed' };
  }
}

async function _buildStorageCensus(opts) {
  const started = Date.now();
  const userDataPath = opts && opts.userDataPath;
  if (typeof userDataPath !== 'string' || !userDataPath) {
    return { error: 'userDataPath is required' };
  }

  const rootStat = await _safeLstat(userDataPath);
  if (!rootStat || !rootStat.isDirectory()) {
    return { error: 'userData directory is not readable' };
  }

  const dbPath = opts && typeof opts.dbPath === 'string' && opts.dbPath ? opts.dbPath : null;
  // Only a database that actually lives directly inside this userData dir can
  // be attributed to it — otherwise (tests, transferred workspaces) its bytes
  // belong to some other directory and must not be double-counted here.
  const dbName =
    dbPath && path.dirname(path.resolve(dbPath)) === path.resolve(userDataPath)
      ? path.basename(dbPath)
      : null;

  const budget = { remaining: MAX_ENTRIES, untilYield: YIELD_EVERY };
  const categories = Object.create(null);
  for (const key of CATEGORY_ORDER) categories[key] = _emptyCategory(key);

  const otherEntries = [];
  let truncated = false;

  // The database file's own name plus its sidecars, so the top-level scan can
  // route them into the `database` category instead of `other`.
  const dbNames = new Set();
  if (dbName) {
    dbNames.add(dbName);
    for (const suffix of DB_SIDECAR_SUFFIXES) dbNames.add(dbName + suffix);
  }

  let topEntries;
  try {
    topEntries = await fsp.readdir(userDataPath, { withFileTypes: true });
  } catch (err) {
    return { error: `could not read userData directory: ${err.message}` };
  }

  for (const entry of topEntries) {
    if (budget.remaining <= 0) {
      truncated = true;
      break;
    }
    budget.remaining--;

    if (--budget.untilYield <= 0) {
      budget.untilYield = YIELD_EVERY;
      await _yield();
    }

    const full = path.join(userDataPath, entry.name);
    const dirCategory = _dirCategory(entry.name);

    // A recognised runtime name (or a -wal/-shm/-journal sidecar of one) is
    // counted under `runtime` regardless of entry type — Chromium creates
    // SingletonLock/SingletonCookie/SingletonSocket as symlinks, and this
    // check must run before the symlink branch below or they misfile into
    // `other`. A symlink here is still never followed or sized beyond its
    // own lstat, exactly as the general symlink branch does.
    if (!dbNames.has(entry.name) && !dirCategory && _isRuntimeName(entry.name)) {
      if (entry.isSymbolicLink()) {
        const st = await _safeLstat(full);
        categories.runtime.bytes += st ? st.size : 0;
        categories.runtime.files += 1;
        continue;
      }
      if (entry.isDirectory()) {
        const walked = await _walkDir(full, 1, budget);
        if (walked.truncated) truncated = true;
        categories.runtime.bytes += walked.bytes;
        categories.runtime.files += walked.files;
        if (walked.truncated) categories.runtime.truncated = true;
        continue;
      }
      if (entry.isFile()) {
        const st = await _safeLstat(full);
        if (st && st.isFile()) {
          categories.runtime.bytes += st.size;
          categories.runtime.files += 1;
        }
      }
      continue;
    }

    // Symlinks at the top level are reported, never followed — but they ARE
    // sized by their own lstat and counted, exactly as the runtime-symlink
    // branch above does. A listed entry that contributes nothing to the
    // category totals makes `other` fail to reconcile with its own list.
    if (entry.isSymbolicLink()) {
      const st = await _safeLstat(full);
      const linkBytes = st ? st.size : 0;
      categories.other.bytes += linkBytes;
      categories.other.files += 1;
      otherEntries.push({
        name: entry.name,
        bytes: linkBytes,
        mtime: st ? st.mtime.toISOString() : null,
        isDirectory: false,
        isSymlink: true,
        notManagedByApp: true,
      });
      continue;
    }

    if (entry.isDirectory()) {
      const walked = await _walkDir(full, 1, budget);
      if (walked.truncated) truncated = true;

      if (dirCategory) {
        const cat = categories[dirCategory];
        cat.bytes += walked.bytes;
        cat.files += walked.files;
        if (walked.truncated) cat.truncated = true;
        if (dirCategory === 'backups') {
          cat.preMigrationCount = await _countPreMigration(full);
        }
        continue;
      }

      // An unrecognised directory. Its bytes are real, so they are counted —
      // but the app did not create it and has no path that would remove it.
      categories.other.bytes += walked.bytes;
      categories.other.files += walked.files;
      if (walked.truncated) categories.other.truncated = true;
      const dirStat = await _safeLstat(full);
      otherEntries.push({
        name: entry.name,
        bytes: walked.bytes,
        mtime: dirStat ? dirStat.mtime.toISOString() : null,
        isDirectory: true,
        isSymlink: false,
        notManagedByApp: true,
      });
      continue;
    }

    if (!entry.isFile()) continue;

    const st = await _safeLstat(full);
    if (!st || !st.isFile()) continue;

    if (dbNames.has(entry.name)) {
      categories.database.bytes += st.size;
      categories.database.files += 1;
      continue;
    }

    // A top-level file this app writes itself. Naming it as the app's own is
    // the whole point of the appState category — these used to be reported to
    // the owner as files the app had no record of creating.
    if (_isAppStateFile(entry.name)) {
      categories.appState.bytes += st.size;
      categories.appState.files += 1;
      continue;
    }

    // A loose top-level file. These are the owner's — hand-made *.bak
    // snapshots and anything else they dropped here. Surfaced with enough
    // detail to be recognised, and explicitly flagged as not ours to manage.
    categories.other.bytes += st.size;
    categories.other.files += 1;
    otherEntries.push({
      name: entry.name,
      bytes: st.size,
      mtime: st.mtime.toISOString(),
      isDirectory: false,
      isSymlink: false,
      notManagedByApp: true,
    });
  }

  // Extra root: the real log directory. electron-log writes to
  // app.getPath('logs') (~/Library/Logs/<productName> on macOS), NOT to a
  // `logs/` folder inside userData, so without this the category was
  // structurally always empty. Same lstat/symlink/budget discipline as the
  // userData walk. Its path is reported so the provenance of the number stays
  // truthful — the bytes are not inside `root`.
  const logDirPath =
    opts && Object.prototype.hasOwnProperty.call(opts, 'logDirPath')
      ? (typeof opts.logDirPath === 'string' && opts.logDirPath ? opts.logDirPath : null)
      : _defaultLogDir();

  categories.logs.externalPath = null;
  if (logDirPath && path.resolve(logDirPath) !== path.resolve(userDataPath)) {
    const logStat = await _safeLstat(logDirPath);
    if (logStat && logStat.isDirectory()) {
      const walked = await _walkDir(logDirPath, 1, budget);
      if (walked.truncated) {
        truncated = true;
        categories.logs.truncated = true;
      }
      categories.logs.bytes += walked.bytes;
      categories.logs.files += walked.files;
      categories.logs.externalPath = logDirPath;
    }
  }

  // Largest first — that is the only ordering a size census is ever read in.
  otherEntries.sort((a, b) => b.bytes - a.bytes || (a.name < b.name ? -1 : 1));
  const includeOther = !(opts && opts.includeOther === false);
  categories.other.entries = includeOther ? otherEntries : [];
  categories.other.entriesOmitted = includeOther ? 0 : otherEntries.length;

  if (categories.backups.preMigrationCount === undefined) {
    categories.backups.preMigrationCount = 0;
  }

  const list = CATEGORY_ORDER.map((key) => categories[key]);
  let totalBytes = 0;
  let totalFiles = 0;
  for (const cat of list) {
    totalBytes += cat.bytes;
    totalFiles += cat.files;
  }

  return {
    ok: true,
    root: userDataPath,
    generatedAt: new Date(started).toISOString(),
    elapsedMs: Date.now() - started,
    truncated,
    limits: { maxDepth: MAX_DEPTH, maxEntries: MAX_ENTRIES },
    totalBytes,
    totalFiles,
    categories: list,
  };
}

module.exports = {
  buildStorageCensus,
  // Exported for tests only.
  MAX_DEPTH,
  MAX_ENTRIES,
  YIELD_EVERY,
  CATEGORY_ORDER,
  PRE_MIGRATION_FILE_RE,
};
