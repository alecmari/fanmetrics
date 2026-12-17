'use strict';

// tests/perf-u2-router-retention.test.js — perf U2: loadRouteData() keeps a
// route's view model per (artist, route, section, persona) and, on a return
// visit while nothing could have changed the store, restores it synchronously
// instead of re-running the screen's load.
//
// Parity: the restored VM deep-equals what a fresh load produces on the same
// data. Isolation: never across artists, never secrets, never across a changed
// load input. A failed load leaves nothing to restore.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const url = (rel) => 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel);

async function setup() {
  const router = await import(url('router/index.js'));
  const screens = await import(url('core/screens.js'));
  const vm = await import(url('core/vm-cache.js'));
  const { state } = await import(url('state/index.js'));
  return { router, screens, vm, state };
}

// A deterministic stand-in "store" the fake Roster load reads from.
const STORE = { A: { total: 3, rows: [1, 2, 3] }, B: { total: 7, rows: [7] } };
let loads = 0;
let failNext = false;

async function freshRosterVM(artist, filter) {
  return { artist, filter, total: STORE[artist].total, rows: STORE[artist].rows.slice() };
}

let registered = false;
async function prep() {
  const env = await setup();
  if (!registered) {
    env.screens.registerScreen('roster', {
      render: () => '',
      load: async (st) => {
        loads += 1;
        if (failNext) { failNext = false; throw new Error('read failed'); }
        st.rosterVM = await freshRosterVM(st.activeArtistId, st.rosterFilter || 'all');
        st.rosterRowCount = st.rosterVM.rows.length;
        st.teamPair = { code: 'SECRET-123' }; // a secret a load happens to touch
      },
    });
    registered = true;
  }
  env.vm._resetVmCacheForTests();
  return env;
}

async function visit(env, route, artist = 'A') {
  env.state.route = route;
  env.state.activeArtistId = artist;
  await env.router.loadRouteData();
}

test('a return visit restores the retained VM without a load, and it equals a fresh load', async () => {
  const env = await prep();
  env.state.rosterFilter = 'all';
  loads = 0;
  await visit(env, 'roster');
  assert.equal(loads, 1);
  const first = env.state.rosterVM;
  await visit(env, 'files'); // no registered screen: just a different route
  env.state.rosterVM = null; // as any later screen may leave it
  env.state.rosterRowCount = 0;
  await visit(env, 'roster');
  assert.equal(loads, 1, 'no second load while fresh');
  assert.deepEqual(env.state.rosterVM, await freshRosterVM('A', 'all'), 'retained == fresh (parity)');
  assert.equal(env.state.rosterVM, first);
  assert.equal(env.state.rosterRowCount, 3, 'scalar outputs come back too');
});

test('never across artists: B gets its own load and its own numbers', async () => {
  const env = await prep();
  env.state.rosterFilter = 'all';
  loads = 0;
  await visit(env, 'roster', 'A');
  await visit(env, 'roster', 'B');
  assert.equal(loads, 2);
  assert.equal(env.state.rosterVM.artist, 'B');
  assert.equal(env.state.rosterVM.total, 7);
  await visit(env, 'files', 'A');
  await visit(env, 'roster', 'A');
  assert.equal(loads, 2, 'A restored from its own entry');
  assert.equal(env.state.rosterVM.artist, 'A');
  assert.equal(env.state.rosterVM.total, 3);
});

test('secrets are never restored: teamPair stays null on the way back', async () => {
  const env = await prep();
  env.state.rosterFilter = 'all';
  loads = 0;
  await visit(env, 'roster');
  await visit(env, 'files');
  assert.equal(env.state.teamPair, null, 'the leave guard still nulls the secret');
  await visit(env, 'roster');
  assert.equal(loads, 1);
  assert.equal(env.state.teamPair, null, 'the restore did not bring the secret back');
});

test('a data change (epoch) or a changed load input forces a real load', async () => {
  const env = await prep();
  env.state.rosterFilter = 'all';
  loads = 0;
  await visit(env, 'roster');
  await visit(env, 'files');
  env.vm.bumpDataEpoch('capture');
  await visit(env, 'roster');
  assert.equal(loads, 2, 'epoch moved → reload');
  await visit(env, 'files');
  env.state.rosterFilter = 'managed'; // an input changed without a gesture (e.g. an artist-switch reset)
  await visit(env, 'roster');
  assert.equal(loads, 3, 'input changed → reload');
  assert.equal(env.state.rosterVM.filter, 'managed');
});

test('a failed load leaves nothing to restore; the next visit loads again', async () => {
  const env = await prep();
  env.state.rosterFilter = 'all';
  env.state.rosterVM = null;
  loads = 0;
  failNext = true;
  await assert.rejects(visit(env, 'roster'));
  await visit(env, 'files');
  await visit(env, 'roster');
  assert.equal(loads, 2, 'the failure was not retained');
  assert.equal(env.state.rosterVM.total, 3);
});

test('the kill switch turns retention off', async () => {
  const env = await prep();
  env.state.rosterFilter = 'all';
  loads = 0;
  globalThis.window = { localStorage: { getItem: (k) => (k === 'sa.perf.vmcache' ? 'off' : null) } };
  try {
    await visit(env, 'roster');
    await visit(env, 'files');
    await visit(env, 'roster');
    assert.equal(loads, 2);
  } finally {
    delete globalThis.window;
  }
});
