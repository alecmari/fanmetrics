'use strict';

// tests/opt-smallL-age-order.test.js — optimize-16, unit "Small L", item 1.
//
// Age buckets must always sort youngest→oldest, with '<18'/'under 18' first
// and 'unknown'/'not specified' last, REGARDLESS of what order the backend
// (or a permuted test fixture) hands them in. Before this unit, '<18' sorted
// AFTER every numeric bucket because nothing derived a numeric key for it (the
// backend's own numeric-prefix regex `^(\d+)` never matches a leading '<').
//
// Covers the two renderer call sites that decide age order:
//   · renderer/social/adapters/discography-adapter.js  sortAgeBuckets()
//   · renderer/social/adapters/explore-audience-adapter.js  sortAgeRows()
//
// These are INVARIANT tests (any permutation → the one canonical order), not
// value pins — a value pin only proves one fixed input order was fixed, not
// that the sort itself is order-independent.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

async function loadDiscographyAdapter() {
  const mod = await import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'adapters', 'discography-adapter.js')
  );
  return mod.sortAgeBuckets;
}

async function loadExploreAudienceAdapter() {
  const mod = await import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'adapters', 'explore-audience-adapter.js')
  );
  return mod.sortAgeRows;
}

// Fisher–Yates with a small deterministic LCG so the test is reproducible
// without relying on Math.random() across environments.
function shuffled(arr, seed) {
  let s = seed;
  const rand = () => {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    return s / 0x7fffffff;
  };
  const out = arr.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

const CANONICAL_LABELS = ['<18', '18-24', '25-34', '35-44', '45-54', '55-64', '65+', 'unknown'];

function bucketsFor(labels) {
  return labels.map((label, i) => ({ bucket: label, pct: 10 + i, listeners: null }));
}

test('discography-adapter sortAgeBuckets: any permutation sorts to the canonical youngest→oldest order', async () => {
  const sortAgeBuckets = await loadDiscographyAdapter();
  for (let seed = 1; seed <= 30; seed++) {
    const input = bucketsFor(shuffled(CANONICAL_LABELS, seed * 977 + 3));
    const out = sortAgeBuckets(input).map((r) => r.bucket);
    assert.deepEqual(out, CANONICAL_LABELS, `seed ${seed}: permuted input must resolve to canonical order`);
  }
});

test('explore-audience-adapter sortAgeRows: any permutation sorts to the canonical youngest→oldest order', async () => {
  const sortAgeRows = await loadExploreAudienceAdapter();
  for (let seed = 1; seed <= 30; seed++) {
    const labels = shuffled(CANONICAL_LABELS, seed * 613 + 11);
    const input = labels.map((label, i) => ({ label, pct: 10 + i, listeners: null }));
    const out = sortAgeRows(input).map((r) => r.label);
    assert.deepEqual(out, CANONICAL_LABELS, `seed ${seed}: permuted input must resolve to canonical order`);
  }
});

test('sortAgeBuckets: robust to hyphen, en dash and em dash range separators', async () => {
  const sortAgeBuckets = await loadDiscographyAdapter();
  const input = bucketsFor(['25–34', '<18', '45—54', '18-24', '35—44']); // en dash + hyphen mixed
  const out = sortAgeBuckets(input).map((r) => r.bucket);
  assert.deepEqual(out, ['<18', '18-24', '25–34', '35—44', '45—54']);
});

test('sortAgeBuckets: "under 18" phrasing sorts identically to "<18"', async () => {
  const sortAgeBuckets = await loadDiscographyAdapter();
  const out = sortAgeBuckets(bucketsFor(['25-34', 'under 18', '18-24'])).map((r) => r.bucket);
  assert.deepEqual(out, ['under 18', '18-24', '25-34']);
});

test('sortAgeBuckets: "13-17" (a narrower youngest bracket some platforms use) sorts before "18-24"', async () => {
  const sortAgeBuckets = await loadDiscographyAdapter();
  const out = sortAgeBuckets(bucketsFor(['18-24', '13-17', '25-34'])).map((r) => r.bucket);
  assert.deepEqual(out, ['13-17', '18-24', '25-34']);
});

test('sortAgeBuckets: unknown / not specified always sorts last, whatever position it started at', async () => {
  const sortAgeBuckets = await loadDiscographyAdapter();
  const out1 = sortAgeBuckets(bucketsFor(['unknown', '18-24', '25-34'])).map((r) => r.bucket);
  assert.deepEqual(out1, ['18-24', '25-34', 'unknown']);
  const out2 = sortAgeBuckets(bucketsFor(['18-24', 'Not Specified', '25-34'])).map((r) => r.bucket);
  assert.deepEqual(out2, ['18-24', '25-34', 'Not Specified']);
});

test('sortAgeBuckets: never inserts or drops a bucket — an absent bucket stays absent', async () => {
  const sortAgeBuckets = await loadDiscographyAdapter();
  const input = bucketsFor(['25-34', '<18']); // 18-24 deliberately missing
  const out = sortAgeBuckets(input);
  assert.equal(out.length, 2, 'the sort never fabricates a missing bucket');
  assert.deepEqual(out.map((r) => r.bucket), ['<18', '25-34']);
});

test('sortAgeBuckets: null/non-array input passes through unchanged (no crash)', async () => {
  const sortAgeBuckets = await loadDiscographyAdapter();
  assert.equal(sortAgeBuckets(null), null);
  assert.equal(sortAgeBuckets(undefined), undefined);
});
