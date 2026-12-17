'use strict';

// tests/visual17-vf-catalog-r1.test.js (round 1 critic fixes; helpers copied from visual17-catalog) — VISUAL-FIRST-17 on Releases (unit vf-catalog).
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


test('grid card: a left-out service is a visibly dimmed logo (no fold into +N), cross-check wording kept in aria', async () => {
  await withStore({ sa_catalog_releases_view: 'grid', sa_catalog_platform_filter: 'all' }, async () => {
    const html = await renderGrid(leftOutRelease());
    const card = cards(html)[0];
    assert.ok(card, 'a card renders');
    assert.match(card, /sv-logo sv-logo--dim/, 'the left-out service is a dimmed logo');
    assert.doesNotMatch(card, /class="sv-more"/, 'no "+N" fold that reads like a gain');
    assert.match(attrs(card), /Pandora/);
  });
});

test('totals panel: the gain tip starts every sentence with a capital; behind rings live on the coverage row only', async () => {
  await withStore({ sa_catalog_releases_view: 'grid', sa_catalog_platform_filter: 'all' }, async () => {
    const html = await renderGrid(leftOutRelease());
    const pops = popsOf(html);
    assert.doesNotMatch(pops, /\. [a-z]/, 'no sentence starts lowercase after a full stop');
    const bar = (html.match(/<span class="sv-bar[\s\S]*?<\/span><\/span><\/span>\s*<\/span>/) || [''])[0];
    assert.doesNotMatch(bar, /sv-logo--behind/);
  });
});
