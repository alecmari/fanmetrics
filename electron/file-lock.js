/**
 * Per-file async mutex for read-modify-write operations.
 * withLock — in-process promise chain (fast, no FS overhead)
 * withFileLock — cross-process file lock via proper-lockfile (for shared resources)
 */

const _chains = new Map(); // key -> Promise (tail of current chain)

/**
 * Execute fn() while holding an exclusive lock for `key`.
 * @param {string} key  — usually an absolute file path
 * @param {() => Promise<any>|any} fn
 * @returns {Promise<any>}
 */
function withLock(key, fn) {
  const prev = _chains.get(key) ?? Promise.resolve();
  // Always run fn regardless of whether the previous promise succeeded or failed
  const next = prev.then(() => fn(), () => fn());
  // Store a stripped tail (no return value) so we don't hold resolved values in memory
  const tail = next.then(() => {}, () => {});
  _chains.set(key, tail);
  // Clean up the map entry once this lock is no longer the tail. The
  // identity check prevents us from deleting a newer chain that took this
  // slot while our tail was still settling (latent concurrency hazard).
  const cleanup = () => {
    if (_chains.get(key) === tail) _chains.delete(key);
  };
  tail.then(cleanup, cleanup);
  return next;
}

/**
 * Execute fn() while holding a cross-process exclusive file lock for `absPath`.
 * Uses proper-lockfile for cross-process coordination. Nests inside withLock
 * so that same-process callers are also serialized without extra FS round-trips.
 *
 * @param {string} absPath — absolute path to the file to lock
 * @param {() => Promise<any>|any} fn
 * @returns {Promise<any>}
 */
async function withFileLock(absPath, fn) {
  // Lazy require so that missing proper-lockfile only breaks callers of
  // withFileLock, not the existing withLock users.
  const lockfile = require('proper-lockfile');
  return withLock(absPath, async () => {
    let release;
    try {
      release = await lockfile.lock(absPath, {
        stale: 10_000,
        retries: { retries: 5, minTimeout: 50, factor: 1.5 },
        realpath: false,
      });
    } catch (err) {
      // If the file doesn't exist yet (first write), create it empty first
      if (err.code === 'ENOENT') {
        const fs = require('fs');
        try { fs.writeFileSync(absPath, ''); } catch (_) {}
        release = await lockfile.lock(absPath, {
          stale: 10_000,
          retries: { retries: 5, minTimeout: 50, factor: 1.5 },
          realpath: false,
        });
      } else {
        throw err;
      }
    }
    try {
      return await fn();
    } finally {
      // Release failures are rare but leave the lockfile on disk, which then
      // traps future writers until stale-lock expiry. Log at warn so the
      // packaged-build logs capture the path for stuck-lock diagnosis; don't
      // rethrow — that would shadow the primary error from fn().
      try { await release(); } catch (err) {
        try {
          const log = require('electron-log');
          log.warn('[file-lock] release failed:', absPath, err.message);
        } catch (_) { /* electron-log unavailable in some test contexts */ }
      }
    }
  });
}

module.exports = { withLock, withFileLock };
