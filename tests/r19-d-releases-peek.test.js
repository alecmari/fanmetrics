'use strict';

// Plan D Releases, Task 7: rail and list rows carry list keys and Peek; List
// is the mockup's sortable K12 table (design review S5); the rail's service
// select is gone (ruling 6), a "Spotify only" token clears the one filter;
// registerReleasePeek fills Peek for a release (Review focus 5: Space never
// opens Peek over an open layer, Esc closes one layer only).
//
// Fixture: "Paper Moons" (Task 1, the older-writer shape: YouTube Music with a
// 7,777 gain that must never print; 11 of 12 tracks reported), "Static Bloom"
// (+900), "Untitled demo" (no gain, track count not recorded) and an EP group
// of two songs.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { streams } = require('./_numbers17-streams.cjs');
const { KitDocument, mount, install } = require('./helpers/kit-dom.js');

const url = (rel) => 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel);
const ACC = 'acc-peek';

globalThis.localStorage = globalThis.localStorage || {
  _m: new Map(),
  getItem(k) { return this._m.has(k) ? this._m.get(k) : null; },
  setItem(k, v) { this._m.set(k, String(v)); },
  removeItem(k) { this._m.delete(k); },
};

function paperMoons() {
  const base = streams({
    spotify: { lifetime: 120400, gain: 4210 },
    applemusic: { lifetime: 9100, gain: 380 },
    youtubemusic: { lifetime: 52000, gain: 7777 },
  });
  const ytm = base.lifetimeByPlatform.find((p) => p.platform === 'youtubemusic');
  ytm.platformKey = 'youtubemusic';
  ytm.rounded = true;
  return {
    id: 'rel-1', releaseId: 'rel-1', title: 'Paper Moons', line2: 'Single', meta: 'Single · 2026',
    releaseDate: '2026-10-01T00:00:00Z', ...base, tracksCoverage: { n: 11, of: 12 },
  };
}
function single(id, title, gain, lifetime, extra = {}) {
  const base = streams({ spotify: { lifetime, gain } });
  return { id, releaseId: id, title, line2: 'Single', meta: 'Single · 2026', releaseDate: '2026-09-01T00:00:00Z', ...base, tracksCoverage: { n: 1, of: 1 }, ...extra };
}
function fixture({ group = false } = {}) {
  const list = [
    paperMoons(),
    single('rel-2', 'Static Bloom', 900, 40000),
    single('rel-3', 'Untitled demo', null, 800, { tracksCoverage: null }),
  ];
  if (group) {
    list.push({
      id: 'grp-1', title: 'Moons EP', isGroup: true, meta: 'EP · 2 songs', typeLabel: 'EP', releaseDate: '2026-08-01T00:00:00Z',
      members: [single('m-1', 'Moon One', 50, 900), single('m-2', 'Moon Two', 20, 700)],
    });
  }
  return list;
}

async function vmOf(releases) {
  const { buildCatalogReport } = await import(url('screens/music/catalog/report-model.js'));
  const report = buildCatalogReport({ releases, readings: [], today: '2026-11-17' });
  return { releases, report, reportState: 'ok', serviceDates: [{ key: 'spotify', name: 'Spotify', day: '2026-09-20' }] };
}

const CTX = { activeArtistId: ACC, artistName: 'Peek Artist', collectRole: 'writer', mediaCache: {} };

async function renderPage(releases, { sort = 'week', view = 'list', ctx = {} } = {}) {
  const { renderDiscographyView, setCatalogReleasesViewMode } = await import(url('screens/music/catalog/view.js'));
  const { setCatalogPlatformFilter } = await import(url('screens/music/catalog/adapter.js'));
  setCatalogPlatformFilter('all');
  setCatalogReleasesViewMode(view);
  return renderDiscographyView(await vmOf(releases), { ...CTX, discographySort: sort, catalogViewMode: 'compact', ...ctx });
}

async function renderRail(releases, ctx = {}) {
  const { renderMusicRail } = await import(url('screens/music/rail.js'));
  const vm = await vmOf(releases);
  const all = releases.map((r) => ({ id: r.id, title: r.title, line2: r.line2 || 'Single', artworkUrl: '' }));
  return renderMusicRail({ all, reportState: 'ok', platforms: [] }, { ...CTX, discographySort: 'week', discography: vm, musicSection: 'catalog', ...ctx });
}

const text = (h) => String(h || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
const listTable = (html) => {
  const m = /<div class="kit-table" id="catr-list"[\s\S]*?<\/table><\/div>/.exec(html);
  return m ? m[0] : null;
};
const heads = (tbl) => [...tbl.matchAll(/<th scope="col"[^>]*>[\s\S]*?<span class="kit-table__lbl">([^<]*)<\/span>/g)].map((m) => m[1]);
const bodyRows = (tbl) => [...tbl.matchAll(/<tr class="kit-table__row[^"]*"([^>]*)>([\s\S]*?)<\/tr>/g)].map((m) => ({ attrs: m[1], html: m[2] }));
const rowIds = (tbl) => bodyRows(tbl).map((r) => /data-row="([^"]*)"/.exec(r.attrs)[1]);

test('rail and list roots carry data-list-keys; release rows carry Peek, group rows do not', async () => {
  const rail = await renderRail(fixture());
  assert.match(rail, /<div class="mrl-rows"[^>]*data-list-keys/);
  for (const id of ['rel-1', 'rel-2', 'rel-3']) {
    assert.match(rail, new RegExp(`<button[^>]*class="mrl-row[^"]*"[^>]*data-row="${id}"[^>]*data-peek-action="peek-open"[^>]*data-peek-kind="release"[^>]*data-peek-id="${id}"`));
  }
  assert.match(rail, /data-action="open-release"/, 'Enter still opens the release');

  const html = await renderPage(fixture({ group: true }));
  const tbl = listTable(html);
  assert.ok(tbl, 'List is a kit table');
  assert.match(tbl, /^<div class="kit-table"[^>]*data-list-keys/);
  for (const r of bodyRows(tbl)) {
    const id = /data-row="([^"]*)"/.exec(r.attrs)[1];
    if (id === 'grp-1') {
      assert.doesNotMatch(r.attrs, /data-peek/, 'a group row has no Peek');
    } else {
      assert.match(r.attrs, new RegExp(`data-peek-action="peek-open" data-peek-kind="release" data-peek-id="${id}"`));
    }
  }
});

test('List is a kit table: six heads, Gained sorts descending, the header flips it, a gap stays last', async () => {
  const html = await renderPage(fixture());
  const tbl = listTable(html);
  assert.deepEqual(heads(tbl), ['Release', 'Gained', 'Total so far', 'Tracks reported', 'Spotify 7-day', 'Usual week']);
  assert.match(tbl, /<th scope="col" class="kit-table__h kit-table__c--end" aria-sort="descending"><button type="button" class="kit-table__sort" data-action="discography-set-sort" data-sort-key="week">/);
  assert.deepEqual(rowIds(tbl), ['rel-1', 'rel-2', 'rel-3']);
  // Paper Moons prints its guarded gain, never the older writer's sum.
  assert.match(tbl, /4,590/);
  assert.doesNotMatch(tbl, /7,777|12,367/);
  // the release cell holds a real open control: a link with the reload-safe deep link (as the grid card)
  assert.match(bodyRows(tbl)[0].html, /<a class="mus-lt-open" data-action="open-release"[^>]*data-release-id="rel-1"[^>]*href="#\/music\?drill=/);
  // the number cells carry the number menu
  assert.match(bodyRows(tbl)[0].html, /data-num="release:rel-1:combined:gain:[^"]+"/);
  assert.match(bodyRows(tbl)[0].html, /data-num="release:rel-1:combined:total"/);
  // the sort select is absent in List, present in Grid
  assert.doesNotMatch(html, /<select[^>]*data-action="discography-set-sort"/);
  const grid = await renderPage(fixture(), { view: 'grid' });
  assert.match(grid, /<select[^>]*data-action="discography-set-sort"/);

  // press the Gained header through the delegated handler (kit DOM double)
  const { actions } = await import(url('screens/music/catalog/handlers.js'));
  const doc = new KitDocument();
  const restore = install(doc);
  try {
    await mount(doc, html);
    const btn = doc.body.querySelector('button[data-sort-key="week"]');
    assert.ok(btn);
    const ctx = { discographySort: 'week', _rerenderWithLoad: () => {} };
    actions['discography-set-sort'](btn, ctx, 'click');
    const asc = listTable(await renderPage(fixture(), { sort: ctx.discographySort }));
    assert.match(asc, /aria-sort="ascending"><button type="button" class="kit-table__sort" data-action="discography-set-sort" data-sort-key="week">/);
    assert.deepEqual(rowIds(asc), ['rel-2', 'rel-1', 'rel-3'], 'ascending, the gap still last');
    // pressing again goes back to descending
    actions['discography-set-sort'](btn, ctx, 'click');
    assert.deepEqual(rowIds(listTable(await renderPage(fixture(), { sort: ctx.discographySort }))), ['rel-1', 'rel-2', 'rel-3']);
    // another header starts descending
    const tot = doc.body.querySelector('button[data-sort-key="total"]');
    actions['discography-set-sort'](tot, ctx, 'click');
    const byTotal = listTable(await renderPage(fixture(), { sort: ctx.discographySort }));
    assert.match(byTotal, /aria-sort="descending"><button type="button" class="kit-table__sort" data-action="discography-set-sort" data-sort-key="total">/);
    assert.deepEqual(rowIds(byTotal), ['rel-1', 'rel-2', 'rel-3']);
  } finally { restore(); }
});

test('a release with no track count shows a gap in Tracks reported, never 0 of 0', async () => {
  const tbl = listTable(await renderPage(fixture()));
  const rows = bodyRows(tbl);
  const cell = (r, i) => [...r.html.matchAll(/<td class="kit-table__c[^"]*">([\s\S]*?)<\/td>/g)][i][1];
  assert.match(text(cell(rows[0], 3)), /^11 of 12$/);
  const demo = rows.find((r) => /data-row="rel-3"/.test(r.attrs));
  assert.match(cell(demo, 3), /kit-gap|class="[^"]*gap/);
  assert.doesNotMatch(demo.html, /0 of 0/);
  // its gain is a gap with words, never +0
  assert.doesNotMatch(cell(demo, 1), /\+0\b/);
});

test('a group row carries a disclosure; opened, its members follow as rows with data-member-of', async () => {
  const closed = listTable(await renderPage(fixture({ group: true })));
  const grp = bodyRows(closed).find((r) => /data-row="grp-1"/.test(r.attrs));
  assert.match(grp.html, /<button[^>]*data-action="discography-toggle-group"[^>]*data-group-id="grp-1"[^>]*aria-expanded="false"/);
  assert.doesNotMatch(closed, /data-member-of/);
  const open = listTable(await renderPage(fixture({ group: true }), { ctx: { discographyExpandedGroups: { 'grp-1': true } } }));
  const ids = rowIds(open);
  const at = ids.indexOf('grp-1');
  assert.deepEqual(ids.slice(at + 1, at + 3), ['m-1', 'm-2']);
  for (const r of bodyRows(open).filter((x) => /data-row="m-/.test(x.attrs))) assert.match(r.attrs, /data-member-of="grp-1"/);
  assert.match(open, /aria-expanded="true"/);
  assert.match(open, /data-action="discography-ungroup"[^>]*data-group-id="grp-1"/, 'Ungroup stays reachable');
});

test('the rail holds no select; with Spotify only the head shows one token that clears the filter', async () => {
  const { setCatalogPlatformFilter, catalogPlatformFilter } = await import(url('screens/music/catalog/adapter.js'));
  setCatalogPlatformFilter('all');
  const all = await renderRail(fixture());
  assert.doesNotMatch(all, /<select/);
  assert.doesNotMatch(all, /kit-token--removable/, 'no token while no filter is on');
  setCatalogPlatformFilter('spotify');
  try {
    const html = await renderRail(fixture());
    assert.doesNotMatch(html, /<select/);
    const tok = /<span class="kit-token[^"]*kit-token--removable[^"]*">[\s\S]*?<\/button><\/span>/.exec(html);
    assert.ok(tok, 'one removable token');
    assert.match(text(tok[0]), /Spotify only/);
    assert.match(tok[0], /<button type="button" class="kit-token__x" data-action="catalog-platform-filter" data-value="all"/);
    const { catalogFilterActions } = await import(url('screens/music/catalog/view.js'));
    const doc = new KitDocument();
    const restore = install(doc);
    try {
      await mount(doc, html);
      const x = doc.body.querySelector('.kit-token__x');
      let rendered = 0;
      catalogFilterActions['catalog-platform-filter'](x, { _render: () => { rendered += 1; } }, 'click');
      assert.equal(rendered, 1);
      assert.equal(catalogPlatformFilter(), 'all');
    } finally { restore(); }
    const after = await renderRail(fixture());
    assert.doesNotMatch(after, /kit-token--removable/);
  } finally { setCatalogPlatformFilter('all'); }
});

test('registerReleasePeek: Paper Moons fills title, gain, ring, a per-service table; an unknown id is null', async () => {
  const { releasePeekFill } = await import(url('screens/music/peek.js'));
  const vm = await vmOf(fixture());
  const ctx = { ...CTX, discography: vm };
  const r = releasePeekFill({ id: 'rel-1', ctx });
  assert.equal(r.title, 'Paper Moons');
  assert.match(r.html, /4,590/);
  assert.doesNotMatch(r.html, /7,777|12,367/);
  assert.match(r.html, /role="progressbar" aria-label="11 of 12 tracks reported"/);
  assert.match(r.html, /11 of 12 tracks reported/);
  assert.match(r.html, /kit-ring--40/);
  const tbl = /<div class="kit-table"[\s\S]*?<\/table><\/div>/.exec(r.html);
  assert.ok(tbl, 'a per-service kit table');
  assert.deepEqual(heads(tbl[0]), ['Service', 'Gained', 'Total so far']);
  const ytm = bodyRows(tbl[0]).find((x) => /YouTube Music/.test(x.html));
  assert.ok(ytm);
  assert.match(ytm.html, /no weekly change/);
  assert.match(ytm.html, /≈\s?52,000/);
  // the foot closes Peek, then runs the screen's own open-release
  assert.match(r.foot, /<button type="button"[^>]*data-action="release-peek-open"[^>]*data-release-id="rel-1"/);
  assert.match(text(r.foot), /Open release/);
  assert.match(r.html, /data-num="release:rel-1:combined:gain:/);
  assert.equal(releasePeekFill({ id: 'nope', ctx }), null);
  assert.equal(releasePeekFill({ id: 'rel-1', ctx: {} }), null);
});

test('Peek for a release with no track count says so and draws no ring', async () => {
  const { releasePeekFill } = await import(url('screens/music/peek.js'));
  const r = releasePeekFill({ id: 'rel-3', ctx: { ...CTX, discography: await vmOf(fixture()) } });
  assert.match(r.html, /Track count not recorded/);
  assert.doesNotMatch(r.html, /kit-ring/);
  assert.doesNotMatch(r.html, /\+0\b/);
});

test('registerReleasePeek is called once from the music screen and is safe to call twice', async () => {
  const src = fs.readFileSync(path.resolve(__dirname, '..', 'renderer', 'social', 'screens', 'music', 'index.js'), 'utf8');
  assert.match(src, /import \{ registerReleasePeek \} from '\.\/peek\.js';/);
  assert.equal((src.match(/registerReleasePeek\(\);/g) || []).length, 1);
  const PK = await import(url('components/peek.js'));
  const { registerReleasePeek } = await import(url('screens/music/peek.js'));
  PK.__resetPeekForTest();
  registerReleasePeek();
  registerReleasePeek();
  assert.deepEqual(PK.peekKinds(), ['release']);
  PK.__resetPeekForTest();
});

test('Review focus 5: Space on a rail row opens Peek; with a layer open it does not, and Esc closes one layer', async () => {
  const PK = await import(url('components/peek.js'));
  const SH = await import(url('components/sheet-host.js'));
  const FL = await import(url('core/focus-layers.js'));
  const LK = await import(url('core/list-keys.js'));
  const EV = await import(url('core/events.js'));
  const { registerReleasePeek } = await import(url('screens/music/peek.js'));
  const vm = await vmOf(fixture());
  const html = await renderRail(fixture());
  const doc = new KitDocument();
  const restore = install(doc);
  FL.__resetFocusLayersForTest();
  PK.__resetPeekForTest();
  SH.__resetSheetHostsForTest();
  try {
    registerReleasePeek();
    await mount(doc, `${html}<div id="pop-a"><button>a</button></div><div id="pop-b"><button>b</button></div>`);
    const ctx = { ...CTX, discography: vm };
    doc.addEventListener('click', (e) => {
      const host = e.target && e.target.closest ? e.target.closest('[data-action]') : null;
      if (!host) return;
      const fn = EV.getRegisteredAction(host.getAttribute('data-action'));
      if (fn) fn(host, ctx, 'click', e);
    });
    LK.initListKeys(doc);
    const row = doc.body.querySelector('[data-row="rel-1"]');
    row.focus();
    // two layers above the list (the row's popover, a number menu)
    let closedA = 0; let closedB = 0;
    FL.pushLayer({ root: doc.getElementById('pop-a'), doc, modal: false, onClose: () => { closedA += 1; } });
    FL.pushLayer({ root: doc.getElementById('pop-b'), doc, modal: false, onClose: () => { closedB += 1; } });
    row.focus();
    const ev = doc.key(' ');
    assert.equal(ev.defaultPrevented, false, 'Space is left alone under a layer');
    assert.equal(PK.isPeekOpen(), false, 'no Peek on top of an open layer');
    FL.handleLayerKeydown({ key: 'Escape', target: doc.activeElement, preventDefault() {}, stopImmediatePropagation() {}, stopPropagation() {} });
    assert.equal(closedB, 1);
    assert.equal(closedA, 0, 'Esc closes one layer only');
    assert.ok(FL.topLayer(), 'the other layer is still up');
    assert.equal(PK.isPeekOpen(), false);
    // with no layer, Space opens Peek on that release
    FL.__resetFocusLayersForTest();
    row.focus();
    doc.key(' ');
    assert.equal(PK.isPeekOpen(), true);
    assert.equal(doc.getElementById('peek-sheet-title').textContent, 'Paper Moons');
  } finally {
    PK.__resetPeekForTest();
    SH.__resetSheetHostsForTest();
    FL.__resetFocusLayersForTest();
    restore();
  }
});

// ── R5 review fix wave ────────────────────────────────────────────────────────

// I1: after a sort the app puts focus back through stableSelectorFor; a
// sortable header's selector names its sort key, so it matches that header
// alone (never the Gained header, never the rail's segment of the same action).
test('R5 I1: the List\'s second sortable header has a stable selector that matches only that header', async () => {
  const { stableSelectorFor } = await import(url('core/scroll-keeper.js'));
  const html = await renderPage(fixture());
  const rail = await renderRail(fixture());
  const hadCss = typeof globalThis.CSS !== 'undefined';
  if (!hadCss) globalThis.CSS = { escape: (s) => String(s).replace(/["\\]/g, '\\$&') };
  const doc = new KitDocument();
  const restore = install(doc);
  try {
    await mount(doc, `${rail}${html}`);
    const heads = doc.body.querySelectorAll('#catr-list button[data-sort-key]');
    assert.ok(heads.length >= 2);
    const second = heads[1];
    const sel = stableSelectorFor(second);
    assert.equal(sel, `[data-action="discography-set-sort"][data-sort-key="${second.getAttribute('data-sort-key')}"]`);
    const hits = doc.body.querySelectorAll(sel);
    assert.equal(hits.length, 1, 'one match');
    assert.ok(hits[0] === second, 'the match is that header');
    assert.ok(doc.body.querySelectorAll('[data-action="discography-set-sort"]').length > heads.length, 'the rail shares the action');
  } finally { restore(); if (!hadCss) delete globalThis.CSS; }
});

// I2: the Grid's select always names the order the grid is in.
test('R5 I2: List ascending, then Grid: the select names the grid\'s real order; usual falls back to the default', async () => {
  const chosen = (html) => {
    const s = /<select[^>]*data-action="discography-set-sort"[^>]*>([\s\S]*?)<\/select>/.exec(html);
    assert.ok(s, 'a select in Grid');
    const o = /<option value="([^"]*)" selected>/.exec(s[1]);
    return o ? o[1] : null;
  };
  const gridIds = (html) => [...html.matchAll(/<div class="catgr-card[^"]*"[^>]*data-peek-id="([^"]*)"/g)].map((m) => m[1]);
  for (const sort of ['week:asc', 'usual', 'week']) {
    const html = await renderPage(fixture(), { sort, view: 'grid' });
    assert.equal(chosen(html), 'week', sort);
    assert.deepEqual(gridIds(html).slice(0, 2), ['rel-1', 'rel-2'], `${sort}: the grid runs largest first, as the select says`);
  }
  const tot = await renderPage(fixture(), { sort: 'total:asc', view: 'grid' });
  assert.equal(chosen(tot), 'total');
  assert.deepEqual(gridIds(tot).slice(0, 2), ['rel-1', 'rel-2'], 'total in its own direction, largest first');
});

// I3: a release with nothing read (n 0, no lifetime) draws no "0 of 12".
test('R5 I3: Peek for a release with nothing read (0 of 12, no lifetime) says the count is not recorded', async () => {
  const { releasePeekFill } = await import(url('screens/music/peek.js'));
  const nothing = { id: 'rel-9', releaseId: 'rel-9', title: 'Nothing Yet', line2: 'Album', meta: 'Album · 2026', releaseDate: '2026-11-01T00:00:00Z', lifetimeByPlatform: [], tracksCoverage: { n: 0, of: 12 } };
  const r = releasePeekFill({ id: 'rel-9', ctx: { ...CTX, discography: await vmOf([...fixture(), nothing]) } });
  assert.match(r.html, /Track count not recorded/);
  assert.doesNotMatch(r.html, /0 of 12/);
  assert.doesNotMatch(r.html, /kit-ring/);
});

// m5: Peek's "Streams in total" names its through date.
test('R5 m5: Peek\'s Streams in total names its through date', async () => {
  const { releasePeekFill } = await import(url('screens/music/peek.js'));
  const r = releasePeekFill({ id: 'rel-2', ctx: { ...CTX, discography: await vmOf(fixture()) } });
  assert.match(text(r.html), /Streams in total, through Sep 20/);
});

// m1: under Newest or A to Z no header is sorted, so the caption says the order.
test('R5 m1: under Newest or A to Z the List caption states the order', async () => {
  const cap = (html) => text(/<caption[^>]*>([\s\S]*?)<\/caption>/.exec(listTable(html))[1]);
  assert.equal(cap(await renderPage(fixture(), { sort: 'newest' })), 'All releases, newest first');
  assert.equal(cap(await renderPage(fixture(), { sort: 'az' })), 'All releases, A to Z');
  assert.equal(cap(await renderPage(fixture(), { sort: 'week' })), 'All releases');
});
