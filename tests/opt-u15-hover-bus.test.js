'use strict';
// U15 (2026-09-24 optimize-16) — linked hover: the chart-link bus, the per-chart
// date matching, and lineChart's opt-in (data-iso / data-link-dates).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const COMP = path.resolve(__dirname, '..', 'renderer', 'social', 'components');
const imp = (f) => import('file://' + path.join(COMP, f));

test('bus: subscribers get the day, repeats are swallowed, clear reaches everyone', async () => {
  const { subscribeLinkedHover, publishLinkedHover, clearLinkedHover, currentLinkedHover } = await imp('chart-link.js');
  const seen = [];
  const off = subscribeLinkedHover((e) => seen.push(e.iso));
  const src = {};
  publishLinkedHover('2026-07-01T10:00:00Z', src);
  publishLinkedHover('2026-07-01', src); // same day, same source → swallowed
  publishLinkedHover('2026-07-02', src);
  assert.deepEqual(currentLinkedHover(), { iso: '2026-07-02', source: src });
  clearLinkedHover(src);
  assert.deepEqual(seen, ['2026-07-01', '2026-07-02', null]);
  assert.equal(currentLinkedHover(), null);
  publishLinkedHover('not a date', src); // an unreadable day clears (nothing current → no event)
  off();
  publishLinkedHover('2026-07-03', src);
  assert.equal(seen.length, 3, 'an unsubscribed listener hears nothing');
  clearLinkedHover();
});

test('bus: a stale source cannot clear another chart\'s hover', async () => {
  const { publishLinkedHover, clearLinkedHover, currentLinkedHover } = await imp('chart-link.js');
  const a = {}; const b = {};
  publishLinkedHover('2026-07-05', b);
  clearLinkedHover(a);
  assert.equal(currentLinkedHover().iso, '2026-07-05');
  clearLinkedHover(b);
  assert.equal(currentLinkedHover(), null);
});

test('pickLinkedColumn: each chart answers with its OWN nearest point, within its own spacing', async () => {
  const { pickLinkedColumn } = await imp('chart-link.js');
  const weekly = ['2026-06-01', '2026-06-08', '2026-06-15', '2026-06-22'].map((iso, i) => ({ iso, x: i * 10, hits: [] }));
  assert.equal(pickLinkedColumn(weekly, '2026-06-10').iso, '2026-06-08', 'a daily date finds its week');
  assert.equal(pickLinkedColumn(weekly, '2026-06-29').iso, '2026-06-22', 'one step past the end is still that week');
  assert.equal(pickLinkedColumn(weekly, '2026-07-20'), null, 'far outside the range shows nothing, never an edge readout');
  const daily = ['2026-06-01', '2026-06-02', '2026-06-03'].map((iso, i) => ({ iso, x: i, hits: [] }));
  assert.equal(pickLinkedColumn(daily, '2026-06-05'), null, 'a daily chart only tolerates one day');
  assert.equal(pickLinkedColumn(daily, '2026-06-02').iso, '2026-06-02');
  assert.equal(pickLinkedColumn([], '2026-06-02'), null);
});

test('chart-dates: axis placement on an index axis and a true time axis', async () => {
  const { dateAxis, medianStepDays, nearestDateIdx, isoDay } = await imp('chart-dates.js');
  assert.equal(isoDay('2026-02-30'), '2026-02-30'.slice(0, 10), 'shape check only — day validity is the caller\'s');
  assert.equal(isoDay('Sep 3'), null);
  assert.equal(medianStepDays(['2026-01-01', '2026-01-08', '2026-01-15']), 7);
  assert.equal(nearestDateIdx(['2026-01-01', '2026-01-08'], '2026-01-06', 3), 1);
  assert.equal(nearestDateIdx(['2026-01-01', '2026-01-08'], '2026-01-20', 3), -1);
  const ax = dateAxis({ dates: ['2026-01-01', '2026-01-08', '2026-01-15'], xAt: (i) => 100 + i * 100 });
  assert.equal(ax.xOf('2026-01-08'), 200);
  assert.ok(Math.abs(ax.xOf('2026-01-04') - (100 + 100 * 3 / 7)) < 1e-9, 'between two weeks by time');
  assert.equal(ax.xOf('2026-01-20'), null, 'outside the range → not placed');
  assert.ok(ax.xOfExtended('2026-01-22') > 300, 'the pace line may extrapolate');
  const lin = dateAxis({ domain: { start: '2026-01-01', end: '2026-01-11' }, padL: 0, plotW: 100 });
  assert.equal(lin.xOf('2026-01-06'), 50);
});

test('lineChart: explicit dates → data-iso on every hit + data-link-dates on the svg', async () => {
  const { lineChart } = await imp('chart-lines.js');
  const svg = lineChart({
    series: [{ name: 'Streams', points: [1, 2, 3] }],
    dates: ['2026-06-01', '2026-06-08', '2026-06-15'],
    yMax: 4, yTicks: [0, 2, 4],
  });
  assert.match(svg, /data-link-dates="1"/);
  assert.deepEqual((svg.match(/data-iso="([^"]+)"/g) || []).length, 3);
  assert.match(svg, /data-iso="2026-06-08"/);
});

test('lineChart: ISO pointLabels opt in automatically; a day-0…N axis never does', async () => {
  const { lineChart } = await imp('chart-lines.js');
  const auto = lineChart({
    series: [{ name: 'S', points: [1, 2] }],
    pointLabels: ['2026-06-01T00:00:00Z', '2026-06-02T00:00:00Z'],
    yMax: 3, yTicks: [0, 3],
  });
  assert.match(auto, /data-iso="2026-06-02"/);
  const dayAxis = lineChart({
    series: [{ name: 'S', points: [1, 2], xFracs: [0, 1], pointLabels: ['Day 0', 'Day 7'] }],
    yMax: 3, yTicks: [0, 3],
  });
  assert.ok(!/data-link-dates/.test(dayAxis), 'no calendar, no link');
  assert.ok(!/data-iso/.test(dayAxis));
  assert.match(dayAxis, /data-cl="Day 7"/, 'a series\' own pointLabels reach its hover readout');
});

test('hitTarget: without iso the markup is byte-identical to before', async () => {
  const { hitTarget } = await imp('chart-core.js');
  const plain = hitTarget(10, 20, '5', 'Jun 1', 'S', '#0a7');
  assert.ok(!plain.includes('data-iso'));
  const dated = hitTarget(10, 20, '5', 'Jun 1', 'S', '#0a7', 9, false, null, '2026-06-01');
  assert.equal(dated, plain.replace('></circle>', ' data-iso="2026-06-01"></circle>'));
});

test('lineChart: an xFracs series joins linked hover when the caller declares xDomain', async () => {
  const { lineChart } = await imp('chart-lines.js');
  const svg = lineChart({
    series: [{ name: 'S', points: [1, 2, 3], xFracs: [0, 0.5, 1] }],
    xDomain: { start: '2026-06-01', end: '2026-06-11' },
    yMax: 4, yTicks: [0, 4],
  });
  assert.match(svg, /data-link-dates="1"/);
  assert.match(svg, /data-iso="2026-06-06"/);
});
