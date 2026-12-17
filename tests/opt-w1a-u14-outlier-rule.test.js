'use strict';

// optimize-16 w1a unit 0.14 (2026-09-25): the report's outlier rule reads the
// one post "vs usual" rule (presentation/post-performance.js, DESIGN-1.6 §4.6).
// The w0-4 contract (tests/opt-w0-4-report-contract.test.js) still holds for
// rows that carry only the read model's legacy `typicalMultiple`.

const test = require('node:test');
const assert = require('node:assert/strict');

const rule = require('../electron/v2/report/outlier-rule');
const { PERF_RULE, BASIS } = require('../electron/v2/read-models/presentation/post-performance');

const sameAge = (ratio) => ({ basis: BASIS.SAME_AGE, ratio });
const agesDiffer = (ratio) => ({ basis: BASIS.AGES_DIFFER, ratio });
const noBase = () => ({ basis: BASIS.NONE, ratio: null });

test('u14 outlier: one threshold, owned by the post rule', () => {
  assert.equal(rule.OUTLIER_MULTIPLE, PERF_RULE.outlierMultiple);
  assert.equal(rule.OUTLIER_MULTIPLE, 2);
  assert.equal(rule.isOutlier(2), true);
  assert.equal(rule.isOutlier(1.99), false);
  assert.equal(rule.isOutlier({ performance: sameAge(2) }), true);
  assert.equal(rule.isOutlier({ performance: noBase(), typicalMultiple: 9 }), false,
    'the one rule wins: no baseline is no multiple, whatever the legacy field says');
});

test('u14 outlier: a legacy typicalMultiple is read as "ages differ", never same-age', () => {
  assert.deepEqual(rule.multipleOf({ typicalMultiple: 3 }), { ratio: 3, basis: BASIS.AGES_DIFFER });
  assert.deepEqual(rule.multipleOf({ typicalMultiple: 3, performance: sameAge(5) }), { ratio: 5, basis: BASIS.SAME_AGE });
  assert.equal(rule.multipleOf({ typicalMultiple: null }), null);
  assert.equal(rule.multipleOf(null), null);
});

test('u14 outlier: counts carry their basis; the w0-4 shape is unchanged', () => {
  const posts = [
    { performance: sameAge(485) },
    { performance: agesDiffer(217) },
    { performance: sameAge(1.3) },
    { typicalMultiple: 2.5 },
    { performance: noBase() },
    {},
  ];
  assert.deepEqual(rule.countOutliers(posts), { outliers: 3, measured: 4, unmeasured: 2 });
  assert.deepEqual(rule.countOutliersByBasis(posts), {
    outliers: 3, measured: 4, unmeasured: 2,
    sameAge: { measured: 2, outliers: 1 },
    agesDiffer: { measured: 2, outliers: 2 },
  });
});

test('u14 outlier: rankByUsual puts every same-age ratio before any ages-differ one', () => {
  const ranked = rule.rankByUsual([
    { id: 'ig-voice', performance: agesDiffer(217.5) },
    { id: 'none-old', performance: noBase(), publishedAt: '2026-09-01' },
    { id: 'fb-voice', performance: sameAge(485.1) },
    { id: 'legacy', typicalMultiple: 40 },
    { id: 'tt', performance: sameAge(34.6) },
    { id: 'none-new', publishedAt: '2026-09-10' },
  ]);
  assert.deepEqual(ranked.map((p) => p.id), ['fb-voice', 'tt', 'ig-voice', 'legacy', 'none-new', 'none-old']);
});

test('u14 outlier: "best post" is the highest same-age ratio, never a fallback', () => {
  const ig = { id: 1651, performance: agesDiffer(217.5) };
  const fb = { id: 1631, performance: sameAge(485.1) };
  const tt = { id: 1644, performance: sameAge(34.6) };
  assert.equal(rule.bestPost([ig, tt, fb]).id, 1631);
  assert.equal(rule.bestPost([ig, { id: 2, typicalMultiple: 900 }]), null);
  assert.equal(rule.bestPost([]), null);
});

test('u14 outlier: attachPerformance joins a loader read by id without mutating rows', () => {
  const rows = [{ id: 1631, typicalMultiple: 20 }, { id: 1651 }, { id: null }];
  const joined = rule.attachPerformance(rows, [{ postId: 1631, ...sameAge(485) }, { postId: 99, ...sameAge(1) }]);
  assert.equal(joined[0].performance.ratio, 485);
  assert.equal(joined[1].performance, undefined);
  assert.equal(rows[0].performance, undefined, 'input rows untouched');
  assert.equal(rule.multipleOf(joined[0]).basis, BASIS.SAME_AGE);
});
