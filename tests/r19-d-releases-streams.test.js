'use strict';

// Plan D Releases, Task 7b (design review M1, controller ruling 2): the
// Streams mode of the Releases screen on the kit. The Streams gained card is
// a sortable K12 table (Release, By service, Gained, Total so far, Spotify
// 7-day) with list keys and Peek; the long tips leave (their words are the
// hero's visible fact line); the four regions are kit cards; empties are one
// line; loading is the kit skeleton; a failed read fills the Streams card alone.
//
// Fixture: "Paper Moons" (Task 1, the older-writer shape: a 7,777 YouTube
// Music gain that must never print), "Static Bloom" (+900), "Untitled demo"
// (no gain yet, its first reading).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { streams } = require('./_numbers17-streams.cjs');
const { KitDocument, mount, install } = require('./helpers/kit-dom.js');

const url = (rel) => 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel);
const ACC = 'acc-streams';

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
  return { id: 'rel-1', releaseId: 'rel-1', title: 'Paper Moons', line2: 'Single', meta: 'Single · 2026', releaseDate: '2026-10-01T00:00:00Z', ...base };
}
function single(id, title, gain, lifetime) {
  return { id, releaseId: id, title, line2: 'Single', meta: 'Single · 2026', releaseDate: '2026-09-01T00:00:00Z', ...streams({ spotify: { lifetime, gain } }) };
}
const fixture = (extra = []) => [paperMoons(), single('rel-2', 'Static Bloom', 900, 40000), single('rel-3', 'Untitled demo', null, 800), ...extra];

async function vmOf(releases, over = {}) {
  const { buildCatalogReport } = await import(url('screens/music/catalog/report-model.js'));
  const report = buildCatalogReport({ releases, readings: [], today: '2026-11-17' });
  return { releases, report, reportState: 'ok', serviceDates: [{ key: 'spotify', name: 'Spotify', day: '2026-09-20' }], ...over };
}

const CTX = { activeArtistId: ACC, artistName: 'Streams Artist', collectRole: 'writer', mediaCache: {}, catalogViewMode: 'cards', discographySort: 'week' };

async function render(vm, ctx = {}) {
  const { renderDiscographyView } = await import(url('screens/music/catalog/view.js'));
  const { setCatalogPlatformFilter } = await import(url('screens/music/catalog/adapter.js'));
  setCatalogPlatformFilter('all');
  return renderDiscographyView(vm, { ...CTX, ...ctx });
}

const text = (h) => String(h || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
const streamsTable = (html) => {
  const m = /<div class="kit-table" id="catr-streams"[\s\S]*?<\/table><\/div>/.exec(html);
  return m ? m[0] : null;
};
const heads = (tbl) => [...tbl.matchAll(/<th scope="col"[^>]*>[\s\S]*?<span class="kit-table__lbl">([^<]*)<\/span>/g)].map((m) => m[1]);
const bodyRows = (tbl) => [...tbl.matchAll(/<tr class="kit-table__row[^"]*"([^>]*)>([\s\S]*?)<\/tr>/g)].map((m) => ({ attrs: m[1], html: m[2] }));
const rowIds = (tbl) => bodyRows(tbl).map((r) => /data-row="([^"]*)"/.exec(r.attrs)[1]);
const cell = (r, i) => [...r.html.matchAll(/<td class="kit-table__c[^"]*">([\s\S]*?)<\/td>/g)][i][1];

async function resetSort() {
  const { setCatalogStreamsSort } = await import(url('screens/music/catalog/adapter.js'));
  setCatalogStreamsSort(null);
}

test('the Streams gained card is a sortable kit table; Gained descending; a gap last with its words', async () => {
  await resetSort();
  const { noGainShort } = await import(url('screens/music/catalog/report-model.js'));
  const html = await render(await vmOf(fixture()));
  const tbl = streamsTable(html);
  assert.ok(tbl, 'a kit table in Streams mode');
  assert.match(tbl, /^<div class="kit-table"[^>]*data-list-keys/);
  assert.deepEqual(heads(tbl), ['Release', 'By service', 'Gained', 'Total so far', 'Spotify 7-day']);
  assert.match(tbl, /aria-sort="descending"><button type="button" class="kit-table__sort" data-action="catalog-streams-sort" data-sort-key="gained">/);
  assert.deepEqual(rowIds(tbl), ['rel-1', 'rel-2', 'rel-3']);
  const [pm, sb, ud] = bodyRows(tbl);
  assert.match(text(cell(pm, 2)), /\+4,590/);
  assert.match(text(cell(sb, 2)), /\+900/);
  assert.match(cell(ud, 2), /class="kit-gap"/);
  assert.match(text(cell(ud, 2)), new RegExp(noGainShort('first-reading')));
  assert.doesNotMatch(cell(ud, 2), /\+0\b/);
});

test('pressing the Gained header flips to ascending; the gap stays last', async () => {
  await resetSort();
  const { actions: catalogStreamsActions } = await import(url('screens/music/catalog/handlers.js'));
  const html = await render(await vmOf(fixture()));
  const doc = new KitDocument();
  const restore = install(doc);
  try {
    await mount(doc, html);
    const btn = doc.body.querySelector('button[data-sort-key="gained"]');
    assert.ok(btn);
    let rendered = 0;
    catalogStreamsActions['catalog-streams-sort'](btn, { _render: () => { rendered += 1; } }, 'click');
    assert.equal(rendered, 1);
    const asc = streamsTable(await render(await vmOf(fixture())));
    assert.match(asc, /aria-sort="ascending"><button type="button" class="kit-table__sort" data-action="catalog-streams-sort" data-sort-key="gained">/);
    assert.deepEqual(rowIds(asc), ['rel-2', 'rel-1', 'rel-3']);
    // Total so far starts descending
    const doc2 = new KitDocument();
    install(doc2);
    await mount(doc2, asc);
    catalogStreamsActions['catalog-streams-sort'](doc2.body.querySelector('button[data-sort-key="total"]'), { _render: () => {} }, 'click');
    const byTotal = streamsTable(await render(await vmOf(fixture())));
    assert.match(byTotal, /aria-sort="descending"><button type="button" class="kit-table__sort" data-action="catalog-streams-sort" data-sort-key="total">/);
    assert.deepEqual(rowIds(byTotal), ['rel-1', 'rel-2', 'rel-3']);
  } finally { restore(); await resetSort(); }
});

test('rows carry list keys and Peek; the first cell is a real open button; Gained carries the number menu', async () => {
  await resetSort();
  const tbl = streamsTable(await render(await vmOf(fixture())));
  for (const r of bodyRows(tbl)) {
    const id = /data-row="([^"]*)"/.exec(r.attrs)[1];
    assert.match(r.attrs, new RegExp(`data-peek-action="peek-open" data-peek-kind="release" data-peek-id="${id}"`));
    assert.match(cell(r, 0), new RegExp(`<button type="button"[^>]*data-action="open-release"[^>]*data-release-id="${id}"`));
  }
  const pm = bodyRows(tbl)[0];
  assert.match(cell(pm, 2), /data-num="release:rel-1:combined:gain:2026-09-13\.\.2026-09-20"/);
  assert.match(cell(pm, 3), /data-num="release:rel-1:combined:total"/);
  assert.doesNotMatch(pm.html, /7,777|12,367/, 'the rounded guard holds in the Streams table');
});

test('the hero above the table keeps the token row and the fact line', async () => {
  await resetSort();
  const html = await render(await vmOf(fixture()));
  const before = html.slice(0, html.indexOf('id="catr-streams"'));
  assert.match(before, /class="gx-tot-tokens" role="group" aria-label="Filter by service"/);
  assert.match(before, /<p class="gx-tot-facts">[^<]*services[^<]*releases gained<\/p>/);
});

test('no tip over 80 characters; the old Streams sentence and "added up" are gone; the Timing only foot is visible', async () => {
  await resetSort();
  const moved = {
    releaseId: 'rel-2', title: 'Static Bloom', direction: 'up', from: '2026-09-06', to: '2026-09-13', perWeek: 1500,
    prev: { perWeek: 400, days: 7 }, usual: 600,
  };
  const vm = await vmOf(fixture());
  vm.report = { ...vm.report, moved: [moved] };
  const html = await render(vm);
  const tips = [...html.matchAll(/data-tip="([^"]*)"|class="[^"]*infotip[^"]*"[^>]*aria-label="[^"]*"[^>]*>[\s\S]*?<span[^>]*role="tooltip"[^>]*>([\s\S]*?)<\/span>/gi)]
    .map((m) => text(m[1] || m[2]));
  for (const t of tips) assert.ok(t.length <= 80, `tip too long: ${t}`);
  assert.doesNotMatch(html, /Each service’s gain over its own window, added up/);
  assert.doesNotMatch(html, /added up/);
  assert.doesNotMatch(html, /The streams each service gained over its own window; the service-by-service breakdown is under each release\./);
  const foot = /Timing only: open a release to see posts and placements around the same dates\./.exec(html);
  assert.ok(foot, 'the Timing only foot is drawn');
  const around = html.slice(Math.max(0, foot.index - 200), foot.index);
  assert.doesNotMatch(around, /pp-vh|kit-vh|role="tooltip"/);
});

test('Up next, Last 8 captures and Needs attention each render inside a kit card', async () => {
  await resetSort();
  const vm = await vmOf(fixture([{ id: 'rel-9', releaseId: 'rel-9', title: 'Soon', line2: 'Single', releaseDate: '2026-12-01T00:00:00Z' }]));
  const html = await render(vm);
  for (const id of ['catr-streams-h', 'catr-next-h', 'catr-heat-h', 'catr-attn-h']) {
    if (id === 'catr-next-h' && !html.includes(id)) continue;
    assert.match(html, new RegExp(`<section class="kit-card[^"]*"[^>]*aria-labelledby="${id}"`), id);
  }
  assert.match(html, /aria-labelledby="catr-heat-h"/);
  assert.match(html, /aria-labelledby="catr-attn-h"/);
});

test('no streaming reading: one line, no second sentence; build without the channel: one line; the release list stays', async () => {
  await resetSort();
  const none = await render(await vmOf(fixture(), { report: null, reportState: 'ok' }));
  const empties = [...none.matchAll(/<div class="kit-empty[^"]*"[\s\S]*?<\/div>/g)].map((m) => m[0]);
  const e1 = empties.find((x) => /No streaming readings yet\./.test(x));
  assert.ok(e1);
  assert.doesNotMatch(e1, /appear here after/);
  assert.match(none, /class="catr-st-quiet"/);
  const off = await render(await vmOf(fixture(), { report: null, reportState: 'unavailable' }));
  assert.match(off, /Streaming figures are not loaded in this build\.</);
  assert.doesNotMatch(off, /so no streams gained are shown/);
  assert.match(off, /class="catr-st-quiet"/);
});

test('loading is the kit skeleton only', async () => {
  const html = await render(null, { routeLoading: true });
  assert.match(html, /kit-skel/);
  assert.doesNotMatch(html, /catr-skel/);
});

test('a read error fills the Streams gained card alone; Needs attention still renders', async () => {
  await resetSort();
  const vm = await vmOf(fixture(), { reportState: 'error' });
  vm.report = null;
  const html = await render(vm);
  const card = /<section class="kit-card[^"]*catr-streams[^"]*"[\s\S]*?<\/section>/.exec(html);
  assert.ok(card);
  assert.match(card[0], /data-action="music-catalog-retry"/);
  assert.match(html, /aria-labelledby="catr-attn-h"/);
});

test('a release title with <script> is escaped in the table', async () => {
  await resetSort();
  const html = await render(await vmOf([single('rel-x', '<script>alert(1)</script>', 50, 900), ...fixture()]));
  const tbl = streamsTable(html);
  assert.doesNotMatch(tbl, /<script>/);
  assert.match(tbl, /&lt;script&gt;/);
});

// ── R5 review fix wave ────────────────────────────────────────────────────────

// I1: the Streams table's second sortable header has a stable selector that
// matches only that header.
test('R5 I1: the Streams table\'s second sortable header has a stable selector that matches only that header', async () => {
  await resetSort();
  const { stableSelectorFor } = await import(url('core/scroll-keeper.js'));
  const html = await render(await vmOf(fixture()));
  const hadCss = typeof globalThis.CSS !== 'undefined';
  if (!hadCss) globalThis.CSS = { escape: (s) => String(s).replace(/["\\]/g, '\\$&') };
  const doc = new KitDocument();
  const restore = install(doc);
  try {
    await mount(doc, html);
    const heads = doc.body.querySelectorAll('#catr-streams button[data-sort-key]');
    assert.ok(heads.length >= 2);
    const sel = stableSelectorFor(heads[1]);
    assert.equal(sel, `[data-action="catalog-streams-sort"][data-sort-key="${heads[1].getAttribute('data-sort-key')}"]`);
    const hits = doc.body.querySelectorAll(sel);
    assert.equal(hits.length, 1);
    assert.ok(hits[0] === heads[1]);
  } finally { restore(); if (!hadCss) delete globalThis.CSS; }
});

// I4: a heat cell's optional attrs land on its number; absent, the markup is
// today's byte for byte.
const HEAT_GOLDEN = "<div class=\"heat\" id=\"h1\" data-columns=\"2\" data-base=\"2\" style=\"--heat-n8:2;--heat-n12:2\"><div class=\"heat__scroll\" role=\"region\" aria-labelledby=\"h1-cap\" tabindex=\"0\"><table class=\"heat__t\"><caption id=\"h1-cap\" class=\"pp-vh\">Cap</caption><colgroup><col class=\"heat__col-subj\"><col class=\"heat__col\"><col class=\"heat__col\" data-gap=\"1\"><col class=\"heat__col-usual\"></colgroup><thead><tr class=\"heat__grp-row\"><td class=\"heat__corner\"></td><th scope=\"colgroup\" colspan=\"2\" class=\"heat__grp\">Streams a week</th><td class=\"heat__corner\"></td></tr><tr><th scope=\"col\" class=\"heat__subj-h\">Release</th><th scope=\"col\" class=\"heat__c\" title=\"T1\"><span class=\"heat__c-d n\">Nov 1</span><span class=\"heat__c-s n\">7 days<span class=\"heat__c-k heat__c-k--none\" aria-hidden=\"true\">\u00a0</span></span></th><th scope=\"col\" class=\"heat__c\" data-gap=\"1\" title=\"T2\"><span class=\"heat__c-d n\">Nov 8</span><span class=\"heat__c-s n\">7 days<span class=\"heat__c-k\"><span class=\"heat__c-dot\"> · </span>gap</span></span></th><th scope=\"col\" class=\"heat__usual-h\">A usual week</th></tr></thead><tbody><tr class=\"heat__row\"><th scope=\"row\" class=\"heat__subj\"><b>x</b></th><td class=\"heat__cell heat__cell--above1\" title=\"a\"><svg class=\"heat__ar\" viewBox=\"0 0 10 10\" aria-hidden=\"true\" focusable=\"false\"><path d=\"M5 1.6 8.8 8H1.2z\" fill=\"currentColor\"/></svg><span class=\"heat__v n\">1,200</span><span class=\"pp-vh\">, above its usual</span></td><td class=\"heat__cell heat__cell--absent\" data-gap=\"1\" title=\"b\"><span class=\"heat__v n\">—</span></td><td class=\"heat__usual n\" title=\"u\">900</td></tr></tbody></table></div></div>";
const heatInput = (cellAttrs, usualAttrs) => ({ id: 'h1', caption: 'Cap', groupLabel: 'Streams a week', columns: [
  { head: 'Nov 1', sub: '7 days', short: false, gap: false, title: 'T1' },
  { head: 'Nov 8', sub: '7 days', kind: 'gap', gap: true, title: 'T2' }],
rows: [{ head: '<b>x</b>', cells: [{ text: '1,200', cls: 'above1', title: 'a', ...(cellAttrs ? { attrs: cellAttrs } : {}) }, { text: '—', absent: true, title: 'b' }], usual: { text: '900', title: 'u', ...(usualAttrs ? { attrs: usualAttrs } : {}) } }],
baseCount: 8 });

test('R5 I4: renderHeatTable with no attrs is byte for byte today\'s markup; attrs land on the number', async () => {
  const { renderHeatTable } = await import(url('components/heat-table.js'));
  assert.equal(renderHeatTable(heatInput()), HEAT_GOLDEN);
  const out = renderHeatTable(heatInput(' data-num="c1"', ' data-num="u1"'));
  assert.match(out, /<span class="heat__v n" data-num="c1">1,200<\/span>/);
  assert.match(out, /<td class="heat__usual n" title="u" data-num="u1">900<\/td>/);
  assert.equal((out.match(/data-num=/g) || []).length, 2, 'the gap cell carries none');
});

const dayNum = (d) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)) / 86400000;
const HDAYS = ['2026-07-19', '2026-07-26', '2026-08-02', '2026-08-09', '2026-08-16', '2026-08-23', '2026-08-30', '2026-09-06', '2026-09-12', '2026-09-20'];
function hseries(id, perWeek) {
  const out = [];
  let v = 1000;
  HDAYS.forEach((d, i) => {
    if (i > 0) v += Math.round((perWeek[i - 1] * (dayNum(d) - dayNum(HDAYS[i - 1]))) / 7);
    out.push({ releaseId: id, at: d, streams: v, own7d: null });
  });
  return out;
}

test('R5 I4: each Last 8 captures number carries the number menu with its window, as-of day and artist; a gap carries none', async () => {
  const { buildCatalogReport } = await import(url('screens/music/catalog/report-model.js'));
  const releases = [single('rel-2', 'Static Bloom', 900, 40000)];
  const readings = hseries('rel-2', [700, 720, 710, 730, 690, 700, 715, 705, 1600]);
  // one interval with no reading: drop the Aug 16 reading
  const holed = readings.filter((x) => x.at !== '2026-08-16');
  const report = buildCatalogReport({ releases, readings: holed, today: '2026-09-25' });
  const html = await render({ releases, report, reportState: 'ok', serviceDates: [{ key: 'spotify', name: 'Spotify', day: '2026-09-20' }] });
  const heat = /<div class="heat" id="[^"]*"[\s\S]*?<\/table>/.exec(html);
  assert.ok(heat, 'the heat table renders');
  const nums = [...heat[0].matchAll(/<span class="heat__v n"([^>]*)>([^<]*)<\/span>/g)];
  assert.ok(nums.length >= 2);
  let withMenu = 0;
  for (const [, attrs, txt] of nums) {
    if (txt === '—') { assert.doesNotMatch(attrs, /data-num/, 'a gap has no menu'); continue; }
    withMenu += 1;
    const ref = /data-num="release:rel-2:spotify:perweek:(\d{4}-\d\d-\d\d)\.\.(\d{4}-\d\d-\d\d)"/.exec(attrs);
    assert.ok(ref, `ref names the window: ${attrs}`);
    assert.match(attrs, new RegExp(`data-num-asof="${ref[2]}"`));
    assert.match(attrs, new RegExp(`data-num-account="${ACC}"`));
    // Live-look fix 2026-11-17: a short or gap interval names its real length.
    assert.match(attrs, /data-num-label="Static Bloom: Spotify streams a week(?:, averaged from a \d+-day interval)?, [A-Z][a-z]{2} \d{1,2} to [A-Z][a-z]{2} \d{1,2} \(our calculation\)"/);
  }
  assert.ok(withMenu >= 2);
});

// R5 m4 (List) and I4 (the heat's usual cell): a usual week names its window
// (how many weeks, up to which capture) and its as-of day.
test('R5 m4: the List\'s Usual week number menu and the heat\'s usual cell name their window and as-of day', async () => {
  const { buildCatalogReport } = await import(url('screens/music/catalog/report-model.js'));
  const { renderDiscographyView, setCatalogReleasesViewMode } = await import(url('screens/music/catalog/view.js'));
  const { setCatalogPlatformFilter } = await import(url('screens/music/catalog/adapter.js'));
  const releases = [single('rel-2', 'Static Bloom', 900, 40000)];
  const report = buildCatalogReport({ releases, readings: hseries('rel-2', [700, 720, 710, 730, 690, 700, 715, 705, 1600]), today: '2026-09-25' });
  // the usual is as of the newest lifetime capture (lifeEndDay; endDay is the own 7-day day)
  assert.equal(report.lifeEndDay, '2026-09-20');
  const vm = { releases, report, reportState: 'ok', serviceDates: [{ key: 'spotify', name: 'Spotify', day: '2026-09-20' }] };
  setCatalogPlatformFilter('all');
  setCatalogReleasesViewMode('list');
  const list = renderDiscographyView(vm, { ...CTX, catalogViewMode: 'compact' });
  const usual = /<span class="n"([^>]*data-num="release:rel-2:spotify:usual[^"]*"[^>]*)>/.exec(list);
  assert.ok(usual, 'the usual week carries a number menu');
  assert.match(usual[1], /data-num="release:rel-2:spotify:usual:2026-09-20"/);
  assert.match(usual[1], /data-num-asof="2026-09-20"/);
  assert.match(usual[1], /data-num-label="Static Bloom: a usual week on Spotify, from the last \d+ weeks between captures to Sep 20 \(our calculation\)"/);
  const heat = renderDiscographyView(vm, { ...CTX, catalogViewMode: 'cards' });
  const hu = /<td class="heat__usual n"[^>]*>/.exec(heat);
  assert.ok(hu);
  assert.match(hu[0], /data-num="release:rel-2:spotify:usual:2026-09-20"/);
  assert.match(hu[0], /data-num-asof="2026-09-20"/);
  assert.match(hu[0], new RegExp(`data-num-account="${ACC}"`));
});
