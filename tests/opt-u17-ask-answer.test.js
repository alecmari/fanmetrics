'use strict';

// optimize-16 · U17 (2026-09-24) — ASK: THE ANSWER FRAME (anatomy) and the
// landing's own structure.
//
// Every family's answer now reads in one order: answer first (the family's
// E-2 register), its chart + ranked evidence, "What might explain this?",
// 2–3 follow-up questions, and the method as an ⓘ disclosure — the evidence
// rail is no longer a permanent right-hand wall. "Save this question" sits in
// the answer header. These pin that order for every offered family.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const esm = (...p) => import('file://' + path.resolve(ROOT, 'renderer', 'social', ...p));

async function view() {
  await esm('screens', 'explore', 'index.js');
  return esm('screens', 'explore', 'view.js');
}

function growthRow(id, title, gained, lifetime, latestAt = '2026-09-21') {
  return {
    // 2026-09-27 optimize-16 w2c: growth ranks per service (never a cross-service sum),
    // so a fixture row carries its one service lane as the read model's weekly.perPlatform does.
    services: [{ platform: 'spotify', abs: gained, current: lifetime, prior: lifetime - gained, from: '2026-06-21', to: latestAt }],
    id, title, type: 'single', date: '2025-01-01', lifetime, gained, youngGuard: false,
    anchorDate: null, spark: [], isGroup: false, artworkUrl: null, latestAt,
  };
}
const growthRaw = (rows) => ({ unread: false, byWindow: { 30: rows, 90: rows, 180: rows, 365: rows } });

function answerCtx(family, over = {}) {
  return {
    activeArtistId: 'acct-1', exploreSeg: 'investigations', exploreFamily: family,
    exploreParams: null, exploreReleases: [{ id: 'a', title: 'Alpha', ok: true }], exploreSongs: [],
    exploreSavedInv: { loading: false, read: true, list: [] },
    exploreAsk: { view: 'answer', family },
    ...over,
  };
}

test('answer anatomy: back · save in the header → answer → explain → follow-ups → ⓘ method, in that order', async () => {
  const { renderExploreView } = await view();
  const html = renderExploreView({ families: { growth: growthRaw([growthRow('a', 'Alpha', 500, 9000), growthRow('b', 'Beta', 90, 900)]) } },
    answerCtx('growth'));
  const at = (re) => { const m = re.exec(html); return m ? m.index : -1; };
  const back = at(/data-action="x-ask-home"/);
  const save = at(/data-action="x-inv-save-open"/);
  const headline = at(/<h2 class="xf-headline">/);
  const explain = at(/What might explain this\?/);
  const next = at(/Ask next/);
  const method = at(/<details class="xask-method">/);
  for (const [k, v] of Object.entries({ back, save, headline, explain, next, method })) assert.ok(v > -1, k + ' is present');
  assert.ok(back < headline && save < headline, 'the header (back + save) sits above the answer');
  assert.ok(headline < explain && explain < next && next < method, 'answer first, method last');
  assert.ok(!/<aside class="xrail"/.test(html), 'the evidence rail is not a permanent right-hand wall any more');
  // numbers-17 U5 (owner ruling 2026-10-12): the headline is the COMBINED gain across services.
  assert.match(html, /Alpha gained the most streams across services in the 90 days to Sep 21/, 'the growth headline names its real window end');
  const chips = html.slice(next, method).match(/data-action="x-ask-open"/g) || [];
  assert.ok(chips.length >= 2 && chips.length <= 3, '2–3 follow-up questions');
  assert.match(html.slice(next, method), /Did Alpha lift my streams after release\?/, 'the top grower\'s lift is a follow-up');
});

test('every offered family renders the same frame; timing has no "explain" card (it IS the explanation)', async () => {
  const { renderExploreView } = await view();
  const { offeredFamilies } = await esm('screens', 'explore', 'families.js');
  for (const inv of offeredFamilies()) {
    const html = renderExploreView({ families: {} }, answerCtx(inv.id));
    assert.match(html, /data-ask-view="answer"/, inv.id);
    assert.match(html, /<details class="xask-method">/, inv.id + ' has the ⓘ method disclosure');
    assert.match(html, /data-action="x-ask-home"/, inv.id + ' can go back to the questions');
    if (["growth","lift","geo","surges"].indexOf(inv.id) < 0) assert.doesNotMatch(html, /What might explain this\?/);
    else assert.match(html, /What might explain this\?/, inv.id);
  }
});

test('the explain link is non-causal and opens the drivers family', async () => {
  const { explainLink, followUps } = await esm('screens', 'explore', 'ask.js');
  const ex = explainLink('growth');
  assert.equal(ex.family, 'timing');
  assert.match(ex.note, /never says one caused the other/);
  assert.equal(explainLink('timing'), null);
  for (const fam of ['growth', 'timing', 'outliers', 'trajectories', 'lift', 'pitching', 'geo']) {
    const fu = followUps(fam, {}, { releases: [{ id: 'a', title: 'Alpha', ok: true }], songs: [] });
    assert.ok(fu.length >= 1 && fu.length <= 3, fam + ' offers 1–3 follow-ups');
    for (const f of fu) assert.ok(!['surges', 'crossplat', 'milestones'].includes(f.family), 'never a retired family');
  }
});

test('the landing: free text, suggestions, Browse, saved questions — and a saved question opens its answer', async () => {
  const { renderExploreView } = await view();
  const html = renderExploreView({ families: {}, askSources: 'ready' }, {
    ...answerCtx('growth'), artistName: 'Elias Thorne',
    exploreAsk: { view: 'home', family: 'growth' },
    exploreSavedInv: { loading: false, read: true, list: [{ id: 'i1', name: '<b>Mine</b>', family: 'growth', params: {}, personaId: null, hiddenPlatforms: [] }] },
  });
  assert.match(html, /data-ask-view="home"/);
  // 2026-09-27 optimize-16: the landing is the Questions library — an ask
  // field that opens ⌘K, four Suggested cards, ONE grid of four groups.
  assert.match(html, /data-questions-library/);
  assert.match(html, /class="qlib-ask" data-action="search"/);
  assert.match(html, /Ask anything about Elias Thorne…/);
  assert.match(html, /Suggested for Elias Thorne/);
  assert.match(html, /All questions/);
  for (const g of ['Releases', 'Audience', 'Content', 'Pitching']) assert.match(html, new RegExp('<h3 class="qlib-gh">' + g + '<'));
  assert.equal((html.match(/class="qlib-grid"/g) || []).length, 1, 'one grid, no second list');
  assert.match(html, /data-action="x-inv-open" data-id="i1"/);
  assert.ok(!html.includes('<b>Mine</b>'), 'a saved name is escaped');
  const { investigationSeed } = await esm('screens', 'explore', 'answer.js');
  const seed = investigationSeed({ id: 'i1', family: 'outliers', segment: 'investigations', params: { thr: '5' } });
  assert.equal(seed.exploreAsk.view, 'answer');
  assert.equal(seed.exploreAsk.family, 'outliers');
});

test('an outside writer (router rehome, drill, boot hash) opens the answer, not the landing', async () => {
  const H = await esm('screens', 'explore', 'handlers.js');
  const state = { exploreFamily: 'growth', exploreAsk: { view: 'home', family: 'growth' } };
  H.syncAskWithFamily(state);
  assert.equal(state.exploreAsk.view, 'home', 'no change → stays on the landing');
  state.exploreFamily = 'crossplat'; // the legacy 'compare' deep link's family
  H.syncAskWithFamily(state);
  assert.equal(state.exploreAsk.view, 'answer');
  assert.equal(state.exploreAsk.family, 'crossplat');
});

test('opening a suggestion/Browse question keeps only legal chip values and lands on the answer', async () => {
  const H = await esm('screens', 'explore', 'handlers.js');
  const ctx = {
    activeArtistId: null, exploreFamily: 'growth', exploreParams: null,
    exploreReleases: [{ id: 'a', title: 'Alpha', ok: true }], exploreSongs: [],
    exploreAsk: { view: 'home', family: 'growth' }, _render() {},
  };
  H.askActions['x-ask-open']({ dataset: { family: 'lift', params: JSON.stringify({ release: 'not-mine', win: '28', evil: '<x>' }) } }, ctx, 'click');
  assert.equal(ctx.exploreFamily, 'lift');
  assert.equal(ctx.exploreParams.lift.win, '28');
  assert.equal(ctx.exploreParams.lift.release, null, 'a release id not in this catalog is dropped, not asked about');
  assert.equal(ctx.exploreParams.lift.evil, undefined, 'an undeclared key never reaches the family');
  assert.equal(ctx.exploreAsk.view, 'answer');
  assert.equal(ctx.exploreAsk.family, 'lift');
  H.askActions['x-ask-open']({ dataset: { family: 'nope', params: '{}' } }, ctx, 'click');
  assert.equal(ctx.exploreFamily, 'lift', 'an unknown family is ignored');
  H.askActions['x-ask-home'](null, ctx, 'click');
  assert.equal(ctx.exploreAsk.view, 'home');
});

test('free text: submit shows the read-back first; "Answer this" opens the answer', async () => {
  const H = await esm('screens', 'explore', 'handlers.js');
  const ctx = {
    activeArtistId: null, exploreFamily: 'growth', exploreParams: null,
    exploreReleases: [{ id: 'gl', title: 'Amber Signal', ok: true }], exploreSongs: [],
    exploreAsk: { view: 'home', family: 'growth' }, _render() {},
  };
  H.submitAsk(ctx, 'why did amber signal go up');
  assert.equal(ctx.exploreAsk.view, 'home', 'nothing is answered before the reader confirms');
  assert.equal(ctx.exploreAsk.interp.family, 'timing');
  assert.equal(ctx.exploreFamily, 'timing');
  assert.equal(ctx.exploreParams.timing.metric, 'streams');
  assert.equal(ctx.exploreAsk.focus.title, 'Amber Signal');
  H.askActions['x-ask-answer'](null, ctx, 'click');
  assert.equal(ctx.exploreAsk.view, 'answer');
  assert.equal(ctx.exploreAsk.interp, null);
  assert.equal(ctx.exploreAsk.focus.title, 'Amber Signal', 'the focus survives into the answer');
});
