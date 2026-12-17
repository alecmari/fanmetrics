'use strict';

// fix16 status-ux: roles-welcome-r1-9 / r2-8. The update check says what really
// happened; the Status "Update app" press no longer reports a blanket success.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const R = (rel) => 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel);
let D; let A;
test.before(async () => {
  D = await import(R('adapters/update-check-result.js'));
  A = await import(R('adapters/status-adapter.js'));
});

const run = (result, { throws = false } = {}) => {
  globalThis.window = { api: { app: { checkUpdate: async () => { if (throws) throw new Error('x'); return result; } } } };
  return A.runStatusFix('check-update');
};
test.after(() => { delete globalThis.window; });

test('describeUpdateCheck: every typed shape gets its own sentence', () => {
  assert.equal(D.describeUpdateCheck({ ok: true, checked: true }).message, 'Checked for updates.');
  assert.equal(D.describeUpdateCheck({ ok: false, skipped: true, code: 'UPDATES_DISABLED' }).message, 'Updates are turned off on this Mac.');
  assert.match(D.describeUpdateCheck({ ok: false, checked: true, state: 'error', message: 'Request failed with status code 401' }).message, /update token was refused/);
  assert.match(D.describeUpdateCheck({ ok: false, state: 'error', message: '403 Forbidden' }).message, /refused/);
  assert.equal(D.describeUpdateCheck({ ok: false, state: 'error', message: 'ENOTFOUND' }).message, 'Couldn’t check for updates.');
  assert.equal(D.describeUpdateCheck({ ok: true, checked: false, code: 'NO_AUTOMATIC_CHECK' }).ok, false);
  assert.equal(D.describeUpdateCheck(null).ok, false);
});

test('Status "Update app": a 401 is not "Checked for updates."', async () => {
  const r = await run({ ok: false, checked: true, state: 'error', code: 'UPDATE_CHECK_FAILED', message: 'HttpError: 401' });
  assert.equal(r.ok, false);
  assert.match(r.message, /update token was refused/);
});

test('Status "Update app": disabled, thrown and null results are failures, a real check is success', async () => {
  assert.match((await run({ ok: false, skipped: true, code: 'UPDATES_DISABLED' })).message, /turned off/);
  assert.equal((await run(null)).ok, false);
  assert.equal((await run(undefined, { throws: true })).ok, false);
  assert.deepEqual(await run({ ok: true, checked: true }), { ok: true, message: 'Checked for updates.' });
});
