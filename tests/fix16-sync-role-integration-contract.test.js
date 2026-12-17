'use strict';

// fix16 sync-role: the integration contract for the demotion guard
// (edition-read-r2-1). The host and service side ships on this branch; the IPC
// side belongs to the ipc-guard team. The two TODO checks below turn into hard
// failures once the integrator drops the `todo` option: a writer move that does
// not publish first, or a hold the reader cannot release, must not ship.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { createEditionSyncHost } = require('../electron/v2/sync/edition-sync-host');

const ipcSrc = fs.readFileSync(path.join(__dirname, '..', 'electron', 'ipc-handlers.js'), 'utf8');

test('the edition host exposes the hand-off, role refresh and release entry points', async () => {
  const host = createEditionSyncHost({ loadSettings: () => ({}), describeRelayConfig: () => ({ ok: false }), hasSession: async () => false, buildService: () => null });
  for (const fn of ['refreshRole', 'publishBeforeHandoff', 'releaseDemotionHold']) assert.equal(typeof host[fn], 'function', fn);
  // With sync off they answer without throwing.
  assert.equal(await host.refreshRole(), null);
  assert.equal((await host.publishBeforeHandoff()).reason, 'edition_sync_off');
  assert.equal((await host.releaseDemotionHold()).ok, false);
});

test('ipc-handlers passes the writer-change hooks to the identity orchestrator', { todo: 'ipc-guard: beforeWriterChange/afterWriterChange wiring' }, () => {
  assert.match(ipcSrc, /beforeWriterChange\s*:[^\n]*publishBeforeHandoff/);
  assert.match(ipcSrc, /afterWriterChange\s*:[^\n]*refreshRole/);
});

test('ipc-handlers exposes the reader\'s release of a demotion hold', { todo: 'ipc-guard: release channel' }, () => {
  assert.match(ipcSrc, /releaseDemotionHold\(/);
});
