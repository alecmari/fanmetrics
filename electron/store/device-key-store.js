'use strict';

// Team/Devices mesh key store. Private device keys and per-epoch DEKs live only
// in <userData>/mesh-keys.enc, encrypted by Electron safeStorage.

const fs = require('fs');
const path = require('path');

const { atomicWriteSync } = require('../atomic-write');
const { withLock, LOCK_MESH_KEYS } = require('../shared/locks');
const {
  MAX_BLOB_COUNTER,
  b64,
  b64Dec,
  keyEq,
} = require('../shared/device-crypto');

const FILE_MODE = 0o600;
const STORE_SCHEMA = 'fanmetrics-mesh-keys';
const STORE_VERSION = 1;

function meshStoreError(code, message) {
  const err = new Error(message || code);
  err.code = code;
  return err;
}

function _defaultDeps() {
  const { app, safeStorage } = require('electron');
  return { safeStorage, userDataDir: app.getPath('userData') };
}

function _resolveDeps(deps) {
  if (deps && deps.safeStorage && deps.userDataDir) {
    return { safeStorage: deps.safeStorage, userDataDir: deps.userDataDir };
  }
  const d = _defaultDeps();
  return {
    safeStorage: (deps && deps.safeStorage) || d.safeStorage,
    userDataDir: (deps && deps.userDataDir) || d.userDataDir,
  };
}

function _assertEncryptionUsable(safeStorage) {
  if (!safeStorage || typeof safeStorage.isEncryptionAvailable !== 'function'
      || safeStorage.isEncryptionAvailable() !== true) {
    throw meshStoreError(
      'E_MESH_KEYS_UNAVAILABLE',
      'Mesh key store unavailable: OS encryption (safeStorage) is not available.'
    );
  }
  if (typeof safeStorage.getSelectedStorageBackend === 'function'
      && safeStorage.getSelectedStorageBackend() === 'basic_text') {
    throw meshStoreError(
      'E_MESH_KEYS_WEAK_BACKEND',
      'Mesh key store unavailable: safeStorage backend is basic_text.'
    );
  }
}

function _meshKeysPath(userDataDir) {
  return path.join(userDataDir, 'mesh-keys.enc');
}

function _emptyStore() {
  return {
    schema: STORE_SCHEMA,
    version: STORE_VERSION,
    identity: null,
    activeEpoch: null,
    deks: {},
    blobCounters: {},
    orgRecoverySecretEnc: null,
  };
}

function _normalizeStore(obj) {
  const base = _emptyStore();
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return base;
  return {
    ...base,
    ...obj,
    deks: obj.deks && typeof obj.deks === 'object' && !Array.isArray(obj.deks) ? obj.deks : {},
    blobCounters: obj.blobCounters && typeof obj.blobCounters === 'object' && !Array.isArray(obj.blobCounters)
      ? obj.blobCounters
      : {},
  };
}

function _readDecrypted(safeStorage, userDataDir) {
  const file = _meshKeysPath(userDataDir);
  let cipher;
  try {
    cipher = fs.readFileSync(file);
  } catch (err) {
    if (err && err.code === 'ENOENT') return _emptyStore();
    throw err;
  }
  if (!cipher || cipher.length === 0) return _emptyStore();
  _assertEncryptionUsable(safeStorage);
  let plaintext;
  try {
    plaintext = safeStorage.decryptString(cipher);
  } catch (_) {
    throw meshStoreError('E_MESH_KEYS_CORRUPT', 'Mesh key store could not be decrypted.');
  }
  try {
    return _normalizeStore(JSON.parse(plaintext));
  } catch (_) {
    throw meshStoreError('E_MESH_KEYS_CORRUPT', 'Mesh key store JSON is corrupt.');
  }
}

function _writeEncrypted(safeStorage, userDataDir, obj) {
  _assertEncryptionUsable(safeStorage);
  const file = _meshKeysPath(userDataDir);
  const cipher = safeStorage.encryptString(JSON.stringify(_normalizeStore(obj)));
  atomicWriteSync(file, cipher);
  try {
    fs.chmodSync(file, FILE_MODE);
  } catch (_) {
    // safeStorage encryption is the primary protection; exotic FS chmod failures
    // should not discard a successful encrypted write.
  }
}

function _deepClone(value) {
  if (value == null || typeof value !== 'object') return value;
  return JSON.parse(JSON.stringify(value));
}

function _assertIdentity(identity) {
  if (!identity || typeof identity !== 'object' || Array.isArray(identity)) {
    throw new Error('mesh identity must be a plain object');
  }
  for (const key of ['deviceId', 'signPrivPkcs8', 'signPub', 'sealPrivPkcs8', 'sealPub']) {
    if (typeof identity[key] !== 'string' || identity[key].length === 0) {
      throw new Error(`mesh identity missing ${key}`);
    }
  }
}

function _epochKey(epoch) {
  const n = Number(epoch);
  if (!Number.isSafeInteger(n) || n < 0) throw new Error('epoch must be a non-negative integer');
  return String(n);
}

function _bufferFromDek(dek) {
  if (!Buffer.isBuffer(dek) || dek.length !== 32) {
    throw new Error('DEK must be a 32-byte Buffer');
  }
  return Buffer.from(dek);
}

function createDeviceKeyStore(deps) {
  const { safeStorage, userDataDir } = _resolveDeps(deps);

  function isAvailable() {
    try { _assertEncryptionUsable(safeStorage); return true; } catch (_) { return false; }
  }

  function getIdentity() {
    const blob = _readDecrypted(safeStorage, userDataDir);
    return blob.identity ? _deepClone(blob.identity) : null;
  }

  function setIdentity(identity) {
    return withLock(LOCK_MESH_KEYS, () => {
      _assertIdentity(identity);
      _assertEncryptionUsable(safeStorage);
      const blob = _readDecrypted(safeStorage, userDataDir);
      blob.identity = {
        ..._deepClone(identity),
        deviceLabel: String(identity.deviceLabel || '').slice(0, 64),
      };
      _writeEncrypted(safeStorage, userDataDir, blob);
    });
  }

  function getDek(epoch) {
    const key = _epochKey(epoch);
    const blob = _readDecrypted(safeStorage, userDataDir);
    const encoded = blob.deks[key];
    return typeof encoded === 'string' ? b64Dec(encoded) : null;
  }

  function putDek(epoch, dek) {
    const key = _epochKey(epoch);
    const next = _bufferFromDek(dek);
    return withLock(LOCK_MESH_KEYS, () => {
      _assertEncryptionUsable(safeStorage);
      const blob = _readDecrypted(safeStorage, userDataDir);
      const existing = blob.deks[key];
      if (typeof existing === 'string') {
        const prior = b64Dec(existing);
        if (!keyEq(prior, next)) {
          throw meshStoreError('E_MESH_DEK_CONFLICT', `Different DEK already exists for epoch ${key}`);
        }
        return;
      }
      blob.deks[key] = b64(next);
      _writeEncrypted(safeStorage, userDataDir, blob);
    });
  }

  function getActiveEpoch() {
    const blob = _readDecrypted(safeStorage, userDataDir);
    return Number.isSafeInteger(blob.activeEpoch) ? blob.activeEpoch : null;
  }

  function setActiveEpoch(epoch) {
    const n = Number(_epochKey(epoch));
    return withLock(LOCK_MESH_KEYS, () => {
      _assertEncryptionUsable(safeStorage);
      const blob = _readDecrypted(safeStorage, userDataDir);
      blob.activeEpoch = n;
      _writeEncrypted(safeStorage, userDataDir, blob);
    });
  }

  function getORS() {
    const blob = _readDecrypted(safeStorage, userDataDir);
    return _deepClone(blob.orgRecoverySecretEnc || null);
  }

  function putORS(value) {
    return withLock(LOCK_MESH_KEYS, () => {
      _assertEncryptionUsable(safeStorage);
      const blob = _readDecrypted(safeStorage, userDataDir);
      blob.orgRecoverySecretEnc = _deepClone(value);
      _writeEncrypted(safeStorage, userDataDir, blob);
    });
  }

  function nextBlobCounter(epoch) {
    const key = _epochKey(epoch);
    return withLock(LOCK_MESH_KEYS, () => {
      _assertEncryptionUsable(safeStorage);
      const blob = _readDecrypted(safeStorage, userDataDir);
      const current = Number(blob.blobCounters[key] || 0);
      if (!Number.isSafeInteger(current) || current < 0 || current >= MAX_BLOB_COUNTER) {
        throw meshStoreError('E_MESH_NONCE_BUDGET', `Blob counter exhausted for epoch ${key}`);
      }
      const next = current + 1;
      blob.blobCounters[key] = next;
      _writeEncrypted(safeStorage, userDataDir, blob);
      return next;
    });
  }

  function clearAll() {
    return withLock(LOCK_MESH_KEYS, () => {
      _assertEncryptionUsable(safeStorage);
      _writeEncrypted(safeStorage, userDataDir, _emptyStore());
    });
  }

  function _pathForTests() {
    return _meshKeysPath(userDataDir);
  }

  return {
    isAvailable,
    getIdentity,
    setIdentity,
    getDek,
    putDek,
    getActiveEpoch,
    setActiveEpoch,
    getORS,
    putORS,
    nextBlobCounter,
    clearAll,
    _pathForTests,
  };
}

let _default = null;
function _defaultStore() {
  if (!_default) _default = createDeviceKeyStore();
  return _default;
}

module.exports = {
  createDeviceKeyStore,
  _meshKeysPath,
  isAvailable: (...a) => _defaultStore().isAvailable(...a),
  getIdentity: (...a) => _defaultStore().getIdentity(...a),
  setIdentity: (...a) => _defaultStore().setIdentity(...a),
  getDek: (...a) => _defaultStore().getDek(...a),
  putDek: (...a) => _defaultStore().putDek(...a),
  getActiveEpoch: (...a) => _defaultStore().getActiveEpoch(...a),
  setActiveEpoch: (...a) => _defaultStore().setActiveEpoch(...a),
  getORS: (...a) => _defaultStore().getORS(...a),
  putORS: (...a) => _defaultStore().putORS(...a),
  nextBlobCounter: (...a) => _defaultStore().nextBlobCounter(...a),
  clearAll: (...a) => _defaultStore().clearAll(...a),
};
