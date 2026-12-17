// tests/s9-u5-compare-segment.test.js — S9 · U5, THE COMPARE SEGMENT.
//
// docs/v5-redesign/S9-EXPLORE-REDESIGN.md §2.6 + U6's acceptance list. Every
// assertion below pins one of that list's clauses:
//
//   · the picker filters RE-PROJECT the shared store (no private filter state)
//   · indexed-100 REFUSES without a day-0..7 capture
//   · per-follower is ABSENT for releases
//   · never >5 subjects
//   · the comparability block's facts match the compare-read fixture
//   · I-4: no two subjects ever share an axis
//   · shares/saves are offered only on measuring platforms (saves = TikTok
//     only), and a missing share NEVER renders as 0
//   · the seat is ENABLED and the deep link retargets onto it
//   · every external value is escaped
//
// Pure-module tests: derive.js has no DOM and no window.api, and view.js is a
// string render, so nothing here needs a browser shim beyond the ones the
// existing explore suites already install.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '..');
const rendererUrl = (rel) => pathToFileURL(path.join(ROOT, 'renderer/social', rel)).href;
const readSrc = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const loadDerive = () => import(rendererUrl('screens/explore/compare/derive.js'));
const loadCompareView = () => import(rendererUrl('screens/explore/compare/view.js'));
const loadCompareActions = () => import(rendererUrl('screens/explore/compare/actions.js'));
const loadFamilies = () => import(rendererUrl('screens/explore/families.js'));

// ── FIXTURES ────────────────────────────────────────────────────────────────
//
// Shaped exactly as the reads ship them, so a change to either read model
// breaks a test rather than quietly changing what the screen means.

const XSS = '<img src=x onerror="alert(1)">';

function postUniverse() {
  return {
    ok: true,
    posts: [
      { id: 0, postId: 11, d: '2026-08-01', pk: 'tiktok', bp: 'tiktok', handle: '@mc3', caption: 'Blue hour take ' + XSS, cover: 'https://ex/1.jpg', views: 900, likes: 40, comments: 3, shares: 12, saves: 7, hasMetrics: true },
      { id: 1, postId: 12, d: '2026-08-03', pk: 'instagram', bp: 'instagram', handle: '@mc3', caption: 'Studio floor', cover: null, views: 400, likes: 20, comments: 1, shares: null, saves: null, hasMetrics: true },
      { id: 2, postId: 13, d: '2026-07-20', pk: 'facebook', bp: 'facebook', handle: '@mc3', caption: 'Old one', cover: null, views: 100, likes: 5, comments: 0, shares: 4, saves: null, hasMetrics: true },
      { id: 3, postId: 14, d: '2026-07-10', pk: 'tiktok', bp: 'tiktok', handle: '@mc3', caption: 'Fourth', cover: null, views: 50, likes: 2, comments: 0, shares: 1, saves: 2, hasMetrics: true },
      { id: 4, postId: 15, d: '2026-07-05', pk: 'tiktok', bp: 'tiktok', handle: '@mc3', caption: 'Fifth', cover: null, views: 60, likes: 3, comments: 0, shares: 1, saves: 3, hasMetrics: true },
      { id: 5, postId: 16, d: '2026-07-01', pk: 'tiktok', bp: 'tiktok', handle: '@mc3', caption: 'Sixth', cover: null, views: 70, likes: 4, comments: 0, shares: 1, saves: 4, hasMetrics: true },
    ],
    personaOf: {},
    windows: [{ id: 'life', label: 'All', from: null }],
    anchor: '2026-08-03',
  };
}

function postSeries() {
  // `shares`/`saves` (S9 micro-unit, commit 16c3ff63): every trajectory point
  // now carries them, gated per-platform by the read model itself
  // (PLATFORMS_NO_SHARES/SAVES) — `null` here stands in for "this platform's
  // point was nulled by that gate" OR "never captured", the two facts
  // `postPanels` tells apart via `platformMeasures` (a capability refusal)
  // vs. "fewer than two captures" (a record-gap refusal).
  const mk = (vals) => vals.map(([dayOffset, views, shares, saves]) => ({
    dayOffset,
    capturedAt: '2026-08-0' + (dayOffset + 1),
    views,
    likes: views / 10,
    comments: 1,
    engagementRate: 2,
    shares: shares == null ? null : shares,
    saves: saves == null ? null : saves,
  }));
  return {
    unread: false,
    totalEligiblePosts: 6,
    suppressedCohortCount: 0,
    byPostId: {
      // TikTok — measures both shares and saves.
      //
      // FOUR views points, not three, since owner ruling 10.6c.1: the density
      // switch renders the RANKED form when every subject carries fewer than
      // DENSITY_MIN_POINTS (4) aligned captures, so a three-point fixture would
      // silently stop exercising the line-panel half of this file. The extra
      // point is a day-1 reading placed BETWEEN the existing ones, so every
      // figure these tests assert — the day-7 horizon, the 900 leader, the
      // day-0 index base, the per-follower 10 — is unchanged. Its saves value
      // is null on purpose: the saves series stays [1, 3, 6] and a metric with
      // three aligned points still exercises the SPARSE side of the same
      // switch. The exact 3-vs-4 threshold has its own fixture below.
      11: { postId: 11, series: mk([[0, 100, 2, 1], [1, 150, 3, null], [3, 500, 5, 3], [7, 900, 9, 6]]) },
      // Instagram — measures neither (every shares/saves point nulled at the read).
      12: { postId: 12, series: mk([[0, 80], [1, 120], [3, 200], [7, 400]]) },
      // 13 deliberately absent — the "held-back cohort" refusal path.
      // TikTok, shares captured but saves never captured for this post — the
      // record-GAP refusal (distinct from the capability refusal above).
      14: { postId: 14, series: mk([[9, 40, 1, null], [14, 50, 2, null]]) },   // no day-0..7 capture
      // Facebook — measures shares only (saves stays TikTok-only, always).
      30: { postId: 30, series: mk([[0, 10, 4, null], [5, 20, 9, null]]) },
    },
  };
}

function payloadPosts(extra) {
  return {
    postUniverse: postUniverse(),
    postSeries: postSeries(),
    followers: { unread: false, byPlatformKey: { tiktok: { followers: 10000, source: 'exact' } } },
    ledger: {
      unread: false,
      generatedAt: '2026-08-26T00:00:00.000Z',
      ledger: {
        totalSocial: 120, crossPostEvents: 8, postsInEvents: 19,
        highConf: 6, medConf: 2, reviewCount: 1,
        noCrossMatch: 90, shortEmptyCount: 4, catalogExcludedCount: 3, noMetricsCount: 4,
      },
    },
    ...(extra || {}),
  };
}

function releaseUniverse() {
  return {
    unread: false,
    releases: [
      { id: 'r1', title: 'Autumn Fields ' + XSS, releaseDate: '2026-06-01', artworkUrl: null, meta: 'Single · 2026', total: '12,000' },
      { id: 'r2', title: 'Winter Lines', releaseDate: '2026-05-01', artworkUrl: null, meta: 'EP · 2026', total: '9,000' },
    ],
  };
}

function releaseDetails() {
  return {
    r1: {
      id: 'r1', title: 'Autumn Fields', releaseDate: '2026-06-01',
      chart: {
        dates: ['2026-06-02', '2026-06-10', '2026-06-25'],
        series: [{ platformKey: 'spotify', name: 'Spotify', hue: 140, points: [100, 400, 900], measured: [true, true, true] }],
      },
    },
    // r2's earliest capture is day 40 — its launch predates collection.
    r2: {
      id: 'r2', title: 'Winter Lines', releaseDate: '2026-05-01',
      chart: {
        dates: ['2026-06-10', '2026-06-20'],
        series: [{ platformKey: 'spotify', name: 'Spotify', hue: 140, points: [800, 1200], measured: [true, true] }],
      },
    },
  };
}

function comparePage(overrides) {
  return {
    metricLabel: 'Total engagement',
    generatedAt: '2026-08-26T00:00:00.000Z',
    overlapCount: 3,
    disjoint: false,
    availableTags: [{ tag: 'newmusic', count: 20 }, { tag: 'studio', count: 12 }, { tag: 'live', count: 7 }],
    cohortA: {
      tag: 'newmusic', postCount: 20, withMetrics: 18, thin: false,
      perPlatform: [
        { key: 'tiktok', label: 'TikTok', median: 500, medianDisplay: '500', nonNullCount: 10, noData: false },
        { key: 'instagram', label: 'Instagram', median: 300, medianDisplay: '300', nonNullCount: 8, noData: false },
      ],
    },
    cohortB: {
      tag: 'studio', postCount: 12, withMetrics: 10, thin: false,
      perPlatform: [
        { key: 'tiktok', label: 'TikTok', median: 200, medianDisplay: '200', nonNullCount: 6, noData: false },
        { key: 'instagram', label: 'Instagram', median: 100, medianDisplay: '100', nonNullCount: 4, noData: false },
      ],
    },
    ...(overrides || {}),
  };
}

function ctxFor(cmp, payload, extra) {
  return {
    activeArtistId: 'a1', artistName: 'Elias Thorne III', routeLoading: false,
    exploreCmp: cmp, exploreCompare: payload, contentFilters: null,
    ...(extra || {}),
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 1 · THE SEAT IS ENABLED, AND THE DEEP LINK LANDS ON IT
// ═══════════════════════════════════════════════════════════════════════════

test('the Compare seat is ENABLED and carries no "not built yet" reason', async () => {
  const { SEGMENTS, isSegmentEnabled } = await loadFamilies();
  const seat = SEGMENTS.find((s) => s.id === 'compare');
  assert.ok(seat, 'the seat exists in reading-order position 2');
  assert.strictEqual(seat.disabled, undefined, 'no disabled flag survives');
  assert.strictEqual(seat.reason, undefined, 'and no typed "not built" reason survives it');
  assert.strictEqual(isSegmentEnabled('compare'), true);
  // S9 · U10 UPDATE: this line used to read `isSegmentEnabled('report') === false`,
  // asserting U5's own restraint ("U5 enables ONE seat, it does not open the
  // gate"). U10 built Report, so that claim is no longer true and keeping it
  // would pin a disabled surface the product no longer has. The restraint it
  // was really guarding — that enabling a seat is a per-unit decision and not a
  // blanket opening — is now carried by the seat-count assertion in
  // tests/s9-u2-segments-menu.test.js, which pins the row's exact membership.
  assert.strictEqual(isSegmentEnabled('report'), true, 'Report landed at U10');
});

test('the compare deep link is retargeted from U1\'s interim crossplat family onto the Compare SEGMENT', async () => {
  const { REHOMED_ROUTES, REHOMED_SECTIONS } = await import(rendererUrl('router/index.js'));
  assert.strictEqual(REHOMED_ROUTES.compare, 'explore');
  assert.strictEqual(REHOMED_SECTIONS.compare, 'compare',
    'the section names the segment, not the crossplat family U1 parked it on');
  const routerSrc = readSrc('renderer/social/router/index.js');
  assert.match(routerSrc, /isSegmentEnabled\(section\)/,
    'the router tells a SEGMENT id from a FAMILY id through families.js, never a second literal list');
  const stateSrc = readSrc('renderer/social/state/index.js');
  assert.match(stateSrc, /isSegmentEnabled\(rehomed\.section\)/,
    'and the boot restore path makes the identical check, so click and boot cannot drift');
});


// ═══════════════════════════════════════════════════════════════════════════
// 2 · THE MODE CONTROL
// ═══════════════════════════════════════════════════════════════════════════

// OWNER RULING 10.6a item 1 (2026-08-27) — ROW 3 DIES. The three-seat glass
// pill-stack dissolves into the COMPARE SENTENCE per design law E-1: the
// subject kind is part of the QUESTION, not chrome beside it.
test('row 3 is GONE: the subject mode is a word in the compare sentence, not a pill-stack', async () => {
  const { defaultCompareState, COMPARE_MODES, compareSentence } = await loadDerive();
  const { renderCompareSegment } = await loadCompareView();
  assert.deepStrictEqual([...COMPARE_MODES], ['posts', 'releases', 'hashtags']);
  const html = renderCompareSegment({}, ctxFor(defaultCompareState(), payloadPosts()));

  // The pill-stack does not survive — not hidden, ABSENT, and its CSS with it.
  assert.ok(!html.includes('xc-modes'), 'no mode row in the markup');
  assert.ok(!/class="xseg-tab[^"]*"[^>]*data-action="x-cmp-mode"/.test(html),
    'and no segment tab is emitting the mode verb');
  const css = readSrc('renderer/social/styles/22-explore-cmp.css');
  assert.ok(!/^\s*\.expl-chassis \.xc-modes/m.test(css), 'the row\'s geometry is deleted, not orphaned');

  // The sentence, in the question-bar grammar Compare shares: "Comparing
  // [posts ▾] · pick up to 5".
  assert.match(html, /class="xc-say"/);
  assert.match(html, /Comparing/);
  assert.match(html, /class="chp chp--word"[^>]*data-action="x-cmp-modepop"/,
    'the mode is the one editable word chip — U-12\'s wordChip, not a bespoke control');
  assert.match(html, /pick up to 5/, 'the budget is stated as prose in the same sentence');
  assert.ok(!/xc-say[\s\S]{0,400}lg lg--chrome/.test(html),
    'a sentence is prose, not navigation — no glass follows the mode word');

  const s = compareSentence(defaultCompareState());
  assert.deepStrictEqual(s.options.map((o) => o.v), ['posts', 'releases', 'hashtags']);
  assert.equal(s.word, 'posts');
  assert.equal(compareSentence({ mode: 'hashtags' }).budget, 'two cohorts is the comparison',
    'the hashtag pair states its own real budget, never the 5-subject one');
});

test('the mode word opens a real option popover, and each option is a live control', async () => {
  const { defaultCompareState } = await loadDerive();
  const { renderCompareSegment } = await loadCompareView();
  const closed = renderCompareSegment({}, ctxFor(defaultCompareState(), payloadPosts()));
  assert.ok(!closed.includes('xq-chippop'), 'closed by default — no menu on first paint');

  const open = renderCompareSegment({},
    ctxFor({ ...defaultCompareState(), modePop: true }, payloadPosts()));
  assert.match(open, /class="xq-chippop"/, 'and it reuses the question bar\'s own popover, not a second dialect');
  for (const m of ['posts', 'releases', 'hashtags']) {
    assert.ok(open.includes('data-action="x-cmp-mode" data-v="' + m + '"'), m + ' has a real control');
  }
  assert.match(open, /data-v="posts"[^>]*>/, 'the active option is present');
  assert.match(open, /aria-selected="true"[^>]*data-action="x-cmp-mode" data-v="posts"/,
    'and reads as the selected one');
  assert.match(open, /aria-expanded="true"[^>]*data-action="x-cmp-modepop"/,
    'the word says its menu is open');
});

test('x-cmp-modepop toggles the sentence menu; Escape closes it and returns focus to the word', async () => {
  const { compareActions, closeComparePicker } = await loadCompareActions();
  const { defaultCompareState } = await loadDerive();
  const ctx = { exploreCmp: defaultCompareState(), _render() { this.rendered = true; } };
  compareActions['x-cmp-modepop'](null, ctx, 'click');
  assert.equal(ctx.exploreCmp.modePop, true);
  compareActions['x-cmp-modepop'](null, ctx, 'click');
  assert.equal(ctx.exploreCmp.modePop, false);

  // Escape: the picker wins when BOTH are open (it is the surface on top);
  // otherwise the sentence menu closes.
  const both = { exploreCmp: { ...defaultCompareState(), pickerOpen: true, modePop: true } };
  assert.equal(closeComparePicker(both), true);
  assert.equal(both.exploreCmp.pickerOpen, false);
  assert.equal(both.exploreCmp.modePop, true, 'one Escape closes one thing');
  assert.equal(closeComparePicker(both), true);
  assert.equal(both.exploreCmp.modePop, false);
  assert.equal(closeComparePicker(both), false, 'and then the keystroke is left for whoever owns it next');

  // Focus goes back to the WORD, not to the tray's picker button.
  const handlers = readSrc('renderer/social/screens/explore/handlers.js');
  assert.match(handlers, /cmpWasModePop \? 'x-cmp-modepop' : 'x-cmp-picker-open'/);
});

test('picking the mode already selected closes the menu rather than doing nothing', async () => {
  const { compareActions } = await loadCompareActions();
  const { defaultCompareState } = await loadDerive();
  const ctx = { exploreCmp: { ...defaultCompareState(), modePop: true }, _render() {} };
  compareActions['x-cmp-mode']({ dataset: { v: 'posts' } }, ctx, 'click');
  assert.equal(ctx.exploreCmp.mode, 'posts');
  assert.equal(ctx.exploreCmp.modePop, false, 'a chosen option that leaves the menu open reads as a failure');
});

test('x-cmp-mode: switching mode clears the caption query (a caption search means nothing over a release catalog)', async () => {
  const { compareActions } = await loadCompareActions();
  const ctx = { exploreCmp: { mode: 'posts', query: 'blue' }, _render() {} };
  compareActions['x-cmp-mode']({ dataset: { v: 'releases' } }, ctx, 'click');
  assert.strictEqual(ctx.exploreCmp.mode, 'releases');
  assert.strictEqual(ctx.exploreCmp.query, '');
});

// ═══════════════════════════════════════════════════════════════════════════
// 3 · THE PICKER — shared store, search, the cap
// ═══════════════════════════════════════════════════════════════════════════

test('the picker RE-PROJECTS the shared filter store — it owns no persona/platform/window state of its own', async () => {
  const derive = readSrc('renderer/social/screens/explore/compare/derive.js');
  const view = readSrc('renderer/social/screens/explore/compare/view.js');
  // The store's own predicate is what decides which posts exist.
  assert.match(view, /import \{ initContentFilters, visiblePosts, activeCount \} from '\.\.\/\.\.\/content\/filters\.js';/);
  assert.match(view, /visiblePosts\(_filters\(ctx\), universe\)/);
  // And the Compare slice carries no filter fields at all — search + mode +
  // subjects + chips only. A `persona`/`plats`/`accts`/`win` key here would BE
  // the private filter set §2.6a forbids.
  const { defaultCompareState } = await loadDerive();
  const keys = Object.keys(defaultCompareState());
  for (const banned of ['persona', 'plats', 'accts', 'win']) {
    assert.ok(!keys.includes(banned), 'the Compare slice holds no private "' + banned + '" filter');
  }
  assert.ok(!/state\.contentFilters\s*=/.test(derive + view),
    'Compare never WRITES the shared store — the Content filter bar is its only writer');
});

test('caption search narrows the picker; the shared store is applied first', async () => {
  const { comparePickerRows, defaultCompareState } = await loadDerive();
  const u = postUniverse();
  const all = comparePickerRows(u, defaultCompareState(), u.posts);
  assert.strictEqual(all.length, 6);
  assert.strictEqual(all[0].id, '12', 'recency default: newest first');
  const hit = comparePickerRows(u, { ...defaultCompareState(), query: 'studio' }, u.posts);
  assert.strictEqual(hit.length, 1);
  assert.strictEqual(hit[0].postId, 12);
  // The store's projection is what is handed in — a narrower `visible` list
  // narrows the picker, proving Compare does not re-derive the universe.
  const narrowed = comparePickerRows(u, defaultCompareState(), u.posts.filter((p) => p.bp === 'facebook'));
  assert.strictEqual(narrowed.length, 1);
  assert.strictEqual(narrowed[0].postId, 13);
});

test('five is the budget: a sixth pick is refused outright, never a swap-the-oldest', async () => {
  const { toggleSubject, MAX_SUBJECTS, subjectCap } = await loadDerive();
  assert.strictEqual(MAX_SUBJECTS, 5);
  assert.strictEqual(subjectCap('posts'), 5);
  assert.strictEqual(subjectCap('hashtags'), 2);
  let list = [];
  for (const id of ['11', '12', '13', '14', '15']) list = toggleSubject(list, id, MAX_SUBJECTS);
  assert.strictEqual(list.length, 5);
  const after = toggleSubject(list, '16', MAX_SUBJECTS);
  assert.strictEqual(after, list, 'the SAME array comes back — nothing added, nothing evicted');
  assert.ok(!after.includes('16'));
  assert.ok(after.includes('11'), 'the oldest subject is NOT swapped out');
  // And removing is still a toggle.
  assert.deepStrictEqual(toggleSubject(list, '11', MAX_SUBJECTS), ['12', '13', '14', '15']);
});

test('the picker row that would exceed the budget renders inert WITH its reason and NO data-action', async () => {
  const { defaultCompareState } = await loadDerive();
  const { renderCompareSegment, renderCompareOverlay } = await loadCompareView();
  const cmp = {
    ...defaultCompareState(),
    pickerOpen: true,
    subjects: { posts: ['11', '12', '13', '14', '15'], releases: [], hashtags: [] },
  };
  // S9 final-QA P1-2: the picker is no longer part of the segment BODY — it is
  // a ROUTE OVERLAY (`registerSegmentOverlay('compare')`), because a body
  // renders inside `.route-workbench__content` (`position:relative;
  // z-index:1`), a stacking context that trapped it under the chrome and made
  // its ✕ resolve to the account-menu button. Both halves render on the same
  // pass from the same ctx, so these tests compose them exactly as app.js does
  // — nothing about what they assert is weakened.
  const ctx = ctxFor(cmp, payloadPosts());
  const html = renderCompareSegment({}, ctx) + renderCompareOverlay({}, ctx);
  const capped = html.match(/<div class="xc-row is-capped"[\s\S]*?<\/div>\s*<\/div>/);
  assert.ok(capped, 'the sixth row still renders — present, never hidden');
  assert.ok(!capped[0].includes('data-action'), 'and carries NO data-action: a click resolves to no handler');
  assert.match(html, /5 is the budget\. Remove one from the tray to add another\./);
  assert.match(html, /class="xc-tray-count num">5 of 5</, 'the tray states "5 of 5"');
});

test('the tray CTA counts the selection ("Compare 2 posts")', async () => {
  const { defaultCompareState } = await loadDerive();
  const { renderCompareSegment, renderCompareOverlay } = await loadCompareView();
  const cmp = { ...defaultCompareState(), pickerOpen: true, subjects: { posts: ['11', '12'], releases: [], hashtags: [] } };
  // S9 final-QA P1-2: the picker is no longer part of the segment BODY — it is
  // a ROUTE OVERLAY (`registerSegmentOverlay('compare')`), because a body
  // renders inside `.route-workbench__content` (`position:relative;
  // z-index:1`), a stacking context that trapped it under the chrome and made
  // its ✕ resolve to the account-menu button. Both halves render on the same
  // pass from the same ctx, so these tests compose them exactly as app.js does
  // — nothing about what they assert is weakened.
  const ctx = ctxFor(cmp, payloadPosts());
  const html = renderCompareSegment({}, ctx) + renderCompareOverlay({}, ctx);
  assert.match(html, /Compare 2 posts/);
});

// ═══════════════════════════════════════════════════════════════════════════
// 4 · I-4 — PARALLEL SMALL MULTIPLES, NEVER A BLENDED AXIS
// ═══════════════════════════════════════════════════════════════════════════

test('I-4: every subject gets its OWN panel and its OWN axis — no two subjects ever share one', async () => {
  const { postPanels, defaultCompareState } = await loadDerive();
  const cmp = { ...defaultCompareState(), subjects: { posts: ['11', '12'], releases: [], hashtags: [] } };
  const rows = [
    { id: '11', postId: 11, caption: 'A', basePlatform: 'tiktok', platformKey: 'tiktok', date: '2026-08-01', views: 900 },
    { id: '12', postId: 12, caption: 'B', basePlatform: 'instagram', platformKey: 'instagram', date: '2026-08-03', views: 400 },
  ];
  const panels = postPanels(payloadPosts(), cmp, rows);
  assert.strictEqual(panels.length, 2, 'one panel per subject');
  assert.notStrictEqual(panels[0].yMax, panels[1].yMax, 'each panel scales to its own data');
  for (const p of panels) {
    assert.ok(Number.isFinite(p.yMin) && Number.isFinite(p.yMax), 'each panel owns a complete axis');
  }
  // The render calls lineChart once PER PANEL, so a chart can only ever hold
  // one subject's series.
  const view = readSrc('renderer/social/screens/explore/compare/view.js');
  assert.strictEqual((view.match(/lineChart\(/g) || []).length, 1,
    'exactly one lineChart call site — inside _panelChart, which takes ONE panel');
  assert.match(view, /panels\.map\(\(p\) => renderPanel\(p, ctx, c\.mode\)\)/,
    'and the grid maps one render per panel');
});

test('I-4: a release panel keeps its per-platform lanes inside its own panel and never sums them', async () => {
  const { releasePanels, defaultCompareState } = await loadDerive();
  const cmp = { ...defaultCompareState(), mode: 'releases', align: { posts: 'day0', releases: '90' } };
  const rows = [{ id: 'r1', releaseId: 'r1', title: 'Autumn Fields', releaseDate: '2026-06-01', artworkUrl: null }];
  const [panel] = releasePanels({ releaseDetails: releaseDetails() }, cmp, rows);
  assert.strictEqual(panel.kind, 'series');
  assert.strictEqual(panel.lanes.length, 1);
  assert.strictEqual(panel.lanes[0].platformKey, 'spotify');
  assert.deepStrictEqual(panel.lanes[0].points.map((p) => p.x), [1, 9, 24], 'day index = capture date − release date');
  const derive = readSrc('renderer/social/screens/explore/compare/derive.js');
  assert.ok(!/reduce\(\(s, ?p\) => s \+ p\.v/.test(derive), 'no cross-platform summation anywhere in the derivation');
});

// ═══════════════════════════════════════════════════════════════════════════
// 5 · SHARES / SAVES HONESTY
// ═══════════════════════════════════════════════════════════════════════════

test('saves is TikTok-only, always (§8) — a measuring subject draws a REAL series (S9 micro-unit, '
  + 'commit 16c3ff63); a non-TikTok subject still gets a REFUSED panel, never a 0', async () => {
  const { postPanels, defaultCompareState, platformMeasures } = await loadDerive();
  assert.strictEqual(platformMeasures('saves', 'tiktok'), true);
  for (const p of ['instagram', 'facebook', 'youtube', 'soundcloud', 'bluesky']) {
    assert.strictEqual(platformMeasures('saves', p), false, p + ' does not record saves');
  }
  const { POST_METRICS } = await loadDerive();
  assert.strictEqual(POST_METRICS.find((m) => m.key === 'saves').kind, 'series',
    'the cohort-trajectories read now ships saves at every capture, so the chip is a series metric');
  const cmp = { ...defaultCompareState(), metric: { posts: 'saves', releases: 'streams', hashtags: 'total_engagement' } };
  const rows = [
    { id: '11', postId: 11, caption: 'A', basePlatform: 'tiktok', platformKey: 'tiktok', date: '2026-08-01' },
    { id: '12', postId: 12, caption: 'B', basePlatform: 'instagram', platformKey: 'instagram', date: '2026-08-03' },
    { id: '14', postId: 14, caption: 'C', basePlatform: 'tiktok', platformKey: 'tiktok', date: '2026-07-10' },
  ];
  const [tt, ig, thin] = postPanels(payloadPosts(), cmp, rows);
  assert.strictEqual(tt.kind, 'series', 'TikTok measures saves — a real day-aligned trajectory');
  assert.deepStrictEqual(tt.points.map((p) => p.v), [1, 3, 6]);
  assert.strictEqual(ig.kind, 'refused');
  assert.match(ig.reason, /does not record saves/, 'a capability fact — Instagram never measures saves');
  assert.ok(!/\b0\b/.test(ig.reason), 'the capability refusal never states a zero');
  // postId 14 IS TikTok (measures saves), but every point's saves value was
  // never captured for this specific post — a record-GAP refusal, a
  // different typed reason from the capability refusal above.
  assert.strictEqual(thin.kind, 'refused');
  assert.match(thin.reason, /Fewer than two saves captures exist for this post/);
  assert.ok(!/\b0\b/.test(thin.reason), 'the record-gap refusal never states a zero either');
  assert.notStrictEqual(ig.reason, thin.reason, 'capability and record-gap stay two different sentences');
});

test('shares: measured on Facebook and TikTok — series draw for measuring platforms; the two '
  + 'non-measuring reasons stay different sentences', async () => {
  const { postPanels, defaultCompareState, platformMeasures } = await loadDerive();
  assert.strictEqual(platformMeasures('shares', 'facebook'), true);
  assert.strictEqual(platformMeasures('shares', 'tiktok'), true);
  assert.strictEqual(platformMeasures('shares', 'instagram'), false);
  const cmp = { ...defaultCompareState(), metric: { posts: 'shares', releases: 'streams', hashtags: 'total_engagement' } };
  const rows = [
    { id: '30', postId: 30, caption: 'FB', basePlatform: 'facebook', platformKey: 'facebook', date: '2026-08-01' },
    { id: '12', postId: 12, caption: 'IG', basePlatform: 'instagram', platformKey: 'instagram', date: '2026-08-03' },
    { id: '13', postId: 13, caption: 'TT-no-capture', basePlatform: 'tiktok', platformKey: 'tiktok', date: '2026-08-01' },
  ];
  const [fb, ig, tt] = postPanels(payloadPosts(), cmp, rows);
  assert.strictEqual(fb.kind, 'series', 'Facebook measures shares — a real day-aligned trajectory');
  assert.deepStrictEqual(fb.points.map((p) => p.v), [4, 9]);
  assert.strictEqual(ig.kind, 'refused');
  assert.match(ig.reason, /does not record shares/, 'a capability fact');
  assert.strictEqual(tt.kind, 'refused');
  // postId 13 has no cohort-trajectories entry at all (the "held-back cohort"
  // case) — a third, distinct typed reason from the two above.
  assert.match(tt.reason, /No day-aligned capture series exists for this post/);
  assert.notStrictEqual(ig.reason, tt.reason, 'the two typed reasons are never merged into one sentence');
});

test('a metric chip disables — with its reason — only when NOT ONE selected platform measures it', async () => {
  const { postMetricChips, defaultCompareState } = await loadDerive();
  const c = defaultCompareState();
  const igOnly = [{ basePlatform: 'instagram' }];
  const chips = postMetricChips(c, igOnly);
  const saves = chips.find((m) => m.key === 'saves');
  assert.strictEqual(saves.disabled, true);
  assert.match(saves.reason, /only tiktok/);
  // A MIXED selection keeps the chip live — the fact belongs to the panel of
  // the platform it is about, not to the metric.
  const mixed = postMetricChips(c, [{ basePlatform: 'instagram' }, { basePlatform: 'tiktok' }]);
  assert.strictEqual(mixed.find((m) => m.key === 'saves').disabled, false);
  // With NOTHING selected every chip is live: pre-disabling on an empty
  // selection would be a claim about subjects that do not exist yet.
  assert.ok(postMetricChips(c, []).every((m) => !m.disabled));
});

test('a disabled metric chip renders with NO data-action and an announceable reason', async () => {
  const { defaultCompareState } = await loadDerive();
  const { renderCompareSegment } = await loadCompareView();
  const cmp = { ...defaultCompareState(), subjects: { posts: ['12'], releases: [], hashtags: [] } };
  const html = renderCompareSegment({}, ctxFor(cmp, payloadPosts()));
  // Two chips disable for an Instagram-only selection (shares AND saves); the
  // saves one is asserted by name so the test cannot pass on the wrong chip.
  const chip = html.match(/<span class="cmp-chip is-disabled"(?:(?!<\/span><\/span>)[\s\S])*?saves(?:(?!<\/span><\/span>)[\s\S])*?<\/span><\/span>/);
  assert.ok(chip, 'the disabled saves chip renders — present, never hidden');
  assert.ok(!chip[0].includes('data-action'), 'and carries no data-action');
  assert.match(chip[0], /aria-disabled="true"/);
  assert.match(chip[0], /aria-describedby="/);
  assert.match(chip[0], /class="sr-only">[^<]*only tiktok/, 'the reason is a real, announceable text node');
});

// ═══════════════════════════════════════════════════════════════════════════
// 6 · ALIGNMENT + NORMALIZATION, AND THEIR REFUSALS
// ═══════════════════════════════════════════════════════════════════════════

test('indexed-100 REFUSES a subject with no capture inside day 0..7 — never a manufactured baseline', async () => {
  const { postPanels, releasePanels, defaultCompareState, DAY0_BAND } = await loadDerive();
  assert.strictEqual(DAY0_BAND, 7);
  const cmp = { ...defaultCompareState(), norm: 'indexed' };
  const rows = [
    { id: '11', postId: 11, caption: 'has day 0', basePlatform: 'tiktok', platformKey: 'tiktok', views: 900 },
    { id: '14', postId: 14, caption: 'first capture at day 9', basePlatform: 'tiktok', platformKey: 'tiktok', views: 50 },
  ];
  const [ok, refused] = postPanels(payloadPosts(), cmp, rows);
  assert.strictEqual(ok.kind, 'series');
  assert.strictEqual(ok.points[0].v, 100, 'the real day-0 reading becomes 100');
  assert.strictEqual(refused.kind, 'refused');
  assert.match(refused.reason, /no real day-0 reading to index against/);

  // Same law on the release side: r2's earliest capture is day 40.
  const rCmp = { ...defaultCompareState(), mode: 'releases', norm: 'indexed', align: { posts: 'day0', releases: '90' } };
  const rRows = [
    { id: 'r1', releaseId: 'r1', title: 'Autumn Fields', releaseDate: '2026-06-01' },
    { id: 'r2', releaseId: 'r2', title: 'Winter Lines', releaseDate: '2026-05-01' },
  ];
  const [rOk, rRefused] = releasePanels({ releaseDetails: releaseDetails() }, rCmp, rRows);
  assert.strictEqual(rOk.kind, 'series');
  assert.strictEqual(rRefused.kind, 'refused');
  assert.match(rRefused.reason, /early window predates collection/);
  assert.ok(!('points' in rRefused), 'a refused release panel carries no series at all');
});

test('per-follower is ABSENT for releases (not disabled) and refuses a post with no captured denominator', async () => {
  const { normalizationChips, postPanels, defaultCompareState } = await loadDerive();
  const relChips = normalizationChips('releases', { ...defaultCompareState(), mode: 'releases' }, []);
  assert.deepStrictEqual(relChips.map((c) => c.key), ['absolute', 'indexed'],
    'no per-follower chip exists for releases — a release has no follower denominator');
  const postChips = normalizationChips('posts', defaultCompareState(), []);
  assert.deepStrictEqual(postChips.map((c) => c.key), ['absolute', 'indexed', 'perFollower']);

  const cmp = { ...defaultCompareState(), norm: 'perFollower' };
  const rows = [
    { id: '11', postId: 11, caption: 'tiktok', basePlatform: 'tiktok', platformKey: 'tiktok', followers: 10000 },
    { id: '12', postId: 12, caption: 'instagram', basePlatform: 'instagram', platformKey: 'instagram', followers: null },
  ];
  const [ok, refused] = postPanels(payloadPosts(), cmp, rows);
  assert.strictEqual(ok.kind, 'series');
  assert.strictEqual(ok.points[0].v, 10, '100 views over 10,000 followers = 10 per 1,000');
  assert.strictEqual(refused.kind, 'refused');
  assert.match(refused.reason, /no denominator/);
});

test('a per-follower selection carried into the releases mode resolves to absolute rather than stranding the chip row', async () => {
  const { ensureCompareState } = await loadDerive();
  const c = ensureCompareState({ mode: 'releases', norm: 'perFollower' });
  assert.strictEqual(c.norm, 'absolute');
});

test('release alignment chips are the three §2.6b options and windowing is real', async () => {
  const { RELEASE_ALIGNMENTS, releasePanels, defaultCompareState } = await loadDerive();
  assert.deepStrictEqual([...RELEASE_ALIGNMENTS], ['30', '90', 'calendar']);
  const rows = [{ id: 'r1', releaseId: 'r1', title: 'Autumn Fields', releaseDate: '2026-06-01' }];
  const at30 = releasePanels({ releaseDetails: releaseDetails() },
    { ...defaultCompareState(), mode: 'releases', align: { posts: 'day0', releases: '30' } }, rows);
  assert.deepStrictEqual(at30[0].lanes[0].points.map((p) => p.x), [1, 9, 24]);
  // A release with NO release date cannot be day-0 aligned and says so.
  const undated = releasePanels(
    { releaseDetails: { r3: { id: 'r3', title: 'x', releaseDate: null, chart: { dates: ['2026-06-02', '2026-06-10'], series: [{ platformKey: 'spotify', name: 'Spotify', points: [1, 2] }] } } } },
    { ...defaultCompareState(), mode: 'releases', align: { posts: 'day0', releases: '30' } },
    [{ id: 'r3', releaseId: 'r3', title: 'x', releaseDate: null }],
  );
  assert.strictEqual(undated[0].kind, 'refused');
  assert.match(undated[0].reason, /no recorded release date/);
});

// ═══════════════════════════════════════════════════════════════════════════
// 7 · HASHTAG COHORTS
// ═══════════════════════════════════════════════════════════════════════════

test('a cohort below the read model\'s floor renders "too few posts to compare honestly"', async () => {
  const { hashtagPanels, HASHTAG_MIN_POSTS } = await loadDerive();
  assert.strictEqual(HASHTAG_MIN_POSTS, 5);
  const panels = hashtagPanels(comparePage({
    cohortB: { tag: 'rare', postCount: 3, withMetrics: 2, perPlatform: [{ key: 'tiktok', label: 'TikTok', median: 10, medianDisplay: '10', nonNullCount: 2, noData: false }] },
  }));
  assert.strictEqual(panels[1].kind, 'refused');
  assert.match(panels[1].reason, /Too few posts to compare honestly/);
  assert.deepStrictEqual(panels[1].perPlatform, []);
});

test('hashtag medians stay per-platform and are never pooled into one cohort figure', async () => {
  const { hashtagPanels } = await loadDerive();
  const { renderCompareSegment } = await loadCompareView();
  const { defaultCompareState } = await loadDerive();
  const panels = hashtagPanels(comparePage());
  assert.strictEqual(panels[0].perPlatform.length, 2);
  const cmp = { ...defaultCompareState(), mode: 'hashtags', subjects: { posts: [], releases: [], hashtags: ['newmusic', 'studio'] } };
  const html = renderCompareSegment({}, ctxFor(cmp, { hashtags: { unread: false, page: comparePage() }, ledger: payloadPosts().ledger }));
  assert.match(html, /never pooled across them/);
  assert.match(html, /n=10/, 'each platform median prints its own n');
});

test('a hashtag headline is stated only when one cohort leads on EVERY shared platform; otherwise no winner is invented', async () => {
  const { hashtagAnswer } = await loadDerive();
  const clean = hashtagAnswer({ hashtags: { page: comparePage() } }, null);
  assert.strictEqual(clean.kind, 'value');
  assert.match(clean.sentence, /#newmusic leads on every platform/);
  // Flip one platform so the lead changes hands.
  const split = comparePage();
  split.cohortB.perPlatform[1].median = 9999;
  const mixed = hashtagAnswer({ hashtags: { page: split } }, null);
  assert.strictEqual(mixed.kind, 'unanswerable');
  assert.match(mixed.sentence, /Neither cohort leads on every platform/);
  assert.ok(!/#newmusic leads|#studio leads/.test(mixed.sentence), 'no winner is named');
  // Disjoint cohorts state that instead of comparing.
  const dj = hashtagAnswer({ hashtags: { page: comparePage({ disjoint: true }) } }, null);
  assert.strictEqual(dj.kind, 'unanswerable');
  assert.match(dj.sentence, /share no platform/);
});

test('only two cohorts can be picked; the third chip is present, inert and says why', async () => {
  const { defaultCompareState, MAX_HASHTAGS } = await loadDerive();
  const { renderCompareSegment } = await loadCompareView();
  assert.strictEqual(MAX_HASHTAGS, 2);
  const cmp = { ...defaultCompareState(), mode: 'hashtags', subjects: { posts: [], releases: [], hashtags: ['newmusic', 'studio'] } };
  const html = renderCompareSegment({}, ctxFor(cmp, { hashtags: { unread: false, page: comparePage() }, ledger: payloadPosts().ledger }));
  assert.match(html, /#live · 7<span/, 'the third cohort still renders its label and count');
  const live = html.match(/<span class="cmp-chip is-disabled"[\s\S]*?#live[\s\S]*?<\/span><\/span>/);
  assert.ok(live, 'the third cohort chip renders as a disabled seat');
  assert.ok(!live[0].includes('data-action'));
  assert.match(html, /Two cohorts is the comparison/);
});

// ═══════════════════════════════════════════════════════════════════════════
// 8 · THE ANSWER REGISTER (E-2)
// ═══════════════════════════════════════════════════════════════════════════

test('a comparison with one defensible sentence prints it, at the last day EVERY subject has a capture', async () => {
  const { compareAnswer, defaultCompareState } = await loadDerive();
  const cmp = { ...defaultCompareState(), subjects: { posts: ['11', '12'], releases: [], hashtags: [] } };
  const rows = [
    { id: '11', postId: 11, caption: 'Blue hour take', basePlatform: 'tiktok', platformKey: 'tiktok', views: 900 },
    { id: '12', postId: 12, caption: 'Studio floor', basePlatform: 'instagram', platformKey: 'instagram', views: 400 },
  ];
  const ans = compareAnswer(payloadPosts(), cmp, rows);
  assert.strictEqual(ans.kind, 'value');
  assert.match(ans.sentence, /“Blue hour take” leads on views at day 7/);
  assert.strictEqual(ans.val, 900);
  assert.match(ans.prov, /never at a day one post reached and another did not/);
});

test('a comparison with NO defensible sentence states what it shows and invents no winner', async () => {
  const { compareAnswer, defaultCompareState } = await loadDerive();
  // One subject: a reading, not a comparison.
  const one = compareAnswer(payloadPosts(),
    { ...defaultCompareState(), subjects: { posts: ['11'], releases: [], hashtags: [] } },
    [{ id: '11', postId: 11, caption: 'A', basePlatform: 'tiktok', platformKey: 'tiktok' }]);
  assert.strictEqual(one.kind, 'unanswerable');
  assert.match(one.sentence, /a comparison needs two/);
  // Nothing selected: an invitation, not a shrug.
  const none = compareAnswer(payloadPosts(), defaultCompareState(), []);
  assert.strictEqual(none.kind, 'unanswerable');
  assert.match(none.sentence, /Pick up to 5 posts/);
  // An unread payload is distinct from an empty one.
  const unread = compareAnswer({ unread: true }, defaultCompareState(), []);
  assert.match(unread.sentence, /could not be read/);
  assert.match(unread.why, /unreadable comparison and an empty one are different facts/);
});

test('a post with no day-aligned series is refused per-panel and named in the answer, never drawn flat', async () => {
  const { postPanels, compareAnswer, defaultCompareState } = await loadDerive();
  const cmp = { ...defaultCompareState(), subjects: { posts: ['11', '13'], releases: [], hashtags: [] } };
  const rows = [
    { id: '11', postId: 11, caption: 'A', basePlatform: 'tiktok', platformKey: 'tiktok', views: 900 },
    { id: '13', postId: 13, caption: 'Old one', basePlatform: 'facebook', platformKey: 'facebook', views: 100 },
  ];
  const panels = postPanels(payloadPosts(), cmp, rows);
  assert.strictEqual(panels[1].kind, 'refused');
  assert.match(panels[1].reason, /No day-aligned capture series exists/);
  const ans = compareAnswer(payloadPosts(), cmp, rows);
  assert.strictEqual(ans.kind, 'unanswerable');
  assert.match(ans.sentence, /Only 1 of 2 posts has a drawable views trajectory/);
});

// ═══════════════════════════════════════════════════════════════════════════
// 9 · THE COMPARABILITY BLOCK (the resurrected accuracy ledger)
// ═══════════════════════════════════════════════════════════════════════════

test('the comparability block prints the compare read\'s ledger verbatim plus per-subject capture coverage', async () => {
  const { comparabilityFacts, postPanels, defaultCompareState } = await loadDerive();
  const cmp = { ...defaultCompareState(), subjects: { posts: ['11', '12'], releases: [], hashtags: [] } };
  const rows = [
    { id: '11', postId: 11, caption: 'A', basePlatform: 'tiktok', platformKey: 'tiktok', views: 900 },
    { id: '12', postId: 12, caption: 'B', basePlatform: 'instagram', platformKey: 'instagram', views: 400 },
  ];
  const payload = payloadPosts();
  const facts = comparabilityFacts(payload, cmp, postPanels(payload, cmp, rows));
  const byKey = Object.fromEntries(facts.ledger.map((r) => [r.k, r.v]));
  assert.strictEqual(byKey['Social posts captured'], 120);
  assert.strictEqual(byKey['Grouped into cross-post events'], 8);
  assert.strictEqual(byKey['Needing review'], 1);
  assert.strictEqual(byKey['No cross-platform match'], 90);
  assert.strictEqual(facts.subjects.length, 2);
  assert.match(facts.subjects[0].coverage, /4 captures, day 0–7/);

  const { renderCompareSegment } = await loadCompareView();
  const html = renderCompareSegment({}, ctxFor(cmp, payload));
  assert.match(html, /pa-panel__title[^>]*>Comparability</, 'the block leads the rail (design-17 panel title)');
  assert.match(html, /Social posts captured/);
  assert.match(html, /Limits &amp; exclusions/, 'the E-4 limits ladder follows');
});

test('a RELEASES comparison prints no social-post ledger — a receipt about posts says nothing about two releases', async () => {
  const { comparabilityFacts, defaultCompareState } = await loadDerive();
  const facts = comparabilityFacts(
    { ledger: payloadPosts().ledger, releaseDetails: releaseDetails() },
    { ...defaultCompareState(), mode: 'releases' },
    [],
  );
  assert.strictEqual(facts.ledger, null);
  assert.ok(facts.notes.some((n) => /Streams are artist-level/.test(n)));
});

test('the rail states "not landed" distinctly from "empty" while the reads are in flight', async () => {
  const { defaultCompareState } = await loadDerive();
  const { renderCompareSegment } = await loadCompareView();
  const html = renderCompareSegment({}, ctxFor(defaultCompareState(), null));
  assert.match(html, /have not landed for this screen yet/);
  assert.match(html, /unread comparison and an empty one are different facts/);
});

// ═══════════════════════════════════════════════════════════════════════════
// 10 · SCOPE, SAVING, AND ESCAPING
// ═══════════════════════════════════════════════════════════════════════════

test('releases are ARTIST-LEVEL: no loader forwards a personaId to a discography read', () => {
  const src = readSrc('renderer/social/screens/explore/compare/loaders.js');
  const rel = src.slice(src.indexOf('loadCompareReleaseUniverse'));
  assert.ok(!/personaId/.test(rel.slice(0, rel.indexOf('loadCompareHashtags'))),
    'neither release loader mentions personaId at all');
  const actions = readSrc('renderer/social/screens/explore/compare/actions.js');
  assert.match(actions, /loadCompareReleaseUniverse\(accountId\)/, 'called with the artist alone');
});

test('a composed comparison is NOT saveable in v1 — and the affordance is ABSENT, not disabled', async () => {
  const { defaultCompareState } = await loadDerive();
  const { renderCompareSegment } = await loadCompareView();
  const html = renderCompareSegment({}, ctxFor(defaultCompareState(), payloadPosts()));
  assert.ok(!/Save comparison|save-comparison|x-cmp-save/i.test(html),
    'no save control renders — a disabled one would claim a capability no channel backs');
  const view = readSrc('renderer/social/screens/explore/compare/view.js');
  assert.match(view, /RULED OUT FOR v1, AND THEREFORE ABSENT, NOT DISABLED/,
    'and the ruling is recorded where the next reader will look for it');
});

test('every external value is escaped, in text and in attributes', async () => {
  const { defaultCompareState } = await loadDerive();
  const { renderCompareSegment, renderCompareOverlay } = await loadCompareView();
  const cmp = {
    ...defaultCompareState(),
    pickerOpen: true,
    query: XSS,
    subjects: { posts: ['11'], releases: [], hashtags: [] },
  };
  // S9 final-QA P1-2: the picker is no longer part of the segment BODY — it is
  // a ROUTE OVERLAY (`registerSegmentOverlay('compare')`), because a body
  // renders inside `.route-workbench__content` (`position:relative;
  // z-index:1`), a stacking context that trapped it under the chrome and made
  // its ✕ resolve to the account-menu button. Both halves render on the same
  // pass from the same ctx, so these tests compose them exactly as app.js does
  // — nothing about what they assert is weakened.
  const ctx = ctxFor(cmp, payloadPosts());
  const html = renderCompareSegment({}, ctx) + renderCompareOverlay({}, ctx);
  assert.ok(!html.includes('<img src=x onerror='), 'the hostile caption never reaches the DOM as markup');
  // The escaped text legitimately CONTAINS the characters "onerror=" (inside a
  // title attribute and inside the caption itself). What must never exist is
  // the payload's own DOUBLE QUOTE surviving unescaped — that is the character
  // that would end the attribute and start a real handler.
  assert.ok(!html.includes('onerror="'), 'the payload\'s quote never survives — it is &quot; everywhere');
  assert.ok(html.includes('onerror=&quot;'), 'and it is present, escaped, exactly where it was written');
  assert.ok(html.includes('&lt;img src=x'), 'it renders as escaped text instead');
  // AB2-SEC: the cover URL is a raw platform/CDN URL and NEVER reaches an
  // `<img src>` — the renderer's CSP blocks a hotlink, so an escaped-but-raw
  // src rendered as a broken tile on every row. It resolves through the
  // media:cover proxy (mediaCache) like every other cover in the renderer, and
  // an unresolved one falls back to the typed placeholder.
  assert.ok(!/src="https?:\/\//.test(html),
    'no raw platform URL lands in an img src in the compare views');
  // 10.6c.4: the placeholder is TYPED in three states now. A cover that is on
  // record but has not come back from the proxy is IN FLIGHT and says so; it
  // is not the same fact as "no cover was ever stored" (`--none`) and neither
  // is the same as "the proxy failed" (`--failed`, terminal).
  assert.match(html, /class="xc-thumb xc-thumb--loading"/,
    'an unwarmed cover renders the in-flight plate, not a broken image');
  // The search box round-trips through state, escaped.
  assert.match(html, /class="xc-search-input"[\s\S]{0,80}value="&lt;img/);
});

test('no inline on* handler and no javascript: href anywhere in the segment', () => {
  for (const rel of [
    'renderer/social/screens/explore/compare/view.js',
    'renderer/social/screens/explore/compare/derive.js',
    'renderer/social/screens/explore/compare/actions.js',
    'renderer/social/screens/explore/compare/loaders.js',
  ]) {
    const src = readSrc(rel);
    assert.ok(!/\son[a-z]+\s*=\s*["'`]/.test(src.replace(/onerror="alert/g, '')), rel + ' has no inline handler');
    assert.ok(!/javascript:/.test(src), rel + ' has no javascript: href');
    assert.ok(!/require\(|process\.|__dirname/.test(src), rel + ' reaches no Node API');
  }
});

test('the thirteen x-cmp-* verbs are registered route-scoped and do not collide with the shell compare tray\'s global set', async () => {
  const { compareActions } = await loadCompareActions();
  const keys = Object.keys(compareActions);
  // Eleven, plus the two owner-ruled controls: `x-cmp-modepop` (the compare
  // sentence's word menu, 10.6a item 1) and `x-cmp-expand` (the release
  // picker's group disclosure, 10.6c.6(b)).
  // 2026-09-24 optimize-16 (U17): + `x-cmp-suggest` (the "Start from a
  // suggestion" cards on the empty canvas) — fourteen.
  assert.strictEqual(keys.length, 14);
  assert.ok(keys.includes('x-cmp-modepop') && keys.includes('x-cmp-expand'));
  assert.ok(keys.includes('x-cmp-suggest'));
  for (const k of keys) assert.match(k, /^x-cmp-/, k + ' is prefixed');
  for (const shellVerb of ['compare-toggle', 'compare-unpin', 'compare-clear', 'compare-pin']) {
    assert.ok(!keys.includes(shellVerb), 'no collision with the shell tray verb ' + shellVerb);
  }
  const handlers = readSrc('renderer/social/screens/explore/handlers.js');
  assert.match(handlers, /export const routeActions = \{[\s\S]{0,600}\.\.\.compareActions,/);
});

// ═══════════════════════════════════════════════════════════════════════════
// 11 · LIVE-QA MILESTONE 1 SEND-BACK (five defects in this unit's files)
// ═══════════════════════════════════════════════════════════════════════════

const loadQuestionBar = () => import(rendererUrl('screens/explore/question-bar.js'));
const loadLift = () => import(rendererUrl('screens/explore/families/lift.js'));

test('live-QA 1: an unchosen slot with real options says "no release", never "nothing selectable"', async () => {
  const { sentence } = await loadQuestionBar();
  const { defaultParams } = await loadFamilies();
  const inv = (await loadFamilies()).familyById('lift');
  const releases = [
    { id: 'r1', title: 'Autumn Fields', date: '2026-06-01', ok: true },
    { id: 'r2', title: 'Winter Lines', date: '2026-05-01', ok: true },
  ];
  const html = sentence(inv, defaultParams(), { chips: true, releases });
  assert.ok(html.includes('◇ no release'), 'the slot names the noun the registry gave it');
  assert.ok(!html.includes('nothing selectable'),
    'and never claims the build has nothing to offer while two releases are selectable');
  assert.match(html, /2 options are selectable — pick one/, 'the title states what IS available');
  // With every option disabled the old sentence is still the right one.
  const none = sentence(inv, defaultParams(), { chips: true, releases: [{ id: 'r1', title: 'X', ok: false }] });
  assert.match(none, /No option is selectable for this dimension in this build\./);
  assert.ok(none.includes('◇ no release'), 'the noun is the slot\'s either way');
  // geo keeps its own noun and its own collector sentence.
  const geo = sentence((await loadFamilies()).familyById('geo'), defaultParams(), { chips: true, songs: [] });
  assert.ok(geo.includes('◇ no song'));
  assert.match(geo, /No collector captures this dimension yet/);
});

test('live-QA 1: the noun comes from the registry, not a switch in the renderer', async () => {
  const { CHIPS } = await loadFamilies();
  assert.strictEqual(CHIPS.geo.song.gapNoun, 'no song');
  assert.strictEqual(CHIPS.lift.release.gapNoun, 'no release');
  const qb = readSrc('renderer/social/screens/explore/question-bar.js');
  assert.match(qb, /chipDef && chipDef\.gapNoun/, 'the renderer reads the registry field');
  assert.ok(!/inv\.pending \? 'no song'/.test(qb), 'the hard-coded per-family switch is gone');
});

test('live-QA 2: the family menu scrolls its ROWS and keeps the computed footer on screen', async () => {
  const { renderFamilyMenu } = await loadQuestionBar();
  const { defaultParams } = await loadFamilies();
  const html = renderFamilyMenu('growth', defaultParams(), { open: true });
  const scrollOpen = html.indexOf('<div class="xq-mscroll"');
  const scrollClose = html.indexOf('<div class="xq-mfoot">');
  assert.ok(scrollOpen > -1, 'the row region is a real scroller');
  assert.ok(scrollClose > scrollOpen, 'and the footer sits AFTER it — outside the scroll, never below the fold');
  assert.match(html, /data-scroll-preserve="explore-family-menu"/, 'its scrollTop survives a re-render');
  const css = readSrc('renderer/social/styles/20-explore.css');
  assert.match(css, /\.xq-mscroll \{[\s\S]*?max-height:[\s\S]*?overflow-y: auto;/,
    'the cap and the overflow are on the ROW region, not on the whole menu');
  // 2026-09-24 optimize-16 (U17): plainer footer copy; the count is still computed.
  assert.match(html, /\d+ questions you can ask right now/, 'the live claim is still rendered');
});

test('live-QA 3: the trajectories question reads "first 7 days?", not "7 days days"', async () => {
  const { sentence, renderFamilyMenu } = await loadQuestionBar();
  const { defaultParams, familyById } = await loadFamilies();
  const text = sentence(familyById('trajectories'), defaultParams(), { chips: false });
  assert.ok(!/days days/.test(text), 'the unit is printed once');
  assert.match(text, /first <span class="xq-dim">7 days<\/span>\?/);
  // No other family doubles its unit either.
  const menu = renderFamilyMenu('growth', defaultParams(), { open: true });
  assert.ok(!/days days|months months/.test(menu), 'no family template doubles a chip label\'s unit');
});

test('live-QA 4: the lift figure is a whole count of streams', async () => {
  const { liftAnswer } = await loadLift();
  const raw = {
    unread: false,
    supported: true,
    releases: [{ id: 'r1', title: 'Autumn Fields', date: '2026-06-01', ok: true }],
    catalogSize: 1,
    capped: 0,
    noDate: 0,
    byRelease: {
      r1: {
        14: {
          unread: false,
          notComputable: null,
          // The read model's own figure: captured streams minus a MEAN pace,
          // so it lands on a fraction. That is the defect's raw material.
          lift: 5066.333333333333,
          sigSignificant: true,
          anchorDate: '2026-06-01',
          baselineMethod: 'mean',
          pre: [{ date: '2026-05-20', value: 10 }],
          post: [{ date: '2026-06-10', value: 90 }],
          baselinePoints: [{ date: '2026-05-20', value: 10 }],
        },
      },
    },
  };
  const params = { lift: { release: 'r1', win: '14' } };
  const ans = liftAnswer(raw, params);
  if (ans.kind === 'value') {
    assert.strictEqual(ans.val, 5066, 'the figure is rounded to a whole stream');
    assert.ok(Number.isInteger(ans.val));
  } else {
    // The fixture shape is the read model's; if it drifts, this test must be
    // re-pointed rather than silently passing on an unanswerable.
    assert.fail('fixture no longer produces a value answer: ' + ans.sentence);
  }
  const src = readSrc('renderer/social/screens/explore/families/lift.js');
  assert.match(src, /Math\.round\(Number\(liftRaw\)\)/, 'rounded at the register boundary');
  assert.match(src, /liftRaw != null && liftRaw > 0/, 'the DIRECTION still reads the unrounded value');
});

test('live-QA 5: the disabled seat reads as unavailable (dimmed), not as a drop target (dashed)', () => {
  const css = readSrc('renderer/social/styles/20-explore.css');
  const block = css.match(/\.expl-chassis \.xseg-tab\.off,[\s\S]*?\}/);
  assert.ok(block, 'the disabled-seat rule exists');
  assert.ok(!/dashed/.test(block[0]), 'no dashed outline — that is this app\'s drop-target mark');
  assert.match(block[0], /opacity:/, 'it recedes instead');
  assert.match(block[0], /color: var\(--text-3\)/, 'on the muted ink token');
});

test('live-QA verify: the AWAITING COLLECTOR badge is presence-derived, not declared', async () => {
  const { renderFamilyMenu, sentence } = await loadQuestionBar();
  const { defaultParams, familyById } = await loadFamilies();
  // No captured window anywhere → the badge is TRUE of this workspace.
  const bare = renderFamilyMenu('growth', defaultParams(), {
    open: true, songs: [{ id: 's1', title: 'Daydreamer', ok: false }],
  });
  // 2026-09-30 1.6 W3 (B8): badge words are sentence case — pins updated deliberately.
  assert.match(bare, /Awaiting collector/);
  // A workspace WITH a captured window prints its real variant count instead —
  // the badge is a claim about this artist, and it stops being made the moment
  // it stops being true.
  const withGeo = renderFamilyMenu('growth', defaultParams(), {
    open: true, songs: [{ id: 's1', title: 'Daydreamer', ok: true }, { id: 's2', title: 'Other', ok: false }],
  });
  assert.ok(!/Awaiting collector/.test(withGeo), 'no stale badge over an artist whose geography exists');
  assert.match(withGeo, /1 variant</, 'and the count reflects the one selectable song');
  // The song chip's own note keeps THREE states — an unread geo read is not
  // "no capture yet".
  const unread = sentence(familyById('geo'), { geo: { song: 's1' } }, {
    chips: false, songs: [{ id: 's1', title: 'Daydreamer', ok: false, why: 'geography not read' }],
  });
  assert.ok(unread.length > 0);
  const { paramOptions } = await loadFamilies();
  const opts = paramOptions('geo', 'song', { songs: [{ id: 's1', title: 'X', ok: false, why: 'geography not read' }] });
  assert.strictEqual(opts[0].note, 'geography not read');
  assert.notStrictEqual(opts[0].note, 'no capture yet');
});

test('live-QA verify: the song chip\'s ok flag is derived from the release_geo read, not hard-coded', () => {
  const src = readSrc('renderer/social/adapters/explore-adapter.js');
  assert.match(src, /audience\.releaseGeo\(accountId, null\)/,
    'ONE bulk presence read, the same one the geo family draws from (E-9)');
  assert.match(src, /ok: geoIds\.has\(id\)/, 'presence-derived per release');
  assert.ok(!/out\.push\(\{ id, title, ok: false \}\)/.test(src), 'the hard-coded false is gone');
  assert.match(src, /geoIds = null;\s*\/\/ unread/, 'a failed read is typed, never read as absence');
});

// ═══════════════════════════════════════════════════════════════════════════
// 12 · OWNER DESIGN CRITIQUE 10.6c (2026-08-27) — "the canvas looks really bad
//      and really doesn't allow much comparison"
// ═══════════════════════════════════════════════════════════════════════════

/** A post series carrying EXACTLY `n` aligned views captures, day 0..n-1. */
function seriesOf(n) {
  const pts = [];
  for (let i = 0; i < n; i += 1) {
    pts.push({
      dayOffset: i, capturedAt: '2026-08-0' + (i + 1),
      views: 100 * (i + 1), likes: 10, comments: 1, engagementRate: 2, shares: null, saves: null,
    });
  }
  return { postId: 0, series: pts };
}

/** The same universe shape the read ships, carrying the two sparse subjects —
 *  the VIEW resolves a selection through `visiblePosts` over this, so a
 *  density fixture that skipped it would render "nothing selected". */
function densityUniverse() {
  const u = postUniverse();
  return {
    ...u,
    posts: [
      { id: 90, postId: 91, d: '2026-08-01', pk: 'tiktok', bp: 'tiktok', handle: '@mc3',
        caption: 'Sparse A', cover: null, views: 300, likes: 30, comments: 2, shares: 1, saves: 1, hasMetrics: true },
      { id: 93, postId: 92, d: '2026-08-02', pk: 'instagram', bp: 'instagram', handle: '@mc3',
        caption: 'Sparse B', cover: null, views: 300, likes: 20, comments: 1, shares: null, saves: null, hasMetrics: true },
    ],
  };
}

function densityPayload(nA, nB) {
  return {
    postUniverse: densityUniverse(),
    postSeries: { unread: false, totalEligiblePosts: 2, suppressedCohortCount: 0,
      byPostId: { 91: { ...seriesOf(nA), postId: 91 }, 92: { ...seriesOf(nB), postId: 92 } } },
    followers: { unread: false, byPlatformKey: { tiktok: { followers: 10000, source: 'exact' } } },
    ledger: payloadPosts().ledger,
  };
}

const DENSITY_ROWS = [
  { id: '91', postId: 91, caption: 'Sparse A', handle: '@mc3', cover: null,
    basePlatform: 'tiktok', platformKey: 'tiktok', date: '2026-08-01', views: 300 },
  { id: '92', postId: 92, caption: 'Sparse B', handle: '@mc3', cover: null,
    basePlatform: 'instagram', platformKey: 'instagram', date: '2026-08-02', views: 200 },
];

test('10.6c.1 — THE EXACT THRESHOLD: 3 aligned points on every subject ranks; 4 on one draws lines', async () => {
  const { postPanels, rankedFormApplies, defaultCompareState, DENSITY_MIN_POINTS } = await loadDerive();
  assert.strictEqual(DENSITY_MIN_POINTS, 4, 'the threshold is a named constant, not a magic number');
  const cmp = { ...defaultCompareState(), subjects: { posts: ['91', '92'], releases: [], hashtags: [] } };

  // 3 and 3 — nobody can draw a line.
  const sparse = postPanels(densityPayload(3, 3), cmp, DENSITY_ROWS);
  assert.deepStrictEqual(sparse.map((p) => p.alignedPoints), [3, 3]);
  assert.strictEqual(rankedFormApplies(sparse), true, 'at 3 on every subject the canvas ranks');

  // 4 on ONE subject — the reader now has a shape and must be shown it.
  const one4 = postPanels(densityPayload(4, 3), cmp, DENSITY_ROWS);
  assert.deepStrictEqual(one4.map((p) => p.alignedPoints), [4, 3]);
  assert.strictEqual(rankedFormApplies(one4), false, 'one subject at the threshold returns the panels');

  // …and the switch is automatic in BOTH directions.
  assert.strictEqual(rankedFormApplies(postPanels(densityPayload(4, 4), cmp, DENSITY_ROWS)), false);
  assert.strictEqual(rankedFormApplies(postPanels(densityPayload(2, 1), cmp, DENSITY_ROWS)), true);
  assert.strictEqual(rankedFormApplies([]), false, 'an empty selection has no form to choose');
});

test('10.6c.1 — the threshold counts REAL CAPTURE POINTS, never post age or a date range', async () => {
  const { postPanels, defaultCompareState } = await loadDerive();
  const cmp = { ...defaultCompareState(), subjects: { posts: ['91'], releases: [], hashtags: [] } };
  // Two captures 400 days apart is still two captures.
  const wide = {
    ...densityPayload(2, 2),
    postSeries: { unread: false, byPostId: { 91: { postId: 91, series: [
      { dayOffset: 0, capturedAt: '2025-01-01', views: 10, likes: 1, comments: 0, engagementRate: 1 },
      { dayOffset: 400, capturedAt: '2026-02-05', views: 90, likes: 9, comments: 0, engagementRate: 1 },
    ] } } },
  };
  const [p] = postPanels(wide, cmp, [DENSITY_ROWS[0]]);
  assert.strictEqual(p.alignedPoints, 2, 'a 400-day span with two readings is two aligned points');
});

test('10.6c.1 — the ranked form: one shared scale per metric, and every row carries its own identity', async () => {
  const { rankedGroups, defaultCompareState } = await loadDerive();
  const { renderCompareSegment } = await loadCompareView();
  const cmp = { ...defaultCompareState(), subjects: { posts: ['91', '92'], releases: [], hashtags: [] } };
  const payload = densityPayload(3, 3);
  const ranked = rankedGroups(payload, cmp, DENSITY_ROWS);
  assert.strictEqual(ranked.groups.length, 1, 'one metric, one scale');
  const g = ranked.groups[0];
  assert.strictEqual(g.label, 'views');
  assert.deepStrictEqual(g.rows.map((r) => r.value), [300, 300],
    'both subjects reach 300 at their third capture');
  assert.strictEqual(g.max, 300);
  assert.ok(g.rows.every((r) => r.frac === 1), 'the bar is a share of the largest figure on this scale');
  assert.ok(g.rows.every((r) => r.capturedAt), 'each figure carries the date it was captured');

  const html = renderCompareSegment({}, ctxFor(cmp, payload));
  assert.match(html, /class="xc-ranked"/, 'the canvas renders bars, not near-empty line panels');
  assert.ok(!html.includes('class="xc-grid"'), 'and no panel grid at all');
  assert.match(html, /Sparse A/);
  assert.match(html, /@mc3/, 'the handle rides on the row');
  assert.match(html, /captured 2026-08-03/, 'so does the capture date');
  assert.match(html, /class="xc-bar-fill" style="width:100.00%"/);
  assert.match(html, /fewer than 4 aligned capture points/, 'and the form states why it is the form');
});

test('10.6c.1 — I-4 holds in the ranked form too: a RELEASE ranks per service, never one summed bar', async () => {
  const { rankedGroups, defaultCompareState } = await loadDerive();
  const cmp = { ...defaultCompareState(), mode: 'releases', align: { posts: 'day0', releases: 'calendar' } };
  const payload = {
    releaseDetails: {
      r1: { id: 'r1', title: 'A', releaseDate: '2026-06-01', chart: {
        dates: ['2026-06-02', '2026-06-10'],
        series: [
          { platformKey: 'spotify', name: 'Spotify', points: [100, 400] },
          { platformKey: 'apple', name: 'Apple Music', points: [10, 40] },
        ] } },
      r2: { id: 'r2', title: 'B', releaseDate: '2026-05-01', chart: {
        dates: ['2026-06-02', '2026-06-10'],
        series: [
          { platformKey: 'spotify', name: 'Spotify', points: [50, 900] },
          { platformKey: 'apple', name: 'Apple Music', points: [5, 20] },
        ] } },
    },
  };
  const rows = [
    { id: 'r1', releaseId: 'r1', title: 'A', releaseDate: '2026-06-01', meta: 'Single · 2026' },
    { id: 'r2', releaseId: 'r2', title: 'B', releaseDate: '2026-05-01', meta: 'Single · 2026' },
  ];
  const ranked = rankedGroups(payload, cmp, rows);
  assert.deepStrictEqual(ranked.groups.map((g) => g.platformKey), ['spotify', 'apple'],
    'ONE GROUP PER SERVICE — summing Spotify and Apple into one bar is the cross-service total H-10 forbids');
  const spotify = ranked.groups[0];
  assert.deepStrictEqual(spotify.rows.map((r) => r.value), [900, 400], 'ranked within its own scale');
  assert.strictEqual(spotify.max, 900);
  assert.ok(ranked.groups.every((g) => g.rows.every((r) => r.value <= g.max)));

  // The lead changes hands between the two services, so no winner is invented.
  const { rankedAnswer } = await loadDerive();
  const ans = rankedAnswer(ranked, cmp);
  assert.strictEqual(ans.kind, 'unanswerable');
  assert.match(ans.sentence, /No release leads on every service these captures cover/);
});

test('10.6c.1 — a subject with no measured figure leaves the ranking with its reason, never a zero bar', async () => {
  const { rankedGroups, defaultCompareState } = await loadDerive();
  const cmp = { ...defaultCompareState(), metric: { posts: 'saves', releases: 'streams', hashtags: 'x' } };
  const ranked = rankedGroups(densityPayload(3, 3), cmp, DENSITY_ROWS);
  const ig = ranked.refused.find((r) => r.title === 'Sparse B');
  assert.ok(ig, 'the non-measuring platform is refused, not ranked at 0');
  assert.match(ig.reason, /does not record saves/);
  assert.ok(!ranked.groups.some((g) => g.rows.some((r) => r.value === 0 && r.title === 'Sparse B')));
});

test('10.6c.1 — indexing to 100 is REFUSED HONESTLY in the ranked form, not silently ignored', async () => {
  const { rankedGroups, defaultCompareState } = await loadDerive();
  const cmp = { ...defaultCompareState(), norm: 'indexed',
    subjects: { posts: ['91', '92'], releases: [], hashtags: [] } };
  const ranked = rankedGroups(densityPayload(3, 3), cmp, DENSITY_ROWS);
  assert.match(ranked.note, /stated as measured rather than indexed/);
  assert.strictEqual(ranked.groups[0].rows[0].value, 300, 'the figure stays the measured one');
});

test('10.6c.2 — an enriched panel: art, platform, handle in the header, and the delta since day 0', async () => {
  const { postPanels, defaultCompareState } = await loadDerive();
  const { renderCompareSegment } = await loadCompareView();
  const cmp = { ...defaultCompareState(), subjects: { posts: ['11', '12'], releases: [], hashtags: [] } };
  const panels = postPanels(payloadPosts(), cmp, [
    { id: '11', postId: 11, caption: 'Blue hour', handle: '@mc3', cover: null,
      basePlatform: 'tiktok', platformKey: 'tiktok', date: '2026-08-01', views: 900 },
    { id: '12', postId: 12, caption: 'Studio floor', handle: '@mc3', cover: null,
      basePlatform: 'instagram', platformKey: 'instagram', date: '2026-08-03', views: 400 },
  ]);
  assert.strictEqual(panels[0].handle, '@mc3');
  assert.deepStrictEqual(panels[0].deltas, [{
    platformKey: null, name: null, fromX: 0, toX: 7, from: 100, to: 900, abs: 800, pct: 800,
  }]);

  const html = renderCompareSegment({}, ctxFor(cmp, payloadPosts()));
  assert.match(html, /class="xc-panel-who/, 'the header carries the post\'s own identity');
  assert.match(html, /class="xc-panel-handle">@mc3</);
  assert.match(html, /class="xc-panel-delta"[\s\S]{0,400}day 0→7/);
  assert.match(html, /class="xc-delta-v num">\+800</, 'the delta since day 0 is stated');
});

test('10.6c.2 — a delta from a base of 0 states the change and REFUSES the percent', async () => {
  const { postPanels, defaultCompareState } = await loadDerive();
  const payload = {
    ...densityPayload(4, 4),
    postSeries: { unread: false, byPostId: { 91: { postId: 91, series: [
      { dayOffset: 0, capturedAt: '2026-08-01', views: 0, likes: 0, comments: 0, engagementRate: 0 },
      { dayOffset: 1, capturedAt: '2026-08-02', views: 5, likes: 0, comments: 0, engagementRate: 0 },
      { dayOffset: 2, capturedAt: '2026-08-03', views: 40, likes: 0, comments: 0, engagementRate: 0 },
      { dayOffset: 3, capturedAt: '2026-08-04', views: 90, likes: 0, comments: 0, engagementRate: 0 },
    ] } } },
  };
  const cmp = { ...defaultCompareState(), subjects: { posts: ['91'], releases: [], hashtags: [] } };
  const [p] = postPanels(payload, cmp, [DENSITY_ROWS[0]]);
  assert.strictEqual(p.deltas[0].abs, 90);
  assert.strictEqual(p.deltas[0].pct, null, 'a rise from nothing has no percentage');
  const { renderCompareSegment } = await loadCompareView();
  const html = renderCompareSegment({}, ctxFor(cmp, payload));
  assert.match(html, /no % — from 0/, 'and the refusal is printed, not left blank');
});

test('10.6c.3 — the panel grid packs to content: auto-fit, a capped track, and a real panel count', async () => {
  const { defaultCompareState } = await loadDerive();
  const { renderCompareSegment } = await loadCompareView();
  const cmp = { ...defaultCompareState(), subjects: { posts: ['11', '12'], releases: [], hashtags: [] } };
  const html = renderCompareSegment({}, ctxFor(cmp, payloadPosts()));
  assert.match(html, /class="xc-grid" data-panels="2"/, 'the geometry reads the real count');

  const css = readSrc('renderer/social/styles/22-explore-cmp.css');
  const grid = css.match(/\.expl-chassis \.xc-grid \{[\s\S]*?\}/);
  assert.ok(grid, '.xc-grid is declared');
  assert.match(grid[0], /repeat\(auto-fit, minmax\(19rem, 26rem\)\)/,
    'auto-FIT collapses the empty tracks and the cap stops the survivors inflating into the void');
  assert.match(grid[0], /justify-content: start/, 'packed against the canvas edge, never centred');
  assert.ok(!/auto-fill/.test(grid[0]), 'auto-fill was the half that kept the dead columns');
});

test('10.6c.5 — the pool receipt EXISTS but is collapsed; the per-subject lines stay open', async () => {
  const { defaultCompareState } = await loadDerive();
  const { renderCompareSegment } = await loadCompareView();
  const cmp = { ...defaultCompareState(), subjects: { posts: ['11', '12'], releases: [], hashtags: [] } };
  const html = renderCompareSegment({}, ctxFor(cmp, payloadPosts()));

  // It is behind the counted disclosure — never silently dropped (the receipt
  // whose whole purpose is to prove nothing was silently dropped).
  const disc = html.match(/<details class="xc-fold"><summary[^>]*>The pool these came from[\s\S]*?<\/details>/);
  assert.ok(disc, 'the receipt is a <details>, not an always-open block');
  assert.ok(!/<details class="xc-fold" open><summary[^>]*>The pool these came from/.test(html),
    'and it is CLOSED by default — that is the whole ruling');
  assert.match(disc[0], /Social posts captured[\s\S]*120/, 'with every line of the partition intact');
  assert.match(disc[0], /aria-label="The pool these came from — 7 counted lines"/,
    'counted honestly — a receipt is not an exclusion count');

  // The decision-useful half is NOT behind a disclosure.
  const beforeDisc = html.slice(0, html.indexOf('<details class="xc-fold">'));
  assert.match(beforeDisc, /pa-panel__title[^>]*>Comparability</);
  assert.match(beforeDisc, /4 captures, day 0–7/, 'the per-subject comparability lines stay visible');
});

// ── 10.6c.6 · GROUPED RELEASES IN THE PICKER ────────────────────────────────

function groupUniverse() {
  return {
    unread: false,
    releases: [
      {
        id: 'g1', title: 'The Daydreamer', releaseDate: '2026-01-09', artworkUrl: null,
        meta: 'Album · 5 songs', total: '40,000', isGroup: true, memberCount: 2,
        releaseDateInherited: { date: '2026-01-09', fromTitle: 'First Light' },
        members: [
          { id: 'm2', title: 'Second Thoughts', releaseDate: '2026-03-15', artworkUrl: null, meta: 'Single · 2026', total: '15,000' },
          { id: 'm1', title: 'First Light', releaseDate: '2026-01-09', artworkUrl: null, meta: 'Single · 2026', total: '25,000' },
        ],
      },
      { id: 'r9', title: 'Standalone', releaseDate: '2026-04-01', artworkUrl: null, meta: 'Single · 2026', total: '900' },
    ],
  };
}

test('10.6c.6(b) — a group is no longer atomic: the picker row carries a member disclosure', async () => {
  const { defaultCompareState } = await loadDerive();
  const { renderCompareOverlay } = await loadCompareView();
  const cmp = { ...defaultCompareState(), mode: 'releases', pickerOpen: true };
  const ctx = ctxFor(cmp, { releaseUniverse: groupUniverse() });

  const closed = renderCompareOverlay({}, ctx);
  assert.match(closed, /data-action="x-cmp-expand" data-id="g1"/, 'the group has a disclosure');
  assert.match(closed, /aria-expanded="false"/);
  assert.ok(!closed.includes('Second Thoughts'), 'members are not listed until it is opened');
  assert.match(closed, /data-action="x-cmp-pick" data-id="g1"/,
    'and the row itself still picks the GROUP — the cumulative album');

  const open = renderCompareOverlay({}, ctxFor({ ...cmp, expanded: ['g1'] }, { releaseUniverse: groupUniverse() }));
  assert.match(open, /data-action="x-cmp-pick" data-id="m1"/, 'a member song is pickable as its own subject');
  assert.match(open, /data-action="x-cmp-pick" data-id="m2"/);
  assert.match(open, /class="xc-members"/);
  assert.match(open, /Each song counts against the 5-subject budget by itself; the album counts as one/);
  // Members sort newest-first like every other release row.
  assert.ok(open.indexOf('Second Thoughts') < open.indexOf('First Light'));
});

test('10.6c.6(c) — a member counts individually against the cap; a group pick counts as one', async () => {
  const { compareReleaseRows, releaseRowIndex, toggleSubject, subjectCap, defaultCompareState } = await loadDerive();
  const cmp = { ...defaultCompareState(), mode: 'releases', expanded: ['g1'] };
  const rows = compareReleaseRows(groupUniverse(), cmp);
  assert.deepStrictEqual(rows.map((r) => r.id), ['r9', 'g1'], 'members do not flatten into the top level');
  const idx = releaseRowIndex(rows);
  assert.ok(idx.has('m1') && idx.has('g1'), 'but the index reaches into the group so a member resolves');

  let sel = [];
  sel = toggleSubject(sel, 'g1', subjectCap('releases'));
  assert.deepStrictEqual(sel, ['g1'], 'the album is ONE subject');
  sel = toggleSubject(sel, 'm1', subjectCap('releases'));
  sel = toggleSubject(sel, 'm2', subjectCap('releases'));
  assert.deepStrictEqual(sel, ['g1', 'm1', 'm2'], 'and each song is one of its own');
});

test('10.6c.6(a/b) — a group panel STATES its cumulative alignment basis and where day 0 came from', async () => {
  const { releasePanels, comparabilityFacts, compareReleaseRows, releaseRowIndex, defaultCompareState } = await loadDerive();
  const { renderCompareSegment } = await loadCompareView();
  const cmp = { ...defaultCompareState(), mode: 'releases',
    align: { posts: 'day0', releases: '90' }, subjects: { posts: [], releases: ['g1'], hashtags: [] } };
  const row = releaseRowIndex(compareReleaseRows(groupUniverse(), cmp)).get('g1');
  assert.deepStrictEqual(row.releaseDateInherited, { date: '2026-01-09', fromTitle: 'First Light' });

  const payload = {
    releaseUniverse: groupUniverse(),
    releaseDetails: { g1: { id: 'g1', title: 'The Daydreamer', releaseDate: '2026-01-09', isGroup: true,
      chart: { dates: ['2026-01-10', '2026-02-01'], series: [{ platformKey: 'spotify', name: 'Spotify', points: [100, 900] }] } } },
  };
  const [panel] = releasePanels(payload, cmp, [row]);
  assert.strictEqual(panel.kind, 'series', 'the inherited date makes the album comparable at all');
  assert.match(panel.alignBasis, /Cumulative across 2 songs/);
  assert.match(panel.alignBasis, /inherited from “First Light”/,
    'the inheritance is stated on the panel, never presented as the album\'s own date');
  assert.match(panel.alignBasis, /never re-aggregated/);

  const facts = comparabilityFacts(payload, cmp, [panel]);
  assert.ok(facts.notes.some((n) => /inherited from “First Light”/.test(n)),
    'and the rail carries the same basis where the comparability is judged');

  const html = renderCompareSegment({}, ctxFor(cmp, payload));
  assert.match(html, /Cumulative across 2 songs/);
});

test('10.6c.6(a) — a group whose members are ALL dateless keeps the honest day-0 refusal', async () => {
  const { releasePanels, defaultCompareState } = await loadDerive();
  const cmp = { ...defaultCompareState(), mode: 'releases', align: { posts: 'day0', releases: '90' } };
  const [panel] = releasePanels(
    { releaseDetails: { g2: { id: 'g2', title: 'Undated Album', releaseDate: null,
      chart: { dates: ['2026-06-02', '2026-06-10'], series: [{ platformKey: 'spotify', name: 'Spotify', points: [1, 2] }] } } } },
    cmp,
    [{ id: 'g2', releaseId: 'g2', title: 'Undated Album', releaseDate: null, isGroup: true,
      memberCount: 3, releaseDateInherited: null, members: [] }],
  );
  assert.strictEqual(panel.kind, 'refused');
  assert.match(panel.reason, /no recorded release date/);
  assert.match(panel.alignBasis, /Cumulative across 3 songs/,
    'the cumulative fact is still stated — the refusal is about day 0, not about the rollup');
});

test('10.6c.6 — the discography adapter forwards the read model\'s stated inheritance verbatim', () => {
  const src = readSrc('renderer/social/adapters/discography-adapter.js');
  assert.match(src, /releaseDateInherited: \(r\.releaseDateInherited && r\.releaseDateInherited\.date\)/,
    'the compatibility shaping lives in the adapter, never in a view');
  const model = readSrc('electron/v2/read-models/discography-read-model.js');
  assert.match(model, /_pickGroupReleaseDateMeta/);
  assert.match(model, /releaseDate: pub\.releaseDate \|\| \(inheritedDate \? inheritedDate\.date : null\)/);
});

// ── 10.6g · THE DEAD SCROLL PORT ────────────────────────────────────────────

test('10.6g — the four-deep bound is COMPLETE for Compare: no link in the chain is missing', () => {
  // A static z-index-style pin ("the rule exists") would lie here exactly as
  // it did for the overlay stack: the defect is not a missing declaration, it
  // is a BROKEN CHAIN. `overflow-y:auto` + `overscroll-behavior:contain` on
  // `.xcanvas`/`.xrail` (20-explore.css) is DEAD when no ancestor resolves a
  // height — both panes grow to their own content, neither can scroll, and
  // `contain` then REFUSES to chain the wheel event to the shell scroller. So
  // this test walks the real markup path and asserts every link.
  const css = readSrc('renderer/social/styles/22-explore-cmp.css');
  const chassis = readSrc('renderer/social/styles/20-explore.css');
  const segView = readSrc('renderer/social/screens/explore/view.js');
  const cmpView = readSrc('renderer/social/screens/explore/compare/view.js');

  // 1 · the markup path, read from the source that emits it. If someone adds a
  // wrapper between these, this test fails rather than the wheel silently dying.
  assert.match(segView, /class="xcmp" data-scroll-preserve="explore-compare"/);
  assert.match(cmpView, /'<div class="xc-wrap">'/);
  assert.match(cmpView, /'<div class="xpage">'/);
  assert.match(cmpView, /class="xcanvas" data-scroll-preserve="explore-compare-canvas"/);
  assert.match(cmpView, /class="xrail" data-scroll-preserve="explore-compare-rail"/);

  // 2 · every link resolves a height AND min-height:0, or the leaf's overflow
  // is inert. `.view-wrap` is bounded in 20-explore.css — 2026-09-24
  // optimize-16 Scroll K: scoped to the Compare segment (Ask and Reports now
  // scroll the one plane, so the pin no longer applies to them).
  assert.match(chassis, /\.view-wrap:has\(> \.route-workbench__content > \.page\.expl-chassis\[data-explore-seg="compare"\]\) \{\s*height: 100%;\s*min-height: 0;/);
  const link = (sel) => {
    const re = new RegExp('\\.expl-chassis\\[data-explore-seg="compare"\\]' + sel + ' \\{[\\s\\S]*?\\}');
    const m = css.match(re);
    assert.ok(m, 'the chain declares ' + (sel || '(the chassis)'));
    return m[0];
  };
  assert.match(link(''), /height: 100%/);
  assert.match(link(''), /min-height: 0/);
  for (const sel of [' .expl-main', ' .xcmp', ' .xc-wrap']) {
    const block = link(sel);
    assert.match(block, /height: 100%/, sel + ' resolves a height');
    assert.match(block, /min-height: 0/, sel + ' can shrink below its content');
  }
  assert.match(link(' .xc-wrap'), /grid-template-rows: auto auto minmax\(0, 1fr\)/,
    'the sentence and the setup band stay put; only the page takes the remainder');
  const page = link(' .xpage');
  assert.match(page, /min-height: 0/);
  assert.match(page, /overflow: hidden/);

  // 3 · the leaf's own overflow is the shared chassis rule, unchanged.
  assert.match(chassis, /\.expl-chassis \.xcanvas \{[\s\S]*?overflow-y: auto;[\s\S]*?overscroll-behavior: contain;/);

  // 4 · and below the breakpoint the panes STOP being scroll containers, so
  // `contain` cannot swallow a wheel event on a pane with nothing to scroll.
  const narrow = css.match(/@media \(max-width: 1100px\) \{[\s\S]*?\n\}/);
  assert.ok(narrow, 'the stand-down exists');
  assert.match(narrow[0], /\.expl-chassis\[data-explore-seg="compare"\] \.xcanvas,\s*\.expl-chassis\[data-explore-seg="compare"\] \.xrail \{\s*overflow-y: visible;/);
  assert.match(narrow[0], /\.expl-chassis\[data-explore-seg="compare"\] \{\s*height: auto;/);
});
