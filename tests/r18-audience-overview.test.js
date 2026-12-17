'use strict';

// r18-audience-overview.test.js — release-18, owner-approved 2026-10-26: the
// Audience screen in Apple Health's "Summary → detail" pattern.
//
//   · the overview model (adapters/explore-audience-overview.js): every tile's
//     headline figure and finding sentence from the u26 synthetic artist, and
//     the plain-words wording of an empty tile (never hidden);
//   · the overview markup: three heading groups, seven real buttons, nothing
//     interactive nested inside a tile;
//   · a detail page: the existing section renderers under a back control;
//   · routing to and from a detail page through the drill helper and the
//     router's Back/Forward history (state.audienceSection);
//   · deep links: old single-page section anchors resolve to their page.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { fixture, NOW } = require('./fixtures/audience-page-fixture.cjs');

const esm = (...p) => import('file://' + path.resolve(__dirname, '..', ...p));
const adapter = () => esm('renderer', 'social', 'adapters', 'explore-audience-adapter.js');
const overview = () => esm('renderer', 'social', 'adapters', 'explore-audience-overview.js');
const tabs = () => esm('renderer', 'social', 'screens', 'explore', 'audience-tabs.js');
async function view() {
  const v = await esm('renderer', 'social', 'screens', 'explore', 'view.js');
  const a = await esm('renderer', 'social', 'screens', 'explore', 'audience.js');
  return { v, a };
}
const render = (v, aud, ctx) => v.renderExploreView({ audience: aud },
  { exploreSeg: 'audience', audNow: NOW, collectRole: 'writer', ...(ctx || {}) });

async function model(aud = fixture()) {
  const A = await adapter();
  const O = await overview();
  const page = A.buildAudiencePage(aud, { now: NOW });
  return O.buildAudienceOverview(page, aud, { o: { now: NOW } });
}
const tile = (m, id) => m.tiles.find((t) => t.id === id);

// ── the model ────────────────────────────────────────────────────────────────

test('overview model · seven tiles in three groups, in order, whatever the data', async () => {
  const T = await tabs();
  const m = await model();
  assert.deepEqual(m.tiles.map((t) => t.id), ['followers', 'listeners', 'trends', 'who', 'where', 'arrive', 'say']);
  assert.deepEqual(m.tiles.map((t) => t.group), ['growth', 'growth', 'growth', 'people', 'people', 'engagement', 'engagement']);
  assert.deepEqual(T.AUD_GROUPS.map((g) => g.label), ['Growth', 'People', 'Engagement']);
  assert.equal(m.updated, '2026-09-21', 'the Updated line is the newest capture any tile reads');
  const empty = fixture();
  empty.readings = { unread: true };
  empty.demographics = [];
  empty.geo = [];
  empty.sourceMix = { unread: false, platforms: [] };
  empty.comments = { unread: false, totals: { comments: 0 } };
  const e = await model(empty);
  assert.equal(e.tiles.length, 7, 'an empty section keeps its tile');
  assert.ok(e.tiles.every((t) => t.state !== 'ok' && t.value === null && t.finding));
});

test('overview model · each tile states one real figure and its period (fixtures)', async () => {
  const m = await model();
  const f = tile(m, 'followers');
  assert.equal(f.value, '124,162');
  assert.equal(f.unit, 'followers');
  assert.equal(f.finding, 'Up 8.0% since Jun 23, across 2 accounts; 2 unusual jumps in the week to Sep 21');
  const l = tile(m, 'listeners');
  assert.equal(l.value, '2,196');
  assert.match(l.finding, /^Spotify monthly listeners, last 28 days to Sep \d+; 3 more services, never added together$/);
  assert.ok(l.spark && l.spark.value === 2196, 'the spark is the series whose last reading IS the figure');
  assert.equal(tile(m, 'who').value, '37%');
  assert.equal(tile(m, 'who').finding, 'of Spotify listeners are aged 25–34, last 28 days to Sep 20');
  assert.equal(tile(m, 'where').value, '1,016');
  assert.equal(tile(m, 'where').finding, 'in United States, the top country on Spotify, 28 days to Sep 20');
  assert.equal(tile(m, 'arrive').value, '55%');
  assert.equal(tile(m, 'arrive').finding, 'from Library, the largest source on Amazon Music, capture of Sep 20');
  assert.equal(tile(m, 'say').value, '1,551');
  assert.equal(tile(m, 'say').finding, 'commented in the 90 days to Sep 21; 1 on 5 or more posts');
  const H = await esm('renderer', 'social', 'adapters', '_shared', 'finding-headline.js');
  for (const t of m.tiles) {
    for (const w of H.BANNED_HEADLINE_WORDS) {
      assert.ok(!new RegExp(`\\b${w}\\b`, 'i').test(t.finding), `${t.id}: no "${w}"`);
    }
  }
});

test('overview model · the Followers figure is the one the section headline states', async () => {
  const A = await adapter();
  const OT = await esm('renderer', 'social', 'screens', 'explore', 'audience', 'over-time.js');
  const page = A.buildAudiencePage(fixture(), { now: NOW });
  const h = OT.overTimeHeadline(page.overTime, { now: NOW });
  assert.equal(h.headline, 'Followers are up 8.0% since Jun 23: 124,162 across 2 accounts');
  const O = await overview();
  assert.equal(O.changeWords({ now: 492630, then: 172, period: 'since Jun 1' }), 'Grew from 172 to 492,630 since Jun 1', 'a tiny base is stated as numbers');
  assert.equal(O.changeWords({ now: 1000, then: 1000, period: 'since Jun 1' }), 'Unchanged since Jun 1');
  assert.equal(O.changeWords({ now: 958, then: 1000, period: 'since Jun 1' }), 'Down 4.2% since Jun 1');
  assert.equal(O.changeWords({ now: 1, then: 0, period: 'since Jun 1' }), null, 'no honest base, no sentence');
});

test('overview model · an empty tile says so in plain words', async () => {
  const aud = fixture();
  aud.demographics = [];
  aud.geo = [];
  aud.sourceMix = { unread: false, platforms: [] };
  aud.comments = { unread: false, totals: { comments: 0 } };
  const m = await model(aud);
  assert.deepEqual([tile(m, 'who').state, tile(m, 'who').finding], ['empty', 'No age data yet']);
  assert.equal(tile(m, 'where').finding, 'No geography captured yet');
  assert.equal(tile(m, 'arrive').finding, 'No source mix captured yet');
  assert.equal(tile(m, 'say').finding, 'No comments captured yet');
  assert.equal(tile(m, 'trends').finding, 'No trend yet: a metric needs 180 days of history');
  const unread = fixture();
  unread.readings = { unread: true };
  const u = await model(unread);
  assert.equal(tile(u, 'followers').state, 'error');
  assert.equal(tile(u, 'followers').finding, 'Couldn’t read the follower readings.');
});

// ── the markup ───────────────────────────────────────────────────────────────

test('overview page · three heading groups, seven tile buttons, no nested interactive, no sections', async () => {
  const { v } = await view();
  const html = render(v, fixture());
  assert.match(html, /<h1 class="aud-title">Audience<\/h1>/);
  assert.match(html, /<time class="ins-updated" datetime="2026-09-21"/, 'the shared Updated line');
  const groups = [...html.matchAll(/<h2 class="aud-ov__gt" id="aud-g-([a-z]+)">([^<]+)<\/h2>/g)].map((m) => m[2]);
  assert.deepEqual(groups, ['Growth', 'People', 'Engagement']);
  const tiles = [...html.matchAll(/<button type="button" class="aud-ot[^"]*" data-action="aud:open" data-detail="([a-z]+)"/g)].map((m) => m[1]);
  assert.deepEqual(tiles, ['followers', 'listeners', 'trends', 'who', 'where', 'arrive', 'say']);
  // Each tile names itself with a key the shell's focus restore knows
  // (core/scroll-keeper.js stableSelectorFor), so Back lands on THIS tile.
  const ids = [...html.matchAll(/data-action="aud:open" data-detail="([a-z]+)" data-id="([a-z]+)"/g)];
  assert.equal(ids.length, 7);
  assert.ok(ids.every((m) => m[1] === m[2]), 'data-id matches the tile');
  assert.ok(!/data-aud-section=/.test(html), 'no section is drawn on the overview');
  // nested-interactive: nothing focusable or interactive inside a tile.
  for (const m of html.matchAll(/<button type="button" class="aud-ot[\s\S]*?<\/button><\/li>/g)) {
    const inner = m[0].replace(/^<button[^>]*>/, '').replace(/<\/button><\/li>$/, '');
    assert.ok(!/<(button|a|input|select|details|summary)\b|tabindex=/.test(inner), 'a tile holds no other control');
    assert.ok(!/<(div|p|h\d|ul|li)\b/.test(inner), 'a button holds phrasing content only');
  }
  assert.match(html, /aria-labelledby="aud-ot-followers-t" aria-describedby="aud-ot-followers-d"/, 'named by its title, described by figure + finding');
  assert.match(html, /data-vt-card="sa-[a-z]+-audience-art-followers"/, 'the tile is the morph card');
  const quiet = fixture();
  quiet.demographics = [];
  const q = render(v, quiet);
  assert.match(q, /class="aud-ot is-quiet" data-action="aud:open" data-detail="who"[\s\S]*?No age data yet/, 'an empty tile is quieter, never hidden');
});

test('detail page · the section renderers at full width under Back and a page title', async () => {
  const { v } = await view();
  const who = render(v, fixture(), { audienceSection: 'who' });
  assert.match(who, /data-aud-view="detail" data-aud-detail="who"/);
  assert.match(who, /<button type="button" class="aud-back" data-action="aud:back" aria-label="Back to Audience"/);
  assert.match(who, /<h1 class="aud-title" id="aud-detail-title" tabindex="-1"[^>]*>Who<\/h1>/);
  assert.deepEqual([...who.matchAll(/data-aud-section="([a-z]+)"/g)].map((m) => m[1]), ['who']);
  assert.ok(!/data-action="aud:open"/.test(who), 'no tiles on a detail page');
  const fol = render(v, fixture(), { audienceSection: 'followers' });
  assert.deepEqual([...fol.matchAll(/data-aud-section="([a-z]+)"/g)].map((m) => m[1]), ['overtime', 'growth'],
    'Followers holds Followers over time and Growing?');
  assert.ok(!/data-kind="long-trends"/.test(fol), 'Trends left the Followers page for its own');
  const tr = render(v, fixture(), { audienceSection: 'trends' });
  assert.match(tr, /data-aud-section="trends"/);
  assert.match(tr, /No trend yet: a metric appears once it has 180 days of history\./);
  const bad = render(v, fixture(), { audienceSection: 'nope' });
  assert.match(bad, /data-aud-view="overview"/, 'an unknown page is the overview');
});

// ── routing ──────────────────────────────────────────────────────────────────

function routerState(over = {}) {
  const s = {
    route: 'explore',
    exploreSeg: 'audience',
    exploreFamily: null,
    audienceSection: null,
    notice: null,
    drillStack: [],
    activity: { open: false, data: null, loading: false },
    activeArtistId: 'a1',
    ...over,
  };
  s._rerenderWithLoad = async () => {};
  return s;
}

test('routing · a tile opens its page as a Back/Forward entry; Back returns to the overview', async () => {
  const R = await esm('renderer', 'social', 'router', 'index.js');
  const { a } = await view();
  const state = routerState();
  R.seedHistory(state);
  await a.openDetail(state, 'who');
  assert.equal(state.route, 'explore');
  assert.equal(state.exploreSeg, 'audience');
  assert.equal(state.audienceSection, 'who');
  assert.deepEqual(state.routeHistory.stack.map((x) => x.detail || null), [null, 'who'], 'one new entry, carrying the page');
  assert.equal(state.drillStack.length, 1, 'the drill helper pushed its frame');
  await a.closeDetail(state);
  assert.equal(state.audienceSection, null, 'Back lands on the overview');
  assert.equal(state.routeHistory.index, 0, 'as a real history Back');
  assert.ok(R.canGoForward(state));
  await R.historyForward(state, { rerenderWithLoad: state._rerenderWithLoad });
  assert.equal(state.audienceSection, 'who', 'Forward re-opens the page');
  // ⌘[ (the router's own Back) from the detail page does the same.
  await R.historyBack(state, { rerenderWithLoad: state._rerenderWithLoad });
  assert.equal(state.audienceSection, null);
});

test('routing · any other arrival lands on the overview; an old section id opens its page', async () => {
  const R = await esm('renderer', 'social', 'router', 'index.js');
  const { a } = await view();
  const state = routerState();
  R.seedHistory(state);
  await a.openDetail(state, 'overtime');
  assert.equal(state.audienceSection, 'followers', 'the single-page anchor resolves to its page');
  await R.navigateTo(state, 'today', { rerenderWithLoad: state._rerenderWithLoad });
  await R.navigateTo(state, 'explore', { rerenderWithLoad: state._rerenderWithLoad, afterClear: (s) => { s.exploreSeg = 'audience'; } });
  assert.equal(state.audienceSection, null, 'the sidebar / ⌘K / a menu lands on the overview');
  await R.historyBack(state, { rerenderWithLoad: state._rerenderWithLoad });
  await R.historyBack(state, { rerenderWithLoad: state._rerenderWithLoad });
  assert.equal(state.audienceSection, 'followers', 'history still knows the page');
  // A page with no overview behind it (history lost): Back control navigates there.
  const deep = routerState({ audienceSection: 'say' });
  deep.routeHistory = { stack: [{ route: 'explore', section: null, detail: 'say' }], index: 0 };
  await a.closeDetail(deep);
  assert.equal(deep.audienceSection, null);
  assert.equal(deep.exploreSeg, 'audience');
});

test('routing · a reload on a detail page seeds the overview behind it (⌘[ and Back go there)', async () => {
  const R = await esm('renderer', 'social', 'router', 'index.js');
  const { a } = await view();
  const boot = routerState({ audienceSection: 'who' });
  R.seedHistory(boot);
  assert.deepEqual(boot.routeHistory.stack.map((x) => x.detail || null), [null, 'who']);
  assert.equal(boot.routeHistory.index, 1);
  assert.ok(R.canGoBack(boot), '⌘[ has somewhere to go');
  await R.historyBack(boot, { rerenderWithLoad: boot._rerenderWithLoad });
  assert.equal(boot.audienceSection, null, '⌘[ lands on the overview');
  assert.equal(boot.exploreSeg, 'audience');
  await R.historyForward(boot, { rerenderWithLoad: boot._rerenderWithLoad });
  assert.equal(boot.audienceSection, 'who', 'Forward re-opens the page');
  await a.closeDetail(boot);
  assert.equal(boot.audienceSection, null, 'the Back control is a real history Back');
  assert.equal(boot.routeHistory.index, 0);
  assert.ok(R.canGoForward(boot));
  // Any other boot route keeps its single entry.
  const ov = routerState();
  R.seedHistory(ov);
  assert.equal(ov.routeHistory.stack.length, 1);
  assert.equal(ov.routeHistory.index, 0);
});

test('routing · the overview and each page keep their own html/scroll key; the VM key is shared', async () => {
  const C = await esm('renderer', 'social', 'core', 'route-cache.js');
  const VT = await esm('renderer', 'social', 'core', 'view-transitions.js');
  const ov = routerState();
  const who = routerState({ audienceSection: 'who' });
  assert.notEqual(C.routeCacheKey(ov), C.routeCacheKey(who));
  assert.equal(C.routeCacheKey(ov, { view: false }), C.routeCacheKey(who, { view: false }));
  assert.deepEqual(VT.detailIdentity(who), { kind: 'audience', id: 'who' });
  assert.equal(VT.detailIdentity(ov), null);
  const plan = VT.planTransition(VT.snapshotIdentity(ov), VT.snapshotIdentity(who), { userIntent: {} });
  assert.deepEqual(plan.morph, { kind: 'audience', id: 'who', dir: 'forward' }, 'the push transition');
  const back = VT.planTransition(VT.snapshotIdentity(who), VT.snapshotIdentity(ov), { userIntent: {} });
  assert.equal(back.morph.dir, 'back');
});

// ── deep links ───────────────────────────────────────────────────────────────

test('deep links · old section anchors resolve to their detail page', async () => {
  const T = await tabs();
  const { a } = await view();
  assert.equal(T.audienceDetailFor('growth'), 'followers');
  assert.equal(T.audienceDetailFor('overtime'), 'followers');
  assert.equal(T.audienceDetailFor('who'), 'who');
  assert.equal(T.audienceDetailFor('TRENDS'), 'trends');
  assert.equal(T.audienceDetailFor('nope'), null);
  assert.equal(a.detailFromHash('#audience/overtime'), 'followers');
  assert.equal(a.detailFromHash('#/explore?seg=audience&section=say'), 'say');
  assert.equal(a.detailFromHash('#/music?section=who'), null);
  assert.equal(a.sectionLink(null, '#/explore?drill=%5B%5D&seg=audience&section=who'), '#/explore?seg=audience');
  assert.equal(a.sectionLink('where', '#/explore?seg=audience'), '#/explore?seg=audience&section=where');
  assert.equal(a.sectionHash('followers'), '#audience/followers');
});

test('deep links · the boot hash opens the page (real _applyHashParams)', async () => {
  const app = await esm('renderer', 'social', 'app.js');
  const { state } = await esm('renderer', 'social', 'state', 'index.js');
  const prevWindow = globalThis.window;
  const cases = [
    ['#audience/overtime', 'followers'],
    ['#audience/who', 'who'],
    ['#/explore?seg=audience&section=trends', 'trends'],
    ['#/explore?seg=audience&section=growth', 'followers'],
    ['#audience', null],
  ];
  try {
    for (const [hash, want] of cases) {
      globalThis.window = { location: { hash } };
      state.route = 'today';
      state.audienceSection = 'say';
      app._applyHashParams();
      assert.equal(state.route, 'explore', hash);
      assert.equal(state.exploreSeg, 'audience', hash);
      assert.equal(state.audienceSection, want, hash);
    }
  } finally {
    globalThis.window = prevWindow;
  }
});

// ── tile structure (1.8.1 polish) ────────────────────────────────────────────

test('tile structure · header, a fixed figure row (figure | spark), a 3-line finding with its full text as title', async () => {
  const fs = require('fs');
  const { v } = await view();
  const html = render(v, fixture());
  for (const m of html.matchAll(/<button type="button" class="aud-ot[\s\S]*?<\/button>/g)) {
    const b = m[0];
    const f = /<span class="aud-ot__f" title="([^"]*)">([^<]*)<\/span>/.exec(b);
    assert.ok(f, 'every tile has a finding with a title');
    assert.equal(f[1], f[2], 'the title is the full finding');
    // the spark (when present) lives inside the body, on the figure row
    if (/aud-ot__spark/.test(b)) assert.match(b, /<span class="aud-ot__body"[^>]*>[\s\S]*<span class="aud-ot__spark">[\s\S]*<\/span><\/span><\/button>/);
  }
  const css = fs.readFileSync(path.resolve(__dirname, '..', 'renderer', 'social', 'styles', '27-aud-overview.css'), 'utf8');
  const rule = (sel) => { const r = new RegExp(sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\{([^}]*)\\}').exec(css); return r ? r[1] : ''; };
  assert.match(rule('.aud-ot__body'), /grid-template-rows:\s*var\(--aud-ot-fig-h\) auto/, 'a fixed-height figure row');
  assert.ok(!/margin-top:\s*auto/.test(rule('.aud-ot__body')), 'the body no longer floats to the bottom');
  assert.match(rule('.aud-ot__f'), /grid-row:\s*2/, 'a quiet tile’s finding still starts on row 2');
  assert.match(rule('.aud-ot__f'), /-webkit-line-clamp:\s*3/);
  assert.match(rule('.aud-ot__spark'), /grid-row:\s*1/);
  assert.ok(!/position:\s*absolute/.test(rule('.aud-ot__spark')), 'the spark has a slot, not an overlay');
});
