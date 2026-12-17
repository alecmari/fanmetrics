'use strict';

// Release 18 sync safety net, lane D: the DEBUG_SNAPSHOT and DIAGNOSTICS.SEND
// handlers with the lane D implementation injected. Fake diagnostics service and
// fake relay: Desktop write always, upload only when asked, refusals typed.

const test = require('node:test');
const assert = require('node:assert/strict');

const { CHANNELS } = require('../electron/ipc-contract');
const { registerSyncDebugHandlers, makeSyncDebugImpl, DIAG_RPC } = require('../electron/ipc/sync-debug-handlers');

const GOOD = { sender: 'ok' };
const BAD = { sender: 'evil' };
const validateSender = (e) => { if (!e || e.sender !== 'ok') throw new Error('Blocked IPC'); };

function registry(deps) {
  const m = new Map();
  registerSyncDebugHandlers({ ipcMain: { handle: (ch, fn) => m.set(ch, fn) }, CHANNELS, validateSender, deps });
  return m;
}

function fakeDiag({ desktop = { ok: true, path: '/Desk/sa-diag-mini-20261027-1200.zip', bytes: 900 }, upload = { ok: true, body: { format: 'sa-diag-upload-1', files: {} }, bytes: 120 } } = {}) {
  const calls = { desktop: 0, upload: 0, uploadOpts: [] };
  return {
    calls,
    svc: {
      writeToDesktop: async () => { calls.desktop += 1; return desktop; },
      collectForUpload: (opts) => { calls.upload += 1; calls.uploadOpts.push(opts); return upload; },
    },
  };
}

function fakeRelay(answer) {
  const calls = [];
  return { calls, rpc: async (name, params) => { calls.push({ name, params }); if (answer instanceof Error) throw answer; return answer; } };
}

const ident = async () => ({ signedIn: true, orgId: 'org-1', installId: 'inst-1' });

test('DEBUG_SNAPSHOT answers the snapshot fed from the host status', async () => {
  const impl = makeSyncDebugImpl({ getHost: () => ({ status: () => ({ role: 'reader', receiver: { partitions: {} } }) }) });
  const reg = registry({ ...impl });
  const s = await reg.get(CHANNELS.SYNC.DEBUG_SNAPSHOT)(GOOD);
  assert.equal(s.ok, true);
  assert.equal(s.role, 'reader');
  assert.equal((await reg.get(CHANNELS.SYNC.DEBUG_SNAPSHOT)(BAD)).code, 'E_SENDER');
});

test('SEND without upload writes the Desktop zip only and never touches the relay', async () => {
  const d = fakeDiag();
  const relay = fakeRelay({ ok: true });
  const reg = registry(makeSyncDebugImpl({ diagnostics: () => d.svc, relay: () => relay, getIdentity: ident }));
  const r = await reg.get(CHANNELS.DIAGNOSTICS.SEND)(GOOD, {});
  assert.equal(r.ok, true);
  // No path crosses the bridge: the file name only.
  assert.equal(r.fileName, 'sa-diag-mini-20261027-1200.zip');
  assert.equal(r.path, undefined);
  assert.ok(!JSON.stringify(r).includes('/Desk'), 'no directory crosses the bridge');
  assert.equal(r.uploaded, false);
  assert.equal(r.code, undefined);
  assert.deepEqual(d.calls, { desktop: 1, upload: 0, uploadOpts: [] });
  assert.equal(relay.calls.length, 0);
});

test('SEND with upload calls diag_bundle_put with org, install and the body', async () => {
  const d = fakeDiag();
  const relay = fakeRelay({ ok: true });
  const reg = registry(makeSyncDebugImpl({ diagnostics: () => d.svc, relay: () => relay, getIdentity: ident }));
  const r = await reg.get(CHANNELS.DIAGNOSTICS.SEND)(GOOD, { upload: true, note: '  sync stopped after the merge  ' });
  assert.equal(r.ok, true);
  assert.equal(r.uploaded, true);
  assert.equal(r.fileName, 'sa-diag-mini-20261027-1200.zip');
  assert.equal(r.path, undefined);
  assert.deepEqual(d.calls.uploadOpts, [{ note: 'sync stopped after the merge' }], 'the note goes to the upload body builder');
  assert.equal(relay.calls.length, 1);
  assert.equal(relay.calls[0].name, DIAG_RPC);
  assert.equal(DIAG_RPC, 'diag_bundle_put');
  assert.deepEqual(Object.keys(relay.calls[0].params).sort(), ['p_body', 'p_install_id', 'p_org_id']);
  assert.equal(relay.calls[0].params.p_org_id, 'org-1');
  assert.equal(relay.calls[0].params.p_body.format, 'sa-diag-upload-1');
  assert.ok(!JSON.stringify(r).includes('org-1') && !JSON.stringify(r).includes('inst-1'), 'no ids back across the bridge');
});

test('a server refusal (E_DIAG_*) keeps the Desktop copy: ok, uploaded:false, the code', async () => {
  const err = Object.assign(new Error('E_DIAG_NOT_ALLOWED'), { code: 'E_DIAG_NOT_ALLOWED' });
  const d = fakeDiag();
  const reg = registry(makeSyncDebugImpl({ diagnostics: () => d.svc, relay: () => fakeRelay(err), getIdentity: ident, log: { warn() {} } }));
  const r = await reg.get(CHANNELS.DIAGNOSTICS.SEND)(GOOD, { upload: true });
  assert.equal(r.ok, true);
  assert.equal(r.uploaded, false);
  assert.equal(r.code, 'E_DIAG_NOT_ALLOWED');
  assert.match(r.message, /turned off/);
  const off = Object.assign(new Error('socket'), { code: 'E_RELAY_OFFLINE' });
  const r2 = await registry(makeSyncDebugImpl({ diagnostics: () => fakeDiag().svc, relay: () => fakeRelay(off), getIdentity: ident, log: { warn() {} } }))
    .get(CHANNELS.DIAGNOSTICS.SEND)(GOOD, { upload: true });
  assert.equal(r2.code, 'E_RELAY_OFFLINE');
  assert.equal(r2.uploaded, false);
  assert.doesNotMatch(r2.message, /turned off/);
  // Only the real 0015 code reads as "turned off" (no guessing on code shape).
  for (const code of ['E_DIAG_NOT_PERMITTED', 'E_DIAG_TOO_LARGE', 'E_SOMETHING_DISABLED']) {
    const e = Object.assign(new Error(code), { code });
    const r3 = await registry(makeSyncDebugImpl({ diagnostics: () => fakeDiag().svc, relay: () => fakeRelay(e), getIdentity: ident, log: { warn() {} } }))
      .get(CHANNELS.DIAGNOSTICS.SEND)(GOOD, { upload: true });
    assert.equal(r3.code, code);
    assert.doesNotMatch(r3.message, /turned off/, code);
  }
});

test('not signed in, a leak in the upload subset, or a failed Desktop write never upload', async () => {
  const relay = fakeRelay({ ok: true });
  const out = await registry(makeSyncDebugImpl({ diagnostics: () => fakeDiag().svc, relay: () => relay, getIdentity: async () => ({ signedIn: false }) }))
    .get(CHANNELS.DIAGNOSTICS.SEND)(GOOD, { upload: true });
  assert.equal(out.ok, true);
  assert.equal(out.code, 'E_DIAG_NOT_SIGNED_IN');

  const leak = fakeDiag({ upload: { ok: false, code: 'leak-blocked' } });
  const r = await registry(makeSyncDebugImpl({ diagnostics: () => leak.svc, relay: () => relay, getIdentity: ident })).get(CHANNELS.DIAGNOSTICS.SEND)(GOOD, { upload: true });
  assert.equal(r.code, 'E_DIAG_LEAK_BLOCKED');
  assert.equal(r.uploaded, false);

  const failed = fakeDiag({ desktop: { ok: false, code: 'leak-blocked' } });
  const f = await registry(makeSyncDebugImpl({ diagnostics: () => failed.svc, relay: () => relay, getIdentity: ident })).get(CHANNELS.DIAGNOSTICS.SEND)(GOOD, { upload: true });
  assert.deepEqual([f.ok, f.uploaded, f.code], [false, false, 'leak-blocked']);
  assert.equal(failed.calls.upload, 0);
  assert.equal(relay.calls.length, 0);
});

test('SEND stays gated by the restore refusal, and the sender check comes first', async () => {
  const d = fakeDiag();
  const reg = registry({ writeRefusal: () => ({ ok: false, code: 'E_RESTORE_IN_PROGRESS' }), ...makeSyncDebugImpl({ diagnostics: () => d.svc }) });
  assert.equal((await reg.get(CHANNELS.DIAGNOSTICS.SEND)(GOOD, { upload: true })).code, 'E_RESTORE_IN_PROGRESS');
  assert.equal((await reg.get(CHANNELS.DIAGNOSTICS.SEND)(BAD, {})).code, 'E_SENDER');
  assert.equal(d.calls.desktop, 0);
});

test('without the lane D implementation the channels still answer E_NOT_READY (wave 0)', async () => {
  const reg = registry({});
  assert.equal((await reg.get(CHANNELS.SYNC.DEBUG_SNAPSHOT)(GOOD)).code, 'E_NOT_READY');
  assert.equal((await reg.get(CHANNELS.DIAGNOSTICS.SEND)(GOOD, {})).code, 'E_NOT_READY');
});
