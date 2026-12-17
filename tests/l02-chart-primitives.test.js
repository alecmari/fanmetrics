'use strict';

// l02-chart-primitives.test.js — the shared chart-primitive fixes from the
// iteration-1 polish campaign (lane L02), pinned so they cannot silently
// regress. Each test names the finding it locks down and the DESIGN-STANDARD
// section that finding cited.
//
//   A210/B105/B155 §8  a chart that emits hit targets is a keyboard focus stop
//   B163        §8     `markers:'none'` — points are for outliers, not beads
//   B154/B218   §4/§8  every chart SVG opts into chart-fit, so its declared
//                      type size is what actually paints
//   B106        §8     the Today trends axis ticks on intuitive intervals
//                      (log decades / nice-number steps) inside the observed
//                      range, never on a value no capture reached

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const R = (...p) => 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', ...p);

const SERIES = (n) => {
  const pts = [];
  for (let i = 0; i < n; i += 1) pts.push(100 + i * 3);
  return [{ name: 'S', color: 'var(--accent)', points: pts }];
};

test('A210 — a lineChart with hit targets is a keyboard focus stop and declares its shortcuts', async () => {
  const { lineChart } = await import(R('components', 'chart-lines.js'));
  const out = lineChart({ series: SERIES(12), yMax: 200, yTicks: [0, 100, 200], xLabels: [] });
  assert.ok(out.includes('class="chart-hit"'), 'precondition: this chart emits hit targets');
  assert.ok(out.includes('tabindex="0"'), 'must be reachable by keyboard');
  assert.ok(
    out.includes('aria-keyshortcuts="ArrowLeft ArrowRight Home End"'),
    'must declare the arrow-key readout shortcuts',
  );
});

test('A210 — an EMPTY chart adds no dead tab stop', async () => {
  const { lineChart } = await import(R('components', 'chart-lines.js'));
  const out = lineChart({ series: [], yMax: 0, yTicks: [] });
  assert.ok(!out.includes('tabindex="0"'), 'an empty state must not become a tab stop');
});

test('B154/B218 — every lineChart opts into chart-fit so its type paints at the declared size', async () => {
  const { lineChart } = await import(R('components', 'chart-lines.js'));
  const out = lineChart({ series: SERIES(6), yMax: 200, yTicks: [0, 100, 200] });
  assert.ok(out.includes('data-chart-fit="1"'), 'chart-fit opt-in marker must be stamped');
});

test('B163 — markers:"none" removes per-sample beads but keeps the endpoint dot and chip', async () => {
  const { lineChart } = await import(R('components', 'chart-lines.js'));
  const opts = { series: SERIES(90), yMax: 400, yTicks: [0, 200, 400], dots: false };
  const auto = lineChart(opts);
  const none = lineChart({ ...opts, markers: 'none' });
  const count = (s, needle) => s.split(needle).length - 1;
  assert.ok(count(auto, 'class="ln-marker"') > 0, 'precondition: the default still draws markers');
  assert.equal(count(none, 'class="ln-marker"'), 0, 'markers:"none" draws no per-sample marker');
  assert.equal(count(none, 'class="ln-last-dot"'), 1, 'the endpoint dot survives');
  assert.equal(count(none, 'class="ln-last-label"'), 1, 'the endpoint value chip survives');
  assert.ok(count(none, 'class="chart-hit"') > 0, 'every reading is still reachable through the readout');
});

test('B163 — markers default is unchanged (byte-identical to omitting the option)', async () => {
  const { lineChart } = await import(R('components', 'chart-lines.js'));
  const opts = { series: SERIES(90), yMax: 400, yTicks: [0, 200, 400], dots: false };
  // The area gradient carries a module-global uid that advances per call, so
  // normalise it away — everything else must match byte for byte.
  const norm = (s) => s.replace(/area-grad-\d+/g, 'area-grad-N');
  assert.equal(norm(lineChart({ ...opts, markers: 'auto' })), norm(lineChart(opts)));
});

test('B106 — a log axis ticks on the decades INSIDE the observed range', async () => {
  const { axisTicks } = await import(R('screens', 'today', 'widgets', 'metric-chart.js'));
  const t = axisTicks({ lo: 14, hi: 347400, useLog: true, bars: false });
  assert.deepEqual(t, [100, 1000, 10000, 100000]);
  assert.ok(t.every((v) => v >= 14 && v <= 347400), 'no tick may leave the observed band');
});

test('B106 — a linear axis ticks on a nice-number step inside the observed range', async () => {
  const { axisTicks } = await import(R('screens', 'today', 'widgets', 'metric-chart.js'));
  const t = axisTicks({ lo: 1000, hi: 4000, useLog: false, bars: false });
  assert.ok(t.length >= 3 && t.length <= 5, `expected ~4 ticks, got ${t.length}`);
  assert.ok(t.every((v) => v >= 1000 && v <= 4000), 'no tick may leave the observed band');
  assert.ok(t.every((v) => Number.isInteger(v / 1000) || Number.isInteger(v / 500)),
    'ticks sit on a nice step');
});

test('B106 — a range too narrow for an interval falls back to the observed extremes', async () => {
  const { axisTicks } = await import(R('screens', 'today', 'widgets', 'metric-chart.js'));
  assert.deepEqual(axisTicks({ lo: 500, hi: 500, useLog: false, bars: false }), [500]);
  const narrow = axisTicks({ lo: 900, hi: 1000, useLog: true, bars: false });
  assert.ok(narrow.length >= 2 && narrow[0] >= 900 && narrow[narrow.length - 1] <= 1000);
});

test('B251 — the Explore followers chart draws an x domain and its own sentence', async () => {
  // The whole screen module is heavy to boot in isolation, so this pins the
  // SOURCE contract: the month-tick emitter, the hairline baseline class and
  // the standalone-sentence element all exist in the chart's own file.
  // 2026-09-25 optimize-16 w2a1: the hand-built U-53 follower chart is
  // retired; DESIGN-1.6 §5.5 draws "Followers over time" as small multiples
  // through the chart kernel, which owns the date axis (calendar ticks) and
  // the one-line summary every chart carries (§4.9, K20). The contract moves
  // with it: the section renders through renderChart over one shared window.
  const fs = require('fs');
  const src = fs.readFileSync(
    path.resolve(__dirname, '..', 'renderer', 'social', 'screens', 'explore', 'audience', 'over-time.js'),
    'utf8',
  );
  assert.ok(src.includes("import { renderChart } from '../../../components/chart-kernel.js'"), 'the kernel draws the chart');
  // 2026-09-25 optimize-16 w2a1i: the call moved into panelChart(), which
  // passes the shared window when the page has one (range.from) — still one
  // shared x domain for every panel.
  assert.ok(/renderChart\(panel\.series, \{[^}]*window: range && range\.from \? \{ from: range\.from, to: range\.to \}/.test(src), 'over one shared x domain');
  const { renderChart } = await import(R('components', 'chart-kernel.js'));
  const html = renderChart({ id: 'a', label: '@a', noun: 'followers', platform: 'instagram', metricKind: 'level',
    points: [{ t: '2026-07-01', v: 100 }, { t: '2026-07-08', v: 110 }, { t: '2026-07-15', v: 120 }] },
  { width: 300, height: 110, window: { from: '2026-06-30', to: '2026-07-15' }, legend: false, footer: false, table: false });
  assert.match(html, /class="ck-summary"/, 'the chart carries its own sentence');
  assert.match(html, /role="img" aria-label="/, 'and names itself to a screen reader');
});

test('B217/B219 — the release dossier charts each carry a sentence, and cadence rows carry names', async () => {
  const fs = require('fs');
  const src = fs.readFileSync(
    path.resolve(__dirname, '..', 'renderer', 'social', 'screens', 'music', 'release-detail.js'),
    'utf8',
  );
  const notes = src.split('_chartSentence(').length - 1;
  assert.ok(notes >= 4, `expected the helper plus three call sites, saw ${notes}`);
  assert.ok(src.includes('mrd-cad-nm'), 'cadence rows print the platform name, not colour+icon only');
});

/* B269 — RETIRED 2026-08-27 (owner directive §10.6h, the potential-drivers
   rebuild).

   B269 pinned the two-row alternating label lane on the OLD timing family's
   listener chart: `ROW_DY` (alternating label baselines), `.xt-relleader` (the
   leader tick from each label back to its release diamond), and `SOFT_CHARS`
   (the never-truncate floor for short titles).

   That chart no longer exists. `families/timing.js` was rebuilt around the
   inverted question ("What might explain a rise?"), which starts from detected
   rises and ranks candidate events — there is no listener line and therefore no
   release diamonds for labels to alternate above.

   The pin is RETIRED rather than repointed because the mechanic was
   timing-only, verified three ways: `ROW_DY` and `SOFT_CHARS` were local consts
   inside the old chart builder and appear in no other module; `.xt-relleader`
   survives ONLY as an orphaned CSS rule in styles/22-explore-fam2.css, with no
   JS emitter left anywhere under renderer/social (the whole `.xt-*` block — 41
   rules — is dead and awaits one CSS sweep whenever css:build next runs).

   Nothing in this file is left guarding a two-row label lane because no chart
   in the app draws one. If a future chart reintroduces the mechanic, it gets a
   fresh pin against its own emitter — not this one resurrected against a
   different surface. */

/* ── B218 re-fix · the weekly axis owns a TICK POLICY ────────────────────────
   The first pass left the release axis to lineChart's collision sweep, which
   made the tick count a function of card width: 6 labels at 1440, all 12 back
   at 1920. These pin the policy itself (calendar-derived, width-independent)
   and the sparse-label plumbing it rides on. */

test('B218 — the weekly axis picks calendar majors, capped, regardless of width', async () => {
  const { _weeklyMonthLabels } = await import(R('screens', 'music', 'release-detail.js'));
  // 77 consecutive Mondays from 2024-12-09 — the seeded release's own span.
  const weeks = [];
  const d = new Date(Date.UTC(2024, 11, 9));
  for (let i = 0; i < 77; i += 1) {
    weeks.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() + 7);
  }
  const ticks = _weeklyMonthLabels(weeks);
  assert.equal(ticks.length, weeks.length, 'the array stays parallel to the data');
  const shown = ticks.filter((t) => t !== '');
  assert.ok(shown.length >= 3 && shown.length <= 6,
    `expected 3–6 majors, got ${shown.length}: ${JSON.stringify(shown)}`);
  // ONE format for the whole axis (span crosses years → every label carries a year)
  assert.ok(shown.every((s) => /^[A-Z][a-z]{2} ’\d{2}$/.test(s)),
    `mixed label formats: ${JSON.stringify(shown)}`);
  // Every major lands on a real captured week, and they run in order.
  const at = ticks.map((t, i) => (t ? i : -1)).filter((i) => i >= 0);
  assert.deepEqual(at, [...at].sort((a, b) => a - b), 'majors are in axis order');
  // Width-independence: the policy takes no width, so the same input is the
  // same axis at every viewport.
  assert.deepEqual(_weeklyMonthLabels(weeks), ticks);
});

test('B218 — a short span keeps bare month names and still caps the count', async () => {
  const { _weeklyMonthLabels } = await import(R('screens', 'music', 'release-detail.js'));
  const weeks = [];
  const d = new Date(Date.UTC(2026, 0, 5));
  for (let i = 0; i < 20; i += 1) { weeks.push(d.toISOString().slice(0, 10)); d.setUTCDate(d.getUTCDate() + 7); }
  const shown = _weeklyMonthLabels(weeks).filter((t) => t !== '');
  assert.ok(shown.length >= 3 && shown.length <= 6, `got ${shown.length}`);
  assert.ok(shown.every((s) => /^[A-Z][a-z]{2}$/.test(s)), `single-year axis must not print years: ${JSON.stringify(shown)}`);
  assert.deepEqual(shown, [...new Set(shown)], 'no repeated month label');
});

test('B218 — lineChart treats an empty xLabel as an axis HOLE, not a blank label', async () => {
  const { lineChart } = await import(R('components', 'chart-lines.js'));
  const labels = new Array(12).fill('');
  labels[0] = 'Jan'; labels[6] = 'Apr'; labels[11] = 'Jul';
  const out = lineChart({ series: SERIES(12), yMax: 200, yTicks: [0, 100, 200], xLabels: labels });
  const axText = [...out.matchAll(/class="chart-ax"[^>]*>([^<]*)</g)].map((m) => m[1]);
  assert.ok(!axText.includes(''), 'no blank axis <text> may be emitted');
  ['Jan', 'Apr', 'Jul'].forEach((l) => assert.ok(axText.includes(l), `${l} must survive`));
  // The kept labels keep their TRUE positions: dropping the holes must not
  // slide 'Apr' up next to 'Jan'. Its x sits near the middle of the span.
  const xs = [...out.matchAll(/<text x="([\d.]+)" y="[\d.]+" text-anchor="middle" class="chart-ax"/g)]
    .map((m) => Number(m[1]));
  assert.equal(xs.length, 3, `expected 3 axis labels, got ${xs.length}`);
  const [x0, x1, x2] = xs;
  assert.ok(x0 < x1 && x1 < x2, 'axis labels stay in order');
  const midFrac = (x1 - x0) / (x2 - x0);
  assert.ok(midFrac > 0.4 && midFrac < 0.7,
    `'Apr' (index 6 of 12) must sit mid-plot, got frac ${midFrac.toFixed(3)}`);
});

test('B218 — pointLabels still feed the hover readout when the axis is sparse', async () => {
  const { lineChart } = await import(R('components', 'chart-lines.js'));
  const pl = Array.from({ length: 12 }, (_, i) => `2026-01-${String(i + 1).padStart(2, '0')}`);
  const labels = new Array(12).fill(''); labels[0] = 'Jan';
  const out = lineChart({
    series: SERIES(12), yMax: 200, yTicks: [0, 100, 200], xLabels: labels, pointLabels: pl,
  });
  assert.ok(out.includes('2026-01-05'), 'a non-tick point still names its own date to the readout');
});
