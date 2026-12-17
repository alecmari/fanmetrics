'use strict';

// opt-w2a1-u29-fixround.test.js — optimize-16 w2a1, unit 2.9 (Connections),
// the verifier's fix round (2026-09-25). Pins:
//   · §5.8 ≥2200 layout: "q cov" / "q side" with the side cards directly under
//     the map; Run history is NOT inside the map plate (it made the plate
//     ~1,850px tall and pushed the side cards below the fold); no undeclared
//     third column;
//   · Run history is its own plate on the map's week geometry (same week
//     container, same data-back columns, same labels);
//   · the legend names only states in view (entries hide with their week);
//   · no hand-built percent strings in the Connections files (sweep ratchet);
//   · queue items print the gesture first, with no glyph before it.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const url = (rel) => 'file://' + path.join(ROOT, 'renderer', 'social', rel);
const FX = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'opt-w2a1-u29-collection.json'), 'utf8'));
const CSS = fs.readFileSync(path.join(ROOT, 'renderer', 'social', 'styles', '20-connections.css'), 'utf8');
const MAX = 'a622d8bb-ad69-45db-a80e-7bb7b7547ce7';
const CHANNELS = ['status', 'queue', 'coverage', 'ledger', 'schedule'];

globalThis.window = globalThis.window || {};

let A; let V;
test.before(async () => {
  A = await import(url('adapters/collection-adapter.js'));
  V = await import(url('screens/connections/cx-view.js'));
});

function win() {
  const collection = {};
  for (const n of CHANNELS) collection[n] = async () => JSON.parse(JSON.stringify(FX[n]));
  return { api: { collection } };
}
const load = () => A.loadCollectionVM({ win: win() });
const ctxFor = (extra = {}) => ({ activeArtistId: MAX, collectRole: 'writer', connSeg: 'all', connHistSeg: 'all', ...extra });
const plate = (html, cls) => {
  const i = html.indexOf('<section class="cx-plate ' + cls + '"');
  if (i < 0) return null;
  const j = html.indexOf('<section class="cx-plate ', i + 10);
  return html.slice(i, j < 0 ? undefined : j);
};

// ── layout ──────────────────────────────────────────────────────────────────



test('Run history is its own plate, never inside the map plate', async () => {
  const vm = await load();
  // 2026-09-27 owner-approved Connections redesign: the map and run history sit behind the
  // "Coverage by week" pane (ctx.connPane), the Sources plate became the tile map.
  const html = V.renderConnections16(vm, ctxFor({ connPane: 'coverage' }));
  const cov = plate(html, 'cx-cov');
  assert.ok(cov, 'the map plate');
  assert.doesNotMatch(cov, /cx-hist|Run history/, 'no run history inside the map plate');
  const hist = plate(html, 'cx-hist');
  assert.ok(hist, 'the run-history plate');
  assert.match(hist, /<h2 class="cx-ph__t" id="cx-h-h">Run history<\/h2>/);
  const at = (x) => html.indexOf(x);
  assert.ok(at('cx-plate cx-cov') < at('cx-plate cx-hist'), 'map, then run history');
  const main = V.renderConnections16(vm, ctxFor());
  assert.doesNotMatch(main, /role="grid"/, 'the main page draws no map');
  assert.match(main, /data-action="cx:pane" data-pane="coverage"/, 'Coverage by week door');
  assert.match(main, /data-action="cx:pane" data-pane="history"/, 'Run history door');
});

// ── the queue item ──────────────────────────────────────────────────────────

// 2026-09-27 owner-approved redesign: a queue item is one compact row — the
// service logo and name first, the reason chip after it; the full gesture,
// reason, where and Unlocks sentence sits behind the row's ⓘ.
test('queue items: the service first, the reason chip after it; the gesture and Unlocks behind ⓘ', async () => {
  const vm = await load();
  const html = V.renderConnections16(vm, ctxFor());
  const heads = html.match(/<p class="cx-item__g">[\s\S]*?<\/p>/g) || [];
  assert.equal(heads.length, FX.queue.items.length);
  heads.forEach((h, i) => {
    const it = FX.queue.items[i];
    assert.match(h, /^<p class="cx-item__g"><span class="fk-logo">/, 'the service logo leads');
    assert.ok(h.indexOf('<b>' + it.service + '</b>') < (h.indexOf('cx-chip') < 0 ? Infinity : h.indexOf('cx-chip')), 'the service, then the chip');
    assert.ok(h.includes('data-pop="fk:' + it.gesture.replace(/'/g, '&#39;')), 'the gesture is behind the ⓘ');
  });
});

test('the loading skeleton draws the page at its final places', () => {
  // 2026-09-27: Platforms, then the right column (This week, runs, sign-ins).
  const html = V.renderConnections16(null, ctxFor());
  const grid = html.slice(html.indexOf('class="cx-grid2"'));
  assert.ok(grid.indexOf('cx-platforms') >= 0 && grid.indexOf('class="cx-side"') > grid.indexOf('cx-platforms'));
});
