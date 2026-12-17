'use strict';

// Forward-fill display honesty — RENDERER side (adapter + view).
//
// The discography read model carries each platform's last cumulative value
// FORWARD across the union of capture dates so a chart line stays continuous.
// That makes a sparse platform draw a perfectly straight line and the weekly
// history repeat identical totals. The read model now flags carried-forward data
// (chart.series[].measured[], history[].measured/delta, summary anchorDate); the
// renderer must make it VISUALLY distinct and fix the misleading "this week" label.
//
// This pins the renderer contract that the read-model fix is wired through:
//   (a) a carried history row is flagged stale in the VM AND muted in the markup,
//       with a per-row "+0"/"−n" delta;
//   (b) the headline summary delta reads "since {Mon D}" (NOT "this week") when the
//       prior anchor is more than ~a week before the latest capture;
//   (c) each chart series carries a measured[] aligned to its points AFTER the
//       screen adapter windows the chart by a date range;
//   (d) the chart renders measured-aware (a dashed .ln-carried segment) and the
//       weekly-history view mutes stale rows + shows the delta — and trends stays
//       byte-identical (a series WITHOUT measured renders no .ln-carried).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

async function loadScreenAdapter() {
  const mod = await import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'screens', 'music', 'release', 'adapter.js')
  );
  return mod.loadReleaseDetailVM;
}
async function loadView() {
  return import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'screens', 'music', 'release', 'view.js')
  );
}
async function loadCharts() {
  return import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'components', 'charts.js')
  );
}

// A read-model-shaped response carrying the forward-fill honesty fields. Mirrors
// the "Release and Be Still" scenario in tests/discography-forward-fill-honesty.js:
// Spotify measured May 31 + Jun 24, carried forward across a Jun 10 NULL capture.
function detailResponse(overrides = {}) {
  return {
    id: 'rel-be-free',
    title: 'Release and Be Still',
    releaseType: 'Single',
    releaseDate: '2026-05-31',
    summary: [
      // Anchor is May 31; latest capture is Jun 24 → 24 days → "since May 31".
      { label: 'Total streams', value: 1510987, delta: 13340, deltaPct: 0.9, anchorDate: '2026-05-31' },
      { label: 'Spotify saves', value: 372, delta: null },
    ],
    chart: {
      xLabels: ['2026-05-31', '2026-06-10', '2026-06-24'],
      series: [
        { platformKey: 'spotify', points: [1497647, 1497647, 1510987], measured: [true, false, true] },
      ],
    },
    table: [
      { platformKey: 'spotify', total: 1510987, week: 13340, source: 'imported' },
    ],
    total: { total: 1510987, week: 13340, weekAnchorDate: '2026-05-31', source: '—' },
    history: [
      { week: '2026-06-24', value: 1510987, measured: true, delta: 13340 },
      { week: '2026-06-10', value: 1497647, measured: false, delta: 0 },
      { week: '2026-05-31', value: 1497647, measured: true, delta: null },
    ],
    ...overrides,
  };
}

function installApiStub(response) {
  globalThis.window = {
    api: { v2: { discography: { releaseDetail: async () => response } } },
  };
}

// ── (a) carried history row → stale flag in VM + muted markup ────────────────

test('history VM: a carried-forward week is measured=false with a "+0" delta; real weeks carry their delta', async () => {
  const loadReleaseDetailVM = await loadScreenAdapter();
  installApiStub(detailResponse());
  const vm = await loadReleaseDetailVM('artist-1', 'rel-be-free', { rangeDays: 0 });

  const byWeek = new Map(vm.history.map((h) => [h.weekDate.slice(0, 10), h]));

  const carried = byWeek.get('2026-06-10');
  assert.ok(carried, 'Jun 10 row present');
  assert.equal(carried.measured, false, 'windowed-only NULL week is NOT a measurement');
  assert.equal(carried.delta, '+0', 'unchanged carried week reads "+0", not blank or fabricated growth');

  const real = byWeek.get('2026-06-24');
  assert.equal(real.measured, true, 'Jun 24 had a real measurement');
  assert.equal(real.delta, '+13,340', 'real week carries its signed delta');

  const oldest = byWeek.get('2026-05-31');
  assert.equal(oldest.measured, true, 'first real reading is measured');
  assert.equal(oldest.delta, null, 'oldest row has no prior to difference against (no fabricated +0)');
});

test('history VIEW: a stale row gets the muted .hist-stale treatment + "carried forward" tag + delta chip', async () => {
  const loadReleaseDetailVM = await loadScreenAdapter();
  const view = await loadView();
  installApiStub(detailResponse());
  const vm = await loadReleaseDetailVM('artist-1', 'rel-be-free', { rangeDays: 0 });
  const html = view.renderReleaseDetailView(vm, {});

  assert.match(html, /class="hist-row hist-stale"/, 'the carried week renders the muted stale row class');
  assert.match(html, /class="hist-stale-tag"[^>]*>carried forward</, 'stale row gets the "carried forward" tag');
  assert.match(html, /title="This week carried prior values forward[^"]*"/, 'stale tag carries an explanatory title');
  assert.match(html, /class="hist-delta pos">\+0</, 'the carried week shows a "+0" delta chip');
  // A real (non-stale) row must NOT carry the stale class.
  assert.match(html, /class="hist-row">/, 'real weeks render as a normal (non-stale) row');
});

// ── (b) delta label derives from the true anchor span ───────────────────────

test('summary delta label: reads "since {Mon D}" when the anchor is > a week before the latest capture', async () => {
  const loadReleaseDetailVM = await loadScreenAdapter();
  installApiStub(detailResponse());
  const vm = await loadReleaseDetailVM('artist-1', 'rel-be-free', { rangeDays: 0 });

  const streams = vm.summary.find((c) => c.label === 'Total streams');
  assert.ok(streams.delta, 'streams card carries a delta label');
  assert.match(streams.delta, /since May 31/, 'a 24-day anchor span reads "since May 31", not "this week"');
  assert.doesNotMatch(streams.delta, /this week/, 'the misleading "this week" suffix is gone');
  assert.match(streams.delta, /\(\+0\.9%\)/, 'the percent is preserved');
});

test('summary delta label: keeps "this week" when the anchor is within ~7 days of the latest capture', async () => {
  const loadReleaseDetailVM = await loadScreenAdapter();
  // Anchor Jun 17, latest Jun 24 → 7 days → still "this week".
  installApiStub(detailResponse({
    summary: [
      { label: 'Total streams', value: 1510987, delta: 13340, deltaPct: 0.9, anchorDate: '2026-06-17' },
    ],
    chart: {
      xLabels: ['2026-06-17', '2026-06-24'],
      series: [{ platformKey: 'spotify', points: [1497647, 1510987], measured: [true, true] }],
    },
  }));
  const vm = await loadReleaseDetailVM('artist-1', 'rel-be-free', { rangeDays: 0 });
  const streams = vm.summary.find((c) => c.label === 'Total streams');
  assert.match(streams.delta, /this week/, 'a 7-day span keeps the honest "this week" wording');
  assert.doesNotMatch(streams.delta, /since/, 'no "since" suffix for an in-week anchor');
});

// ── (c) measured[] stays index-aligned with points AFTER windowing ──────────

test('chart series VM: measured[] is windowed in lockstep with points', async () => {
  const loadReleaseDetailVM = await loadScreenAdapter();
  installApiStub(detailResponse());

  // Full range (All): measured spans all three captures.
  const all = await loadReleaseDetailVM('artist-1', 'rel-be-free', { rangeDays: 0 });
  const sAll = all.chart.series.find((s) => s.platformKey === 'spotify');
  assert.deepEqual(sAll.points, [1497647, 1497647, 1510987], 'full series points');
  assert.deepEqual(sAll.measured, [true, false, true], 'full series measured aligned to points');
  assert.equal(sAll.measured.length, sAll.points.length, 'measured length === points length');

  // Narrow window: 30d range over a span that EXCEEDS 30 days so the oldest
  // capture is dropped and the measured[] is sliced with the same index set.
  // Captures Apr 1 / May 31 / Jun 24; latest Jun 24, cutoff = May 25 → Apr 1 is
  // dropped, May 31 + Jun 24 kept. (30 is a valid RANGE value; an off-list range
  // like 16 silently falls back to All — covered implicitly by the full-range case.)
  installApiStub(detailResponse({
    chart: {
      xLabels: ['2026-04-01', '2026-05-31', '2026-06-24'],
      series: [{ platformKey: 'spotify', points: [1400000, 1497647, 1510987], measured: [true, false, true] }],
    },
  }));
  const win = await loadReleaseDetailVM('artist-1', 'rel-be-free', { rangeDays: 30 });
  const sWin = win.chart.series.find((s) => s.platformKey === 'spotify');
  assert.equal(sWin.points.length, sWin.measured.length, 'windowed measured stays aligned to windowed points');
  assert.deepEqual(sWin.points, [1497647, 1510987], 'window keeps the last two captures (May 31 + Jun 24)');
  assert.deepEqual(sWin.measured, [false, true], 'measured sliced with the SAME index set (May 31 carried, Jun 24 real)');
});

test('chart VM: hasCarried is true when a visible windowed series has a carried-forward point', async () => {
  const loadReleaseDetailVM = await loadScreenAdapter();
  installApiStub(detailResponse());
  const vm = await loadReleaseDetailVM('artist-1', 'rel-be-free', { rangeDays: 0 });
  assert.equal(vm.chart.hasCarried, true, 'a carried Jun-10 point sets the footnote gate');
});

// ── (d) chart renders measured-aware; trends stays byte-identical ───────────

test('lineChart: a series with carried points renders a dashed .ln-carried segment + solid .ln-measured', async () => {
  const { lineChart } = await loadCharts();
  // measured [true,true,false,true]: segment 0→1 is measured→measured (SOLID);
  // 1→2 (real→carried) and 2→3 (carried→real) both touch the carried point (DASHED).
  const svg = lineChart({
    series: [{ platform: 'spotify', name: 'Spotify', color: '#1DB954',
      points: [100, 110, 110, 130], measured: [true, true, false, true] }],
    xLabels: ['a', 'b', 'c', 'd'],
    yMax: 200, yTicks: [0, 100, 200], width: 760, height: 300, dots: false,
  });
  assert.match(svg, /class="ln-path ln-measured"/, 'measured→measured segment is solid');
  assert.match(svg, /class="ln-path ln-carried"[^>]*stroke-dasharray="3 4"/, 'carried segment is dashed + lower-emphasis');
  // Markers only at the real readings (3 of them: indices 0,1,3) — never the carried point (index 2).
  const markerCount = (svg.match(/class="ln-marker"/g) || []).length;
  assert.equal(markerCount, 3, 'markers render only at the three measured points, not the carried one');
});

test('lineChart: a series WITHOUT measured is byte-identical (no .ln-carried) — trends stays unchanged', async () => {
  const { lineChart } = await loadCharts();
  const base = { series: [{ platform: 'spotify', name: 'Spotify', color: '#1DB954', points: [100, 110, 130] }],
    xLabels: ['a', 'b', 'c'], yMax: 200, yTicks: [0, 100, 200], width: 760, height: 300, dots: false };
  const a = lineChart(base);
  const b = lineChart(base);
  // §7 auto-fill assigns a unique gradient id per render (module-level counter), so
  // the id token differs between two calls but the rest of the SVG must be identical.
  const normalize = s => s.replace(/id="area-grad-\d+"/g, 'id="area-grad-X"').replace(/url\(#area-grad-\d+\)/g, 'url(#area-grad-X)');
  assert.equal(normalize(a), normalize(b), 'deterministic output (excluding gradient id counter)');
  assert.doesNotMatch(a, /ln-carried/, 'no carried-forward treatment without a measured array');
  assert.doesNotMatch(a, /ln-measured/, 'no measured-segment split without a measured array');
  assert.match(a, /class="ln-path"/, 'still a single solid stroke path (legacy behavior)');
});

test('lineChart: an all-true measured array is a NO-OP (no carried segment, all points real)', async () => {
  const { lineChart } = await loadCharts();
  const svg = lineChart({
    series: [{ platform: 'spotify', name: 'Spotify', color: '#1DB954',
      points: [100, 110, 130], measured: [true, true, true] }],
    xLabels: ['a', 'b', 'c'], yMax: 200, yTicks: [0, 100, 200], width: 760, height: 300, dots: false,
  });
  assert.doesNotMatch(svg, /ln-carried/, 'no carried segment when every point is measured');
});
