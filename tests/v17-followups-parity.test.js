'use strict';

// 1.7 D19 — THE pitch follow-up rule lives in electron/shared/followups.js
// (main: the Friday digest) and its ESM twin renderer/social/adapters/
// followups-rule.js (the Pitching screen). Same inputs, same answers; the
// Pitching model's age words are unchanged by the move.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');
const cjs = require('../electron/shared/followups');

const esmUrl = pathToFileURL(path.join(__dirname, '..', 'renderer', 'social', 'adapters', 'followups-rule.js')).href;

const DAYS = [null, undefined, NaN, -3, 0, 1, 2, 13, 14, 29, 30, 31, 59, 60, 90, 91, 119, 120, 121, 365, 1000, '30'];
const BAND_KEYS = ['over_90', '60_90', '30_60', 'under_30', 'date_future', 'date_unknown', 'nope', '__proto__', 'toString'];

test('the CJS rule and its ESM twin agree on every input', async () => {
  const esm = await import(esmUrl);
  assert.equal(esm.FOLLOW_UP_AFTER_DAYS, cjs.FOLLOW_UP_AFTER_DAYS);
  assert.deepEqual({ ...esm.BAND_MIN_DAYS }, { ...cjs.BAND_MIN_DAYS });
  for (const d of DAYS) {
    assert.equal(esm.followUpDue(d), cjs.followUpDue(d), `followUpDue(${d})`);
    if (typeof d === 'number' && Number.isFinite(d) || d == null) assert.equal(esm.pitchAgeBand(d), cjs.pitchAgeBand(d), `pitchAgeBand(${d})`);
  }
  for (const k of BAND_KEYS) assert.equal(esm.bandIsDue(k), cjs.bandIsDue(k), `bandIsDue(${k})`);
  const bands = [
    [], null,
    [{ key: 'over_90', label: 'Over 90 days', count: 2 }, { key: '30_60', label: '30–60 days', count: 1 }, { key: 'under_30', count: 5 }, { key: 'date_unknown', count: 9 }],
    [{ key: 'under_30', count: 5 }, { key: '60_90', label: '60–90 days', count: '3' }, { key: 'date_future', count: 1 }],
  ];
  for (const b of bands) assert.deepEqual(esm.dueFromBands(b), cjs.dueFromBands(b));
});

test('the rule: 30 days or more is due; undated and future never', () => {
  assert.equal(cjs.followUpDue(29), false);
  assert.equal(cjs.followUpDue(30), true);
  assert.equal(cjs.followUpDue(null), false);
  assert.equal(cjs.bandIsDue('date_unknown'), false);
  assert.equal(cjs.bandIsDue('date_future'), false);
  assert.equal(cjs.bandIsDue('30_60'), true);
  assert.equal(cjs.bandIsDue('under_30'), false);
  assert.deepEqual(cjs.dueFromBands([{ key: 'over_90', label: 'Over 90 days', count: 2 }, { key: 'date_unknown', count: 9 }]), { due: 2, oldestLabel: 'Over 90 days' });
});

test('the Pitching age words are the ones the screen printed before the move', async () => {
  const esm = await import(esmUrl);
  const expected = {
    0: 'Pitched today', 1: 'Pitched yesterday', 2: 'Pitched 2 days ago', 13: 'Pitched 13 days ago',
    14: 'Pitched 2 weeks ago', 119: 'Pitched 17 weeks ago', 120: 'Pitched 3 months ago', 400: 'Pitched 13 months ago',
  };
  for (const [d, words] of Object.entries(expected)) assert.equal(esm.pitchAgeBand(Number(d)), words);
  assert.equal(esm.pitchAgeBand(null), null);
});
