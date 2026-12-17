'use strict';

// tests/r19-d-today-unusual.test.js — 1.9 Plan D, Today Task 9: Unusual moves.
// One small bar per move, its height the read model's own `distance` (how far
// past its usual range), never a raw count; the farthest move in accent and
// its own line under the bars (the read model's words, a typed title as a
// quote, its change chip); "Review N ›" in the head and every bar carry the
// brief's week for "What else happened"; a failed brief read is a gap in
// words; What changed › Audience leaves out exactly the moves drawn here.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', 'renderer', 'social');
const url = (rel) => 'file://' + path.join(ROOT, rel);

async function mods() {
  await import(url('screens/today/widgets/index.js'));
  const unusual = await import(url('screens/today/widgets/desk-unusual.js'));
  const changed = await import(url('screens/today/widgets/desk-changed.js'));
  const ctx = await import(url('screens/today/desk-context.js'));
  const ws = await import(url('screens/today/workspace.js'));
  const board = await import(url('screens/today/board.js'));
  return { ...unusual, changed, ctx, ws, board };
}

const card = (id, distance, extra = {}) => ({
  id, kind: 'followers', distance, headline: id + ' rose this week.', change: { value: 10, pct: '+1%', rounded: false },
  readings: { base: { date: '2026-11-08', value: 990 }, new: { date: '2026-11-15', value: 1000 } }, ...extra,
});
const briefOf = (cards, { total, also = [], more = 0, artistId = 'a', artistName = 'Juniper Vale', errors = [] } = {}) => ({
  briefs: [{ artistId, artistName, brief: {
    ok: true, cards, alsoUnusual: also, moreUnusual: more,
    week: { from: '2026-11-09', to: '2026-11-15', days: 7 },
    whatChanged: { total: total == null ? cards.length + also.length + more : total },
  } }],
  whatChanged: { top: cards[0] || null, more: cards.slice(1, 4), also, moreCount: more },
  errors,
});

test('nine moves give nine bars, one accent, each with the brief week; Review 9 names the same week', async () => {
  const { unusualModel, deskUnusualBody, deskUnusualHead } = await mods();
  const cards = Array.from({ length: 9 }, (_, i) => card('audience:p' + i, 9 - i));
  const vm = unusualModel(briefOf(cards), { artistId: 'a' });
  const html = deskUnusualBody(vm);
  assert.equal((html.match(/data-move="/g) || []).length, 9);
  assert.equal((html.match(/is-accent/g) || []).length, 1);
  assert.equal((html.match(/data-we-from="2026-11-09" data-we-to="2026-11-15"/g) || []).length >= 9, true);
  assert.match(html, /data-move="audience:p3"[^>]*data-we-series="audience:p3"/);
  const head = deskUnusualHead(vm);
  // T11: Review N opens the tile's own review sheet (every move listed, the
  // door to What else happened inside it); it still names the week.
  assert.match(head, /data-action="today-unusual-review"/);
  assert.match(head, /data-we-from="2026-11-09"/);
  assert.match(head, /data-we-to="2026-11-15"/);
  assert.match(head, />Review 9 ›</);
});

test('zero moves is one line and no Review button', async () => {
  const { unusualModel, deskUnusualBody, deskUnusualHead } = await mods();
  const vm = unusualModel(briefOf([]), { artistId: 'a' });
  assert.match(deskUnusualBody(vm), /No unusual moves in the latest captures\./);
  assert.equal(deskUnusualHead(vm), '');
});

test('bar height follows distance past the unusual bar, never the raw count', async () => {
  const { unusualModel, deskUnusualBody } = await mods();
  const vm = unusualModel(briefOf([
    // M-U1: m1's raw change is far larger, so a height drawn from the raw
    // change (not the distance) would put m1 above m2.
    card('audience:m1', 2.1, { change: { value: 90000, pct: '+900%', rounded: false } }),
    card('audience:m2', 4.2, { change: { value: 300, pct: '+30%', rounded: false } }),
  ]), { artistId: 'a' });
  const html = deskUnusualBody(vm);
  const h = (id) => Number(new RegExp(`data-move="${id}"[^>]*style="--h:([0-9.]+)`).exec(html)[1]);
  assert.ok(h('audience:m2') > h('audience:m1'));
  assert.match(html, /class="dk-um__bar is-accent"[^>]*data-move="audience:m2"/);
  assert.match(html, /Height: how far past its usual range\./);
});

test('each bar is named by the read model’s own words', async () => {
  const { unusualModel, deskUnusualBody } = await mods();
  const html = deskUnusualBody(unusualModel(briefOf([card('audience:tiktok', 3, { headline: 'TikTok followers rose +300 between Nov 8 and Nov 15.' })]), { artistId: 'a' }));
  assert.match(html, /data-move="audience:tiktok"[^>]*aria-label="TikTok followers rose \+300 between Nov 8 and Nov 15\."/);
});

test('the accent move is named under the bars, with the person’s title as a quote and its chip', async () => {
  const { unusualModel, deskUnusualBody } = await mods();
  const vm = unusualModel(briefOf([
    card('release:spotify:9', 4.2, { kind: 'release', releaseTitle: 'Paper Boats',
      headline: 'Paper Boats: between the Nov 8 and Nov 15 readings it gained +318 Spotify plays.',
      change: { value: 318, pct: '+318%', rounded: false }, readings: { base: { date: '2026-11-08', value: 100 }, new: { date: '2026-11-15', value: 418 } } }),
    card('audience:ig', 1.2),
  ]), { artistId: 'a' });
  const html = deskUnusualBody(vm);
  assert.match(html, /“Paper Boats”: between the Nov 8 and Nov 15 readings it gained \+318 Spotify plays\./);
  assert.match(html, /class="dk-um__line"[\s\S]*kit-stat[\s\S]*\+318/);
  assert.match(html, /data-num-account="a"/);
});

test('a failed brief read for the artist is a gap in words, never "no unusual moves"', async () => {
  const { unusualModel, deskUnusualBody, deskUnusualHead } = await mods();
  const brief = { briefs: [{ artistId: 'a', artistName: 'Juniper Vale', brief: { ok: false } }], whatChanged: { top: null, more: [], also: [] },
    errors: [{ artistId: 'a', artistName: 'Juniper Vale', reason: 'read_failed' }] };
  const vm = unusualModel(brief, { artistId: 'a' });
  const html = deskUnusualBody(vm);
  assert.match(html, /Unusual moves could not be read for Juniper Vale\./);
  assert.doesNotMatch(html, /No unusual moves/);
  assert.equal(deskUnusualHead(vm), '');
});

test('only this artist’s moves are drawn; another artist’s are never added in', async () => {
  const { unusualModel, deskUnusualBody } = await mods();
  const brief = briefOf([card('audience:ig', 2)]);
  brief.briefs.push({ artistId: 'b', artistName: 'Other', brief: { ok: true, cards: [card('audience:tt', 9)], alsoUnusual: [], moreUnusual: 0, week: { from: '2026-11-09', to: '2026-11-15' }, whatChanged: { total: 1 } } });
  const html = deskUnusualBody(unusualModel(brief, { artistId: 'a', artistName: 'Juniper Vale', allArtists: true }));
  assert.match(html, /data-move="audience:ig"/);
  assert.doesNotMatch(html, /audience:tt/);
  assert.match(html, /For Juniper Vale\./);
});

test('What changed › Audience leaves out exactly the audience moves drawn here (the read model’s id, not a key)', async () => {
  const { unusualModel, changed } = await mods();
  const brief = briefOf([card('audience:tiktok', 4), card('audience:youtube', 2, { kind: 'subscribers' }), card('streams:spotify', 3, { kind: 'streams' })],
    { also: [{ id: 'audience:instagram', kind: 'followers', rank: 5 }] });
  const drawn = unusualModel(brief, { artistId: 'a' }).moves.map((m) => m.id);
  assert.deepEqual(drawn, ['audience:tiktok', 'streams:spotify', 'audience:youtube']);
  // An "also unusual" row carries no distance, so it has no bar here: it
  // stays in Audience (shown once, never dropped).
  assert.deepEqual(changed.unusualFromBrief(brief, 'a'), [{ platformKey: 'tiktok', measure: 'followers' }, { platformKey: 'youtube', measure: 'subscribers' }]);
});

test('the registered tile: loading, a failed brief and the board’s artist from the desk context', async () => {
  const { ctx, ws, board } = await mods();
  ws.setWorkspaces([{ id: 'a', name: 'Juniper Vale' }], 'a');
  const def = board.getWidget('desk-unusual');
  assert.equal(def.quiet, false);
  assert.deepEqual(def.sizes, ['1x1', '2x1']);
  ctx.setDeskContext({ brief: undefined, activeArtistId: 'a' });
  assert.match(def.render({}, { size: '1x1' }), /kit-skel/);
  ctx.setDeskContext({ brief: { error: 'x' } });
  assert.match(def.render({}, { size: '1x1' }), /Couldn’t read unusual moves\./);
  ctx.setDeskContext({ brief: briefOf([card('audience:ig', 2)]) });
  assert.match(def.render({}, { size: '1x1' }), /data-move="audience:ig"/);
  assert.match(def.headActions({}, { iid: 'desk-unusual#1' }), /Review 1 ›/);
  ctx.resetDeskContextForTest();
  ws.resetWorkspacesForTest();
});
