'use strict';

// tests/notif-bell-routing.test.js — UNIT S4 (10.6b bug fix, owner report
// 2026-08-27).
//
// THE BUG: the notification bell in the topbar's right group carried
// `data-action="route" data-route="music" data-section="pitching"` (layout/
// shell.js's old renderNotificationBell). Every click on it — from ANY
// screen — navigated straight to Music › Pitching, because the bell was
// wired as a deep link to the pitch-callout panel rather than a real
// notifications surface. Nothing about a bell icon says "go to Pitching",
// and the misroute fired the same way no matter where the user was standing.
//
// THE FIX: the bell now dispatches `notif-menu-toggle`, a shell-only popover
// toggle with the same shape as `account-menu-toggle` (app.js) — it flips
// `state.notifMenuOpen` and renders a small popover (layout/shell.js's
// renderNotificationMenu) that states honestly there is no notifications
// feed yet. It performs NO navigation: `state.route` and the Music-section
// deep-link fields must be completely untouched by the dispatch.
//
// This pins the dispatch path itself — `core/events.js`'s registered-action
// map is the EXACT lookup app.js's real `dispatch()` consults
// (`getRegisteredAction(action, state.route)`, app.js's dispatch()) before
// calling the resolved handler with `(target, state, eventType, event)`, so
// invoking the registered handler here through that same registry is a
// faithful reproduction of a real click, not a re-implementation of it
// (mirrors tests/escape-single-consume.test.js's precedent of exercising
// app.js's real exported/registered wiring directly instead of simulating a
// raw DOM event).
//
// No `window.api` stub is needed: `notif-menu-toggle`'s handler ends in a
// bare `render()` call, and render()'s very first line is
// `document.getElementById('app'); if (!app) return;` (app.js) — so a stub
// `document` whose `getElementById` returns null makes render() a safe
// no-op before it would ever need workspace/read-model data. This is the
// same guard tests/escape-single-consume.test.js already relies on.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

function rendererUrl(rel) {
  return 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel);
}

function withDocument(doc, fn) {
  const prev = globalThis.document;
  globalThis.document = doc;
  try { return fn(); } finally {
    if (prev === undefined) delete globalThis.document; else globalThis.document = prev;
  }
}

function stubDocument() {
  return {
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener() {}, removeEventListener() {},
    body: { children: [] },
    activeElement: null,
  };
}

let getRegisteredAction;
let state;

test.before(async () => {
  // Import app.js FIRST (side-effect: registers every action in
  // core/events.js's shared registry, including 'notif-menu-toggle' and
  // 'account-menu-toggle') — same import-order dependency
  // tests/escape-single-consume.test.js and tests/palette-app-wiring.test.js
  // already rely on.
  await import(rendererUrl('app.js'));
  ({ getRegisteredAction } = await import(rendererUrl('core/events.js')));
  ({ state } = await import(rendererUrl('state/index.js')));
});

test('notif-menu-toggle is registered — the bell resolves to a real handler, not a silent no-op', () => {
  const handler = getRegisteredAction('notif-menu-toggle', state.route);
  assert.equal(typeof handler, 'function', 'app.js must register a notif-menu-toggle handler');
});

test('dispatching notif-menu-toggle opens the popover and touches NOTHING route-shaped', async () => {
  const doc = stubDocument();
  const startingRoute = state.route;
  state.route = 'dashboard'; // any non-'music' route — the misroute would change this
  state.notifMenuOpen = false;
  state.musicSection = null;
  state.musicSectionSeed = false;
  state.accountMenuOpen = false;
  state.moreMenuOpen = false;

  const target = { dataset: { action: 'notif-menu-toggle' } };
  const handler = getRegisteredAction('notif-menu-toggle', state.route);

  await withDocument(doc, () => Promise.resolve(handler(target, state, 'click', {})));

  // THE FIX: opened, and NOTHING navigation-shaped moved.
  assert.equal(state.notifMenuOpen, true, 'the bell opens its own popover');
  assert.equal(state.route, 'dashboard', 'the bell must NOT change state.route — this is the exact misroute being fixed');
  assert.notEqual(state.route, 'music', 'the historic bug: state.route must never become "music"');
  assert.equal(state.musicSection, null, 'the bell must not seed a Music section deep link');
  assert.equal(state.musicSectionSeed, false, 'and must not set the one-shot Music-section-seed flag either');

  // Dispatching again closes it (a real toggle, not a one-way flag).
  await withDocument(doc, () => Promise.resolve(handler(target, state, 'click', {})));
  assert.equal(state.notifMenuOpen, false, 'a second dispatch toggles the popover closed again');

  state.route = startingRoute;
});

test('opening the notif popover closes the account/more menus — the single-open family holds for all three topbar toggles', async () => {
  const doc = stubDocument();
  state.accountMenuOpen = true;
  state.moreMenuOpen = true;
  state.notifMenuOpen = false;

  const handler = getRegisteredAction('notif-menu-toggle', state.route);
  await withDocument(doc, () => Promise.resolve(
    handler({ dataset: { action: 'notif-menu-toggle' } }, state, 'click', {}),
  ));

  assert.equal(state.notifMenuOpen, true);
  assert.equal(state.accountMenuOpen, false, 'opening the notif popover closes an open account menu');
  assert.equal(state.moreMenuOpen, false, 'opening the notif popover closes an open more menu');

  // And the reverse: opening the account menu closes an open notif popover.
  const acctHandler = getRegisteredAction('account-menu-toggle', state.route);
  await withDocument(doc, () => Promise.resolve(
    acctHandler({ dataset: { action: 'account-menu-toggle' } }, state, 'click', {}),
  ));
  assert.equal(state.accountMenuOpen, true);
  assert.equal(state.notifMenuOpen, false, 'opening the account menu closes an open notif popover');

  state.accountMenuOpen = false;
  state.moreMenuOpen = false;
  state.notifMenuOpen = false;
});
