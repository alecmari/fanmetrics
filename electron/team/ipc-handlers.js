'use strict';

const {
  validateTeamPairBegin,
  validateTeamSasConfirm,
  validateTeamMemberRevoke,
  validateTeamJoinApprove,
  validateTeamSyncOpts,
  validateTeamCoordOpts,
  validateTeamSignIn,
} = require('../shared/validate');
const { codeOf, safeMessage } = require('./error-codes');

function _errorResponse(err) {
  const message = safeMessage(err);
  return {
    error: codeOf(err),
    ...(message ? { message } : {}),
  };
}

// Admin-only guard for the fleet/diagnostics channels (B5). This is the
// SERVER-SIDE half of the gate described in electron/v2/read-models/
// _org-role.js's header — resolveLocalRole() is advisory for UI nav, but every
// handler below re-checks it against the DB itself before doing any work, so a
// patched/compromised renderer cannot self-grant admin by simply calling the
// channel. Returns null when the caller IS admin (proceed); returns the
// { error: 'forbidden' } DTO to return immediately otherwise.
function _requireAdminOrForbidden(getDbSafe) {
  let resolveLocalRole;
  try {
    ({ resolveLocalRole } = require('../v2/read-models/_org-role'));
  } catch (_) {
    return null; // module unavailable (shouldn't happen) — fail open to admin, matches the single-user rule
  }
  const db = getDbSafe();
  const role = resolveLocalRole(db);
  if (role !== 'admin') return { error: 'forbidden' };
  return null;
}

function registerTeamHandlers({ ipcMain, CHANNELS, validateSender, teamController, BrowserWindow, app = null, getDbSafe = null }) {
  if (!ipcMain || !CHANNELS || !CHANNELS.TEAM || !teamController) {
    throw new Error('registerTeamHandlers requires ipcMain, CHANNELS.TEAM, and teamController');
  }
  const C = CHANNELS.TEAM;
  const _getDbSafe = getDbSafe || (() => require('../v2/db/helpers/db-safe').getDbSafe());

  if (typeof teamController.onEvent === 'function' && BrowserWindow && typeof BrowserWindow.getAllWindows === 'function') {
    teamController.onEvent((evt) => {
      for (const win of BrowserWindow.getAllWindows()) {
        if (!win || (typeof win.isDestroyed === 'function' && win.isDestroyed())) continue;
        if (win.webContents && typeof win.webContents.send === 'function') {
          win.webContents.send(C.EVENT, evt);
        }
      }
    });
  }

  ipcMain.handle(CHANNELS.TEAM.STATUS, (event) => {
    validateSender(event);
    return teamController.getStatus();
  });

  ipcMain.handle(CHANNELS.TEAM.ENABLE, async (event) => {
    validateSender(event);
    try { return { ok: true, status: await teamController.enable() }; }
    catch (err) { return _errorResponse(err); }
  });

  ipcMain.handle(CHANNELS.TEAM.DISABLE, async (event) => {
    validateSender(event);
    try { return { ok: true, status: await teamController.disable() }; }
    catch (err) { return _errorResponse(err); }
  });

  ipcMain.handle(CHANNELS.TEAM.SIGN_IN, async (event, raw) => {
    validateSender(event);
    const clean = validateTeamSignIn(raw);
    try { return { ok: true, status: await teamController.signIn(clean) }; }
    catch (err) { return _errorResponse(err); }
  });

  ipcMain.handle(CHANNELS.TEAM.SIGN_OUT, async (event) => {
    validateSender(event);
    try { return { ok: true, status: await teamController.signOut() }; }
    catch (err) { return _errorResponse(err); }
  });

  ipcMain.handle(CHANNELS.TEAM.PAIR_BEGIN, async (event, raw) => {
    validateSender(event);
    const clean = validateTeamPairBegin(raw);
    try { return { ok: true, ...(await teamController.pairBegin(clean)) }; }
    catch (err) { return _errorResponse(err); }
  });

  // PAIR_COMPLETE handler removed 2026-08-31 (IPC reaping) — channel had zero renderer callers.

  ipcMain.handle(CHANNELS.TEAM.PAIR_SAS_CONFIRM, async (event, raw) => {
    validateSender(event);
    const clean = validateTeamSasConfirm(raw);
    try { return { ok: true, status: await teamController.confirmSas(clean) }; }
    catch (err) { return _errorResponse(err); }
  });

  ipcMain.handle(CHANNELS.TEAM.INVITE_CREATE, async (event) => {
    validateSender(event);
    try { return { ok: true, result: await teamController.createInvite() }; }
    catch (err) { return _errorResponse(err); }
  });

  ipcMain.handle(CHANNELS.TEAM.JOIN_REQUESTS, async (event) => {
    validateSender(event);
    try { return { ok: true, result: await teamController.listJoinRequests() }; }
    catch (err) { return _errorResponse(err); }
  });

  ipcMain.handle(CHANNELS.TEAM.JOIN_APPROVE, async (event, raw) => {
    validateSender(event);
    const clean = validateTeamJoinApprove(raw);
    try { return { ok: true, ...(await teamController.approveJoin(clean)) }; }
    catch (err) { return _errorResponse(err); }
  });

  ipcMain.handle(CHANNELS.TEAM.JOIN_POLL, async (event) => {
    validateSender(event);
    try { return { ok: true, result: await teamController.pollJoin() }; }
    catch (err) { return _errorResponse(err); }
  });

  ipcMain.handle(CHANNELS.TEAM.UNPAIR, async (event) => {
    validateSender(event);
    try { await teamController.unpair(); return { ok: true }; }
    catch (err) { return _errorResponse(err); }
  });

  ipcMain.handle(CHANNELS.TEAM.MEMBERS_LIST, async (event) => {
    validateSender(event);
    return { members: await teamController.listMembers() };
  });

  ipcMain.handle(CHANNELS.TEAM.MEMBER_REVOKE, async (event, raw) => {
    validateSender(event);
    const clean = validateTeamMemberRevoke(raw);
    try { return { ok: true, ...(await teamController.revokeMember(clean.deviceId)) }; }
    catch (err) { return _errorResponse(err); }
  });

  ipcMain.handle(CHANNELS.TEAM.SYNC_NOW, async (event, opts) => {
    validateSender(event);
    const clean = validateTeamSyncOpts(opts);
    try { return { ok: true, result: await teamController.syncNow(clean) }; }
    catch (err) {
      if (err && err.code === 'E_SYNC_LEGACY_PROTOCOL') {
        return { error: err.code, message: err.message };
      }
      return _errorResponse(err);
    }
  });

  ipcMain.handle(CHANNELS.TEAM.COORD_LOAD, async (event, opts) => {
    validateSender(event);
    let clean;
    try { clean = validateTeamCoordOpts(opts); }
    catch (err) { return _errorResponse(err); }
    return teamController.loadFreshness(clean);
  });

  ipcMain.handle(CHANNELS.TEAM.HEALTH_GET, async (event) => {
    validateSender(event);
    return teamController.loadHealth();
  });

  // --- Admin/diagnostics (READ-ONLY v1) -----------------------------------
  // Every handler below: validateSender → admin-role gate → read-only work.
  // See electron/ipc-contract.js TEAM.ADMIN_FLEET/DIAG_* doc-comments for the
  // READ-ONLY v1 law this surface must never violate.

  ipcMain.handle(CHANNELS.TEAM.ADMIN_FLEET, async (event) => {
    validateSender(event);
    const forbidden = _requireAdminOrForbidden(_getDbSafe);
    if (forbidden) return forbidden;
    try {
      const { loadFleetHealth } = require('../v2/read-models/fleet-health-read-model');
      const meshHealth = await teamController.loadHealth();
      const db = _getDbSafe();
      const { devices } = loadFleetHealth({ db, meshHealth });
      return { ok: true, devices };
    } catch (err) {
      return _errorResponse(err);
    }
  });

  ipcMain.handle(CHANNELS.TEAM.DIAG_LOCAL, async (event) => {
    validateSender(event);
    const forbidden = _requireAdminOrForbidden(_getDbSafe);
    if (forbidden) return forbidden;
    try {
      const { buildDiagBundle } = require('./diag-bundle');
      const db = _getDbSafe();
      const appVersion = app && typeof app.getVersion === 'function' ? app.getVersion() : null;
      const bundle = buildDiagBundle(db, { appVersion });
      return { ok: true, bundle };
    } catch (err) {
      return _errorResponse(err);
    }
  });

  // TODO(owner): DIAG_REQUEST/DIAG_LIST/DIAG_GET need a peer-to-peer request/
  // deliver round-trip. There is no relay transport in this build AT ALL: the
  // snapshot/delta blob path this note used to point at (electron/team/
  // snapshot-sync.js over electron/mesh/relay-supabase.js) was deleted by FU-SY-4
  // with the rest of the legacy device-mesh engine, and its replacement v2 client
  // has not landed. The reasoning stands and only got simpler — a remote diag
  // round-trip was always a real transport change rather than a reuse of an
  // existing mechanism, and now there is nothing to reuse. Local-only halves
  // (ADMIN_FLEET, DIAG_LOCAL) ship; these three return 'relay-transport-pending'
  // and must keep saying so until a real transport exists to carry them.
  ipcMain.handle(CHANNELS.TEAM.DIAG_REQUEST, async (event) => {
    validateSender(event);
    const forbidden = _requireAdminOrForbidden(_getDbSafe);
    if (forbidden) return forbidden;
    return { error: 'relay-transport-pending' };
  });

  ipcMain.handle(CHANNELS.TEAM.DIAG_LIST, async (event) => {
    validateSender(event);
    const forbidden = _requireAdminOrForbidden(_getDbSafe);
    if (forbidden) return forbidden;
    return { error: 'relay-transport-pending' };
  });

  ipcMain.handle(CHANNELS.TEAM.DIAG_GET, async (event) => {
    validateSender(event);
    const forbidden = _requireAdminOrForbidden(_getDbSafe);
    if (forbidden) return forbidden;
    return { error: 'relay-transport-pending' };
  });
}

// _requireAdminOrForbidden is exported (unchanged — see its own doc-comment
// above) so other IPC handler modules gating admin-only channels — e.g. S8
// D2's ORG.IDENTITY_SET / ORG.AVATAR_PICK in electron/ipc-handlers.js — reuse
// the SAME server-side check rather than re-deriving it. Reusing this exact
// function (not a copy) is what "never weaken" means in practice: there is
// only ever one implementation of the admin gate to audit or regress.
module.exports = { registerTeamHandlers, _requireAdminOrForbidden };
