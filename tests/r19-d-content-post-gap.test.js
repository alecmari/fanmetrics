'use strict';

// tests/r19-d-content-post-gap.test.js — 1.9 Plan D, Content Task 15: a
// missing reading on the post page is a gap, never a zero.
//
//   · "Since it was posted": a capture that did not read the metric breaks the
//     line there (one stroked run either side) and nothing is drawn at zero.
//   · post/adapter.js buildChart keeps the read model's null as null (it used
//     to run `points.map(Number)`, which turned a failed views read into 0).
//   · The read model's real shape (Task 14: a views series with a null in the
//     middle, and the captures list with views null for that capture) goes
//     through both and comes out as a gap in both.
//
// Plan deviation: the plan's sample called buildChart({ views: { points } });
// the real chart answer is { hasData, xLabels, series: [{ key, points }] }, so
// the test feeds that shape (the adapter's test export, like _fitMetricForTest).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const SOCIAL = path.join(__dirname, '..', 'renderer', 'social');
const load = (rel) => import(pathToFileURL(path.join(SOCIAL, rel)).href);

const DAY = 86400000;
const PUB = '2026-11-01T00:00:00.000Z';
const at = (d) => new Date(Date.parse(PUB) + d * DAY).toISOString();

// Since geometry (post-since.js): viewBox 720 x 132, PAD { t: 18, b: 14 }.
const IH = 132 - 18 - 14;
const yOf = (v, lo, hi) => Math.round((18 + (1 - (v - lo) / (hi - lo)) * IH) * 10) / 10;

function group({ views, publishedAt = PUB, days = null }) {
  const up = { postId: 7, pk: 'instagram', handle: 'artist', publishedAt, history: [] };
  const captures = views.map((v, i) => ({ capturedAt: at(days ? days[i] : i + 1), views: v, likes: 10 + i, comments: null, shares: null, saves: null }));
  const page = { key: 'g7', accountId: 'a1', status: 'ready', details: new Map([[7, { captures, comments: [] }]]) };
  return { g: { key: 'g7', first: up, uploads: [up] }, page };
}

async function renderSinceFor(opts) {
  const S = await load('screens/content/post-since.js');
  const { g, page } = group(opts);
  return S.renderSince(g, page, { activeArtistId: 'a1' });
}

test('a missing reading breaks the line; no point at zero', async () => {
  const svg = await renderSinceFor({ views: [1200, null, 1500] });
  assert.equal((svg.match(/<path[^>]*class="[^"]*since-line/g) || []).length, 2);
  // The domain is 1200..1500; a null drawn as 0 would sit at y(0).
  assert.doesNotMatch(svg, new RegExp(`cy="${yOf(0, 1200, 1500)}"`));
  assert.doesNotMatch(svg, /data-cv="0"/, 'no reading reports a made-up 0');
  // The missed capture is marked on the baseline, said in words, never a dot.
  assert.equal((svg.match(/class="ctnt-since__miss"/g) || []).length, 1);
  assert.match(svg, /<title>Not read in this capture<\/title>/);
  assert.equal((svg.match(/class="chart-hit"/g) || []).length, 2, 'only the two real readings are stops');
});

test('readings with no missing capture between them are one run', async () => {
  const svg = await renderSinceFor({ views: [1200, 1300, 1500] });
  assert.equal((svg.match(/<path[^>]*class="[^"]*since-line/g) || []).length, 1);
  assert.doesNotMatch(svg, /ctnt-since__miss/);
});

test('buildChart keeps null as null', async () => {
  const { _buildChartForTest: buildChart } = await load('screens/content/post/adapter.js');
  const out = buildChart({
    hasData: true,
    xLabels: [at(1), at(2), at(3)],
    series: [{ key: 'views', points: [3, null, '5'] }, { key: 'likes', points: [1, 2, 3] }],
  });
  assert.deepEqual(out.series.find((s) => s.key === 'views').points, [3, null, 5]);
  assert.deepEqual(out.series.find((s) => s.key === 'likes').points, [1, 2, 3]);
});

test('buildChart: the movement line reads the first and last real readings, never a null as 0', async () => {
  const { _buildChartForTest: buildChart } = await load('screens/content/post/adapter.js');
  const out = buildChart({
    hasData: true,
    xLabels: [at(1), at(2), at(3), at(4)],
    series: [{ key: 'views', points: [null, 1200, 1500, null] }, { key: 'likes', points: [1, 2, 3, 4] }],
  });
  assert.deepEqual(out.series.find((s) => s.key === 'views').points, [null, 1200, 1500, null]);
  assert.equal(out.movement.views.previous, 1200);
  assert.equal(out.movement.views.value, 1500);
  // Content WB fix wave (review M-2, M24): only real readings are counted.
  assert.equal(out.movement.views.capturesActual, 2);
});

test('the read model shape (Task 14): a views null in the middle is a gap in buildChart and in the Since chart', async () => {
  // The post-detail answer for one post whose second capture failed to read views.
  const answer = {
    chart: {
      hasData: true,
      xLabels: [at(1), at(2), at(3)],
      series: [{ key: 'views', points: [1200, null, 1500] }, { key: 'likes', points: [100, 140, 180] }],
    },
    captures: [
      { capturedAt: at(1), views: 1200, likes: 100, comments: null, shares: null, saves: null },
      { capturedAt: at(2), views: null, likes: 140, comments: null, shares: null, saves: null },
      { capturedAt: at(3), views: 1500, likes: 180, comments: null, shares: null, saves: null },
    ],
  };
  const { _buildChartForTest: buildChart } = await load('screens/content/post/adapter.js');
  assert.deepEqual(buildChart(answer.chart).series.find((s) => s.key === 'views').points, [1200, null, 1500]);
  const S = await load('screens/content/post-since.js');
  const up = { postId: 7, pk: 'tiktok', handle: 'artist', publishedAt: PUB, history: [] };
  const page = { key: 'g7', accountId: 'a1', status: 'ready', details: new Map([[7, { ...answer, comments: [] }]]) };
  const svg = S.renderSince({ key: 'g7', first: up, uploads: [up] }, page, { activeArtistId: 'a1' });
  assert.equal((svg.match(/<path[^>]*class="[^"]*since-line/g) || []).length, 2);
  assert.doesNotMatch(svg, /data-cv="0"/);
});
