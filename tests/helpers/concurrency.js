'use strict';

// Reusable concurrency test harness for the 3.5 hardening campaign.
//
// Design constraints:
//   - Zero new dependencies: only fs, os, path, and lazy require of the v2 db.
//   - Top-level require of the db module is intentionally ABSENT. Store modules
//     read app.getPath('userData') at load time via electron/store/shared/paths.js.
//     Callers MUST call installElectronStub(baseDir) before requiring any store
//     or db module; this helper enforces that ordering by not importing anything
//     Electron-adjacent at module load time itself.
//   - For fresh-per-test isolation: use a single baseDir per file (simplest) or
//     call freshDb(baseDir, uniqueName) with a per-test name after re-bootstrapping
//     the db. The store module caches dataDir at load time, so rotating baseDir
//     across tests in one file requires busting store module caches too — avoid
//     that complexity; prefer one baseDir per file and one db per test.

const fs = require('fs');
const os = require('os');
const path = require('path');

// ---------------------------------------------------------------------------
// installElectronStub
// ---------------------------------------------------------------------------

/**
 * Install (or replace) the `electron` require.cache entry so that:
 *   app.getPath() → always returns `baseDir` regardless of which path key is
 *                    requested (userData, temp, etc.)
 *   BrowserWindow.getAllWindows() → []
 *
 * Must be called BEFORE requiring any store or db module. The electron stub
 * installed here is file-scoped — it persists for the lifetime of the process.
 * Call this once at the top of each test file, before any other require.
 *
 * @param {string} baseDir - Absolute path returned by app.getPath().
 * @param {object} extraExports - Additional properties merged into exports
 *   (e.g. { dialog: { showOpenDialogSync: () => undefined } }).
 */
function installElectronStub(baseDir, extraExports = {}) {
  const electronResolved = require.resolve('electron');
  require.cache[electronResolved] = {
    id: electronResolved,
    filename: electronResolved,
    loaded: true,
    exports: Object.assign(
      {
        app: { getPath: () => baseDir },
        BrowserWindow: { getAllWindows: () => [] },
      },
      extraExports
    ),
  };
}

// ---------------------------------------------------------------------------
// makeTempBase
// ---------------------------------------------------------------------------

/**
 * Create and return a unique temporary directory under os.tmpdir().
 * The caller is responsible for cleanup (see `cleanup()`).
 *
 * @param {string} [prefix='concurrency'] - Directory name prefix.
 * @returns {string} Absolute path to the new temp directory.
 */
function makeTempBase(prefix = 'concurrency') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix + '-'));
}

// ---------------------------------------------------------------------------
// freshDb
// ---------------------------------------------------------------------------

/**
 * Close any open SQLite connection, then bootstrap a new database at
 * path.join(baseDir, name). Runs all migrations. Returns the db handle.
 *
 * Uses lazy require so the db module is not loaded until after
 * installElectronStub has already run. Safe to call multiple times within
 * a single test file (each call closes the previous connection first).
 *
 * @param {string} baseDir - Base directory (same value passed to installElectronStub).
 * @param {string} [name='test.sqlite'] - SQLite filename within baseDir.
 * @returns {object} better-sqlite3 Database handle.
 */
function freshDb(baseDir, name = 'test.sqlite') {
  // Lazy require: avoids loading the db module before the electron stub is in
  // place, which would cause the store's paths.js to call app.getPath() too
  // early and point at the wrong directory.
  const { bootstrap, closeDatabase } = require('../../electron/v2/db/index');
  try { closeDatabase(); } catch (_) {}
  return bootstrap(path.join(baseDir, name));
}

// ---------------------------------------------------------------------------
// deferred
// ---------------------------------------------------------------------------

/**
 * Return a manually-resolvable promise gate: { promise, resolve, reject }.
 *
 * This is the core interleaving primitive. Inject `deferred()` gates into
 * code under test to park one async operation at a known suspension point,
 * advance another operation via flushMicrotasks(), then release the first
 * by calling resolve(). This gives deterministic ordering without timers
 * or polling.
 *
 * @returns {{ promise: Promise<any>, resolve: Function, reject: Function }}
 */
function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

// ---------------------------------------------------------------------------
// flushMicrotasks
// ---------------------------------------------------------------------------

/**
 * Yield control to the event loop enough times that any pending `.then` chains
 * or `await` continuations settle to their next suspension point.
 *
 * Each iteration awaits a `setImmediate`, which drains the microtask queue
 * first (Promise continuations) then fires the immediate callback — one full
 * "turn" of the event loop. Repeating `n` times guarantees that a chain of
 * `n` consecutive awaits will have advanced.
 *
 * @param {number} [n=3] - Number of setImmediate turns to wait.
 */
async function flushMicrotasks(n = 3) {
  for (let i = 0; i < n; i++) {
    await new Promise((r) => setImmediate(r));
  }
}

// ---------------------------------------------------------------------------
// interleave (optional convenience)
// ---------------------------------------------------------------------------

/**
 * Run two async thunks `a` and `b` concurrently and return both outcomes.
 * Never throws — each result is a { status: 'fulfilled'|'rejected', value|reason }.
 *
 * Real interleaving control (deterministic ordering) requires deferred() gates
 * injected into the code under test. This helper is only a convenience wrapper
 * around Promise.allSettled for the common two-op case.
 *
 * @param {{ a: () => Promise<any>, b: () => Promise<any> }} opts
 * @returns {Promise<{ aResult: PromiseSettledResult, bResult: PromiseSettledResult }>}
 */
async function interleave({ a, b }) {
  const [aResult, bResult] = await Promise.allSettled([a(), b()]);
  return { aResult, bResult };
}

// ---------------------------------------------------------------------------
// cleanup
// ---------------------------------------------------------------------------

/**
 * Close any open SQLite connection and remove the temp directory tree.
 * All errors are swallowed so this is safe to call unconditionally in
 * `process.on('exit')` handlers.
 *
 * @param {string} baseDir - Temp directory created by makeTempBase().
 */
function cleanup(baseDir) {
  try {
    const { closeDatabase } = require('../../electron/v2/db/index');
    closeDatabase();
  } catch (_) {}
  try { fs.rmSync(baseDir, { recursive: true, force: true }); } catch (_) {}
}

module.exports = {
  installElectronStub,
  makeTempBase,
  freshDb,
  deferred,
  flushMicrotasks,
  interleave,
  cleanup,
};
