// Settings persistence: loads/saves settings.json with a monotonic
// `_revision` counter for optimistic-concurrency writes.

const fs = require('fs');
const log = require('electron-log');
const { atomicWriteSync } = require('../atomic-write');
const { withLock, LOCK_SETTINGS } = require('../shared/locks');
const { settingsPath } = require('./shared/paths');
const { _backupCorrupt, isBlocked, migrateSettingsToV4 } = require('./shared/migration');

// Monotonic revision counter with an explicit wrap. Past 2^31-1 equality
// checks become unreliable (IEEE-754 precision loss) and stale-revision
// detection silently breaks. Wrapping to 1 forces all connected renderers
// to observe a revision change and reload before the next patch.
const _MAX_REVISION = 2_147_483_647;
function _nextRevision(cur) {
  const n = (typeof cur === 'number' && Number.isFinite(cur)) ? cur + 1 : 1;
  return n > _MAX_REVISION ? 1 : n;
}

// ── SEC-1: encrypt the four formerly-plaintext secrets ───────────────────────
// apifyToken / youtubeApiKey / facebookAccessToken / twitchClientSecret used to
// sit in settings.json plaintext even though the code calls them secrets. They
// now live encrypted in the secret-store ('appkeys' namespace, each as
// { secret }). We OVERLAY them on read (so every backend consumer of
// loadSettings() still sees them) and PEEL them on write (encrypt + strip before
// the JSON ever hits disk). When safeStorage is unavailable (no OS keyring, or a
// non-Electron context like tests) or secrets.enc can't be decrypted, a NEW key
// is refused with a typed error (fix16 secrets) — never written in plaintext.
// Keys already plaintext on disk from older builds are left as they are (never
// lost) until migratePlaintextSecrets can move them.
const SECRET_KEYS = ['apifyToken', 'youtubeApiKey', 'facebookAccessToken', 'twitchClientSecret'];
const SECRET_NS = 'appkeys';
const LEGACY_TEAM_SYNC_CONTAINED_102 = 'legacyTeamSyncContained102';

let _secretStore = null;
let _secretStoreResolved = false;
let _settingsCache = null;

function _deepClone(value) {
  if (value == null || typeof value !== 'object') return value;
  return JSON.parse(JSON.stringify(value));
}

function _settingsFileSignature() {
  try {
    const stat = fs.statSync(settingsPath);
    return { exists: true, mtimeMs: stat.mtimeMs, size: stat.size };
  } catch (err) {
    if (err && err.code === 'ENOENT') return { exists: false };
    return null;
  }
}

function _sameSettingsFileSignature(left, right) {
  if (!left || !right || left.exists !== right.exists) return false;
  if (!left.exists) return true;
  return left.mtimeMs === right.mtimeMs && left.size === right.size;
}

function _invalidateSettingsCache() {
  _settingsCache = null;
}

function _getSecretStore() {
  if (_secretStoreResolved) return _secretStore;
  _secretStoreResolved = true;
  try {
    _secretStore = require('./secret-store').createSecretStore();
  } catch (_) {
    _secretStore = null; // non-Electron context — degrade to plaintext
  }
  return _secretStore;
}

// Test seam: inject a secret-store built with a fake safeStorage.
function _setSecretStoreForTests(store) {
  _secretStore = store || null;
  _secretStoreResolved = true;
  _invalidateSettingsCache();
}

function _secretsAvailable(store) {
  try { return !!(store && store.isAvailable && store.isAvailable()); }
  catch (_) { return false; }
}

// Overlay encrypted secrets onto a settings object (sync, best-effort). A legacy
// plaintext value already present is left in place when there is no encrypted
// copy yet (so consumers keep working before the one-time migration runs).
function _overlaySecrets(obj) {
  const store = _getSecretStore();
  if (!_secretsAvailable(store)) return obj;
  for (const key of SECRET_KEYS) {
    try {
      const entry = store.getEntry(SECRET_NS, key);
      if (entry && typeof entry.secret === 'string' && entry.secret.length > 0) {
        obj[key] = entry.secret;
      }
    } catch (_) { /* best-effort */ }
  }
  return obj;
}

// The secret values settings.json ALREADY holds in plaintext (legacy files
// written before SEC-1, or by an older degraded build). Read raw — no overlay.
function _diskPlaintextSecrets() {
  try {
    if (!fs.existsSync(settingsPath)) return {};
    const raw = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    const out = {};
    if (raw && typeof raw === 'object') {
      for (const key of SECRET_KEYS) {
        if (typeof raw[key] === 'string' && raw[key].length > 0) out[key] = raw[key];
      }
    }
    return out;
  } catch (_) {
    return {};
  }
}

// fix16 secrets: a key that cannot be encrypted is REFUSED, never written to
// settings.json in plaintext. The thrown error carries a typed code and a
// message the Settings screen shows as-is.
function _secretRefusal(code, keys) {
  const corrupt = code === 'E_SECRETS_CORRUPT';
  const err = new Error(corrupt
    ? 'Not saved: the encrypted key store on this Mac can\'t be read (it was written by a different install, or is damaged). Keys are never stored unencrypted.'
    : 'Not saved: macOS Keychain isn\'t available to Fanmetrics right now, and keys are never stored unencrypted. Unlock the keychain and try again.');
  err.code = corrupt ? 'E_SECRETS_CORRUPT' : 'E_SECRETS_UNAVAILABLE';
  err.keys = keys.slice();
  return err;
}

// Peel secrets OUT of an object about to be written to settings.json: encrypt
// each present non-empty secret, then delete it from the object so plaintext
// never lands on disk. A value that is already plaintext on disk (legacy) and
// cannot be encrypted now is left exactly as it was — never lost, and
// migratePlaintextSecrets moves it once the keychain works. Any OTHER value
// that cannot be encrypted makes this throw (_secretRefusal) so the caller
// writes nothing. Mutates `obj`.
async function _peelSecrets(obj) {
  const store = _getSecretStore();
  const available = _secretsAvailable(store);
  let onDisk = null; // read lazily: only when a key can't be encrypted
  const refused = [];
  let refusalCode = available ? null : 'E_SECRETS_UNAVAILABLE';
  for (const key of SECRET_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(obj, key)) continue;
    const val = obj[key];
    if (typeof val === 'string' && val.length > 0) {
      let peeled = false;
      if (available) {
        // Already held encrypted (the read overlay put it here): nothing to
        // re-encrypt, so an unrelated save never depends on the keychain.
        let held = null;
        try { held = store.getEntry(SECRET_NS, key); } catch (_) { held = null; }
        if (held && held.secret === val) {
          delete obj[key];
          continue;
        }
        try {
          await store.setEntry(SECRET_NS, key, { secret: val });
          delete obj[key]; // only after a confirmed encrypted write
          peeled = true;
        } catch (err) {
          refusalCode = refusalCode || (err && err.code) || 'E_SECRETS_UNAVAILABLE';
        }
      }
      if (!peeled) {
        if (!onDisk) onDisk = _diskPlaintextSecrets();
        if (onDisk[key] !== val) refused.push(key);
      }
    } else {
      // Empty/blank: nothing secret to persist. The overlay restores the real
      // value from the secret-store on the next read.
      delete obj[key];
    }
  }
  if (refused.length) {
    log.warn(`[store] refused to save ${refused.join(', ')}: encryption unavailable (${refusalCode || 'E_SECRETS_UNAVAILABLE'}); nothing written`);
    throw _secretRefusal(refusalCode, refused);
  }
  return obj;
}

// One-time migration: move any plaintext secrets still in settings.json into the
// encrypted secret-store, then rewrite settings.json without them. No-op when
// there's nothing to migrate or encryption is unavailable (plaintext is then
// left exactly as-is — never lost). Idempotent; safe to call at every startup.
async function migratePlaintextSecrets() {
  const store = _getSecretStore();
  if (!_secretsAvailable(store)) return { migrated: 0, reason: 'encryption-unavailable' };
  return withLock(LOCK_SETTINGS, async () => {
    let raw = null;
    try {
      if (fs.existsSync(settingsPath)) raw = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    } catch (_) { return { migrated: 0, reason: 'unreadable' }; }
    if (!raw || typeof raw !== 'object') return { migrated: 0, reason: 'empty' };
    const present = SECRET_KEYS.filter((k) => typeof raw[k] === 'string' && raw[k].length > 0);
    if (!present.length) return { migrated: 0 };
    let migrated = 0;
    for (const key of present) {
      try {
        await store.setEntry(SECRET_NS, key, { secret: raw[key] });
        delete raw[key];
        migrated++;
      } catch (_) { /* leave this one plaintext on failure */ }
    }
    if (migrated > 0) {
      atomicWriteSync(settingsPath, JSON.stringify(raw, null, 2), { mode: 0o600 });
      _invalidateSettingsCache();
    }
    return { migrated };
  });
}

// One-time 1.0.2 containment for settings files written by earlier releases.
// Fresh installs stay fileless. The durable marker makes later owner changes
// authoritative, while read/write failures leave the migration retryable.
async function migrateLegacyTeamSyncSettings() {
  return withLock(LOCK_SETTINGS, async () => {
    if (!fs.existsSync(settingsPath)) return { migrated: false, reason: 'fresh-install' };

    let raw;
    try {
      raw = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    } catch (_) {
      return { migrated: false, reason: 'unreadable' };
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return { migrated: false, reason: 'unreadable' };
    }
    if (raw[LEGACY_TEAM_SYNC_CONTAINED_102] === true) {
      return { migrated: false, reason: 'already-migrated' };
    }

    const currentRev = typeof raw._revision === 'number' ? raw._revision : 0;
    const migrated = {
      ...raw,
      teamSyncEnabled: false,
      teamAutoSyncEnabled: false,
      [LEGACY_TEAM_SYNC_CONTAINED_102]: true,
      _revision: _nextRevision(currentRev),
    };
    atomicWriteSync(settingsPath, JSON.stringify(migrated, null, 2), { mode: 0o600 });
    _invalidateSettingsCache();
    return { migrated: true, revision: migrated._revision };
  });
}

function _readSettingsRaw() {
  const currentSignature = _settingsFileSignature();
  if (_settingsCache && _sameSettingsFileSignature(_settingsCache.signature, currentSignature)) {
    return _deepClone(_settingsCache.value);
  }

  let parsed = null;
  try {
    if (fs.existsSync(settingsPath)) {
      parsed = migrateSettingsToV4(JSON.parse(fs.readFileSync(settingsPath, 'utf8')));
    }
  } catch (e) {
    log.error('[store] Corrupt settings.json detected:', e.message);
    _backupCorrupt(settingsPath);
  }
  if (!parsed || typeof parsed !== 'object') parsed = { apifyToken: '', youtubeApiKey: '' };
  // SEC-1: overlay the encrypted secrets so backend consumers still see the four
  // keys even though they no longer live in settings.json.
  const overlaid = _overlaySecrets(parsed);
  const signature = _settingsFileSignature();
  if (signature) _settingsCache = { signature, value: overlaid };
  else _invalidateSettingsCache();
  return _deepClone(overlaid);
}

function loadSettings() {
  return _readSettingsRaw();
}

function loadSettingsRevision() {
  const s = _readSettingsRaw();
  return typeof s._revision === 'number' ? s._revision : 0;
}

/**
 * Shallow-merge `patch` into current settings under LOCK_SETTINGS.
 * Bumps `_revision` and writes atomically. If `expectedRevision` is
 * provided and does not match the on-disk revision, throws.
 *
 * @returns {Promise<{ success: boolean, blocked?: boolean, revision?: number, message?: string }>}
 */
async function savePartialSettings(patch, opts = {}) {
  return withLock(LOCK_SETTINGS, async () => {
    if (isBlocked(settingsPath)) {
      return { success: false, blocked: true, message: 'Settings file is corrupt. Acknowledge the warning before saving.' };
    }
    const current = _readSettingsRaw();
    const currentRev = typeof current._revision === 'number' ? current._revision : 0;
    if (opts && typeof opts.expectedRevision === 'number' && opts.expectedRevision !== currentRev) {
      const err = new Error(`settings changed elsewhere; reload and retry (expected ${opts.expectedRevision}, have ${currentRev})`);
      err.code = 'STALE_REVISION';
      throw err;
    }
    const nextRev = _nextRevision(currentRev);
    const merged = { ...current, ...(patch || {}), _revision: nextRev };
    await _peelSecrets(merged); // SEC-1: encrypt + strip secrets (throws, writing nothing, if it can't)
    atomicWriteSync(settingsPath, JSON.stringify(merged, null, 2), { mode: 0o600 });
    _invalidateSettingsCache();
    return { success: true, revision: merged._revision };
  });
}

/**
 * Compatibility shim for the old full-object save. Wraps the read-modify-write
 * in LOCK_SETTINGS so it cannot race with savePartialSettings.
 * NOTE: this replaces all keys currently on the patch object; keys missing from
 * `data` that exist on disk will remain (shallow merge semantics).
 *
 * @returns {Promise<{ success: boolean, blocked?: boolean, revision?: number, message?: string }>}
 */
async function saveSettings(data) {
  return withLock(LOCK_SETTINGS, async () => {
    if (isBlocked(settingsPath)) {
      return { success: false, blocked: true, message: 'Settings file is corrupt. Acknowledge the warning before saving.' };
    }
    try {
      const current = _readSettingsRaw();
      const currentRev = typeof current._revision === 'number' ? current._revision : 0;
      const merged = { ...current, ...(data || {}), _revision: currentRev + 1 };
      await _peelSecrets(merged); // SEC-1: encrypt + strip secrets (throws, writing nothing, if it can't)
      atomicWriteSync(settingsPath, JSON.stringify(merged, null, 2), { mode: 0o600 });
      _invalidateSettingsCache();
      return { success: true, revision: merged._revision };
    } catch (e) {
      return { success: false, message: e.message, ...(e && e.code ? { code: e.code } : {}) };
    }
  });
}

module.exports = {
  loadSettings,
  loadSettingsRevision,
  savePartialSettings,
  saveSettings,
  migrateLegacyTeamSyncSettings,
  migratePlaintextSecrets,
  _setSecretStoreForTests,
};
