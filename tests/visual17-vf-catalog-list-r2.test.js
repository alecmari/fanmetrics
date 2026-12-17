// VISUAL-FIRST-17 round 2: List rows key each logo to its bar segment colour,
// the shared window is said once, and the card draws one logo row.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

test('list: logos carry a tick in their segment colour; a left-out one is dashed, dimmed, counted n/m', () => {
  const s = src('renderer/social/screens/music/catalog-compact.js');
  assert.match(s, /function _keyedLogos/);
  assert.match(s, /mus-cvk--none/);
  assert.match(s, /Services counted: \$\{counted\} of \$\{chips\.length\}/);
  const css = src('renderer/social/styles/24-vf-catlist.css');
  assert.match(css, /\.mus-cvf \.mus-cvk \{[^}]*border-bottom: 2px solid var\(--sv-c/);
  assert.match(css, /\.mus-cvf \.sv-logo--dim \{[^}]*opacity: 0\.6[^}]*outline: 1px dashed/);
});

test('list: a window most rows share is said once, in the column ⓘ', () => {
  const s = src('renderer/social/screens/music/catalog-compact.js');
  assert.match(s, /_shared\b/);
  assert.match(s, /a row that differs says so/);
});

test('card: no second logo row (coverageRow gone), bar only with 2+ gaining services', () => {
  const s = src('renderer/social/screens/music/catalog-cards.js');
  assert.ok(!/coverageRow/.test(s));
  assert.match(s, /barSegments\(chips\)\.length > 1/);
  assert.match(s, /maxLegend: 0/);
});

// r2 round 2: the shared window is computed over the rows actually drawn, per class.
const { streams } = createRequire(import.meta.url)('./_numbers17-streams.cjs');
function mk(id, svc) { return { id, title: id, ...streams(svc, { coverageOf: Object.keys(svc).length }) }; }
const multi = (id) => mk(id, { spotify: { lifetime: 1000, gain: 70, span: 7 }, applemusic: { lifetime: 500, gain: 45, span: 15 } });
const solo = (id) => mk(id, { applemusic: { lifetime: 500, gain: 45, span: 15 } });
const rpt = { ok: true, endDay: null, rows: [] };
const compactUrl = pathToFileURL(path.join(ROOT, 'renderer/social/screens/music/catalog-compact.js')).href;

// 1.9 Plan D Task 7: the kit table has no column ⓘ, so each row says its own
// window in visible words under its gain; nothing calls a share of rows "most".
test('list: each row says its own window; no class sentence, no "most rows"', async () => {
  const { renderCatalogCompact } = await import(compactUrl);
  const L = [];
  for (let i = 0; i < 4; i++) L.push(multi(`m${i}`));
  L.push(mk('odd', { spotify: { lifetime: 900, gain: 30, span: 7 }, applemusic: { lifetime: 400, gain: 20, span: 9 } }));
  for (let i = 0; i < 4; i++) L.push(solo(`a${i}`));
  const html = renderCatalogCompact(L, 'week', {}, {}, rpt);
  const why = (id) => new RegExp(`data-row="${id}"[\\s\\S]*?<span class="mus-lt-why">([^<]*)<`).exec(html)[1];
  assert.equal(why('m0'), 'over 7–15 days');
  assert.equal(why('odd'), 'over 7–9 days');
  assert.equal(why('a0'), 'over 15 days');
  assert.ok(!/most rows|usual window:/.test(html));
});

test('list: counted-but-no-gain logo is plain; a left-out one is dimmed; a lone logo carries no tick', async () => {
  const { renderCatalogCompact } = await import(compactUrl);
  // 1.9 Plan D Task 7: the keyed logos now draw in select mode (picking songs to group).
  const html = renderCatalogCompact([solo('only')], 'week', {}, { discographySelect: { active: true, picked: {} } }, rpt);
  assert.match(html, /mus-cvk mus-cvk--none" style="--sv-c:transparent"/);
  assert.ok(!/mus-cvk"/.test(html.replace(/mus-cvk mus-cvk--none/g, '')));
});
