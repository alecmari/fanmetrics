'use strict';

// MUS-38 (adapter re-fabrication, unit T1d2 item 1): renderer/social/adapters/
// discography-adapter.js's loadReleaseDetailVM used to map every chart series
// point through bare `Number(...)`. The discography read model documents a
// point BEFORE a platform's first real reading as `null` (never a fabricated
// 0 -- see electron/v2/read-models/discography-read-model.js's `seriesPoints.
// push(last)` comment). `Number(null) === 0`, so the adapter was silently
// re-coercing every one of those honest nulls back into a literal 0 right at
// the UI boundary -- undoing MUS-38 before the chart ever saw it.
// chart-lines.js documents null as "lift the pen" (no line/dot drawn) rather
// than a claim the platform had zero streams at that instant. This test pins
// the passthrough with a fixture proving a pre-tracking gap renders as a gap.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

async function loadAdapter() {
  const mod = await import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'adapters', 'discography-adapter.js')
  );
  return mod.loadReleaseDetailVM;
}

function installApiStub(rawDetail) {
  globalThis.window = {
    api: {
      v2: {
        discography: {
          releaseDetail: async () => rawDetail,
        },
      },
    },
  };
}

test('MUS-38: chart series points before a platform\'s first real reading pass through as null (a pre-tracking gap renders as a gap, never a fabricated 0)', async () => {
  const loadReleaseDetailVM = await loadAdapter();
  installApiStub({
    id: 'r1', title: 'Late Bloomer', releaseType: 'single', releaseDate: '2026-01-01',
    summary: [], table: [], total: null, history: [],
    chart: {
      xLabels: ['2026-01-01T00:00:00.000Z', '2026-01-08T00:00:00.000Z', '2026-01-15T00:00:00.000Z'],
      series: [{
        platformKey: 'spotify',
        // Amazon/apple joined late: no real reading until the third capture.
        // The read model emits null for the two captures before that (never 0).
        points: [null, null, 5000],
        measured: [false, false, true],
      }],
    },
  });

  const vm = await loadReleaseDetailVM('acct-1', 'r1');
  const series = vm.chart.series.find((s) => s.platformKey === 'spotify');
  assert.ok(series, 'series survives the .filter (points.length > 0 even with leading nulls)');
  assert.deepStrictEqual(
    series.points, [null, null, 5000],
    'leading nulls must pass through untouched -- Number(null) coercion would have produced [0, 0, 5000], '
    + 'fabricating a claim the platform had zero streams before it was ever tracked',
  );
  // Sanity: the real, non-null reading is still coerced to a proper Number.
  assert.strictEqual(typeof series.points[2], 'number');
  assert.strictEqual(series.points[2], 5000);
});

test('MUS-38: a mid-series null gap (carried-forward stops, platform goes dark, resumes) also passes through untouched', async () => {
  const loadReleaseDetailVM = await loadAdapter();
  installApiStub({
    id: 'r2', title: 'Gap Case', releaseType: 'single', releaseDate: '2026-01-01',
    summary: [], table: [], total: null, history: [],
    chart: {
      xLabels: ['2026-01-01T00:00:00.000Z', '2026-01-08T00:00:00.000Z', '2026-01-15T00:00:00.000Z', '2026-01-22T00:00:00.000Z'],
      series: [{
        platformKey: 'apple',
        points: [null, 100, 250, 250],
        measured: [false, true, true, false],
      }],
    },
  });

  const vm = await loadReleaseDetailVM('acct-1', 'r2');
  const series = vm.chart.series.find((s) => s.platformKey === 'apple');
  assert.deepStrictEqual(series.points, [null, 100, 250, 250]);
});

test('MUS-38: an all-real series (legacy read model / no leading gap) is unaffected -- every point stays a finite number', async () => {
  const loadReleaseDetailVM = await loadAdapter();
  installApiStub({
    id: 'r3', title: 'Day One', releaseType: 'single', releaseDate: '2026-01-01',
    summary: [], table: [], total: null, history: [],
    chart: {
      xLabels: ['2026-01-01T00:00:00.000Z', '2026-01-08T00:00:00.000Z'],
      series: [{
        platformKey: 'spotify',
        points: [10, 20],
        measured: [true, true],
      }],
    },
  });

  const vm = await loadReleaseDetailVM('acct-1', 'r3');
  const series = vm.chart.series.find((s) => s.platformKey === 'spotify');
  assert.deepStrictEqual(series.points, [10, 20]);
  assert.ok(series.points.every((p) => Number.isFinite(p)));
});
