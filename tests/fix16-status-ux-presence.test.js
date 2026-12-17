'use strict';

// fix16 status-ux: roles-welcome-r1-10 (open-at-login / keep-awake must not report
// success when the setting did not persist) and r2-3 (reader wording on the share switch).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { createAppPresence } = require('../electron/app-presence');

function rig(patchSettings, { loginBefore = false } = {}) {
  const calls = { login: [], start: 0, stop: 0 };
  let os = loginBefore;
  const ap = createAppPresence({
    app: { isPackaged: true, setLoginItemSettings: (o) => { calls.login.push(o.openAtLogin); os = o.openAtLogin; }, getLoginItemSettings: () => ({ openAtLogin: os }) },
    powerSaveBlocker: { start: () => { calls.start += 1; return 7; }, stop: () => { calls.stop += 1; } },
    readSettings: () => ({}),
    patchSettings,
    log: { warn() {}, info() {} },
  });
  return { ap, calls, osState: () => os };
}

test('keep awake: a blocked settings write is reported and the blocker is undone', async () => {
  const { ap, calls } = rig(async () => ({ success: false, blocked: true, message: 'Settings file is corrupt.' }));
  const r = await ap.setKeepAwake(true);
  assert.equal(r.ok, false);
  assert.match(r.error, /corrupt/);
  assert.equal(ap.getKeepAwake().active, false);
  assert.equal(calls.start, calls.stop);
});

test('keep awake: a rejected settings write does not throw out of the handler and is undone', async () => {
  const { ap } = rig(async () => { throw new Error('EACCES'); });
  const r = await ap.setKeepAwake(true);
  assert.equal(r.ok, false);
  assert.equal(ap.getKeepAwake().active, false);
});

test('login item: a failed persist restores the previous OS state and reports it', async () => {
  const { ap, osState, calls } = rig(async () => ({ success: false, message: 'nope' }), { loginBefore: false });
  const r = await ap.setLoginItem(true);
  assert.equal(r.ok, false);
  assert.equal(osState(), false);
  assert.deepEqual(calls.login, [true, false]);
});

test('login item / keep awake: a persisted change still succeeds', async () => {
  const { ap } = rig(async () => ({ success: true }));
  assert.equal((await ap.setLoginItem(true)).ok, true);
  const k = await ap.setKeepAwake(true);
  assert.equal(k.ok, true);
  assert.equal(k.active, true);
});
