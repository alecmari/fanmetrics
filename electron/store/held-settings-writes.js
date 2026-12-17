'use strict';

// held-settings-writes.js — the owner-approved settings.json changes of the
// 2026-09-27 held-writes batch (optimize-16), applied ONCE per settings file.
// MORNING-DECISIONS §6 (D17), §8 (D16), §11 (D20).
//
//   D16  scrapingPreferExact false → true ("keep exact counts over rounded
//        ones"). Only an explicit false flips; an absent key already means on.
//   D17  captureSessionScopes["<Elias>:apple"] = 'artist' — Elias's Apple Music for
//        Artists capture gets his own login scope (one sign-in at his next Apple
//        capture). Only added when absent; an owner-set value is never changed.
//   D20  autoScrapePerArtist["<Debug Artist>"] removed — a leftover key for an
//        artist that is not an active account. Only removed when the value is
//        false (off) and the id is not an active account in accounts.json, so
//        the schedule cannot change.
//   NOT: workspaceTimezone. D13's Central day basis is a READ-CODE default; the
//        setting is never written (main.js schedules with it).
//
// ONE-SHOT: the marker key `heldSettingsWrites20260927` records { appliedAt,
// changes: [{ decision, path, old, new }] } in the SAME atomic write. With the
// marker present nothing runs again, so the owner can later flip any of these
// back in Settings and it stays flipped. A fresh install (no settings.json) is
// left fileless and marked nothing.
//
// SAFE PATH: the write goes through savePartialSettings() — LOCK_SETTINGS,
// atomicWriteSync, _revision bump — with expectedRevision set to the revision
// the plan was computed from, so a concurrent settings save makes this attempt
// fail (STALE_REVISION) and it simply retries on the next boot.
//
// UNDO: reverseHeldSettingsWrites() restores each recorded `old` value (absent
// → key removed) and clears the marker.

const fs = require('fs');

const MARKER = 'heldSettingsWrites20260927';
const ELIAS_ID = 'a622d8bb-ad69-45db-a80e-7bb7b7547ce7';
const DEBUG_ARTIST_ID = '8cf131e0-5cf4-49bc-ade3-3155e6c0b7ad';

function _obj(v) {
  return v && typeof v === 'object' && !Array.isArray(v) ? v : null;
}

/**
 * planHeldSettingsWrites(settings, activeAccountIds) → { patch, changes }.
 * Pure. `activeAccountIds` is a Set of live (non-archived) account ids.
 */
function planHeldSettingsWrites(settings, activeAccountIds) {
  const s = _obj(settings) || {};
  const active = activeAccountIds instanceof Set ? activeAccountIds : new Set(activeAccountIds || []);
  const patch = {};
  const changes = [];

  if (s.scrapingPreferExact === false) {
    patch.scrapingPreferExact = true;
    changes.push({ decision: 'D16', path: ['scrapingPreferExact'], old: false, new: true });
  }

  const scopes = _obj(s.captureSessionScopes);
  const appleKey = `${ELIAS_ID}:apple`;
  if (active.has(ELIAS_ID) && !(scopes && Object.prototype.hasOwnProperty.call(scopes, appleKey))) {
    patch.captureSessionScopes = { ...(scopes || {}), [appleKey]: 'artist' };
    changes.push({ decision: 'D17', path: ['captureSessionScopes', appleKey], old: undefined, new: 'artist' });
  }

  const per = _obj(s.autoScrapePerArtist);
  if (per && Object.prototype.hasOwnProperty.call(per, DEBUG_ARTIST_ID)
      && per[DEBUG_ARTIST_ID] === false && !active.has(DEBUG_ARTIST_ID)) {
    const next = { ...per };
    delete next[DEBUG_ARTIST_ID];
    patch.autoScrapePerArtist = next;
    changes.push({ decision: 'D20', path: ['autoScrapePerArtist', DEBUG_ARTIST_ID], old: false, new: undefined });
  }
  return { patch, changes };
}

function _activeAccountIds(accountsStore) {
  const data = accountsStore.loadAccounts();
  const list = Array.isArray(data) ? data : (data && Array.isArray(data.accounts) ? data.accounts : []);
  return new Set(list.filter((a) => a && a.id && !a.archived && !a.archivedAt).map((a) => a.id));
}

/**
 * applyHeldSettingsWrites({ settingsStore?, accountsStore?, settingsFile?, now? })
 * → { applied: bool, reason?, changes? }. Never throws.
 */
async function applyHeldSettingsWrites(opts = {}) {
  // A concurrent boot-time settings write (e.g. the SEC-1 secret migration)
  // makes one attempt STALE_REVISION; re-plan from the fresh file, up to 3 times.
  let last = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    last = await _applyOnce(opts);
    if (last.reason !== 'STALE_REVISION') return last;
  }
  return last;
}

async function _applyOnce(opts) {
  try {
    const settingsStore = opts.settingsStore || require('./settings-store');
    const accountsStore = opts.accountsStore || require('./accounts-store');
    const settingsFile = opts.settingsFile !== undefined ? opts.settingsFile : require('./shared/paths').settingsPath;
    if (settingsFile && !fs.existsSync(settingsFile)) return { applied: false, reason: 'fresh-install' };
    const current = settingsStore.loadSettings();
    if (current && current[MARKER]) return { applied: false, reason: 'already-applied' };
    const revision = typeof current._revision === 'number' ? current._revision : 0;
    const { patch, changes } = planHeldSettingsWrites(current, _activeAccountIds(accountsStore));
    const marker = {
      appliedAt: (opts.now || new Date()).toISOString(),
      changes: changes.map((c) => ({ ...c, old: c.old === undefined ? null : c.old, oldAbsent: c.old === undefined,
        new: c.new === undefined ? null : c.new, newAbsent: c.new === undefined })),
    };
    const res = await settingsStore.savePartialSettings({ ...patch, [MARKER]: marker }, { expectedRevision: revision });
    if (!res || !res.success) return { applied: false, reason: (res && res.blocked) ? 'blocked' : 'save-failed' };
    return { applied: true, changes: marker.changes, revision: res.revision };
  } catch (err) {
    return { applied: false, reason: (err && err.code) || 'error', error: err && err.message };
  }
}

/** reverseHeldSettingsWrites({ settingsStore? }) → { reversed: bool, reason? }. */
async function reverseHeldSettingsWrites(opts = {}) {
  const settingsStore = opts.settingsStore || require('./settings-store');
  const current = settingsStore.loadSettings();
  const marker = current && current[MARKER];
  if (!marker || !Array.isArray(marker.changes)) return { reversed: false, reason: 'not-applied' };
  const patch = {};
  for (const c of marker.changes) {
    const [top, key] = c.path;
    if (!key) { patch[top] = c.oldAbsent ? undefined : c.old; continue; }
    const obj = { ...(_obj(patch[top]) || _obj(current[top]) || {}) };
    if (c.oldAbsent) delete obj[key]; else obj[key] = c.old;
    patch[top] = obj;
  }
  patch[MARKER] = undefined; // JSON.stringify drops undefined keys
  const res = await settingsStore.savePartialSettings(patch, { expectedRevision: current._revision });
  return { reversed: Boolean(res && res.success) };
}

module.exports = {
  MARKER, ELIAS_ID, DEBUG_ARTIST_ID,
  planHeldSettingsWrites, applyHeldSettingsWrites, reverseHeldSettingsWrites,
};
