'use strict';

// opt-w0b-u10-kernel.test.js — invariants of components/chart-kernel.js
// (optimize-16 w0b u10, 2026-09-25). DESIGN-1.6 §4.9, DESIGN-BRIEF K0–K23.
// Fixture values are real clone readings (profile/fanmetrics.sqlite,
// daily_snapshots / release_metric_points), copied here so the test is
// self-contained.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', 'renderer', 'social');
const K = () => import('file://' + path.join(ROOT, 'components', 'chart-kernel.js'));
const NOW = '2026-09-25T15:00:00Z';

// Elias Thorne, instagram_2 (@themrsynthman): the Jul 16 → Aug 10 hole and the
// Aug 18 reading of exactly 347,000 between exact neighbours.
const IG2 = [
  ['2026-07-10', 347132], ['2026-07-12', 347069], ['2026-07-13', 347035], ['2026-07-14', 347025],
  ['2026-07-16', 347023], ['2026-08-10', 347337], ['2026-08-11', 347313], ['2026-08-13', 347368],
  ['2026-08-14', 347341], ['2026-08-18', 347000, 'rounded'], ['2026-08-24', 347338], ['2026-08-25', 347301],
  ['2026-08-31', 346972], ['2026-09-08', 346544], ['2026-09-14', 346288], ['2026-09-21', 346019],
];
const ig2 = () => ({
  id: 'ig2', label: '@themrsynthman', noun: 'followers', platform: 'instagram_2', metricKind: 'level',
  points: IG2.map(([t, v, x]) => ({ t, v, source: 'live', ...(x ? { exact: 'rounded', inferred: true, step: 1000 } : {}) })),
});

// Delia Marsh, Spotify monthly listeners: public page → Spotify for Artists
// (method seam), then the window recorded from Aug 30.
const kit = () => ({
  id: 'kit', label: 'Delia Marsh', noun: 'monthly listeners', platform: 'spotify', metricKind: 'rolling:28d',
  methodWords: { for_artists: 'Spotify for Artists' },
  points: [
    { t: '2026-06-02', v: 13457, source: 'spotify', method: 'public' },
    { t: '2026-06-08', v: 13581, source: 'spotify', method: 'public' },
    { t: '2026-07-04', v: 13103, source: 'spotify', method: 'for_artists' },
    { t: '2026-07-11', v: 12533, source: 'spotify', method: 'for_artists' },
    { t: '2026-07-18', v: 11960, source: 'spotify', method: 'for_artists' },
    { t: '2026-08-23', v: 12061, source: 'spotify', method: 'for_artists' },
    { t: '2026-08-30', v: 12504, source: 'spotify', method: 'for_artists', window: 'last_28_days' },
    { t: '2026-09-07', v: 12930, source: 'spotify', method: 'for_artists', window: 'last_28_days' },
    { t: '2026-09-20', v: 12814, source: 'spotify', method: 'for_artists', window: 'last_28_days' },
  ],
});

// ── K0: the typed series ─────────────────────────────────────────────────────

test('K0: a series without metricKind is refused, never drawn', async () => {
  const k = await K();
  assert.throws(() => k.defineSeries({ noun: 'followers', points: [] }), (e) => e.code === 'missing-metric-kind');
  assert.throws(() => k.defineSeries({ metricKind: 'weekly-vibes', points: [] }), (e) => e.code === 'unknown-metric-kind');
  assert.throws(() => k.defineSeries(null), (e) => e.code === 'not-a-series');
  assert.deepStrictEqual(k.trySeries({ points: [] }).ok, false);
  const html = k.renderChart({ noun: 'followers', points: [{ t: '2026-09-01', v: 1 }] });
  assert.ok(html.includes('data-kernel-refused="missing-metric-kind"'));
  assert.ok(!html.includes('<svg'), 'no chart is drawn for a refused series');
});

test('K0: points are typed; absent stays null, never 0; undated points are dropped and counted', async () => {
  const k = await K();
  const s = k.defineSeries({ metricKind: 'level', points: [
    { t: '2026-09-01', v: 5, source: 'a', provenance: 'api' },
    { t: '2026-09-02', v: null },
    { t: '2026-09-03', v: '' },
    { t: 'a year ago', v: 9 },
    { t: '2026-09-04', v: 'n/a' },
  ] });
  assert.strictEqual(s.dropped, 1);
  assert.deepStrictEqual(s.points.map((p) => p.v), [5, null, null, null]);
  assert.strictEqual(s.points[0].provenance, 'api');
  assert.strictEqual(s.points[1].source, 'default');
  assert.strictEqual(k.kernelKindFor('monthly_listeners_28d'), 'rolling:28d');
  assert.strictEqual(k.kernelKindFor('followers'), 'level');
  assert.strictEqual(k.kernelKindFor('streams'), 'cumulative');
  assert.strictEqual(k.kernelKindFor('bogus'), null);
});

test('K0: two readings on the same day keep the later one', async () => {
  const k = await K();
  const s = k.defineSeries({ metricKind: 'level', points: [
    { t: '2026-09-21T18:07:00Z', v: 36713 }, { t: '2026-09-21T21:01:00Z', v: 36802 },
  ] });
  assert.strictEqual(s.points.length, 1);
  assert.strictEqual(s.points[0].v, 36802);
});

// ── K7/K8: gaps ──────────────────────────────────────────────────────────────

test('K7/K8: the 25-day hole is a labelled band; nothing joins across it', async () => {
  const k = await K();
  const gp = k.gapPlan(k.defineSeries(ig2()).points, { now: NOW });
  assert.strictEqual(gp.joinDays, 10);
  assert.strictEqual(gp.gaps.length, 1);
  assert.strictEqual(gp.gaps[0].label, 'No capture · Jul 16 – Aug 10 · 25 days');
  assert.strictEqual(gp.joinText, 'Lines join readings up to 10 days apart');
  const plan = k.planSeries(ig2());
  for (const r of plan.runs) {
    const days = r.idx.map((i) => plan.observed[i].day);
    for (let j = 1; j < days.length; j += 1) assert.ok(days[j] - days[j - 1] <= 10, 'no run crosses more than 10 days');
  }
});

test('K7: a declared interval tightens the join; rhythm is opt-in; nothing ever joins past 10 days', async () => {
  const k = await K();
  assert.strictEqual(k.joinRule([0, 1, 2], { expectedDays: 1 }).joinDays, 1.5);
  assert.strictEqual(k.joinRule([0, 30, 60], { expectedDays: 30 }).joinDays, 10, 'no 45-day bridge');
  assert.strictEqual(k.joinRule([0, 2, 4, 6], { useRhythm: true }).joinDays, 4);
  assert.strictEqual(k.joinRule([0, 20, 40], { useRhythm: true }).joinDays, 10);
  assert.strictEqual(k.joinRule([0, 7, 14]).basis, 'weekly');
});

test('gap causes are attached when known, never invented', async () => {
  const k = await K();
  const gp = k.gapPlan(k.defineSeries(ig2()).points, { now: NOW, causes: [{ from: '2026-07-27', to: '2026-08-09', cause: 'Instagram sign-in needed' }] });
  assert.strictEqual(gp.gaps[0].cause, 'Instagram sign-in needed');
  const none = k.gapPlan(k.defineSeries(ig2()).points, { now: NOW });
  assert.strictEqual(none.gaps[0].cause, null);
});

// ── rounded, stepped, carried ────────────────────────────────────────────────

test('rounded readings are hollow and not joined; the exact neighbours still join', async () => {
  const k = await K();
  const plan = k.planSeries(ig2());
  const aug18 = plan.observed.findIndex((p) => p.iso === '2026-08-18');
  assert.ok(plan.hollow.includes(aug18));
  assert.ok(plan.runs.every((r) => !r.idx.includes(aug18)));
  const aug14 = plan.observed.findIndex((p) => p.iso === '2026-08-14');
  const aug24 = plan.observed.findIndex((p) => p.iso === '2026-08-24');
  assert.ok(plan.runs.some((r) => r.idx.includes(aug14) && r.idx.includes(aug24)));
  const html = k.renderChart(ig2(), { now: NOW });
  assert.ok(html.includes('Looks rounded, not joined'), 'inferred rounding says "looks rounded"');
  assert.ok(!html.includes('Rounded by Instagram'));
});

test('a fully rounded series draws a stepped line with only the last point hollow', async () => {
  const k = await K();
  const yt = { id: 'yt', noun: 'subscribers', platform: 'youtube', metricKind: 'level', step: 100,
    points: [['2026-06-01', 14100], ['2026-06-03', 14200], ['2026-06-08', 14300], ['2026-06-16', 14400]]
      .map(([t, v]) => ({ t, v, exact: 'rounded', step: 100 })) };
  const plan = k.planSeries(yt);
  assert.strictEqual(plan.stepped, true);
  assert.strictEqual(plan.hollow.length, 0);
  const html = k.renderChart(yt, { now: NOW });
  assert.match(html, /d="M[\d.]+ [\d.]+H[\d.]+V/, 'the path steps (H then V)');
  // 2026-09-25 optimize-16 w0b (u10 fix round): counted inside the plot SVG
  // only; the "?" full key now also shows a hollow swatch.
  const plot = html.slice(html.indexOf('<svg class="ck-svg"'), html.indexOf('</svg>', html.indexOf('<svg class="ck-svg"')));
  assert.strictEqual((plot.match(/fill="var\(--sf-raised\)" stroke=/g) || []).length, 1, 'one hollow mark: the last');
  assert.ok(html.includes('YouTube rounds this count (nearest 100)'));
});

test('carried values draw dotted and carry no capture dot', async () => {
  const k = await K();
  const s = { id: 'c', metricKind: 'level', noun: 'followers', points: [
    { t: '2026-09-01', v: 100 }, { t: '2026-09-02', v: 110 }, { t: '2026-09-03', v: 110, carried: true },
  ] };
  const html = k.renderChart(s, { now: NOW });
  assert.ok(html.includes('stroke-dasharray="1.5 3.5"'));
  assert.ok(html.includes('Carried forward, no new reading'));
  const recs = k.pointRecords(k.planSeries(s));
  assert.strictEqual(recs[2].carriedText, 'Carried forward: no new reading');
});

// ── K9/K10: switch, seam, window ─────────────────────────────────────────────

test('K9: a method seam keeps the line; K10: no change across it', async () => {
  const k = await K();
  const plan = k.planSeries(kit());
  assert.strictEqual(plan.seams.length, 1);
  assert.strictEqual(plan.seams[0].atIso, '2026-07-04');
  assert.strictEqual(plan.windowChanges.length, 1);
  assert.strictEqual(plan.windowChanges[0].atIso, '2026-08-30');
  assert.strictEqual(plan.switches.length, 0, 'a window change is not a source switch');
  const recs = k.pointRecords(plan, { now: NOW });
  const jul4 = recs.find((r) => r.iso === '2026-07-04');
  assert.strictEqual(jul4.change, null);
  assert.strictEqual(jul4.changeReason, 'method_seam');
  const aug30 = recs.find((r) => r.iso === '2026-08-30');
  assert.strictEqual(aug30.changeReason, 'window_changed');
  const sep7 = recs.find((r) => r.iso === '2026-09-07');
  assert.strictEqual(sep7.change.delta, 426);
  assert.ok(sep7.changeText.startsWith('+426 (+3.4%) vs Aug 30'), sep7.changeText);
  assert.ok(!/gained|rose/.test(sep7.changeText), 'rolling metrics are never "gained" (K17)');
});

test('K9: overlapping sources are both drawn; only a non-overlapping hand-over is a switch', async () => {
  const k = await K();
  const s = { id: 'fb', metricKind: 'level', noun: 'followers', platform: 'facebook', sourceNouns: { og_likes: 'page likes' }, points: [
    { t: '2026-07-01', v: 13614, source: 'og_likes', exact: 'standin' },
    { t: '2026-07-02', v: 13000, source: 'rounded', exact: 'rounded', display: '13K' },
    { t: '2026-07-06', v: 13608, source: 'og_likes', exact: 'standin' },
    { t: '2026-09-14', v: 13520, source: 'og_likes', exact: 'standin' },
    { t: '2026-09-21', v: 15845, source: 'exact' },
  ] };
  const plan = k.planSeries(s);
  assert.strictEqual(plan.switches.length, 1);
  assert.strictEqual(plan.switches[0].atIso, '2026-09-21');
  assert.ok(plan.muted.has('og_likes'), 'the ended measure is muted');
  const html = k.renderChart(s, { now: NOW });
  assert.ok(html.includes('>page likes</text>'), 'the muted segment is labelled with its noun');
  assert.ok(html.includes('≈ 13K'), 'the platform’s own rounded string is kept');
  assert.ok(html.includes('Measure changed Sep 21 (page likes → followers)'));
});

// ── K11/K12/K13: floors and spans ────────────────────────────────────────────

test('K11: bars and areas always start at zero', async () => {
  const k = await K();
  const d = k.yDomain([340000, 347000], { mode: 'bar' });
  assert.strictEqual(d.lo, 0);
  assert.strictEqual(d.zeroBased, true);
  assert.strictEqual(k.yDomain([5, 9], { mode: 'area' }).lo, 0);
  assert.ok(k.yDomain([-5, 9], { mode: 'bar' }).lo < 0, 'a negative bar extends below the zero line');
});

test('K12: a line above zero is labelled and leaves room below the data', async () => {
  const k = await K();
  const d = k.yDomain([344620, 347368], { mode: 'line' });
  assert.ok(d.lo > 0 && d.lo <= 344620);
  assert.strictEqual(d.floorText, 'Axis starts at ' + d.lo.toLocaleString('en-US'));
  assert.ok((344620 - d.lo) / (d.hi - d.lo) >= 0.2, 'about a quarter of the height below the data');
  const html = k.renderChart(ig2(), { now: NOW });
  assert.ok(html.includes('Axis starts at'));
});

test('K13: minimum span = max(2% of latest, 5 steps, 20)', async () => {
  const k = await K();
  assert.strictEqual(k.minSpan(346019), 346019 * 0.02);
  assert.strictEqual(k.minSpan(500, 100), 500);
  assert.strictEqual(k.minSpan(10), 20);
  const d = k.yDomain([36800, 36802], { mode: 'line' });
  assert.strictEqual(d.minSpanApplied, true);
  assert.ok(d.hi - d.lo >= 0.02 * 36802);
});

// ── K5: dates ────────────────────────────────────────────────────────────────

test('K5: ticks sit on calendar boundaries and use the format kernel', async () => {
  const k = await K();
  const t = k.dateTicks(k.dayNum('2026-06-01'), k.dayNum('2026-09-21'), 6, { now: NOW });
  assert.deepStrictEqual(t.map((x) => x.label), ['Jun 1', 'Jul 1', 'Aug 1', 'Sep 1']);
  const y = k.dateTicks(k.dayNum('2025-11-01'), k.dayNum('2026-03-01'), 6, { now: NOW });
  assert.ok(y.some((x) => x.label === 'Jan 2026'), 'a year boundary names the year');
  const ds = k.daysSinceTicks(0, 60, 0, 5);
  assert.strictEqual(ds[0].label, 'Day 0');
});

// ── K1/K2/K3: panels ─────────────────────────────────────────────────────────

test('K1/K2: different kinds or 10x ranges draw small multiples; K3 indexed only when every rule holds', async () => {
  const k = await K();
  const a = { id: 'a', metricKind: 'level', noun: 'followers', points: [{ t: '2026-09-01', v: 36000 }, { t: '2026-09-08', v: 36100 }] };
  const b = { id: 'b', metricKind: 'level', noun: 'followers', points: [{ t: '2026-09-01', v: 877000 }, { t: '2026-09-08', v: 878000 }] };
  const c = { id: 'c', metricKind: 'rolling:28d', noun: 'monthly listeners', points: [{ t: '2026-09-01', v: 12000 }, { t: '2026-09-08', v: 12500 }] };
  const tiny = { id: 't', metricKind: 'level', noun: 'followers', points: [{ t: '2026-09-01', v: 14 }, { t: '2026-09-08', v: 15 }] };
  assert.strictEqual(k.panelMode([a, c]).mode, 'panels');
  assert.strictEqual(k.panelMode([a, c]).reason, 'kinds-differ');
  assert.strictEqual(k.panelMode([a, b]).mode, 'panels');
  assert.strictEqual(k.panelMode([a, b], { indexed: true }).mode, 'indexed');
  const chk = k.indexCheck([a, b, tiny]);
  assert.deepStrictEqual(chk.excluded, [{ id: 't', reason: 'base-under-100' }], 'a base under 100 is listed, not hidden');
  const html = k.renderChart([a, c], { now: NOW });
  assert.ok(html.includes('ck--panels'));
  assert.ok(html.includes('Scales differ'));
  const idx = k.renderIndexed([a, b, tiny], { now: NOW });
  assert.ok(idx.includes('Indexed: Sep 1 = 100'));
  assert.ok(idx.includes('left out: t (base under 100)'));
});

// ── colour ───────────────────────────────────────────────────────────────────

test('colour comes from the platform (or a keyed category), never from series order', async () => {
  const k = await K();
  const ig = { platform: 'instagram' };
  const sp = { platform: 'spotify' };
  assert.strictEqual(k.seriesPaint(ig).stroke, k.seriesPaint({ platform: 'instagram_2' }).stroke.replace('instagram_2', 'instagram'));
  assert.notStrictEqual(k.seriesPaint(ig).stroke, k.seriesPaint(sp).stroke);
  assert.strictEqual(k.seriesPaint({ category: 'Radio' }).stroke, k.seriesPaint({ category: 'Radio' }).stroke);
  const s1 = k.defineSeries({ id: 'x', metricKind: 'level', platform: 'spotify', points: [] });
  assert.strictEqual(k.seriesPaint(s1).stroke, k.seriesPaint(sp).stroke);
});

// ── one point record ─────────────────────────────────────────────────────────

test('one point record feeds the hit, the tooltip and the Lens', async () => {
  const k = await K();
  const s = { ...ig2(), usual: { ok: true, median: 18, k: 8, need: 4, kind: 'audience' } };
  const html = k.renderChart(s, { now: NOW, inspectable: true });
  const m = html.match(/data-iso="2026-09-21" data-inspect data-date="Sep 21" data-pr="([^"]*)"/);
  assert.ok(m, 'the last hit carries its record');
  const json = m[1].replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
  const rec = k.parsePointRecord(json);
  assert.strictEqual(rec.valueText, '346,019');
  assert.strictEqual(rec.changeText, '−269 (−0.1%) since Sep 14');
  assert.strictEqual(rec.vsUsual, 'A usual week is about +18');
  assert.ok(html.includes('data-action="lens-open"'));
  assert.strictEqual(k.parsePointRecord('not json'), null);
});

test('the change over a gap says "over N days", per week and "(gap)"', async () => {
  const k = await K();
  const recs = k.pointRecords(k.planSeries(ig2()), { now: NOW });
  const aug10 = recs.find((r) => r.iso === '2026-08-10');
  assert.ok(aug10.changeText.includes('over 25 days'), aug10.changeText);
  assert.ok(aug10.changeText.includes('a week)'));
  assert.ok(aug10.changeText.endsWith('(gap)'));
});

// ── K20: every chart speaks ──────────────────────────────────────────────────

test('K20: summary, role=img + aria-label, <desc> listing breaks, table, footer, legend of present marks only', async () => {
  const k = await K();
  const html = k.renderChart(ig2(), { now: NOW, posts: [{ date: '2026-08-20' }], markers: [{ date: '2026-08-01', kind: 'pitch', label: 'Indie · End' }] });
  assert.ok(html.includes('<figcaption class="ck-summary">@themrsynthman Instagram followers, Jul 10 – Sep 21: 346,019 as of Sep 21'));
  assert.match(html, /<svg class="ck-svg"[^>]*role="img" aria-label="@themrsynthman/);
  assert.match(html, /<desc>No capture · Jul 16 – Aug 10 · 25 days\./);
  assert.ok(html.includes('<summary>View as table</summary>'));
  assert.ok(html.includes('<th scope="col">Date</th>'));
  assert.ok(html.includes('No capture · Jul 16'), 'the table lists the break');
  assert.ok(html.includes('Post published (timing only)'));
  assert.ok(html.includes('Days are Central time'));
  assert.ok(html.includes('Lines join readings up to 10 days apart'));
  assert.ok(!html.includes('Source changed, line ends'), 'the legend omits marks that are not present');
  assert.ok(!html.includes('Collection method changed'));
});

test('every interpolated string is escaped', async () => {
  const k = await K();
  const html = k.renderChart({ id: '<x>', label: '<img src=x onerror=1>', noun: '<b>n</b>', metricKind: 'level',
    points: [{ t: '2026-09-01', v: 1 }, { t: '2026-09-02', v: 2 }] }, { now: NOW, markers: [{ date: '2026-09-01', kind: 'note', label: '<script>' }] });
  assert.ok(!html.includes('<img src=x'));
  assert.ok(!html.includes('<b>n</b>'));
  assert.ok(!html.includes('<script>'));
  assert.ok(!/\son[a-z]+="/.test(html), 'no inline handlers');
});

test('an empty window says so, with the window named', async () => {
  const k = await K();
  const html = k.renderChart({ id: 'e', metricKind: 'level', noun: 'followers', points: [{ t: '2026-01-01', v: 5 }] },
    { now: NOW, window: { from: '2026-09-01', to: '2026-09-21' } });
  assert.ok(html.includes('data-kernel-empty'));
  assert.ok(html.includes('No readings between Sep 1'));
});

// ── K14–K16: sparklines ──────────────────────────────────────────────────────

test('K14: no window, no spark; K15: the last point must equal the printed value', async () => {
  const k = await K();
  assert.strictEqual(k.renderSpark(kit(), {}), '');
  assert.strictEqual(k.renderSpark(kit(), { window: { from: '2026-06-28', to: '2026-09-20' }, value: 12000 }), '');
  const ok = k.renderSpark(kit(), { window: { from: '2026-06-28', to: '2026-09-20' }, value: 12814 });
  assert.ok(ok.startsWith('<svg class="ck-spark"'));
  assert.ok(ok.includes('data-spark-window="2026-06-28/2026-09-20"'));
  assert.ok(ok.includes('fill="var(--accent)"'), 'the last point is accent');
  assert.ok(ok.includes('stroke-dasharray="2 2"'), 'the Jul 18 → Aug 23 gap is a dashed tick');
  assert.ok(ok.includes('aria-hidden="true"'));
});

test('K16: under 3 points draws dots only; the weekly sampler takes the last exact reading of each week', async () => {
  const k = await K();
  const two = k.renderSpark({ id: 's', metricKind: 'level', points: [{ t: '2026-09-14', v: 1 }, { t: '2026-09-21', v: 2 }] },
    { window: { from: '2026-09-01', to: '2026-09-21' } });
  assert.ok(!two.includes('<path'));
  // 2026-09-25 optimize-16 w0b (u10 fix round): the last point is drawn ONCE
  // (the accent mark), no longer a plain dot with the accent stacked on it.
  assert.strictEqual((two.match(/<circle/g) || []).length, 2, 'one dot + the accent last point');
  const s = k.defineSeries(ig2());
  const wk = k.weeklySample(s.points);
  assert.ok(wk.every((p) => !p.exact), 'rounded readings are never sampled');
  assert.ok(!wk.some((p) => p.iso === '2026-08-18'));
  assert.strictEqual(wk[wk.length - 1].iso, '2026-09-21');
});

// ── K19: interval bars ───────────────────────────────────────────────────────

test('K19: interval bars from a cumulative series: same source only, width = interval, zero floor', async () => {
  const k = await K();
  const bones = { id: 'b', noun: 'streams', platform: 'spotify', metricKind: 'cumulative', points: [
    { t: '2026-05-31', v: 16437, source: 'imported' },
    { t: '2026-06-24', v: 16482, source: 'passive' },
    { t: '2026-07-04', v: 16501, source: 'passive' },
    { t: '2026-07-11', v: 16505, source: 'passive' },
    { t: '2026-07-26', v: 16541, source: 'passive' },
    { t: '2026-09-12', v: null, source: 'passive' },
    { t: '2026-09-13', v: 16622, source: 'passive' },
    { t: '2026-09-15', v: 16630, source: 'passive' },
    { t: '2026-09-20', v: 16636, source: 'passive' },
  ] };
  const iv = k.intervalsFrom(bones);
  assert.strictEqual(iv[0].from, '2026-06-24', 'no interval across the imported → passive switch');
  assert.ok(iv.find((x) => x.from === '2026-07-26').gap, 'a 49-day interval is marked as a gap');
  const merged = k.mergeShortIntervals(iv);
  assert.ok(merged.some((x) => x.merged === 2 && x.from === '2026-09-13' && x.to === '2026-09-20'), 'a 2-day interval merges into the next bar');
  const html = k.renderIntervalBars({ id: 'bb', noun: 'streams', platform: 'spotify', metricKind: 'delta', intervals: iv }, { now: NOW });
  assert.ok(html.includes('Bars start at zero'));
  assert.ok(html.includes('Height is the weekly rate'));
  assert.ok(html.includes('stroke-dasharray="3 2"'), 'the long interval is drawn hollow');
  assert.ok(k.renderIntervalBars({ intervals: iv }).includes('data-kernel-refused="missing-metric-kind"'));
});

// ── ring ─────────────────────────────────────────────────────────────────────

test('ring: zero-floored, capped, and an absent value is a dash with its reason', async () => {
  const k = await K();
  const r = k.renderRing({ value: 877854, max: 1000000, label: 'Goal' });
  assert.ok(r.includes('877,854 of 1,000,000 (87.8%)'));
  const over = k.renderRing({ value: 1200, max: 1000 });
  assert.ok(over.includes('over the target'));
  const none = k.renderRing({ value: null, max: 1000, reason: 'not collected' });
  assert.ok(none.includes('—') && none.includes('not collected'));
  assert.ok(!none.includes('0%'), 'absent is never an empty 0% ring');
});
