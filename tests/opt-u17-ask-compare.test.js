'use strict';

// optimize-16 · U17 (2026-09-24) — COMPARE AS AN ACTION.
//
// From any ranked list (release growth rows, the outliers top list) the reader
// selects 2–5 items and "Compare" opens the existing Compare canvas prefilled.
// Compare's empty canvas offers ready-made comparisons ("Start from a
// suggestion") instead of an empty box — which is also where the retired
// cross-platform family lives on (its same-video matchups).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const esm = (...p) => import('file://' + path.resolve(ROOT, 'renderer', 'social', ...p));
const sel = () => esm('screens', 'explore', 'ask-select.js');

function growthRow(id, title, gained, lifetime, date = '2025-01-01') {
  return {
    // 2026-09-27 optimize-16 w2c: growth ranks per service (never a cross-service sum),
    // so a fixture row carries its one service lane as the read model's weekly.perPlatform does.
    services: [{ platform: 'spotify', abs: gained, current: lifetime, prior: lifetime - gained, from: '2026-06-21', to: '2026-09-21' }],
    id, title, type: 'single', date, lifetime, gained, youngGuard: false,
    anchorDate: null, spark: [], isGroup: false, artworkUrl: null, latestAt: '2026-09-21',
  };
}
const growthRaw = (rows) => ({ unread: false, byWindow: { 30: rows, 90: rows, 180: rows, 365: rows } });

test('toggleSel: one kind at a time, the budget holds, nothing mutates in place', async () => {
  const { toggleSel, emptySel, ASK_SEL_MAX } = await sel();
  let s = emptySel();
  const s0 = s;
  s = toggleSel(s, 'releases', 'a', 'Alpha');
  assert.deepEqual(s0, emptySel(), 'the old slice is untouched');
  s = toggleSel(s, 'releases', 'b', 'Beta');
  assert.deepEqual(s.ids, ['a', 'b']);
  s = toggleSel(s, 'releases', 'a');
  assert.deepEqual(s.ids, ['b'], 'selecting again removes');
  for (const id of ['c', 'd', 'e', 'f', 'g']) s = toggleSel(s, 'releases', id, id);
  assert.equal(s.ids.length, ASK_SEL_MAX, 'past the budget the selection is unchanged — never a silent swap');
  s = toggleSel(s, 'posts', 'p1', 'A post');
  assert.deepEqual(s, { kind: 'posts', ids: ['p1'], labels: { p1: 'A post' } }, 'a different kind starts over');
});

test('growth rows and the outliers top list carry escaped, working select toggles', async () => {
  await esm('screens', 'explore', 'index.js');
  const growth = await esm('screens', 'explore', 'families', 'growth.js');
  const raw = growthRaw([growthRow('a', 'Alpha', 500, 9000), growthRow('x', '<img src=x>', 90, 900)]);
  const html = growth.renderGrowthBody({ families: { growth: raw } }, {
    exploreParams: null, exploreAsk: { sel: { kind: 'releases', ids: ['a'], labels: { a: 'Alpha' } } },
  });
  assert.match(html, /data-action="x-ask-sel" data-kind="releases" data-id="a"[^>]*aria-pressed="true"/);
  assert.match(html, /data-id="x"[^>]*aria-pressed="false"/);
  assert.ok(!html.includes('<img src=x>'), 'a hostile title is escaped in the toggle too');

  const outliers = await esm('screens', 'explore', 'families', 'outliers.js');
  const post = (id, views) => ({ id, platformKey: 'tiktok', basePlatform: 'tiktok', handle: '@me', caption: 'clip ' + id, publishedAt: '2026-08-01', views, likes: 1 });
  const posts = [post('p1', 10), post('p2', 10), post('p3', 10), post('p4', 10), post('p5', 10), post('p6', 500), post('p7', 400)];
  const oh = outliers.renderOutliersBody({ families: { outliers: { unread: false, total: posts.length, capped: false, posts } } },
    { exploreParams: null, exploreAsk: null });
  assert.match(oh, /<ol class="xf-toplist"/);
  assert.match(oh, /data-action="x-ask-sel" data-kind="posts" data-id="p6"/);
});

test('"Compare" sends the selection to the Compare canvas, prefilled, and switches to it', async () => {
  const H = await esm('screens', 'explore', 'handlers.js');
  const ctx = {
    activeArtistId: null, exploreSeg: 'investigations', exploreFamily: 'growth',
    exploreAsk: { view: 'answer', family: 'growth' }, exploreCmp: null, _render() {},
  };
  H.askActions['x-ask-sel']({ dataset: { kind: 'releases', id: 'a', label: 'Alpha' }, getAttribute: () => null }, ctx, 'click');
  H.askActions['x-ask-compare'](null, ctx, 'click');
  assert.equal(ctx.exploreSeg, 'investigations', 'one item is not a comparison — nothing happens');
  H.askActions['x-ask-sel']({ dataset: { kind: 'releases', id: 'b', label: 'Beta' }, getAttribute: () => null }, ctx, 'click');
  H.askActions['x-ask-compare'](null, ctx, 'click');
  assert.equal(ctx.exploreSeg, 'compare');
  assert.equal(ctx.exploreCmp.mode, 'releases');
  assert.deepEqual(ctx.exploreCmp.subjects.releases, ['a', 'b']);
  assert.equal(ctx.exploreCmp.pickerOpen, false);
});

test('a disabled (over-budget) toggle is inert', async () => {
  const H = await esm('screens', 'explore', 'handlers.js');
  const ctx = { exploreFamily: 'growth', exploreAsk: { view: 'answer', family: 'growth' }, _render() {} };
  H.askActions['x-ask-sel']({ dataset: { kind: 'posts', id: 'p', label: 'x' }, getAttribute: (k) => (k === 'aria-disabled' ? 'true' : null) }, ctx, 'click');
  assert.equal(((ctx.exploreAsk.sel) || { ids: [] }).ids.length, 0);
});

test('Compare\'s empty canvas starts from suggestions, including the merged same-video matchups', async () => {
  const { compareStarters } = await esm('screens', 'explore', 'compare', 'starters.js');
  assert.deepEqual(compareStarters({ families: {} }), [], 'no read → no card');
  const growth = growthRaw([
    growthRow('a', 'Alpha', 500, 9000, '2024-01-01'), growthRow('b', 'Beta', 300, 900, '2026-01-01'),
    growthRow('c', 'Gamma', 100, 800, '2025-06-01'),
  ]);
  const crossplat = {
    unread: false,
    groups: [{
      key: 'g1', caption: 'Same clip', confidence: 'high',
      arms: [
        { id: 't1', platformKey: 'tiktok', basePlatform: 'tiktok', publishedAt: '2026-08-01', hasMetricPoint: true, metrics: { views: 900 } },
        { id: 'i1', platformKey: 'instagram', basePlatform: 'instagram', publishedAt: '2026-08-01', hasMetricPoint: true, metrics: { views: 300 } },
      ],
    }],
  };
  const cards = compareStarters({ families: { growth, crossplat } });
  const grow = cards.filter((c) => c.id === 'growers-90')[0];
  assert.deepEqual(grow.ids, ['a', 'b', 'c']);
  const newest = cards.filter((c) => c.id === 'newest')[0];
  assert.deepEqual(newest.ids, ['b', 'c', 'a'], 'newest by release date');
  const same = cards.filter((c) => c.id === 'same-video')[0];
  assert.equal(same.mode, 'posts');
  assert.deepEqual(same.ids, ['t1', 'i1']);
  for (const c of cards) assert.ok(c.ids.length >= 2, 'a one-subject "comparison" is never offered');

  await esm('screens', 'explore', 'index.js');
  const { renderExploreView } = await esm('screens', 'explore', 'view.js');
  const html = renderExploreView({ families: { growth, crossplat } }, { exploreSeg: 'compare', exploreCmp: null, exploreCompare: null });
  assert.match(html, /Start from a suggestion/);
  assert.match(html, /data-action="x-cmp-suggest" data-mode="posts"/);
});

test('Compare starters name the selected artist instead of a generic "Your"', async () => {
  const { compareStarters } = await esm('screens', 'explore', 'compare', 'starters.js');
  const growth = growthRaw([
    growthRow('a', 'Alpha', 500, 9000, '2024-01-01'), growthRow('b', 'Beta', 300, 900, '2026-01-01'),
    growthRow('c', 'Gamma', 100, 800, '2025-06-01'),
  ]);
  const named = compareStarters({ families: { growth } }, { artistName: 'Elias Thorne' });
  assert.equal(named.filter((c) => c.id === 'growers-90')[0].title, 'Elias Thorne’s top 3 growers over their latest 90 days');
  assert.equal(named.filter((c) => c.id === 'newest')[0].title, 'Elias Thorne’s 3 newest releases');
  const anon = compareStarters({ families: { growth } });
  assert.match(anon.filter((c) => c.id === 'growers-90')[0].title, /^Your top 3 growers/, 'no name to hand: the old wording, never "undefined"');
});

test('x-cmp-suggest fills mode + subjects in one step; malformed ids are ignored', async () => {
  const { compareActions } = await esm('screens', 'explore', 'compare', 'actions.js');
  const ctx = { activeArtistId: null, exploreCmp: null, _render() {} };
  compareActions['x-cmp-suggest']({ dataset: { mode: 'releases', ids: JSON.stringify(['a', 'b']) } }, ctx, 'click');
  assert.equal(ctx.exploreCmp.mode, 'releases');
  assert.deepEqual(ctx.exploreCmp.subjects.releases, ['a', 'b']);
  const before = ctx.exploreCmp;
  compareActions['x-cmp-suggest']({ dataset: { mode: 'releases', ids: 'not json' } }, ctx, 'click');
  compareActions['x-cmp-suggest']({ dataset: { mode: 'hashtags', ids: '["a","b"]' } }, ctx, 'click');
  compareActions['x-cmp-suggest']({ dataset: { mode: 'posts', ids: '["only-one"]' } }, ctx, 'click');
  assert.equal(ctx.exploreCmp, before, 'nothing changed');
});
