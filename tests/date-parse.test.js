'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { parseDateString, FUTURE_TOLERANCE_MS } = require('../src/shared/date-parse');

const REF = new Date('2026-04-14T12:00:00Z');

test('relative "3 days ago" resolves to ~3 days before reference', () => {
  const d = parseDateString('3 days ago', { referenceDate: REF });
  assert.ok(d instanceof Date);
  const delta = REF.getTime() - d.getTime();
  assert.equal(delta, 3 * 86_400_000);
});

test('relative with negative amount returns null', () => {
  // The regex requires \d+ so a negative literal won't even match → null.
  const d = parseDateString('-1 days ago', { referenceDate: REF });
  assert.equal(d, null);
});

test('relative "0 seconds ago" clamps to reference (not future)', () => {
  const d = parseDateString('0 seconds ago', { referenceDate: REF });
  assert.ok(d instanceof Date);
  // Not in future
  assert.ok(d.getTime() <= REF.getTime() + FUTURE_TOLERANCE_MS);
});

test('full date in the future returns null', () => {
  const d = parseDateString('December 31, 2099', { referenceDate: REF });
  assert.equal(d, null);
});

test('full past date with year parses', () => {
  const d = parseDateString('April 2, 2024', { referenceDate: REF });
  assert.ok(d instanceof Date);
  assert.equal(d.getUTCFullYear(), 2024);
});

test('month-day "Apr 2" without year assumes current year when in past', () => {
  const d = parseDateString('Apr 2', { referenceDate: REF });
  assert.ok(d instanceof Date);
  assert.equal(d.getFullYear(), 2026);
});

test('month-day rolls back a year when current-year would be future', () => {
  // Reference is April 14, 2026 — so "Dec 15" with cur year is future, must rollback to 2025
  const d = parseDateString('Dec 15', { referenceDate: REF });
  assert.ok(d instanceof Date);
  assert.equal(d.getFullYear(), 2025);
});

test('empty / non-string input returns null', () => {
  assert.equal(parseDateString('', { referenceDate: REF }), null);
  assert.equal(parseDateString(null, { referenceDate: REF }), null);
  assert.equal(parseDateString(undefined, { referenceDate: REF }), null);
  assert.equal(parseDateString(42, { referenceDate: REF }), null);
});

test('garbage string never returns a future date', () => {
  const result = parseDateString('not a date', { referenceDate: REF });
  if (result !== null) {
    assert.ok(result.getTime() <= REF.getTime() + 60_000, 'must not be future');
  }
});

test('strips Facebook privacy suffix', () => {
  const d = parseDateString('April 2, 2024, Public', { referenceDate: REF });
  assert.ok(d instanceof Date);
  assert.equal(d.getUTCFullYear(), 2024);
});

// --- E34: Compact relative date formats ---

test('compact "3d" resolves to ~3 days before reference', () => {
  const d = parseDateString('3d', { referenceDate: REF });
  assert.ok(d instanceof Date);
  const delta = REF.getTime() - d.getTime();
  assert.equal(delta, 3 * 86_400_000);
});

test('compact "3 d" resolves to ~3 days before reference', () => {
  const d = parseDateString('3 d', { referenceDate: REF });
  assert.ok(d instanceof Date);
  const delta = REF.getTime() - d.getTime();
  assert.equal(delta, 3 * 86_400_000);
});

test('compact "5h" resolves to ~5 hours before reference', () => {
  const d = parseDateString('5h', { referenceDate: REF });
  assert.ok(d instanceof Date);
  const delta = REF.getTime() - d.getTime();
  assert.equal(delta, 5 * 3_600_000);
});

test('compact "5 hr ago" resolves to ~5 hours before reference', () => {
  const d = parseDateString('5 hr ago', { referenceDate: REF });
  assert.ok(d instanceof Date);
  const delta = REF.getTime() - d.getTime();
  assert.equal(delta, 5 * 3_600_000);
});

test('compact "2w" resolves to ~2 weeks before reference', () => {
  const d = parseDateString('2w', { referenceDate: REF });
  assert.ok(d instanceof Date);
  const delta = REF.getTime() - d.getTime();
  assert.equal(delta, 2 * 604_800_000);
});

test('compact "1s" resolves to 1 second before reference', () => {
  const d = parseDateString('1s', { referenceDate: REF });
  assert.ok(d instanceof Date);
  const delta = REF.getTime() - d.getTime();
  assert.equal(delta, 1000);
});
