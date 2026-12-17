'use strict';

// tests/scope-state.test.js — W-INT-3 (docs/v5-redesign/INTERACTION-SPEC.md
// §2 VERB 4 SCOPE, Tier 2; §7 W-INT-3).
//
// Proves core/scope-state.js's pure global-scope reducers in isolation (no
// Electron/DOM required — same factory-shaped posture as core/drill-stack.js,
// see tests/drill-stack.test.js).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

async function loadScopeState() {
  return import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'core', 'scope-state.js')
  );
}

const NOW = Date.parse('2026-07-07T12:00:00Z');

test('setScopeFromZoom: builds {startMs,endMs,preset} from a valid zoom preset', async () => {
  const { setScopeFromZoom } = await loadScopeState();
  const scope = setScopeFromZoom('M', { nowMs: NOW });
  assert.equal(scope.preset, 'M');
  assert.ok(Number.isFinite(scope.startMs) && Number.isFinite(scope.endMs));
  assert.equal(scope.endMs - scope.startMs, 29 * 86400000, '30-day span, inclusive both ends');
});

test('setScopeFromZoom: invalid zoom returns null', async () => {
  const { setScopeFromZoom } = await loadScopeState();
  assert.equal(setScopeFromZoom('bogus', { nowMs: NOW }), null);
});

test('setScopeFromBrush: builds {startMs,endMs,preset:null} from two ISO dates', async () => {
  const { setScopeFromBrush } = await loadScopeState();
  const scope = setScopeFromBrush('2026-01-01', '2026-01-10');
  assert.equal(scope.preset, null);
  assert.equal(scope.startMs, Date.parse('2026-01-01T00:00:00Z'));
  assert.equal(scope.endMs, Date.parse('2026-01-10T00:00:00Z'));
});

test('setScopeFromBrush: an invalid date returns null (honest no-op)', async () => {
  const { setScopeFromBrush } = await loadScopeState();
  assert.equal(setScopeFromBrush('not-a-date', '2026-01-10'), null);
});

test('clearScope: always returns null', async () => {
  const { clearScope } = await loadScopeState();
  assert.equal(clearScope(), null);
});

test('asWindow: strips the preset tag, or null for an absent/degenerate scope', async () => {
  const { setScopeFromZoom, asWindow } = await loadScopeState();
  const scope = setScopeFromZoom('Q', { nowMs: NOW });
  const win = asWindow(scope);
  assert.deepEqual(win, { startMs: scope.startMs, endMs: scope.endMs });
  assert.equal(asWindow(null), null);
  assert.equal(asWindow({ startMs: NaN, endMs: 100 }), null);
});

test('scopeRangeDays: the inclusive day-span of a scope window', async () => {
  const { setScopeFromZoom, scopeRangeDays } = await loadScopeState();
  const scope = setScopeFromZoom('Q', { nowMs: NOW }); // 91-day span
  assert.equal(scopeRangeDays(scope), 91);
  assert.equal(scopeRangeDays(null), null);
});

test('scopesEqual: same window (even across two separately-built objects) is equal; different windows are not', async () => {
  const { setScopeFromZoom, scopesEqual } = await loadScopeState();
  const a = setScopeFromZoom('M', { nowMs: NOW });
  const b = setScopeFromZoom('M', { nowMs: NOW });
  assert.notEqual(a, b, 'sanity: these are two distinct object references');
  assert.equal(scopesEqual(a, b), true, 'same startMs/endMs must read as equal regardless of object identity');
  const c = setScopeFromZoom('Q', { nowMs: NOW });
  assert.equal(scopesEqual(a, c), false);
});

test('scopesEqual: null/null is equal; null vs a real scope is not', async () => {
  const { setScopeFromZoom, scopesEqual } = await loadScopeState();
  assert.equal(scopesEqual(null, null), true);
  const scope = setScopeFromZoom('M', { nowMs: NOW });
  assert.equal(scopesEqual(scope, null), false);
  assert.equal(scopesEqual(null, scope), false);
});
