'use strict';

// W-INT-2 (docs/v5-redesign/INTERACTION-SPEC.md §2 VERB 1, §7) — the Lens's
// app.js/state/ctx wiring: source-inspection idiom (mirrors
// tests/campaign-app-wiring.test.js / tests/profile-app-wiring.test.js —
// app.js is a large, DOM-dependent monolith with no exported render/ctx
// internals, so its keydown-listener wiring is pinned via static source
// inspection rather than a simulated keydown event). The actual state
// mutation MECHANICS (openLensFromHit/closeLens/stepLens) are exercised live
// (no source-pinning needed) in tests/lens.test.js — this file only pins
// that app.js's keyboard floor calls those exact functions at the right
// guard conditions, and that state.lens/ctx.lens are threaded per the
// dead-control rule every other shell-level key follows.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');

const ROOT = path.resolve(__dirname, '..');
const APP_JS = fs.readFileSync(path.join(ROOT, 'renderer', 'social', 'app.js'), 'utf8');
const STATE_JS = fs.readFileSync(path.join(ROOT, 'renderer', 'social', 'state', 'index.js'), 'utf8');
const BUILD_CTX_JS = fs.readFileSync(path.join(ROOT, 'renderer', 'social', 'ctx', 'build-ctx.js'), 'utf8');
const ROUTER_JS = fs.readFileSync(path.join(ROOT, 'renderer', 'social', 'router', 'index.js'), 'utf8');

// ── state init + ctx threading ───────────────────────────────────────────────

test('state/index.js: state.lens is initialized to null', () => {
  assert.match(STATE_JS, /lens:\s*null,/);
});

test('ctx/build-ctx.js: GLOBAL_CTX_KEYS includes \'lens\' (shell-level, cross-screen key)', () => {
  assert.match(BUILD_CTX_JS, /GLOBAL_CTX_KEYS\s*=\s*\[[\s\S]*?'lens'[\s\S]*?\]/);
});

test('ctx/build-ctx.js: buildCtx() threads ctx.lens = state.lens || null', () => {
  assert.match(BUILD_CTX_JS, /lens:\s*state\.lens\s*\|\|\s*null,/);
});

test('router/index.js: applyRouteAndClearState nulls state.lens on every route-leave (same posture as drillStack)', () => {
  assert.match(ROUTER_JS, /state\.lens\s*=\s*null;/);
});

// ── app.js imports ───────────────────────────────────────────────────────────

// Q29 ODOMETER LATCH (visual-QA fix wave): the import grew a fourth name,
// `commitLensRender`. It is not a new capability bolted onto the keyboard
// floor — it IS the render call the floor always made, plus the one line that
// consumes `lens.readopt` after that paint. See components/lens.js's header on
// commitLensRender: the latch has to be cleared by the render that consumed it,
// or the value-roll replays on every unrelated background tick (MOTION-SPEC
// §20's "no chart motion on a background tick"). Pinning the exact four names
// keeps the "app.js never fabricates Lens mechanics locally" property this test
// exists for.
test('app.js: imports closeLens/stepLens/openLensFromHit/commitLensRender from components/lens.js', () => {
  assert.match(APP_JS, /import\s*\{\s*closeLens,\s*stepLens,\s*openLensFromHit,\s*commitLensRender\s*\}\s*from\s*'\.\/components\/lens\.js';/);
});

test('app.js: every Lens-mutating keyboard path commits through commitLensRender(state, render) — never a bare render() that would strand the odometer latch', () => {
  // The three mutation sites in the keydown floor: `i`-open, Enter/Space-open,
  // and ArrowLeft/Right-step. A bare `render()` at any of them leaves
  // lens.readopt sticky.
  assert.equal((APP_JS.match(/commitLensRender\(state, render\)/g) || []).length, 3);
  assert.doesNotMatch(APP_JS, /openLensFromHit\(state, [a-z]+, wrapper\);\s*\n\s*if \(state\.lens\) render\(\);/);
});

test('app.js: imports lastHoveredHit from components/chart-tooltip.js', () => {
  // EX-11 widened this import: `hideTooltipForRender`/`restoreTooltipAfterRender`
  // joined it so a background re-render no longer erases a tooltip out from
  // under a motionless cursor. The contract this test exists to pin is that
  // `lastHoveredHit` comes from THIS module — not the exact member list — so it
  // asserts the module and the member rather than the literal line.
  const imp = APP_JS.match(/import\s*\{([^}]*)\}\s*from\s*'\.\/components\/chart-tooltip\.js';/);
  assert.ok(imp, 'app.js must import from components/chart-tooltip.js');
  const members = imp[1].split(',').map((m) => m.trim());
  for (const required of ['initChartTooltip', 'hideTooltip', 'lastHoveredHit']) {
    assert.ok(members.includes(required), `app.js must import ${required} from chart-tooltip.js`);
  }
});

// ── keydown floor: Esc closes ────────────────────────────────────────────────

test('app.js: the global keydown handler closes a pinned Lens on Escape, calling closeLens(state)', () => {
  const escBlock = APP_JS.match(/if \(event\.key === 'Escape' && state\.lens\) \{([\s\S]*?)\}\n/);
  assert.ok(escBlock, 'an `Escape && state.lens` branch must exist in the keydown handler');
  assert.match(escBlock[1], /closeLens\(state\)/);
  // Send-back Bug 2 (TYPE-01 stamp fix): every Escape-close branch now calls
  // the shared _keyboardRender() helper instead of a bare render() — it
  // stamps _lastDispatchAt (mirroring dispatch()'s own TYPE-01 stamp) before
  // triggering the identical render() underneath, so the re-render behavior
  // this test originally pinned is unchanged, only now correctly exempted
  // from the typing-guard defer. See tests/type-01-escape-close-app-wiring.test.js
  // for the full regression coverage of this fix.
  assert.match(escBlock[1], /_keyboardRender\(\)/);
});

test('app.js: the Lens Esc-close branch is checked BEFORE the D-38 Enter/Space activation branch (topmost-overlay-first convention)', () => {
  const escIdx = APP_JS.indexOf("if (event.key === 'Escape' && state.lens)");
  const d38Idx = APP_JS.indexOf("if (event.key === 'Enter' || event.key === ' ')");
  assert.ok(escIdx > -1 && d38Idx > -1, 'both branches must exist');
  assert.ok(escIdx < d38Idx, 'Lens Esc-close must be checked before D-38 Enter/Space activation');
});

// ── keydown floor: `i` opens from the last-hovered OR focused chart-hit ─────
//
// W-INTERACT-FIX-1 (live-QA send-back, verify round 1): keyboard-only INSPECT
// was broken — `i`/Enter never opened the Lens from a Tab-focused
// `.chart-hit`, because lastHoveredHit() is driven purely by pointer events.
// The fix adds a shared `_resolveInspectHit()` helper (hover first, focused
// `.chart-hit[data-inspect]` fallback) and a parallel Enter/Space branch,
// since D-38's existing Enter/Space branch requires `data-action` on the
// focused element itself — which `.chart-hit` circles never carry (the
// `lens-open` action lives on the chart WRAPPER, not the hit-circle), so
// D-38 was a structural dead end for this element no matter how it was
// extended.

test('app.js: a shared _resolveInspectHit() helper checks lastHoveredHit() first, then falls back to a focused .chart-hit[data-inspect] (document.activeElement)', () => {
  const fnBlock = APP_JS.match(/function _resolveInspectHit\(\) \{([\s\S]*?)\n    \}\n/);
  assert.ok(fnBlock, '_resolveInspectHit() must be defined in the keydown handler scope');
  assert.match(fnBlock[1], /lastHoveredHit\(\)/, 'must read the shared tooltip\'s last-hovered hit first, never fabricate one');
  assert.match(fnBlock[1], /document\.activeElement/, 'must fall back to the currently-focused element');
  assert.match(fnBlock[1], /classList\.contains\('chart-hit'\)/);
  assert.match(fnBlock[1], /hasAttribute\('data-inspect'\)/);
});

test('app.js: the `i` keybinding is guarded — never fires while state.lens is already open, never hijacks a text-input field, and resolves its hit via _resolveInspectHit()', () => {
  const iBlock = APP_JS.match(/if \(event\.key === 'i' && !state\.lens\) \{([\s\S]*?)\n    \}\n/);
  assert.ok(iBlock, 'an `i` keydown branch guarded by !state.lens must exist');
  assert.match(iBlock[1], /tag === 'INPUT' \|\| tag === 'TEXTAREA' \|\| tag === 'SELECT'/, 'must bail out while a text field is focused');
  assert.match(iBlock[1], /_resolveInspectHit\(\)/, 'must resolve via the shared hover-or-focus helper, never re-derive hover state inline');
  assert.match(iBlock[1], /openLensFromHit\(state, hit, wrapper\)/);
});

test('app.js: the `i` keybinding resolves the wrapper via the nearest [data-prov-map] or [data-action] ancestor (never fabricates a wrapper)', () => {
  const iBlock = APP_JS.match(/if \(event\.key === 'i' && !state\.lens\) \{([\s\S]*?)\n    \}\n/);
  assert.ok(iBlock);
  assert.match(iBlock[1], /hit\.closest\('\[data-prov-map\]'\)/);
  assert.match(iBlock[1], /hit\.closest\('\[data-action\]'\)/);
});

// ── keydown floor: Enter/Space on a FOCUSED chart-hit also opens the Lens ───

test('app.js: Enter/Space on a focused .chart-hit[data-inspect] opens the Lens (checked BEFORE D-38, since D-38 requires data-action which .chart-hit never carries)', () => {
  const enterBlock = APP_JS.match(/if \(\(event\.key === 'Enter' \|\| event\.key === ' '\) && !state\.lens\) \{([\s\S]*?)\n    \}\n/);
  assert.ok(enterBlock, 'an Enter/Space keydown branch guarded by !state.lens must exist for chart-hit focus');
  assert.match(enterBlock[1], /classList\.contains\('chart-hit'\)/);
  assert.match(enterBlock[1], /hasAttribute\('data-inspect'\)/);
  assert.match(enterBlock[1], /event\.preventDefault\(\)/);
  assert.match(enterBlock[1], /openLensFromHit\(state, el, wrapper\)/);

  const chartHitEnterIdx = APP_JS.indexOf("if ((event.key === 'Enter' || event.key === ' ') && !state.lens) {");
  const d38Idx = APP_JS.indexOf("// D-38: keyboard activation for non-button");
  assert.ok(chartHitEnterIdx > -1 && d38Idx > -1, 'both branches must exist');
  assert.ok(chartHitEnterIdx < d38Idx, 'the chart-hit Enter/Space branch must be checked before D-38 (D-38 can never reach a data-action-less .chart-hit anyway, but ordering documents the intent)');
});

// ── keydown floor: arrow-step while a Lens is open ──────────────────────────

test('app.js: ArrowLeft/ArrowRight step the Lens ONLY while one is open, calling stepLens(state, ±1)', () => {
  const stepBlock = APP_JS.match(/if \(state\.lens && \(event\.key === 'ArrowLeft' \|\| event\.key === 'ArrowRight'\)\) \{([\s\S]*?)\n    \}\n/);
  assert.ok(stepBlock, 'a Lens-gated ArrowLeft/ArrowRight branch must exist');
  assert.match(stepBlock[1], /stepLens\(state, event\.key === 'ArrowRight' \? 1 : -1\)/);
  assert.match(stepBlock[1], /event\.preventDefault\(\)/);
});

test('app.js: the Lens arrow-step branch is checked BEFORE the E-10 calendar-grid arrow-key branch (so an open Lens never leaks arrows to the grid)', () => {
  const lensStepIdx = APP_JS.indexOf("if (state.lens && (event.key === 'ArrowLeft' || event.key === 'ArrowRight'))");
  const e10Idx = APP_JS.indexOf("E-10: arrow-key navigation inside the calendar grid");
  assert.ok(lensStepIdx > -1 && e10Idx > -1, 'both branches must exist');
  assert.ok(lensStepIdx < e10Idx, 'Lens arrow-step must be checked before the E-10 grid branch');
});

// ── no accidental second island-bracket edit (T-ISL scoping discipline) ─────

test('app.js: the Lens does NOT add a third harvestIslands/adoptIslands bracket call (LAWS-AUDIT B22 scope stays exactly 2 call sites)', () => {
  const harvestCount = (APP_JS.match(/harvestIslands\(/g) || []).length;
  const adoptCount = (APP_JS.match(/adoptIslands\(/g) || []).length;
  assert.equal(harvestCount, 1, 'exactly one harvestIslands( call site (plus the import) — the Lens must not add a second');
  assert.equal(adoptCount, 1, 'exactly one adoptIslands( call site (plus the import) — the Lens must not add a second');
});
