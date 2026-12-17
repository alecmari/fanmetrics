'use strict';

// optimize-16 · Unit "Layout F" (2026-09-24). Regression pins for two measured
// layout failures:
//   1. Today widgets at Small (1x1) / Medium (2x1): the 1x1 head wrapped a lone
//      ⓘ onto its own line (cutting Streams / Risers / Tasks / Milestones), the
//      Movement row dropped Likes below the 2x1 clip at a 1280 window, the
//      Signals "N older" count sat under the clip, and a doubly-uncaptured
//      Head-to-head cut Side B's reason. Truncation is honest: ellipsis + title.
//   2. Music › Catalog release view at 1440 with the Journal pane open: the
//      detail column computed to 0px. The chassis now budgets panes by its OWN
//      width (container query), and the facts pane stacks under the detail.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const url = (rel) => 'file://' + path.resolve(ROOT, 'renderer', 'social', rel);
const css = (f) => fs.readFileSync(path.resolve(ROOT, 'renderer', 'social', 'styles', f), 'utf8');
const src = (rel) => fs.readFileSync(path.resolve(ROOT, 'renderer', 'social', rel), 'utf8');

test('1x1 widget head stays one row (no lone ⓘ line)', () => {
  const t = css('20-today.css');
  assert.match(t, /\.wcard\[data-size="1x1"\] \.whead \{ flex-wrap: nowrap; \}/);
  assert.match(t, /\.wcard\[data-size="1x1"\] \.whead \.wsrc \{ display: none; \}/);
});

test('milestones 1x1 is clamped to three lines and carries the full sentence as a title', async () => {
  assert.match(css('22-today-w1.css'), /\.wcard\[data-size="1x1"\] \.m\.mc \.ttl \{[^}]*-webkit-line-clamp: 3;/);
  const { milestoneRowHTML } = await import(url('screens/today/widgets/milestones.js'));
  const ttl = '“Amber Signal” crossed 1,000 streams <b>& more</b>';
  const small = milestoneRowHTML({ ttl, stampLabel: 'crossed Aug 12' }, '1x1');
  assert.match(small, /^<div class="m mc" title="[^"<>]*">/, 'title on the row wrapper, escaped');
  assert.ok(small.includes('title="“Amber Signal” crossed 1,000 streams &lt;b&gt;&amp; more&lt;/b&gt;"'));
  // The 2x1 row is byte-identical to before: no title, stamp shown.
  const wide = milestoneRowHTML({ ttl: 'x', stampLabel: 'crossed Aug 12' }, '2x1');
  assert.ok(wide.startsWith('<div class="m mc"><span class="dia">'));
});

test('music chassis budgets panes by its own width, gated above the 1100px contract', () => {
  const m = css('20-music.css');
  assert.match(m, /\.page\.mus-chassis \{ container: mus-chassis \/ inline-size; \}/);
  const gate = m.indexOf('@media (min-width: 1101px) {\n  @container mus-chassis (max-width: 1251px)');
  assert.ok(gate > 0, 'container tiers live inside the >1100px viewport gate');
  // After the 1600px widening rule and the 1240/1100 viewport rules (source order wins).
  assert.ok(gate > m.indexOf('@media (min-width: 1600px)'));
  assert.ok(gate > m.indexOf('@media (max-width: 1100px)'));
  const tiers = m.slice(gate, m.indexOf('/* B069-REFLOW'));
  assert.match(tiers, /@container mus-chassis \(max-width: 1111px\)[\s\S]*\.mus-page--3 > :nth-child\(3\) \{ grid-column: 2; grid-row: 2; \}/,
    'facts pane stacks under the detail');
  assert.match(tiers, /@container mus-chassis \(max-width: 715px\)[\s\S]*grid-auto-rows: max-content;/);
  assert.ok(!/transition|animation/.test(tiers), 'no pane animates its width');
});

// 2026-09-25 optimize-16 w2a1 (u24): rail titles WRAP now and never ellipsis
// (DESIGN-1.6 §5.4 "Titles never truncate at the minimum width"), so there is
// no title attribute to carry the clipped text; the row's accessible name
// carries the title, escaped.
test('music rail titles wrap (never truncate) and stay escaped', async () => {
  const { renderMusicRail } = await import(url('screens/music/rail.js'));
  const html = renderMusicRail({
    all: [{ id: 'r1', title: 'Stand up! <Side>', line2: 'Single · 2018', week: { n: 24, partial: null, day: '2026-09-20' },
      allTime: 9631, upcoming: null, reason: null, isGroup: false, releaseDay: '2018-08-07', artworkUrl: null }],
    endDay: '2026-09-20', counts: { releases: 1, live: 1, empty: 0 },
  }, { mediaCache: {}, discography: { releases: [{ id: 'r1', ...require('./_numbers17-streams.cjs').streams({ spotify: { lifetime: 9631, gain: 24, span: 7 } }, { coverageOf: 1 }) }] } });
  assert.match(html, /<span class="mrl-t"[^>]*>Stand up! &lt;Side&gt;<\/span>/);
  // numbers-17: the accessible name leads with the combined streams gained.
  assert.match(html, /aria-label="Stand up! &lt;Side&gt;, \+24 streams/);
  assert.ok(!html.includes('<Side>'));
  const m = css('20-music.css');
  const t = m.slice(m.indexOf('.mrl-t {'), m.indexOf('}', m.indexOf('.mrl-t {')));
  assert.ok(!/text-overflow:\s*ellipsis|white-space:\s*nowrap/.test(t), 'the rail title never truncates');
});
