'use strict';

// team-ambient-sync.test.js
//
// Unit tests for electron/team/ambient-sync.js.
// Uses injectable fake timers so no real timers are created and all timing is
// deterministic. Uses a lightweight mock controller with { getStatus, syncNow }.

const test = require('node:test');
const assert = require('node:assert/strict');

const { createAmbientSync } = require('../electron/team/ambient-sync');

// ---------------------------------------------------------------------------
// Fake timer helpers
// ---------------------------------------------------------------------------

function makeFakeTimers() {
  let _idSeq = 0;
  const _timeouts = new Map();   // id → { fn, delay, fired }
  const _intervals = new Map();  // id → { fn, delay }

  function setTimeoutFn(fn, delay) {
    const id = ++_idSeq;
    _timeouts.set(id, { fn, delay, fired: false });
    // Return an object that supports .unref() so ambient-sync can call it.
    return { _id: id, unref: () => {} };
  }
  function clearTimeoutFn(handle) {
    if (handle && handle._id != null) _timeouts.delete(handle._id);
  }
  function setIntervalFn(fn, delay) {
    const id = ++_idSeq;
    _intervals.set(id, { fn, delay });
    return { _id: id, unref: () => {} };
  }
  function clearIntervalFn(handle) {
    if (handle && handle._id != null) _intervals.delete(handle._id);
  }

  // Fire all pending one-shot timeouts (clears them after firing).
  function runAllTimeouts() {
    const ids = [..._timeouts.keys()];
    for (const id of ids) {
      const entry = _timeouts.get(id);
      if (!entry || entry.fired) continue;
      entry.fired = true;
      _timeouts.delete(id);
      entry.fn();
    }
  }

  // Tick one interval cycle (fires each registered interval once).
  function tickInterval() {
    for (const entry of _intervals.values()) {
      entry.fn();
    }
  }

  return { setTimeoutFn, clearTimeoutFn, setIntervalFn, clearIntervalFn, runAllTimeouts, tickInterval };
}

// ---------------------------------------------------------------------------
// Mock controller builder
// ---------------------------------------------------------------------------

function makeController({ enabled = true, authState = 'signed-in', syncError = null } = {}) {
  let syncCallCount = 0;
  const syncNow = async () => {
    syncCallCount++;
    if (syncError) {
      const err = new Error(syncError);
      err.code = syncError;
      throw err;
    }
    return { pushed: {}, pulled: {} };
  };
  const getStatus = () => ({ enabled, authState });
  return { getStatus, syncNow, getSyncCallCount: () => syncCallCount };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

test('boot-delay: sync fires once after bootDelayMs when enabled and signed-in', async () => {
  const ft = makeFakeTimers();
  const ctrl = makeController();
  const sync = createAmbientSync({
    controller: ctrl,
    bootDelayMs: 1000,
    intervalMs: 99_999,
    captureDebounceMs: 500,
    ...ft,
  });
  sync.start();

  // Before boot delay: no sync.
  assert.equal(ctrl.getSyncCallCount(), 0, 'no sync before boot delay fires');

  // Fire the boot timeout.
  ft.runAllTimeouts();
  // Sync is async — give it a microtask turn.
  await Promise.resolve();
  assert.equal(ctrl.getSyncCallCount(), 1, 'sync fires exactly once after boot delay');
});

test('no sync when enabled:false', async () => {
  const ft = makeFakeTimers();
  const ctrl = makeController({ enabled: false });
  const sync = createAmbientSync({ controller: ctrl, ...ft });
  sync.start();
  ft.runAllTimeouts();
  await Promise.resolve();
  assert.equal(ctrl.getSyncCallCount(), 0, 'no sync when disabled');
});

test('no sync when authState:signed-out', async () => {
  const ft = makeFakeTimers();
  const ctrl = makeController({ authState: 'signed-out' });
  const sync = createAmbientSync({ controller: ctrl, ...ft });
  sync.start();
  ft.runAllTimeouts();
  await Promise.resolve();
  assert.equal(ctrl.getSyncCallCount(), 0, 'no sync when signed out');
});

test('no sync when teamAutoSyncEnabled === false', async () => {
  const ft = makeFakeTimers();
  const ctrl = makeController();
  const sync = createAmbientSync({
    controller: ctrl,
    getSettings: () => ({ teamAutoSyncEnabled: false }),
    ...ft,
  });
  sync.start();
  ft.runAllTimeouts();
  await Promise.resolve();
  assert.equal(ctrl.getSyncCallCount(), 0, 'no sync when kill switch is off');
});

test('teamAutoSyncEnabled undefined → sync DOES fire', async () => {
  const ft = makeFakeTimers();
  const ctrl = makeController();
  const sync = createAmbientSync({
    controller: ctrl,
    getSettings: () => ({ observationDrain: true }),  // teamAutoSyncEnabled key absent
    ...ft,
  });
  sync.start();
  ft.runAllTimeouts();
  await Promise.resolve();
  assert.equal(ctrl.getSyncCallCount(), 1, 'undefined teamAutoSyncEnabled is treated as ON');
});

test('observation drain is opt-in: no sync unless observationDrain === true, whatever editionSync says', async () => {
  for (const [settings, want] of [
    [{ editionSync: true }, 0], [{ editionSync: false }, 0], [{ observationDrain: false }, 0],
    [{ observationDrain: true }, 1], [{ editionSync: true, observationDrain: true }, 1],
  ]) {
    const ft = makeFakeTimers();
    const ctrl = makeController();
    const sync = createAmbientSync({ controller: ctrl, getSettings: () => settings, ...ft });
    sync.start();
    ft.runAllTimeouts();
    await Promise.resolve();
    assert.equal(ctrl.getSyncCallCount(), want, JSON.stringify(settings));
  }
});

test('a settings read that throws is treated as OFF (never re-enables the drain)', async () => {
  const ft = makeFakeTimers();
  const ctrl = makeController();
  const sync = createAmbientSync({
    controller: ctrl,
    getSettings: () => { throw new Error('settings.json unreadable'); },
    ...ft,
  });
  sync.start();
  ft.runAllTimeouts();
  await Promise.resolve();
  assert.equal(ctrl.getSyncCallCount(), 0, 'unreadable settings -> no sync');
});

test('interval fires repeatedly', async () => {
  const ft = makeFakeTimers();
  const ctrl = makeController();
  const sync = createAmbientSync({
    controller: ctrl,
    bootDelayMs: 99_999,
    intervalMs: 1000,
    ...ft,
  });
  sync.start();

  // Tick the interval 3 times.
  for (let i = 0; i < 3; i++) {
    ft.tickInterval();
    await Promise.resolve();
  }
  assert.equal(ctrl.getSyncCallCount(), 3, 'interval triggers one sync per tick');
});

test('serialization: trigger during in-flight → no concurrent call, exactly one coalesced follow-up', async () => {
  const ft = makeFakeTimers();
  let resolveSync;
  let syncCallCount = 0;
  const ctrl = {
    getStatus: () => ({ enabled: true, authState: 'signed-in' }),
    syncNow: () => {
      syncCallCount++;
      return new Promise((res) => { resolveSync = res; });
    },
  };

  const sync = createAmbientSync({ controller: ctrl, bootDelayMs: 1, intervalMs: 99_999, ...ft });
  sync.start();

  // Fire boot timeout → first sync starts (in-flight, not resolved).
  ft.runAllTimeouts();
  await Promise.resolve();
  assert.equal(syncCallCount, 1, 'first sync started');

  // Two more interval ticks while sync is in-flight → coalesces to one trailing request.
  ft.tickInterval();
  ft.tickInterval();
  await Promise.resolve();
  assert.equal(syncCallCount, 1, 'no concurrent second sync started');

  // Resolve the in-flight sync → exactly one coalesced follow-up runs.
  resolveSync({ pushed: {}, pulled: {} });
  await Promise.resolve();
  await Promise.resolve(); // two microtask turns for Promise.resolve().then(...)
  assert.equal(syncCallCount, 2, 'exactly one coalesced follow-up after in-flight resolves');
});

test('notifyCapture burst: 3 rapid calls → exactly one sync after debounce', async () => {
  const ft = makeFakeTimers();
  const ctrl = makeController();
  const sync = createAmbientSync({
    controller: ctrl,
    bootDelayMs: 99_999,
    intervalMs: 99_999,
    captureDebounceMs: 500,
    ...ft,
  });
  sync.start();

  // Three rapid capture notifications — each should reset the debounce timer.
  sync.notifyCapture();
  sync.notifyCapture();
  sync.notifyCapture();

  // Fire the resulting (single) debounce timeout.
  ft.runAllTimeouts();
  await Promise.resolve();

  assert.equal(ctrl.getSyncCallCount(), 1, 'burst of 3 notifyCaptures → exactly one sync');
});

test('E_TEAM_OFFLINE rejection is swallowed: no unhandled rejection, next tick works', async () => {
  const ft = makeFakeTimers();
  const ctrl = makeController({ syncError: 'E_TEAM_OFFLINE' });

  // Attach a process-level unhandledRejection guard.
  const uncaughtErrors = [];
  const onRejection = (err) => uncaughtErrors.push(err);
  process.on('unhandledRejection', onRejection);

  try {
    const sync = createAmbientSync({ controller: ctrl, bootDelayMs: 1, intervalMs: 99_999, ...ft });
    sync.start();
    ft.runAllTimeouts();
    // Give several microtask turns.
    for (let i = 0; i < 5; i++) await Promise.resolve();

    assert.equal(uncaughtErrors.length, 0, 'no unhandled rejection from E_TEAM_OFFLINE');
    // Subsequent ticks should still work without throwing.
    ft.tickInterval();
    for (let i = 0; i < 3; i++) await Promise.resolve();
    assert.equal(ctrl.getSyncCallCount(), 2, 'next tick fired normally after swallowed error');
  } finally {
    process.removeListener('unhandledRejection', onRejection);
  }
});
