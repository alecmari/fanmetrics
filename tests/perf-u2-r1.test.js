'use strict';

// tests/perf-u2-r1.test.js — perf U2 revision 1 (critic findings C2, C3, C5):
//   - keyboard activations reach the data epoch (no click event on that path);
//   - Status and Connections are never restored without a revalidation;
//   - the leave-time fold only carries fields the route's own load wrote;
//   - memo.peekFresh() answers synchronously only while get() would;
//   - the Explore growth family's four window reads run together, same answer.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const url = (rel) => 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel);

function fakeDoc() {
  const listeners = {};
  return {
    body: { tag: 'body' },
    activeElement: null,
    listeners,
    addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
    fire(type, ev) { for (const fn of listeners[type] || []) fn(ev); },
  };
}

function actionEl(action) {
  const el = { getAttribute: (n) => (n === 'data-action' ? action : null) };
  el.closest = (sel) => (sel === '[data-action]' ? el : null);
  return el;
}

test('keyboard: Enter/Space on a write action and a non-navigation chord move the epoch', async () => {
  const m = await import(url('core/vm-cache.js'));
  m._resetVmCacheForTests();
  const doc = fakeDoc();
  assert.equal(m.installEpochSources({ document: doc }), true);
  const e0 = m.dataEpoch();

  doc.activeElement = actionEl('route');
  doc.fire('keydown', { key: 'Enter', target: doc.activeElement });
  assert.equal(m.dataEpoch(), e0, 'a read-only action from the keyboard does not bump');

  doc.activeElement = actionEl('acknowledge-finding');
  doc.fire('keydown', { key: ' ', target: doc.activeElement });
  assert.equal(m.dataEpoch(), e0 + 1, 'Space on a write action bumps (D-38 path)');

  doc.fire('keydown', { key: 'Enter', target: actionEl('save-goal') });
  assert.equal(m.dataEpoch(), e0 + 2, 'Enter bumps');

  doc.activeElement = null;
  doc.fire('keydown', { key: '2', metaKey: true, target: doc.body });
  doc.fire('keydown', { key: '[', metaKey: true, target: doc.body });
  doc.fire('keydown', { key: 'k', ctrlKey: true, target: doc.body });
  doc.fire('keydown', { key: 'a', target: doc.body });
  assert.equal(m.dataEpoch(), e0 + 2, 'navigation chords and plain keys do not bump');

  doc.fire('keydown', { key: 's', metaKey: true, target: doc.body });
  assert.equal(m.dataEpoch(), e0 + 3, 'any other chord bumps');
  m._resetVmCacheForTests();
});

test('the test seam clears the epoch log too', async () => {
  const m = await import(url('core/vm-cache.js'));
  m.bumpDataEpoch('x');
  assert.ok(m.epochLog.length > 0);
  m._resetVmCacheForTests();
  assert.equal(m.epochLog.length, 0);
});

test('memo.peekFresh answers synchronously only while get() would not read', async () => {
  const m = await import(url('core/vm-cache.js'));
  m._resetVmCacheForTests();
  const memo = m.createMemo();
  assert.equal(memo.peekFresh('k'), undefined, 'nothing held');
  await memo.get('k', async () => ({ v: 1 }));
  assert.deepEqual(memo.peekFresh('k'), { v: 1 });
  m.bumpDataEpoch('capture');
  assert.equal(memo.peekFresh('k'), undefined, 'a data change makes the held value unusable');
  const t = { now: 0 };
  const timed = m.createMemo({ ttl: 1000, now: () => t.now });
  await timed.get('k', async () => 5);
  t.now = 999;
  assert.equal(timed.peekFresh('k'), 5);
  t.now = 1000;
  assert.equal(timed.peekFresh('k'), undefined, 'past the TTL');
  m._resetVmCacheForTests();
});

test('Status and Connections are not retained (their numbers move in main with no push)', async () => {
  const router = await import(url('router/index.js'));
  assert.equal(router.RETAINED_ROUTES.has('status'), false);
  assert.equal(router.RETAINED_ROUTES.has('connections'), false);
  for (const r of ['explore', 'content', 'music']) assert.ok(router.RETAINED_ROUTES.has(r), r);
});

let loads = 0;
let registered = false;
async function prep() {
  const router = await import(url('router/index.js'));
  const screens = await import(url('core/screens.js'));
  const vm = await import(url('core/vm-cache.js'));
  const { state } = await import(url('state/index.js'));
  if (!registered) {
    // The retention test file registers 'roster' with its own fake; each
    // node:test file is its own process, so this registration is ours alone.
    screens.registerScreen('roster', {
      render: () => '',
      load: async (st) => {
        loads += 1;
        st.rosterVM = { artist: st.activeArtistId, total: 3, at: loads };
      },
    });
    registered = true;
  }
  vm._resetVmCacheForTests();
  return { router, vm, state };
}

async function visit(env, route, artist = 'A') {
  env.state.route = route;
  env.state.activeArtistId = artist;
  await env.router.loadRouteData();
}

test('the leave fold carries only the route\'s own fields, late writes to them included', async () => {
  const env = await prep();
  loads = 0;
  await visit(env, 'roster');
  assert.equal(loads, 1);
  // During the visit: a progressive late write to the route's own field, and a
  // chrome object a read-only action (notif-menu-toggle) happened to touch.
  const late = { artist: 'A', total: 3, at: 'late' };
  env.state.rosterVM = late;
  env.state.u2ChromePanel = { open: true };
  await visit(env, 'files');
  const keys = env.vm.vmCache.keys();
  assert.equal(keys.length, 1);
  const entry = env.vm.vmCache.get(keys[0], 'A');
  assert.equal(entry.fields.rosterVM, late, 'the late write to rosterVM was folded in');
  assert.equal('u2ChromePanel' in entry.fields, false, 'a field the load never wrote is not folded');
  delete env.state.u2ChromePanel; // (a new small object reads as a changed input)
  env.state.rosterVM = null;
  await visit(env, 'roster');
  assert.equal(loads, 1, 'restored, not reloaded');
  assert.equal(env.state.rosterVM, late);
});

test('growth family: the four window reads go out together and give the serial answer', async () => {
  const growth = await import(url('screens/explore/families/growth.js'));
  let inFlight = 0; let peak = 0; const asked = [];
  const rel = (w) => ({ id: 'r1', title: 'Song', releaseType: 'single', releaseDate: '2026-01-01', total: 100 + Number(w), weekAbs: Number(w), weekly: null });
  globalThis.window = {
    api: { v2: { discography: { load: async (id, opts) => {
      asked.push([id, opts.windowDays]);
      inFlight += 1; peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, 5));
      inFlight -= 1;
      return { releases: [rel(opts.windowDays)] };
    } } } },
  };
  try {
    const vm = await growth.loadGrowthFamilyVM('A');
    assert.equal(peak, 4, 'all four in flight at once');
    assert.deepEqual(asked.map((a) => a[1]).sort((x, y) => x - y), [30, 90, 180, 365]);
    assert.equal(vm.unread, false);
    for (const w of growth.GROWTH_WINDOWS) {
      assert.equal(vm.byWindow[w].length, 1);
      assert.equal(vm.byWindow[w][0].gained, Number(w), `window ${w} keeps its own numbers`);
      assert.equal(vm.byWindow[w][0].lifetime, 100 + Number(w));
    }
    // One failing window → the whole family is unread (never a partial set).
    globalThis.window.api.v2.discography.load = async (id, opts) => {
      if (opts.windowDays === 180) throw new Error('read failed');
      return { releases: [rel(opts.windowDays)] };
    };
    assert.deepEqual(await growth.loadGrowthFamilyVM('A'), { unread: true, byWindow: null });
    globalThis.window.api.v2.discography.load = async (id, opts) => (opts.windowDays === 90 ? {} : { releases: [] });
    assert.deepEqual(await growth.loadGrowthFamilyVM('A'), { unread: true, byWindow: null });
  } finally {
    delete globalThis.window;
  }
});
