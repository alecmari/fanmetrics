'use strict';

// tests/visual17-rail.test.js — VISUAL-FIRST-17 unit vf-rail: the Releases
// side rail draws its per-service breakdown as ONE slim stacked bar (logo +
// number legend) under each row. The rows are <button>s, so there is no nested
// interactive control; the sentences ride in the row's title and aria-label.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { streams } = require('./_numbers17-streams.cjs');

const url = (rel) => 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel);
const decode = (s) => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

async function build(per, opts, sort = 'week') {
  const { renderMusicRail } = await import(url('screens/music/rail.js'));
  const { streamsFacts } = await import(url('screens/music/catalog/report-model.js'));
  const r = { id: 'R', title: 'Paper Lanterns', line2: 'Single · 2024', ...streams(per, opts) };
  const row = { ...r, streams: streamsFacts(r) };
  return renderMusicRail({ all: [row], reportState: 'ok', platforms: [] }, { discographySort: sort, mediaCache: {} });
}

const SIX = {
  spotify: { lifetime: 200000, gain: 1064, span: 7 },
  applemusic: { lifetime: 40000, gain: 345, span: 14 },
  amazon: { lifetime: 9000, gain: 120, span: 7 },
  pandora: { lifetime: 8000, gain: 60, span: 7 },
  youtubemusic: { lifetime: 5000, gain: 40, span: 7 },
  deezer: { lifetime: 4000, gain: null },
};

test('rail row: a stacked service bar replaces the chip sentence, one segment per gaining service', async () => {
  const html = await build(SIX, { coverageOf: 6 });
  assert.match(html, /<span class="mrl-bar"><span class="sv-bar">/);
  // YouTube Music's +40 here is a rounded service: never in the gain (D14, Plan D Releases Task 1).
  assert.equal((html.match(/class="sv-bar-seg"/g) || []).length, 4, 'four services gained');
  assert.match(html, /style="--sv-w:[\d.]+%;--sv-c:var\(--svc-spotify/);
  assert.doesNotMatch(html, /gx-chips|gx-sub|mrl-cap/);
});

test('rail row: nothing interactive nests inside the row button (no ⓘ, no inner button/link)', async () => {
  const html = await build(SIX, { coverageOf: 6 });
  const row = html.match(/<button type="button" class="mrl-row[\s\S]*?<\/button>/)[0];
  const inner = row.slice(row.indexOf('>') + 1, row.lastIndexOf('</button>'));
  assert.doesNotMatch(inner, /<button|<a\s|<input|<select|fk-tip|data-pop/);
  assert.equal((html.match(/class="mrl-row[ "]/g) || []).length, 1);
});

test('rail row: the visible coverage / span / rate sub-line is gone but the aria-label keeps every honesty phrase', async () => {
  const html = await build(SIX, { coverageOf: 6 });
  const visible = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  assert.doesNotMatch(visible, /across \d+ (of \d+ )?services/, 'no visible "across N services" clause');
  assert.doesNotMatch(visible, /per 7 days|over \d+–\d+ days/);
  const aria = decode(html.match(/<button type="button" class="mrl-row[^>]*aria-label="([^"]*)"/)[1]);
  assert.match(aria, /by service: Spotify \+1,064 over 7 days/);
  assert.match(aria, /Apple Music \+345 over 14 days/);
  // YouTube Music's +40 here is a rounded service: never in the gain (D14, Plan D Releases Task 1).
  assert.match(aria, /across 4 of 6 services/);
  assert.match(aria, /Deezer/, 'the left-out service is named with its reason');
  assert.match(aria, /YouTube Music rounded counts/);
  const title = decode(html.match(/<button type="button" class="mrl-row[^>]*\stitle="([^"]*)"/)[1]);
  assert.match(title, /across 4 of 6 services/);
  assert.match(title, /Deezer/);
});

test('rail row: a left-out service keeps a dimmed logo in the legend, never folded into "+N"', async () => {
  const html = await build(SIX, { coverageOf: 6 });
  assert.match(html, /sv-logo sv-logo--dim/);
  assert.doesNotMatch(html, /class="sv-more"|sv-chip/);
});

test('rail row: with every service counted the bar still draws all six, logos only (no fold)', async () => {
  const html = await build({
    spotify: { lifetime: 9, gain: 500 }, applemusic: { lifetime: 9, gain: 400 }, amazon: { lifetime: 9, gain: 300 },
    pandora: { lifetime: 9, gain: 200 }, deezer: { lifetime: 9, gain: 100 }, tidal: { lifetime: 9, gain: 50 },
  }, { coverageOf: 6 });
  assert.doesNotMatch(html, /sv-more|sv-legend/);
  assert.equal((html.match(/class="sv-bar-seg"/g) || []).length, 6, 'the bar still draws all six');
  assert.match(decode(html), /Tidal/, 'names ride in titles');
});

test('rail row: the hero keeps its figure and ≈; the Spotify 7-day cross-check stays on the hero title and aria', async () => {
  const html = await build({
    spotify: { lifetime: 1000, gain: 70, span: 7, own7d: 66 }, applemusic: { lifetime: 500, gain: 45, span: 9 },
  }, { coverageOf: 2 });
  assert.match(html, /<span class="mrl-fig n"[^>]*>\+115<\/span>/);
  assert.match(html, /title="Spotify’s own 7-day figure: 66[^"]*cross-check only/);
  assert.match(decode(html), /aria-label="[^"]*Spotify’s own 7-day figure: 66/);
});

test('rail row: the total sort leads with the total and still carries the bar; the gain moves to the meta', async () => {
  const html = await build(SIX, { coverageOf: 6 }, 'total');
  assert.match(html, /<span class="mrl-fig n">[^<]+<\/span>/);
  assert.match(html, /class="mrl-all n">[^<]*gained/);
  assert.match(html, /class="mrl-bar"/);
});

test('rail row: a release with no gain draws no bar', async () => {
  const html = await build({ spotify: { lifetime: 1000, gain: null } }, { coverageOf: 1 });
  assert.doesNotMatch(html, /mrl-bar|sv-bar/);
});

test('rail css: the bar has its own partial and uses tokens only', () => {
  const fs = require('node:fs');
  const css = fs.readFileSync(path.join(__dirname, '..', 'renderer/social/styles/24-vf-rail.css'), 'utf8');
  assert.match(css, /\.mrl-bar/);
  assert.doesNotMatch(css, /#[0-9a-fA-F]{3,8}\b|rgba?\(/);
  assert.ok(!/font-size:\s*(?:[0-9]|1[01])(?:\.\d+)?px/.test(css), 'no text under 12px');
});
