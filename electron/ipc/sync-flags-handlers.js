'use strict';

// electron/ipc/sync-flags-handlers.js — release 18 sync safety net.
//
//   sync:flags  () → see CHANNELS.SYNC.FLAGS in ipc-contract.js (READ-ONLY)
//
// Answers through deps.flags when injected, else through the attached safety
// net (v2/sync/safety-wiring flags(): the team's reduce-only switches, which of
// them are active, and the team's app versions). With nothing attached:
// { ok:false, code:'E_NOT_READY' }. Sender validated; never throws (_wrap.js).

const { makeWrap } = require('./_wrap');
const { callOrNotReady } = require('./sync-debug-handlers');

function _wired() {
  return require('../v2/sync/safety-wiring').flags();
}

function registerSyncFlagsHandlers({ ipcMain, CHANNELS, validateSender, deps = {} } = {}) {
  const { read } = makeWrap({ validateSender, label: 'sync-flags' });
  const impl = typeof deps.flags === 'function' ? deps.flags : _wired;
  ipcMain.handle(CHANNELS.SYNC.FLAGS, read((payload) => callOrNotReady(impl, payload)));
}

module.exports = { registerSyncFlagsHandlers };
