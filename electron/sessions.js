'use strict';

// Session inventory + path resolution.
//
// Under the platform-scoped session model, each browser-session platform
// (instagram, facebook, tiktok) has ONE shared `storage.json` that every
// artist on that platform uses. The on-disk layout is:
//
//   ${userData}/<ig|fb|tt>-sessions/.shared/storage.json
//
// `.shared` is a leading-dot sentinel directory — validateSessionHandle
// rejects leading-dot handles, so user input cannot collide with it.
//
// Legacy layout (per-handle, pre-refactor) was:
//
//   ${userData}/<ig|fb|tt>-sessions/<handle>/storage.json
//
// The legacy shape is still enumerated by `listLegacyHandleSessions` so
// migration code can promote the newest viable storage into the shared slot.

const fs = require('fs');
const path = require('path');
const { validateSessionHandle } = require('./shared/validate');

const PLATFORM_DIRS = {
  instagram: 'ig-sessions',
  facebook:  'fb-sessions',
  tiktok:    'tt-sessions',
};

// Sentinel directory name used for the shared per-platform session. Starts
// with a dot so validateSessionHandle (which rejects leading-dot handles)
// guarantees a user-provided handle cannot collide with it.
const SHARED_SENTINEL = '.shared';

function platformRoot(platform, userData) {
  const dirName = PLATFORM_DIRS[platform];
  if (!dirName) throw new Error(`Unknown session platform: ${platform}`);
  if (!userData || typeof userData !== 'string') throw new Error('userData path is required');
  return path.join(userData, dirName);
}

function sharedSessionDirPath(platform, userData) {
  return path.join(platformRoot(platform, userData), SHARED_SENTINEL);
}

function sharedSessionStoragePath(platform, userData) {
  return path.join(sharedSessionDirPath(platform, userData), 'storage.json');
}

// Back-compat: `sessionDirPath` / `sessionStoragePath` historically took a
// handle. Under the platform-scoped model the handle is IGNORED for storage
// path resolution — we always return the shared path. Handle validation is
// still performed when a non-empty handle is supplied (defense-in-depth for
// target identity, not for storage safety).
function sessionDirPath(platform, handle, userData) {
  if (handle) validateSessionHandle(handle, `${platform}.handle`);
  return sharedSessionDirPath(platform, userData);
}

function sessionStoragePath(platform, handle, userData) {
  return path.join(sessionDirPath(platform, handle, userData), 'storage.json');
}

// Pure query — does NOT touch sessionDirPath's handle-blind resolution above.
// Lets a destructive caller (clearSession in each platform's *-browser.js)
// ask "is the directory I'm about to delete the one shared session every
// artist on this platform depends on?" without changing how paths resolve.
// Compares by resolved absolute path so trailing separators / relative
// segments can't produce a false negative.
function isSharedSessionDir(platform, dirPath, userData) {
  if (!dirPath) return false;
  let shared;
  try {
    shared = sharedSessionDirPath(platform, userData);
  } catch (_) {
    return false;
  }
  return path.resolve(String(dirPath)) === path.resolve(shared);
}

function _listDir(parent) {
  try {
    return fs.readdirSync(parent, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name);
  } catch (_) {
    return [];
  }
}

function _statSafe(p) {
  try { return fs.statSync(p); } catch (_) { return null; }
}

/**
 * Enumerate the shared platform session (one entry per supported platform).
 *
 * @param {string} userData
 * @returns {Array<{platform:string, lastSavedAt:string|null, sizeBytes:number, hasStorage:boolean}>}
 */
function listAllSessions(userData) {
  if (!userData) return [];
  const out = [];
  for (const platform of Object.keys(PLATFORM_DIRS)) {
    const storage = sharedSessionStoragePath(platform, userData);
    const stat = _statSafe(storage);
    out.push({
      platform,
      lastSavedAt: stat ? new Date(stat.mtimeMs).toISOString() : null,
      sizeBytes: stat ? Number(stat.size || 0) : 0,
      hasStorage: !!stat,
    });
  }
  return out;
}

/**
 * Legacy per-handle inventory. Used only by the migration pass to find the
 * newest viable `storage.json` for each platform. Never surfaced in UI under
 * the new model.
 */
function listLegacyHandleSessions(userData) {
  if (!userData) return [];
  const out = [];
  for (const [platform, dirName] of Object.entries(PLATFORM_DIRS)) {
    const parent = path.join(userData, dirName);
    for (const handle of _listDir(parent)) {
      if (handle === SHARED_SENTINEL) continue;
      const storage = path.join(parent, handle, 'storage.json');
      const stat = _statSafe(storage);
      if (!stat) continue;
      out.push({
        platform,
        handle,
        storagePath: storage,
        lastSavedAt: new Date(stat.mtimeMs).toISOString(),
        mtimeMs: stat.mtimeMs,
        sizeBytes: Number(stat.size || 0),
      });
    }
  }
  return out;
}

/**
 * Classify a candidate legacy storage.json.
 *
 * "Valid" means the file can be parsed as JSON AND contains a non-empty
 * `cookies` array — anything else (zero-byte, malformed, object without
 * cookies, empty cookie array) would promote a session that is guaranteed
 * to fail reauth and silently block scrapes.
 *
 * Returns a small reason string so tests + logs can distinguish corruption
 * shapes without parsing again.
 */
function _classifyLegacyCandidate(filePath) {
  let raw;
  try { raw = fs.readFileSync(filePath, 'utf8'); }
  catch (err) { return { valid: false, reason: `read-failed:${err.code || err.message}` }; }
  if (!raw || !raw.trim()) return { valid: false, reason: 'empty' };
  let parsed;
  try { parsed = JSON.parse(raw); }
  catch (_) { return { valid: false, reason: 'malformed-json' }; }
  if (!parsed || typeof parsed !== 'object') return { valid: false, reason: 'not-object' };
  const cookies = parsed.cookies;
  if (!Array.isArray(cookies)) return { valid: false, reason: 'cookies-missing' };
  if (cookies.length === 0) return { valid: false, reason: 'cookies-empty' };
  return { valid: true, reason: 'ok' };
}

/**
 * One-shot migration: for each supported platform, if the shared session file
 * is missing, find the NEWEST *valid* legacy per-handle `storage.json` and
 * promote it into the shared slot. A candidate is valid iff it parses as JSON
 * and has a non-empty `cookies` array — so we fall through newest-first past
 * corrupt / truncated / cookie-empty files from crashes during logout flows.
 *
 * If no valid candidate exists, no promotion happens; the caller surfaces a
 * reconnect message. Legacy dirs are never deleted. Safe to repeat on every
 * boot — a present shared file short-circuits to `skipped-exists`.
 *
 * Returns a per-platform summary so tests + boot logs can confirm what moved
 * (or why nothing did).
 */
function migrateLegacyToShared(userData) {
  const summary = {};
  if (!userData) return summary;
  const legacy = listLegacyHandleSessions(userData);
  const byPlatform = {};
  for (const entry of legacy) {
    if (!byPlatform[entry.platform]) byPlatform[entry.platform] = [];
    byPlatform[entry.platform].push(entry);
  }
  for (const list of Object.values(byPlatform)) {
    list.sort((a, b) => b.mtimeMs - a.mtimeMs);
  }

  for (const platform of Object.keys(PLATFORM_DIRS)) {
    const sharedPath = sharedSessionStoragePath(platform, userData);
    if (fs.existsSync(sharedPath)) {
      summary[platform] = { action: 'skipped-exists', promotedFrom: null };
      continue;
    }
    const candidates = byPlatform[platform] || [];
    if (candidates.length === 0) {
      summary[platform] = { action: 'no-legacy', promotedFrom: null };
      continue;
    }
    // Walk newest → oldest; promote the first candidate that classifies as valid.
    const skipped = [];
    let chosen = null;
    for (const candidate of candidates) {
      const verdict = _classifyLegacyCandidate(candidate.storagePath);
      if (verdict.valid) { chosen = candidate; break; }
      skipped.push({ handle: candidate.handle, reason: verdict.reason });
      // Record corrupt/unreadable session storage so the Health screen can
      // surface it — the user will be prompted to re-login without knowing why.
      // Only record for shapes that indicate data corruption (not empty cookies
      // which are a normal logout artifact).
      if (verdict.reason === 'malformed-json' || verdict.reason === 'not-object') {
        try {
          const { recordHealthEvent } = require('./v2/write-models/health-events');
          recordHealthEvent({
            source: 'sessions',
            errorCode: 'E_SESSION_STORAGE_CORRUPT',
            platformKey: platform,
            message: 'Session storage file is corrupt; user will need to re-login.',
            detail: { platform, handle: candidate.handle, reason: verdict.reason },
          });
        } catch (_) { /* recording failure must not mask the original error */ }
      }
    }
    if (!chosen) {
      summary[platform] = { action: 'no-valid-legacy', promotedFrom: null, skipped };
      continue;
    }
    try {
      fs.mkdirSync(path.dirname(sharedPath), { recursive: true });
      fs.copyFileSync(chosen.storagePath, sharedPath);
      // Session cookies: owner-only, matching saveStorageAtomic.
      try { fs.chmodSync(sharedPath, 0o600); } catch (_) { /* best-effort */ }
      summary[platform] = { action: 'promoted', promotedFrom: chosen.handle, skipped };
    } catch (e) {
      summary[platform] = { action: 'error', promotedFrom: chosen.handle, skipped, error: e.message };
      // Record storage-save failure so the Health screen can surface it.
      // Lazy require: avoids import cycles and is safe if DB is not yet ready
      // (getDbSafe() returns null → recordHealthEvent returns null, no throw).
      try {
        const { recordHealthEvent } = require('./v2/write-models/health-events');
        recordHealthEvent({
          source: 'sessions',
          errorCode: 'E_STORAGE_SAVE_FAILED',
          platformKey: platform,
          message: 'Session storage file could not be written during legacy session migration.',
          detail: { platform, promotedFrom: chosen.handle, error: e.message },
        });
      } catch (_) { /* recording failure must not mask the original error */ }
    }
  }
  return summary;
}

module.exports = {
  listAllSessions,
  listLegacyHandleSessions,
  migrateLegacyToShared,
  PLATFORM_DIRS,
  SHARED_SENTINEL,
  isSharedSessionDir,
  sessionDirPath,
  sessionStoragePath,
  sharedSessionDirPath,
  sharedSessionStoragePath,
  platformRoot,
};
