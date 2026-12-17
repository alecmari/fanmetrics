'use strict';

// tests/perf17-retained-inplace-vm.test.js — a retained route whose load edits
// its VM object IN PLACE (same identity) must still come back with that VM.
//
// Owner 2026-10-12, "audience is not loading": Explore's second load on a visit
// mutated state.explore in place, the "what did this load write" diff missed
// it, the clear block nulled it on the way out, and the restore brought the
// screen back with no record and skipped the load. ROUTE_VM_FIELDS makes an
// entry always carry the route's own VM fields.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const url = (rel) => 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel);

let loads = 0;
let registered = false;

async function prep() {
  const router = await import(url('router/index.js'));
  const screens = await import(url('core/screens.js'));
  const vm = await import(url('core/vm-cache.js'));
  const { state } = await import(url('state/index.js'));
  if (!registered) {
    screens.registerScreen('content', {
      render: () => '',
      load: async (st) => {
        loads += 1;
        // First load creates the VM; later loads edit the SAME object.
        if (!st.posts) st.posts = { rows: [] };
        st.posts.rows.push(loads);
      },
    });
    registered = true;
  }
  vm._resetVmCacheForTests();
  return { router, state, vm };
}

async function visit(env, route) {
  env.state.route = route;
  env.state.activeArtistId = 'A';
  await env.router.loadRouteData();
}

test('ROUTE_VM_FIELDS names each retained route', async () => {
  const { router } = await prep();
  for (const r of router.RETAINED_ROUTES) assert.ok(Array.isArray(router.ROUTE_VM_FIELDS[r]), r);
  assert.deepEqual(router.ROUTE_VM_FIELDS.explore, ['explore']);
});

test('a VM edited in place by a second load is still restored on the next visit', async () => {
  const env = await prep();
  loads = 0;
  env.state.posts = null;
  await visit(env, 'content');
  env.vm.bumpDataEpoch('capture'); // new data lands mid-visit…
  await visit(env, 'content'); // …so a second load runs, editing posts in place
  assert.equal(loads, 2);
  const vmObj = env.state.posts;
  await visit(env, 'files');
  env.state.posts = null; // what the clear block does on the way out
  await visit(env, 'content');
  assert.ok(env.state.posts, 'restored with its VM, not empty');
  assert.equal(env.state.posts, vmObj);
  assert.deepEqual(env.state.posts.rows, [1, 2]);
});
