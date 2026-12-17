'use strict';

// tests/u10-focus-return-a11y.test.js — UNIT 10 a11y pass (2026-07-24).
//
// Pins the two halves of ONE measured defect: after closing a topbar menu with
// Escape, keyboard focus landed on a control the user never touched.
//
// Reproduction (populated clone, <scratchpad>/phase2/logs/U10-menu-kbd.log):
//   focus the account-menu toggle → Enter (menu opens) → Tab (focus lands on
//   the "Data" menuitem) → Escape.
//   OBSERVED: focus after Escape = BUTTON.artist-switch-roster-btn "Roster".
//   EXPECTED: focus returns to the toggle that opened the menu (WCAG 2.4.3
//   Focus Order; the WAI-ARIA menu-button pattern says the same).
//
// Half 1 — WHY it went to Roster. Every navigation control in the shell is
// `data-action="route"` + `data-route="<id>"`: topbar primaries, account/More
// menu items, and the artist-switch Roster button. scroll-keeper's
// stableSelectorFor() had no discriminator for `route`, so all of them
// collapsed to the bare `[data-action="route"]` selector and restoreFocus()
// took the FIRST match in DOM order — Roster, which renders left of the route
// cluster. This is the identical bug class the function's own header already
// documents for data-platform/data-type (S6-CLOSE-1 FIX 1); `route` was simply
// missing from the list.
//
// Half 2 — WHERE focus should go instead. Fixing the selector alone is not
// enough: a menu item ceases to exist when the menu closes, so the correct
// selector matches nothing and focus falls to <body>, which sends the next Tab
// back to the top of the document. The Escape branches therefore hand focus
// back to their own toggle explicitly.
//
// Both halves are asserted here because either one alone leaves the defect
// user-visible.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const SCROLL_KEEPER = path.join(ROOT, 'renderer', 'social', 'core', 'scroll-keeper.js');
const APP_JS = path.join(ROOT, 'renderer', 'social', 'app.js');
const SHELL_JS = path.join(ROOT, 'renderer', 'social', 'layout', 'shell.js');
const read = (f) => fs.readFileSync(f, 'utf8');

// ── module loader (mirrors tests/render-scroll-preservation.test.js) ────────
function buildScrollKeeper() {
  const stripped = read(SCROLL_KEEPER)
    .replace(/^export\s+function\s+/gm, 'function ')
    .replace(/^export\s+const\s+/gm, 'const ')
    .replace(/^export\s+\{[^}]*\}\s*;?\s*$/gm, '');
  const CSS = { escape: (s) => String(s).replace(/[!"#$%&'()*+,./:;<=>?@[\\\]^`{|}~]/g, '\\$&') };
  // eslint-disable-next-line no-new-func
  return new Function('document', 'CSS', `${stripped}\nreturn { stableSelectorFor, restoreFocus };`)(
    { querySelector: () => null, getElementById: () => null },
    CSS,
  );
}

// ── Half 1: the selector actually distinguishes two route controls ─────────

test('stableSelectorFor discriminates route buttons by data-route', () => {
  const m = buildScrollKeeper();
  const menuItem = { id: '', dataset: { action: 'route', route: 'data' }, getAttribute: () => null, value: '' };
  const rosterBtn = { id: '', dataset: { action: 'route', route: 'roster' }, getAttribute: () => null, value: '' };
  const a = m.stableSelectorFor(menuItem);
  const b = m.stableSelectorFor(rosterBtn);
  assert.ok(a.includes('data-route="data"'), `expected a route-discriminated selector, got: ${a}`);
  assert.ok(b.includes('data-route="roster"'), `expected a route-discriminated selector, got: ${b}`);
  assert.notEqual(a, b, 'two different route controls must not share one selector');
});

test('the detector is real: without a data-route discriminator both controls collapse to one selector', () => {
  const m = buildScrollKeeper();
  // Same two controls, minus the attribute the fix keys on. If this ever stops
  // collapsing, the bare-action fallback changed shape and the test above is
  // no longer proving what it claims.
  const a = m.stableSelectorFor({ id: '', dataset: { action: 'route' }, getAttribute: () => null, value: '' });
  const b = m.stableSelectorFor({ id: '', dataset: { action: 'route' }, getAttribute: () => null, value: '' });
  assert.equal(a, b, 'the pre-fix shape must still be reproducible as the bare-action selector');
  assert.ok(!a.includes('data-route'), 'the bare fallback carries no route identity — that was the bug');
});

test('restoreFocus targets the exact route control the selector names', () => {
  const m = buildScrollKeeper();
  const focused = [];
  const roster = { focus: (o) => focused.push(['roster', o]) };
  const dataBtn = { focus: (o) => focused.push(['data', o]) };
  const doc = {
    querySelector: (sel) => {
      if (sel === '[data-action="route"][data-route="roster"]') return roster;
      if (sel === '[data-action="route"][data-route="data"]') return dataBtn;
      // the pre-fix bare selector resolved to whichever came first in the DOM
      if (sel === '[data-action="route"]') return roster;
      return null;
    },
  };
  m.restoreFocus({ selector: '[data-action="route"][data-route="data"]' }, doc);
  assert.deepEqual(focused.map((f) => f[0]), ['data'], 'must focus the named control, not the first route button');
});

// ── Half 2: the Escape branches hand focus back to their own toggle ────────

test('app.js Escape-close branches return focus to the control that opened them', () => {
  const src = read(APP_JS);
  assert.match(src, /function _refocusAfterEscape\(selector\)/,
    'the shared focus-return helper must exist (per-branch inline focus calls drift)');
  // account menu
  assert.match(
    src,
    /state\.accountMenuOpen = false;\s*\n\s*_keyboardRender\(\);\s*\n\s*_refocusAfterEscape\('\[data-action="account-menu-toggle"\]'\);/,
    'Escape on the account menu must re-focus [data-action="account-menu-toggle"]',
  );
  // more menu
  assert.match(
    src,
    /state\.moreMenuOpen = false;\s*\n\s*_keyboardRender\(\);\s*\n\s*_refocusAfterEscape\('\[data-action="more-menu-toggle"\]'\);/,
    'Escape on the More menu must re-focus [data-action="more-menu-toggle"]',
  );
  // journal panel
  assert.match(
    src,
    /_refocusAfterEscape\('\[data-action="journal-toggle"\]'\)/,
    'Escape on the Journal panel must re-focus [data-action="journal-toggle"]',
  );
});

test('_refocusAfterEscape never throws inside a keydown handler', () => {
  const src = read(APP_JS);
  const body = src.slice(src.indexOf('function _refocusAfterEscape'));
  const fn = body.slice(0, body.indexOf('\n}\n') + 3);
  assert.match(fn, /try \{/, 'must be best-effort — a missing toggle is normal at narrow widths');
  assert.match(fn, /catch \(_\)/, 'a selector miss must not propagate out of the keydown handler');
  assert.match(fn, /preventScroll: true/, 'refocusing must not scroll the restored view');
});

// ── the selectors the fix names must be the ones the shell actually renders ─

// TRANSCRIBED at W4 (U-91, U03-PIN-TABLE.md pin 5): `more-menu-toggle` is
// RETIRED FROM THE MARKUP — the island has no More/overflow menu (the rail
// keeps every tab pill at every width and goes two rows at 560px instead of
// folding routes into a shared control). shell.js's `moreMenuOpen` prop and
// app.js's `more-menu-toggle` action handler / Escape branch are kept as
// dead, retained-for-call-site-stability code (shell.js's own comment:
// "RETIRED PROP (U-03) ... The prop stays in the signature ... it renders
// nothing"), so `moreMenuOpen` can never become true via the UI and that
// Escape branch is unreachable — this is not a regression to re-pin, it is
// the named consequence of the More menu's retirement. The other two toggles
// this fix named are real, live, and still render.
test('the toggles named by the Escape branches exist in the shell markup', () => {
  const shell = read(SHELL_JS);
  for (const action of ['account-menu-toggle', 'journal-toggle']) {
    assert.ok(
      shell.includes(`data-action="${action}"`),
      `shell.js must still render [data-action="${action}"] — the focus-return selector is only as good as the markup`,
    );
  }
  // more-menu-toggle is deliberately NOT rendered by the island shell (pin 5)
  // — assert its absence stays a deliberate retirement, not a silent drift.
  assert.ok(
    !shell.includes('data-action="more-menu-toggle"'),
    'the island has no More menu — shell.js must not render [data-action="more-menu-toggle"]; if it '
      + 'does, the app.js Escape branch this fix named stops being dead code and needs a live refocus target again',
  );
  // and the Roster button is still a data-action="route" control, i.e. the
  // collapse this fix prevents is still possible in principle.
  assert.match(shell, /artist-switch-roster-btn[^>]*data-action="route" data-route="roster"/,
    'Roster is still a route control — if it stops being one, re-derive this test');
});
