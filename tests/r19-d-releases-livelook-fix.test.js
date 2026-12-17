'use strict';

// Releases live-look fix wave (2026-11-17, on c47f1838). What the look saw in
// the running app, pinned here so it cannot come back:
//   · the hero's two long sentences (each service's gain; each service's total
//     and date) and the "Each service's own data date" line above the hero
//     leave the visible page; each is the card its own ⓘ opens and the hidden
//     description (aria-describedby) of its figure;
//   · a release with no reading sorts last under Total so far ascending;
//   · a complete track count is a filled disc, not a bare stroke;
//   · the version disclosure sits under the title, before the figures;
//   · Streams: rows are list stops (Space opens Peek, Enter the release); one
//     service isolated drops the all-gap "By service" column;
//   · Last 8 captures with daily captures: no "short" on every column, and the
//     number menu names the real interval.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { streams } = require('./_numbers17-streams.cjs');

const url = (rel) => 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel);
const ACC = 'acc-ll';

globalThis.localStorage = globalThis.localStorage || {
  _m: new Map(),
  getItem(k) { return this._m.has(k) ? this._m.get(k) : null; },
  setItem(k, v) { this._m.set(k, String(v)); },
  removeItem(k) { this._m.delete(k); },
};

function rel(id, title, svc, extra = {}) {
  return { id, releaseId: id, title, line2: 'Single', meta: 'Single · 2026', releaseDate: '2026-10-01T00:00:00Z', ...streams(svc), ...extra };
}
const fixture = () => [
  rel('r-a', 'Paper Moons', { spotify: { lifetime: 120400, gain: 4210 }, applemusic: { lifetime: 9100, gain: 380 } }, { tracksCoverage: { n: 1, of: 1 } }),
  rel('r-b', 'Static Bloom', { spotify: { lifetime: 40000, gain: 900 }, applemusic: { lifetime: 2000, gain: 50 } }),
  { id: 'r-c', releaseId: 'r-c', title: 'Unheard Demo', line2: 'Single', meta: 'Single · 2026', releaseDate: '2026-11-01T00:00:00Z', lifetimeByPlatform: [], totalNum: null, weekAbs: null },
];
const DATES = [
  { key: 'spotify', name: 'Spotify', day: '2026-11-16' },
  { key: 'applemusic', name: 'Apple Music', day: '2026-11-16' },
  { key: 'youtubemusic', name: 'YouTube Music', day: '2026-11-16' },
  { key: 'pandora', name: 'Pandora', day: '2026-06-15' },
];

async function vmOf(releases, readings = []) {
  const { buildCatalogReport } = await import(url('screens/music/catalog/report-model.js'));
  const report = buildCatalogReport({ releases, readings, today: '2026-11-17' });
  return { releases, report, reportState: 'ok', serviceDates: DATES };
}
const CTX = { activeArtistId: ACC, artistName: 'LL Artist', collectRole: 'writer', mediaCache: {} };
async function render(vm, { mode = 'compact', view = 'grid', sort = 'week', plat = 'all' } = {}) {
  const { renderDiscographyView, setCatalogReleasesViewMode } = await import(url('screens/music/catalog/view.js'));
  const { setCatalogPlatformFilter } = await import(url('screens/music/catalog/adapter.js'));
  setCatalogPlatformFilter(plat);
  setCatalogReleasesViewMode(view);
  return renderDiscographyView(vm, { ...CTX, discographySort: sort, catalogViewMode: mode });
}
const text = (h) => String(h || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
const tips = (html) => [...html.matchAll(/data-pop="fk:([^"]*)"/g)].map((m) => m[1].replace(/&#0?39;/g, "'"));

test('hero: the long per-service sentences are the ⓘ cards and hidden descriptions, not visible lines', async () => {
  const vm = await vmOf(fixture());
  for (const mode of ['compact', 'cards']) {
    const html = await render(vm, { mode });
    const hero = /<section class="gx-tot gx-tot--vf[\s\S]*?<\/section>/.exec(html)[0];
    assert.doesNotMatch(hero, /class="gx-tot-svc"|class="gx-sub"/, `${mode}: no visible sentence line`);
    assert.doesNotMatch(html, /class="catr-dates"/, `${mode}: no data date line above the hero`);
    // The gain figure and the total are described by their hidden sentences.
    const gainDesc = /<p class="gx-tot-fig"><span[^>]*aria-describedby="([^"]+)"/.exec(hero);
    const lifeDesc = /<p class="gx-tot-life"><span[^>]*aria-describedby="([^"]+)"/.exec(hero);
    assert.ok(gainDesc && lifeDesc, `${mode}: both figures carry a description`);
    const g = new RegExp(`<span class="kit-vh" id="${gainDesc[1]}">([^<]*)</span>`).exec(hero);
    const l = new RegExp(`<span class="kit-vh" id="${lifeDesc[1]}">([^<]*)</span>`).exec(hero);
    assert.match(g[1], /Spotify: \+5,110/);
    assert.match(l[1], /Spotify: 160,400 in total/);
    // The same sentences are the cards the ⓘ open.
    const t = tips(html);
    assert.ok(t.some((x) => x.includes('Spotify: +5,110')), `${mode}: the gain sentence is in a tip`);
    assert.ok(t.some((x) => x.includes('Spotify: 160,400 in total')), `${mode}: the total sentence is in a tip`);
    assert.ok(t.includes("Each service's own data date: Spotify Nov 16 · Apple Music Nov 16 · YouTube Music Nov 16 · Pandora Jun 15."), `${mode}: data dates in the Data through ⓘ`);
    // The fact line stays visible.
    assert.match(text(hero), /each over its own/);
  }
});

test('Total so far ascending: a release with no reading is last in both directions', async () => {
  const { sortReleases } = await import(url('screens/music/catalog/adapter.js'));
  const list = [
    { id: 'none', title: 'Unheard Demo', totalNum: null, weekAbs: null },
    { id: 'big', title: 'Big', totalNum: 5000, weekAbs: 10 },
    { id: 'small', title: 'Small', totalNum: 300, weekAbs: 5 },
  ];
  assert.deepEqual(sortReleases(list, 'total:asc').map((r) => r.id), ['small', 'big', 'none']);
  assert.deepEqual(sortReleases(list.slice(), 'total').map((r) => r.id), ['big', 'small', 'none']);
});

test('a complete track count is a filled disc; the version disclosure sits before the figures', async () => {
  const html = await render(await vmOf(fixture()));
  assert.match(html, /<span class="catgr-ring catgr-ring--full"><div class="kit-ring kit-ring--18"/);
  const vers = [
    rel('h1', 'Home', { spotify: { lifetime: 50000, gain: 900 } }),
    rel('h2', 'Home (Cosmo Remix)', { spotify: { lifetime: 1400, gain: 40 } }),
  ];
  const g = await render(await vmOf(vers), { sort: 'az' });
  const card = /<div class="catgr-card"[^>]*data-peek-id="h1"[\s\S]*?(?=<div class="catgr-card|$)/.exec(g)[0];
  const at = card.indexOf('data-action="catalog-versions-toggle"');
  assert.ok(at > 0, 'the disclosure is drawn');
  assert.ok(at < card.indexOf('class="gx-fig"'), 'the disclosure comes before the figures');
  const css = require('node:fs').readFileSync(path.resolve(__dirname, '..', 'renderer', 'social', 'styles', '22-music-catalog.css'), 'utf8');
  assert.match(css, /\.catgr-vers \{[^}]*white-space: normal;[^}]*\}/, 'the disclosure wraps inside its card');
  assert.match(css, /\.catgr-vers:focus-visible \{ outline-offset: -2px; \}/, 'its focus ring stays inside the card');
  assert.match(css, /\.catgr-ring--full \.kit-ring__track \{ fill: var\(--good\);/);
});

test('Streams: rows are list stops for Space and Enter; one service isolated drops "By service"', async () => {
  const vm = await vmOf(fixture());
  const all = await render(vm, { mode: 'cards' });
  assert.match(all, /<tr class="kit-table__row kit-table__row--act" data-row="r-a" tabindex="0" data-action="open-release" data-peek-action="peek-open" data-peek-kind="release" data-peek-id="r-a" data-release-id="r-a"/);
  assert.match(all, /<span class="kit-table__lbl">By service<\/span>/);
  const one = await render(vm, { mode: 'cards', plat: 'spotify' });
  const tbl = /<div class="kit-table" id="catr-streams"[\s\S]*?<\/table><\/div>/.exec(one)[0];
  assert.doesNotMatch(tbl, /By service/);
  assert.match(tbl, /<span class="kit-table__lbl">Gained<\/span>/);
});

test('Last 8 captures with daily captures: the head names the interval once; the menu names the real interval', async () => {
  const releases = [rel('r-b', 'Static Bloom', { spotify: { lifetime: 40000, gain: 900 } })];
  const readings = [];
  let v = 1000;
  for (let d = 1; d <= 10; d += 1) {
    v += 100 + d;
    readings.push({ releaseId: 'r-b', at: `2026-11-${String(d + 5).padStart(2, '0')}`, streams: v, own7d: null });
  }
  const html = await render(await vmOf(releases, readings), { mode: 'cards' });
  const heat = /<section class="kit-card catr-card catr-heat"[\s\S]*?<\/section>/.exec(html)[0];
  assert.doesNotMatch(heat, />short</, 'no "short" line on every column');
  assert.match(heat, /Spotify streams a week, averaged from 1-day intervals/);
  const labels = [...heat.matchAll(/data-num-label="([^"]*)"/g)].map((m) => m[1]).filter((x) => /streams a week/.test(x));
  assert.ok(labels.length >= 2);
  for (const l of labels) assert.match(l, /^Static Bloom: Spotify streams a week, averaged from a 1-day interval, Nov \d+ to Nov \d+ \(our calculation\)$/);
});
