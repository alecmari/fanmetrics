'use strict';

// Shared guard for maintenance-tool SQLite access. The system Node in use on
// this machine ships SQLite 3.51.2, which is vulnerable to the WAL-reset bug
// fixed in SQLite 3.51.3. Only paths inside a known application profile are
// treated as live; an explicitly named checkpoint/copy elsewhere is safe to
// inspect with the same read-only DatabaseSync API.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { DatabaseSync } = require('node:sqlite');

const MIN_SQLITE_VERSION = '3.51.3';
const LIVE_MARKER = 'running-build.json';
// BOTH profile names are live: the dev profile uses package.json's name
// ("fanmetrics") while the PACKAGED app's userData comes from
// build.productName ("Fanmetrics"). Case-folding on darwin does not
// bridge space-vs-hyphen, so each needs its own entry — a single literal here
// silently no-ops the guard on the production profile (store-integrity audit
// finding, 2026-08-31).
const LIVE_PROFILE_NAMES = ['fanmetrics', 'Fanmetrics'];
const LIVE_PROFILE_SUFFIXES = LIVE_PROFILE_NAMES.map((name) =>
  path.join('Library', 'Application Support', name),
);

function versionParts(value) {
  const match = String(value || '').trim().match(/^(\d+)\.(\d+)\.(\d+)/);
  return match ? match.slice(1).map(Number) : null;
}

function versionAtLeast(value, minimum = MIN_SQLITE_VERSION) {
  const actual = versionParts(value);
  const required = versionParts(minimum);
  if (!actual || !required) return false;
  for (let index = 0; index < required.length; index += 1) {
    if (actual[index] !== required[index]) return actual[index] > required[index];
  }
  return true;
}

function foldedResolved(target) {
  const resolved = path.resolve(target);
  return process.platform === 'darwin' ? resolved.toLowerCase() : resolved;
}

function isWithin(target, directory) {
  const relative = path.relative(foldedResolved(directory), foldedResolved(target));
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`));
}

function liveProfileDirectories(options = {}) {
  const homeDir = options.homeDir || os.homedir();
  const directories = LIVE_PROFILE_SUFFIXES.map((suffix) => path.join(homeDir, suffix));
  const configured = options.userDataDir || process.env.SA_USER_DATA_DIR;
  if (configured) directories.push(path.resolve(configured));
  return [...new Set(directories.map((directory) => foldedResolved(directory)))];
}

function liveProfileFor(target, options = {}) {
  const resolved = foldedResolved(target);
  return liveProfileDirectories(options).find((directory) => isWithin(resolved, directory)) || null;
}

function readRunningBuildMarker(profileDir) {
  try {
    const marker = JSON.parse(fs.readFileSync(path.join(profileDir, LIVE_MARKER), 'utf8'));
    if (!marker || typeof marker !== 'object') return null;
    const pid = Number(marker.pid);
    if (!Number.isInteger(pid) || pid <= 0) return null;
    return { ...marker, pid };
  } catch (_) {
    return null;
  }
}

function processIsAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (_) {
    return false;
  }
}

function assertSafeDatabasePath(dbPath, options = {}) {
  const resolved = path.resolve(dbPath);
  const profileDir = liveProfileFor(resolved, options);
  if (!profileDir) return resolved;

  // Electron's real singleton is OS-managed and packaged launches do not
  // write this marker. Therefore a missing/stale marker cannot prove that the
  // app is closed; in that case this guard deliberately falls back to the
  // mandatory SQLite-version check below.
  const marker = readRunningBuildMarker(profileDir);
  const alive = marker && (options.processIsAlive || processIsAlive)(marker.pid);
  if (alive) {
    throw new Error(
      `Refusing to open the live Fanmetrics database at ${resolved}: `
      + `the app appears to be running (running-build.json reports PID ${marker.pid}). `
      + 'Close Fanmetrics or work on a checkpointed copy.'
    );
  }

  const sqliteVersion = options.sqliteVersion === undefined
    ? process.versions.sqlite
    : options.sqliteVersion;
  if (!versionAtLeast(sqliteVersion)) {
    const shownVersion = sqliteVersion || 'an unavailable SQLite version';
    throw new Error(
      `Refusing to open the live Fanmetrics database with ${shownVersion}. `
      + `SQLite ${MIN_SQLITE_VERSION} or newer is required because older SQLite `
      + 'versions can corrupt a live WAL during reset. Either run this script '
      + "under Electron's Node with ELECTRON_RUN_AS_NODE=1, or work on a checkpointed copy."
    );
  }

  return resolved;
}

function openSafeDatabase(dbPath, options = {}) {
  const resolved = assertSafeDatabasePath(dbPath, options);
  if (!fs.existsSync(resolved)) throw new Error(`Database not found: ${resolved}`);

  try {
    return new DatabaseSync(resolved, { readOnly: true });
  } catch (_) {
    // Keep the read-only fallback for older node:sqlite signatures. The URI
    // mode is an independent read-only fence, not a writable fallback.
    return new DatabaseSync(`${pathToFileURL(resolved).href}?mode=ro`);
  }
}

module.exports = {
  MIN_SQLITE_VERSION,
  LIVE_MARKER,
  versionAtLeast,
  liveProfileFor,
  assertSafeDatabasePath,
  openSafeDatabase,
};
