'use strict';

// electron/ipc/sync-debug-handlers.js — release 18 sync safety net.
//
//   sync:debug-snapshot  () → see CHANNELS.SYNC.DEBUG_SNAPSHOT in ipc-contract.js
//   diagnostics:send     ({ note?, upload? }) → { ok:true, fileName, bytes, uploaded, code?, message? }
//                                       | { ok:false, code, message, uploaded:false }
//                        fileName is the zip's NAME only (no path crosses the
//                        bridge); main already showed it in Finder.
//
// Every channel is wired. With no implementation injected through `deps`
// (team sharing not running on this Mac) a call answers { ok:false, code:'E_NOT_READY' }. Lane D supplies the
// implementation as makeSyncDebugImpl(opts) → { debugSnapshot, diagnosticsSend },
// which main spreads into `deps`:
//
//   registerSyncDebugHandlers({ ipcMain, CHANNELS, validateSender, deps: {
//     writeRefusal: () => _restoreRefusal(),
//     ...makeSyncDebugImpl({ getHost: () => _getEditionSyncHost(), log }),
//   } });
//
// diagnosticsSend ALWAYS writes the redacted zip to the Desktop first (no
// dialog; diagnostics-export.writeToDesktop, same leak gate as Export…). Only
// when the person ticked "also send" (payload.upload === true) does it build
// the small upload subset (never the log or settings) and call the relay RPC
// diag_bundle_put(p_org_id, p_install_id, p_body). The server refuses with an
// E_DIAG_* code unless the team allows it; a refusal still answers ok:true
// (the Desktop copy exists) with uploaded:false and the code.
//
// Every handler validates the sender and never throws across the bridge (_wrap.js).

const { makeWrap } = require('./_wrap');

const NOT_READY_MESSAGE = 'This part of sharing is not ready yet.';
function notReady() { return { ok: false, code: 'E_NOT_READY', error: NOT_READY_MESSAGE, message: NOT_READY_MESSAGE }; }

// Call an injected implementation with a plain-object payload, or answer E_NOT_READY.
function callOrNotReady(fn, payload) {
  return typeof fn === 'function' ? fn(payload && typeof payload === 'object' ? payload : {}) : notReady();
}

const path = require('path');

const DIAG_RPC = 'diag_bundle_put';
const NOTE_MAX = 500;
const CODE_RE = /^E_[A-Z0-9_]{1,60}$/;

const MESSAGES = Object.freeze({
  saved: 'Saved on your Desktop.',
  sent: 'Saved on your Desktop and sent to the team owner.',
  notSaved: 'The diagnostics file could not be saved. Nothing was sent.',
  blocked: 'Something private was found in the diagnostics, so nothing was saved or sent.',
  notSignedIn: 'Saved on your Desktop. This Mac is not signed in to a team, so it was not sent.',
  turnedOff: 'Saved on your Desktop. Sending diagnostics is turned off for this team.',
  notSent: 'Saved on your Desktop. It could not be sent to the team owner. You can share the file yourself.',
});

// The codes diag_bundle_put can answer (supabase/platform-migrations/
// 0015_sync_safety.sql; the relay reads "... refused: E_X -- ..." as code E_X):
//   E_DIAG_NOT_ALLOWED    the owner has not turned on diagnostic uploads
//   E_DIAG_NOT_PERMITTED  not an active member / not this person's own Mac
//   E_DIAG_TOO_LARGE      over the size cap
//   E_DIAG_BAD_ARGUMENT   malformed call
// plus this module's own E_DIAG_NOT_SIGNED_IN / E_DIAG_COLLECT / E_DIAG_UPLOAD /
// E_DIAG_LEAK_BLOCKED. Words for each: sync-words.js.
function messageForRefusal(code) {
  if (code === 'E_DIAG_NOT_ALLOWED') return MESSAGES.turnedOff;
  if (code === 'E_DIAG_NOT_SIGNED_IN' || code === 'E_IDENTITY_NO_SESSION') return MESSAGES.notSignedIn;
  return MESSAGES.notSent;
}

/**
 * The lane D implementation. Every opt is optional:
 *   getHost()       the edition sync host (status()); default: the safety-wiring
 *                   handle's service
 *   snapshot(deps)  sync-debug.debugSnapshot replacement (tests)
 *   diagnostics()   a diagnostics-export service (tests); default built here
 *   relay()         the edition relay ({ rpc(name, params) }); default: safety-wiring
 *   getIdentity()   async → { signedIn, orgId, installId }; default: safety-wiring
 *   log             { warn }
 */
function makeSyncDebugImpl(opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const wiring = () => { try { return require('../v2/sync/safety-wiring').current(); } catch (_) { return null; } };
  const hostStatus = typeof o.getHost === 'function'
    ? () => { const h = o.getHost(); return h && typeof h.status === 'function' ? h.status() : null; }
    : undefined; // sync-debug falls back to the safety-wiring handle
  const warn = (...a) => { try { (o.log && typeof o.log.warn === 'function' ? o.log : console).warn(...a); } catch (_) { /* no log */ } };

  function debugSnapshot() {
    const snap = typeof o.snapshot === 'function' ? o.snapshot : require('../v2/sync/sync-debug').debugSnapshot;
    return snap(hostStatus ? { status: hostStatus } : {});
  }

  function diagnostics() {
    if (typeof o.diagnostics === 'function') return o.diagnostics();
    const status = hostStatus || (() => { const h = wiring(); return h && h.service && typeof h.service.status === 'function' ? h.service.status() : null; });
    return require('../diagnostics-export').createDiagnosticsExport({ syncStatus: status });
  }

  async function upload(svc, note) {
    const u = svc.collectForUpload(note ? { note } : {});
    if (!u || u.ok !== true) {
      const code = u && u.code === 'leak-blocked' ? 'E_DIAG_LEAK_BLOCKED' : u && u.code === 'too-large' ? 'E_DIAG_TOO_LARGE' : 'E_DIAG_COLLECT';
      return { uploaded: false, code, message: code === 'E_DIAG_LEAK_BLOCKED' ? MESSAGES.blocked : MESSAGES.notSent };
    }
    const h = wiring();
    const relay = typeof o.relay === 'function' ? o.relay() : (h && h.relay) || null;
    const getIdentity = typeof o.getIdentity === 'function' ? o.getIdentity : (h && h.getIdentity) || null;
    let ident = null;
    try { ident = getIdentity ? await getIdentity() : null; } catch (_) { ident = null; }
    if (!relay || typeof relay.rpc !== 'function' || !ident || ident.signedIn === false || !ident.orgId || !ident.installId) {
      return { uploaded: false, code: 'E_DIAG_NOT_SIGNED_IN', message: MESSAGES.notSignedIn };
    }
    try {
      await relay.rpc(DIAG_RPC, { p_org_id: ident.orgId, p_install_id: ident.installId, p_body: u.body });
      return { uploaded: true, uploadBytes: u.bytes, message: MESSAGES.sent };
    } catch (err) {
      const code = err && typeof err.code === 'string' && CODE_RE.test(err.code) ? err.code : 'E_DIAG_UPLOAD';
      warn('[diagnostics] upload refused:', code);
      return { uploaded: false, code, message: messageForRefusal(code) };
    }
  }

  async function diagnosticsSend(payload) {
    const wantUpload = !!(payload && payload.upload === true);
    // The person's own words for the team owner (upload only; the leak gate
    // checks the whole body, note included).
    const note = payload && typeof payload.note === 'string' ? payload.note.trim().slice(0, NOTE_MAX) : '';
    let svc;
    try { svc = diagnostics(); } catch (_) { return { ok: false, uploaded: false, code: 'collect-failed', message: MESSAGES.notSaved }; }
    const w = await svc.writeToDesktop();
    if (!w || w.ok !== true) {
      const code = (w && w.code) || 'write-failed';
      return { ok: false, uploaded: false, code, message: code === 'leak-blocked' ? MESSAGES.blocked : MESSAGES.notSaved };
    }
    // No path crosses the bridge: the file NAME only (main revealed it in Finder).
    const base = { ok: true, fileName: typeof w.path === 'string' ? path.basename(w.path) : null, bytes: w.bytes };
    if (!wantUpload) return { ...base, uploaded: false, message: MESSAGES.saved };
    return { ...base, ...(await upload(svc, note)) };
  }

  return { debugSnapshot, diagnosticsSend };
}

function registerSyncDebugHandlers({ ipcMain, CHANNELS, validateSender, deps = {} } = {}) {
  const { read, write } = makeWrap({ validateSender, label: 'sync-debug', writeRefusal: deps.writeRefusal || null });
  ipcMain.handle(CHANNELS.SYNC.DEBUG_SNAPSHOT, read((payload) => callOrNotReady(deps.debugSnapshot, payload)));
  // Sending is not a database write, but it leaves this Mac: write() so a
  // restore in progress refuses it like any other outward action.
  ipcMain.handle(CHANNELS.DIAGNOSTICS.SEND, write((payload) => callOrNotReady(deps.diagnosticsSend, payload)));
}

module.exports = { registerSyncDebugHandlers, makeSyncDebugImpl, notReady, callOrNotReady, NOT_READY_MESSAGE, DIAG_RPC, MESSAGES };
