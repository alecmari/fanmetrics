'use strict';

// tests/compare-set.test.js — W-INT-4 (docs/v5-redesign/INTERACTION-SPEC.md
// §2 VERB 3 COMPARE, §7 W-INT-4). core/compare-set.js is the pure pin/unpin
// state machine underlying the Compare Tray — a small, factory-shaped module
// (mirrors core/drill-stack.js / core/scope-state.js) exercised here without
// any DOM/Electron dependency.
//
// Covers:
//   - MAX_PINS cap (5th pin rejected)
//   - same-base honesty gate (canPin/basesConflict): two conflicting bases
//     rejected with an honest reason string; unknown bases never conflict
//   - de-dupe (same kind+entityRef rejected as "already pinned")
//   - addPin/removePin/clearPins immutability (new array, original untouched)
//   - groupByBase's no-blend grouping (including the 'unknown' bucket)

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

async function loadModule() {
  return import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'core', 'compare-set.js')
  );
}

function pin(overrides = {}) {
  return {
    kind: 'release', entityRef: 'release:1', base: 'streaming', label: 'Glass', sublabel: null, color: null, snapshot: {},
    ...overrides,
  };
}

// ===========================================================================
// (A) basesConflict
// ===========================================================================

test('basesConflict: true only when BOTH bases are known and differ', async () => {
  const { basesConflict } = await loadModule();
  assert.strictEqual(basesConflict('streaming', 'social'), true);
  assert.strictEqual(basesConflict('streaming', 'streaming'), false);
  assert.strictEqual(basesConflict(null, 'social'), false);
  assert.strictEqual(basesConflict('streaming', null), false);
  assert.strictEqual(basesConflict(null, null), false);
});

// ===========================================================================
// (B) canPin
// ===========================================================================

test('canPin: an empty tray accepts any valid pin', async () => {
  const { canPin } = await loadModule();
  const check = canPin([], pin());
  assert.strictEqual(check.ok, true);
  assert.strictEqual(check.reason, null);
});

test('canPin: rejects a malformed candidate (missing entityRef / invalid kind)', async () => {
  const { canPin } = await loadModule();
  assert.strictEqual(canPin([], null).ok, false);
  assert.strictEqual(canPin([], { kind: 'release' }).ok, false);
  assert.strictEqual(canPin([], { kind: 'not-a-real-kind', entityRef: 'x' }).ok, false);
});

test('canPin: rejects an already-pinned entity (same kind + entityRef)', async () => {
  const { canPin } = await loadModule();
  const existing = [pin()];
  const check = canPin(existing, pin());
  assert.strictEqual(check.ok, false);
  assert.match(check.reason, /already pinned/i);
});

test('canPin: rejects a 5th pin — MAX_PINS is 4', async () => {
  const { canPin, MAX_PINS } = await loadModule();
  assert.strictEqual(MAX_PINS, 4);
  const existing = [0, 1, 2, 3].map((i) => pin({ entityRef: `release:${i}` }));
  const check = canPin(existing, pin({ entityRef: 'release:4' }));
  assert.strictEqual(check.ok, false);
  assert.match(check.reason, /limited to 4/i);
});

test('canPin: SAME-BASE HONESTY — rejects a candidate whose base conflicts with an already-pinned entity, with an honest reason naming both labels', async () => {
  const { canPin } = await loadModule();
  const existing = [pin({ base: 'streaming', label: 'Glass', entityRef: 'release:1' })];
  const candidate = pin({ kind: 'platform', entityRef: 'series:followers:instagram', base: 'social', label: 'Instagram · Followers' });
  const check = canPin(existing, candidate);
  assert.strictEqual(check.ok, false);
  assert.match(check.reason, /Instagram · Followers/);
  assert.match(check.reason, /Glass/);
  assert.match(check.reason, /streaming/i);
  assert.match(check.reason, /social/i);
});

test('canPin: two entities of the SAME base pin together fine', async () => {
  const { canPin } = await loadModule();
  const existing = [pin({ base: 'streaming', entityRef: 'release:1' })];
  const check = canPin(existing, pin({ base: 'streaming', entityRef: 'release:2' }));
  assert.strictEqual(check.ok, true);
});

test('canPin: an UNKNOWN base (null) never conflicts with anything, including another unknown', async () => {
  const { canPin } = await loadModule();
  const existing = [pin({ base: null, entityRef: 'post:a' })];
  const check = canPin(existing, pin({ kind: 'post', base: null, entityRef: 'post:b' }));
  assert.strictEqual(check.ok, true);
});

// ===========================================================================
// (C) addPin / removePin / clearPins — immutability
// ===========================================================================

test('addPin: appends a NEW array; the original input array is untouched', async () => {
  const { addPin } = await loadModule();
  const original = [];
  const next = addPin(original, pin());
  assert.notStrictEqual(next, original);
  assert.strictEqual(original.length, 0);
  assert.strictEqual(next.length, 1);
  assert.strictEqual(next[0].entityRef, 'release:1');
});

test('addPin: a rejected candidate returns the SAME array reference (silent no-op)', async () => {
  const { addPin } = await loadModule();
  const existing = [pin()];
  const next = addPin(existing, pin()); // duplicate
  assert.strictEqual(next, existing);
});

test('removePin: drops the matching pin, returns a NEW array, leaves others intact', async () => {
  const { removePin } = await loadModule();
  const existing = [pin({ entityRef: 'release:1' }), pin({ entityRef: 'release:2' })];
  const next = removePin(existing, 'release', 'release:1');
  assert.notStrictEqual(next, existing);
  assert.strictEqual(next.length, 1);
  assert.strictEqual(next[0].entityRef, 'release:2');
  assert.strictEqual(existing.length, 2, 'original array untouched');
});

test('removePin: a non-matching kind/entityRef is a no-op (new array, same contents)', async () => {
  const { removePin } = await loadModule();
  const existing = [pin({ entityRef: 'release:1' })];
  const next = removePin(existing, 'release', 'release:999');
  assert.deepStrictEqual(next, existing);
});

test('isPinned: true only for an exact kind+entityRef match', async () => {
  const { isPinned } = await loadModule();
  const existing = [pin({ entityRef: 'release:1' })];
  assert.strictEqual(isPinned(existing, 'release', 'release:1'), true);
  assert.strictEqual(isPinned(existing, 'platform', 'release:1'), false);
  assert.strictEqual(isPinned(existing, 'release', 'release:2'), false);
});

test('clearPins: returns []', async () => {
  const { clearPins } = await loadModule();
  assert.deepStrictEqual(clearPins(), []);
});

// ===========================================================================
// (D) groupByBase — the no-blend rendering split
// ===========================================================================

test('groupByBase: groups pins by their own base, in encounter order', async () => {
  const { groupByBase } = await loadModule();
  const list = [
    pin({ base: 'streaming', entityRef: 'release:1' }),
    pin({ kind: 'platform', base: 'social', entityRef: 'series:a' }),
    pin({ base: 'streaming', entityRef: 'release:2' }),
  ];
  const groups = groupByBase(list);
  assert.deepStrictEqual(Array.from(groups.keys()), ['streaming', 'social']);
  assert.strictEqual(groups.get('streaming').length, 2);
  assert.strictEqual(groups.get('social').length, 1);
});

test('groupByBase: null/undefined base groups under the literal key "unknown" — never merged into a guessed base', async () => {
  const { groupByBase } = await loadModule();
  const list = [pin({ kind: 'post', base: null, entityRef: 'post:a' })];
  const groups = groupByBase(list);
  assert.deepStrictEqual(Array.from(groups.keys()), ['unknown']);
});

test('groupByBase: empty/absent input returns an empty Map, never throws', async () => {
  const { groupByBase } = await loadModule();
  assert.strictEqual(groupByBase([]).size, 0);
  assert.strictEqual(groupByBase(null).size, 0);
  assert.strictEqual(groupByBase(undefined).size, 0);
});
