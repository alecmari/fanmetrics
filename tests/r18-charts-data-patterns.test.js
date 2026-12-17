'use strict';

// r18-charts-data-patterns.test.js — release-18 "charts" unit.
// The Apple "Data" kernel patterns on the hand-built SVG bar kit
// (components/chart-bars.js barChart) and the shared gridline cap
// (components/chart-core.js capTicks, used by barChart and lineChart).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

async function loadCharts() {
  return await import('file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'components', 'charts.js'));
}
async function loadCore() {
  return await import('file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'components', 'chart-core.js'));
}

const WEEK = [
  { label: 'Mon', value: 1200 },
  { label: 'Tue', value: 3600 },
  { label: 'Wed', value: 2400 },
  { label: 'Thu', value: 1800 },
  { label: 'Fri', value: 600 },
];

// Text of the SVG with tags stripped (labels mix <tspan class="bar-word"> words
// and mono numerals inside one <text>).
function textOf(svg) {
  return svg.replace(/<\/?tspan[^>]*>/g, '').replace(/<[^>]+>/g, '|').replace(/\|+/g, '|');
}

function descOf(svg) {
  const m = svg.match(/<desc>([^<]*)<\/desc>/);
  return m ? m[1] : null;
}

// ── defaults stay as they were ───────────────────────────────────────────────

test('default barChart draws no average, ghost, pin, legend, hatch or desc', async () => {
  const { barChart } = await loadCharts();
  const out = barChart({ data: WEEK });
  for (const cls of ['bar-avg', 'bar-ghost', 'bar-pin', 'bar-annot', 'bar-legend', 'bar-hatch', 'bar-sofar', 'bar--partial']) {
    assert.ok(!out.includes(cls), `default chart must not draw ${cls}`);
  }
  assert.ok(!out.includes('<desc>'), 'no desc when nothing extra is drawn');
  assert.ok(!out.includes('<defs>'), 'no pattern defs by default');
});

test('default padT is unchanged (first gridline/bar geometry identical with and without new defaults)', async () => {
  const { barChart } = await loadCharts();
  const a = barChart({ data: WEEK });
  const b = barChart({ data: WEEK, average: false, annotate: false, partial: false, previous: null });
  assert.equal(a, b);
});

// ── (1) average rule ────────────────────────────────────────────────────────

test('aggregate:"sum" turns the dashed average rule on, labelled "avg <value in axis units>"', async () => {
  const { barChart } = await loadCharts();
  const out = barChart({ data: WEEK, aggregate: 'sum' });
  assert.match(out, /<line class="bar-avg"[^>]*stroke-dasharray="4 3"/);
  // mean of 1200, 3600, 2400, 1800, 600 = 1920; tick step 1000 → rounded to
  // the hundred and printed with the axis formatter (fmtCount) → 1,900
  assert.ok(textOf(out).includes('|avg 1,900|'), 'average label prints the axis-formatted value');
  assert.ok(descOf(out).includes('Average 1,920 per period across 5 complete periods'), 'exact average in desc');
});

test('average: false wins over aggregate:"sum"; average: true works without aggregate', async () => {
  const { barChart } = await loadCharts();
  assert.ok(!barChart({ data: WEEK, aggregate: 'sum', average: false }).includes('bar-avg'));
  assert.ok(barChart({ data: WEEK, average: true }).includes('bar-avg'));
  assert.ok(!barChart({ data: WEEK, aggregate: 'mean' }).includes('bar-avg'), 'only sums default the average on');
});

test('average rule sits at the mean on the y scale', async () => {
  const { barChart } = await loadCharts();
  const out = barChart({ data: [{ label: 'a', value: 50 }, { label: 'b', value: 150 }], average: true, height: 220, padT: 16, padB: 28, yMax: 200, yTicks: [0, 100, 200] });
  // plotH = 176, baseline 192; avg 100 → y = 192 - 88 = 104
  assert.match(out, /class="bar-avg" x1="40" y1="104\.0"/);
});

// ── (2) ghost previous period ───────────────────────────────────────────────

test('previous draws grey 50% ghosts behind the current bars with a "Previous period" legend', async () => {
  const { barChart } = await loadCharts();
  const out = barChart({ data: WEEK, previous: [1000, 2000, null, 1500, 900] });
  const ghosts = out.match(/<rect class="bar-ghost"[^>]*>/g) || [];
  assert.equal(ghosts.length, 4, 'a null previous value draws no ghost');
  for (const g of ghosts) {
    assert.ok(g.includes('fill="var(--text-3)"') && g.includes('fill-opacity="0.5"'), 'ghost is grey at 50%');
  }
  assert.ok(out.indexOf('bar-ghost') < out.indexOf('class="bar chart-hit"'), 'ghosts are painted before (behind) the bars');
  assert.ok(out.includes('>Previous period<'), 'legend entry');
  assert.ok(descOf(out).includes('Previous period: Mon 1,000, Tue 2,000, Wed no data, Thu 1,500, Fri 900.'));
  assert.ok(out.includes('data-cv="1,200 (previous period 1,000)"'), 'hover reading names the previous value');
});

test('previous accepts [{ value }] and raises the y scale to fit a taller ghost', async () => {
  const { barChart } = await loadCharts();
  const out = barChart({ data: [{ label: 'a', value: 10 }], previous: [{ value: 90 }] });
  assert.ok(out.includes('bar-ghost'));
  assert.ok(out.includes('>80<') || out.includes('>90<') || out.includes('>100<'), 'axis reaches the ghost value');
});

// ── (3) annotation ──────────────────────────────────────────────────────────

test('annotate:true pins the largest bar with its value, visible without hover', async () => {
  const { barChart } = await loadCharts();
  const out = barChart({ data: WEEK, annotate: true });
  assert.equal((out.match(/class="bar-pin"/g) || []).length, 1);
  assert.match(out, /class="chart-ax bar-annot"[^>]*>3,600</);
  assert.ok(descOf(out).includes('Marked: Tue 3,600 (the highest).'));
});

test('annotate:<index> pins the caller-chosen bar', async () => {
  const { barChart } = await loadCharts();
  const out = barChart({ data: WEEK, annotate: 4 });
  assert.match(out, /class="chart-ax bar-annot"[^>]*>600</);
  assert.ok(descOf(out).includes('Marked: Fri 600.'));
  assert.ok(!barChart({ data: WEEK, annotate: 99 }).includes('bar-annot'), 'out-of-range index draws nothing');
});

test('annotation never collides with a value label on the same bar', async () => {
  const { barChart } = await loadCharts();
  const out = barChart({ data: WEEK, annotate: true, valueLabels: true });
  assert.ok(!out.includes('bar-annot'), 'value label already prints the number');
  assert.ok(out.includes('bar-pin'), 'the pin still marks it');
});

// ── (4) partial period ─────────────────────────────────────────────────────

test('partial:true styles the last bucket lighter + hatched with a "so far" tag', async () => {
  const { barChart } = await loadCharts();
  const out = barChart({ data: WEEK, partial: true });
  assert.match(out, /class="bar bar--partial chart-hit"[^>]*fill-opacity="0\.45"/);
  assert.match(out, /<pattern id="bar-sofar-[0-9a-z]+"/);
  assert.match(out, /class="bar-hatch"[^>]*fill="url\(#bar-sofar-[0-9a-z]+\)"/);
  assert.ok(out.includes('>so far<'));
  assert.ok(out.includes('data-cv="600 so far"'));
  assert.ok(descOf(out).includes('Fri is still in progress: 600 so far.'));
});

test('a partial last bucket is excluded from the average and from the auto annotation', async () => {
  const { barChart } = await loadCharts();
  const data = [...WEEK.slice(0, 4), { label: 'Fri', value: 9000 }];
  const out = barChart({ data, aggregate: 'sum', partial: true, annotate: true });
  // mean of the four complete days: (1200+3600+2400+1800)/4 = 2250 → 2,300 at the hundred
  assert.ok(/\|avg 2,[23]00\|/.test(textOf(out)), 'average over complete periods only');
  assert.ok(descOf(out).includes('Average 2,250 per period across 4 complete periods, excluding the partial last period.'));
  assert.ok(descOf(out).includes('Marked: Tue 3,600'), 'the partial 9,000 is not the auto-pinned max');
});

// ── (5) gridline cap ───────────────────────────────────────────────────────

test('capTicks keeps a list of up to floor + 5 as-is and re-steps a denser one on a familiar step that keeps the top', async () => {
  const { capTicks } = await loadCore();
  const fits = [0, 25, 50, 75, 100];
  assert.equal(capTicks(fits), fits, 'a list that fits is returned as-is');
  const six = [0, 5, 10, 15, 20, 25];
  assert.equal(capTicks(six), six, 'floor + 5 (niceAxis(…, 4) output) is "about four": unchanged');
  assert.deepEqual(capTicks([0, 10, 20, 30, 40, 50, 60, 70, 80]), [0, 20, 40, 60, 80]);
  assert.deepEqual(capTicks([0, 20, 40, 60, 80, 100, 120]), [0, 40, 80, 120]);
  assert.deepEqual(capTicks([0, 10, 20, 30, 40, 50, 60], 2), [0, 20, 40, 60]);
  assert.deepEqual(capTicks(null), []);
});

// Critic r1 (medium): capTicks halved ordinary niceAxis(…, 4) axes and dropped the top tick.
test('regression: every niceAxis(max, 4) axis passes through capTicks untouched', async () => {
  const { capTicks, niceAxis } = await loadCore();
  for (const max of [0.88, 1.001, 3, 7, 10, 22, 48, 99, 101, 250, 999, 1234, 22222, 98765, 1e6 + 1]) {
    const { yTicks } = niceAxis(max, 4);
    assert.deepEqual(capTicks(yTicks), yTicks, `niceAxis(${max}, 4) → ${yTicks.join(',')}`);
  }
});

test('regression: capTicks never drops the top tick', async () => {
  const { capTicks, niceAxis } = await loadCore();
  for (const max of [0.88, 7, 13, 22, 101, 777, 4321, 98765]) {
    for (const n of [4, 5, 6, 8]) {
      const { yTicks } = niceAxis(max, n);
      if (!yTicks.length) continue;
      const out = capTicks(yTicks);
      assert.equal(out[out.length - 1], yTicks[yTicks.length - 1], `niceAxis(${max}, ${n})`);
      assert.equal(out[0], yTicks[0]);
    }
  }
});

test('lineChart on niceAxis(22, 4) labels every tick 0…25 (critic repro)', async () => {
  const { lineChart } = await loadCharts();
  const { niceAxis } = await loadCore();
  const ax = niceAxis(22, 4);
  const out = lineChart({ series: [{ name: 'A', points: [3, 8, 12, 22, 18] }], yMax: ax.yMax, yTicks: ax.yTicks, pointLabels: ['1', '2', '3', '4', '5'] });
  assert.equal((out.match(/<line class="cgrid[^"]*"/g) || []).length, 6);
});

// Critic r1 (low): k = 3 produced unfamiliar steps (3, 15, 75).
test('regression: capTicks only re-steps to familiar steps (mantissa 1, 2, 2.5, 4, 5)', async () => {
  const { capTicks } = await loadCore();
  assert.deepEqual(capTicks([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]), [0, 2, 4, 6, 8, 10]);
  assert.deepEqual(capTicks([0, 25, 50, 75, 100, 125, 150, 175, 200, 225, 250]), [0, 50, 100, 150, 200, 250]);
  const seven = [0, 1, 2, 3, 4, 5, 6, 7];
  assert.equal(capTicks(seven), seven, 'no familiar step keeps the top → left as given');
  const uneven = [0, 1, 3, 4, 5, 8, 9, 10];
  assert.equal(capTicks(uneven), uneven, 'uneven ticks are never re-stepped');
});

test('barChart caps a dense caller tick list to ≤ 5 rules (floor + 4)', async () => {
  const { barChart } = await loadCharts();
  const out = barChart({ data: [{ label: 'a', value: 80 }], yMax: 80, yTicks: [0, 10, 20, 30, 40, 50, 60, 70, 80] });
  assert.equal((out.match(/class="cgrid"/g) || []).length, 5);
});

test('barChart auto axis never draws more than six rules (floor + about four)', async () => {
  const { barChart } = await loadCharts();
  for (const max of [7, 13, 99, 101, 1234, 98765, 1000001]) {
    const out = barChart({ data: [{ label: 'a', value: max }] });
    const n = (out.match(/class="cgrid"/g) || []).length;
    assert.ok(n <= 6, `max ${max} drew ${n} rules`);
  }
});

test('lineChart thins a dense caller tick list to ≤ 5 rules', async () => {
  const { lineChart } = await loadCharts();
  const out = lineChart({ series: [{ name: 's', points: [1, 5, 3, 8] }], yMax: 8, yTicks: [0, 1, 2, 3, 4, 5, 6, 7, 8] });
  const rules = (out.match(/<line class="cgrid[^"]*"/g) || []).length;
  assert.ok(rules > 0 && rules <= 5, `drew ${rules} rules`);
});

// ── (6) gaps stay gaps ─────────────────────────────────────────────────────

test('a null bucket is a gap: no bar, no hover target, a hollow floor tick, named in desc', async () => {
  const { barChart } = await loadCharts();
  const out = barChart({ data: [{ label: 'Mon', value: 5 }, { label: 'Tue', value: null }, { label: 'Wed', value: 7 }] });
  assert.equal((out.match(/class="bar chart-hit"/g) || []).length, 2, 'only the two real values are bars');
  assert.equal((out.match(/class="bar-gap"/g) || []).length, 1);
  assert.ok(!out.includes('data-cv="0"'), 'never a fake zero reading');
  assert.ok(descOf(out).includes('No data for Tue.'));
  assert.ok(out.includes('>Tue<'), 'the bucket keeps its axis label');
});

test('a measured zero is still a (zero-height) bar, not a gap', async () => {
  const { barChart } = await loadCharts();
  const out = barChart({ data: [{ label: 'Mon', value: 0 }, { label: 'Tue', value: 4 }] });
  assert.equal((out.match(/class="bar chart-hit"/g) || []).length, 2);
  assert.ok(!out.includes('bar-gap'));
});

test('lineChart lifts the pen across a null bucket (no segment spans the gap)', async () => {
  const { lineChart } = await loadCharts();
  const out = lineChart({ series: [{ name: 's', points: [1, 2, null, 4, 5] }], yMax: 5, yTicks: [0, 5] });
  const ds = [...out.matchAll(/<path[^>]*\sd="([^"]+)"/g)].map((m) => m[1]).filter((d) => !/Z\s*$/.test(d));
  const moves = ds.reduce((n, d) => n + (d.match(/M/g) || []).length, 0);
  assert.ok(moves >= 2, 'the line restarts after the gap');
});

// ── accessibility: escapes and combined record ─────────────────────────────

test('labels are escaped in the desc and tags', async () => {
  const { barChart } = await loadCharts();
  const out = barChart({ data: [{ label: '<b>x</b>', value: 3 }, { label: 'y', value: null }], annotate: 0 });
  assert.ok(!out.includes('<b>x</b>'));
  assert.ok(out.includes('&lt;b&gt;x&lt;/b&gt;'));
});

// ── fix round 1 (critic findings) ───────────────────────────────────────────

function avgLabel(svg) {
  const m = svg.match(/<text class="chart-ax bar-avg-label" x="([\d.]+)" y="([\d.]+)" text-anchor="(start|end)"[^>]*>(.*?)<\/text>/);
  return m ? { x: Number(m[1]), y: Number(m[2]), anchor: m[3], text: m[4].replace(/<[^>]+>/g, '') } : null;
}

// Critic r1 (medium): the label sat on the last bar's fill when that bar topped the average.
test('regression: the average label moves to the left end when the last bar is taller than the average', async () => {
  const { barChart } = await loadCharts();
  const out = barChart({ data: [{ label: 'M', value: 2 }, { label: 'T', value: 3 }, { label: 'W', value: 9 }], aggregate: 'sum' });
  const a = avgLabel(out);
  assert.equal(a.anchor, 'start');
  assert.ok(a.x < 100, 'drawn over the short first bar, not the tall last one');
});

test('the average label stays at the right end when the last bar is below the average', async () => {
  const { barChart } = await loadCharts();
  const a = avgLabel(barChart({ data: [{ label: 'M', value: 9 }, { label: 'T', value: 3 }, { label: 'W', value: 2 }], aggregate: 'sum' }));
  assert.equal(a.anchor, 'end');
  assert.equal(a.x, 468);
});

test('a "so far" tag or pin on the last bar also pushes the average label left', async () => {
  const { barChart } = await loadCharts();
  // last (partial) bar 4 sits just below the average 5, its "so far" tag reaches above it
  const a = avgLabel(barChart({ data: [{ label: 'a', value: 2 }, { label: 'b', value: 8 }, { label: 'c', value: 4.6 }], aggregate: 'sum', partial: true }));
  assert.equal(a.anchor, 'start');
});

test('when both ends are busy the label keeps the right end and the halo class', async () => {
  const { barChart } = await loadCharts();
  const a = avgLabel(barChart({ data: [{ label: 'M', value: 9 }, { label: 'T', value: 3 }, { label: 'W', value: 9 }], aggregate: 'sum' }));
  assert.equal(a.anchor, 'end');
  const fs = require('fs');
  const css = fs.readFileSync(path.resolve(__dirname, '..', 'renderer', 'social', 'styles', '10-charts.css'), 'utf8');
  assert.match(css, /\.barchart \.bar-avg-label \{[^}]*paint-order: stroke;[^}]*stroke: var\(--sf-raised\)/);
});

// Critic r1 (low): "avg 4.667", and a percentage axis got a raw-number average.
test('regression: the average label is rounded and printed in the axis units', async () => {
  const { barChart } = await loadCharts();
  assert.equal(avgLabel(barChart({ data: [1, 2, 2].map((v, i) => ({ label: '' + i, value: v })), aggregate: 'sum' })).text, 'avg 1.7');
  assert.equal(avgLabel(barChart({ data: [{ label: 'M', value: 2 }, { label: 'T', value: 3 }, { label: 'W', value: 9 }], aggregate: 'sum' })).text, 'avg 4.7');
  const pct = barChart({ data: [{ label: 'a', value: 0.5 }, { label: 'b', value: 0.7 }], aggregate: 'sum', yFmt: (v) => (v * 100).toFixed(0) + '%' });
  assert.equal(avgLabel(pct).text, 'avg 60%');
});

// Critic r1 (low): desc pinned a negative value as "the highest" while it was drawn at zero.
test('regression: negative values — no auto pin on a non-positive max, desc says they are drawn at zero', async () => {
  const { barChart } = await loadCharts();
  const out = barChart({ data: [{ label: 'a', value: -3 }, { label: 'b', value: -1 }], annotate: true, aggregate: 'sum' });
  assert.ok(!out.includes('bar-pin'), 'nothing visible to pin');
  assert.ok(!descOf(out).includes('the highest'));
  assert.ok(descOf(out).includes('Values below zero are drawn at zero height.'));
  assert.ok(!out.includes('class="bar-avg"'), 'a below-zero average draws no rule on a zero-floored plot');
  assert.ok(descOf(out).includes('Average −2'), 'the desc average is the true one');
});

// ── fix round 2 (critic findings) ───────────────────────────────────────────

// Critic r2 (low): capTicks re-stepped from the lowest tick, dropping zero on a
// signed axis (-15…15 → -15,-5,5,15).
test('regression: capTicks keeps the zero rule on a signed axis', async () => {
  const { capTicks } = await loadCore();
  assert.deepEqual(capTicks([-15, -10, -5, 0, 5, 10, 15]), [-15, -10, 0, 10, 15]);
  assert.deepEqual(capTicks([-500, -400, -300, -200, -100, 0, 100]), [-500, -400, -200, 0, 100]);
});

test('regression: capTicks never drops zero from any niceAxisRange axis in -500…1400', async () => {
  const { capTicks, niceAxisRange } = await loadCore();
  let checked = 0;
  for (let a = -500; a <= 1400; a += 10) {
    for (let b = a + 10; b <= 1400; b += 37) {
      const t = niceAxisRange(a, b, 4).yTicks;
      if (!t.length) continue;
      const out = capTicks(t);
      if (t.includes(0)) { assert.ok(out.includes(0), `niceAxisRange(${a}, ${b}) → ${out.join(',')}`); checked++; }
      assert.equal(out[0], t[0]);
      assert.equal(out[out.length - 1], t[t.length - 1]);
    }
  }
  assert.ok(checked > 100);
});

// Critic r2 (low): an off-zero floor (Explore Lift, buildAxis(1150, 1450)) was
// re-stepped to 1150, 1250, 1350, 1450 — familiar step, unfamiliar labels.
test('regression: capTicks puts interior rules on round multiples of the new step', async () => {
  const { capTicks } = await loadCore();
  const ticks = [1150, 1200, 1250, 1300, 1350, 1400, 1450];
  assert.deepEqual(capTicks(ticks), [1150, 1200, 1300, 1400, 1450]);
  const { buildAxis } = await import('file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'screens', 'explore', 'chart-axis.js'));
  const out = capTicks(buildAxis(1150, 1450).ticks);
  for (const t of out.slice(1, -1)) assert.equal(t % 100, 0, `interior rule ${t} is a round hundred`);
});

// Critic r2 (low): the "so far" tag on a full-height last bar sat inside the
// "Previous period" legend.
test('regression: a tag on a full-height last bar sits below the "Previous period" legend', async () => {
  const { barChart } = await loadCharts();
  const data = [['M', 1000], ['T', 2000], ['W', 1500], ['Th', 1200], ['F', 3000]].map(([label, value]) => ({ label, value }));
  const cases = [
    { partial: true, valueLabels: true },
    { partial: true, annotate: 4, valueLabels: true },
    { annotate: 4, valueLabels: false },
    { partial: true, annotate: 4, valueLabels: false },
  ];
  for (const opts of cases) {
    const out = barChart({ data, previous: [900, 1800, 1400, 1100, 2000], width: 480, height: 200, ...opts });
    const legendY = Number(out.match(/<g class="bar-legend"[^]*?<text class="chart-ax" x="[\d.]+" y="([\d.]+)"/)[1]);
    const tag = out.match(/<text x="([\d.]+)" y="([\d.]+)" text-anchor="middle" class="chart-ax bar-(?:sofar|annot)"/);
    assert.ok(tag, JSON.stringify(opts));
    // 12px text: the tag's cap height starts ~10px above its baseline.
    assert.ok(Number(tag[2]) - 10 > legendY + 2, `${JSON.stringify(opts)}: tag baseline ${tag[2]} vs legend ${legendY}`);
    const value = out.match(/<text x="425\.2" y="([\d.]+)" text-anchor="middle" class="chart-ax t-num-sm">/);
    if (opts.valueLabels) assert.ok(Number(value[1]) - Number(tag[2]) >= 12, 'the tag clears the value label too');
    const pin = out.match(/<circle class="bar-pin" cx="[\d.]+" cy="([\d.]+)"/);
    if (pin) assert.ok(Number(pin[1]) - Number(tag[2]) >= 2, 'the tag sits above the pin dot');
  }
});

// Critic r2 (low): words were set in the mono numeral face; the hatch id came
// from a module counter.
test('regression: label words use the UI face via .bar-word; numerals stay mono', async () => {
  const { barChart } = await loadCharts();
  const out = barChart({ data: WEEK, previous: [1, 2, 3, 4, 5], partial: true, aggregate: 'sum', annotate: 1 });
  assert.ok(out.includes('<tspan class="bar-word">so far</tspan>'));
  assert.ok(out.includes('<tspan class="bar-word">Previous period</tspan>'));
  assert.match(out, /class="chart-ax bar-avg-label"[^>]*><tspan class="bar-word">avg<\/tspan> [\d,.]+<\/text>/);
  assert.match(out, /class="chart-ax bar-annot"[^>]*>3,600<\/text>/, 'the pinned number is not wrapped as a word');
  const fs = require('fs');
  const css = fs.readFileSync(path.resolve(__dirname, '..', 'renderer', 'social', 'styles', '10-charts.css'), 'utf8');
  assert.match(css, /\.barchart \.bar-word \{[^}]*font-family: var\(--font-sans\)/);
});

test('regression: the same partial chart renders byte-identical markup twice', async () => {
  const { barChart } = await loadCharts();
  const a = barChart({ data: WEEK, partial: true });
  const b = barChart({ data: WEEK, partial: true });
  assert.equal(a, b);
  const c = barChart({ data: WEEK.map((d) => ({ ...d, value: d.value + 1 })), partial: true });
  assert.notEqual(a.match(/id="(bar-sofar-[^"]+)"/)[1], c.match(/id="(bar-sofar-[^"]+)"/)[1], 'different data → different id');
});
