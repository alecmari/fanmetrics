'use strict';

// tests/visual17-catalog-list.test.js — VISUAL-FIRST-17 for the Releases List
// mode (screens/music/catalog-compact.js) and the catalog cards
// (screens/music/catalog-cards.js): logos and a stacked bar instead of per-row
// service text, with every honesty fact (≈, the left-out service and why,
// "N of M services", the cross-check) still rendered in aria-label / title /
// data-pop.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { streams } = require('./_numbers17-streams.cjs');

const url = (rel) => 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel);
const dec = (s) => s.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');
const plain = (h) => h.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

const noprior = () => ({ id: 'np', title: 'No Prior', ...streams({ spotify: { lifetime: 800, gain: 70, span: 7 }, applemusic: { lifetime: 500, gain: 45, span: 9 }, pandora: { lifetime: 200, gain: null } }, { coverageOf: 3 }) });
const one = () => ({ id: 'one', title: 'Solo', ...streams({ spotify: { lifetime: 900, gain: 30, span: 7 } }, { coverageOf: 1 }) });
const report = { ok: true, endDay: '2026-09-20', baseDay: null, rows: [] };

// 1.9 Plan D Task 7: List is the sortable kit table. A row draws no
// per-service text line and no bar; its honesty facts are visible words under
// the gain (the window, "across 2 of 3 services"), the cross-check is named in
// the Spotify 7-day column's number-menu label, and the per-service breakdown
// (with the left-out service and why) is Peek's table (Space on the row).
test('list row: no per-service text line; the window and the part count are visible words', async () => {
  const { renderCatalogCompact } = await import(url('screens/music/catalog-compact.js'));
  const html = renderCatalogCompact([noprior()], 'week', {}, {}, report);
  assert.match(html, /<tr class="kit-table__row" data-row="np"/);
  assert.match(html, />\+115<\/span><span class="mus-lt-why">over 7–9 days · across 2 of 3 services<\/span>/);
  assert.ok(!/mus-cbd|Spotify \+70 ·|sv-bar-seg/.test(html), 'no text breakdown line, no bar');
  assert.ok(!/fk-tip|infotip/.test(html), 'no ⓘ inside the table');
});

test('list row: the left-out service and its reason are in Peek; the cross-check is labelled', async () => {
  const { renderCatalogCompact } = await import(url('screens/music/catalog-compact.js'));
  const html = renderCatalogCompact([noprior()], 'week', {}, {}, { ...report, rows: [{ id: 'np', week: { n: 12, day: '2026-09-20' }, usual: { ok: false } }] });
  assert.match(dec(html), /data-num-label="No Prior: Spotify’s own 7-day figure, to Sep 20, a cross-check only"[^>]*>12</);
  const { releasePeekFill } = await import(url('screens/music/peek.js'));
  const peek = releasePeekFill({ id: 'np', ctx: { discography: { releases: [noprior()] } } });
  const pandora = /<tr class="kit-table__row" data-row="pandora"[\s\S]*?<\/tr>/.exec(peek.html)[0];
  assert.match(pandora, /class="kit-gap"/);
  assert.match(plain(pandora), /Pandora[^<]*no earlier reading/);
  assert.match(peek.html, /data-row="spotify"[\s\S]*?>\+70</);
});

test('list row: a single-service row draws logos but no one-colour bar; scoped rows draw none', async () => {
  const { renderCatalogCompact } = await import(url('screens/music/catalog-compact.js'));
  const html = renderCatalogCompact([one()], 'week', {}, {}, report);
  assert.ok(!/sv-bar-seg/.test(html));
  assert.match(html, />\+30<\/span><span class="mus-lt-why">this week<\/span>/, 'a full count stays quiet');
});

test('card: hero gain, quiet total, bar + logo legend; words live in title and aria', async () => {
  const { renderCatalogCards } = await import(url('screens/music/catalog-cards.js'));
  const r = { ...noprior(), total: '1,500', totalNum: 1500, weekAbs: 115, spark: [1, 2, 3], sources: ['spotify'], latestSources: {}, platformShares: [], meta: 'Single · 2026', artworkUrl: null };
  const html = renderCatalogCards([r], 'week', {}, [], {});
  assert.match(html, /class="mc-card-delta vfc-gain"/);
  assert.match(html, /\+115<\/span><span class="vfc-unit">gained</);
  assert.match(html, /class="mc-card-total vfc-total"[^>]*>[\d,]+<span class="gx-total-k"> total</);
  assert.equal((html.match(/class="sv-bar-seg"/g) || []).length, 2);
  assert.ok(!/gx-chip|gx-sub|gx-chips/.test(html), 'no chip row, no coverage sentence');
  assert.ok(!/fk-tip/.test(html), 'no ⓘ inside the link card');
  const aria = dec(html.match(/<a class="mc-card"[^>]*aria-label="([^"]*)"/)[1]);
  assert.match(aria, /across 2 of 3 services/);
  assert.match(aria, /by service: Spotify \+70 over 7 days, Apple Music \+45 over 9 days, Pandora/);
  assert.match(aria, /in total/);
  const gtitle = dec(html.match(/class="mc-card-delta vfc-gain" title="([^"]*)"/)[1]);
  assert.match(gtitle, /across 2 of 3 services/);
});

test('card: a release with no gain prints a dash and the short reason, no bar', async () => {
  const { renderCatalogCards } = await import(url('screens/music/catalog-cards.js'));
  const r = { id: 'ng', title: 'No Gain', ...streams({ spotify: { lifetime: 800, gain: null } }, { coverageOf: 1 }), total: '800', totalNum: 800, weekAbs: null, spark: [1, 2, 3], sources: ['spotify'], latestSources: {}, platformShares: [], meta: 'x', artworkUrl: null };
  const html = renderCatalogCards([r], 'week', {}, [], {});
  assert.match(html, /vfc-gain"[^>]*><span class="delta-muted">—<\/span>/);
  assert.match(html, /class="vfc-why"/);
  assert.ok(!/sv-bar-seg/.test(plain(html)) && !/class="sv-bar-seg"/.test(html));
});

test('css partial exists with tokens only and a 12px floor', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'renderer/social/styles/24-vf-catlist.css'), 'utf8');
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(css.replace(/\/\*[\s\S]*?\*\//g, '')));
  assert.ok(!/font-size:\s*(?:[0-9]|1[01])px/.test(css));
});
