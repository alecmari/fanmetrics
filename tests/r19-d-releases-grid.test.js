'use strict';

// Plan D Releases, Task 5: the cover grid on the kit (cover, gain,
// tracks-reported ring).
//
// Three releases: "Paper Moons" (11 of 12 tracks reported), "Static Bloom"
// (1 of 1), "Untitled demo" (no track count, no gain yet). A card is a list
// row with Peek attributes; its title is the one real link and stretches over
// the card; the number hosts sit above it. An unknown or empty track count
// draws no ring (Review focus 2). Empties are one kit empty state each.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { streams } = require('./_numbers17-streams.cjs');

const url = (rel) => 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel);
const ACC = 'acc-paper';

globalThis.localStorage = globalThis.localStorage || {
  _m: new Map(),
  getItem(k) { return this._m.has(k) ? this._m.get(k) : null; },
  setItem(k, v) { this._m.set(k, String(v)); },
  removeItem(k) { this._m.delete(k); },
};

function rel(id, title, per, cov) {
  const base = streams(per);
  return { id, releaseId: id, title, line2: 'Single', meta: 'Single · 2026', releaseDate: '2026-10-01T00:00:00Z', ...base, tracksCoverage: cov };
}
const LONG = 'A very long release title that goes on and on past any card width, so that the card has to clamp it to two lines ok';

function releases() {
  return [
    rel('r-paper', 'Paper Moons', { spotify: { lifetime: 120400, gain: 4210 } }, { n: 11, of: 12 }),
    rel('r-static', 'Static Bloom', { spotify: { lifetime: 9100, gain: 380 } }, { n: 1, of: 1 }),
    rel('r-demo', 'Untitled demo', { spotify: { lifetime: 500, gain: null } }, null),
    rel('r-zero', 'Zero tracks', { spotify: { lifetime: 50, gain: 5 } }, { n: 0, of: 0 }),
    rel('r-long', LONG, { spotify: { lifetime: 70, gain: 7 } }, { n: 1, of: 1 }),
  ];
}

const CTX = { activeArtistId: ACC, artistName: 'Paper', collectRole: 'writer', mediaCache: {}, catalogViewMode: 'compact', discographySort: 'week' };

async function render(list = releases(), ctx = CTX) {
  const { renderDiscographyView } = await import(url('screens/music/catalog/view.js'));
  const { buildCatalogReport } = await import(url('screens/music/catalog/report-model.js'));
  const { setCatalogPlatformFilter } = await import(url('screens/music/catalog/adapter.js'));
  setCatalogPlatformFilter('all');
  globalThis.localStorage.setItem('sa_catalog_releases_view', 'grid');
  const report = buildCatalogReport({ releases: list, readings: [], today: '2026-11-17' });
  return renderDiscographyView({ releases: list, report, reportState: 'ok', serviceDates: [] }, ctx);
}

// Each card: from its opening tag to the next card (or the grid's end).
function cards(html) {
  const grid = /<div class="catgr"[^>]*>([\s\S]*)$/.exec(html);
  assert.ok(grid, 'the grid is drawn');
  return grid[1].split(/(?=<div class="catgr-card")/).filter((c) => c.startsWith('<div class="catgr-card"'));
}
const cardOf = (html, id) => cards(html).find((c) => c.includes(`data-peek-id="${id}"`));
const text = (h) => h.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

test('the grid is a list-keys region; each card is a row with Peek attributes and one real link', async () => {
  const html = await render();
  assert.match(html, /<div class="catgr" data-list-keys role="list">/);
  const all = cards(html);
  assert.equal(all.length, 5);
  for (const c of all) {
    const open = /^<div class="catgr-card"[^>]*>/.exec(c)[0];
    assert.match(open, /role="listitem"/);
    assert.match(open, /\bdata-row\b/);
    assert.match(open, /data-peek-action="peek-open" data-peek-kind="release" data-peek-id="r-[a-z]+"/);
    const links = c.match(/<a\s[^>]*>/g) || [];
    assert.equal(links.length, 1, 'one real link per card');
    assert.match(links[0], /class="catgr-open"/);
    assert.match(links[0], /data-action="open-release"/);
    // The cover tile is in the card and outside every raised element.
    const cover = c.indexOf('kit-cover');
    assert.ok(cover > 0, 'a K15 cover tile');
    for (const m of c.matchAll(/<span class="[^"]*catgr-raise[^"]*"/g)) assert.ok(m.index > cover);
    // Every number host is raised above the stretched link.
    for (const m of c.matchAll(/<[a-z]+ [^>]*data-context-action="num-menu"[^>]*>/g)) assert.match(m[0], /catgr-raise/);
    // No hover sentence on the card (the shared bar's own segment names aside).
    const own = c.replace(/<span class="sv-(bar-seg|chip|logo)[^"]*"[^>]*>/g, ''); // the shared service bar (components/service-viz.js) names its own marks
    assert.doesNotMatch(own, /\btitle="/);
  }
});

test('the tracks-reported ring: partial shows 11/12 beside it, complete draws full with no text, unknown or empty draws none', async () => {
  const html = await render();
  const paper = cardOf(html, 'r-paper');
  assert.match(paper, /class="kit-ring kit-ring--18"[^>]*role="progressbar" aria-label="11 of 12 tracks reported"[^>]*aria-valuenow="11" aria-valuemax="12"/);
  assert.match(paper, /<span class="catgr-ringn" aria-hidden="true">11\/12<\/span>/);
  const stat = cardOf(html, 'r-static');
  assert.match(stat, /aria-label="1 of 1 track reported"/);
  assert.doesNotMatch(stat, /catgr-ringn/);
  const demo = cardOf(html, 'r-demo');
  assert.doesNotMatch(demo, /kit-ring/);
  assert.doesNotMatch(text(demo), /0 of/);
  // Its gain is a gap with the words, never +0.
  assert.match(demo, /class="kit-gap"/);
  assert.match(text(demo), /no earlier reading/);
  assert.doesNotMatch(text(demo), /\+0\b/);
  assert.doesNotMatch(cardOf(html, 'r-zero'), /kit-ring|0 of 0|0\/0/, '{ n: 0, of: 0 } draws no ring');
  for (const c of cards(html)) assert.doesNotMatch(c.replace(/aria-label="[^"]*"/g, ''), /of 12 tracks/, 'the old sub-line is gone');
});

test('a long title clamps to two lines and is whole in the link’s name', async () => {
  const c = cardOf(await render(), 'r-long');
  assert.match(c, /<span class="catgr-title catgr-clamp2"/);
  const link = /<a\s[^>]*>/.exec(c)[0];
  assert.ok(link.includes(`aria-label="Open ${LONG}`), 'the full title is in the accessible name');
});

test('escaping: a title with markup comes out escaped', async () => {
  const list = [rel('r-x', '<img src=x onerror=alert(1)>', { spotify: { lifetime: 9, gain: 1 } }, { n: 1, of: 1 })];
  const html = await render(list);
  assert.ok(!html.includes('<img src=x'));
});

test('empties: one kit empty state with one line and at most one action; loading is the kit skeleton', async () => {
  const { renderDiscographyView } = await import(url('screens/music/catalog/view.js'));
  const none = renderDiscographyView({ releases: [], report: null, reportState: 'ok', serviceDates: [] }, CTX);
  assert.equal((none.match(/class="kit-empty"/g) || []).length, 1);
  assert.match(none, /<p class="kit-empty__line">No releases yet\.<\/p>/);
  assert.equal((none.match(/<button/g) || []).length, 1);
  assert.match(none, /data-action="open-import"[^>]*>[\s\S]*Import a spreadsheet/);
  const reader = renderDiscographyView({ releases: [], report: null, reportState: 'ok', serviceDates: [] }, { ...CTX, collectRole: 'reader' });
  assert.doesNotMatch(reader, /<button/);
  const never = renderDiscographyView(null, CTX);
  assert.match(never, /<p class="kit-empty__line">Releases appear after the first streaming capture\.<\/p>/);
  assert.match(never, /data-action="route" data-route="connections"/);
  const loading = renderDiscographyView(null, { ...CTX, routeLoading: true });
  assert.match(loading, /class="kit-skel kit-skel--tile"/);
  assert.doesNotMatch(loading, /catr-empty/);
  // A service filter that leaves no release on the grid: one line, All services.
  const { _internals } = await import(url('screens/music/catalog/view.js'));
  const left = _internals._gridBody([], CTX, null, 'spotify');
  assert.match(left, /<p class="kit-empty__line">No release on this service this week\.<\/p>/);
  assert.match(left, /data-action="catalog-platform-filter" data-value="all"[^>]*>[\s\S]*All services/);
  assert.doesNotMatch(left, /catr-empty/);
  for (const v of [none, never, loading]) assert.doesNotMatch(v, /catr-empty/);
});

// R3 review M3 (floor law: a missing value is never zero): a count that was
// never read draws no ring and never "0 of 12"; a release with no lifetime
// reading and a zero count draws no empty ring either.
test('the ring: a missing count (n null) or a zero count with no reading draws no ring and no "0 of 12"', async () => {
  const list = [
    rel('r-null', 'Null count', { spotify: { lifetime: 500, gain: 20 } }, { n: null, of: 12 }),
    rel('r-none', 'No reading', { spotify: { lifetime: null, gain: null } }, { n: 0, of: 12 }),
  ];
  const html = await render(list);
  for (const id of ['r-null', 'r-none']) {
    const c = cardOf(html, id);
    assert.ok(c, `${id} is drawn`);
    assert.doesNotMatch(c, /catgr-ring/, `${id}: no ring`);
    assert.doesNotMatch(c, /0 of 12|0\/12/, `${id}: never "0 of 12"`);
  }
});
