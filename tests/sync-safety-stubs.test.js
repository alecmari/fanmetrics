'use strict';

// Release 18 sync safety net (wave 0): the reserved channels answer a typed
// E_NOT_READY, refuse a bad sender, gate the writes, take an injected
// implementation, and safety-wiring.attach() is a harmless no-op.

const test = require('node:test');
const assert = require('node:assert/strict');

const { CHANNELS } = require('../electron/ipc-contract');
const { registerSyncDebugHandlers } = require('../electron/ipc/sync-debug-handlers');
const { registerSyncHealthHandlers } = require('../electron/ipc/sync-health-handlers');
const { registerSyncRestoreHandlers, writeChannels } = require('../electron/ipc/sync-restore-handlers');
const { registerSyncFlagsHandlers } = require('../electron/ipc/sync-flags-handlers');
const wiring = require('../electron/v2/sync/safety-wiring');

const GOOD = { sender: 'ok' };
const BAD = { sender: 'evil' };
const validateSender = (e) => { if (!e || e.sender !== 'ok') throw new Error('Blocked IPC'); };

function registry(deps = {}) {
  const m = new Map();
  const ipcMain = { handle: (ch, fn) => m.set(ch, fn) };
  registerSyncDebugHandlers({ ipcMain, CHANNELS, validateSender, deps });
  registerSyncHealthHandlers({ ipcMain, CHANNELS, validateSender, deps });
  registerSyncRestoreHandlers({ ipcMain, CHANNELS, validateSender, deps });
  registerSyncFlagsHandlers({ ipcMain, CHANNELS, validateSender, deps });
  return m;
}

const RESERVED = [
  CHANNELS.SYNC.DEBUG_SNAPSHOT, CHANNELS.SYNC.SHRINK_ACCEPT, CHANNELS.SYNC.SHRINK_KEEP, CHANNELS.SYNC.PUBLISH_ANYWAY,
  CHANNELS.SYNC.APPLY_DECLINED, CHANNELS.SYNC.CROSSCHECK, CHANNELS.SYNC.FLAGS, CHANNELS.DIAGNOSTICS.SEND,
];

test('every reserved channel is registered and answers E_NOT_READY', async () => {
  const reg = registry();
  assert.equal(RESERVED.every((c) => typeof c === 'string'), true);
  for (const ch of RESERVED) {
    assert.ok(reg.has(ch), ch);
    const r = await reg.get(ch)(GOOD, { partition: 'org' });
    assert.equal(r.ok, false, ch);
    assert.equal(r.code, 'E_NOT_READY', ch);
    const s = await reg.get(ch)(BAD, {});
    assert.equal(s.code, 'E_SENDER', ch);
  }
});

test('write channels refuse through writeRefusal before the body runs', async () => {
  let ran = 0;
  const reg = registry({ writeRefusal: () => ({ ok: false, code: 'E_RESTORE_IN_PROGRESS' }), shrinkAccept: () => { ran += 1; return { ok: true }; } });
  for (const ch of writeChannels(CHANNELS)) assert.equal((await reg.get(ch)(GOOD, {})).code, 'E_RESTORE_IN_PROGRESS', ch);
  assert.equal((await reg.get(CHANNELS.DIAGNOSTICS.SEND)(GOOD, {})).code, 'E_RESTORE_IN_PROGRESS');
  assert.equal(ran, 0);
  assert.equal((await reg.get(CHANNELS.SYNC.FLAGS)(GOOD)).code, 'E_NOT_READY', 'reads are not gated');
});

test('an injected implementation is called with a plain payload; a throw answers E_INTERNAL', async () => {
  const seen = [];
  const reg = registry({
    flags: () => ({ ok: true, shrinkMode: 'warn' }),
    applyDeclined: (p) => { seen.push(p); return { ok: true }; },
    crosscheck: () => { throw new Error('boom'); },
  });
  assert.deepEqual(await reg.get(CHANNELS.SYNC.FLAGS)(GOOD), { ok: true, shrinkMode: 'warn' });
  assert.deepEqual(await reg.get(CHANNELS.SYNC.APPLY_DECLINED)(GOOD, { partition: 'org', seq: 3 }), { ok: true });
  await reg.get(CHANNELS.SYNC.APPLY_DECLINED)(GOOD, 'not-an-object');
  assert.deepEqual(seen, [{ partition: 'org', seq: 3 }, {}]);
  const origWarn = console.warn;
  console.warn = () => {};
  try { assert.equal((await reg.get(CHANNELS.SYNC.CROSSCHECK)(GOOD)).code, 'E_INTERNAL'); } finally { console.warn = origWarn; }
});

test('safety-wiring.attach returns a handle and tolerates anything', () => {
  const service = { start() {} };
  const h = wiring.attach({ relay: {}, getIdentity: async () => ({}), service });
  assert.equal(h.attached, true);
  assert.equal(h.active, true, 'integrated: the handle now carries the safety-net seams (tests/sync-safety-wiring.test.js)');
  assert.equal(h.service, service);
  assert.equal(wiring.current(), h);
  h.detach();
  assert.equal(wiring.current(), null);
  assert.equal(wiring.attach().attached, false);
  assert.equal(wiring.attach(null).attached, false);
});
