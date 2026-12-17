'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  validatePostHistoryOpts,
  validatePostId,
} = require('../electron/shared/validate');

// validateYearMonth / validateCalendarOpts tests removed (P6-Z) — both
// functions were removed from electron/shared/validate.js; they were used
// exclusively by the v2:calendar:load handler, itself removed because the
// Calendar screen was retired at S3-T4 (Timeline replaced it) and had zero
// remaining renderer callers.

// ---------------------------------------------------------------------------
// validatePostHistoryOpts
// ---------------------------------------------------------------------------

test('validatePostHistoryOpts: null returns empty object', () => {
  assert.deepEqual(validatePostHistoryOpts(null), {});
});

test('validatePostHistoryOpts: undefined returns empty object', () => {
  assert.deepEqual(validatePostHistoryOpts(undefined), {});
});

test('validatePostHistoryOpts: empty object returns empty object', () => {
  assert.deepEqual(validatePostHistoryOpts({}), {});
});

test('validatePostHistoryOpts: valid limit, offset, sort forwarded', () => {
  const out = validatePostHistoryOpts({ limit: 20, offset: 5, sort: 'oldest' });
  assert.strictEqual(out.limit, 20);
  assert.strictEqual(out.offset, 5);
  assert.strictEqual(out.sort, 'oldest');
});

test('validatePostHistoryOpts: all valid sort values accepted (incl. topEngagement)', () => {
  for (const sort of ['recent', 'oldest', 'mostLikes', 'mostViews', 'topEngagement']) {
    assert.doesNotThrow(() => validatePostHistoryOpts({ sort }));
  }
  // topEngagement is forwarded, not dropped.
  assert.equal(validatePostHistoryOpts({ sort: 'topEngagement' }).sort, 'topEngagement');
});

test('validatePostHistoryOpts: invalid sort rejected', () => {
  assert.throws(() => validatePostHistoryOpts({ sort: 'byDate' }), /Invalid sort/);
  assert.throws(() => validatePostHistoryOpts({ sort: '' }), /Invalid sort/);
});

test('validatePostHistoryOpts: limit out of range rejected', () => {
  assert.throws(() => validatePostHistoryOpts({ limit: 0 }), /Invalid limit/);
  assert.throws(() => validatePostHistoryOpts({ limit: 501 }), /Invalid limit/);
  assert.throws(() => validatePostHistoryOpts({ limit: -1 }), /Invalid limit/);
  assert.throws(() => validatePostHistoryOpts({ limit: 1.5 }), /Invalid limit/);
});

test('validatePostHistoryOpts: negative offset rejected', () => {
  assert.throws(() => validatePostHistoryOpts({ offset: -1 }), /Invalid offset/);
  assert.throws(() => validatePostHistoryOpts({ offset: 1.5 }), /Invalid offset/);
});

test('validatePostHistoryOpts: non-object opts rejected', () => {
  assert.throws(() => validatePostHistoryOpts('opts'), /Invalid postHistory opts/);
  assert.throws(() => validatePostHistoryOpts([]), /Invalid postHistory opts/);
  assert.throws(() => validatePostHistoryOpts(42), /Invalid postHistory opts/);
});

test('validatePostHistoryOpts: valid platform forwarded', () => {
  const out = validatePostHistoryOpts({ platform: 'instagram' });
  assert.strictEqual(out.platform, 'instagram');
});

test('validatePostHistoryOpts: invalid platform rejected', () => {
  assert.throws(() => validatePostHistoryOpts({ platform: 'notaplatform' }), /Invalid platform/);
  assert.throws(() => validatePostHistoryOpts({ platform: 'INSTAGRAM' }), /Invalid platform/);
});

// 3.5 — multi-select platform filter: `platform` may also be an ARRAY of keys.
test('validatePostHistoryOpts: platform array forwarded (each element validated)', () => {
  const out = validatePostHistoryOpts({ platform: ['instagram', 'tiktok', 'instagram_2'] });
  assert.deepEqual(out.platform, ['instagram', 'tiktok', 'instagram_2'], 'valid array passes through');
});

test('validatePostHistoryOpts: empty platform array is accepted (= show all)', () => {
  assert.deepEqual(validatePostHistoryOpts({ platform: [] }), { platform: [] }, 'empty array forwarded as-is');
});

test('validatePostHistoryOpts: an array with an invalid platform element is rejected', () => {
  assert.throws(() => validatePostHistoryOpts({ platform: ['instagram', 'notaplatform'] }), /Invalid platform/);
  assert.throws(() => validatePostHistoryOpts({ platform: ['INSTAGRAM'] }), /Invalid platform/);
});

test('validatePostHistoryOpts: a non-string array element is rejected', () => {
  assert.throws(() => validatePostHistoryOpts({ platform: ['instagram', 42] }), /Invalid platform/);
  assert.throws(() => validatePostHistoryOpts({ platform: [null] }), /Invalid platform/);
});

test('validatePostHistoryOpts: an oversized platform array is rejected (length cap)', () => {
  const tooMany = Array.from({ length: 21 }, () => 'instagram');
  assert.throws(() => validatePostHistoryOpts({ platform: tooMany }), /Too many platforms/);
  // Exactly 20 is allowed.
  const twenty = Array.from({ length: 20 }, () => 'instagram');
  assert.doesNotThrow(() => validatePostHistoryOpts({ platform: twenty }));
});

test('validatePostHistoryOpts: non-empty q forwarded (trimmed)', () => {
  assert.strictEqual(validatePostHistoryOpts({ q: 'naruto' }).q, 'naruto');
  // Surrounding whitespace is stripped, mirroring the adapter/read model.
  assert.strictEqual(validatePostHistoryOpts({ q: '  naruto  ' }).q, 'naruto');
});

test('validatePostHistoryOpts: empty/whitespace/null/absent q dropped (no filter)', () => {
  assert.deepEqual(validatePostHistoryOpts({ q: '' }), {});
  assert.deepEqual(validatePostHistoryOpts({ q: '   ' }), {});
  assert.deepEqual(validatePostHistoryOpts({ q: null }), {});
  assert.deepEqual(validatePostHistoryOpts({}), {});
});

test('validatePostHistoryOpts: non-string q rejected', () => {
  assert.throws(() => validatePostHistoryOpts({ q: 42 }), /Invalid postHistory q/);
  assert.throws(() => validatePostHistoryOpts({ q: ['naruto'] }), /Invalid postHistory q/);
  assert.throws(() => validatePostHistoryOpts({ q: {} }), /Invalid postHistory q/);
});

test('validatePostHistoryOpts: overlong q truncated to 200 chars', () => {
  const out = validatePostHistoryOpts({ q: 'x'.repeat(500) });
  assert.strictEqual(out.q.length, 200);
});

// validateCalendarOpts tests removed (P6-Z) — see removal note near the top
// of this file.

// ---------------------------------------------------------------------------
// validatePostId (3.5 rewrite — post-detail channel, D3)
// ---------------------------------------------------------------------------

// 1.6-C: withHistory opt-in (boolean only; true forwarded, defaults omitted).
test('validatePostHistoryOpts: withHistory true is forwarded', () => {
  assert.deepEqual(validatePostHistoryOpts({ withHistory: true }), { withHistory: true });
  const out = validatePostHistoryOpts({ limit: 400, offset: 0, sort: 'recent', withHistory: true });
  assert.deepEqual(out, { limit: 400, offset: 0, sort: 'recent', withHistory: true });
});

test('validatePostHistoryOpts: withHistory false/null/absent collapse to the default (omitted)', () => {
  assert.deepEqual(validatePostHistoryOpts({ withHistory: false }), {});
  assert.deepEqual(validatePostHistoryOpts({ withHistory: null }), {});
  assert.deepEqual(validatePostHistoryOpts({ withHistory: undefined }), {});
  assert.ok(!('withHistory' in validatePostHistoryOpts({ limit: 10 })));
});

test('validatePostHistoryOpts: non-boolean withHistory rejected', () => {
  for (const bad of ['true', 1, 0, 'yes', {}, [], [true]]) {
    assert.throws(() => validatePostHistoryOpts({ withHistory: bad }), /Invalid postHistory withHistory/,
      `rejects ${JSON.stringify(bad)}`);
  }
});

test('validatePostId: accepts a positive integer', () => {
  assert.strictEqual(validatePostId(1), 1);
  assert.strictEqual(validatePostId(987654), 987654);
});

test('validatePostId: rejects zero, negatives, floats, strings, null', () => {
  assert.throws(() => validatePostId(0), /positive integer/);
  assert.throws(() => validatePostId(-3), /positive integer/);
  assert.throws(() => validatePostId(1.5), /positive integer/);
  assert.throws(() => validatePostId('1'), /positive integer/);
  assert.throws(() => validatePostId(null), /positive integer/);
  assert.throws(() => validatePostId(undefined), /positive integer/);
});
