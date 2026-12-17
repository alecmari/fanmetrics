'use strict';

// tests/visual17-catalog.test.js — VISUAL-FIRST-17 on Releases (unit vf-catalog).
// Owner 2026-10-12: "Don't over crowd with text. Use colors and logos." Grid cards
// draw ONE stacked bar (logos in the legend, no service names, no ⓘ inside the
// link); the streams totals panel draws a bar and puts the per-service sentences
// behind its ⓘ. Every honesty fact (≈, sum over each service's own window, the
// left-out service and its reason, the cross-check) is still rendered, in the
// accessible name / ⓘ.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { streams } = require('./_numbers17-streams.cjs');

const url = (rel) => 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel);
const dec = (s) => s.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');
const attrs = (h) => Array.from(h.matchAll(/(?:data-pop|aria-label|title)="([^"]*)"/g)).map((m) => dec(m[1])).join(' | ');
const popsOf = (h) => Array.from(h.matchAll(/data-pop="([^"]*)"/g)).map((m) => dec(m[1])).join(' | ');
const text = (h) => dec(h.replace(/<svg[\s\S]*?<\/svg>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' '));
// 1.9 Plan D Releases Task 5: a card is a list row (<div class="catgr-card">)
// whose title is its one link; each card is read from that link to the card's end.
const cards = (h) => Array.from(h.matchAll(/<div class="catgr-card"[\s\S]*?\n    <\/div>/g)).map((m) => m[0].slice(m[0].indexOf('<a class="catgr-open"')));

async function view() { return import(url('screens/music/catalog/view.js')); }
async function model() { return import(url('screens/music/catalog/report-model.js')); }

function withStore(init, fn) {
  const store = new Map(Object.entries(init));
  const prev = globalThis.localStorage;
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: (k) => { store.delete(k); },
  };
  return Promise.resolve(fn()).finally(() => { if (prev === undefined) delete globalThis.localStorage; else globalThis.localStorage = prev; });
}

// Spotify + Apple gain; Pandora is left out (not read recently).
function leftOutRelease() {
  const rel = {
    id: 'one', title: 'Only', releaseDate: '2025-01-01T00:00:00Z', meta: 'Single · 2025',
    ...streams({ spotify: { lifetime: 8000, gain: 640, own7d: 600 }, applemusic: { lifetime: 1500, gain: 90, span: 9 }, pandora: { lifetime: 200, gain: null } }, { coverageOf: 3 }),
  };
  const pand = rel.lifetimeByPlatform.find((p) => p.platform === 'pandora');
  pand.noGainReason = 'not-read-recently'; pand.excludedReason = 'not-read-recently';
  return rel;
}

async function renderGrid(rel, extra = {}) {
  const { renderDiscographyView } = await view();
  const { buildCatalogReport } = await model();
  const readings = [{ releaseId: rel.id, at: '2026-09-13', streams: 100, own7d: 10 }, { releaseId: rel.id, at: '2026-09-20', streams: 120, own7d: 12 }];
  const report = buildCatalogReport({ releases: [rel], readings, today: '2026-09-25' });
  return renderDiscographyView(
    { releases: [rel], report, reportState: 'ok', serviceDates: [{ key: 'spotify', name: 'Spotify', day: '2026-09-20' }] },
    { artistName: 'Elias Thorne', collectRole: 'writer', discographySort: 'week', mediaCache: {}, catalogViewMode: 'compact', ...extra },
  );
}

test('grid card: one stacked bar, no visible service names, no button inside the link, hero gain kept', async () => {
  await withStore({ sa_catalog_releases_view: 'grid', sa_catalog_platform_filter: 'all' }, async () => {
    const html = await renderGrid(leftOutRelease());
    const card = cards(html)[0];
    assert.ok(card, 'a card is rendered');
    assert.equal((card.match(/class="sv-bar"/g) || []).length, 1, 'exactly one .sv-bar');
    assert.ok(!/<button/.test(card), 'a button may not nest in the link: tip:false');
    assert.ok(!/class="fk-tip"/.test(card));
    assert.match(card, /<span class="sv-bar-seg" data-svc="spotify"/);
    assert.match(card, /<span class="sv-bar-seg" data-svc="applemusic"/);
    const visible = text(card);
    assert.doesNotMatch(visible, /Spotify|Apple|Pandora/, 'logos, not names, are visible');
    assert.doesNotMatch(visible, /across \d|over \d|per 7 days/, 'the coverage sub-line is gone');
    assert.doesNotMatch(card, /gx-chip/, 'the chip row is gone');
    assert.match(card, /<span class="gx-gain-n n(?: catgr-raise)?"[^>]*>\+730<\/span><span class="gx-gain-u">streams gained<\/span>/, 'the hero gain stays');
    assert.match(card, /<span class="gx-total gx-total--quiet"[^>]*><span class="n(?: catgr-raise)?"[^>]*>9,700<\/span> total/, 'the total is one quiet line');
  });
});

test('grid card honesty: aria-label keeps across N of M, the span, the left-out reason, the rate and the cross-check', async () => {
  await withStore({ sa_catalog_releases_view: 'grid', sa_catalog_platform_filter: 'all' }, async () => {
    const card = cards(await renderGrid(leftOutRelease()))[0];
    const aria = dec((card.match(/^<a[^>]*aria-label="([^"]*)"/) || [])[1] || '');
    assert.match(aria, /[Aa]cross 2 of 3 services/);
    assert.match(aria, /over 7–9 days/);
    assert.match(aria, /Pandora not read recently/, 'the left-out service and its reason');
    assert.match(aria, /Spotify’s own 7-day figure: .* A cross-check only; it is not part of the streams gained/);
    assert.match(aria, /9,700 streams in total/);
    // The left-out service is still DRAWN: a dimmed / ringed logo with its reason in the title.
    assert.match(card, /sv-logo--dim|sv-logo--stale/);
    assert.match(attrs(card), /Pandora: no gain yet, not read recently/);
    // The card's link names the sentence the sub-line used to print (Task 5: no hover title).
    assert.match(attrs(card), /across 2 of 3 services, over 7–9 days/);
  });
});

test('grid card legend draws all 6 services (left-out one dimmed), no "+N" fold', async () => {
  const { streamsFacts } = await model();
  const real = JSON.parse(require('node:fs').readFileSync(path.join(__dirname, '_numbers17-real-shape.json'), 'utf8'));
  const rel = { id: 'sep', title: 'September', meta: 'Single · 2025', ...real };
  assert.equal(streamsFacts(rel).platforms.length, 6);
  await withStore({ sa_catalog_releases_view: 'grid', sa_catalog_platform_filter: 'all' }, async () => {
    const html = await renderGrid(rel);
    const card = cards(html)[0];
    assert.doesNotMatch(card, /class="sv-more"/);
    assert.match(card, /sv-logo sv-logo--dim/, 'SoundCloud is a dimmed logo');
    // YouTube Music's +4 in this older shape is taken back out (D14, Plan D Releases Task 1).
    assert.match(dec(card.match(/^<a[^>]*aria-label="([^"]*)"/)[1]), /across 4 of 6 services/);
    assert.match(attrs(card), /SoundCloud[^|]*not read recently/);
  });
});

test('totals panel: hero, one segment per gaining service, per-service through dates behind the ⓘ', async () => {
  await withStore({ sa_catalog_releases_view: 'cards', sa_catalog_platform_filter: 'all' }, async () => {
    const html = await renderGrid(leftOutRelease(), { catalogViewMode: 'cards' });
    const start = html.indexOf('class="gx-tot gx-tot--vf');
    assert.ok(start > 0, 'the totals panel renders');
    const panel = html.slice(start, html.indexOf('</section>', start));
    assert.match(panel, /pp-num__v">730<\/span><\/button>(?:<\/span>)?<span class="gx-tot-u"> streams gained<\/span>/);
    assert.equal((panel.match(/class="sv-bar-seg"/g) || []).length, 2, 'a segment per gaining service');
    assert.match(panel, /data-svc="spotify"/);
    assert.match(panel, /data-svc="applemusic"/);
    assert.ok(!/gx-bd/.test(panel), 'the per-service text list is gone');
    // 1.9 Plan D Releases Task 4: the hero's words are drawn, not in a tip:
    // one fact line (never "added up"), then each service's own gain line;
    // each service's through date is on the total's line.
    const seen = panel.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
    assert.doesNotMatch(popsOf(panel) + seen, /added up/);
    assert.match(seen, /2 of 3 services · each over its own (\d+ to )?\d+ days/, 'each service over its own window');
    assert.match(seen, /Spotify: \+640 \(/, 'Spotify: its gain');
    assert.match(seen + attrs(panel), /Spotify: [\d,]+ in total, through Sep 2\d/, 'Spotify: its through date');
    assert.match(seen, /Apple Music: \+90 \([^)]*9 days/);
    assert.match(seen, /Pandora: no gain yet, not read recently/);
    // Second idea: one quiet total, with the coverage row (Pandora is left out → dimmed logo, 2/3).
    assert.match(panel, /streams in total<\/span>/);
    assert.match(panel, /class="sv-cov"/);
    // Pandora has a total but was not read recently: it stays counted (3/3), drawn as a dimmed, ringed logo.
    assert.match(panel, /sv-cov-n n" aria-hidden="true">3\/3</);
    assert.match(panel, /sv-logo sv-logo--dim sv-logo--stale/);
    assert.match(attrs(panel), /Pandora: 200 in total[^|;]*not read recently/);
  });
});

test('totals panel: scoped (single service) mode keeps working: hero, pressed token, "All services", no bar', async () => {
  await withStore({ sa_catalog_releases_view: 'cards', sa_catalog_platform_filter: 'spotify' }, async () => {
    const { setCatalogPlatformFilter } = await import(url('screens/music/catalog/adapter.js'));
    setCatalogPlatformFilter('spotify');
    const html = await renderGrid(leftOutRelease(), { catalogViewMode: 'cards' });
    const start = html.indexOf('class="gx-tot gx-tot--vf');
    assert.ok(start > 0);
    const panel = html.slice(start, html.indexOf('</section>', start));
    // Task 4: the pressed token names the scope; "All services" goes back.
    assert.match(panel, /data-value="spotify" aria-pressed="true"/);
    assert.match(panel, /data-action="catalog-platform-filter" data-value="all"/);
    assert.match(panel, /<span class="gx-tot-u"> streams gained on Spotify<\/span>/);
    assert.ok(!/class="sv-bar"/.test(panel), 'one service needs no stacked bar');
    assert.match(panel.replace(/<[^>]+>/g, ' '), /Spotify: \+640/);
    setCatalogPlatformFilter('all');
  });
});
