'use strict';

// ---------------------------------------------------------------------------
// sync-identity.js — the ONE derivation of "who is this device, to the sync
// engine", lifted out of electron/ipc-handlers.js so it has exactly one
// implementation.
//
// ---------------------------------------------------------------------------
// WHY THIS FILE EXISTS (OS-P5 review F2)
// ---------------------------------------------------------------------------
//
// `makeSyncDriver` takes FOUR identity-shaped values, and two of them are
// routinely confused because they are equal on most machines:
//
//   deviceId             THIS DEVICE'S MESH IDENTITY (electron/store/
//                        device-key-store.js). It is what the §D designation is
//                        compared against — `resolveDeviceRole` reads
//                        `deviceId === adminWriterDeviceId` and NOTHING else,
//                        so this value alone decides admin-writer vs pull-only.
//   installId            THE §D DEVICE CONTEXT the cloud RPC sets as
//                        `app.install_id`, and the value `public.devices`
//                        stores. Defaults to `deviceId`, but an owner may pin a
//                        DIFFERENT one in settings (`syncInstallId`).
//   adminWriterDeviceId  The §D designation, from `syncAdminWriterDeviceId`. It
//                        names a DEVICE, so it is compared against `deviceId`.
//   orgId                From the stored cloud session.
//
// When `syncInstallId` is pinned to something other than the mesh device id,
// the two diverge — and a caller that assumes `deviceId === installId` computes
// a DIFFERENT ROLE than the app does. The two-instance rehearsal harness made
// exactly that assumption and granted itself admin-writer where the running app
// resolves pull-only, which would have made the whole proof describe semantics
// the product does not have.
//
// A rehearsal may only be trusted if it runs the app's derivation, not a
// lookalike. So the derivation lives here, and both callers call it.
//
// PURE. No filesystem, no Electron, no store, no clock. The IMPURE half — where
// the settings, the session and the mesh identity come FROM — stays in
// `ipc-handlers.js#_resolveSyncIdentity`, which gathers those three inputs and
// hands them straight here. This file is behaviour-preserving to the byte: it
// is the same expressions, moved.
// ---------------------------------------------------------------------------

function _nonEmptyString(value) {
  return typeof value === 'string' && value !== '';
}

/**
 * Derive the sync engine's identity wiring from the three sources the app
 * reads. Every field is read EXACTLY ONCE (snapshot-once, the discipline every
 * module in this directory documents).
 *
 * @param {object} input
 * @param {object} [input.settings] the app's settings object
 * @param {object} [input.session]  the stored cloud session ({orgId})
 * @param {object} [input.identity] the mesh device identity ({deviceId})
 * @returns {{settings:object, orgId:string|null, deviceId:string|null,
 *            installId:string|null, adminWriterDeviceId:string|null}}
 */
function resolveSyncWiring(input = {}) {
  const source = input !== null && typeof input === 'object' ? input : {};
  const settings = source.settings !== null && typeof source.settings === 'object' ? source.settings : {};
  const session = source.session;
  const identity = source.identity;

  const deviceId = (identity && _nonEmptyString(identity.deviceId) && identity.deviceId) || null;
  const syncInstallId = settings.syncInstallId;
  const syncAdminWriterDeviceId = settings.syncAdminWriterDeviceId;

  return {
    settings,
    orgId: (session && _nonEmptyString(session.orgId) && session.orgId) || null,
    deviceId,
    // The §D device context `push_ingest_batch` sets as its first act. It is
    // the same device this app already identifies itself as, unless the owner
    // has pinned a distinct install id in settings.
    installId: (_nonEmptyString(syncInstallId) && syncInstallId) || deviceId,
    // The §D designation. ABSENT PROMOTES NOBODY — `resolveDeviceRole` reads an
    // unset designation as pull-only, which is the fail-closed answer.
    adminWriterDeviceId: (_nonEmptyString(syncAdminWriterDeviceId) && syncAdminWriterDeviceId) || null,
  };
}

module.exports = { resolveSyncWiring };
