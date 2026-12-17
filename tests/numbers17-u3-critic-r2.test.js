'use strict';

// numbers-17 U3 revision 2: critic repros. A stored service filter is visible
// and removable in every view, every printed figure shares one scope, partial
// service rows say so, rail partial marks are visible, Spotify-only figures
// name Spotify.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { streams } = require('./_numbers17-streams.cjs');

const url = (rel) => 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel);
const strip = (h) => h.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const attrs = (h) => Array.from(h.matchAll(/(?:data-pop|aria-label|title)="([^"]*)"/g)).map((m) => m[1].replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')).join(' | ');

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

const nine = () => ({ id: 'nine', title: 'Nine Day', ...streams({ spotify: { lifetime: 1000, gain: 70, span: 7 }, applemusic: { lifetime: 500, gain: 45, span: 9 } }, { coverageOf: 2 }) });

test('List view with a stored filter: control visible, chip names the service, one scope everywhere', async () => {
  // Fresh module graph so the adapter's memoised filter reads this store.
  await withStore({ sa_catalog_releases_view: 'list', sa_catalog_platform_filter: 'applemusic' }, async () => {
    const { buildCatalogReport } = await import(url('screens/music/catalog/report-model.js'));
    const { renderDiscographyView } = await import(url('screens/music/catalog/view.js'));
    const { setCatalogPlatformFilter } = await import(url('screens/music/catalog/adapter.js'));
    setCatalogPlatformFilter('applemusic');
    const rel = nine();
    const report = buildCatalogReport({ releases: [rel], readings: [], today: '2026-10-12' });
    const html = renderDiscographyView({ releases: [rel], report, reportState: 'ok', serviceDates: [] }, { catalogViewMode: 'compact', mediaCache: {} });
    assert.match(html, /data-action="catalog-platform-filter"/, 'control present in list view');
    // 1.9 Plan D Releases Task 4: the pressed hero token names the scope (the
    // "Showing … only" chip is gone); "All services" is the way back.
    assert.match(html, /data-value="applemusic" aria-pressed="true"/);
    assert.match(html, /data-action="catalog-platform-filter" data-value="all"/, 'removable');
    const text = strip(html);
    assert.doesNotMatch(text, /\+\s*115/, 'no combined figure leaks into a scoped page');
    assert.match(text, /\+\s*45/);
    assert.match(text, /Apple Music gained/);
    assert.match(text, /streams gained on Apple Music/);
  });
});

test('List note: no Spotify date fragment when there is no end day', async () => {
  const { renderCatalogCompact } = await import(url('screens/music/catalog-compact.js'));
  const html = renderCatalogCompact([nine()], 'week', {}, {}, { ok: true, endDay: null, rows: [] });
  assert.doesNotMatch(html, /\(to —\)/);
  // 1.9 Plan D Task 7: List is the kit table; the cross-check is its own
  // labelled column (a gap with no figure), named in each figure's menu label.
  assert.match(html, /<span class="kit-table__lbl">Spotify 7-day<\/span>/);
  assert.doesNotMatch(html, /\bto —|to null/);
});

test('catalog breakdown: a service that gained on only some releases says "on N of M releases", with a per-7-day rate off-window', async () => {
  const { renderDiscographyView } = await import(url('screens/music/catalog/view.js'));
  const { buildCatalogReport } = await import(url('screens/music/catalog/report-model.js'));
  const { setCatalogPlatformFilter } = await import(url('screens/music/catalog/adapter.js'));
  await withStore({ sa_catalog_releases_view: 'grid', sa_catalog_platform_filter: 'all' }, async () => {
    setCatalogPlatformFilter('all');
    const a = { id: 'a', title: 'A', ...streams({ spotify: { lifetime: 1000, gain: 70, span: 7 }, applemusic: { lifetime: 500, gain: 90, span: 9 } }, { coverageOf: 2 }) };
    const b = { id: 'b', title: 'B', ...streams({ spotify: { lifetime: 800, gain: 30, span: 7 } }, { coverageOf: 2 }) };
    const report = buildCatalogReport({ releases: [a, b], readings: [], today: '2026-10-12' });
    const html = renderDiscographyView({ releases: [a, b], report, reportState: 'ok', serviceDates: [] }, { catalogViewMode: 'cards', mediaCache: {} });
    // VISUAL-FIRST-17: the per-service sentence is behind the totals ⓘ (and the bar's accessible name).
    const row = (attrs(html).match(/Apple Music: [^;|]*/) || [''])[0];
    assert.match(row, /on 1 of 2 releases/);
    assert.match(row, /≈70 per 7 days/);
    assert.match(html, /<span class="sv-bar-seg" data-svc="applemusic"/, 'Apple Music is a drawn segment');
  });
});

test('rail: partial lifetime marks are visible text and in the aria-label', async () => {
  const { renderMusicRail } = await import(url('screens/music/rail.js'));
  const { streamsFacts } = await import(url('screens/music/catalog/report-model.js'));
  const r = { id: 'T', title: 'Trio', line2: 'Album', ...streams({ spotify: { lifetime: 3000, gain: 90, span: 7 } }, { coverageOf: 1, tracksTotal: 3, tracksWithReading: 2, gainMeasured: 2 }) };
  const row = { ...r, streams: streamsFacts(r) };
  const html = renderMusicRail({ all: [row], reportState: 'ok', platforms: [] }, { discographySort: 'week', mediaCache: {} });
  const all = (html.match(/<span class="mrl-all n"[^>]*>.*?<\/span><\/span>/) || [''])[0];
  assert.match(strip(all), /2 of 3 tracks/);
  assert.match(html, /aria-label="[^"]*2 of 3 tracks/);
});

test('moved-more-than-usual sentences name Spotify', async () => {
  const { _internals } = await import(url('screens/music/catalog/view.js'));
  const s = _internals._movedSentence({ direction: 'up', perWeek: 784, prev: { perWeek: 42, days: 7 }, own: null });
  const text = typeof s === 'string' ? s : JSON.stringify(s);
  assert.match(text, /Spotify: 42 → 784 a week/);
});
