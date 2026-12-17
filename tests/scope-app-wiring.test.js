'use strict';

// tests/scope-app-wiring.test.js — W-INT-3 (docs/v5-redesign/
// INTERACTION-SPEC.md §2 VERB 4 SCOPE, Tier 2; §7 W-INT-3).
//
// app.js has no exported render/dispatch internals and boots real DOM APIs
// at import time (no test imports it directly anywhere in this suite — same
// posture tests/campaign-app-wiring.test.js documents for the campaign
// wiring). This file source-inspects app.js/state/index.js/ctx/build-ctx.js
// for the W-INT-3 global-scope wiring:
//   1. state.globalScope initialized to null.
//   2. buildCtx() threads state.globalScope onto ctx.globalScope, and
//      GLOBAL_CTX_KEYS declares 'globalScope' (every screen may read it
//      without a per-screen ctxKeys declaration).
//   3. app.js registers 'scope-set'/'scope-clear' global actions, imports
//      initScopeBrush + wires it beside initChartTooltip(), and both actions
//      wrap their reload in preserveScrollAround (rule 6).
//   4. router/index.js's applyRouteAndClearState does NOT clear
//      state.globalScope on route-leave (it is a persistent cross-route
//      preference, same posture as selectedPersonaId — never per-visit UI
//      state like drillStack/lens).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');

const ROOT = path.resolve(__dirname, '..');
const APP_JS = fs.readFileSync(path.join(ROOT, 'renderer', 'social', 'app.js'), 'utf8');
const STATE_JS = fs.readFileSync(path.join(ROOT, 'renderer', 'social', 'state', 'index.js'), 'utf8');
const BUILD_CTX_JS = fs.readFileSync(path.join(ROOT, 'renderer', 'social', 'ctx', 'build-ctx.js'), 'utf8');
const ROUTER_JS = fs.readFileSync(path.join(ROOT, 'renderer', 'social', 'router', 'index.js'), 'utf8');

test('state/index.js: state.globalScope initialized to null', () => {
  assert.match(STATE_JS, /globalScope:\s*null,/);
});

test('build-ctx.js: GLOBAL_CTX_KEYS declares globalScope', () => {
  const keysBlock = BUILD_CTX_JS.slice(BUILD_CTX_JS.indexOf('GLOBAL_CTX_KEYS = ['), BUILD_CTX_JS.indexOf('];', BUILD_CTX_JS.indexOf('GLOBAL_CTX_KEYS = [')));
  assert.match(keysBlock, /'globalScope'/);
});

test('build-ctx.js: buildCtx() threads state.globalScope onto ctx.globalScope', () => {
  assert.match(BUILD_CTX_JS, /globalScope:\s*state\.globalScope\s*\|\|\s*null/);
});

test('app.js: imports initScopeBrush from components/scope-brush.js', () => {
  assert.match(APP_JS, /import\s*\{\s*initScopeBrush\s*\}\s*from\s*'\.\/components\/scope-brush\.js'/);
});

test('app.js: imports setScopeFromZoom/setScopeFromBrush/clearScope from core/scope-state.js', () => {
  assert.match(APP_JS, /from\s*'\.\/core\/scope-state\.js'/);
  assert.match(APP_JS, /setScopeFromZoom/);
  assert.match(APP_JS, /setScopeFromBrush/);
  assert.match(APP_JS, /clearScope/);
});

test('app.js: initScopeBrush() is called at boot, alongside initChartTooltip()', () => {
  const tooltipIdx = APP_JS.indexOf('initChartTooltip();');
  const brushIdx = APP_JS.indexOf('initScopeBrush();');
  assert.ok(tooltipIdx >= 0, 'initChartTooltip() call site must exist');
  assert.ok(brushIdx >= 0, 'initScopeBrush() call site must exist');
  assert.ok(Math.abs(brushIdx - tooltipIdx) < 500, 'initScopeBrush() must be wired near initChartTooltip() (same boot section)');
});

test("app.js: registers a 'scope-set' global action", () => {
  assert.match(APP_JS, /'scope-set':\s*\(target\)\s*=>\s*\{/);
});

test("app.js: registers a 'scope-clear' global action", () => {
  assert.match(APP_JS, /'scope-clear':\s*\(\)\s*=>\s*\{/);
});

test("app.js: 'scope-set'/'scope-clear' wrap their reload in preserveScrollAround (rule 6)", () => {
  const setStart = APP_JS.indexOf("'scope-set':");
  const clearStart = APP_JS.indexOf("'scope-clear':");
  assert.ok(setStart >= 0 && clearStart >= 0);
  const setBody = APP_JS.slice(setStart, clearStart);
  const clearBody = APP_JS.slice(clearStart, clearStart + 400);
  assert.match(setBody, /preserveScrollAround\(\(\)\s*=>\s*rerenderWithLoad\(\)\)/);
  assert.match(clearBody, /preserveScrollAround\(\(\)\s*=>\s*rerenderWithLoad\(\)\)/);
});

test('router/index.js: applyRouteAndClearState does NOT clear state.globalScope on route-leave', () => {
  const fnStart = ROUTER_JS.indexOf('function applyRouteAndClearState');
  const fnEnd = ROUTER_JS.indexOf('\n}\n', fnStart);
  assert.ok(fnStart >= 0 && fnEnd > fnStart, 'applyRouteAndClearState must exist');
  const body = ROUTER_JS.slice(fnStart, fnEnd);
  assert.ok(!/state\.globalScope\s*=/.test(body), 'a persistent cross-route preference (like selectedPersonaId) must never be reset on route-leave');
});
