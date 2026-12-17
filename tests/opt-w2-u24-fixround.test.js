'use strict';

// tests/opt-w2-u24-fixround.test.js — u24 catalog fix round (optimize-16
// w2a1, 2026-09-25). Regression and invariant tests for the verifier's
// findings:
//   · §4.4: each heat interval is judged against the usual AS OF its own end
//     capture (the hop being judged is never inside its own usual), so Green
//     Light's Aug 17 → Aug 23 step is tinted and named in Needs attention in
//     the spec's own sentence;
//   · the Catalog report's rail can be brought back ("Show release list") and an
//     artist switch collapses it again;
//   · rail copy: "Spotify 7-day figure to Sep 20", "— none on Sep 20";
//   · the layout queries measure the detail PANE (mus-detail), not the report;
//   · no wall clock at render (Needs attention counts from vm.today);
//   · before the Spotify read loads, a single's all-time line is Spotify's own
//     count from the catalog read — never the cross-service total.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const url = (rel) => 'file://' + path.join(ROOT, 'renderer', 'social', rel);
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

// Amber Signal's REAL Spotify series (clone DB, read-only; lifetime counter and
// Spotify's own 7-day figure), Jun 16 → Sep 20 2026.
const GL = 'd51247ea-3000-4e45-bbe2-a02cf2f534c3';
const GL_ROWS = [
  ['2026-06-02', 20301, null], ['2026-06-16', 20429, 59], ['2026-06-18', 20444, null], ['2026-06-20', 20469, null],
  ['2026-06-21', 20475, null], ['2026-06-28', 20530, null], ['2026-06-29', 20536, null], ['2026-07-04', 20567, null],
  ['2026-07-11', 20605, null], ['2026-07-14', 20619, null], ['2026-07-18', 20640, null], ['2026-07-26', 20674, null],
  ['2026-08-01', 20716, null], ['2026-08-04', 20727, null], ['2026-08-17', 20805, null], ['2026-08-23', 21477, null],
  ['2026-08-30', 23003, 1526], ['2026-09-06', 23702, 699], ['2026-09-12', 24145, 556], ['2026-09-20', 24797, 603],
];
const READINGS = GL_ROWS.map(([at, streams, own7d]) => ({ releaseId: GL, at, streams, own7d }));
const RELEASES = [
  { id: GL, title: 'Amber Signal', releaseType: 'Single', releaseDate: '2025-09-19T00:00:00Z', meta: 'Single · 2025' },
  { id: 'bs', title: 'Blue Fields', releaseType: null, releaseDate: '2026-11-13T00:00:00Z', meta: 'Release · 2026' },
];

async function glReport() {
  const { buildCatalogReport } = await import(url('screens/music/catalog/report-model.js'));
  return buildCatalogReport({ releases: RELEASES, readings: READINGS, today: '2026-09-25' });
}

test('§4.4: Aug 17 → Aug 23 (784 a week) is judged against the usual as of Aug 23 (~42) and tinted', async () => {
  const r = await glReport();
  const row = r.rows.find((x) => x.id === GL);
  const iv = row.intervals.find((x) => x.to === '2026-08-23');
  assert.equal(iv.from, '2026-08-17');
  assert.equal(iv.perWeek, 784);
  assert.ok(iv.usual && iv.usual.ok, 'the as-of usual exists');
  assert.ok(Math.abs(iv.usual.median - 41.6) < 1, `usual as of Aug 23 is about 42 (got ${iv.usual.median})`);
  assert.equal(iv.cls, 'above2', 'far above its usual then');
  // The row's "A usual week" column is still the usual NOW.
  assert.ok(row.usual.ok && Math.round(row.usual.median) === 279);
});

test('invariant: every judged interval uses usualFor over the series up to its own end, never the newest usual', async () => {
  const { usualFor } = await import(url('adapters/_shared/usual.js'));
  const r = await glReport();
  const row = r.rows.find((x) => x.id === GL);
  const series = GL_ROWS.filter(([, s]) => s != null).map(([date, value]) => ({ date, value }));
  for (const iv of row.intervals) {
    if (iv.perWeek == null) continue;
    const u = usualFor(series.filter((p) => p.date <= iv.to), { kind: 'cumulative' });
    assert.equal(iv.usual ? iv.usual.median : null, u.ok ? u.median : null, `usual for the interval ending ${iv.to}`);
    // The hop being judged is excluded from its own usual.
    assert.ok(!u.hops.some((h) => String(h.to).slice(0, 10) === iv.to), `the hop ending ${iv.to} is not inside its own usual`);
  }
});

test('Needs attention names the first step in the spec sentence, and the own figure agrees', async () => {
  const r = await glReport();
  const m = r.moved.find((x) => x.releaseId === GL);
  assert.ok(m, 'Amber Signal is reported');
  assert.deepEqual([m.from, m.to, m.perWeek], ['2026-08-17', '2026-08-23', 784]);
  assert.deepEqual(m.prev, { perWeek: 42, days: 13, gap: true, short: false });
  assert.deepEqual(m.again, { perWeek: 1526, to: '2026-08-30' });
  assert.deepEqual(m.own, { n: 1526, day: '2026-08-30', agrees: true });
  const { _internals } = await import(url('screens/music/catalog/view.js'));
  const s = _internals._movedSentence(m);
  assert.equal(`${s.title}${s.tail}`,
    'Amber Signal rose between the Aug 17 and Aug 23 captures (Spotify: 42 → 784 a week; 42 was a 13-day gap average), and again to 1,526 by Aug 30; Spotify’s own 7-day figure agrees (1,526).');
  assert.match(s.detail, /^A usual week before this step was about 4[12]\. Still above its usual at the Sep 12 capture\.$/);
  assert.ok(!/\b(drove|caused|because|thanks to|boosted|led to)\b/i.test(`${s.title}${s.tail}${s.detail}`));
});

test('"agrees" is printed only when the own figure is within 10% over a ~7-day interval', async () => {
  const { _internals } = await import(url('screens/music/catalog/view.js'));
  const base = { title: 'X', direction: 'up', from: '2026-09-12', to: '2026-09-20', perWeek: 1600, prev: { perWeek: 700, days: 6 }, again: null, usual: 710 };
  const off = _internals._movedSentence({ ...base, own: { n: 1238, day: '2026-09-20', agrees: false } });
  assert.match(off.tail, /Spotify’s own 7-day figure to Sep 20 is 1,238\.$/);
  assert.ok(!/agrees/.test(off.tail));
});

test('the rail comes back from the report ("Show release list"), and an artist switch collapses it', async () => {
  const { buildCatalogReport } = await import(url('screens/music/catalog/report-model.js'));
  const view = await import(url('screens/music/catalog/view.js'));
  const { actions } = await import(url('screens/music/catalog/handlers.js'));
  const report = buildCatalogReport({ releases: RELEASES, readings: READINGS, today: '2026-09-25' });
  const vm = { releases: RELEASES, report, reportState: 'ok', today: '2026-09-25', serviceDates: [] };
  const ctx = { artistName: 'Elias Thorne', collectRole: 'reader', activeArtistId: 'max', mediaCache: {}, catalogViewMode: 'cards' };
  view.setCatalogRailOpen(null, false);
  let html = view.renderDiscographyView(vm, ctx);
  assert.match(html, /<div class="catr" data-rail="collapsed"/);
  assert.match(html, /data-action="catalog-rail-toggle" aria-pressed="false">[\s\S]*?Show release list<\/button>/);
  let renders = 0;
  const state = { activeArtistId: 'max', _render: () => { renders += 1; } };
  actions['catalog-rail-toggle']({}, state, 'click');
  assert.equal(renders, 1, 'a plain re-render, no reload');
  html = view.renderDiscographyView(vm, ctx);
  assert.match(html, /<div class="catr" data-rail="shown"/);
  assert.match(html, /aria-pressed="true">[\s\S]*?Hide release list<\/button>/);
  // Another artist: collapsed again.
  assert.match(view.renderDiscographyView(vm, { ...ctx, activeArtistId: 'delia' }), /data-rail="collapsed"/);
  actions['catalog-rail-toggle']({}, state, 'click');
  assert.match(view.renderDiscographyView(vm, ctx), /data-rail="collapsed"/);
  // The toggle is registered through the music screen's catalog action map.
  assert.match(read('renderer/social/screens/music/index.js'), /catalogActions/);
  // On the cover grid the grid is the release list: no toggle, list collapsed.
  const grid = view.renderDiscographyView(vm, { ...ctx, catalogViewMode: 'compact' });
  assert.ok(!/catalog-rail-toggle/.test(grid), 'no side-list toggle beside the Releases | Streams switch');
  assert.match(grid, /<div class="catr" data-rail="collapsed"/);
  // Grid cards are links without an underline.
  assert.match(read('renderer/social/styles/22-music-catalog.css'), /\.catgr-card \{[^}]*text-decoration: none;/);
});

test('no wall clock at render: Needs attention counts a stale service from vm.today', async () => {
  const src = read('renderer/social/screens/music/catalog/view.js');
  assert.ok(!/new Date\(|Date\.now\(/.test(src), 'view.js never reads the clock');
  const r = await glReport();
  const view = await import(url('screens/music/catalog/view.js'));
  const vm = { releases: RELEASES, report: r, reportState: 'ok', today: '2026-09-25', serviceDates: [{ key: 'pandora', name: 'Pandora', day: '2026-08-23' }] };
  const html = view.renderDiscographyView(vm, { artistName: 'Elias Thorne', collectRole: 'reader', mediaCache: {}, catalogViewMode: 'cards' });
  assert.match(html, /Pandora song figures last read Aug 23/);
  assert.match(html, /33 days before Sep 25\./);
});

test('rail copy (numbers-17): the gained | total switch and the "— no gain to show yet" divider', async () => {
  const { buildMusicRailVM } = await import(url('adapters/music-adapter.js'));
  const { renderMusicRail } = await import(url('screens/music/rail.js'));
  const r = await glReport();
  const rail = buildMusicRailVM({ releases: RELEASES, report: r, reportState: 'ok' }, null, null);
  const { streams } = require('./_numbers17-streams.cjs');
  const discography = { releases: [{ id: GL, ...streams({ spotify: { lifetime: 24797, gain: 652, span: 8 } }, { coverageOf: 1 }) }, { id: 'bs' }] };
  const html = renderMusicRail(rail, { discographySort: 'week', mediaCache: {}, musicSection: 'catalog', discography });
  assert.match(html, /data-action="discography-set-sort" data-value="week"/, 'the rail head carries the gained | total switch (design-17 U2)');
  assert.match(html, /class="mrl-div" role="presentation"><span><span aria-hidden="true">— <\/span>no gain to show yet<\/span>/);
});

test('before the streaming readings load, a single prints no gain and no cross-service total (numbers-17)', async () => {
  const { buildMusicRailVM } = await import(url('adapters/music-adapter.js'));
  const { renderMusicRail } = await import(url('screens/music/rail.js'));
  const releases = [
    { id: 's1', title: 'Single', totalNum: 106698, total: '106,698', platformShares: [
      { platformKey: 'spotify', total: 90000, capturedAt: '2026-09-20T13:00:00.000Z' },
      { platformKey: 'applemusic', total: 16698, capturedAt: '2026-09-19T13:00:00.000Z' },
    ] },
    { id: 'g1', title: 'Album', isGroup: true, members: [{ id: 'm1' }], platformShares: [{ platformKey: 'spotify', total: 5000, capturedAt: '2026-09-20T13:00:00.000Z' }] },
  ];
  const rail = buildMusicRailVM({ releases, report: null, reportState: 'unavailable' }, null, null);
  const s1 = rail.all.find((x) => x.id === 's1');
  assert.equal(s1.allTime, 90000);
  assert.equal(rail.all.find((x) => x.id === 'g1').allTime, null, 'album rows are not summed from the catalog read');
  const html = renderMusicRail(rail, { discographySort: 'week', mediaCache: {}, musicSection: 'catalog' });
  assert.ok(!/mrl-fig n/.test(html), 'no gain figure is invented');
  assert.ok(!/106,698/.test(html), 'the cross-service total never prints without the combined facts');
  assert.match(html, /no reading/);
});

test('layout: the report\'s 1500 / 2200 queries measure the detail pane; the heat table fills its card; the first tint step has a ring', () => {
  const music = read('renderer/social/styles/20-music.css');
  const css = read('renderer/social/styles/22-music-catalog.css');
  assert.match(music, /\.mus-chassis \.mus-detail \{ container: mus-detail \/ inline-size; \}/);
  assert.match(css, /@container mus-detail \(min-width: 1500px\)/);
  assert.equal((css.match(/@container mus-detail \(min-width: 2200px\)/g) || []).length, 2, 'grid + 12 intervals');
  assert.ok(!/@container catr\b/.test(css), 'nothing measures the report\'s own padded box');
  assert.match(css, /\.heat__t \{[^}]*width: 100%;/);
  assert.match(css, /\.heat__cell--above1 \{[^}]*box-shadow: inset 0 0 0 1\.5px var\(--catr-heat-ring\)/);
});
