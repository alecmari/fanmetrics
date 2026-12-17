// 2026-09-24 optimize-16 C2 — ONE compact-number ladder app-wide.
//
// lib.js's formatCompactNumber / formatPostNumber and adapters/_shared/format.js's
// compact() used to be two ladders (uppercase K + null→"0" vs lowercase k +
// null→null). They are now one implementation (lib.js) with one honest null
// contract: absent input returns `null`, never "0"; a genuine 0 prints "0".
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.join(__dirname, '..', 'renderer', 'social');
const load = (rel) => import(pathToFileURL(path.join(ROOT, rel)).href);

test('formatCompactNumber: genuine zero prints "0"', async () => {
  const { formatCompactNumber } = await load('lib.js');
  assert.equal(formatCompactNumber(0), '0');
  assert.equal(formatCompactNumber('0'), '0');
});

test('formatCompactNumber: absent / non-finite input is null, never "0"', async () => {
  const { formatCompactNumber } = await load('lib.js');
  for (const v of [null, undefined, NaN, Infinity, -Infinity, '', '   ', 'abc', false, true, [], {}]) {
    assert.equal(formatCompactNumber(v), null, `input ${String(v)} must be null`);
  }
});

test('formatCompactNumber: the ladder (uppercase K, 2dp at M/B, trailing zeros trimmed)', async () => {
  const { formatCompactNumber } = await load('lib.js');
  // 2026-09-25 optimize-16 w0b (u06 format kernel): uppercase K (DESIGN-1.6 §4.2), was lowercase k.
  const cases = [
    [999, '999'],
    [1000, '1K'],
    [1500, '1.5K'],
    [18400, '18.4K'],
    [123456, '123.5K'],
    [999_949, '999.9K'],
    [999_950, '1M'], // never "1000K"
    [1_240_000, '1.24M'],
    [10_000_000, '10M'], // integer zeros are NOT trimmed
    [999_994_999, '999.99M'],
    [999_995_000, '1B'], // never "1000M"
    [1_240_000_000, '1.24B'],
    [9_999_999_999, '10B'],
    ['2500', '2.5K'], // numeric strings are numbers
  ];
  for (const [input, want] of cases) assert.equal(formatCompactNumber(input), want, `${input}`);
});

test('formatCompactNumber: negatives compact symmetrically', async () => {
  const { formatCompactNumber } = await load('lib.js');
  // 2026-09-25 optimize-16 w0b (u06 format kernel): uppercase K.
  // 2026-09-25 optimize-16 w0b (u06 fix round): the minus is U+2212 through lib.js too (DESIGN-1.6 §4.2).
  assert.equal(formatCompactNumber(-5), '\u22125');
  assert.equal(formatCompactNumber(-1500), '\u22121.5K');
  assert.equal(formatCompactNumber(-1_240_000), '\u22121.24M');
  assert.equal(formatCompactNumber(-2_000_000_000), '\u22122B');
});

test('format.js compact() is the same implementation as lib.js formatCompactNumber', async () => {
  const { formatCompactNumber } = await load('lib.js');
  const { compact } = await load('adapters/_shared/format.js');
  for (const v of [0, null, undefined, NaN, 999, 1000, 18400, 999_950, 1_240_000, 1_240_000_000, -1500, '12']) {
    assert.equal(compact(v), formatCompactNumber(v), `parity at ${String(v)}`);
  }
});

test('formatPostNumber: full commas under 10,000, the shared ladder above, same null contract', async () => {
  const { formatPostNumber, formatCompactNumber } = await load('lib.js');
  assert.equal(formatPostNumber(0), '0');
  assert.equal(formatPostNumber(999), '999');
  assert.equal(formatPostNumber(1453), '1,453');
  assert.equal(formatPostNumber(9999), '9,999');
  // 2026-09-25 optimize-16 w0b (u06 format kernel): uppercase K.
  // 2026-09-25 optimize-16 w0b (u06 fix round): U+2212 minus.
  assert.equal(formatPostNumber(-9999), '\u22129,999');
  assert.equal(formatPostNumber(10_000), '10K');
  assert.equal(formatPostNumber(25_900), '25.9K');
  for (const v of [10_000, 25_900, 1_240_000, 9_999_999_999, -25_900]) {
    assert.equal(formatPostNumber(v), formatCompactNumber(v), `parity at ${v}`);
  }
  for (const v of [null, undefined, NaN, '', 'x']) {
    assert.equal(formatPostNumber(v), null, `input ${String(v)} must be null`);
  }
});

// 1.9 Plan A: the two post-drawer cases went with layout/post-drawer.js
// (unreachable, removed).
