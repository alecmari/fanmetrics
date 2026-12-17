'use strict';
// 2026-09-24 visual audit — data-honesty regressions found on the live clone.
// Each test pins one defect that was visible on screen with real data.

const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { pathToFileURL } = require('url');

const rendererUrl = (rel) => pathToFileURL(path.join(__dirname, '..', 'renderer', 'social', rel)).href;

test('release weekly series: the first captured week is a baseline, not a lifetime-sized gain', async () => {
  const { buildCaptureGrid, buildWeeklySeries } = await import(rendererUrl('screens/music/release-detail.js'));
  const grid = buildCaptureGrid({
    sparkChart: {
      dates: ['2026-01-05', '2026-01-12', '2026-01-19'],
      series: [{ platformKey: 'spotify', name: 'Spotify', points: [1_800_000, 1_801_000, 1_803_500], measured: [true, true, true] }],
    },
  });
  const { weeks } = buildWeeklySeries(grid);
  assert.strictEqual(weeks[0].delta, null, 'no prior reading → no gain');
  assert.strictEqual(weeks[1].delta, 1000);
  assert.strictEqual(weeks[2].delta, 2500);
});

test('release weekly series: services captured on different days are differenced like-for-like', async () => {
  const { buildCaptureGrid, buildWeeklySeries } = await import(rendererUrl('screens/music/release-detail.js'));
  // Week 2 only captured YouTube Music; week 3 only Spotify.
  const grid = buildCaptureGrid({
    sparkChart: {
      dates: ['2026-01-05', '2026-01-12', '2026-01-19'],
      series: [
        { platformKey: 'spotify', name: 'Spotify', points: [1000, null, 1300], measured: [true, false, true] },
        { platformKey: 'youtubemusic', name: 'YouTube Music', points: [100, 150, null], measured: [true, true, false] },
      ],
    },
  });
  const { weeks } = buildWeeklySeries(grid);
  assert.strictEqual(weeks[1].delta, 50, 'only YTM moved in week 2 — Spotify missing is not a 1000-stream drop');
  assert.strictEqual(weeks[2].delta, 300, 'Spotify differenced against its own last reading');
  assert.deepStrictEqual(weeks.map((w) => w.total), [1100, 1150, 1450], 'total carries each service forward — no saw-tooth');
});

test('compact(): no "1000k" / "1000M" at rung boundaries, and a B rung exists', async () => {
  const { compact } = await import(rendererUrl('adapters/_shared/format.js'));
  assert.strictEqual(compact(999_950), '1M');
  // 2026-09-25 optimize-16 w0b (u06 format kernel): uppercase K.
  // 2026-09-25 optimize-16 w0b (u06 fix round): U+2212 minus.
  assert.strictEqual(compact(-999_950), '\u22121M');
  assert.strictEqual(compact(999_949), '999.9K');
  assert.strictEqual(compact(1_240_000_000), '1.24B');
  assert.strictEqual(compact(999_999_999), '1B');
});

test('Today metric chart: a narrow integer range never prints duplicate axis labels', async () => {
  const { axisTicks } = await import(rendererUrl('screens/today/widgets/metric-chart.js'));
  const amazon = axisTicks({ lo: 108, hi: 109, useLog: false, bars: false });
  assert.ok(amazon.every((v) => Number.isInteger(v)), 'no fractional follower rules: ' + amazon.join(','));
});

test('cusum-quiet-gainer: one saturating step followed by flat weeks is not a sustained rise', () => {
  const { run } = require('../electron/v2/engine/detectors/cusum-quiet-gainer.js');
  const diffDays = (a, b) => Math.round((Date.parse(a) - Date.parse(b)) / 86400000);
  const MICROS = 1_000_000n;
  // 16 weekly Mondays: flat at 0 long enough to seat the 8-delta baseline,
  // one +999 step, then flat. The live DB carried exactly this as "0/wk vs 0
  // baseline" rises; HEAD before the fix raised 1 candidate on this series.
  const points = [];
  for (let w = 0; w < 16; w += 1) {
    const day = new Date(Date.UTC(2026, 5, 1 + w * 7)).toISOString().slice(0, 10);
    points.push({ day, week: day, value: (w < 11 ? 0n : 999n) * MICROS, source: 'youtubemusic' });
  }
  const candidates = run([{ entity: 'Song', metric: 'streams:youtubemusic', windowType: 'counter', points }], diffDays);
  assert.strictEqual(candidates.length, 0, 'flat weeks after a single step must not count as sustained');
});
