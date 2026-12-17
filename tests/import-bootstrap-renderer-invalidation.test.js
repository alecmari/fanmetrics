'use strict';

// ONB-12 — the renderer half of the invalidation loop: boot/subscriptions.js
// wires window.api.importBootstrap.onUpdate to the injected
// `handleBackfillFinished` hook, and ONLY on the 'finish' event (a 'start'
// push must not trigger a refetch — there's nothing new to show yet).
//
// Harness mirrors tests/fu-rl-8-pushed-status-receipts-repro.test.js: a bare
// `window.api` stub with the subscribe method capturing its callback, then
// boot/subscriptions.js's real initSubscriptions() is loaded and driven
// exactly as app.js drives it in production.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '..');

const subscriptions = {};
let handleBackfillFinishedCalls = 0;

test.before(async () => {
  global.localStorage = {
    getItem: () => null,
    setItem: () => {},
    removeItem: () => {},
  };
  global.window = {
    api: {
      importBootstrap: {
        onUpdate: (callback) => { subscriptions.importBootstrapUpdate = callback; },
      },
    },
  };

  const { initSubscriptions } = await import(
    pathToFileURL(path.join(ROOT, 'renderer/social/boot/subscriptions.js')).href
  );
  const noop = () => {};
  await initSubscriptions({
    render: noop,
    scheduleActivityRefresh: noop,
    loadCreativeStateForPost: async () => null,
    creativeThumbnailDataUrl: () => null,
    mergeCreativeThumbIntoMap: noop,
    scheduleCreativeChipRerender: noop,
    syncElapsedTicker: noop,
    scheduleStepRerender: noop,
    handleBackfillFinished: async () => { handleBackfillFinishedCalls++; },
  });
});

test.after(() => {
  delete global.window;
  delete global.localStorage;
});

test('ONB-12: window.api.importBootstrap.onUpdate was subscribed at boot', () => {
  assert.equal(typeof subscriptions.importBootstrapUpdate, 'function',
    'initSubscriptions must call window.api.importBootstrap.onUpdate(...)');
});

test('ONB-12: a start push does NOT trigger the refetch hook', () => {
  handleBackfillFinishedCalls = 0;
  subscriptions.importBootstrapUpdate({ reason: 'start', running: true, startedAt: '2026-08-27T00:00:00.000Z', finishedAt: null });
  assert.equal(handleBackfillFinishedCalls, 0,
    'a start event has nothing new to show yet — it must not refetch');
});

test('ONB-12: a finish push DOES trigger the refetch hook exactly once', () => {
  handleBackfillFinishedCalls = 0;
  subscriptions.importBootstrapUpdate({ reason: 'finish', running: false, startedAt: '2026-08-27T00:00:00.000Z', finishedAt: '2026-08-27T00:00:05.000Z' });
  assert.equal(handleBackfillFinishedCalls, 1);
});

test('ONB-12: malformed/missing payloads are ignored, never thrown', () => {
  handleBackfillFinishedCalls = 0;
  assert.doesNotThrow(() => subscriptions.importBootstrapUpdate(null));
  assert.doesNotThrow(() => subscriptions.importBootstrapUpdate(undefined));
  assert.doesNotThrow(() => subscriptions.importBootstrapUpdate({}));
  assert.doesNotThrow(() => subscriptions.importBootstrapUpdate({ reason: 'unknown' }));
  assert.equal(handleBackfillFinishedCalls, 0);
});
