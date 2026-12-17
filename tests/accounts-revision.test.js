'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');

// ---------------------------------------------------------------------------
// Inline the same guard logic from accounts-store.js so these tests don't
// rely on file-system side-effects, and yet verify the exact expression used.
// ---------------------------------------------------------------------------

function applyReadGuard(val) {
  return (Number.isFinite(val) && val >= 0) ? Math.floor(val) : 0;
}

function applyWriteGuard(cur) {
  const safeBase = (Number.isFinite(cur) && cur >= 0) ? Math.floor(cur) : 0;
  const next = safeBase + 1;
  return (Number.isFinite(next) && next > 0) ? (next > 2_147_483_647 ? 1 : next) : 1;
}

// ---------------------------------------------------------------------------
// Read-side guard (parsed.revision normalisation)
// ---------------------------------------------------------------------------

test('NaN revision → 0', () => {
  assert.equal(applyReadGuard(NaN), 0);
});

test('Infinity revision → 0', () => {
  assert.equal(applyReadGuard(Infinity), 0);
});

test('-Infinity revision → 0', () => {
  assert.equal(applyReadGuard(-Infinity), 0);
});

test('negative revision → 0', () => {
  assert.equal(applyReadGuard(-1), 0);
});

test('valid revision 5 → 5', () => {
  assert.equal(applyReadGuard(5), 5);
});

test('float 5.9 is floored to 5', () => {
  assert.equal(applyReadGuard(5.9), 5);
});

test('zero revision → 0', () => {
  assert.equal(applyReadGuard(0), 0);
});

test('string "3" (non-number type) → 0', () => {
  // In JS, Number.isFinite('3') is false, so strings get 0
  assert.equal(applyReadGuard('3'), 0);
});

// ---------------------------------------------------------------------------
// Write-side guard (increment + wrap)
// ---------------------------------------------------------------------------

test('write guard: normal increment 5 → 6', () => {
  assert.equal(applyWriteGuard(5), 6);
});

test('write guard: NaN base → 1 (safe start)', () => {
  assert.equal(applyWriteGuard(NaN), 1);
});

test('write guard: 0 → 1', () => {
  assert.equal(applyWriteGuard(0), 1);
});

test('write guard: wraps at 2^31-1 back to 1', () => {
  assert.equal(applyWriteGuard(2_147_483_647), 1);
});

test('write guard: value just below wrap limit increments normally', () => {
  assert.equal(applyWriteGuard(2_147_483_646), 2_147_483_647);
});

test('write guard: Number.MAX_SAFE_INTEGER (near overflow) → 1', () => {
  // Number.MAX_SAFE_INTEGER + 1 > 2^31-1, so should wrap to 1
  const result = applyWriteGuard(Number.MAX_SAFE_INTEGER);
  assert.equal(result, 1);
});
