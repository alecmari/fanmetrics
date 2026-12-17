'use strict';

// optimize-16 U2b — Music release page on the 1.5 section grammar + per-song
// geography.
//   28. release/view.js and geo-section.js emit no legacy `card card-pad-lg`,
//       `.card-title`, `.card-desc`, `.dtable` or `.data-table`. (war-room-view.js
//       and comparable-overlay-view.js were deleted 2026-09-30 as unreachable.)
//   29. the right pane's missing-details summary carries a real key, and the
//       linked tracklist row keeps its weekly pill on the title's line.
//   27. the Geography section labels plays as plays, states its window, lists
//       top cities when the VM carries them, and no longer claims "one capture".

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const url = (rel) => 'file://' + path.join(ROOT, 'renderer', 'social', rel);
const LEGACY = /card-pad-lg|class="card[ "]|card-title|card-desc|class="dtable|class="data-table/;

function dossierVm(over = {}) {
  return {
    id: 'rel-1',
    title: 'Watch the Clock',
    table: [
      { platformKey: 'spotify', name: 'Spotify', total: '12,400', week: '+310', weekTone: 'pos', weekTitle: 'vs Sep 12', saves: '900', source: 'Official API' },
      { platformKey: 'applemusic', name: 'Apple Music', total: '3,100', week: '—', weekTone: null, weekTitle: null, saves: null, source: 'Passive capture' },
    ],
    total: { total: '15,500', week: '+310', weekTone: 'pos', weekTitle: null, saves: '900', source: '' },
    columns: { saves: true, playlists: false, shazams: false, purchases: false },
    chart: { hasData: false },
    history: [],
    placements: [],
    insights: { available: true, playlists: [{ name: 'Night Drive', streams: 40, dateAdded: 'Sep 1', curator: 'X' }], sources: [{ source: 'Search', percentage: 30 }], engagement: { mal: 1000, intentional: 200, intentionalPct: 20 } },
    releaseSources: { available: true, categories: [{ category: 'ALGORITHMIC', pct: 50 }], topSources: [{ name: 'Station A', streams: 12 }] },
    signals: [{ platformKey: 'spotify', name: 'Spotify', metrics: [{ label: 'Saves', value: '900' }] }],
    geo: { unread: false, available: false },
    ...over,
  };
}

function geoVm(over = {}) {
  return {
    unread: false, available: true, releaseId: 'rel-1', title: 'Watch the Clock',
    platformKey: 'applemusic', platformName: 'Apple Music', capturedAt: '2026-09-19',
    asOfLabel: 'Sep 19', source: 'extension', period: 'ltd', scopeUsed: 'country',
    total: 940,
    ranked: [
      { name: 'United States', code: 'US', value: 900, sharePct: 95.7, onMap: true, dataKey: 'us' },
      { name: 'Canada', code: 'CA', value: 40, sharePct: 4.3, onMap: true, dataKey: 'ca' },
    ],
    topN: [
      { name: 'United States', code: 'US', value: 900, sharePct: 95.7, onMap: true, dataKey: 'us' },
      { name: 'Canada', code: 'CA', value: 40, sharePct: 4.3, onMap: true, dataKey: 'ca' },
    ],
    remainderCount: 0,
    points: [],
    metroNames: [],
    ...over,
  };
}

test('U2b 28: the release dossier (pane + standalone) emits no legacy card/table shells', async () => {
  const { renderReleaseDetailView } = await import(url('screens/music/release/view.js'));
  for (const opts of [{ paneMode: true }, {}]) {
    const html = renderReleaseDetailView(dossierVm(), { releaseDetail: {} }, opts);
    assert.doesNotMatch(html, LEGACY, `no legacy shell (${opts.paneMode ? 'pane' : 'standalone'})`);
  }
  const html = renderReleaseDetailView(dossierVm(), { releaseDetail: {} }, { paneMode: true });
  assert.match(html, /class="rdx-svc rel-table" role="table"/, 'per-service figures are a row list with table semantics');
  assert.match(html, /role="columnheader">Saves</, 'visible metric column kept');
  assert.doesNotMatch(html, /role="columnheader">Playlists</, 'all-null column still dropped');
  assert.match(html, /<h3 class="rdx-sub-title">Source breakdown<\/h3>/, 'Pandora block is a flat sub-block');
  assert.match(html, /data-action="release-delete"/, 'release controls untouched');
});

test('U2b 28: "Release not found" is the section-grammar guided empty, not a card-title', async () => {
  const { renderReleaseDetailView } = await import(url('screens/music/release/view.js'));
  const html = renderReleaseDetailView(null, {});
  assert.match(html, /class="sg-guided rdx-empty"/);
  assert.match(html, /data-action="music-section-set" data-value="catalog"/);
  assert.doesNotMatch(html, LEGACY);
});

test('U2b 27: Geography sits above the promo/per-service sections in the dossier', async () => {
  const { renderReleaseDetailView } = await import(url('screens/music/release/view.js'));
  const html = renderReleaseDetailView(dossierVm({ geo: geoVm() }), { releaseDetail: {} }, { paneMode: true });
  assert.ok(html.indexOf('id="rel-geo-h"') > -1, 'geo section present');
  assert.ok(html.indexOf('id="rel-geo-h"') < html.indexOf('id="rel-per-service-h"'), 'geo precedes per-service');
});

test('U2b 27: Geography labels plays as plays, names the window, never claims "one capture"', async () => {
  const { renderReleaseGeoSection } = await import(url('screens/music/release/geo-section.js'));
  const html = renderReleaseGeoSection({ geo: geoVm() }, { releaseDetail: {} });
  assert.match(html, /role="columnheader">Plays, all time</, 'value column is plays, with its window');
  assert.doesNotMatch(html, />Listeners</, 'never mislabelled as listeners');
  assert.doesNotMatch(html, /one capture/, 'no single-capture claim');
  assert.match(html, /class="geo-row" data-geo-row="us" role="row"/, 'map↔list link key kept on the row');
  assert.doesNotMatch(html, LEGACY);
});

test('U2b 27: top cities render (escaped, share-less) only when the VM carries them', async () => {
  const { renderReleaseGeoSection } = await import(url('screens/music/release/geo-section.js'));
  const none = renderReleaseGeoSection({ geo: geoVm() }, {});
  assert.doesNotMatch(none, /Top cities/, 'no cities → no list');
  const html = renderReleaseGeoSection({ geo: geoVm({ cities: [
    { name: 'Kansas City', region: 'MO', value: 500 },
    { name: '<img src=x onerror=1>', region: null, value: 10 },
  ] }) }, {});
  assert.match(html, /Top cities/);
  assert.match(html, /Kansas City<span class="rdx-geo-region">MO<\/span>/);
  assert.ok(!html.includes('<img src=x'), 'city name escaped');
  assert.equal((html.match(/class="geo-row"/g) || []).length, 2, 'city rows never join the country map-link rows');
  const city = renderReleaseGeoSection({ geo: geoVm({ scopeUsed: 'city', cities: [{ name: 'Oslo', value: 3 }] }) }, {});
  assert.doesNotMatch(city, /Top cities/, 'a city-ranked window does not list cities twice');
});

test('U2b 29: the missing-details summary has a real key; tracklist row is one flex line', async () => {
  const { renderMusicRightPane } = await import(url('screens/music/right-pane.js'));
  const html = renderMusicRightPane({ id: 'r', title: 'T', table: [], signals: [] }, {});
  assert.match(html, /<summary class="mrp-miss-summary">[\s\S]*?<span class="k mrp-miss-k">Missing details<\/span>/);
  const css = fs.readFileSync(path.join(ROOT, 'renderer', 'social', 'styles', '22-music-release.css'), 'utf8');
  const rule = /\.mrp-tr\.mrp-tr--link\s*\{([^}]*)\}/.exec(css);
  assert.ok(rule && /display:\s*flex/.test(rule[1]), 'linked tracklist rows are flex, so the weekly pill stays inline');
});

test('U2b: the new release CSS is Fraunces-free and token-only', async () => {
  const css = fs.readFileSync(path.join(ROOT, 'renderer', 'social', 'styles', '22-music-release.css'), 'utf8');
  // 2026-09-27 optimize-16 w2c: the U2b block ends where the 1.6 release page
  // block begins; that page's title is the one sanctioned serif on an object
  // page (DESIGN-1.6 §4.8 / §5.4 "title Fraunces 30/600"), so it is checked
  // on its own below the U2b slice.
  const start = css.indexOf('optimize-16 U2b — THE RELEASE DOSSIER');
  const rp = css.indexOf('THE 1.6 RELEASE PAGE');
  const block = css.slice(start, rp > start ? rp : undefined);
  assert.ok(block.length > 100);
  assert.doesNotMatch(block, /font-family:\s*var\(--font-display\)/, 'no Fraunces');
  assert.doesNotMatch(block, /#[0-9a-fA-F]{3,6}\b/, 'no raw hex');
});
