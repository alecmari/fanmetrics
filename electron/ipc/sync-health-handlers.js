'use strict';

// electron/ipc/sync-health-handlers.js — release 18 sync safety net.
//
//   sync:crosscheck  ({ force? }) → see CHANNELS.SYNC.CROSSCHECK in ipc-contract.js (READ-ONLY)
//
// Answers through deps.crosscheck when injected, else through the attached
// safety net (v2/sync/safety-wiring crosscheck(): the cached daily cross-check,
// { force:true } runs it now). With nothing attached: { ok:false, code:'E_NOT_READY' }.
// Sender validated; never throws (_wrap.js).

const { makeWrap } = require('./_wrap');
const { callOrNotReady } = require('./sync-debug-handlers');

function _wired(payload) {
  return require('../v2/sync/safety-wiring').crosscheck(payload);
}

function registerSyncHealthHandlers({ ipcMain, CHANNELS, validateSender, deps = {} } = {}) {
  const { read } = makeWrap({ validateSender, label: 'sync-health' });
  const impl = typeof deps.crosscheck === 'function' ? deps.crosscheck : _wired;
  ipcMain.handle(CHANNELS.SYNC.CROSSCHECK, read((payload) => callOrNotReady(impl, payload)));
}

module.exports = { registerSyncHealthHandlers };
