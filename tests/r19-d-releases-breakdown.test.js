'use strict';

// Plan D Releases, Task 4: the clickable gain breakdown (the one service
// filter), its fact line, the head order.
//
// Fixture: one release, Spotify +4,210 over 7 days (Nov 2 to Nov 9), Apple
// Music +380 over 9 days (Nov 1 to Nov 9), YouTube Music a rounded service
// with a lifetime of 52,000 only. The hero's tokens are the only service
// filter on the screen; the combined figure keeps one visible fact line that
// never says the gains are added; no tip on the screen is over 80 characters.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { streams } = require('./_numbers17-streams.cjs');
const { KitDocument, mount, install } = require('./helpers/kit-dom.js');

const url = (rel) => 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel);
const ACC = 'acc-paper';

globalThis.localStorage = globalThis.localStorage || {
  _m: new Map(),
  getItem(k) { return this._m.has(k) ? this._m.get(k) : null; },
  setItem(k, v) { this._m.set(k, String(v)); },
  removeItem(k) { this._m.delete(k); },
};

function release({ dated = true } = {}) {
  const base = streams({
    spotify: { lifetime: 120400, gain: 4210, span: 7, from: '2026-11-02', to: '2026-11-09' },
    applemusic: { lifetime: 9100, gain: 380, span: 9, from: '2026-11-01', to: '2026-11-09' },
    youtubemusic: { lifetime: 52000, gain: null },
  });
  const ytm = base.lifetimeByPlatform.find((p) => p.platform === 'youtubemusic');
  ytm.platformKey = 'youtubemusic';
  ytm.included = false;
  ytm.noGainReason = 'rounded-counts';
  ytm.excludedReason = 'rounded-counts';
  base.combinedGain.excludedPlatforms = [{ platform: 'youtubemusic', label: 'YouTube Music', reason: 'rounded-counts' }];
  if (!dated) {
    for (const p of base.lifetimeByPlatform) { p.fromDate = null; p.toDate = null; }
    base.combinedGain.fromDate = null; base.combinedGain.toDate = null;
  }
  return { id: 'rel-1', releaseId: 'rel-1', title: 'Paper Moons', line2: 'Single', meta: 'Single · 2026', releaseDate: '2026-10-01T00:00:00Z', ...base };
}

async function vmOf(rel, serviceDates) {
  const { buildCatalogReport } = await import(url('screens/music/catalog/report-model.js'));
  const readings = [{ releaseId: rel.id, at: '2026-11-06', streams: 100, own7d: 10 }, { releaseId: rel.id, at: '2026-11-13', streams: 120, own7d: 12 }];
  const report = buildCatalogReport({ releases: [rel], readings, today: '2026-11-17' });
  return { releases: [rel], report, reportState: 'ok', serviceDates: serviceDates || [{ key: 'spotify', name: 'Spotify', day: '2026-11-09' }] };
}

const CTX = { activeArtistId: ACC, artistName: 'Paper', collectRole: 'writer', mediaCache: {} };

async function render(plat, mode = 'compact', ctx = CTX, rel = release(), serviceDates) {
  const { renderDiscographyView } = await import(url('screens/music/catalog/view.js'));
  const { setCatalogPlatformFilter } = await import(url('screens/music/catalog/adapter.js'));
  setCatalogPlatformFilter(plat);
  return renderDiscographyView(await vmOf(rel, serviceDates), { ...ctx, catalogViewMode: mode });
}

// The hero: the first totals block on the page.
function hero(html) {
  const m = /<section class="gx-tot[^"]*"[\s\S]*?<\/section>/.exec(html);
  assert.ok(m, 'the hero is drawn');
  return m[0];
}
const text = (h) => h.replace(/<[^>]+>/g, '').replace(/&#0?39;/g, "'").replace(/\s+/g, ' ').trim();
function tokens(h) {
  return [...h.matchAll(/<(button|span) type="button" class="kit-token[^"]*"[^>]*>[\s\S]*?<\/button>|<span class="kit-token[^"]*">[\s\S]*?<\/span>(?:\s*<span class="kit-gap"[\s\S]*?<\/span>)?/g)].map((m) => m[0]);
}
function tips(html) {
  return [...html.matchAll(/<button[^>]*class="fk-tip"[^>]*>/g)].map((m) => {
    const d = /data-pop="([^"]*)"/.exec(m[0]);
    const raw = d ? d[1].replace(/^[^:]*:/, '') : '';
    return raw.replace(/&#0?39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  });
}

test('the hero holds one token per service in bar order plus All services, pressed as a filter', async () => {
  const h = hero(await render('all'));
  const row = /<div class="gx-tot-tokens"[\s\S]*?<\/div>/.exec(h);
  assert.ok(row, 'a token row under the bar');
  const btns = [...row[0].matchAll(/<button type="button" class="kit-token[^"]*"[^>]*data-action="catalog-platform-filter"[^>]*>[\s\S]*?<\/button>/g)].map((m) => m[0]);
  assert.equal(btns.length, 4);
  const names = btns.map((b) => text(b));
  assert.equal(names[0], 'Spotify +4,210');
  assert.equal(names[1], 'Apple Music +380');
  assert.match(names[2], /^YouTube Music/);
  assert.equal(names[3], 'All services');
  assert.deepEqual(btns.map((b) => /data-value="([^"]+)"/.exec(b)[1]), ['spotify', 'applemusic', 'youtubemusic', 'all']);
  assert.deepEqual(btns.map((b) => /aria-pressed="(\w+)"/.exec(b)[1]), ['false', 'false', 'false', 'true']);
  // The rounded service: a gap mark and the words, never its lifetime.
  assert.match(btns[2], /class="kit-gap"/);
  assert.match(text(btns[2]), /no weekly change/);
  assert.doesNotMatch(btns[2], /52|≈/);
  assert.doesNotMatch(btns[3], /tabindex="-1"/, 'All services is reachable by Tab');
});

test('the combined figure has one visible fact line and no tip that says the gains are added', async () => {
  const html = await render('all');
  const h = hero(html);
  const line = /<p class="gx-tot-facts">([\s\S]*?)<\/p>/.exec(h);
  assert.ok(line, 'the fact line is drawn');
  assert.equal(text(line[1]), '2 of 3 services · each over its own 7 to 9 days · 1 of 1 release gained');
  assert.doesNotMatch(line[0], /pp-vh/);
  for (const t of tips(h)) assert.doesNotMatch(t, /added up/);
  assert.doesNotMatch(h, /added up/);
  // The fact token names the dates the gain spans.
  assert.match(h, /<span class="kit-token kit-token--neutral"><span class="kit-token__label">Nov 1 to Nov 9<\/span><\/span>/);
  // No dates on any row: no fact token, never a guessed week.
  const undated = hero(await render('all', 'compact', CTX, release({ dated: false })));
  assert.doesNotMatch(undated, /kit-token__label">[A-Z][a-z]{2} \d+ to /);
});

test('the fact line reads the plan’s words for twelve releases', async () => {
  const { _internals } = await import(url('screens/music/catalog/view.js'));
  const { catalogStreams } = await import(url('screens/music/catalog/report-model.js'));
  const vm = await vmOf(release());
  const cs = { ...catalogStreams(vm.report.rows, null), releases: { gained: 9, read: 11, of: 12 } };
  const h = _internals._totalsBlock(cs, 'Paper', { accountId: ACC, services: cs.byService, current: 'all' });
  assert.equal(text(/<p class="gx-tot-facts">([\s\S]*?)<\/p>/.exec(h)[1]), '2 of 3 services · each over its own 7 to 9 days · 9 of 12 releases gained');
  const one = { ...cs, span: { min: 7, max: 7 }, services: { n: 2, of: 2 }, releases: null };
  assert.equal(text(/<p class="gx-tot-facts">([\s\S]*?)<\/p>/.exec(_internals._totalsBlock(one, 'Paper', { accountId: ACC, services: cs.byService, current: 'all' }))[1]),
    '2 of 2 services · each over its own 7 days');
});

test('pressing a token sets the filter through the delegated handler and re-renders the hero', async () => {
  const { catalogFilterActions } = await import(url('screens/music/catalog/view.js'));
  const { catalogPlatformFilter } = await import(url('screens/music/catalog/adapter.js'));
  const doc = new KitDocument();
  const restore = install(doc);
  try {
    let html = await render('all');
    let rerendered = 0;
    const ctx = { ...CTX, _render: () => { rerendered += 1; } };
    await mount(doc, html);
    const spot = doc.body.querySelector('.gx-tot-tokens [data-value="spotify"]');
    assert.ok(spot, 'the Spotify token is in the DOM');
    catalogFilterActions['catalog-platform-filter'](spot, ctx, 'click');
    assert.equal(catalogPlatformFilter(), 'spotify');
    assert.equal(rerendered, 1);
    html = await render('spotify');
    const h = hero(html);
    assert.match(text(h), /4,210 streams gained on Spotify/);
    assert.match(h, /data-value="spotify" aria-pressed="true"/);
    assert.match(h, /data-value="all" aria-pressed="false"/);
    assert.doesNotMatch(h, /Showing Spotify only/);
    assert.doesNotMatch(h, /gx-tot-facts/, 'no fact line for one service');
    // No status region holds a button.
    for (const m of h.matchAll(/<(\w+)[^>]*role="status"[^>]*>([\s\S]*?)<\/\1>/g)) assert.doesNotMatch(m[2], /<button/);
    const all = doc.body.querySelector('.gx-tot-tokens [data-value="all"]');
    catalogFilterActions['catalog-platform-filter'](all, ctx, 'click');
    assert.equal(catalogPlatformFilter(), 'all');
    const back = hero(await render('all'));
    assert.match(text(back), /4,590 streams gained/);
    assert.match(back, /gx-tot-facts/);
  } finally { restore(); }
});

test('the rounded service pressed: no weekly change in words and its ≈ lifetime, never +0', async () => {
  const h = hero(await render('youtubemusic'));
  assert.match(text(h), /No weekly change on YouTube Music/);
  assert.match(text(h), /The service rounds its counts, so a weekly change is not measurable\./);
  assert.match(text(h), /≈ ?52,000/);
  assert.doesNotMatch(text(h), /\+0\b|(^|\s)0 streams/);
  assert.match(h, /data-value="youtubemusic" aria-pressed="true"/);
});

test('no service select anywhere; the head order; Import is the one primary, writer only', async () => {
  for (const mode of ['compact', 'cards']) {
    for (const plat of ['all', 'spotify']) {
      const html = await render(plat, mode);
      assert.doesNotMatch(html, /<select[^>]*data-action="catalog-platform-filter"/, `${mode}/${plat}`);
      assert.doesNotMatch(html, /Show one service/);
    }
  }
  const html = await render('all', 'cards');
  const head = /<header class="pa-head"[\s\S]*?<\/header>/.exec(html)[0];
  const at = (re) => { const m = re.exec(head); assert.ok(m, `head holds ${re}`); return m.index; };
  const order = [
    at(/data-action="catalog-view-mode-set"/), at(/data-action="catalog-rail-toggle"/), at(/data-action="catalog-pin-today"/),
    at(/data-action="music-subnav-select"/), at(/data-action="open-import"/),
  ];
  assert.deepEqual(order, order.slice().sort((a, b) => a - b), 'switch, rail toggle, Pin, Pitching log, Import');
  const primaries = [...head.matchAll(/<button[^>]*class="[^"]*\bprimary\b[^"]*"[^>]*>/g)].map((m) => m[0]);
  assert.equal(primaries.length, 1);
  assert.match(primaries[0], /data-action="open-import"/);
  const reader = await render('all', 'cards', { ...CTX, collectRole: 'reader' });
  assert.doesNotMatch(reader, /data-action="open-import"/);
});

test('no tip on the screen is over 80 characters, the data date tip with three services included', async () => {
  const dates = [
    { key: 'spotify', name: 'Spotify', day: '2026-11-09' },
    { key: 'applemusic', name: 'Apple Music', day: '2026-11-08' },
    { key: 'youtubemusic', name: 'YouTube Music', day: '2026-11-07' },
  ];
  for (const mode of ['compact', 'cards']) {
    for (const plat of ['all', 'spotify', 'applemusic', 'youtubemusic']) {
      const html = await render(plat, mode, CTX, release(), dates);
      for (const t of tips(html)) {
        if (/^Each week is shaded against that release’s usual week/.test(t)) continue; // the shared heat table's legend
        // Controller ruling 2026-11-17 (live look): these long sentences are the
        // cards their ⓘ open, not visible hero lines (the grid starts above the fold).
        if (/^Each service’s share of the streams gained\. |^[≈\d][^·]* streams in total · |^Each service's own data date: /.test(t)) continue;
        assert.ok(t.length <= 80, `${mode}/${plat}: a tip of ${t.length} characters: ${t}`);
      }
      // Each service's own data date stays on the page in full: the "Data through" ⓘ card.
      assert.ok(tips(html).includes("Each service's own data date: Spotify Nov 9 · Apple Music Nov 8 · YouTube Music Nov 7."));
      assert.doesNotMatch(html, /class="catr-dates"/, 'no data date line above the hero');
    }
  }
});
