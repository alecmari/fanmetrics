'use strict';

// 1.7 M4 — electron/app-presence.js: open at login + stay awake.
// Main-process unit test (no Electron): the factory takes `app` and
// `powerSaveBlocker` as injected doubles.

const test = require('node:test');
const assert = require('node:assert/strict');
const { createAppPresence } = require('../electron/app-presence');

function harness({ packaged, settings = {} } = {}) {
  const calls = { login: [], blockerStart: [], blockerStop: [], patch: [] };
  const store = { ...settings };
  const app = {
    isPackaged: packaged,
    setLoginItemSettings: (o) => { calls.login.push(o); },
    getLoginItemSettings: () => ({ openAtLogin: calls.login.length ? calls.login[calls.login.length - 1].openAtLogin : false }),
  };
  let nextId = 41;
  const powerSaveBlocker = {
    start: (t) => { calls.blockerStart.push(t); nextId += 1; return nextId; },
    stop: (id) => { calls.blockerStop.push(id); },
  };
  const presence = createAppPresence({
    app,
    powerSaveBlocker,
    readSettings: () => store,
    patchSettings: async (p) => { calls.patch.push(p); Object.assign(store, p); },
    log: { warn: () => {}, info: () => {} },
  });
  return { presence, calls, store };
}

test('DEV BUILD: setLoginItem registers NOTHING and answers { supported:false, reason:"dev-build" }', async () => {
  const { presence, calls } = harness({ packaged: false });
  for (const on of [true, false]) {
    const res = await presence.setLoginItem(on);
    assert.equal(res.supported, false);
    assert.equal(res.reason, 'dev-build');
    assert.equal(res.enabled, false);
  }
  assert.deepEqual(calls.login, [], 'app.setLoginItemSettings must never be called from an unpackaged build');
  assert.deepEqual(calls.patch, [], 'and no preference is persisted for a switch that did nothing');
});

test('DEV BUILD: getLoginItem reports unsupported without reading OS login items', () => {
  const { presence } = harness({ packaged: false, settings: { openAtLogin: true } });
  const res = presence.getLoginItem();
  assert.equal(res.supported, false);
  assert.equal(res.reason, 'dev-build');
  assert.equal(res.enabled, false);
});

test('PACKAGED: setLoginItem registers via app.setLoginItemSettings and persists the preference', async () => {
  const { presence, calls, store } = harness({ packaged: true });
  const res = await presence.setLoginItem(true);
  assert.deepEqual(calls.login, [{ openAtLogin: true }]);
  assert.equal(res.ok, true);
  assert.equal(res.enabled, true);
  assert.equal(store.openAtLogin, true);
  assert.equal(presence.getLoginItem().enabled, true);
});

test('setLoginItem / setKeepAwake refuse a non-boolean', async () => {
  const { presence } = harness({ packaged: true });
  for (const bad of ['true', 1, null, undefined, {}]) {
    assert.equal((await presence.setLoginItem(bad)).ok, false);
    assert.equal((await presence.setKeepAwake(bad)).ok, false);
  }
});

test('keep awake: start uses prevent-app-suspension, stop releases the same blocker, preference persisted', async () => {
  const { presence, calls, store } = harness({ packaged: false });
  const on = await presence.setKeepAwake(true);
  assert.deepEqual(calls.blockerStart, ['prevent-app-suspension']);
  assert.equal(on.active, true);
  assert.equal(store.keepAwake, true);
  // idempotent: a second ON does not start a second blocker
  await presence.setKeepAwake(true);
  assert.equal(calls.blockerStart.length, 1);
  const off = await presence.setKeepAwake(false);
  assert.deepEqual(calls.blockerStop, [42]);
  assert.equal(off.active, false);
  assert.equal(store.keepAwake, false);
});

test('boot: the blocker starts only when settings.keepAwake is true (absent = off)', () => {
  const absent = harness({ packaged: false, settings: {} });
  assert.equal(absent.presence.startAtBoot().active, false);
  assert.deepEqual(absent.calls.blockerStart, []);
  const off = harness({ packaged: false, settings: { keepAwake: false } });
  assert.equal(off.presence.startAtBoot().active, false);
  const on = harness({ packaged: false, settings: { keepAwake: true } });
  assert.equal(on.presence.startAtBoot().active, true);
  assert.deepEqual(on.calls.blockerStart, ['prevent-app-suspension']);
});

test('a blocker that throws does not crash boot', () => {
  const presence = createAppPresence({
    app: { isPackaged: false },
    powerSaveBlocker: { start: () => { throw new Error('nope'); }, stop: () => {} },
    readSettings: () => ({ keepAwake: true }),
    patchSettings: async () => {},
  });
  assert.equal(presence.startAtBoot().active, false);
});
