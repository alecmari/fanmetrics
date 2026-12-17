'use strict';

// opt-w0bi-u10-kernel.test.js — optimize-16 wave 0b integration (w0bi,
// 2026-09-25): the chart kernel's second-verifier findings, each reproduced
// and pinned.
//   1. carried points never count as observations for "as of", gaps or change;
//   2. SVG pattern ids are unique per chart instance (no shared "ck-key-hatch");
//   3. K8: a summary change across a no-capture gap says "over N days" and the
//      weekly rate;
//   4. K17 / K18 labels: rolling "unique, last 28 days · as of {date}",
//      cumulative "(total)"; per-interval change only from a running total;
//   5. the legend and the "?" key draw the markers' own shapes;
//   6. minor: resolveScope on the Central day, dayNum refuses non-dates,
//      defineSeries keeps the later instant.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', 'renderer', 'social');
const load = (rel) => import('file://' + path.join(ROOT, rel));
const K = () => load('components/chart-kernel.js');
const NOW = '2026-09-25T12:00:00Z';

const lvl = (id, points, extra = {}) => ({ id, noun: 'followers', platform: 'instagram', metricKind: 'level', points, ...extra });

test('w0bi u10 · 1. a carried value is not a capture: "as of", gaps and change come from real readings', async () => {
  const k = await K();
  // The verifier's fixture: real Jul 1 = 1,000, Jul 3 = 1,010, then 1,010
  // carried forward on Jul 8, 15 and 22 with no new reading.
  const s = lvl('c', [
    { t: '2026-07-01', v: 1000 }, { t: '2026-07-03', v: 1010 },
    { t: '2026-07-08', v: 1010, carried: true }, { t: '2026-07-15', v: 1010, carried: true },
    { t: '2026-07-22', v: 1010, carried: true },
  ]);
  const plan = k.planChart([s], { now: NOW });
  assert.match(plan.summary, /1,010 as of Jul 3,/, 'as of the last CAPTURE, not Jul 22');
  assert.doesNotMatch(plan.summary, /as of Jul 22/);
  assert.match(plan.summary, /No new reading after Jul 3; later values are carried forward/);
  // The 19 days with no capture are a hatched band, not a line.
  assert.equal(plan.gaps.length, 1);
  assert.equal(plan.gaps[0].label, 'No capture · Jul 3–22 · 19 days');
  assert.deepEqual(plan.series[0].runs.map((r) => r.idx), [[0, 1]], 'no dotted line into the gap');
  assert.ok(!plan.marks.has('carried'), 'no carried segment is drawn, so the legend does not key one');
  // No change is measured to a carried value, and none reads "No change".
  const recs = plan.records[0];
  for (const r of recs.slice(2)) {
    assert.equal(r.changeReason, 'carried');
    assert.equal(r.change, null);
    assert.equal(r.changeText, 'Carried forward: no new reading');
  }
  assert.doesNotMatch(recs.map((r) => r.changeText).join(' | '), /No change since Jul 15/);

  // Carried values inside a gap between two captures never bridge it, and the
  // next capture is compared with the previous CAPTURE.
  const s2 = lvl('c2', [
    { t: '2026-07-01', v: 1000 }, { t: '2026-07-08', v: 1000, carried: true },
    { t: '2026-07-15', v: 1000, carried: true }, { t: '2026-07-22', v: 1100 },
  ]);
  const p2 = k.planChart([s2], { now: NOW });
  assert.deepEqual(p2.gaps.map((g) => g.label), ['No capture · Jul 1–22 · 21 days']);
  assert.deepEqual(p2.series[0].runs.map((r) => r.idx), [[0], [3]], 'the pen lifts across the gap');
  assert.equal(p2.records[0][3].change.fromIso, '2026-07-01');

  // A short carried stretch (inside the join distance) is still drawn dotted.
  const s3 = lvl('c3', [
    { t: '2026-07-01', v: 1000 }, { t: '2026-07-06', v: 1000, carried: true }, { t: '2026-07-08', v: 1004 },
  ]);
  const p3 = k.planChart([s3], { now: NOW });
  assert.equal(p3.gaps.length, 0);
  assert.ok(p3.marks.has('carried'));
  assert.match(p3.summary, /1,004 as of Jul 8/);
  // intervalsFrom never bounds an interval at a carried value.
  assert.deepEqual(k.intervalsFrom(s3).map((iv) => [iv.from, iv.to, iv.v]), [['2026-07-01', '2026-07-08', 4]]);
});

test('w0bi u10 · 2. two charts on one page never share an id; every url(#…) resolves inside its own chart', async () => {
  const k = await K();
  const noGap = lvl('a', [{ t: '2026-09-01', v: 100 }, { t: '2026-09-08', v: 110 }]);
  const withGap = lvl('b', [{ t: '2026-07-01', v: 100 }, { t: '2026-07-08', v: 105 }, { t: '2026-08-20', v: 140 }]);
  const html = k.renderChart(noGap, { now: NOW }) + k.renderChart(withGap, { now: NOW })
    + k.renderIntervalBars({ id: 'd', noun: 'plays', metricKind: 'delta', intervals: [{ from: '2026-09-01', to: '2026-09-08', v: 5 }, { from: '2026-09-15', to: '2026-09-22', v: 6 }] }, { now: NOW });
  const ids = Array.from(html.matchAll(/\sid="([^"]+)"/g)).map((m) => m[1]);
  assert.equal(new Set(ids).size, ids.length, `duplicate ids: ${ids.join(', ')}`);
  assert.ok(!html.includes('ck-key-hatch'), 'the shared legend pattern id is gone');
  // Each figure's url(#id) references resolve to an id defined in THAT figure.
  for (const fig of html.split('</figure>').filter((f) => f.includes('<figure'))) {
    const defined = new Set(Array.from(fig.matchAll(/\sid="([^"]+)"/g)).map((m) => m[1]));
    for (const m of fig.matchAll(/url\(#([^)]+)\)/g)) assert.ok(defined.has(m[1]), `url(#${m[1]}) resolves in its own chart`);
  }
  // The legend's gap swatch is hatched without any id.
  const legend = html.slice(html.indexOf('<div class="ck-legend">', html.indexOf('data-kind="line"', html.indexOf('data-kind="line"') + 1)));
  assert.match(legend, /No capture for more than/);
  assert.match(k.fullKeyHtml(), /<svg x="1" y="1" width="20" height="10" viewBox="0 0 20 10">/);
});

test('w0bi u10 · 3. K8: a change across a no-capture gap is stated over N days, with the weekly rate', async () => {
  const k = await K();
  // The verifier's 36-day fixture.
  const s = lvl('g', [{ t: '2026-07-01', v: 100 }, { t: '2026-07-08', v: 105 }, { t: '2026-08-13', v: 510 }, { t: '2026-08-20', v: 520 }]);
  const p = k.planChart([s], { now: NOW });
  assert.match(p.summary, /\+420 \(\+420\.0%\) since Jul 1, over 50 days \(\+59 a week\), including 36 days with no capture\./);
  // Elias Thorne @themrsynthman (instagram_2), clone: Jun 1 344,620 … Sep 21
  // 346,019 across the Jul 16 → Aug 10 gap (25 days).
  const ig2 = { id: 'ig2', label: '@themrsynthman', noun: 'followers', platform: 'instagram_2', metricKind: 'level', points: [
    { t: '2026-06-01', v: 344620 }, { t: '2026-06-08', v: 345100 }, { t: '2026-06-15', v: 345600 }, { t: '2026-06-22', v: 346200 },
    { t: '2026-06-29', v: 346700 }, { t: '2026-07-06', v: 347000 }, { t: '2026-07-16', v: 347023 }, { t: '2026-08-10', v: 347337 },
    { t: '2026-08-17', v: 347000 }, { t: '2026-09-21', v: 346019 },
  ] };
  const s2 = k.planChart([ig2], { now: NOW }).summary;
  assert.match(s2, /\+1,399 \(\+0\.4%\) since Jun 1, over 112 days \(\+87 a week\), including \d+ days with no capture/);
  // No gap, no "over": the plain window change is unchanged.
  const plain = lvl('p', [{ t: '2026-09-01', v: 100 }, { t: '2026-09-08', v: 110 }, { t: '2026-09-15', v: 115 }]);
  assert.doesNotMatch(k.planChart([plain], { now: NOW }).summary, /over \d+ days/);
});

test('w0bi u10 · 4. K17 rolling label, K18 "(total)" and the cumulative-only refusal', async () => {
  const k = await K();
  const roll = { id: 'r', label: 'Delia Marsh', noun: 'monthly listeners', platform: 'spotify', metricKind: 'rolling:28d', points: [
    { t: '2026-08-30', v: 12504, window: 'l28' }, { t: '2026-09-06', v: 12930, window: 'l28' },
    { t: '2026-09-13', v: 12947, window: 'l28' }, { t: '2026-09-20', v: 12814, window: 'l28' },
  ] };
  const rp = k.planChart([roll], { now: NOW });
  assert.match(rp.summary, /12,814 \(unique, last 28 days · as of Sep 20\), \+310 \(\+2\.5%\) vs Aug 30\./);
  assert.doesNotMatch(rp.summary, /gained|rose/);
  assert.equal(k.rollingLabel({ metricKind: 'rolling:7d', noun: 'listeners' }, 'Sep 20'), 'unique, last 7 days · as of Sep 20');
  assert.equal(k.rollingLabel({ metricKind: 'rolling:28d', noun: 'plays' }, 'Sep 20'), 'last 28 days · as of Sep 20');

  const cum = { id: 'k', noun: 'likes', platform: 'instagram', metricKind: 'cumulative', points: [{ t: '2026-09-14', v: 8700 }, { t: '2026-09-21', v: 8772 }] };
  const html = k.renderChart(cum, { now: NOW });
  assert.match(k.planChart([cum], { now: NOW }).summary, /^Instagram likes \(total\), Sep 14–21: 8,772 as of Sep 21/);
  assert.match(html, /<th scope="col" class="ck-num">Likes \(total\)<\/th>/);

  // K18: per-period change only from a running total.
  assert.throws(() => k.intervalsFrom(roll), (e) => e.code === 'not-cumulative');
  assert.throws(() => k.intervalsFrom({ id: 'x', metricKind: 'ratio', points: [{ t: '2026-09-01', v: 1 }, { t: '2026-09-08', v: 2 }] }), (e) => e.code === 'not-cumulative');
  assert.equal(k.intervalsFrom(cum).length, 1);
  assert.equal(k.intervalsFrom(lvl('l', [{ t: '2026-09-01', v: 1 }, { t: '2026-09-08', v: 3 }]))[0].v, 2);
});

test('w0bi u10 · 5. the legend and the "?" key draw each marker kind with the shape the chart draws', async () => {
  const k = await K();
  const ev = await load('components/chart-events.js');
  const s = lvl('m', [{ t: '2026-09-01', v: 100 }, { t: '2026-09-08', v: 110 }, { t: '2026-09-15', v: 120 }]);
  const markers = [
    { date: '2026-09-02', kind: 'pitch', label: 'Accepted' },
    { date: '2026-09-05', kind: 'playlist', label: 'Added' },
    { date: '2026-09-09', kind: 'note', label: 'Note' },
    { date: '2026-09-12', kind: 'release', label: 'Single' },
  ];
  const html = k.renderChart(s, { now: NOW, markers });
  const legend = html.slice(html.indexOf('<div class="ck-legend">'), html.indexOf('<details class="ck-keyall">'));
  for (const kind of ['pitch', 'playlist', 'note', 'release']) {
    const ekind = ev.eventKind(kind);
    const glyph = ev.eventGlyph(ekind.shape, 11, 6, ekind.color);
    assert.ok(legend.includes(glyph), `${kind}: the legend swatch is the chart's ${ekind.shape}`);
    // …and the chart itself draws that shape for the marker.
    const tag = { diamond: '<path class="chart-evt-glyph"', square: '<rect class="chart-evt-glyph"', triangle: '<path class="chart-evt-glyph"', bar: '<rect class="chart-evt-glyph"' }[ekind.shape];
    assert.ok(html.includes(tag), `${kind}: the chart draws a ${ekind.shape}`);
  }
  assert.ok(!/<circle cx="6" cy="6" r="3.4" fill="var\(--good\)"\/>/.test(legend), 'no round swatch for the diamond pitch mark');
  const key = k.fullKeyHtml();
  for (const kind of ['release', 'pitch', 'playlist', 'playlist-seen', 'milestone', 'note', 'tracking']) {
    const ekind = ev.eventKind(kind);
    assert.ok(key.includes(ev.eventGlyph(ekind.shape, 11, 6, ekind.color)), `full key: ${kind}`);
  }
  assert.match(key, /Several different events on one day/);
});

test('w0bi u10 · 6. minor: Central-day scope anchor, non-dates refused, the later instant kept', async () => {
  const k = await K();
  const ts = await load('components/time-scope.js');
  // 03:00Z on Sep 20 is Sep 19 in Central — the day the kernel files it under.
  assert.equal(k.dayNum('2026-09-20T03:00:00Z'), k.dayNum('2026-09-19'));
  assert.equal(ts.resolveScope('4w', { anchor: '2026-09-20T03:00:00Z' }).to, '2026-09-19');
  assert.equal(ts.resolveScope('4w', { anchor: '2026-09-20' }).to, '2026-09-20', 'a bare day is kept as stored');
  assert.equal(ts.resolveScope('all', { anchor: '2026-09-20', first: '2026-06-01T03:00:00Z' }).from, '2026-05-31');
  // A number that is neither a day number nor epoch ms is not a date.
  assert.equal(k.dayNum(20260901), null);
  assert.equal(k.dayNum(1e10), null);
  assert.equal(k.dayNum(Date.UTC(2026, 8, 20, 18)), k.dayNum('2026-09-20'));
  // Two readings on one day: the later INSTANT is kept, whatever the input order.
  for (const order of [[0, 1], [1, 0]]) {
    const pts = [{ t: '2026-09-20T20:00:00Z', v: 2 }, { t: '2026-09-20T10:00:00Z', v: 1 }];
    const s = k.defineSeries({ id: 'x', metricKind: 'level', points: order.map((i) => pts[i]) });
    assert.deepEqual(s.points.map((p) => p.v), [2], `order ${order}`);
  }
  // A recorded capture time decides between two same-day day-only readings.
  const s2 = k.defineSeries({ id: 'y', metricKind: 'level', points: [
    { t: '2026-09-20', v: 5, capturedAt: '2026-09-20T22:00:00Z' }, { t: '2026-09-20', v: 4, capturedAt: '2026-09-20T15:00:00Z' },
  ] });
  assert.deepEqual(s2.points.map((p) => p.v), [5]);
});

test('w0bi u10 · rendered-copy lint: kernel renderers and the Rule W / usual / K23 sentences pass the §4.2 lint', async () => {
  // Widens the u06 gate's 2-fixture rendered lint (verifier: "weak coverage")
  // to every kernel-backed renderer, in FAIL mode.
  const k = await K();
  const F = await load('lib/passport-format.js');
  const U = await load('adapters/_shared/usual.js');
  const { SERIES, MAX_IG_POSTS } = require('./opt-w0b-u12-fixtures.test.js');
  const text = (html) => String(html).replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
    .replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, ' ');
  const samples = [
    ['rolling', k.renderChart({ id: 'r', label: 'Delia Marsh', noun: 'monthly listeners', platform: 'spotify', metricKind: 'rolling:28d',
      points: [{ t: '2026-08-30', v: 12504, window: 'l28' }, { t: '2026-09-06', v: 12930, window: 'l28' }, { t: '2026-09-20', v: 12814, window: 'l28' }] }, { now: NOW })],
    ['gap + carried', k.renderChart(lvl('g', [{ t: '2026-07-01', v: 100 }, { t: '2026-07-08', v: 105 }, { t: '2026-08-13', v: 510 },
      { t: '2026-08-20', v: 520 }, { t: '2026-09-10', v: 520, carried: true }]), { now: NOW })],
    ['bars', k.renderIntervalBars({ id: 'd', noun: 'plays', metricKind: 'delta',
      intervals: [{ from: '2026-09-01', to: '2026-09-08', v: 5 }, { from: '2026-09-15', to: '2026-09-22', v: -6 }] }, { now: NOW })],
    ['full key', k.fullKeyHtml()],
  ];
  const ig = SERIES.maxInstagram;
  const u = U.usualFor(ig.points, ig.opts);
  const tn = U.timingNote(ig.points, MAX_IG_POSTS, u, ig.opts);
  samples.push(['usual + K23', [U.changeText(u.comparison, ig.words), U.usualSentence(u, ig.words), tn.lead, tn.baseRateText,
    tn.parts.sameTime, tn.parts.caveat].join(' | ')]);
  for (const [name, html] of samples) assert.deepEqual(F.formatLint(text(html)), [], name);
});
