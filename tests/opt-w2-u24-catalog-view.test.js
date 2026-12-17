'use strict';

// tests/opt-w2-u24-catalog-view.test.js — the Catalog report view
// (screens/music/catalog/view.js; DESIGN-1.6 §5.4 "Catalog report", §4, §6,
// §7). optimize-16 w2a1, unit u24-catalog, 2026-09-25.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const { streams } = require('./_numbers17-streams.cjs');
const url = (rel) => 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel);

const dayNum = (d) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)) / 86400000;
const DAYS = ['2026-07-19', '2026-07-26', '2026-08-02', '2026-08-09', '2026-08-16', '2026-08-23', '2026-08-30', '2026-09-06', '2026-09-12', '2026-09-20'];
function series(id, perWeek, own) {
  const out = [];
  let v = 1000;
  DAYS.forEach((d, i) => {
    if (i > 0) v += Math.round((perWeek[i - 1] * (dayNum(d) - dayNum(DAYS[i - 1]))) / 7);
    out.push({ releaseId: id, at: d, streams: v, own7d: own[i] == null ? null : own[i] });
  });
  return out;
}

async function vmAndRender(extra = {}) {
  const { buildCatalogReport } = await import(url('screens/music/catalog/report-model.js'));
  const { renderDiscographyView } = await import(url('screens/music/catalog/view.js'));
  const releases = [
    { id: 'ctm', title: 'Cooler <Than> Me', releaseType: 'Single', releaseDate: '2025-12-05T00:00:00Z', meta: 'Single · 2025', artworkUrl: null,
      ...streams({ spotify: { lifetime: 70000, gain: 1238, span: 8, from: '2026-09-12', to: '2026-09-20', own7d: 1238 }, applemusic: { lifetime: 9000, gain: 300, span: 7, from: '2026-09-12', to: '2026-09-19' } }, { coverageOf: 2 }) },
    { id: 'gl', title: 'Amber Signal', releaseType: 'Single', releaseDate: '2025-09-19T00:00:00Z', meta: 'Single · 2025',
      ...streams({ spotify: { lifetime: 30000, gain: 603, span: 8, from: '2026-09-12', to: '2026-09-20', own7d: 603 } }, { coverageOf: 2 }) },
    { id: 'bs', title: 'Blue Skies', releaseType: null, releaseDate: '2026-11-13T00:00:00Z', meta: 'Release · 2026' },
  ];
  const own = (a) => [null, null, null, null, null, null, a[0], a[1], a[2], a[3]];
  const readings = [
    ...series('ctm', [700, 720, 710, 730, 690, 700, 715, 705, 1600], own([700, 710, 635, 1238])),
    ...series('gl', [280, 270, 290, 285, 275, 280, 270, 285, 290], own([280, 290, 556, 603])),
  ];
  const report = buildCatalogReport({ releases, readings, today: '2026-09-25' });
  const vm = {
    summary: [{ label: 'Catalog streams', value: '99', appleRestatements: [{ date: '2026-09-12', lanes: 10, before: 42022, after: 34105 }] }],
    sourceMix: [{ platformKey: 'spotify', total: 90 }, { platformKey: 'applemusic', total: 40 }],
    releases,
    serviceDates: [{ key: 'spotify', name: 'Spotify', day: '2026-09-20' }, { key: 'applemusic', name: 'Apple Music', day: '2026-09-19' }],
    report, reportState: 'ok',
    ...extra,
  };
  // 2026-09-30: the cover grid is the default view; these tests cover the
  // Streams report, so they ask for it ('cards') explicitly.
  const ctx = { artistName: 'Elias Thorne', collectRole: 'writer', discographySort: 'week', mediaCache: {}, catalogViewMode: 'cards' };
  return { vm, ctx, render: renderDiscographyView, report };
}

test('head: "Releases" h1, one compact subtitle with dates behind ⓘ, Releases | Streams — one h1', async () => {
  const { vm, ctx, render } = await vmAndRender();
  const html = render(vm, ctx);
  assert.match(html, /<h1 class="pa-title">Releases<\/h1>/);
  // numbers-17: the subtitle no longer leads with Spotify's own 7-day figure.
  assert.match(html, /<span class="pa-chip"><span class="pa-chip__l">Data through<\/span><span class="pa-chip__v">Sep 19–20<\/span><\/span><button type="button" class="fk-tip"/);
  assert.ok(!/catr-sub/.test(html), 'no floating meta sentence');
  assert.ok(!/Spotify 7-day figure/.test(html.replace(/data-pop="[^"]*"/g, '').replace(/aria-label="[^"]*"/g, '')), 'Spotify 7-day is not the headline');
  assert.match(html, /data-pop="[^"]*Spotify Sep 20 · Apple Music Sep 19/);
  // 1.9 Task 8a: the K2 kit tab wraps its label in a span.
  assert.match(html, />Releases<\/span><\/button>/);
  assert.match(html, />Streams<\/span><\/button>/);
  assert.equal((html.match(/<h1 /g) || []).length, 1);
  assert.ok(!/Fraunces/.test(html));
});

test('the rail is collapsed on the report, and the report carries no legacy slice marker', async () => {
  const { vm, ctx, render } = await vmAndRender();
  const html = render(vm, ctx);
  assert.match(html, /<div class="catr" data-rail="collapsed"/);
  assert.ok(!html.includes('data-recompose'));
  // Without Spotify readings the rail stays open so the release list is never hidden.
  const unwired = render({ ...vm, report: null, reportState: 'unavailable' }, ctx);
  assert.match(unwired, /data-rail="shown"/);
  assert.match(unwired, /not loaded in this build/);
  assert.match(unwired, /data-release-id="ctm"/, 'every release is still one click away');
});

const attrs = (h) => Array.from(h.matchAll(/(?:data-pop|aria-label|title)="([^"]*)"/g)).map((m) => m[1].replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')).join(' | ');

test('Streams gained: the combined figure leads, the per-service breakdown is always shown, Spotify 7-day is only a cross-check', async () => {
  const { vm, ctx, render } = await vmAndRender();
  const html = render(vm, ctx);
  assert.match(html, /<h2 class="pp-head__t" id="catr-streams-h">Streams gained<\/h2>/);
  // 1.9 Plan D Task 7b: the rows are the sortable kit table catr-streams.
  assert.match(html, /<div class="kit-table" id="catr-streams"[^>]*data-list-keys/);
  // Live-look fix 2026-11-17: the row is a list stop (rowAction open-release):
  // Enter opens the release, Space opens Peek.
  assert.match(html, /<tr class="kit-table__row kit-table__row--act" data-row="ctm"[^>]*data-action="open-release" data-peek-action="peek-open" data-peek-kind="release" data-peek-id="ctm" data-release-id="ctm"[^>]*><td class="kit-table__c"><span class="catr-sx-rel">[\s\S]*?<button type="button" class="catr-sx-open" data-action="open-release"[^>]*data-release-id="ctm"/);
  // 1,238 (Spotify, 8 days) + 300 (Apple Music, 7 days) = 1,538 over 7-8 days:
  // the row says its own window in visible words; its number-menu label names it.
  const row = /<tr class="kit-table__row kit-table__row--act" data-row="ctm"[\s\S]*?<\/tr>/.exec(html)[0];
  assert.match(row, />\+1,538<\/span><span class="catr-sx-why">over 7–8 days<\/span>/);
  assert.doesNotMatch(html, /last 8 days|The platform reported 1,538/);
  // VISUAL-FIRST-17 Streams rows: a stacked bar + logo/number pairs (no service-name chips);
  // each service's sentence rides in the bar's name; no ⓘ in the row.
  assert.ok(!/gx-chip/.test(row), 'no chip row in a Streams row');
  assert.match(row, /<td class="kit-table__c"><span class="sv-bar">/);
  assert.match(row, /data-svc="spotify"/);
  assert.match(attrs(row), /Spotify: \+1,238 over 8 days/);
  assert.match(attrs(row), /Apple Music: \+300 over 7 days/);
  assert.equal((row.match(/class="fk-tip"/g) || []).length, 0, 'no ⓘ in a row');
  assert.ok(!html.includes('<Than>'), 'titles are escaped');
  // The whole catalog: the sum of the two releases' gains, then the lifetime total, then the service breakdown.
  assert.match(html, /<span class="pp-num__v">2,141<\/span><\/button>(?:<\/span>)?<span class="gx-tot-u"> streams gained<\/span>/);
  assert.match(html, /<span class="pp-num__v">109,000<\/span><\/button>(?:<\/span>)?<span class="gx-tot-u"> streams in total<\/span>/);
  // VISUAL-FIRST-17: the breakdown is ONE drawn bar (a segment per service) with the per-service
  // sentences behind its ⓘ.
  const totals = html.slice(html.indexOf('class="gx-tot gx-tot--vf'));
  assert.match(totals, /<span class="sv-bar-seg" data-svc="spotify"/);
  assert.match(totals, /<span class="sv-bar-seg" data-svc="applemusic"/);
  assert.match(attrs(totals), /Spotify: \+1,841/);
  // 1.9 Plan D Releases Task 4: the coverage is the hero's visible fact line.
  assert.match(totals, /<p class="gx-tot-facts">2 of 2 services · each over its own 7 to 8 days · /);
  // Spotify's own 7-day figure is labelled a cross-check (its own column), never summed into the gain.
  assert.match(html, /data-num-label="Cooler &lt;Than&gt; Me: Spotify’s own 7-day figure, to Sep 20, a cross-check only"[^>]*>1,238<\/span>/);
  // The upcoming release has no figure and is still one click away (Up next).
  assert.match(html, /data-release-id="bs"[^>]*>Open Blue Skies<\/button>/);
});

test('Up next: countdown from today, a checklist of facts on file, doors hidden until registered', async () => {
  const { vm, ctx, render } = await vmAndRender();
  const html = render(vm, ctx);
  assert.match(html, /<span class="catr-count-n n">49<\/span>/);
  assert.match(html, /Artwork not on file/);
  assert.match(html, /Release date on file: Nov 13/);
  assert.ok(!/Pitch first|Pin to Today|Present/.test(html), 'no dead door before 1.5 / 2.5 / 2.8 land');
  const mod = await import(url('screens/music/catalog/view.js'));
  mod.registerCatalogDoors({ pin: () => '<button type="button" class="btn sm" data-action="pin:add">Pin to Today</button>' });
  assert.match(render(vm, ctx), /data-action="pin:add">Pin to Today</, 'a registered door renders');
  mod.registerCatalogDoors({ pin: () => '' });
});

test('Last 8 captures: a real table; only the off-usual cell is tinted; hatched short/gap; usual column', async () => {
  const { vm, ctx, render } = await vmAndRender();
  const html = render(vm, ctx);
  assert.match(html, /<table class="heat__t">/);
  // Fix round 2026-09-25: split group head (1 wide-only + 8 base columns).
  assert.match(html, /<th scope="colgroup" colspan="8" class="heat__grp">Per week between captures \(our calculation\)<\/th>/);
  assert.match(html, /<th scope="colgroup" colspan="1" class="heat__grp heat__grp--old" data-old="1">/);
  assert.match(html, /<th scope="row" class="heat__subj">/);
  const tinted = html.match(/<td class="heat__cell heat__cell--(?:above[12]|below)"/g) || [];
  assert.equal(tinted.length, 1, 'one unusual step: Paper Lanterns, Sep 12 → Sep 20');
  // Fix round 2026-09-25: the title also names the usual the cell was judged
  // against (as of its own capture, §4.4).
  assert.match(html, /heat__cell--above1"[^>]*title="Cooler &lt;Than&gt; Me: 1,600 streams a week between the Sep 12 and Sep 20 captures\. A usual week before this capture: about 7\d\d"/);
  assert.match(html, /<td class="heat__usual n"[^>]*>7\d\d<\/td>/, 'the usual week is printed');
  // Every cell prints its number (tint is never the only channel).
  assert.ok(!/<td class="heat__cell[^"]*"[^>]*>(?:<svg[^>]*>.*?<\/svg>)?<span class="heat__v n"><\/span>/.test(html));
  assert.match(html, /Shades compare weeks, not releases/);
});

test('Needs attention: revisions and single-step moves in plain words; no causal verbs', async () => {
  const { vm, ctx, render } = await vmAndRender();
  const html = render(vm, ctx);
  assert.match(html, /Apple lowered its all-time counts on Sep 12/);
  assert.match(html, /Cooler &lt;Than&gt; Me rose between the Sep 12 and Sep 20 captures/);
  // Fix round 2026-09-25: one sentence per step in the spec's shape; the own
  // figure (1,238 vs 1,600 over 8 days) does not agree, so it is a plain fact.
  assert.match(html, /<span class="catr-at-tail"> \(Spotify: 705 → 1,600 a week\); Spotify’s own 7-day figure to Sep 20 is 1,238\.<\/span>/);
  assert.match(html, /A usual week before this step was about 7\d\d\./);
  assert.ok(!/\b(drove|caused|because|thanks to|boosted|led to)\b/i.test(html));
});

test('writer-only: a reader sees no import control', async () => {
  const { vm, ctx, render } = await vmAndRender();
  assert.match(render(vm, ctx), /data-action="open-import"/);
  assert.ok(!/data-action="open-import"/.test(render(vm, { ...ctx, collectRole: 'reader' })));
});

test('honesty: no cross-service total, no uppercase, no ISO dates, no glass on content', async () => {
  const { vm, ctx, render } = await vmAndRender();
  const html = render(vm, ctx);
  assert.ok(!/text-transform|toUpperCase/.test(html));
  assert.ok(!/\b20\d\d-\d\d-\d\d\b/.test(html.replace(/data-[a-z-]+="[^"]*"/g, '')), 'no ISO date in copy');
  assert.ok(!/class="[^"]*\blg\b/.test(html), 'no glass class on report content');
  assert.ok(!/\b130\b/.test(html.replace(/<[^>]+>/g, ' ')), 'Spotify + Apple are never added (90 + 40)');
});

test('states: loading skeleton at final geometry, empty, typed read error with Retry', async () => {
  const { vm, ctx, render } = await vmAndRender();
  // 1.9 Plan D Releases Task 5: the kit skeleton and the kit empty states.
  assert.match(render(null, { routeLoading: true }), /kit-skel kit-skel--tile/);
  assert.match(render(null, {}), /Releases appear after the first streaming capture/);
  assert.match(render({ ...vm, releases: [] }, ctx), /No releases yet\./);
  const err = render({ ...vm, report: null, reportState: 'error' }, ctx);
  assert.match(err, /data-absence="section-error"/);
  assert.match(err, /data-action="music-catalog-retry"/);
});

test('Table view: cover grid by default, with a Grid | List switch, the shared sort, and the Group control for writers', async () => {
  const { vm, ctx, render } = await vmAndRender();
  const gridHtml = render(vm, { ...ctx, catalogViewMode: 'compact' });
  // 2026-09-27 optimize-16: the release grid is the default browsing view.
  assert.match(gridHtml, /class="catgr"/);
  assert.match(gridHtml, /class="catgr-card"/);
  // 1.9 Task 8a: the selected tab is aria-selected (was `class="seg active"`).
  assert.match(gridHtml, /role="tab" aria-selected="true" tabindex="0" data-action="catalog-releases-view-set" data-value="grid"/);
  assert.match(gridHtml, /data-action="discography-set-sort"/);
  assert.match(gridHtml, /data-action="discography-select-toggle"/);

  // List is the explicit alternative (remembered in localStorage — this test
  // environment has no localStorage global, so stub a tiny in-memory one for
  // the duration of the check, mirroring other tests' pattern).
  const { setCatalogReleasesViewMode } = await import(url('screens/music/catalog/view.js'));
  const prevLS = globalThis.localStorage;
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: (k) => { store.delete(k); },
  };
  try {
    setCatalogReleasesViewMode('list');
    const listHtml = render(vm, { ...ctx, catalogViewMode: 'compact' });
    // 1.9 Plan D Task 7: List is the sortable kit table. The combined gain
    // leads with its own window in words, then the total, then Spotify's own
    // 7 days as a labelled cross-check column. The per-service breakdown lives
    // in Peek (Space on a row) and on the release page.
    assert.match(listHtml, /<div class="kit-table" id="catr-list"/);
    assert.match(listHtml, />\+1,538<\/span><span class="mus-lt-why">over 7–8 days[^<]*<\/span>/);
    assert.match(listHtml, /data-num-label="[^"]*Spotify’s own 7-day figure[^"]*a cross-check only"[^>]*>1,238<\/span>/);
    assert.match(listHtml, /data-peek-action="peek-open" data-peek-kind="release"/);
    assert.match(listHtml, /data-action="discography-set-sort"/);
    assert.match(listHtml, /data-action="discography-select-toggle"/);
  } finally {
    if (prevLS === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = prevLS;
  }
});

// numbers-17: the grid card carries the combined gain, its breakdown by
// service (always visible) and the combined total.
test('Grid cards: combined gain + per-service breakdown + total per release, "out in N days" for upcoming, monogram tile with no cover', async () => {
  const { vm, ctx, render } = await vmAndRender();
  const html = render(vm, { ...ctx, catalogViewMode: 'compact' });
  assert.match(html, /<span class="pa-chip__v">3 releases<\/span>/);
  assert.match(html, /<span class="gx-gain-n n(?: catgr-raise)?"[^>]*>\+1,538<\/span><span class="gx-gain-u">streams gained<\/span><\/span><\/span><span class="sv-bar">/);
  // 1.9 Plan D Releases Task 5: no hover title on a grid card; the card's link names it.
  assert.match(attrs(html), /across 2 services, over 7–8 days/, 'the coverage sentence is the card\'s accessible name');
  assert.match(attrs(html), /Spotify \+1,238 over 8 days/);
  assert.match(html, /<span class="sv-chip-v n">\+1,238<\/span>/);
  assert.match(html, /<span class="gx-total gx-total--quiet"[^>]*><span class="n(?: catgr-raise)?"[^>]*>79,000<\/span> total/);
  assert.match(attrs(html), /79,000 streams in total/);
  // Amber Signal: Spotify only, +603 over 8 days.
  assert.match(html, /<span class="gx-gain-n n(?: catgr-raise)?"[^>]*>\+603<\/span>/);
  // Upcoming — "out in N days" from the already-loaded report.upcoming, no new reads.
  // 1.9 Plan D Releases Task 5: the title sits inside the card's one link (two-line clamp).
  assert.match(html, /<span class="catgr-title catgr-clamp2"[^>]*>Blue Skies<\/span><\/a>\s*<span class="catgr-status">Release · 2026<\/span>\s*<span class="catgr-status">out in \d+ days?<\/span>/);
  // None of the fixture releases carry artworkUrl, so every card falls back
  // to a monogram tile (first two letters of the title), never a blank box.
  // 1.9 Plan D Releases Task 5: the grid's cover is the kit's K15 tile (a one-letter monogram).
  assert.equal((html.match(/<span class="kit-cover kit-cover--lg kit-cover--none"[^>]*>[A-Z]<\/span>/g) || []).length, 3);
  assert.doesNotMatch(html, /kit-cover__img/, 'no real cover URL in this fixture');
});
