'use strict';

// tests/opt-w2-u24-rail-heat.test.js — the release rail, the heat-table
// component and the stylesheet invariants of the Catalog report
// (DESIGN-1.6 §5.4 "Rail", "Catalog report"; §2.1 no glass on content; §6
// width policy; §7). optimize-16 w2a1, unit u24-catalog, 2026-09-25.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');

const { streams } = require('./_numbers17-streams.cjs');
const ROOT = path.resolve(__dirname, '..');
const url = (rel) => 'file://' + path.join(ROOT, 'renderer', 'social', rel);
const css = (f) => fs.readFileSync(path.join(ROOT, 'renderer', 'social', 'styles', f), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '');

async function railFixture() {
  const { buildCatalogReport } = await import(url('screens/music/catalog/report-model.js'));
  const { buildMusicRailVM } = await import(url('adapters/music-adapter.js'));
  const releases = [
    { id: 'alb', title: 'The Quiet Acres', isGroup: true, typeLabel: 'Album', releaseDate: '2014-05-20', members: [{ id: 't1' }, { id: 't2' }] },
    { id: 's1', title: 'Heartland <feat>', typeLabel: 'Single', releaseDate: '2013-07-16T00:00:00Z' },
    { id: 'up', title: 'Blue Fields', releaseDate: '2026-11-13T00:00:00Z' },
    { id: 'old', title: 'Laurel Blossom', releaseDate: null },
  ];
  const readings = [
    { releaseId: 't1', at: '2026-09-13', streams: 100, own7d: 10 }, { releaseId: 't1', at: '2026-09-20', streams: 120, own7d: 12 },
    { releaseId: 't2', at: '2026-09-13', streams: 200, own7d: 20 }, { releaseId: 't2', at: '2026-09-20', streams: 230, own7d: null },
    { releaseId: 's1', at: '2026-09-13', streams: 8000, own7d: 8 }, { releaseId: 's1', at: '2026-09-20', streams: 8084, own7d: 3 },
  ];
  const report = buildCatalogReport({ releases, readings, today: '2026-09-25' });
  return buildMusicRailVM({ releases, report, reportState: 'ok' }, null, null);
}

test('rail VM: every release, Spotify figures only, album line 2, partial albums, upcoming days', async () => {
  const vm = await railFixture();
  const by = Object.fromEntries(vm.all.map((r) => [r.id, r]));
  assert.equal(vm.all.length, 4);
  assert.deepEqual(by.alb.week, { n: 12, partial: { n: 1, of: 2 }, day: '2026-09-20' });
  assert.equal(by.alb.line2, 'Album · 2 tracks · 2014');
  assert.equal(by.alb.allTime, 350);
  assert.equal(by.s1.line2, 'Single · 2013');
  assert.equal(by.up.upcoming.days, 49);
  assert.equal(by.old.line2, 'Release · date not on file');
  assert.equal(by.old.week, null);
  assert.equal(by.old.reason, 'not_on_spotify');
  assert.deepEqual(vm.rows.map((r) => r.id).sort(), ['alb', 's1']);
});

// numbers-17: the rail ranks by the combined streams gained (each service over
// its own window). The album has a partial Spotify read; the single has two services.
const RAIL_STREAMS = {
  alb: streams({ spotify: { lifetime: 350, gain: 30, span: 7, tracks: { read: 2, fresh: 2, measured: 2, total: 2 } } }, { coverageOf: 2, tracksTotal: 2 }),
  s1: streams({ spotify: { lifetime: 8084, gain: 84, span: 7, own7d: 3 }, applemusic: { lifetime: 2000, gain: 40, span: 9, from: '2026-09-11', to: '2026-09-20' } }, { coverageOf: 2 }),
};
const railDiscography = () => ({
  releases: [
    { id: 'alb', title: 'The Quiet Acres', ...RAIL_STREAMS.alb },
    { id: 's1', title: 'Heartland <feat>', ...RAIL_STREAMS.s1 },
    { id: 'up', title: 'Blue Fields' },
    { id: 'old', title: 'Laurel Blossom' },
  ],
});

test('rail: header "gained | total" with its one-line caption; Sort offers the four orders', async () => {
  const { renderMusicRail } = await import(url('screens/music/rail.js'));
  const html = renderMusicRail(await railFixture(), { mediaCache: {}, discographySort: 'week', discography: railDiscography() });
  assert.match(html, /<h2 class="mrl-head-t">Releases /);
  // design-17 U2: the gained | total pair is a real segmented control over the sort.
  // 1.9 Task 8a: the K2 kit tablist (was `.seg` buttons with aria-pressed).
  assert.match(html, /aria-selected="true" tabindex="0" data-action="discography-set-sort" data-value="week"><span class="kit-seg-label">Gained<\/span><\/button><button type="button" class="kit-seg-tab" role="tab" aria-selected="false" tabindex="-1" data-action="discography-set-sort" data-value="total"><span class="kit-seg-label">Total<\/span><\/button>/);
  assert.ok(!/class="mrl-cap"|Captured/.test(html));
  // 1.9 Plan D Task 7: the rail holds no <select>; the same control adds the other two orders.
  for (const [v, l] of [['newest', 'Newest'], ['az', 'A–Z']]) {
    assert.match(html, new RegExp(`data-action="discography-set-sort" data-value="${v}"><span class="kit-seg-label">${l}</span>`));
  }
  assert.ok(!/<select/.test(html), 'no select in the rail');
  assert.match(html, /data-action="discography-set-sort"/);
  // The Spotify week is no longer the rail's headline.
  assert.ok(!/Spotify 7-day figure/.test(html));
});

test('rail: two-line rows; no-gain releases stay clickable under the divider; breakdown; pill; partial; selected; escaped', async () => {
  const { renderMusicRail } = await import(url('screens/music/rail.js'));
  const vm = await railFixture();
  const d = railDiscography();
  const html = renderMusicRail(vm, { mediaCache: {}, discographySort: 'week', discography: d, musicSection: 'release', currentReleaseId: 's1' });
  // Heartland: 84 + 40 = +124 across 2 services, 7-9 days; ranks above the album's +30.
  const order = ['data-id="s1"', 'data-id="alb"', 'class="mrl-div"', 'data-id="up"', 'data-id="old"'].map((k) => html.indexOf(k));
  assert.ok(order.every((x, i) => x > -1 && (i === 0 || x > order[i - 1])), `gain rows by combined gain, divider, upcoming, the rest: ${order}`);
  assert.match(html, /<span class="mrl-fig n"[^>]*>\+124<\/span>/);
  assert.match(html, /across 2 services · over 7–9 days/);
  // design-17 U2: the per-service chips left the rail; the breakdown is on the row's hover title.
  assert.ok(!/gx-chip/.test(html));
  assert.match(html, /Spotify \+84 over 7 days/);
  assert.match(html, /Apple(?: Music)? \+40 over 9 days/);
  assert.match(html, /<span class="mrl-all n"[^>]*>10,084 total(?:<span[^>]*>[^<]*<\/span>)?<\/span>/);
  assert.match(html, /<span aria-hidden="true">— <\/span>no gain to show yet/);
  assert.match(html, /class="mrl-pill">in 49 days</);
  assert.match(html, /class="mrl-row is-selected"[\s\S]*?data-id="s1"[^>]*aria-current="true"/);
  assert.equal((html.match(/data-action="open-release"/g) || []).length, 4, 'every release is a row that opens it');
  assert.ok(!html.includes('<feat>'));
  assert.match(html, /Heartland &lt;feat&gt;/);
  // Spotify's own 7-day figure is a labelled cross-check on hover, never the figure.
  assert.match(html, /title="Spotify’s own 7-day figure: 3, to Sep 20\. A cross-check only; not part of the streams gained\."/);
  // A–Z keeps the divider, re-sorts both groups.
  const az = renderMusicRail(vm, { mediaCache: {}, discographySort: 'az', discography: d });
  assert.ok(az.indexOf('data-id="s1"') < az.indexOf('data-id="alb"'), 'Heartland before The Quiet Acres');
  assert.ok(az.indexOf('class="mrl-div"') < az.indexOf('data-id="up"'));
  // Total streams sorts by the combined lifetime, not the gain.
  const tot = renderMusicRail(vm, { mediaCache: {}, discographySort: 'total', discography: d });
  assert.ok(tot.indexOf('data-id="s1"') < tot.indexOf('data-id="alb"'));
});

test('rail: a platform filter narrows the rail to one service and its own gain', async () => {
  const { renderMusicRail } = await import(url('screens/music/rail.js'));
  const { setCatalogPlatformFilter } = await import(url('screens/music/catalog/adapter.js'));
  setCatalogPlatformFilter('applemusic');
  try {
    const html = renderMusicRail(await railFixture(), { mediaCache: {}, discographySort: 'week', discography: railDiscography() });
    // 1.9 Plan D Task 7: one removable token names the filter (no service select in the rail).
    assert.match(html, /<div class="mrl-head-filter">[\s\S]*?Apple Music only[\s\S]*?data-action="catalog-platform-filter"[^>]*data-value="all"/);
    assert.match(html, /<span class="mrl-fig n"[^>]*>\+40<\/span>/);
    assert.ok(!/\+124/.test(html), 'the combined figure is not shown while one service is selected');
  } finally { setCatalogPlatformFilter('all'); }
});

test('rail: no streaming readings loaded → every release still listed, no gain claimed', async () => {
  const { buildMusicRailVM } = await import(url('adapters/music-adapter.js'));
  const { renderMusicRail } = await import(url('screens/music/rail.js'));
  const vm = buildMusicRailVM({ releases: [{ id: 'a', title: 'A' }, { id: 'b', title: 'B' }], report: null, reportState: 'unavailable' }, null, null);
  const html = renderMusicRail(vm, { mediaCache: {} });
  assert.equal((html.match(/data-action="open-release"/g) || []).length, 2);
  assert.ok(!/mrl-fig n/.test(html), 'no figure is printed');
  assert.match(html, /no reading/);
});

test('heat-table component: a real table with th scope, data-old columns, marks + hidden words, escaped', async () => {
  const { renderHeatTable, heatLegend } = await import(url('components/heat-table.js'));
  const cols = Array.from({ length: 10 }, (_, i) => ({ head: `D${i}`, sub: i === 9 ? '3 days · short' : '7 days', short: i === 9 }));
  const html = renderHeatTable({
    id: 'h', caption: 'Cap', groupLabel: 'Per week <x>', columns: cols, baseCount: 8, legend: heatLegend(),
    rows: [{ head: '<b>row</b>', cells: cols.map((c, i) => ({ text: String(i), cls: i === 8 ? 'above2' : i === 9 ? 'hatched' : 'usual' })), usual: { text: '5' } }],
    footnote: 'Foot <y>',
  });
  assert.match(html, /<caption id="h-cap" class="pp-vh">Cap<\/caption>/);
  // Fix round 2026-09-25: the group head is split (wide-only 2 + base 8) so
  // every header row has the body's visible column count at every width.
  assert.match(html, /<th scope="colgroup" colspan="2" class="heat__grp heat__grp--old" data-old="1"><span class="pp-vh">Per week &lt;x&gt;<\/span><\/th><th scope="colgroup" colspan="8" class="heat__grp">Per week &lt;x&gt;<\/th>/);
  assert.equal((html.match(/<th scope="col" class="heat__c" data-old="1"/g) || []).length, 2, 'the two oldest columns only show when wide');
  assert.match(html, /<td class="heat__cell heat__cell--above2"><svg class="heat__ar"[\s\S]*?<span class="heat__v n">8<\/span><span class="pp-vh">, far above its usual<\/span>/);
  assert.match(html, /data-short="1"/);
  assert.match(html, /Foot &lt;y&gt;/);
});

// Fix round 2026-09-25: the queries measure the detail PANE (mus-detail),
// not the report's own padded box (which never reached 2200 at a 2560 window).
test('stylesheet: container queries on the detail pane (1500 / 2200), no viewport media for layout, no glass, TV floor', () => {
  const cat = css('22-music-catalog.css');
  assert.match(css('20-music.css'), /\.mus-chassis \.mus-detail \{ container: mus-detail \/ inline-size; \}/);
  assert.match(cat, /@container mus-detail \(min-width: 1500px\)[\s\S]*grid-template-areas: "streams next" "streams attn" "heat attn"/);
  assert.match(cat, /@container mus-detail \(min-width: 2200px\)[\s\S]*"heat heat heat"/);
  assert.match(cat, /@container mus-detail \(min-width: 2200px\) \{[\s\S]*?\.heat th\[data-old\],\s*\.heat td\[data-old\] \{ display: table-cell; \}/);
  assert.ok(!/@media \((?:min|max)-width/.test(cat), 'no viewport breakpoints in the report partial');
  assert.ok(!/backdrop-filter/.test(cat), 'no glass on content');
  assert.ok(!/text-transform:\s*uppercase/.test(cat));
  // Plan D Releases Task 2: the one serif on Releases is its title, drawn by pageHead (.pa-title in
  // 07-page-anatomy.css); the catalog partial sets no display serif of its own.
  const serif = [...cat.matchAll(/([^{}]+)\{[^{}]*font-family:\s*var\(--font-display\)/g)].map((m) => m[1].trim());
  assert.deepEqual(serif, [], 'no display serif in the catalog partial')
  for (const m of cat.matchAll(/font-size:\s*([\d.]+)px/g)) assert.ok(Number(m[1]) >= 12, `caption floor 12px, found ${m[1]}px`);
  assert.match(cat, /\.heat__cell \{[^}]*font-size: 14px/, 'table numbers ≥ 14px on a TV');
  const music = css('20-music.css');
  assert.match(music, /\.mus-chassis \.mus-page:has\(> \.mus-detail \.catr\[data-rail="collapsed"\]\) > \.mus-rail \{ display: none; \}/);
  assert.match(music, /@container mus-rail \(max-width: 279px\)[\s\S]*\.mrl-all/, 'below a 280px rail the all-time figure drops');
  const t = music.slice(music.indexOf('.mrl-t {'), music.indexOf('}', music.indexOf('.mrl-t {')));
  assert.ok(!/ellipsis|nowrap/.test(t), 'rail titles never truncate');
});
