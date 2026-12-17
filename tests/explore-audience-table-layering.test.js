'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

async function loadAudienceAdapter() {
  return import('file://' + path.resolve(
    ROOT, 'renderer', 'social', 'adapters', 'explore-audience-adapter.js',
  ));
}

async function loadChartTable() {
  return import('file://' + path.resolve(
    ROOT, 'renderer', 'social', 'components', 'chart-table.js',
  ));
}

test('Explore audience table VM owns mixed-series date shaping and honest gaps', async () => {
  const { buildAudienceChartTableVM } = await loadAudienceAdapter();
  const { chartTable } = await loadChartTable();
  const table = buildAudienceChartTableVM([
    {
      kind: 'followers', who: '@artist', platformKey: 'instagram',
      series: [
        { date: '2026-08-05', value: 120 },
        { date: '2026-08-03', value: 100 },
      ],
    },
    {
      kind: 'listeners', basePlatform: 'spotify', platformKey: 'spotify',
      series: [
        { date: '2026-08-04', value: 8000 },
        { date: '2026-08-05', value: 8200 },
      ],
    },
  ]);

  // 2026-09-30 1.6 W3 (B8): table dates are sentence case (no ALL CAPS) — pins updated deliberately.
  assert.deepEqual(table.xLabels, ['Aug 3, 2026', 'Aug 4, 2026', 'Aug 5, 2026']);
  assert.deepEqual(table.series, [
    { name: '@artist', points: [100, null, 120] },
    { name: 'Spotify monthly listeners', points: [null, 8000, 8200] },
  ]);
  assert.equal(table.rowHead, 'Capture date');
  assert.equal(table.caption, 'Captured followers and Spotify monthly listeners by capture date');

  const html = chartTable({ ...table, valueFmt: (value) => value.toLocaleString('en-US') });
  assert.match(html, /Captured followers and Spotify monthly listeners by capture date/);
  assert.match(html, />Spotify monthly listeners<\/th>/);
  // 2026-09-24 optimize-16 U27: was a count of "Not captured" cells (2); now
  // pins which series is absent on which capture date.
  const grid = {};
  for (const row of html.matchAll(/<tr><th scope="row">([^<]*)<\/th>([\s\S]*?)<\/tr>/g)) {
    grid[row[1]] = [...row[2].matchAll(/<td[^>]*>([^<]*)<\/td>/g)].map((c) => c[1]);
  }
  assert.deepEqual(grid, {
    'Aug 3, 2026': ['100', 'Not captured'],
    'Aug 4, 2026': ['Not captured', '8,000'],
    'Aug 5, 2026': ['120', '8,200'],
  }, 'each series is absent exactly on the dates it was not captured');
  assert.doesNotMatch(html, />0<\/td>/, 'missing dates are not fabricated as zero');
});

// 2026-09-25 optimize-16 w2a1: the Growth chart and its chart-table are
// retired (DESIGN-1.6 §5.5 draws followers as kernel small multiples). The
// layering rule is unchanged: the page's "View as table" renders the adapter's
// VM (explore-audience-adapter.js overTimeTable) and does no union, sorting or
// lookup of its own.
test('Explore audience "View as table" renderer only formats the adapter VM', () => {
  const source = fs.readFileSync(
    path.join(ROOT, 'renderer', 'social', 'screens', 'explore', 'audience.js'), 'utf8',
  );
  const start = source.indexOf('function vatTable(');
  const end = source.indexOf('\n}\n', start);
  assert.ok(start >= 0 && end > start, 'the audience table renderer should remain identifiable');
  const renderer = source.slice(start, end);
  assert.doesNotMatch(renderer, /new (?:Map|Set)/);
  assert.doesNotMatch(renderer, /\.sort\(/);
  assert.match(renderer, /table\.rows\.map/);
});
