'use strict';

// glass-pilot-state.test.js — switch semantics of components/glass-pilot.js.
//
// The repo has no jsdom, so these run on tests/helpers/glass-pilot-dom.js (a
// minimal hand-rolled DOM) with a Map-backed localStorage stub, exactly the
// shim style tests/chart-anim.test.js uses. Each test imports a FRESH copy of
// glass-pilot.js (its `failed` / `loading` / `lib` state is module-private).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { FakeDocument, h, makeLocalStorage, setGlobals } = require('./helpers/glass-pilot-dom');

const PILOT_URL = 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'components', 'glass-pilot.js');
let counter = 0;
const loadPilot = () => import(PILOT_URL + '?bust=' + Date.now() + '-' + (++counter));
const tick = () => new Promise((r) => setTimeout(r, 0));

const OWNED = ['lgp', 'lgp-under', 'lgp-rim', 'lgp-band'];

function setup({ nav, storage } = {}) {
  const doc = new FakeDocument();
  doc.body.appendChild(h(doc, 'div', { id: 'sidebar' }));
  const ls = storage || makeLocalStorage();
  const warns = [];
  const origWarn = console.warn;
  console.warn = (...a) => warns.push(a);
  const restore = setGlobals({
    document: doc,
    localStorage: ls,
    navigator: nav === undefined ? {} : nav,
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
  });
  return {
    doc, ls, warns,
    done() { console.warn = origWarn; restore(); },
  };
}

function assertCleanDom(doc) {
  assert.equal(doc.documentElement.getAttribute('data-glass-pilot'), null);
  for (const id of OWNED) assert.equal(doc.getElementById(id), null, '#' + id + ' must be absent');
}

test('constants: the storage keys are the documented ones', async () => {
  const m = await loadPilot();
  assert.equal(m.GLASS_PILOT_KEY, 'sa.glassPilot');
  assert.equal(m.LIB_CACHE_KEY, 'liquid-glass:first-paint');
});

test('glassPilotEnabled / glassPilotState: unset means ON (default since 2026-10-08)', async () => {
  const env = setup();
  try {
    const m = await loadPilot();
    assert.equal(m.glassPilotEnabled(), true);
    // On, nothing drawn yet, no failure recorded: 'loading'.
    assert.equal(m.glassPilotState(), 'loading');
    assert.deepEqual(
      { state: m.glassPilotDiagnostic().state, surfaces: m.glassPilotDiagnostic().surfaces, reason: m.glassPilotDiagnostic().reason },
      { state: 'loading', surfaces: 0, reason: null },
    );
  } finally { env.done(); }
});

test('only the exact string "0" (an explicit switch-off) turns the pilot off', async () => {
  const env = setup();
  try {
    const m = await loadPilot();
    for (const v of ['1', 'true', 'on', '', '00']) {
      env.ls.setItem(m.GLASS_PILOT_KEY, v);
      assert.equal(m.glassPilotEnabled(), true, JSON.stringify(v));
    }
    env.ls.setItem(m.GLASS_PILOT_KEY, '0');
    assert.equal(m.glassPilotEnabled(), false);
    assert.equal(m.glassPilotState(), 'off');
  } finally { env.done(); }
});

test('blocked localStorage degrades to off instead of throwing', async () => {
  const env = setup({ storage: makeLocalStorage({ throws: true }) });
  try {
    const m = await loadPilot();
    assert.equal(m.glassPilotEnabled(), false);
    assert.equal(m.glassPilotState(), 'off');
    assert.doesNotThrow(() => m.setGlassPilot(false));
    assert.doesNotThrow(() => m.syncGlassPilot());
    assertCleanDom(env.doc);
  } finally { env.done(); }
});

test('setGlassPilot(true) writes "1", setGlassPilot(false) writes "0"', async () => {
  // navigator.gpu absent so the on-path settles into fallback without a vendor import.
  const env = setup();
  try {
    const m = await loadPilot();
    m.setGlassPilot(true);
    assert.equal(env.ls.getItem(m.GLASS_PILOT_KEY), '1');
    await tick(); await tick();
    m.setGlassPilot(false);
    assert.equal(env.ls.getItem(m.GLASS_PILOT_KEY), '0');
    assert.equal(m.glassPilotState(), 'off');
  } finally { env.done(); }
});

test('switching OFF clears the library first-paint cache and leaves a clean DOM', async () => {
  const env = setup();
  try {
    const m = await loadPilot();
    env.ls.setItem(m.LIB_CACHE_KEY, 'x'.repeat(5000));
    env.doc.documentElement.setAttribute('data-glass-pilot', 'on'); // stale from a previous run
    m.setGlassPilot(false);
    m.syncGlassPilot();
    assert.equal(env.ls.getItem(m.LIB_CACHE_KEY), null);
    assertCleanDom(env.doc);
  } finally { env.done(); }
});

test('syncGlassPilot with the switch off never touches navigator.gpu (no vendor load)', async () => {
  let reads = 0;
  const nav = {};
  Object.defineProperty(nav, 'gpu', { get() { reads += 1; return undefined; } });
  const env = setup({ nav });
  try {
    const m = await loadPilot();
    env.ls.setItem(m.GLASS_PILOT_KEY, '0'); // explicitly off (the default is on)
    m.syncGlassPilot();
    m.setGlassPilot(false);
    await tick(); await tick();
    assert.equal(reads, 0);
    assert.equal(m.glassPilotState(), 'off');
  } finally { env.done(); }
});

test('switch ON without WebGPU ends in fallback with the same clean DOM', async () => {
  const env = setup();
  try {
    const m = await loadPilot();
    m.setGlassPilot(true);
    // Synchronously: the lazy load is pending, nothing is painted yet.
    assert.equal(m.glassPilotState(), 'loading');
    await tick(); await tick();
    assert.equal(m.glassPilotState(), 'fallback');
    const diag = m.glassPilotDiagnostic();
    assert.equal(diag.state, 'fallback');
    assert.match(diag.reason, /WebGPU is unavailable/);
    assert.equal(diag.surfaces, 0);
    assertCleanDom(env.doc);
    assert.equal(env.warns.length, 1, 'one console.warn explaining the fallback');
    // The switch itself stays on: it is the user's choice, not the failure's.
    assert.equal(env.ls.getItem(m.GLASS_PILOT_KEY), '1');
  } finally { env.done(); }
});

test('fallback is sticky across syncs, and an explicit switch-on retries', async () => {
  let reads = 0;
  const nav = {};
  Object.defineProperty(nav, 'gpu', { get() { reads += 1; return undefined; } });
  const env = setup({ nav });
  try {
    const m = await loadPilot();
    m.setGlassPilot(true);
    await tick(); await tick();
    assert.equal(m.glassPilotState(), 'fallback');
    const afterFirst = reads;
    assert.ok(afterFirst >= 1);
    m.syncGlassPilot(); // shell calls this after every route: must not retry
    await tick();
    assert.equal(reads, afterFirst);
    m.setGlassPilot(true); // explicit switch-on clears `failed` and tries again
    await tick(); await tick();
    assert.ok(reads > afterFirst);
    assert.equal(m.glassPilotState(), 'fallback');
    assertCleanDom(env.doc);
  } finally { env.done(); }
});

test('an adapter-less GPU (requestAdapter -> null) also falls back cleanly', async () => {
  const env = setup({ nav: { gpu: { requestAdapter: async () => null } } });
  try {
    const m = await loadPilot();
    m.setGlassPilot(true);
    await tick(); await tick();
    assert.equal(m.glassPilotState(), 'fallback');
    assert.match(m.glassPilotDiagnostic().reason, /No WebGPU adapter/);
    assertCleanDom(env.doc);
  } finally { env.done(); }
});

test('data-glass="off" (matte) tears down instead of loading the library', async () => {
  let reads = 0;
  const nav = {};
  Object.defineProperty(nav, 'gpu', { get() { reads += 1; return undefined; } });
  const env = setup({ nav });
  try {
    const m = await loadPilot();
    env.doc.documentElement.setAttribute('data-glass', 'off');
    m.setGlassPilot(true);
    await tick(); await tick();
    assert.equal(reads, 0);
    assertCleanDom(env.doc);
    assert.equal(m.glassPilotState(), 'paused'); // enabled, paused by matte; the standard glass draws
  } finally { env.done(); }
});
