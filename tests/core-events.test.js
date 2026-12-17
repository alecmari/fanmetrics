'use strict';

// tests/core-events.test.js — W-INTERACT-FIX-2 (send-back Bug 2).
//
// Proves core/events.js's action registry in isolation — no Electron/DOM
// required (registerActions/registerRouteActions/getRegisteredAction/
// hasRegisteredAction are plain data-in/data-out functions over two module-
// level Maps, same posture as core/drill-stack.js's pure state machine).
//
// Root cause this guards against: registerActions() is a single flat Map
// keyed only by action name — "later registrations override earlier ones",
// which is the correct behavior for a screen re-registering its OWN action
// on a hot path, but silently wrong when TWO DIFFERENT screens legitimately
// register the SAME action name with different dataset contracts (e.g.
// 'compare-pin' on Music/Explore/Timeline) — whichever screen's index.js
// happened to import last at boot would win globally, permanently shadowing
// the others. registerRouteActions()/getRegisteredAction(action, route) is
// the fix: a second, route-scoped Map consulted ahead of the flat one only
// when a route hint is supplied and a scoped entry exists for that exact
// pair — every action with no route-scoped entry (the overwhelming
// majority) resolves exactly as before.
//
// Uses _clearActions() before each test (test helper, not used in app code)
// so tests never leak registrations into each other or into the real
// screens/index.js barrel other test files import.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

async function loadEvents() {
  return import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'core', 'events.js')
  );
}

test('registerActions + getRegisteredAction: a plain global registration resolves with no route hint', async () => {
  const { registerActions, getRegisteredAction, _clearActions } = await loadEvents();
  _clearActions();
  const fn = () => 'global';
  registerActions({ 'my-action': fn });
  assert.strictEqual(getRegisteredAction('my-action'), fn);
  assert.strictEqual(getRegisteredAction('my-action', 'some-route'), fn, 'a route hint must not block a global-only action from resolving');
});

test('registerActions: later global registrations override earlier ones for the SAME action name (existing, intentional behavior for hot-path re-registration)', async () => {
  const { registerActions, getRegisteredAction, _clearActions } = await loadEvents();
  _clearActions();
  const first = () => 'first';
  const second = () => 'second';
  registerActions({ 'my-action': first });
  registerActions({ 'my-action': second });
  assert.strictEqual(getRegisteredAction('my-action'), second);
});

test('registerRouteActions + getRegisteredAction: a route-scoped registration takes priority over a same-named global one, ONLY for that route', async () => {
  const { registerActions, registerRouteActions, getRegisteredAction, _clearActions } = await loadEvents();
  _clearActions();
  const globalFn = () => 'global';
  const scopedFn = () => 'scoped';
  registerActions({ 'compare-pin': globalFn });
  registerRouteActions('music', { 'compare-pin': scopedFn });
  assert.strictEqual(getRegisteredAction('compare-pin', 'music'), scopedFn, 'the music-scoped handler must win on the music route');
  assert.strictEqual(getRegisteredAction('compare-pin', 'explore'), globalFn, 'a DIFFERENT route with no scoped entry must fall back to the global map');
  assert.strictEqual(getRegisteredAction('compare-pin'), globalFn, 'no route hint at all must fall back to the global map');
});

test('registerRouteActions: two different routes can register the SAME action name independently, without either overwriting the global map or each other', async () => {
  const { registerRouteActions, getRegisteredAction, hasRegisteredAction, _clearActions } = await loadEvents();
  _clearActions();
  const musicFn = () => 'music';
  const exploreFn = () => 'explore';
  const timelineFn = () => 'timeline';
  registerRouteActions('music', { 'compare-pin': musicFn });
  registerRouteActions('explore', { 'compare-pin': exploreFn });
  registerRouteActions('timeline', { 'compare-pin': timelineFn });
  assert.strictEqual(getRegisteredAction('compare-pin', 'music'), musicFn);
  assert.strictEqual(getRegisteredAction('compare-pin', 'explore'), exploreFn);
  assert.strictEqual(getRegisteredAction('compare-pin', 'timeline'), timelineFn);
  // No route hint at all: no global entry exists for 'compare-pin' in this
  // test's isolated registry, so it resolves undefined — this is the exact
  // shape the real app now has for 'compare-pin' post-fix (three
  // route-scoped registrations, zero global one).
  assert.strictEqual(getRegisteredAction('compare-pin'), undefined);
  // hasRegisteredAction must still report true — it checks BOTH maps, so an
  // invariant like "compare-pin must be registered somewhere for PINNABLE to
  // mean anything" (tests/interaction-contract.test.js) keeps passing even
  // though there's no global entry at all.
  assert.ok(hasRegisteredAction('compare-pin'));
});

test('getRegisteredAction: an action with NO registration anywhere (global or route-scoped) resolves undefined, with or without a route hint', async () => {
  const { getRegisteredAction, hasRegisteredAction, _clearActions } = await loadEvents();
  _clearActions();
  assert.strictEqual(getRegisteredAction('nonexistent-action'), undefined);
  assert.strictEqual(getRegisteredAction('nonexistent-action', 'music'), undefined);
  assert.strictEqual(hasRegisteredAction('nonexistent-action'), false);
});

test('registerRouteActions: non-function values are ignored defensively, same posture as registerActions', async () => {
  const { registerRouteActions, getRegisteredAction, _clearActions } = await loadEvents();
  _clearActions();
  const n = registerRouteActions('music', { 'compare-pin': 'not-a-function', 'real-action': () => {} });
  assert.strictEqual(n, 1, 'only the real function counts');
  assert.strictEqual(getRegisteredAction('compare-pin', 'music'), undefined);
  assert.ok(typeof getRegisteredAction('real-action', 'music') === 'function');
});

test('registerRouteActions: a falsy route or mapObject is a safe no-op (returns 0, never throws)', async () => {
  const { registerRouteActions, _clearActions } = await loadEvents();
  _clearActions();
  assert.strictEqual(registerRouteActions(null, { a: () => {} }), 0);
  assert.strictEqual(registerRouteActions('music', null), 0);
  assert.strictEqual(registerRouteActions('', { a: () => {} }), 0);
});

test('_clearActions: clears BOTH the global and route-scoped maps', async () => {
  const { registerActions, registerRouteActions, getRegisteredAction, hasRegisteredAction, _clearActions } = await loadEvents();
  _clearActions();
  registerActions({ 'global-action': () => {} });
  registerRouteActions('music', { 'scoped-action': () => {} });
  assert.ok(hasRegisteredAction('global-action'));
  assert.ok(hasRegisteredAction('scoped-action'));
  _clearActions();
  assert.strictEqual(hasRegisteredAction('global-action'), false);
  assert.strictEqual(hasRegisteredAction('scoped-action'), false);
  assert.strictEqual(getRegisteredAction('scoped-action', 'music'), undefined);
});
