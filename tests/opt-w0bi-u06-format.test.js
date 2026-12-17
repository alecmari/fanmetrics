'use strict';

// opt-w0bi-u06-format.test.js — optimize-16 wave 0b integration (w0bi,
// 2026-09-25): the format kernel's second-verifier findings.
//   · fmtRatio leaked exponent notation ("1e-9×");
//   · axis ticks printed the year on EVERY tick for prior-year data ("Sep 25,
//     2025" × 7) and the month form printed "May 2026" on every tick — the
//     year now prints only at a year boundary (fmtAxisTicks / axisDateLabels),
//     and a standalone month label follows the same-year rule (fmtMonth);
//   · the post-detail capture label kept its day on the UTC clock of the UTC
//     time appended to it (pinned in tests/post-detail-interactions.test.js).
// The minus-glyph sweep's ratchet lives in tests/opt-w0bi-sweep-ratchet.test.js.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', 'renderer', 'social');
const load = (rel) => import('file://' + path.join(ROOT, rel));

test('w0bi u06 · fmtRatio never prints exponent notation', async () => {
  const K = await load('lib/passport-format.js');
  assert.equal(K.fmtRatio(1e-9), '<0.01×');
  assert.equal(K.fmtRatio(0.004), '<0.01×');
  assert.equal(K.fmtRatio(0.0123), '0.012×');
  assert.equal(K.fmtRatio(0.47), 'about half');
  assert.equal(K.fmtRatio(3), '3.0×');
  assert.equal(K.fmtRatio(12.3), '12×');
  assert.equal(K.fmtRatio(220.4), '220×');
  assert.equal(K.fmtRatio(1234.5), '1,200×');
  for (const r of [1e-12, 1e-7, 0.009, 0.05, 0.5, 5, 50, 5e5, 1e9]) {
    assert.doesNotMatch(K.fmtRatio(r), /e[+-]?\d/, `${r} prints no exponent`);
  }
  assert.equal(K.fmtRatio(null), '—');
  assert.equal(K.fmtRatio(-2), '—');
});

test('w0bi u06 · axis ticks: the year only at a year boundary, never on every tick', async () => {
  const K = await load('lib/passport-format.js');
  const lib = await load('lib.js');
  const cy = { currentYear: 2026 };
  // All in the current year: no year anywhere.
  assert.deepEqual(K.fmtAxisTicks(['2026-09-01', '2026-09-08', '2026-09-15'], cy), ['Sep 1', 'Sep 8', 'Sep 15']);
  // All in a past year: the year once, on the first tick (was on all seven).
  const past = ['2025-08-04', '2025-08-18', '2025-09-01', '2025-09-15', '2025-09-25'];
  const lp = K.fmtAxisTicks(past, cy);
  assert.deepEqual(lp, ['Aug 4, 2025', 'Aug 18', 'Sep 1', 'Sep 15', 'Sep 25']);
  assert.equal(lp.filter((l) => /\d{4}/.test(l)).length, 1);
  // Across a year boundary: the first tick, then the first tick of the new year.
  assert.deepEqual(K.fmtAxisTicks(['2025-12-14', '2025-12-28', '2026-01-04', '2026-01-11'], cy),
    ['Dec 14, 2025', 'Dec 28', 'Jan 4, 2026', 'Jan 11']);
  // Month ticks: "Nov 2025", "Dec", "Jan 2026", "Feb" — not "… 2026" on each.
  assert.deepEqual(K.fmtAxisTicks(['2025-11-01', '2025-12-01', '2026-01-01', '2026-02-01', '2026-03-01'], { ...cy, unit: 'month' }),
    ['Nov 2025', 'Dec', 'Jan 2026', 'Feb', 'Mar']);
  assert.deepEqual(K.fmtAxisTicks(['2026-03-01', '2026-06-01'], { ...cy, unit: 'month' }), ['Mar', 'Jun']);
  // An instant is on its Central day, like every other label.
  assert.deepEqual(K.fmtAxisTicks(['2026-09-20T03:00:00Z'], cy), ['Sep 19']);
  // lib.js axisDateLabels is the delegate every thinned axis uses.
  assert.deepEqual(lib.axisDateLabels(past, false, {}), K.fmtAxisTicks(past, {}));
  assert.deepEqual(lib.axisDateLabels(['nope', '2026-09-01'], false), ['nope', 'Sep 1'], 'an unreadable date keeps its slot');
  // A standalone month LABEL follows the same-year rule.
  assert.equal(K.fmtMonth('2025-05-12', cy), 'May 2025');
  assert.equal(K.fmtMonth('2026-05-12', cy), 'May');
});


test('w0bi u06 · explore chart-axis ticks for prior-year data carry the year once', async () => {
  const { buildXLabels } = await load('screens/explore/chart-axis.js');
  const dates = [];
  for (let d = Date.UTC(2025, 5, 2); d <= Date.UTC(2025, 8, 29); d += 7 * 86400000) dates.push(new Date(d).toISOString().slice(0, 10));
  const { labels } = buildXLabels(dates, false);
  assert.ok(labels.length >= 2 && labels.length <= 7);
  assert.match(labels[0], /, 2025$/);
  assert.equal(labels.slice(1).filter((l) => /\d{4}$/.test(l)).length, 0, labels.join(' | '));
});
