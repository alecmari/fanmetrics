'use strict';

// electron/ipc/sync-restore-handlers.js — release 18 sync safety net.
//
//   sync:shrink-accept   ({ partition })              reader: take the team's smaller update (E_EDITION_SHRINK)
//   sync:shrink-keep     ({ partition })              reader: keep this Mac's numbers
//   sync:publish-anyway  ({ partition })              writer: share past the shrink check once (E_EDITION_SHRINK_LOCAL)
//   sync:apply-declined  ({ partition | serverKey })  reader: apply an update a restore set aside
// Shapes: CHANNELS.SYNC.* in ipc-contract.js. main injects the implementations
// (v2/sync/safety-wiring restoreImpl(): shrinkAccept / shrinkKeep /
// publishAnyway / applyDeclined, each (payload) → result); with none injected
// every call answers { ok:false, code:'E_NOT_READY' }.
// All four change data, so they go through write(): a read-only database or a
// restore in progress refuses them before the body runs (_wrap.js).

const { makeWrap } = require('./_wrap');
const { callOrNotReady } = require('./sync-debug-handlers');

function writeChannels(CHANNELS) {
  return [CHANNELS.SYNC.SHRINK_ACCEPT, CHANNELS.SYNC.SHRINK_KEEP, CHANNELS.SYNC.PUBLISH_ANYWAY, CHANNELS.SYNC.APPLY_DECLINED];
}

function registerSyncRestoreHandlers({ ipcMain, CHANNELS, validateSender, deps = {} } = {}) {
  const { write } = makeWrap({ validateSender, label: 'sync-restore', writeRefusal: deps.writeRefusal || null });
  const via = (name) => write((payload) => callOrNotReady(deps[name], payload));
  ipcMain.handle(CHANNELS.SYNC.SHRINK_ACCEPT, via('shrinkAccept'));
  ipcMain.handle(CHANNELS.SYNC.SHRINK_KEEP, via('shrinkKeep'));
  ipcMain.handle(CHANNELS.SYNC.PUBLISH_ANYWAY, via('publishAnyway'));
  ipcMain.handle(CHANNELS.SYNC.APPLY_DECLINED, via('applyDeclined'));
}

module.exports = { registerSyncRestoreHandlers, writeChannels };
