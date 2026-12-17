'use strict';

// Send-back Bug 2 (Phase 5 charter-walk QA, closed post-checkpoint) —
// TYPE-01's typing guard (`_shouldDeferForInteraction()`, app.js) defers ANY
// render() called more than 800ms after the last stamped `_lastDispatchAt`
// while focus sits in a text field. Every Escape-close branch in the global
// keydown handler mutated state and then called `render()` DIRECTLY, never
// going through `dispatch()` (the only place that stamped `_lastDispatchAt`)
// — so a real, single, physical Escape keypress could get silently deferred
// by the very guard that's supposed to protect user-initiated input, leaving
// the overlay looking open until some LATER dispatch flushed it (landing on
// top of whatever the user typed in the interim — the double-close/steal
// failure TYPE-01 exists to prevent, not cause).
//
// Fix: a shared `_keyboardRender()` helper (mirrors `dispatch()`'s own
// `_lastDispatchAt = Date.now()` stamp verbatim) that every Escape-close
// branch now calls in place of a bare `render()`. (The one SHAPE exception,
// `state.postDetail`'s preserveScrollAround branch, was removed with the
// unreachable post drawer in 1.9 Plan A.)
//
// Mirrors tests/audience-escape-close-app-wiring.test.js's documented
// convention: app.js is a large DOM-dependent monolith with no exported
// render/keydown internals, so its keydown-listener wiring is pinned via
// static source inspection (grep the literal Escape branch + its body)
// rather than a simulated keydown event.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');

const ROOT = path.resolve(__dirname, '..');
const APP_JS = fs.readFileSync(path.join(ROOT, 'renderer', 'social', 'app.js'), 'utf8');

// ── the shared bypass helper exists and stamps _lastDispatchAt ──────────────

test('app.js: _keyboardRender() exists and stamps _lastDispatchAt before calling render() (mirrors dispatch()\'s own TYPE-01 stamp)', () => {
  const fnBlock = APP_JS.match(/function _keyboardRender\(\) \{([\s\S]*?)\n\}/);
  assert.ok(fnBlock, '_keyboardRender must be defined');
  assert.match(fnBlock[1], /_lastDispatchAt\s*=\s*Date\.now\(\);/, 'must stamp _lastDispatchAt exactly like dispatch() does');
  assert.match(fnBlock[1], /render\(\);/, 'must actually trigger the render after stamping');
  // The stamp must happen BEFORE render() is called, not after — order
  // matters because render() synchronously reads _lastDispatchAt via
  // _shouldDeferForInteraction().
  const stampIdx = fnBlock[1].indexOf('_lastDispatchAt');
  const renderIdx = fnBlock[1].indexOf('render();');
  assert.ok(stampIdx > -1 && renderIdx > -1 && stampIdx < renderIdx, 'the stamp must precede the render() call');
});

test('app.js: _keyboardRender is defined before the global keydown listener that uses it', () => {
  const defIdx = APP_JS.indexOf('function _keyboardRender()');
  const listenerIdx = APP_JS.indexOf("document.addEventListener('keydown'");
  assert.ok(defIdx > -1 && listenerIdx > -1);
  assert.ok(defIdx < listenerIdx, '_keyboardRender must be declared above the keydown listener that calls it');
});

// ── every Escape-close branch routes through the TYPE-01 stamp ─────────────
// One entry per overlay in the cascade order they appear in app.js. Each
// case pins: (a) the exact `Escape && state.X` guard still exists, and
// (b) its body calls `_keyboardRender()` (or, for postDetail, stamps
// `_lastDispatchAt` explicitly ahead of its own render()) rather than a bare,
// unstamped `render()`.

const ESCAPE_CASES = [
  {
    name: 'command palette (state.palette.open)',
    guard: /if \(state\.palette && state\.palette\.open\) \{\s*if \(event\.key === 'Escape'\) \{([\s\S]*?)\n {6}\}\n/,
  },
  {
    name: 'keyboard cheat-sheet (state.shortcutSheetOpen)',
    guard: /if \(event\.key === 'Escape' && state\.shortcutSheetOpen\) \{([\s\S]*?)\n {4}\}\n/,
  },
  {
    name: 'CSV import modal (state.importState.open)',
    guard: /if \(event\.key === 'Escape' && state\.importState\.open\) \{([\s\S]*?)\n {4}\}\n/,
  },
  {
    name: 'Team & Devices pairing modal (state.teamPair.open)',
    guard: /if \(event\.key === 'Escape' && state\.teamPair && state\.teamPair\.open\) \{([\s\S]*?)\n {4}\}\n/,
  },
  {
    name: 'artist drawer (state.artistDrawer)',
    guard: /if \(event\.key === 'Escape' && state\.artistDrawer\) \{([\s\S]*?)\n {4}\}\n/,
  },
  {
    name: 'activity panel (state.activity.open)',
    guard: /if \(event\.key === 'Escape' && state\.activity\.open\) \{([\s\S]*?)\n {4}\}\n/,
  },
  {
    name: 'Audience capability-matrix popover (state.audienceCellOpen)',
    guard: /if \(event\.key === 'Escape' && state\.audienceCellOpen\) \{([\s\S]*?)\n {4}\}\n/,
  },
  {
    name: 'pinned Lens (state.lens)',
    guard: /if \(event\.key === 'Escape' && state\.lens\) \{([\s\S]*?)\n {4}\}\n/,
  },
];

for (const { name, guard } of ESCAPE_CASES) {
  test(`app.js: Escape-close for ${name} routes through the TYPE-01 stamp (_keyboardRender(), not a bare render())`, () => {
    const block = APP_JS.match(guard);
    assert.ok(block, `the Escape branch for ${name} must exist`);
    assert.match(block[1], /_keyboardRender\(\);/, `${name}'s Escape-close must call _keyboardRender(), not a bare render()`);
    assert.doesNotMatch(block[1], /(?<!_keyboard)render\(\);/, `${name}'s Escape-close must not also call a bare, unstamped render()`);
  });
}

// 1.9 Plan A: the post-detail Escape branch (state.postDetail, the one
// preserveScrollAround shape exception) went with the unreachable post drawer.

// ── cascade order is unchanged (this fix is stamp-only, never a reorder) ───

test('app.js: the Escape cascade order is unchanged by the TYPE-01 fix (palette -> sheet -> import -> teamPair -> artistDrawer -> activity -> audienceCellOpen -> lens)', () => {
  const idx = (needle) => APP_JS.indexOf(needle);
  const order = [
    idx("if (state.palette && state.palette.open) {"),
    idx("if (event.key === 'Escape' && state.shortcutSheetOpen)"),
    idx("if (event.key === 'Escape' && state.importState.open)"),
    idx("if (event.key === 'Escape' && state.teamPair && state.teamPair.open)"),
    idx("if (event.key === 'Escape' && state.artistDrawer)"),
    idx("if (event.key === 'Escape' && state.activity.open)"),
    idx("if (event.key === 'Escape' && state.audienceCellOpen)"),
    idx("if (event.key === 'Escape' && state.lens)"),
  ];
  assert.ok(order.every((i) => i > -1), 'every branch must still be present');
  for (let i = 1; i < order.length; i++) {
    assert.ok(order[i - 1] < order[i], `branch ${i} must remain after branch ${i - 1} (cascade order must not shift)`);
  }
});
