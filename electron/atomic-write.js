const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { EventEmitter } = require('events');

// Storage health event bus. Subscribers (e.g. main.js) can listen for
// 'health' events with payload { code, file, op } whenever we hit
// ENOSPC / EMFILE / ENOMEM during a write, and one code:null receipt after a
// later atomic write proves the fault has resolved. Errors are still re-thrown
// to the caller — this is notification-only.
const storageEvents = new EventEmitter();
let _storageHealthFaultGeneration = 0;
const _activeStorageFaults = new Map();
const _healthDispatchQueue = [];
let _healthDispatching = false;
let _storageHealthClearGeneration = 0;
let _storageHealthClearPending = null;
let _storageHealthClearQueuedGeneration = 0;

function _dispatchHealth(payload, onDelivered) {
  _healthDispatchQueue.push({ payload, onDelivered });
  if (_healthDispatching) return;

  _healthDispatching = true;
  try {
    while (_healthDispatchQueue.length > 0) {
      const next = _healthDispatchQueue.shift();
      const listeners = storageEvents.rawListeners('health');
      let delivered = listeners.length > 0;
      for (const listener of listeners) {
        try {
          listener.call(storageEvents, next.payload);
        } catch (_) {
          // One subscriber must not prevent later subscribers from receiving
          // the receipt or mask the originating IO result.
          delivered = false;
        }
      }
      if (next.onDelivered) next.onDelivered(delivered);
    }
  } finally {
    _healthDispatching = false;
  }
}

function _deviceScope(filePath) {
  const resolvedDir = path.resolve(path.dirname(filePath));
  try {
    return `device:${String(fs.statSync(resolvedDir).dev)}`;
  } catch (_) {
    // If device identity is unavailable, fail closed to the resolved
    // directory rather than letting an unrelated volume certify recovery.
    return `directory:${resolvedDir}`;
  }
}

function _directoryScope(filePath) {
  return `directory:${path.resolve(path.dirname(filePath))}`;
}

function _faultScope(code, filePath) {
  return code === 'ENOSPC' ? _deviceScope(filePath) : `process:${code}`;
}

function _emitHealth(code, file, op) {
  const generation = ++_storageHealthFaultGeneration;
  const scope = _faultScope(code, file);
  _activeStorageFaults.set(scope, { code, file, op, scope, generation });
  _dispatchHealth({ code, file, op });
}

function _isStorageHealthCode(code) {
  return code === 'ENOSPC' || code === 'EMFILE' || code === 'ENOMEM';
}

function _recoverySnapshot(filePath) {
  if (_activeStorageFaults.size === 0) return [];
  const deviceScope = _deviceScope(filePath);
  const directoryScope = _directoryScope(filePath);
  return Array.from(_activeStorageFaults.values())
    .filter((fault) => fault.scope === deviceScope
      || fault.scope === directoryScope
      || fault.scope.startsWith('process:'))
    .map((fault) => ({ ...fault }));
}

function _completeRecovery(recoverySnapshot, filePath) {
  const recovered = recoverySnapshot.filter((fault) => {
    const active = _activeStorageFaults.get(fault.scope);
    return active && active.generation === fault.generation;
  });
  if (recovered.length === 0) return;

  for (const fault of recovered) {
    _activeStorageFaults.delete(fault.scope);
  }
  if (_activeStorageFaults.size > 0) {
    // The renderer owns one banner. Re-state the newest fault still active so
    // retiring one scope cannot leave the banner pointing at the recovered
    // code or volume.
    const remaining = Array.from(_activeStorageFaults.values())
      .sort((a, b) => b.generation - a.generation)[0];
    _dispatchHealth({ code: remaining.code, file: remaining.file, op: remaining.op });
    return;
  }

  _storageHealthClearPending = {
    generation: ++_storageHealthClearGeneration,
    file: filePath,
  };
}

function _deliverPendingClear() {
  if (!_storageHealthClearPending
      || _storageHealthClearQueuedGeneration
      || _activeStorageFaults.size > 0) return;
  const { generation: clearGeneration, file: clearFile } = _storageHealthClearPending;
  _storageHealthClearQueuedGeneration = clearGeneration;
  _dispatchHealth({ code: null, file: clearFile, op: 'write-ok' }, (delivered) => {
    // A listener failure or a recovery before subscription keeps only the
    // already-certified clear pending; the recovered fault itself stays
    // retired. Reentrant newer faults are queued after this clear and own
    // their own future recovery receipt.
    const newerClearPending = _storageHealthClearPending
      && _storageHealthClearPending.generation !== clearGeneration;
    if (_storageHealthClearQueuedGeneration === clearGeneration) {
      _storageHealthClearQueuedGeneration = 0;
    }
    if (delivered && !newerClearPending) {
      _storageHealthClearPending = null;
    }
    if (newerClearPending) _deliverPendingClear();
  });
}

function _writeAllSync(fd, data, filePath) {
  let bytes;
  if (typeof data === 'string') {
    bytes = Buffer.from(data, 'utf8');
  } else if (Buffer.isBuffer(data)) {
    bytes = data;
  } else if (ArrayBuffer.isView(data)) {
    bytes = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  } else {
    throw new TypeError('atomicWriteSync data must be a string or byte buffer');
  }

  let offset = 0;
  while (offset < bytes.length) {
    const remaining = bytes.length - offset;
    const written = fs.writeSync(fd, bytes, offset, remaining, null);
    if (!Number.isInteger(written) || written <= 0 || written > remaining) {
      const err = new Error(`Atomic write made invalid progress: ${String(written)} of ${remaining} bytes`);
      err.code = 'EIO';
      err.syscall = 'write';
      err.path = filePath;
      throw err;
    }
    offset += written;
  }
}

// `options.mode` (e.g. 0o600) — owner-only permission bits for secret-bearing
// files (Playwright storageState, settings.json). The tmp file is created with
// that mode, so the final file never exists with wider permissions.
function atomicWriteSync(filePath, data, options) {
  const mode = options && Number.isInteger(options.mode) ? options.mode : undefined;
  const dir = path.dirname(filePath);
  const tmpPath = path.join(dir, `.${path.basename(filePath)}.${crypto.randomBytes(4).toString('hex')}.tmp`);
  const recoverySnapshot = _recoverySnapshot(filePath);

  // Write to tmp with fsync so the data is durable before we rename
  let fd;
  try {
    fd = mode === undefined ? fs.openSync(tmpPath, 'w') : fs.openSync(tmpPath, 'w', mode);
  } catch (err) {
    if (err && _isStorageHealthCode(err.code)) {
      _emitHealth(err.code, filePath, 'open-tmp');
      if (err.code === 'ENOSPC') {
        // Best-effort: remove any leftover tmp sibling so the disk has
        // a chance to recover. Do not retry the write here — callers
        // must surface ENOSPC.
        try { fs.unlinkSync(tmpPath); } catch (_) {}
      }
    }
    throw err;
  }

  try {
    try {
      // openSync's mode is masked by the umask; set it exactly.
      if (mode !== undefined) fs.fchmodSync(fd, mode);
      _writeAllSync(fd, data, filePath);
      fs.fsyncSync(fd);
    } catch (err) {
      if (err && _isStorageHealthCode(err.code)) {
        _emitHealth(err.code, filePath, 'write-tmp');
      }
      throw err;
    }
  } finally {
    try { fs.closeSync(fd); } catch (_) {}
  }

  // Fsync the directory BEFORE rename so the tmp dirent is durable.
  // Without this, a power failure between rename and dir-fsync can lose
  // both the tmp and the final file (rename atomicity is POSIX metadata,
  // not durability — the dirent must itself be flushed).
  const preRenameDirDurable = _fsyncDir(dir, filePath, 'fsync-dir-pre');

  // Atomic rename — with EXDEV fallback for cross-device mounts
  let copiedDestinationDurable = true;
  try {
    _renameSyncWithRetry(tmpPath, filePath);
  } catch (renameErr) {
    if (renameErr && renameErr.code === 'EXDEV') {
      // Cross-device rename — fall back to copy+delete (not atomic but best-effort).
      // Mirror the storage-health emit the rename/open/write paths do so a
      // copy-time ENOSPC/EMFILE/ENOMEM still surfaces to subscribers.
      try {
        try {
          fs.copyFileSync(tmpPath, filePath);
          if (mode !== undefined) fs.chmodSync(filePath, mode);
          copiedDestinationDurable = _fsyncFile(filePath, 'fsync-copy-destination');
        } catch (copyErr) {
          if (copyErr && _isStorageHealthCode(copyErr.code)) {
            _emitHealth(copyErr.code, filePath, 'copy-fallback');
          }
          throw copyErr;
        }
      } finally {
        try { fs.unlinkSync(tmpPath); } catch (_) {}
      }
    } else {
      // Clean up the tmp file on any rename failure
      try { fs.unlinkSync(tmpPath); } catch (_) {}
      if (renameErr && _isStorageHealthCode(renameErr.code)) {
        _emitHealth(renameErr.code, filePath, 'rename');
      }
      throw renameErr;
    }
  }

  // Fsync the directory AFTER rename so the replaced dirent is durable.
  // Not supported on every platform/filesystem — swallow failures.
  const postRenameDirDurable = _fsyncDir(dir, filePath, 'fsync-dir-post');

  // Only a fully durable write can retire the matching fault generations.
  // A timer, unrelated-volume write, or swallowed durability failure cannot
  // certify storage recovery.
  if (preRenameDirDurable && copiedDestinationDurable && postRenameDirDurable) {
    _completeRecovery(recoverySnapshot, filePath);
    _deliverPendingClear();
  }
}

// Windows: rename over an existing file fails transiently with EPERM/EBUSY/
// EACCES while AV/indexers/another handle hold the destination. Retry a few
// times with a short synchronous backoff, then rethrow. Other platforms: a
// plain renameSync, unchanged.
const WIN_RENAME_RETRY_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);
const WIN_RENAME_MAX_ATTEMPTS = 6; // 1 try + 5 retries
function _sleepSync(ms) {
  try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch (_) { /* best-effort */ }
}
function _renameSyncWithRetry(from, to) {
  if (process.platform !== 'win32') return fs.renameSync(from, to);
  for (let attempt = 1; ; attempt++) {
    try {
      return fs.renameSync(from, to);
    } catch (err) {
      if (!err || !WIN_RENAME_RETRY_CODES.has(err.code) || attempt >= WIN_RENAME_MAX_ATTEMPTS) throw err;
      _sleepSync(10 * attempt);
    }
  }
}

function _fsyncFile(filePath, op) {
  try {
    const fileFd = fs.openSync(filePath, 'r');
    try {
      fs.fsyncSync(fileFd);
    } finally {
      try { fs.closeSync(fileFd); } catch (_) { /* best-effort close after durability attempt */ }
    }
    return true;
  } catch (err) {
    if (err && _isStorageHealthCode(err.code)) {
      _emitHealth(err.code, filePath, op);
    }
    return false;
  }
}

function _fsyncDir(dir, filePath, op) {
  try {
    const dirFd = fs.openSync(dir, 'r');
    try {
      fs.fsyncSync(dirFd);
    } finally {
      try { fs.closeSync(dirFd); } catch (_) {}
    }
    return true;
  } catch (err) {
    if (err && (err.code === 'EINVAL'
        || err.code === 'ENOTSUP'
        || err.code === 'EOPNOTSUPP'
        || (process.platform === 'win32'
            && (err.code === 'EACCES' || err.code === 'EPERM' || err.code === 'EISDIR')))) {
      return true;
    }
    if (err && _isStorageHealthCode(err.code)) {
      _emitHealth(err.code, filePath, op);
    }
    // intentionally swallow — dir fsync is best-effort
    return false;
  }
}

/**
 * Remove *.tmp stragglers older than maxAgeMs in each of the given dirs.
 * Called once on startup from main.js. Best-effort; failures are silent.
 *
 * @param {string[]} dirs
 * @param {object|number} [opts]            — options object or legacy maxAgeMs number
 * @param {number}  [opts.maxAgeMs=60000]   — only remove tmp files older than this
 * @param {boolean} [opts.recursive=true]   — recurse into subdirectories
 * @returns {{ swept: number, failed: number }}
 */
function sweepStaleTmp(dirs, opts = {}) {
  // Back-compat with the old (dirs, maxAgeMs) signature.
  if (typeof opts === 'number') opts = { maxAgeMs: opts };
  const maxAgeMs = Number.isFinite(opts.maxAgeMs) ? opts.maxAgeMs : 60000;
  const recursive = opts.recursive !== false; // default true

  const now = Date.now();
  let swept = 0;
  let failed = 0;

  function sweepDir(dir) {
    let entries;
    try {
      if (!fs.existsSync(dir)) return;
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (_) {
      failed++;
      return;
    }
    for (const entry of entries) {
      // isDirectory() checks the raw inode — symlinks return false, preventing cycles.
      if (recursive && entry.isDirectory()) { sweepDir(path.join(dir, entry.name)); continue; }
      if (!entry.isFile()) continue;
      if (!/\.tmp$/.test(entry.name)) continue;
      const full = path.join(dir, entry.name);
      try {
        const st = fs.statSync(full);
        if (now - st.mtimeMs < maxAgeMs) continue;
        fs.unlinkSync(full);
        swept++;
      } catch (_) {
        failed++;
      }
    }
  }

  for (const dir of (dirs || [])) sweepDir(dir);
  return { swept, failed };
}

module.exports = { atomicWriteSync, storageEvents, sweepStaleTmp };
