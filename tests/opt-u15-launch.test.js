'use strict';
// U15 (2026-09-24 optimize-16) — "How did each release start?" launch curves:
// day-0 alignment, late-capture releases, left-out services, the median.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const EXPLORE = path.resolve(__dirname, '..', 'renderer', 'social', 'screens', 'explore');
const imp = (rel) => import('file://' + path.resolve(EXPLORE, rel));

const DAY = 86400000;
const iso = (base, d) => new Date(Date.parse(base + 'T00:00:00Z') + d * DAY).toISOString();
// A release captured on `days` (relative to its date) with a per-service cumulative.
function rel(id, date, days, services) {
  return {
    id, title: id, date, unread: false,
    dates: days.map((d) => iso(date, d)),
    series: services.map(([platformKey, fn]) => ({ platformKey, points: days.map(fn) })),
  };
}

test('launchCurve: aligned at release day; a late capture starts late and says so', async () => {
  const { launchCurve } = await imp('families/launch.js');
  const early = launchCurve(rel('A', '2026-01-02', [1, 8, 15], [['spotify', (d) => d * 100]]), 56);
  assert.equal(early.status, 'drawn');
  assert.equal(early.startDay, 1);
  assert.equal(early.lateStart, false);
  assert.deepEqual(early.points.map((p) => [p.day, p.value]), [[1, 100], [8, 800], [15, 1500]]);
  const late = launchCurve(rel('B', '2026-01-02', [30, 37, 44], [['spotify', (d) => 5000 + d]]), 56);
  assert.equal(late.startDay, 30);
  assert.equal(late.lateStart, true, 'never back-filled to day 0');
  assert.equal(late.points[0].day, 30);
});

test('launchCurve: a service first captured after the window is left out, not added as a jump', async () => {
  const { launchCurve } = await imp('families/launch.js');
  const c = launchCurve(rel('A', '2026-01-02', [3, 10, 17, 90], [
    ['spotify', (d) => d * 10],
    ['youtubemusic', (d) => (d >= 90 ? 900 : null)],
  ]), 56);
  assert.deepEqual(c.leftOut, ['youtubemusic']);
  assert.deepEqual(c.points.map((p) => p.value), [30, 100, 170]);
});

test('launchCurve: services joining inside the window → the line starts when all are in', async () => {
  const { launchCurve } = await imp('families/launch.js');
  const c = launchCurve(rel('A', '2026-01-02', [3, 10, 17], [
    ['spotify', (d) => d * 10],
    ['applemusic', (d) => (d >= 10 ? 1000 : null)],
  ]), 56);
  assert.equal(c.startDay, 10);
  assert.deepEqual(c.points.map((p) => [p.day, p.value]), [[10, 1100], [17, 1170]]);
});

test('launchCurve: not out yet, too thin, unread', async () => {
  const { launchCurve } = await imp('families/launch.js');
  assert.equal(launchCurve(rel('F', '2026-11-13', [-40, -10], [['spotify', () => 5]]), 84).status, 'notOut');
  assert.equal(launchCurve(rel('T', '2026-01-02', [3], [['spotify', () => 5]]), 84).status, 'thin');
  assert.equal(launchCurve({ id: 'U', date: '2026-01-02', unread: true }, 84).status, 'unread');
});

test('valueAtMark: the reading on the day, or the line between readings at most 21 days apart', async () => {
  const { valueAtMark } = await imp('families/launch.js');
  const pts = [{ day: 3, value: 30 }, { day: 10, value: 100 }, { day: 40, value: 400 }];
  assert.equal(valueAtMark(pts, 1), 70, 'interpolated between day 3 and day 10');
  assert.equal(valueAtMark([{ day: 7, value: 5 }, { day: 30, value: 9 }], 1), 5, 'on the day');
  assert.equal(valueAtMark(pts, 3), null, 'a 30-day gap gives no value');
  assert.equal(valueAtMark(pts, 8), null, 'never extrapolated past the last reading');
});

test('launchVM + answer: latest vs the median of OTHER releases captured from launch', async () => {
  const { launchVM, launchAnswer } = await imp('families/launch.js');
  const days = [0, 7, 14, 21, 28, 35, 42, 49, 56];
  const raw = {
    unread: false, catalogSize: 6, capped: 0, noDate: 1,
    releases: [
      rel('Newest', '2026-06-01', days.slice(0, 5), [['spotify', (d) => d * 50]]),
      rel('P1', '2026-03-01', days, [['spotify', (d) => d * 100]]),
      rel('P2', '2026-01-01', days, [['spotify', (d) => d * 200]]),
      rel('P3', '2025-10-01', days, [['spotify', (d) => d * 300]]),
      rel('Late', '2025-06-01', [30, 37, 44, 51], [['spotify', (d) => 99999 + d]]),
      rel('Future', '2026-12-01', [-3], [['spotify', () => 1]]),
    ],
  };
  const v = launchVM(raw, { launch: { weeks: '8' } });
  assert.equal(v.latest.id, 'Newest', 'the newest release that is OUT');
  assert.equal(v.counts.notOut, 1);
  assert.equal(v.counts.lateStart, 1);
  // Median at week 4 (day 28) over P1/P2/P3 = 5600 — Late is drawn but kept out.
  assert.equal(v.median.find((m) => m.week === 4).value, 200 * 28);
  assert.deepEqual(v.compare, { week: 4, latest: 50 * 28, median: 200 * 28, n: 3, pct: -75 });
  const ans = launchAnswer(raw, { launch: { weeks: '8' } });
  assert.equal(ans.kind, 'value');
  // 2026-09-25 optimize-16 w0bi: kernel fmtPct (U+2212, one decimal)
  assert.equal(ans.sentence, 'Newest reached 1,400 streams by week 4 — 75.0% behind the catalog median');
  assert.match(ans.unit, /median of 3 earlier releases: 5,600/);
});

test('launchAnswer: honest unanswerables', async () => {
  const { launchAnswer } = await imp('families/launch.js');
  assert.equal(launchAnswer({ unread: true }, null).kind, 'unanswerable');
  const lateLatest = launchAnswer({
    unread: false, releases: [rel('L', '2026-01-01', [60, 67], [['spotify', (d) => d]])],
  }, { launch: { weeks: '8' } });
  assert.equal(lateLatest.kind, 'unanswerable');
  assert.match(lateLatest.why, /day 60/);
});

test('render: a day-aligned chart (no calendar link), escaped titles, the registry knows the family', async () => {
  await imp('index.js').catch(() => null);
  const { renderLaunchBody } = await imp('families/launch.js');
  const days = [1, 8, 15, 22];
  const raw = {
    unread: false, catalogSize: 2, capped: 0, noDate: 0,
    releases: [
      rel('<b>New</b>', '2026-06-01', days, [['spotify', (d) => d * 10]]),
      rel('Old', '2026-01-01', days, [['spotify', (d) => d * 20]]),
    ],
  };
  const html = renderLaunchBody({ families: { launch: raw } }, { exploreParams: { launch: { weeks: '8' } } });
  assert.match(html, /class="linechart"/);
  assert.ok(!html.includes('data-link-dates'), 'days since release are not calendar days');
  assert.ok(!html.includes('<b>New</b>'));
  const fam = await imp('families.js');
  const inv = fam.familyById('launch');
  assert.ok(inv, 'registered in INV');
  assert.equal(fam.paramOptions('launch', 'weeks').length, 2);
  const { FAMILY_LOADERS } = await imp('rerun.js');
  assert.equal(typeof FAMILY_LOADERS.launch, 'function');
});
