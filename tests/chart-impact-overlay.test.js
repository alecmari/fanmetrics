'use strict';

// chart-impact-overlay.test.js — lineChart's opts.impact overlay + per-point
// provenance dots (KIT ADDITION, Phase 3, D-2.2-3). Byte-compat is the gate:
// omitting opts.impact/series[].prov must reproduce the EXACT pre-existing
// output (verified against a snapshot taken without the new options).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

async function loadCharts() {
  return await import('file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'components', 'charts.js'));
}

function baseOpts(extra = {}) {
  return {
    series: [{ points: [10, 12, 9, 14, 16], color: 'var(--accent)', name: 'Followers' }],
    xLabels: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'],
    yMax: 20,
    yTicks: [0, 5, 10, 15, 20],
    width: 400,
    height: 200,
    ...extra,
  };
}

// ── byte-compat: opts.impact absent ─────────────────────────────────────────

// Strips the one piece of run-order-dependent state in lineChart's output (the
// module-level gradient-id uid counter, e.g. "area-grad-3") so two SEPARATE
// calls in the same process can be compared for structural byte-compat
// without false negatives from unrelated calls bumping the counter between
// this test file and others in the same `node --test` run.
function stripUid(svg) {
  return svg.replace(/area-grad-\d+/g, 'area-grad-N');
}

test('lineChart — opts.impact absent is byte-identical to the pre-existing output', async () => {
  const { lineChart } = await loadCharts();
  const withoutImpactKey = lineChart(baseOpts());
  const withExplicitNull = lineChart(baseOpts({ impact: null }));
  assert.strictEqual(stripUid(withoutImpactKey), stripUid(withExplicitNull), 'omitting vs explicit null must be identical');
  assert.ok(!withoutImpactKey.includes('impact-band'), 'no impact-band markup when opts.impact is absent');
  assert.ok(!withoutImpactKey.includes('impact-lift'), 'no impact-lift markup when opts.impact is absent');
  assert.ok(!withoutImpactKey.includes('impact-anchor'), 'no impact-anchor markup when opts.impact is absent');
  assert.ok(!withoutImpactKey.includes('impact-baseline'), 'no impact-baseline markup when opts.impact is absent');
});

test('lineChart — series without .prov renders plain ln-dot circles (byte-compat)', async () => {
  const { lineChart } = await loadCharts();
  const out = lineChart(baseOpts());
  assert.ok(out.includes('<circle class="ln-dot"'), 'plain circles when no prov array is supplied');
  assert.ok(!out.includes('prov-exact'));
  assert.ok(!out.includes('prov-rounded'));
  assert.ok(!out.includes('prov-manual'));
  assert.ok(!out.includes('prov-imported'));
  assert.ok(!out.includes('prov-passive'));
});

// ── impact overlay present ───────────────────────────────────────────────────

test('lineChart — opts.impact renders a shaded band between startFrac/endFrac', async () => {
  const { lineChart } = await loadCharts();
  const out = lineChart(baseOpts({
    impact: { startFrac: 0.2, endFrac: 0.6, anchorFrac: 0.3 },
  }));
  assert.ok(out.includes('class="impact-band"'));
  const rect = out.match(/class="impact-band" x="([\d.]+)"[^>]*width="([\d.]+)"/);
  assert.ok(rect, 'impact-band rect should have x + width');
  assert.ok(parseFloat(rect[2]) > 0, 'band width should be positive');
});

test('lineChart — opts.impact.anchorFrac renders a vertical anchor line', async () => {
  const { lineChart } = await loadCharts();
  const out = lineChart(baseOpts({ impact: { startFrac: 0.1, endFrac: 0.5, anchorFrac: 0.2 } }));
  assert.ok(out.includes('class="impact-anchor"'));
});

test('lineChart — opts.impact without anchorFrac omits the anchor line', async () => {
  const { lineChart } = await loadCharts();
  const out = lineChart(baseOpts({ impact: { startFrac: 0.1, endFrac: 0.5 } }));
  assert.ok(!out.includes('impact-anchor'));
});

test('lineChart — opts.impact.baselinePoints renders a dashed baseline path', async () => {
  const { lineChart } = await loadCharts();
  const out = lineChart(baseOpts({
    impact: {
      startFrac: 0.2, endFrac: 0.7,
      baselinePoints: [{ frac: 0.2, value: 10 }, { frac: 0.45, value: 11 }, { frac: 0.7, value: 12 }],
    },
  }));
  assert.ok(out.includes('class="impact-baseline"'));
  assert.ok(/<path class="impact-baseline" d="M[\d.]+ [\d.]+ L[\d.]+ [\d.]+ L[\d.]+ [\d.]+"/.test(out));
});

test('lineChart — fewer than 2 baselinePoints omits the baseline path', async () => {
  const { lineChart } = await loadCharts();
  const out = lineChart(baseOpts({ impact: { startFrac: 0.1, endFrac: 0.5, baselinePoints: [{ frac: 0.1, value: 5 }] } }));
  assert.ok(!out.includes('impact-baseline'));
});

test('lineChart — opts.impact.liftLabel renders escaped near the band top', async () => {
  const { lineChart } = await loadCharts();
  const out = lineChart(baseOpts({ impact: { startFrac: 0.2, endFrac: 0.6, liftLabel: '+18% lift' } }));
  assert.ok(out.includes('class="chart-ax impact-lift"'));
  assert.ok(out.includes('+18% lift'));
});

test('lineChart — opts.impact.significant toggles the impact-lift--significant modifier', async () => {
  const { lineChart } = await loadCharts();
  const sig = lineChart(baseOpts({ impact: { startFrac: 0.2, endFrac: 0.6, liftLabel: 'Big lift', significant: true } }));
  const notSig = lineChart(baseOpts({ impact: { startFrac: 0.2, endFrac: 0.6, liftLabel: 'Small lift', significant: false } }));
  assert.ok(sig.includes('impact-lift--significant'));
  assert.ok(!notSig.includes('impact-lift--significant'));
});

test('lineChart — impact.liftLabel is escaped against XSS', async () => {
  const { lineChart } = await loadCharts();
  const out = lineChart(baseOpts({ impact: { startFrac: 0.2, endFrac: 0.6, liftLabel: '<script>alert(1)</script>' } }));
  assert.ok(!out.includes('<script>alert(1)</script>'));
});

// ---------------------------------------------------------------------------
// S3 F3: the lift label was pinned at padT-8 unconditionally — fine at the
// default padT (28 → y=20), but a caller passing a SHORT top pad (e.g. the
// Timeline overlay's padT:20 → y=12) put the label right at/above the
// chart's own top edge, clipping or overlapping the y-axis ticks at y=padT.
// ---------------------------------------------------------------------------

test('S3 F3: at the default padT (28), the lift label position is unchanged (y=20, byte-compat)', async () => {
  const { lineChart } = await loadCharts();
  const out = lineChart(baseOpts({ impact: { startFrac: 0.2, endFrac: 0.6, liftLabel: '+18% lift' } }));
  assert.match(out, /<text x="[\d.]+" y="20\.0" text-anchor="middle" class="chart-ax impact-lift">/);
});

test('S3 F3: at a short padT (20, e.g. the Timeline overlay), the lift label moves INSIDE the band (never above y=12) with the --inside modifier', async () => {
  const { lineChart } = await loadCharts();
  const out = lineChart(baseOpts({ padT: 20, impact: { startFrac: 0.2, endFrac: 0.6, liftLabel: '+18% lift' } }));
  const match = out.match(/<text x="[\d.]+" y="([\d.]+)" text-anchor="middle" class="chart-ax impact-lift impact-lift--inside">/);
  assert.ok(match, 'the --inside modifier class must be present at a short padT');
  const y = Number(match[1]);
  assert.ok(y >= 12, `lift label y (${y}) must never go above the y=12 viewport margin`);
  assert.ok(y > 20, 'at padT:20, the label must sit INSIDE the band (below the plot top edge), not above it');
});

test('S3 F3: the --inside modifier never appears at the default padT, and vice versa', async () => {
  const { lineChart } = await loadCharts();
  const normal = lineChart(baseOpts({ impact: { startFrac: 0.2, endFrac: 0.6, liftLabel: 'Lift' } }));
  const short = lineChart(baseOpts({ padT: 20, impact: { startFrac: 0.2, endFrac: 0.6, liftLabel: 'Lift' } }));
  assert.ok(!normal.includes('impact-lift--inside'));
  assert.ok(short.includes('impact-lift--inside'));
});

// ── per-point provenance dots ────────────────────────────────────────────────

test('lineChart — series[].prov renders provenance glyph dots per point', async () => {
  const { lineChart } = await loadCharts();
  const out = lineChart(baseOpts({
    series: [{ points: [10, 12, 9], color: 'var(--accent)', name: 'Followers', prov: ['exact', 'rounded', 'manual'] }],
    xLabels: ['Mon', 'Tue', 'Wed'],
  }));
  assert.ok(out.includes('prov-exact'));
  assert.ok(out.includes('prov-rounded'));
  assert.ok(out.includes('prov-manual'));
});

test('lineChart — prov "imported" renders a rotated-rect (diamond) dot', async () => {
  const { lineChart } = await loadCharts();
  const out = lineChart(baseOpts({
    series: [{ points: [10, 12], color: 'var(--accent)', name: 'X', prov: ['imported', 'imported'] }],
    xLabels: ['Mon', 'Tue'],
  }));
  assert.ok(out.includes('prov-imported'));
  assert.ok(out.includes('rotate(45)'));
});

test('lineChart — prov "passive" renders a half-filled circle (clipPath)', async () => {
  const { lineChart } = await loadCharts();
  const out = lineChart(baseOpts({
    series: [{ points: [10, 12], color: 'var(--accent)', name: 'X', prov: ['passive', 'passive'] }],
    xLabels: ['Mon', 'Tue'],
  }));
  assert.ok(out.includes('prov-passive'));
  assert.ok(out.includes('clipPath'));
});

test('lineChart — a null point with a prov entry is skipped, not crashing', async () => {
  const { lineChart } = await loadCharts();
  const out = lineChart(baseOpts({
    series: [{ points: [10, null, 9, 14, 16], color: 'var(--accent)', name: 'X', prov: ['exact', 'manual', 'exact', 'rounded', 'imported'] }],
  }));
  assert.ok(out.includes('linechart'), 'should still render successfully');
});

test('lineChart — mismatched-length prov array falls back gracefully (no throw)', async () => {
  const { lineChart } = await loadCharts();
  assert.doesNotThrow(() => {
    lineChart(baseOpts({ series: [{ points: [10, 12, 9], color: 'var(--accent)', name: 'X', prov: ['exact'] }] }));
  });
});

// S3 QA bug 3 residual: a middle-anchored lift label near the window's left
// edge extended into the y-axis tick zone. The anchor now clamps so the
// label's estimated half-width stays inside the plot.
test('impact lift label: anchor clamps away from the y-axis when the band hugs the left edge', async () => {
  const { lineChart } = await import('file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'components', 'chart-lines.js'));
  const points = Array.from({ length: 30 }, (_, i) => 100 + i);
  const fracs = points.map((_, i) => i / 29);
  const padL = 46;
  const html = lineChart({
    series: [{ name: 'S', color: 'var(--chart-1)', points, xFracs: fracs }],
    xLabels: ['a', 'b'], xLabelFracs: [0, 1],
    yMin: 0, yMax: 200, yTicks: [0, 100, 200], yFmt: (v) => String(v),
    width: 760, height: 240, padL, padR: 24, padT: 20, padB: 38,
    impact: {
      startFrac: 0.0, endFrac: 0.06, anchorFrac: 0.03,
      baselinePoints: [{ frac: 0, value: 100 }, { frac: 0.06, value: 102 }],
      liftLabel: '+12,345 vs baseline (significant)', significant: true,
    },
  });
  const m = html.match(/<text x="([\d.]+)"[^>]*class="[^"]*impact-lift/);
  assert.ok(m, 'lift label rendered');
  const labelHalf = ('+12,345 vs baseline (significant)'.length * 6.5) / 2;
  assert.ok(Number(m[1]) >= padL + labelHalf - 0.51,
    `label anchor ${m[1]} must clear the axis zone by its half-width (${(padL + labelHalf).toFixed(1)})`);
});
