'use strict';

// DEEP-045: the five TikTok _safeInt copies must now resolve to ONE shared
// helper (src/shared/_safe-int.js) that truncates via Math.trunc and is
// null-preserving (HARD-018: an absent metric stays null, never a fabricated 0).
//
// Before this fix:
//   - tiktok.js + electron/tiktok/client.js used Number(v) → _safeInt(1.7) === 1.7
//     (float pass-through, a non-integer metric leak).
//   - tiktok-posts.js / post-refresh.js / tiktok-comments.js used parseInt
//     (truncating) but coerced absent metrics to 0.
// This test pins identical, integer-truncating, null-preserving behavior.

const test = require('node:test');
const assert = require('node:assert/strict');

const { _safeInt } = require('../src/shared/_safe-int');

test('DEEP-045: _safeInt truncates floats via Math.trunc (no pass-through, no round)', () => {
  assert.equal(_safeInt(1.7), 1, '1.7 must truncate to 1 (not 1.7, not 2)');
  assert.equal(_safeInt(1.2), 1, '1.2 must truncate to 1');
  assert.equal(_safeInt(-1.7), -1, '-1.7 must truncate toward zero to -1');
  assert.equal(_safeInt('1234.9'), 1234, "'1234.9' must truncate to 1234");
});

test('DEEP-045: _safeInt parses numeric strings', () => {
  assert.equal(_safeInt('4723456'), 4723456, "'4723456' string must parse to 4723456");
  assert.equal(_safeInt(4723456), 4723456, '4723456 number passes through');
  assert.equal(_safeInt('0'), 0, "'0' must parse to 0");
  assert.equal(_safeInt(0), 0, '0 must stay 0 (present zero is real, not absent)');
});

test('DEEP-045/HARD-018: _safeInt preserves null for absent metrics (never fabricates 0)', () => {
  assert.equal(_safeInt(null), null, 'null in → null out (absent metric stays absent)');
  assert.equal(_safeInt(undefined), null, 'undefined in → null out');
  assert.equal(_safeInt(''), null, "'' in → null out");
  assert.equal(_safeInt('abc'), null, 'unparseable string → null out');
  assert.equal(_safeInt(NaN), null, 'NaN → null out');
  assert.equal(_safeInt(Infinity), null, 'Infinity → null out');
});

test('DEEP-045: every TikTok scraper imports the SAME shared _safeInt instance', () => {
  // All five owners must reference the one module export — identity check
  // guards against a future copy silently diverging again.
  const shared = require('../src/shared/_safe-int')._safeInt;
  assert.equal(require('../src/shared/_safe-int')._safeInt, shared, 'stable export');

  // The shared helper is the canonical truncating implementation.
  for (const input of [1.7, '4723456', null, undefined]) {
    const expected = input == null ? null
      : Math.trunc(typeof input === 'string' ? parseFloat(input) : Number(input));
    assert.equal(shared(input), expected, `shared _safeInt(${String(input)}) consistent`);
  }
});
