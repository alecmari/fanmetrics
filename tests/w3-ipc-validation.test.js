'use strict';

// W3 IPC validator tests: validateMilestonePayload, validateMilestoneId,
// validateExportHistoryListOpts. Mirrors stage2-ipc-validation.test.js style
// (pure functions, no Electron, no DB).

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  validateMilestonePayload,
  validateMilestoneId,
  validateExportHistoryListOpts,
} = require('../electron/shared/validate');

// ---------------------------------------------------------------------------
// validateMilestonePayload
// ---------------------------------------------------------------------------

test('validateMilestonePayload: accepts a valid date and label', () => {
  const out = validateMilestonePayload({ date: '2026-06-07', label: 'Album release' });
  assert.strictEqual(out.date, '2026-06-07');
  assert.strictEqual(out.label, 'Album release');
});

test('validateMilestonePayload: trims label whitespace', () => {
  const out = validateMilestonePayload({ date: '2026-01-01', label: '  First show  ' });
  assert.strictEqual(out.label, 'First show');
});

test('validateMilestonePayload: accepts ISO timestamp — slices to date part', () => {
  const out = validateMilestonePayload({ date: '2026-03-15T12:00:00.000Z', label: 'Press day' });
  assert.strictEqual(out.date, '2026-03-15');
});

test('validateMilestonePayload: rejects non-string date', () => {
  assert.throws(() => validateMilestonePayload({ date: 20260607, label: 'x' }), /date must be a string/);
  assert.throws(() => validateMilestonePayload({ date: null, label: 'x' }), /date must be a string/);
});

test('validateMilestonePayload: rejects bad date format', () => {
  assert.throws(() => validateMilestonePayload({ date: '06-07-2026', label: 'x' }), /YYYY-MM-DD/);
  assert.throws(() => validateMilestonePayload({ date: '2026/06/07', label: 'x' }), /YYYY-MM-DD/);
  assert.throws(() => validateMilestonePayload({ date: '2026-13-01', label: 'x' }), /YYYY-MM-DD/);
  assert.throws(() => validateMilestonePayload({ date: '2026-00-01', label: 'x' }), /YYYY-MM-DD/);
  assert.throws(() => validateMilestonePayload({ date: '', label: 'x' }), /YYYY-MM-DD/);
});

test('validateMilestonePayload: rejects empty or whitespace-only label', () => {
  assert.throws(() => validateMilestonePayload({ date: '2026-06-07', label: '' }), /required/);
  assert.throws(() => validateMilestonePayload({ date: '2026-06-07', label: '   ' }), /required/);
  assert.throws(() => validateMilestonePayload({ date: '2026-06-07' }), /required/);
});

test('validateMilestonePayload: rejects over-long label (>200 chars)', () => {
  assert.throws(
    () => validateMilestonePayload({ date: '2026-06-07', label: 'x'.repeat(201) }),
    /exceeds/,
  );
});

test('validateMilestonePayload: rejects control characters in label', () => {
  assert.throws(
    () => validateMilestonePayload({ date: '2026-06-07', label: 'Bad\x00Label' }),
    /control characters/,
  );
});

test('validateMilestonePayload: rejects non-object payload', () => {
  assert.throws(() => validateMilestonePayload(null), /Invalid milestone payload/);
  assert.throws(() => validateMilestonePayload('label'), /Invalid milestone payload/);
  assert.throws(() => validateMilestonePayload([]), /Invalid milestone payload/);
});

// ---------------------------------------------------------------------------
// validateMilestoneId
// ---------------------------------------------------------------------------

test('validateMilestoneId: accepts a UUID and a short opaque id', () => {
  assert.strictEqual(
    validateMilestoneId('aaaaaaaa-0000-0000-0000-000000000001'),
    'aaaaaaaa-0000-0000-0000-000000000001',
  );
  assert.strictEqual(validateMilestoneId('milestone-event-1'), 'milestone-event-1');
});

test('validateMilestoneId: rejects empty / non-string / over-long', () => {
  assert.throws(() => validateMilestoneId(''), /Invalid milestone id/);
  assert.throws(() => validateMilestoneId(null), /Invalid milestone id/);
  assert.throws(() => validateMilestoneId(42), /Invalid milestone id/);
  assert.throws(() => validateMilestoneId('x'.repeat(201)), /Invalid milestone id/);
});

test('validateMilestoneId: rejects path separators and control chars', () => {
  assert.throws(() => validateMilestoneId('../etc'), /Invalid milestone id/);
  assert.throws(() => validateMilestoneId('a\\b'), /Invalid milestone id/);
  assert.throws(() => validateMilestoneId('a\x00b'), /Invalid milestone id/);
});

// ---------------------------------------------------------------------------
// validateExportHistoryListOpts
// ---------------------------------------------------------------------------

test('validateExportHistoryListOpts: null/undefined returns {}', () => {
  assert.deepEqual(validateExportHistoryListOpts(null), {});
  assert.deepEqual(validateExportHistoryListOpts(undefined), {});
});

test('validateExportHistoryListOpts: empty object returns {}', () => {
  assert.deepEqual(validateExportHistoryListOpts({}), {});
});

test('validateExportHistoryListOpts: forwards a valid UUID accountId', () => {
  const id = 'aaaaaaaa-0000-0000-0000-000000000001';
  assert.strictEqual(validateExportHistoryListOpts({ accountId: id }).accountId, id);
});

test('validateExportHistoryListOpts: null accountId not included in output', () => {
  const out = validateExportHistoryListOpts({ accountId: null });
  assert.ok(!('accountId' in out));
});

test('validateExportHistoryListOpts: rejects invalid accountId (non-UUID)', () => {
  assert.throws(() => validateExportHistoryListOpts({ accountId: 'not-a-uuid' }), /Invalid account ID/);
  assert.throws(() => validateExportHistoryListOpts({ accountId: '' }), /Invalid account ID/);
});

test('validateExportHistoryListOpts: forwards a valid limit', () => {
  assert.strictEqual(validateExportHistoryListOpts({ limit: 10 }).limit, 10);
  assert.strictEqual(validateExportHistoryListOpts({ limit: 500 }).limit, 500);
  assert.strictEqual(validateExportHistoryListOpts({ limit: 1 }).limit, 1);
});

test('validateExportHistoryListOpts: rejects out-of-range or non-integer limit', () => {
  assert.throws(() => validateExportHistoryListOpts({ limit: 0 }), /1 and 500/);
  assert.throws(() => validateExportHistoryListOpts({ limit: 501 }), /1 and 500/);
  assert.throws(() => validateExportHistoryListOpts({ limit: -1 }), /1 and 500/);
  assert.throws(() => validateExportHistoryListOpts({ limit: 1.5 }), /1 and 500/);
  assert.throws(() => validateExportHistoryListOpts({ limit: 'all' }), /1 and 500/);
});

test('validateExportHistoryListOpts: rejects non-object opts', () => {
  assert.throws(() => validateExportHistoryListOpts('opts'), /Invalid export history list options/);
  assert.throws(() => validateExportHistoryListOpts([]), /Invalid export history list options/);
});
