'use strict';

// UNIT FIX-RM B1: two sites re-fabricated a measured zero out of a
// never-reported platform because `Number(null) === 0`:
//
//   1. renderer/social/screens/music/release-detail.js's `_finite(v)` did
//      `const n = Number(v); return Number.isFinite(n) ? n : null;` --
//      `Number(null)` IS finite (0), so a platform that was never captured at
//      a given point (an honest `null` from the read model's own sparkChart)
//      silently became a measured 0. Fixed to
//      `(v == null || !Number.isFinite(Number(v))) ? null : Number(v)`, which
//      `buildCaptureGrid`/`buildWeeklySeries` both build on.
//   2. (war-room-view.js's `_renderStreamsMini` had the same coercion; the war
//      room was deleted 2026-09-30 as unreachable, and its two pins with it.)
//
// The release-detail fix is pinned here by its OBSERVABLE effect: a never-reported
// point must render as a typed absence (a dash / "Not captured"), never a
// printed "0" that a reader would mistake for a measured, real zero.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
function rendererUrl(rel) {
  return 'file://' + path.join(ROOT, 'renderer', 'social', rel);
}

// ── 1. release-detail.js: buildCaptureGrid / buildWeeklySeries ──────────────

async function loadReleaseDetail() {
  return import(rendererUrl('screens/music/release-detail.js'));
}

test('B1: buildCaptureGrid — a never-reported point (null) stays null, never a fabricated 0', async () => {
  const { buildCaptureGrid } = await loadReleaseDetail();
  const vm = {
    sparkChart: {
      dates: ['2026-01-01', '2026-01-08', '2026-01-15'],
      series: [{
        platformKey: 'spotify',
        name: 'Spotify',
        // Amazon-shaped gap: no reading at all for the middle capture.
        points: [100, null, 300],
        measured: [true, false, true],
      }],
    },
  };
  const grid = buildCaptureGrid(vm);
  const platform = grid.platforms.find((p) => p.platformKey === 'spotify');
  assert.ok(platform, 'the series survives (has real points either side of the null)');
  assert.deepStrictEqual(
    platform.points, [100, null, 300],
    'the never-reported middle point must pass through as null -- Number(null) coercion '
    + 'would have produced [100, 0, 300], fabricating a claim the platform measured a real zero',
  );
});

test('B1: buildCaptureGrid — a genuine measured zero stays a real 0, never collapsed to null either', async () => {
  const { buildCaptureGrid } = await loadReleaseDetail();
  const vm = {
    sparkChart: {
      dates: ['2026-01-01', '2026-01-08'],
      series: [{ platformKey: 'spotify', name: 'Spotify', points: [0, 50], measured: [true, true] }],
    },
  };
  const grid = buildCaptureGrid(vm);
  const platform = grid.platforms.find((p) => p.platformKey === 'spotify');
  assert.strictEqual(platform.points[0], 0, 'a real captured zero must stay 0, not be swallowed into null');
  assert.strictEqual(typeof platform.points[0], 'number');
});

test('B1: buildWeeklySeries — a week where every platform is null (never captured that week) has a null total, not a fabricated 0', async () => {
  const { buildCaptureGrid, buildWeeklySeries } = await loadReleaseDetail();
  // Both weeks' Mondays: 2026-01-05 and 2026-01-12.
  const vm = {
    sparkChart: {
      dates: ['2026-01-05', '2026-01-12'],
      series: [{ platformKey: 'spotify', name: 'Spotify', points: [null, 500], measured: [false, true] }],
    },
  };
  const grid = buildCaptureGrid(vm);
  const { weeks } = buildWeeklySeries(grid);
  assert.strictEqual(weeks.length, 2);
  assert.strictEqual(weeks[0].total, null, 'no platform reported this week -- the total must be null, not 0');
  assert.strictEqual(weeks[0].byPlatform.spotify, null);
  assert.strictEqual(weeks[1].total, 500);
});
