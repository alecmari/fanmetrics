'use strict';

// opt-w0b-u10-fixround.test.js — regressions for the independent verifier's
// findings on the chart kernel (optimize-16 w0b u10 fix round, 2026-09-25).
// Each test reproduces one finding with its own fixture (real clone values
// where the finding named them) and pins the corrected behaviour.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', 'renderer', 'social');
const load = (rel) => import('file://' + path.join(ROOT, rel));
const K = () => load('components/chart-kernel.js');

/** Every <path d="…"> in an SVG string, as arrays of [x, y] vertices. */
function paths(svg) {
  return Array.from(svg.matchAll(/<path d="([^"]+)"/g)).map((m) => {
    const out = [];
    let x = null;
    let y = null;
    for (const [, cmd, a, b] of m[1].matchAll(/([MLHV])([\d.-]+)(?: ([\d.-]+))?/g)) {
      if (cmd === 'M' || cmd === 'L') { x = +a; y = +b; } else if (cmd === 'H') { x = +a; } else { y = +a; }
      out.push([x, y]);
    }
    return out;
  });
}
const circles = (svg) => Array.from(svg.matchAll(/<circle cx="([\d.-]+)" cy="([\d.-]+)" r="([\d.]+)" fill="([^"]+)"/g))
  .map((m) => ({ x: +m[1], y: +m[2], r: +m[3], fill: m[4] }));

// Elias Thorne Facebook: og_likes (page likes, a stand-in) through Sep 14, then
// followers (exact) on Sep 21 — clone daily_snapshots.
const fb = () => ({
  id: 'fb', noun: 'followers', platform: 'facebook', metricKind: 'level', sourceNouns: { og_likes: 'page likes' },
  points: [
    { t: '2026-08-24', v: 13543, source: 'og_likes', exact: 'standin' },
    { t: '2026-08-31', v: 13532, source: 'og_likes', exact: 'standin' },
    { t: '2026-09-08', v: 13521, source: 'og_likes', exact: 'standin' },
    { t: '2026-09-14', v: 13520, source: 'og_likes', exact: 'standin' },
    { t: '2026-09-21', v: 15845, source: 'exact' },
  ],
});
// Delia Marsh Spotify monthly listeners: no window recorded until Aug 30.
const kit = () => ({
  id: 'k', noun: 'monthly listeners', platform: 'spotify', metricKind: 'rolling:28d',
  points: [
    { t: '2026-08-17', v: 11788, method: 'for_artists' },
    { t: '2026-08-23', v: 12061, method: 'for_artists' },
    { t: '2026-08-30', v: 12504, method: 'for_artists', window: 'last_28_days' },
    { t: '2026-09-07', v: 12930, method: 'for_artists', window: 'last_28_days' },
  ],
});

// ── finding 1: the spark is built from the chart's own runs ─────────────────

test('spark: a source switch lifts the pen; 13,520 page likes never join 15,845 followers', async () => {
  const k = await K();
  const svg = k.renderSpark(fb(), { window: { from: '2026-08-20', to: '2026-09-21' }, value: 15845 });
  assert.ok(svg.startsWith('<svg class="ck-spark"'));
  const ps = paths(svg);
  const last = circles(svg).find((c) => c.fill === 'var(--accent)');
  assert.ok(last, 'the accent last point');
  for (const p of ps) {
    assert.ok(!p.some(([x]) => Math.abs(x - last.x) < 0.05), 'no line reaches the post-switch reading');
  }
  assert.ok(svg.includes('opacity="0.45"'), 'the pre-switch run is muted');
  assert.ok(svg.includes('class="ck-spark__break"') && svg.includes('stroke-dasharray="2 2"'), 'the break is a 1px dashed tick');
});

test('spark: a window change lifts the pen; unwindowed readings never share a line with windowed ones', async () => {
  const k = await K();
  const svg = k.renderSpark(kit(), { window: { from: '2026-08-10', to: '2026-09-07' }, value: 12930 });
  const ps = paths(svg);
  assert.strictEqual(ps.length, 2, 'Aug 17–23 (no window) and Aug 30–Sep 7 (last 28 days) are two lines');
  assert.ok(ps[0][ps[0].length - 1][0] < ps[1][0][0]);
  assert.strictEqual((svg.match(/ck-spark__break/g) || []).length, 1);
});

test('spark: a rounded reading is a hollow mark, never a vertex of the line', async () => {
  const k = await K();
  const r = { id: 'r', noun: 'followers', platform: 'instagram', metricKind: 'level', points: [
    { t: '2026-09-01', v: 347310 }, { t: '2026-09-05', v: 347000, exact: 'rounded', inferred: true, step: 1000 }, { t: '2026-09-09', v: 347350 }] };
  const svg = k.renderSpark(r, { window: { from: '2026-09-01', to: '2026-09-09' }, value: 347350 });
  const hollow = circles(svg).filter((c) => c.fill === 'var(--sf-raised)');
  assert.strictEqual(hollow.length, 1, 'one hollow mark');
  for (const p of paths(svg)) assert.ok(!p.some(([x, y]) => Math.abs(x - hollow[0].x) < 0.05 && Math.abs(y - hollow[0].y) < 0.05), 'the rounded point is not joined');
});

test('spark: the spark and the chart agree run for run (same plan)', async () => {
  const k = await K();
  for (const s of [fb(), kit()]) {
    const plan = k.planSeries(s);
    const svg = k.renderSpark(s, { window: { from: '2026-08-10', to: '2026-09-21' } });
    const joined = plan.runs.filter((r) => r.idx.length > 1).length;
    assert.strictEqual(paths(svg).length, joined, s.id + ': one path per joined run');
  }
});

test('spark: a fully rounded series steps and its last point is a hollow accent ring', async () => {
  const k = await K();
  const yt = { id: 'yt', noun: 'subscribers', platform: 'youtube', metricKind: 'level', step: 100,
    points: [['2026-06-01', 14100], ['2026-06-08', 14200], ['2026-06-15', 14300], ['2026-06-22', 14400]].map(([t, v]) => ({ t, v, exact: 'rounded', step: 100 })) };
  const svg = k.renderSpark(yt, { window: { from: '2026-06-01', to: '2026-06-22' }, value: 14400 });
  assert.match(svg, /d="M[\d.]+ [\d.]+H[\d.]+V/, 'the spark steps');
  assert.match(svg, /fill="var\(--sf-raised\)" stroke="var\(--accent\)"/, 'the last point is a hollow accent ring');
});

// ── finding 2: several series, the first with no readings in the window ─────

test('renderChart: a series with no readings in the window is named as absent, never a crash', async () => {
  const k = await K();
  const a = { id: 'a', noun: 'followers', platform: 'instagram', metricKind: 'level', points: [{ t: '2026-01-01', v: 100 }, { t: '2026-01-05', v: 110 }] };
  const b = { id: 'b', noun: 'followers', platform: 'tiktok', metricKind: 'level', points: [{ t: '2026-09-01', v: 120 }, { t: '2026-09-05', v: 130 }] };
  const html = k.renderChart([a, b], { window: { from: '2026-08-01', to: '2026-09-10' } });
  assert.ok(html.includes('data-chart-kernel'));
  const summary = html.match(/<figcaption class="ck-summary">([^<]*)/)[1];
  assert.ok(summary.startsWith('TikTok followers'), summary);
  assert.ok(summary.includes('No readings in this window for Instagram followers'), summary);
  assert.ok(html.includes('Instagram followers: no readings in this window'), 'the legend says so');
  assert.ok(html.includes('<td colspan="5">No readings in this window</td>'), 'the table says so');
  assert.ok(paths(html.slice(html.indexOf('<svg class="ck-svg"'), html.indexOf('</svg>'))).length >= 1, 'b is drawn');
  // Order does not matter.
  assert.doesNotThrow(() => k.renderChart([b, a], { window: { from: '2026-08-01', to: '2026-09-10' } }));
});

// ── finding 3: a short interval that cannot merge is kept ───────────────────

test('mergeShortIntervals: a short interval whose next one is not adjacent is kept as its own bar', async () => {
  const k = await K();
  const m = k.mergeShortIntervals([
    { fromDay: 0, toDay: 2, days: 2, v: 100, source: 's' },
    { fromDay: 5, toDay: 12, days: 7, v: 10, source: 's' },
  ]);
  assert.deepStrictEqual(m.map((x) => [x.fromDay, x.toDay, x.v]), [[0, 2, 100], [5, 12, 10]]);
  const other = k.mergeShortIntervals([
    { fromDay: 0, toDay: 2, days: 2, v: 7, source: 'a' },
    { fromDay: 2, toDay: 9, days: 7, v: 3, source: 'b' },
  ]);
  assert.deepStrictEqual(other.map((x) => [x.source, x.v]), [['a', 7], ['b', 3]], 'another source never merges');
});

test('mergeShortIntervals invariant: the displayed total equals the measured total, for any input', async () => {
  const k = await K();
  let seed = 7;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  for (let trial = 0; trial < 300; trial += 1) {
    const list = [];
    let day = 0;
    const n = 1 + Math.floor(rnd() * 8);
    for (let i = 0; i < n; i += 1) {
      day += rnd() < 0.3 ? Math.floor(rnd() * 5) : 0;       // sometimes a hole
      const days = 1 + Math.floor(rnd() * 9);
      list.push({ fromDay: day, toDay: day + days, days, v: Math.round(rnd() * 200 - 50), source: rnd() < 0.2 ? 'b' : 'a' });
      day += days;
    }
    const out = k.mergeShortIntervals(list);
    assert.strictEqual(out.reduce((s, x) => s + x.v, 0), list.reduce((s, x) => s + x.v, 0), 'trial ' + trial);
    assert.strictEqual(out.reduce((s, x) => s + (x.merged || 1), 0), list.length, 'every raw interval is in exactly one bar');
  }
});

test('interval bars across a method seam: the measured +50 is kept, and no "in total" spans the unmeasured week', async () => {
  const k = await K();
  const cum = { id: 'c', noun: 'streams', platform: 'spotify', metricKind: 'cumulative', points: [
    { t: '2026-09-01', v: 100, method: 'api' }, { t: '2026-09-03', v: 150, method: 'api' },
    { t: '2026-09-10', v: 300, method: 'browser' }, { t: '2026-09-17', v: 400, method: 'browser' }] };
  const iv = k.intervalsFrom(cum);
  const html = k.renderIntervalBars({ id: 'c', noun: 'streams', platform: 'spotify', metricKind: 'delta', intervals: iv });
  const summary = html.match(/<figcaption class="ck-summary">([^<]*)/)[1];
  assert.ok(summary.includes('Sep 1–17'), summary);
  assert.ok(!summary.includes('in total'), summary);
  assert.ok(summary.includes('Not measured: Sep 3–10'), summary);
  assert.strictEqual((html.match(/<rect class="chart-hit"/g) || []).length, 2, 'two bars: +50 and +100');
  assert.ok(html.includes('+50 streams over 2 days'));
});

// ── finding 4 and 5 are in opt-w0b-u10-feeds-and-inspect.test.js ────────────

// ── finding 6: an inferred rounding is never "rounded by the platform" ───────

test('legend and description: platform-rounded and inferred readings are keyed separately', async () => {
  const k = await K();
  const ig = { id: 'ig', label: '@themrsynthman', noun: 'followers', platform: 'instagram_2', metricKind: 'level', points: [
    { t: '2026-08-10', v: 347337 }, { t: '2026-08-14', v: 347341 }, { t: '2026-08-18', v: 347000, exact: 'rounded', inferred: true, step: 1000 },
    { t: '2026-08-24', v: 347338 }] };
  const tt = { id: 'tt', noun: 'followers', platform: 'tiktok', metricKind: 'level', points: [
    { t: '2026-08-10', v: 12000 }, { t: '2026-08-14', v: 12100 }, { t: '2026-08-18', v: 12200, exact: 'rounded', step: 100 },
    { t: '2026-08-24', v: 12310 }] };
  const html = k.renderPanels([ig, tt], {});
  assert.ok(html.includes('≈ Looks rounded, not joined'));
  assert.ok(html.includes('≈ Rounded by TikTok, not joined'));
  assert.ok(!html.includes('Rounded by the platform, not joined'));
  assert.ok(!/Rounded by Instagram/.test(html), 'the inferred Instagram reading is never said to be rounded by Instagram');
  const desc = k.describeChart(k.planChart([ig, tt], {}));
  assert.ok(desc.includes('One reading was rounded by the platform and is not joined.'), desc);
  assert.ok(desc.includes('One reading looks rounded and is not joined.'), desc);
});

// ── finding 7: K11 and the "?" full key ──────────────────────────────────────

test('K11: sparkArea fills to the zero line, never to the series minimum', async () => {
  const { sparkArea } = await load('components/charts-svg.js');
  const svg = sparkArea([344620, 346019, 347337], 120, 30, { pad: 3 });
  const area = svg.match(/<path class="sx-area" d="([^"]+)"/)[1];
  const line = svg.match(/<path class="sx-line" d="([^"]+)"/)[1];
  const floorY = Number(area.match(/L[\d.]+ ([\d.]+) L[\d.]+ [\d.]+ Z$/)[1]);
  assert.strictEqual(floorY, 27, 'the wash closes on the zero line (h − pad)');
  const ys = Array.from(line.matchAll(/[ML][\d.]+ ([\d.]+)/g)).map((m) => +m[1]);
  assert.ok(Math.max(...ys) < 4, 'values near 345k sit at the top of a zero-based area, not on its floor');
  // A series that crosses zero closes to zero, inside the box.
  const neg = sparkArea([-10, 10], 100, 30, { pad: 3 });
  assert.match(neg, /L[\d.]+ 15(?:\.0)? L[\d.]+ 15(?:\.0)? Z/, 'the zero line is mid-box');
  // A caller domain cannot lift the floor off zero.
  const dom = sparkArea([50, 60], 100, 30, { pad: 3, domain: { min: 40, max: 60 } });
  assert.match(dom, /L[\d.]+ 27 L[\d.]+ 27 Z/);
});

test('K11: the legacy sparkline wash and lineChart areas start at zero', async () => {
  const { sparkline } = await load('components/chart-lines.js');
  const svg = sparkline([100, 120, 110], { w: 100, h: 40, fill: true });
  const stroke = svg.match(/<path d="([^"]+)" fill="none"/)[1];
  const ys = Array.from(stroke.matchAll(/[ML][\d.]+ ([\d.]+)/g)).map((m) => +m[1]);
  assert.ok(Math.max(...ys) < 36 - 1, 'the lowest reading (100) is well above the zero floor');
  assert.match(svg, /L[\d.]+ 36\.0 L[\d.]+ 36\.0 Z/, 'the wash closes at zero (h − pad)');
  const plain = sparkline([100, 120, 110], { w: 100, h: 40 });
  assert.ok(/ 36\.0/.test(plain.match(/<path d="([^"]+)"/)[1]), 'an unfilled spark keeps its own scale (K16)');
  const { lineChart } = await load('components/chart-lines.js');
  const lifted = lineChart({ series: [{ points: [100, 120, 110], color: 'var(--accent)', fill: true }], yMin: 90, yMax: 130, yTicks: [90, 130] });
  assert.ok(!lifted.includes('class="ln-area"'), 'no wash on a plot whose floor is above zero');
  const zero = lineChart({ series: [{ points: [100, 120, 110], color: 'var(--accent)', fill: true }], yMax: 130, yTicks: [0, 130] });
  assert.ok(zero.includes('class="ln-area"'));
});

test('the "?" full key: every mark, closed by default, operable without script', async () => {
  const k = await K();
  const s = { id: 'x', noun: 'followers', platform: 'instagram', metricKind: 'level', points: [{ t: '2026-09-01', v: 10 }, { t: '2026-09-08', v: 12 }] };
  const html = k.renderChart(s, {});
  const key = html.slice(html.indexOf('<details class="ck-keyall">'));
  assert.ok(key.startsWith('<details class="ck-keyall"><summary class="ck-keyall__btn" aria-label="Full chart key"'));
  assert.ok(!/<details class="ck-keyall" open/.test(html), 'closed by default');
  for (const w of ['≈ Rounded.', 'Stepped.', 'Stand-in.', 'Partial sample.', 'Dotted.', 'Hatched band.', '↻ Source changed.', '⇄ Method changed.', '⟂ Window recorded.', '↓ Revised.', 'Tick under the axis.', 'Release.', 'Pitch accepted.', 'On a playlist.', 'Tracking started.']) {
    assert.ok(key.includes(w), w);
  }
  assert.ok(!/ on\w+=/.test(key), 'no inline handlers');
  // The legend itself still lists only the marks present.
  const legend = html.slice(html.indexOf('<div class="ck-legend">'), html.indexOf('<details class="ck-keyall">'));
  assert.ok(!legend.includes('Source changed'));
});

test('interval bars: an unmeasured span is a hatched "Not measured" band, keyed in the legend', async () => {
  const k = await K();
  const iv = [{ from: '2026-09-01', to: '2026-09-03', v: 50, source: 's' }, { from: '2026-09-10', to: '2026-09-17', v: 100, source: 's' }];
  const html = k.renderIntervalBars({ id: 'c', noun: 'streams', platform: 'spotify', metricKind: 'delta', intervals: iv }, { width: 760 });
  assert.strictEqual((html.match(/<rect class="ck-hole"/g) || []).length, 1);
  assert.ok(html.includes('>Not measured</text>'));
  assert.ok(html.includes('Not measured: the collection method or source changed'));
  const contiguous = k.renderIntervalBars({ id: 'c', noun: 'streams', platform: 'spotify', metricKind: 'delta', intervals: [iv[1]] }, {});
  assert.ok(!contiguous.includes('ck-hole') && contiguous.includes('in total'));
});
