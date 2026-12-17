'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// Secret store — safeStorage-encrypted OAuth/credential blob (WU-B0b)
// ─────────────────────────────────────────────────────────────────────────────
// Per-artist OAuth tokens / System User tokens / client secrets are higher-value
// than the handful of secrets in settings.json and must NEVER be plaintext on
// disk. This store keeps a SINGLE JSON object at <userData>/secrets.enc,
// encrypted with Electron's safeStorage (Keychain-backed on macOS).
//
// Security guarantees (see docs/oauth-migration/design/TRACK-B-OAUTH.md §2.1/§2.2
// and REVIEW-TRACK-B-secrets-security.md M4/M5/S5):
//   • REFUSE to persist when safeStorage.isEncryptionAvailable() === false — no
//     plaintext fallback, no file written (typed E_SECRETS_UNAVAILABLE).
//   • Linux weak-backend guard: if getSelectedStorageBackend() === 'basic_text'
//     the "encryption" is reversible obfuscation, so ALSO refuse to persist.
//   • File mode 0600 (owner-only) — chmod immediately after the atomic rename so
//     the ciphertext is never world-readable, regardless of backend.
//   • The decrypted blob is cached per store instance to avoid repeated reads /
//     decrypts. The cache is invalidated after writes/deletes and when the file's
//     mtime or size changes. Callers still receive deep clones, never cache refs.
//   • LOCK_SECRETS write lock serializes the read-modify-write of secrets.enc.
//   • redactSecrets() is the ONLY function allowed to render/serialize secret
//     values for output (logs / DTO debugging) — it masks every leaf.
//   • Callers get/set PER-PLATFORM sub-objects and never receive the whole blob.
// ─────────────────────────────────────────────────────────────────────────────

const fs = require('fs');
const path = require('path');

const { atomicWriteSync } = require('../atomic-write');
const { withLock, LOCK_SECRETS } = require('../shared/locks');

// Namespaces in the encrypted blob (TRACK-B §2.1). Top-level keys are fixed; the
// per-platform inner shape is owned by each connector.
//   'appkeys' (SEC-1) holds the formerly-plaintext settings.json secrets
//   (apifyToken / youtubeApiKey / facebookAccessToken / twitchClientSecret),
//   each as { secret: '<value>' }. settings-store overlays/peels these so the
//   four keys never touch settings.json in plaintext again.
const NAMESPACES = Object.freeze(['meta', 'google', 'tiktok', 'soundcloud', 'spotify', 'appkeys', 'team']);

// Capture Window (3.6): per-platform login credentials live under dynamic
// `capture:<platform>` namespaces (electron/capture/credential-helper.js).
// Accepted in ADDITION to the fixed OAuth list above; the inner shape is
// { login: { username, password, savedAt } } and redactSecrets masks the
// password leaf like every other secret.
// The optional `:<scope>` suffix is the PER-ARTIST credential slot (the
// sanitized account UUID) used when a capture session's scope is 'artist' —
// each artist then keeps an independent saved login per platform.
const CAPTURE_NS_RE = /^capture:[a-z0-9_-]{2,32}(?::[a-z0-9-]{1,64})?$/;

// Leaf field names that are secrets — used by redactSecrets() to mask values.
// Mirrors the never-logged key-set in TRACK-B §2.2 / log-redactor.
const SECRET_LEAF_RE = /token|secret|password|apikey|api_key|refreshtoken|accesstoken|code_verifier/i;

const FILE_MODE = 0o600;

// ── Dependency injection ──────────────────────────────────────────────────────
// Loadable + testable WITHOUT a real Electron runtime: callers may inject a fake
// safeStorage and a userDataDir. The electron require is the default, resolved
// lazily so requiring this module in a plain node:test process never throws.
function _defaultDeps() {
  // Lazy so node:test can load this file without electron present.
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

// ── Encryption availability guards (M4) ──────────────────────────────────────
function _assertEncryptionUsable(safeStorage) {
  if (!safeStorage || typeof safeStorage.isEncryptionAvailable !== 'function'
      || safeStorage.isEncryptionAvailable() !== true) {
    const err = new Error(
      'Secret store unavailable: OS encryption (safeStorage) is not available. '
      + 'Credentials are not persisted in plaintext. Reconnect once the OS secure '
      + 'store is reachable.'
    );
    err.code = 'E_SECRETS_UNAVAILABLE';
    throw err;
  }
  // Linux weak-backend guard: basic_text is reversible obfuscation, not real
  // encryption — treat it exactly like "unavailable" and refuse to persist.
  if (typeof safeStorage.getSelectedStorageBackend === 'function'
      && safeStorage.getSelectedStorageBackend() === 'basic_text') {
    const err = new Error(
      'Secret store unavailable: the OS keyring backend is "basic_text" '
      + '(reversible obfuscation, not real encryption). Refusing to persist '
      + 'credentials. Install a real keyring (gnome-keyring / kwallet) and reconnect.'
    );
    err.code = 'E_SECRETS_WEAK_BACKEND';
    throw err;
  }
}

// ── Disk I/O and cache population ────────────────────────────────────────────
function _secretsPath(userDataDir) {
  return path.join(userDataDir, 'secrets.enc');
}

function _fileSignature(file) {
  try {
    const stat = fs.statSync(file);
    return { exists: true, mtimeMs: stat.mtimeMs, size: stat.size };
  } catch (err) {
    if (err && err.code === 'ENOENT') return { exists: false };
    return null;
  }
}

function _sameFileSignature(left, right) {
  if (!left || !right || left.exists !== right.exists) return false;
  if (!left.exists) return true;
  return left.mtimeMs === right.mtimeMs && left.size === right.size;
}

// Decrypt the on-disk blob into a fresh plaintext object. The per-store cache
// keeps its own clone; callers never receive that cached object. Returns an
// empty shell ({}) when no file exists yet.
function _readDecrypted(safeStorage, userDataDir) {
  const file = _secretsPath(userDataDir);
  let cipher;
  try {
    cipher = fs.readFileSync(file);
  } catch (err) {
    if (err && err.code === 'ENOENT') return {};
    throw err;
  }
  if (!cipher || cipher.length === 0) return {};
  // Need a working decrypt path to read — same guards as write.
  _assertEncryptionUsable(safeStorage);
  let plaintext;
  try {
    plaintext = safeStorage.decryptString(cipher);
  } catch (err) {
    const e = new Error(
      'Secret store could not be decrypted — it was written under a different app '
      + 'identity or machine key, or the file is corrupt. No credentials were changed.'
    );
    e.code = 'E_SECRETS_CORRUPT';
    throw e;
  }
  try {
    const obj = JSON.parse(plaintext);
    return (obj && typeof obj === 'object' && !Array.isArray(obj)) ? obj : {};
  } catch (_) {
    const e = new Error('Secret store JSON is corrupt.');
    e.code = 'E_SECRETS_CORRUPT';
    throw e;
  }
}

// Encrypt + write the full blob with mode 0600. Guards run FIRST so a refused
// write never produces a file on disk.
function _writeEncrypted(safeStorage, userDataDir, obj) {
  _assertEncryptionUsable(safeStorage);
  const file = _secretsPath(userDataDir);
  const cipher = safeStorage.encryptString(JSON.stringify(obj));
  // atomic-write keeps its default mode for every other store; we tighten to
  // 0600 immediately after the rename so the ciphertext is never world-readable.
  atomicWriteSync(file, cipher);
  try {
    fs.chmodSync(file, FILE_MODE);
  } catch (_) {
    // chmod can fail on exotic filesystems; the encryption is the primary
    // protection. Swallow so a successful encrypted write is not lost.
  }
}

// ── Pure helpers (no I/O) ─────────────────────────────────────────────────────
function _deepClone(value) {
  if (value == null || typeof value !== 'object') return value;
  return JSON.parse(JSON.stringify(value));
}

function _assertNamespace(ns) {
  if (!NAMESPACES.includes(ns) && !(typeof ns === 'string' && CAPTURE_NS_RE.test(ns))) {
    throw new Error(`Unknown secret namespace "${ns}"`);
  }
}

// Reject the prototype-pollution key family before it becomes an object key.
function _assertSafeKey(key, label) {
  if (typeof key !== 'string' || !key) throw new Error(`${label} must be a non-empty string`);
  if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
    throw new Error(`${label} may not be "${key}"`);
  }
}

/**
 * redactSecrets — the ONLY function allowed to render/serialize secret values
 * for output (logs, debug DTOs). Recursively masks every leaf whose KEY looks
 * like a secret AND (defensively) every string leaf under a known secret
 * namespace, so a renamed field can never leak. Non-secret scalar metadata
 * (e.g. connectedAt, scopes, expiresAt) is preserved so the redacted shape is
 * still useful for diagnostics.
 *
 * @param {*} value
 * @param {{ keyIsSecret?: boolean }} [ctx] internal recursion flag
 * @returns {*} a NEW structure; never mutates the input
 */
function redactSecrets(value, ctx = {}) {
  if (Array.isArray(value)) return value.map((v) => redactSecrets(v, ctx));
  if (value && typeof value === 'object') {
    const out = {};
    for (const k of Object.keys(value)) {
      const keyIsSecret = ctx.keyIsSecret || SECRET_LEAF_RE.test(k);
      out[k] = redactSecrets(value[k], { keyIsSecret });
    }
    return out;
  }
  // Scalar leaf. Mask when its own key (or an ancestor key) was a secret AND the
  // value is a non-empty string. Numbers/booleans/null/empty-string pass through.
  if (ctx.keyIsSecret && typeof value === 'string' && value.length > 0) {
    return '[redacted]';
  }
  return value;
}

// ─────────────────────────────────────────────────────────────────────────────
// createSecretStore — factory so each call gets its own injected deps + hooks.
// The module-level default singleton (exported functions) wraps one of these.
// ─────────────────────────────────────────────────────────────────────────────
function createSecretStore(deps) {
  const { safeStorage, userDataDir } = _resolveDeps(deps);
  const _invalidateListeners = new Set();
  let _blobCache = null;

  function _invalidateBlobCache() {
    _blobCache = null;
  }

  function _readCachedDecrypted() {
    const file = _secretsPath(userDataDir);
    const currentSignature = _fileSignature(file);
    if (_blobCache && _sameFileSignature(_blobCache.signature, currentSignature)) {
      return _deepClone(_blobCache.value);
    }

    const blob = _readDecrypted(safeStorage, userDataDir);
    const signature = _fileSignature(file);
    if (signature) _blobCache = { signature, value: _deepClone(blob) };
    else _invalidateBlobCache();
    return blob;
  }

  function _notifyInvalidate(payload) {
    for (const fn of _invalidateListeners) {
      try { fn(payload); } catch (_) { /* a listener throw must not break disconnect */ }
    }
  }

  /**
   * Is the secret store usable for persistence right now? (Encryption available
   * AND not the Linux basic_text weak backend.) Never throws.
   * @returns {boolean}
   */
  function isAvailable() {
    try { _assertEncryptionUsable(safeStorage); return true; }
    catch (_) { return false; }
  }

  /**
   * Read one platform namespace as a DEEP CLONE. The decrypted blob is cached
   * per store instance, while callers NEVER receive a reference into the cache
   * or the other namespaces. Returns {} when nothing is stored.
   * @param {'meta'|'google'|'tiktok'|'soundcloud'|'spotify'|'team'} namespace
   * @returns {object}
   */
  function getNamespace(namespace) {
    _assertNamespace(namespace);
    const blob = _readCachedDecrypted();
    const sub = blob[namespace];
    return _deepClone(sub && typeof sub === 'object' ? sub : {});
  }

  /**
   * Read a single per-asset sub-object within a namespace (e.g. one artist's
   * Meta asset, one Google channel). Deep-cloned; null when absent.
   * @param {string} namespace
   * @param {string} key  asset/channel/open_id key
   * @returns {object|null}
   */
  function getEntry(namespace, key) {
    _assertNamespace(namespace);
    _assertSafeKey(key, 'secret key');
    const ns = getNamespace(namespace);
    const entry = ns[key];
    return (entry && typeof entry === 'object') ? _deepClone(entry) : null;
  }

  /**
   * Replace one per-asset sub-object under LOCK_SECRETS (read-modify-write).
   * Refuses (throws E_SECRETS_*) when encryption is unavailable/weak — NO file
   * is written in that case.
   * @param {string} namespace
   * @param {string} key
   * @param {object} entry  plain object; stored as-is (deep-cloned)
   * @returns {Promise<void>}
   */
  function setEntry(namespace, key, entry) {
    // All input + availability validation runs INSIDE the lock callback so this
    // function uniformly returns a (possibly rejecting) Promise — callers never
    // have to handle a synchronous throw AND a rejection.
    return withLock(LOCK_SECRETS, () => {
      _assertNamespace(namespace);
      _assertSafeKey(key, 'secret key');
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        throw new Error('secret entry must be a plain object');
      }
      _assertEncryptionUsable(safeStorage); // refuse-before-touch; no file on refuse
      const blob = _readCachedDecrypted();
      const ns = (blob[namespace] && typeof blob[namespace] === 'object') ? blob[namespace] : {};
      ns[key] = _deepClone(entry);
      blob[namespace] = ns;
      _writeEncrypted(safeStorage, userDataDir, blob);
      _invalidateBlobCache();
    });
  }

  /**
   * Set a namespace-level "client" sub-object (google.client / soundcloud.client
   * / spotify.client — app-wide clientId/clientSecret). Same lock + refusal
   * semantics as setEntry.
   * @param {string} namespace
   * @param {object} client
   * @returns {Promise<void>}
   */
  function setClient(namespace, client) {
    return withLock(LOCK_SECRETS, () => {
      _assertNamespace(namespace);
      if (!client || typeof client !== 'object' || Array.isArray(client)) {
        throw new Error('client must be a plain object');
      }
      _assertEncryptionUsable(safeStorage);
      const blob = _readCachedDecrypted();
      const ns = (blob[namespace] && typeof blob[namespace] === 'object') ? blob[namespace] : {};
      ns.client = _deepClone(client);
      blob[namespace] = ns;
      _writeEncrypted(safeStorage, userDataDir, blob);
      _invalidateBlobCache();
    });
  }

  /**
   * Delete one per-asset sub-object (connections:disconnect). Fires invalidate
   * so client caches can drop the credential. No-op (still fires) if absent.
   * @param {string} namespace
   * @param {string} key
   * @returns {Promise<void>}
   */
  function deleteEntry(namespace, key) {
    return withLock(LOCK_SECRETS, () => {
      _assertNamespace(namespace);
      _assertSafeKey(key, 'secret key');
      _assertEncryptionUsable(safeStorage);
      const blob = _readCachedDecrypted();
      const ns = blob[namespace];
      if (ns && typeof ns === 'object' && Object.prototype.hasOwnProperty.call(ns, key)) {
        delete ns[key];
        blob[namespace] = ns;
        _writeEncrypted(safeStorage, userDataDir, blob);
      }
      _invalidateBlobCache();
    }).then(() => { _notifyInvalidate({ namespace, key }); });
  }

  /**
   * List the asset/channel keys under a namespace (NOT their secret values).
   * Safe for status DTOs. Excludes the reserved 'client' sub-object.
   * @param {string} namespace
   * @returns {string[]}
   */
  function listKeys(namespace) {
    _assertNamespace(namespace);
    const ns = getNamespace(namespace);
    return Object.keys(ns).filter((k) => k !== 'client');
  }

  /**
   * invalidate — drop any cached credential client(s). Fires onInvalidate so a
   * future connections:disconnect can clear in-memory client caches. Does NOT
   * touch the on-disk blob (that is deleteEntry's job); this is the cache-bust
   * surface. Passing a {namespace,key} scopes the notification.
   * @param {{ namespace?: string, key?: string }} [payload]
   */
  function invalidate(payload = {}) {
    _notifyInvalidate(payload);
  }

  /**
   * Register an invalidate listener. Returns an unsubscribe fn.
   * @param {(payload: {namespace?:string,key?:string}) => void} fn
   * @returns {() => void}
   */
  function onInvalidate(fn) {
    if (typeof fn !== 'function') throw new Error('onInvalidate requires a function');
    _invalidateListeners.add(fn);
    return () => { _invalidateListeners.delete(fn); };
  }

  return {
    isAvailable,
    getNamespace,
    getEntry,
    setEntry,
    setClient,
    deleteEntry,
    listKeys,
    invalidate,
    onInvalidate,
    redactSecrets,
    NAMESPACES,
  };
}

// Default singleton — lazily binds to the real electron deps on first call.
let _default = null;
function _defaultStore() {
  if (!_default) _default = createSecretStore();
  return _default;
}

module.exports = {
  createSecretStore,
  redactSecrets,
  NAMESPACES,
  // Thin delegators to the default (electron-backed) singleton.
  isAvailable: (...a) => _defaultStore().isAvailable(...a),
  getNamespace: (...a) => _defaultStore().getNamespace(...a),
  getEntry: (...a) => _defaultStore().getEntry(...a),
  setEntry: (...a) => _defaultStore().setEntry(...a),
  setClient: (...a) => _defaultStore().setClient(...a),
  deleteEntry: (...a) => _defaultStore().deleteEntry(...a),
  listKeys: (...a) => _defaultStore().listKeys(...a),
  invalidate: (...a) => _defaultStore().invalidate(...a),
  onInvalidate: (...a) => _defaultStore().onInvalidate(...a),
};
