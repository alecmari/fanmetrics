'use strict';

// tests/interval-stats-leave-one-out.test.js
//
// PINS THE EQUIVALENCE-CRITICAL SEAM of the drivers hot-path rewrite.
//
// `IS.leaveOneOutRobustScores(values)` exists only to make detectRises' per-
// interval leave-one-out scoring fast: it must be EXACTLY, element for element,
// what the naive `values.map((v, i) => robustScore(v, valuesWithout(i)))` loop
// produced — including the typed `unavailable` strings, the `center`/`scale`
// floats, and the rounded `score`. It is a performance shape, never a new
// statistic, and this file is the proof.
//
// The property check runs a few hundred random samples over the shapes that
// actually break index arithmetic: heavy TIES (leave-one-out by sorted position
// is only safe because equal values are interchangeable), FLAT samples (scale 0
// → 'baseline-variation-unavailable', which must never become an Infinity),
// NON-FINITE entries (which `robustScore` filters out of its sample, so the
// n−1 length assumption fails and the fast path must decline), and the tiny
// n = 1, 2, 3 sizes where the median's even/odd branch flips.

const test = require('node:test');
const assert = require('node:assert');

const IS = require('../electron/v2/read-models/_interval-stats');

// The straightforward computation this is required to reproduce.
function naiveLeaveOneOut(values) {
  return values.map((v, i) => IS.robustScore(
    v,
    values.slice(0, i).concat(values.slice(i + 1)),
  ));
}

function assertSameScores(actual, expected, label) {
  assert.strictEqual(actual.length, expected.length, `${label}: length`);
  for (let i = 0; i < expected.length; i++) {
    // Object.is so a NaN or a -0 can never slip through a loose ===.
    for (const field of ['score', 'center', 'scale', 'n', 'unavailable']) {
      assert.ok(
        Object.is(actual[i][field], expected[i][field]),
        `${label}: [${i}].${field} — got ${actual[i][field]}, want ${expected[i][field]}`,
      );
    }
    assert.deepStrictEqual(
      Object.keys(actual[i]).slice().sort(),
      Object.keys(expected[i]).slice().sort(),
      `${label}: [${i}] key set`,
    );
  }
}

// A fixed PRNG so a failure here is reproducible rather than a Tuesday.
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test('leaveOneOutRobustScores reproduces the naive robustScore loop on random samples', () => {
  const r = rng(20260828);
  let flatSeen = 0;
  let tieSeen = 0;
  for (let trial = 0; trial < 400; trial++) {
    const n = 1 + Math.floor(r() * 40);
    const shape = trial % 4;
    const values = [];
    for (let i = 0; i < n; i++) {
      if (shape === 0) values.push((r() - 0.5) * 1000); // wide continuous
      else if (shape === 1) values.push(Math.round(r() * 3)); // heavy ties
      else if (shape === 2) values.push(Math.sign(r() - 0.5) * Math.log1p(r() * 1e6)); // signedLog-like
      else values.push(7); // perfectly flat
    }
    if (shape === 3) flatSeen++;
    if (shape === 1) tieSeen++;
    assertSameScores(
      IS.leaveOneOutRobustScores(values),
      naiveLeaveOneOut(values),
      `trial ${trial} (n=${n}, shape=${shape})`,
    );
  }
  // The interesting shapes really were exercised, not skipped by arithmetic.
  assert.ok(flatSeen > 50, 'flat samples were exercised');
  assert.ok(tieSeen > 50, 'tie-heavy samples were exercised');
});

test('leaveOneOutRobustScores matches the naive loop at n = 1, 2, 3', () => {
  const cases = [
    [5],
    [5, 5],
    [5, 9],
    [0, 0, 0],
    [1, 2, 3],
    [-4, 0, 4],
    [2, 2, 9],
  ];
  for (const values of cases) {
    assertSameScores(
      IS.leaveOneOutRobustScores(values),
      naiveLeaveOneOut(values),
      `n=${values.length} ${JSON.stringify(values)}`,
    );
  }
});

test('a FLAT sample is a typed unavailable, never an infinite residual', () => {
  const out = IS.leaveOneOutRobustScores([3, 3, 3, 3, 3, 3, 3, 3, 3]);
  for (const s of out) {
    assert.strictEqual(s.unavailable, 'baseline-variation-unavailable');
    assert.strictEqual(s.score, null);
    assert.strictEqual(s.scale, 0);
  }
  assertSameScores(out, naiveLeaveOneOut([3, 3, 3, 3, 3, 3, 3, 3, 3]), 'flat');
});

test('NON-FINITE entries fall back to the naive path rather than mis-indexing', () => {
  const cases = [
    [1, 2, NaN, 4, 5],
    [Infinity, 1, 2, 3],
    [1, 2, 3, -Infinity, 5, 6],
    [NaN, NaN],
    [null, 1, 2, 3].map((v) => (v === null ? NaN : v)),
  ];
  for (const values of cases) {
    assertSameScores(
      IS.leaveOneOutRobustScores(values),
      naiveLeaveOneOut(values),
      `non-finite ${JSON.stringify(values.map(String))}`,
    );
  }
});

test('an empty or non-array input is an empty result, never a throw', () => {
  assert.deepStrictEqual(IS.leaveOneOutRobustScores([]), []);
  assert.deepStrictEqual(IS.leaveOneOutRobustScores(null), []);
  assert.deepStrictEqual(IS.leaveOneOutRobustScores(undefined), []);
});

test('the fast path is exercised at the sizes detectRises actually meets', () => {
  // MIN_COMPARABLE_INTERVALS is 8, and the owner's densest gap bucket holds 552
  // intervals — the size that made the naive loop cost 117 ms.
  const r = rng(552);
  for (const n of [9, 60, 552]) {
    const values = [];
    for (let i = 0; i < n; i++) values.push(Math.sign(r() - 0.3) * Math.log1p(r() * 5000));
    assertSameScores(
      IS.leaveOneOutRobustScores(values),
      naiveLeaveOneOut(values),
      `realistic n=${n}`,
    );
  }
});
