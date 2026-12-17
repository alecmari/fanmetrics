'use strict';

// electron/ipc/digest-handlers.js — the Friday digest's IPC (1.7 U11a; plan
// §1.4). Per-domain module (pattern: electron/connections/ipc-handlers.js), so
// the 8,000-line electron/ipc-handlers.js stays untouched apart from the one
// register call U0b adds.
//
//   digest:load          ({ digestId? } | { pending: true }) → DigestVM (frozen, as sent) | { ok:false, error, code }
//                        { pending: true } claims the digest a banner click
//                        opened (once; E_NONE when there is none or it is older
//                        than PENDING_TTL_MS). Today calls it on mount so the
//                        sheet opens even if the digest:open push landed before
//                        anything subscribed (critic C1-F2). Loading the
//                        pending id by digestId also consumes it.
//   digest:list          ()                        → [{ digestId, sentAt, quiet, count, windowLabel, lines[] }] newest first
//                        | { ok:false, error, code:'E_SENDER' } for a refused
//                        frame (the standard shape every channel answers)
//   digest:mark-seen     ({ digestId, lineIndex }) → { ok } (local UI state; never data)
//   digest:settings      ()                        → { enabled, day, time }
//   digest:settings-set  ({ enabled, day, time })  → { ok, enabled, day, time } | { ok:false, error, code }
//   digest:open          main → renderer push { digestId }. The notification
//                        click routes plain 'today' through the menu bar's
//                        open-artist-at push, then sends this right after it
//                        (sendDigestOpen) so the id never enters state.route.
//                        The click also records the id as PENDING (main
//                        memory, not disk) until a renderer claims it, so a
//                        push with no subscriber yet is never lost.
//
// Every handler: validateSender, validate args, never throw across IPC.
// Nothing here reads data live: load/list read the frozen store only, so a
// past digest is byte-identical whatever the data says now. Shown on every
// Mac (reader included): read-only.

const { loadDigest, listDigests, markSeen, digestStorePath, DIGEST_ID_RE } = require('../menubar/digest-store');
const { digestSettingsOf, DIGEST_TIME_RE } = require('../menubar/digest-timer');

const { CHANNELS: CONTRACT } = require('../ipc-contract');

function _fail(error, code) { return { ok: false, error, code }; }

// The digest a banner click opened, waiting for the renderer to claim it.
// Main-process memory only (a relaunch forgets it, as a click should).
const PENDING_TTL_MS = 10 * 60 * 1000;
let _pending = null;
function setPendingDigest(digestId, nowMs = Date.now()) {
  if (typeof digestId !== 'string' || !DIGEST_ID_RE.test(digestId)) return false;
  _pending = { digestId, at: nowMs };
  return true;
}
function claimPendingDigest(nowMs = Date.now()) {
  const p = _pending;
  _pending = null;
  return p && nowMs - p.at <= PENDING_TTL_MS ? p.digestId : null;
}
function _peekPending() { return _pending ? _pending.digestId : null; }

function _guard(validateSender, event) {
  try { validateSender(event); return null; } catch (_) { return _fail('This window cannot read the digest.', 'E_SENDER'); }
}

/**
 * registerDigestHandlers({ ipcMain, CHANNELS?, validateSender, deps? })
 * deps (all optional): { storePath | userDataDir, loadSettings, savePartialSettings }.
 * Without them: userData from electron's app, the settings store.
 */
function registerDigestHandlers(ctx) {
  const { ipcMain, validateSender } = ctx;
  const CHANNELS = ctx.CHANNELS || CONTRACT;
  const deps = { ...(ctx.deps || {}), ...ctx };
  let _path = deps.storePath || (deps.userDataDir ? digestStorePath(deps.userDataDir) : null);
  const storePath = () => {
    if (!_path) _path = digestStorePath(require('electron').app.getPath('userData'));
    return _path;
  };
  const loadSettings = deps.loadSettings || (() => require('../store/settings-store').loadSettings());
  const nowMs = typeof deps.nowMs === 'function' ? deps.nowMs : () => Date.now();
  const savePartialSettings = deps.savePartialSettings || ((p) => require('../store/settings-store').savePartialSettings(p));

  ipcMain.handle(CHANNELS.DIGEST.LOAD, (event, args) => {
    const bad = _guard(validateSender, event);
    if (bad) return bad;
    if (args && args.pending === true) {
      const pid = claimPendingDigest(nowMs());
      if (!pid) return _fail('No digest is waiting to open.', 'E_NONE');
      try { return loadDigest(storePath(), pid); } catch (_) { return _fail('The digest could not be read.', 'E_READ'); }
    }
    const id = args && args.digestId != null ? args.digestId : null;
    if (id != null && (typeof id !== 'string' || !DIGEST_ID_RE.test(id))) return _fail('Unknown digest.', 'E_INVALID');
    if (id != null && id === _peekPending()) claimPendingDigest(nowMs());
    try { return loadDigest(storePath(), id); } catch (_) { return _fail('The digest could not be read.', 'E_READ'); }
  });

  ipcMain.handle(CHANNELS.DIGEST.LIST, (event) => {
    // A refused frame gets the standard { ok:false, code:'E_SENDER' } like
    // every channel (U0b rule); callers check Array.isArray (critic C5).
    const bad = _guard(validateSender, event);
    if (bad) return bad;
    try { return listDigests(storePath()); } catch (_) { return []; }
  });

  ipcMain.handle(CHANNELS.DIGEST.MARK_SEEN, (event, args) => {
    const bad = _guard(validateSender, event);
    if (bad) return bad;
    const id = args && args.digestId;
    const idx = args && args.lineIndex;
    if (typeof id !== 'string' || !DIGEST_ID_RE.test(id) || !Number.isInteger(idx) || idx < 0 || idx > 99) {
      return _fail('No such line.', 'E_INVALID');
    }
    try { return markSeen(storePath(), id, idx); } catch (_) { return _fail('The seen mark was not saved.', 'E_WRITE'); }
  });

  ipcMain.handle(CHANNELS.DIGEST.SETTINGS, (event) => {
    const bad = _guard(validateSender, event);
    if (bad) return bad;
    try { return digestSettingsOf(loadSettings() || {}); } catch (_) { return digestSettingsOf({}); }
  });

  ipcMain.handle(CHANNELS.DIGEST.SETTINGS_SET, async (event, args) => {
    const bad = _guard(validateSender, event);
    if (bad) return bad;
    const a = args && typeof args === 'object' ? args : {};
    const patch = {};
    if (a.enabled !== undefined) {
      if (typeof a.enabled !== 'boolean') return _fail('enabled must be true or false.', 'E_INVALID');
      patch.digestEnabled = a.enabled;
    }
    if (a.day !== undefined) {
      if (!Number.isInteger(a.day) || a.day < 0 || a.day > 6) return _fail('Pick a day of the week.', 'E_INVALID');
      patch.digestDay = a.day;
    }
    if (a.time !== undefined) {
      if (typeof a.time !== 'string' || !DIGEST_TIME_RE.test(a.time)) return _fail('Pick a time like 09:00.', 'E_INVALID');
      patch.digestTime = a.time;
    }
    if (!Object.keys(patch).length) return _fail('Nothing to change.', 'E_INVALID');
    try {
      const r = await savePartialSettings(patch);
      if (!r || r.success !== true) return _fail((r && r.message) || 'Settings were not saved.', r && r.blocked ? 'E_BLOCKED' : 'E_WRITE');
      return { ok: true, ...digestSettingsOf(loadSettings() || {}) };
    } catch (e) {
      return _fail('Settings were not saved.', (e && e.code) || 'E_WRITE');
    }
  });

  return { storePath };
}

/** sendDigestOpen(webContents, digestId) — the main → renderer push (CHANNELS.DIGEST.OPEN). */
function sendDigestOpen(wc, digestId) {
  if (!wc || typeof wc.send !== 'function' || typeof digestId !== 'string' || !DIGEST_ID_RE.test(digestId)) return false;
  try { wc.send(CONTRACT.DIGEST.OPEN, { digestId }); return true; } catch (_) { return false; }
}

module.exports = { registerDigestHandlers, sendDigestOpen, setPendingDigest, claimPendingDigest, DIGEST_PENDING_TTL_MS: PENDING_TTL_MS };
