'use strict';

// charts-linechart-axis-fixes.test.js — coverage for the FOUR shared-chart
// primitive fixes:
//   #1 x-axis label DEDUPE + COLLISION thinning
//   #2 endpoint value-label CLAMP + STAGGER
//   #3 xFracs emission for the audience "Followers, pooled" series
//   #4 connectGaps path (null / carried dropped in xFrac lockstep; default kept)

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

async function loadCharts() {
  return await import('file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'components', 'charts.js'));
}

// Count the number of <text class="chart-ax"> nodes positioned on the x-axis
// (y = height - padB + 20). We can't easily separate y-tick labels from x-axis
// labels by class alone, so tests below use distinctive label strings.
function xAxisTexts(svg) {
  const out = [];
  const re = /<text x="([\d.]+)" y="[\d.]+" text-anchor="middle" class="chart-ax">([^<]*)<\/text>/g;
  let m;
  while ((m = re.exec(svg)) !== null) out.push({ x: Number(m[1]), lab: m[2] });
  return out;
}

// ── #1 DEDUPE ────────────────────────────────────────────────────────────────

test('#1 x-labels — consecutive duplicate month strings collapse to first', async () => {
  const { lineChart } = await loadCharts();
  const out = lineChart({
    series: [{ points: [1, 2, 3, 4, 5, 6, 7], color: 'red' }],
    yMax: 7, yTicks: [7],
    xLabels: ['May 26', 'Jun 26', 'Jun 26', 'Jun 26', 'Jul 26', 'Jul 26', 'Jul 26'],
  });
  const texts = xAxisTexts(out).filter((t) => /May 26|Jun 26|Jul 26/.test(t.lab));
  const junCount = texts.filter((t) => t.lab === 'Jun 26').length;
  const julCount = texts.filter((t) => t.lab === 'Jul 26').length;
  assert.equal(junCount, 1, 'consecutive "Jun 26" run collapses to one');
  assert.equal(julCount, 1, 'consecutive "Jul 26" run collapses to one');
  assert.ok(texts.some((t) => t.lab === 'May 26'), 'first label survives');
});

// ── #1 COLLISION ─────────────────────────────────────────────────────────────

test('#1 x-labels — overlapping labels are thinned; first + last always kept', async () => {
  const { lineChart } = await loadCharts();
  // 12 distinct wide labels crammed into a narrow chart → collisions.
  const labs = ['Jan 01', 'Jan 08', 'Jan 15', 'Jan 22', 'Jan 29', 'Feb 05',
    'Feb 12', 'Feb 19', 'Feb 26', 'Mar 05', 'Mar 12', 'Mar 19'];
  const out = lineChart({
    series: [{ points: labs.map((_, i) => i + 1), color: 'red' }],
    yMax: 12, yTicks: [12],
    xLabels: labs,
    width: 360, // narrow → forces collisions
  });
  const texts = xAxisTexts(out).filter((t) => labs.includes(t.lab));
  assert.ok(texts.length < labs.length, 'some labels are thinned out');
  assert.equal(texts[0].lab, 'Jan 01', 'first label kept');
  assert.equal(texts[texts.length - 1].lab, 'Mar 19', 'last label kept');
  // No two kept labels overlap (min gap between box edges, ~0.6em/char at 11px).
  const halfW = (s) => (s.length * 11 * 0.6) / 2;
  for (let i = 1; i < texts.length; i++) {
    const a = texts[i - 1], b = texts[i];
    assert.ok((b.x - halfW(b.lab)) >= (a.x + halfW(a.lab)) - 0.5,
      `"${a.lab}" and "${b.lab}" must not overlap`);
  }
});

test('#1 x-labels — few well-spaced labels are all kept (no over-thinning)', async () => {
  const { lineChart } = await loadCharts();
  const out = lineChart({
    series: [{ points: [1, 2, 3], color: 'red' }],
    yMax: 3, yTicks: [3],
    xLabels: ['Mon', 'Wed', 'Fri'],
    width: 760,
  });
  const texts = xAxisTexts(out).filter((t) => ['Mon', 'Wed', 'Fri'].includes(t.lab));
  assert.equal(texts.length, 3, 'all three short spaced labels render');
});

// ── #2 ENDPOINT CLAMP ────────────────────────────────────────────────────────

test('#2 endpoint label — near right edge flips to end-anchor (clamped inside)', async () => {
  const { lineChart } = await loadCharts();
  // A series whose last point sits at the right edge (index-even, frac=1).
  const out = lineChart({
    series: [{ points: [10, 20, 30], color: 'red', name: 'Views' }],
    yMax: 30, yTicks: [30],
    width: 760, padR: 24,
    tipFmt: (v) => String(v * 100000), // wide value → would clip if start-anchored
  });
  const m = out.match(/<text class="ln-last-label"[^>]*>/);
  assert.ok(m, 'last-value label present');
  assert.ok(/text-anchor="end"/.test(m[0]), 'label flips to end-anchor near right edge');
  // The label x must sit at/left of the last-dot x (lx - 6), inside the viewBox.
  const xMatch = m[0].match(/x="([\d.]+)"/);
  assert.ok(Number(xMatch[1]) < 760, 'label x stays inside viewBox width');
});

test('#2 endpoint label — comfortably-fitting value keeps default right placement (byte-compat)', async () => {
  const { lineChart } = await loadCharts();
  const out = lineChart({
    series: [{ points: [1, 2, 3], color: 'red', name: 'Views' }],
    yMax: 3, yTicks: [3],
    tipFmt: (v) => String(v),
  });
  const m = out.match(/<text class="ln-last-label"[^>]*>/);
  assert.ok(m, 'last-value label present');
  assert.ok(!/text-anchor=/.test(m[0]), 'no text-anchor attr when placed right (default start)');
});

// ── #2 ENDPOINT STAGGER ──────────────────────────────────────────────────────

test('#2 endpoint labels — two series ending at the same y are staggered vertically', async () => {
  const { lineChart } = await loadCharts();
  // Two series whose last values map to the (near-)same y → chips would stack.
  const out = lineChart({
    series: [
      { points: [5, 5, 10], color: 'red', name: 'A' },
      { points: [5, 5, 10], color: 'blue', name: 'B' },
    ],
    yMax: 10, yTicks: [10],
    tipFmt: (v) => String(v),
  });
  const ys = [...out.matchAll(/<text class="ln-last-label"[^>]*y="([\d.]+)"/g)].map((x) => Number(x[1]));
  assert.equal(ys.length, 2, 'two endpoint labels rendered');
  assert.ok(Math.abs(ys[0] - ys[1]) >= 13, `endpoint labels staggered ≥ one line-height apart (got ${ys})`);
});

// ── #3 xFracs emission (audience followers adapter) ──────────────────────────
// The adapter derives xFracs from dates; verify the parallel-array math without
// needing the Electron IPC by exercising the same transform the adapter uses.

test('#3 audience followers — series with xFracs plots points at true calendar x', async () => {
  const { lineChart } = await loadCharts();
  // Non-uniform dates: a big gap between point 1 and point 2 must push point 2
  // to a LATER x than even index spacing would.
  const dates = ['2026-01-01', '2026-01-02', '2026-03-01'];
  const ms = (d) => new Date(`${d}T00:00:00Z`).getTime();
  const t0 = ms(dates[0]);
  const span = ms(dates[dates.length - 1]) - t0;
  const xFracs = dates.map((d) => (ms(d) - t0) / span);
  const out = lineChart({
    series: [{ points: [100, 110, 170], xFracs, color: 'red', name: 'Followers (total)' }],
    yMax: 200, yTicks: [200],
    width: 760, padL: 54, padR: 24,
    dots: false, // exercise ln-marker (n<=24 default would emit ln-dot instead)
  });
  // The middle point (Jan 2) should sit very close to the left edge, NOT at the
  // midpoint (which index-even spacing would give).
  const plotW = 760 - 54 - 24;
  const expectedMidX = 54 + xFracs[1] * plotW;
  const indexEvenMidX = 54 + 0.5 * plotW;
  const dot = out.match(/<circle class="ln-marker" cx="([\d.]+)"/g) || [];
  // Second ln-marker cx should match the xFrac position, not the index-even one.
  const cxs = [...out.matchAll(/class="ln-marker" cx="([\d.]+)"/g)].map((m) => Number(m[1]));
  assert.ok(cxs.length >= 2, 'markers rendered');
  assert.ok(Math.abs(cxs[1] - expectedMidX) < 2, `mid point at its true xFrac (${expectedMidX.toFixed(1)})`);
  assert.ok(Math.abs(cxs[1] - indexEvenMidX) > 50, 'mid point is NOT at the index-even midpoint');
});

// ── #4 connectGaps ───────────────────────────────────────────────────────────

test('#4 connectGaps — default (no flag) still lifts the pen at nulls', async () => {
  const { lineChart } = await loadCharts();
  const out = lineChart({
    series: [{ points: [1, null, 3, 4], color: 'red' }],
    yMax: 4, yTicks: [4],
  });
  const dMatch = out.match(/class="ln-path" d="([^"]+)"/);
  assert.ok(dMatch, 'stroke path present');
  // A null pen-lift produces a second "M" (new subpath) in the default path.
  const mCount = (dMatch[1].match(/M/g) || []).length;
  assert.ok(mCount >= 2, 'default path lifts the pen (≥2 subpaths) at the null');
});

test('#4 connectGaps — flag connects across nulls in ONE subpath', async () => {
  const { lineChart } = await loadCharts();
  const out = lineChart({
    series: [{ points: [1, null, 3, 4], color: 'red', connectGaps: true }],
    yMax: 4, yTicks: [4],
  });
  const dMatch = out.match(/class="ln-path" d="([^"]+)"/);
  assert.ok(dMatch, 'stroke path present');
  const mCount = (dMatch[1].match(/M/g) || []).length;
  assert.equal(mCount, 1, 'connectGaps yields a single connected subpath');
});

test('#4 connectGaps — dropped null keeps surviving points at their true xFracs', async () => {
  const { lineChart } = await loadCharts();
  // 4 points, index 1 is null. xFracs are true calendar positions.
  const xFracs = [0, 0.33, 0.66, 1];
  const out = lineChart({
    series: [{ points: [10, null, 30, 40], xFracs, color: 'red', connectGaps: true }],
    yMax: 40, yTicks: [40],
    width: 760, padL: 54, padR: 24,
  });
  const dMatch = out.match(/class="ln-path" d="([^"]+)"/);
  const plotW = 760 - 54 - 24;
  // First path coord = point 0 at xFrac 0 → padL. Verify the path starts there
  // and the SECOND coord corresponds to point index 2 (xFrac 0.66), NOT index 1.
  const firstX = Number(dMatch[1].match(/M([\d.]+)/)[1]);
  assert.ok(Math.abs(firstX - 54) < 1, 'path starts at first point true x');
  const survivorX = 54 + 0.66 * plotW;
  assert.ok(dMatch[1].includes(survivorX.toFixed(1)), 'surviving point uses its own xFrac (dropped in lockstep)');
});

test('#4 connectGaps — WINS over measured: path connects real captures, skipping carried', async () => {
  const { lineChart } = await loadCharts();
  // measured=[true,false,true]: index 1 is carried-forward. connectGaps should
  // skip it in the PATH (one 2-point segment through the two real captures),
  // while markers still render only at the real captures.
  const out = lineChart({
    series: [{
      points: [10, 10, 30],
      measured: [true, false, true],
      connectGaps: true,
      color: 'red',
    }],
    yMax: 30, yTicks: [30],
    dots: false, // exercise the ln-marker (measured-driven) path
    width: 760, padL: 54, padR: 24,
  });
  // connectGaps stroke path (not ln-measured/ln-carried) is emitted.
  assert.ok(/class="ln-path" d="[^"]+"/.test(out), 'connectGaps single ln-path present');
  assert.ok(!out.includes('ln-carried'), 'no dashed carried-segment path when connectGaps wins');
  const dMatch = out.match(/class="ln-path" d="([^"]+)"/);
  // Real captures are indices 0 and 2 → one M + one L (2-point segment), no cubic
  // through the carried midpoint.
  assert.equal((dMatch[1].match(/M/g) || []).length, 1, 'single subpath');
  // Markers only at the two real captures.
  const markerCount = (out.match(/class="ln-marker"/g) || []).length;
  assert.equal(markerCount, 2, 'markers only at the two real captures');
});

test('#4 connectGaps — <2 real points → no stroke path (honest)', async () => {
  const { lineChart } = await loadCharts();
  const out = lineChart({
    series: [{ points: [10, null, null], measured: [true, false, false], connectGaps: true, color: 'red' }],
    yMax: 10, yTicks: [10],
  });
  assert.ok(!/class="ln-path" d="M/.test(out), 'no line drawn from a single real point');
});
