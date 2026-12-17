'use strict';

// 2026-09-24 optimize-16 U2a:
//   item 23 — one release-type rule for labels AND the KPI breakdown
//   item 24 — the release PER WEEK chart marks capture-gap spans and an
//             in-progress final week instead of plotting them as normal weeks

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');

const rendererUrl = (rel) => pathToFileURL(path.join(__dirname, '..', 'renderer', 'social', rel)).href;

test('item 23: stored type wins; else the Apple title suffix; else the neutral "Release"', async () => {
  const { effectiveReleaseType, releaseTypeLabelOrNeutral } = await import(rendererUrl('adapters/discography-adapter.js'));
  assert.equal(effectiveReleaseType('Album', 'X - Single'), 'Album');
  assert.equal(effectiveReleaseType('', 'Paper Lanterns - Single'), 'single');
  assert.equal(effectiveReleaseType(null, 'The Daydreamer - EP'), 'ep');
  assert.equal(effectiveReleaseType(null, 'Laurel Blossom'), null);
  assert.equal(releaseTypeLabelOrNeutral(null, 'Laurel Blossom'), 'Release');
  assert.equal(releaseTypeLabelOrNeutral('', 'Y - EP'), 'EP');
  assert.equal(releaseTypeLabelOrNeutral('single', 'Y'), 'Single');
});

test('item 23: an untyped group is labelled "Release", never a guessed "Album"', async () => {
  const { loadDiscographyVM } = await import(rendererUrl('adapters/discography-adapter.js'));
  globalThis.window = globalThis.window || {};
  const prev = window.api;
  window.api = { v2: { discography: { load: async () => ({
    summary: [{ label: 'Releases', value: 3 }],
    sourceMix: [],
    foldedDuplicates: 2,
    releases: [
      { id: 'g', title: 'Grouped', releaseType: null, isGroup: true, memberCount: 1, members: [{ id: 'm', title: 'M', releaseType: 'single' }] },
      { id: 'u', title: 'Laurel Blossom', releaseType: '' },
      { id: 's', title: 'Hit - Single', releaseType: '' },
    ],
  }) } } };
  try {
    const vm = await loadDiscographyVM('acct');
    const g = vm.releases.find((r) => r.id === 'g');
    assert.equal(g.typeLabel, 'Release');
    assert.match(g.meta, /^Release · 1 song$/);
    const u = vm.releases.find((r) => r.id === 'u');
    assert.equal(u.releaseType, null);
    assert.equal(u.typeLabel, 'Release');
    const s = vm.releases.find((r) => r.id === 's');
    assert.equal(s.releaseType, 'single');
    assert.equal(s.typeLabel, 'Single');
    const card = vm.summary.find((c) => c.label === 'Releases');
    assert.equal(card.releasesCompound, '1 song · 2 other', 'untyped rows are "other", not silently singles');
    assert.equal(vm.foldedDuplicates, 2, 'the folded count reaches the VM');
  } finally {
    window.api = prev;
  }
});

function vmFrom(dates, points) {
  return { sparkChart: { dates, series: [{ platformKey: 'spotify', name: 'Spotify', points, measured: points.map(() => true) }] } };
}

test('item 24: a gain across a capture gap carries spanWeeks and plots as a per-week average', async () => {
  const { buildCaptureGrid, buildWeeklySeries, buildChartVM } = await import(rendererUrl('screens/music/release-detail.js'));
  // Mondays: Aug 3, Aug 10, (gap: Aug 17, Aug 24), Aug 31 — captured on Sundays so no week is partial.
  const dates = ['2026-08-09', '2026-08-16', '2026-09-06'];
  const pts = [1000, 1100, 1400];
  const { weeks } = buildWeeklySeries(buildCaptureGrid(vmFrom(dates, pts)));
  assert.deepEqual(weeks.map((w) => w.spanWeeks), [null, 1, 3]);
  assert.deepEqual(weeks.map((w) => w.delta), [null, 100, 300], 'raw delta is unchanged');
  assert.ok(weeks.every((w) => w.partial === false), 'every week ends on its Sunday');

  const chart = buildChartVM(vmFrom(dates, pts), { metric: 'week', range: 'life' });
  assert.deepEqual(chart.points, [null, 100, 100], '300 over 3 weeks plots as 100/week');
  assert.equal(chart.gapWeeks, 1);
  assert.match(chart.tableLabels[2], /avg\/week over 3 weeks/);
  const total = buildChartVM(vmFrom(dates, pts), { metric: 'total', range: 'life' });
  assert.deepEqual(total.points, [1000, 1100, 1400], 'the cumulative metric is untouched');
});

test('item 24: an in-progress final week is marked partial, not plotted, and named in the sentence', async () => {
  const { buildCaptureGrid, buildWeeklySeries, buildChartVM, renderReleaseDetailPanels } = await import(rendererUrl('screens/music/release-detail.js'));
  // Last capture Monday Sep 21 — its week runs to Sep 27, so it is in progress.
  const dates = ['2026-09-06', '2026-09-13', '2026-09-20', '2026-09-21'];
  const pts = [1000, 1200, 1500, 1500];
  const { weeks } = buildWeeklySeries(buildCaptureGrid(vmFrom(dates, pts)));
  assert.equal(weeks[weeks.length - 1].partial, true);
  assert.equal(weeks[weeks.length - 1].delta, 0);
  const chart = buildChartVM(vmFrom(dates, pts), { metric: 'week', range: 'life' });
  assert.equal(chart.points[chart.points.length - 1], null, 'the partial week is not drawn as a final 0');
  assert.equal(chart.tablePoints[chart.tablePoints.length - 1], 0, 'but the table still carries it');
  assert.match(chart.tableLabels[chart.tableLabels.length - 1], /in progress/);
  assert.deepEqual(chart.partialWeek, { week: '2026-09-21', soFar: 0 });
  if (typeof renderReleaseDetailPanels === 'function') {
    let html = '';
    try { html = renderReleaseDetailPanels(vmFrom(dates, pts), {}); } catch (_) { html = ''; }
    if (html) {
      assert.doesNotMatch(html, /last captured week \(Sep 21\) reads 0/);
      assert.match(html, /still in progress/);
    }
  }
});
