'use strict';

// tests/pitch-cost-copy.test.js — 2026-09-30 optimize-16. A missing pitch cost
// is never 0: the Music pitch ROI VM says "No credit cost recorded" when the
// read carries no spend, and keeps "0 credits" only for a real recorded 0.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const url = (rel) => 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel);

test('pitch ROI: a missing credit spend reads "No credit cost recorded", never "0 credits"', async () => {
  const { formatPitchRoiVM } = await import(url('screens/music/pitch-roi.js'));
  for (const costs of [{}, { creditsSpent: null }, { creditsSpent: undefined }, null]) {
    const vm = formatPitchRoiVM({ funnel: { submitted: 3 }, costs });
    assert.equal(vm.costs.creditsSpentLabel, 'No credit cost recorded');
    assert.ok(!/0 credits/.test(vm.costs.creditsSpentLabel));
  }
});

test('pitch ROI: a real recorded 0 stays "0 credits"; real values keep their unit', async () => {
  const { formatPitchRoiVM } = await import(url('screens/music/pitch-roi.js'));
  assert.equal(formatPitchRoiVM({ funnel: { submitted: 1 }, costs: { creditsSpent: 0 } }).costs.creditsSpentLabel, '0 credits');
  assert.equal(formatPitchRoiVM({ funnel: { submitted: 1 }, costs: { creditsSpent: 1 } }).costs.creditsSpentLabel, '1 credit');
  assert.equal(formatPitchRoiVM({ funnel: { submitted: 1 }, costs: { creditsSpent: 42 } }).costs.creditsSpentLabel, '42 credits');
});
