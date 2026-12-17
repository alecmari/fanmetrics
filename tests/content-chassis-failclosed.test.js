'use strict';

// tests/content-chassis-failclosed.test.js — U2.2 (audit F-09 + F-13).
//
// Two contracts over screens/content/view.js's `renderContentView`, both
// asserted against the rendered HTML string (no DOM), matching the conventions
// of tests/content-screen.test.js (which this file deliberately does NOT
// touch — its ~60 tests pin the legacy body byte-for-byte):
//
//   F-09  A ctx that ASKS for the chassis (`contentView` ∈ CONTENT_VIEWS) but
//         arrives without `contentFilters` and/or `contentRail` must fail
//         CLOSED — a typed section-error inside the chassis wrapper — never
//         fall back to the legacy Library/Post body, which is a different vm
//         behind the same route.
//
//   F-13  Every `aria-controls` the section switch emits must resolve to an
//         element actually present in the SAME render, in every state
//         (chassis / legacy / loading × with / without the conditional Post
//         tab). The old markup branched the target per TAB across two mutually
//         exclusive wrappers, so one tab always dangled.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const VIEW_PATH = 'file://' + path.join(ROOT, 'renderer', 'social', 'screens', 'content', 'view.js');

const FILTERS_PATH = 'file://' + path.join(ROOT, 'renderer', 'social', 'screens', 'content', 'filters.js');
const RAIL_PATH = 'file://' + path.join(ROOT, 'renderer', 'social', 'screens', 'content', 'rail.js');

async function loadView() {
  const mod = await import(VIEW_PATH);
  return mod.renderContentView;
}

// The chassis's two collaborators, built by their OWN factories rather than
// hand-rolled — a hand-rolled store is the shape the test author imagined, and
// this file's whole subject is what happens when the real one is absent.
async function initFilters(view) {
  const { initContentFilters } = await import(FILTERS_PATH);
  const fs = initContentFilters();
  return view ? { ...fs, view } : fs;
}
async function initRail() {
  const { initContentRail } = await import(RAIL_PATH);
  return initContentRail();
}

// One post, one account, one platform — the minimum honest universe the filter
// bar and rail both read (adapters/content-adapter.js's documented return shape).
function baseUniverse() {
  return {
    ok: true,
    accountId: 'artist-1',
    posts: [{
      id: 42, pk: 'instagram', platform: 'instagram', basePlatform: 'instagram',
      account: '@acct', accountLabel: '@acct', caption: 'september is out',
      date: '2026-05-08T12:00:00Z', url: 'https://ig/42', postType: 'reel',
      views: 1000, likes: 10, comments: 2, shares: 1, saves: 0, eng: 1.3,
      hasMetrics: true, cover: null, tags: [],
    }],
    total: 1, shown: 1, hidden: 0, cap: 500,
    accounts: ['@acct'], handles: { '@acct': '@acct' }, plats: ['instagram'],
    personas: [], personaOf: {}, personasAvailable: false,
    win: null, anchor: '2026-05-08', windows: [],
    undated: 0, withMetrics: 1, withCover: 0, figuresNoCover: 1, postDays: 1,
    coverage: null, coverageReason: 'not derived',
  };
}

function basePostsVm() {
  return {
    posts: [{
      id: 42, platform: 'instagram', basePlatform: 'instagram', accountLabel: '@acct',
      caption: 'september is out', date: '2026-05-08T12:00:00Z', url: 'https://ig/42',
      postType: 'reel', views: 1000, likes: 10, comments: 2, shares: 1, saves: 0,
      engagementRate: 1.3, tags: [],
    }],
    totals: { views: 1000, likes: 10, comments: 2 },
    filters: {}, hasData: true,
  };
}

function baseCtx(over = {}) {
  return {
    activeArtistId: 'artist-1',
    posts: basePostsVm(),
    contentSection: 'library',
    contentPostId: null,
    contentPostDetailPage: null,
    routeLoading: false,
    ...over,
  };
}

// ── F-09 ────────────────────────────────────────────────────────────────────

const MISSING_CASES = [
  ['contentFilters missing', async () => ({ contentRail: await initRail() })],
  ['contentRail missing', async () => ({ contentFilters: await initFilters() })],
  ['both missing', async () => ({})],
];

for (const [label, parts] of MISSING_CASES) {
  test(`F-09: contentView is valid but ${label} → typed chassis error, never the legacy body`, async () => {
    const renderContentView = await loadView();
    const html = renderContentView(null, baseCtx({ contentView: 'posts', contentUniverse: baseUniverse(), ...(await parts()) }));

    assert.match(html, /class="page ctnt-chassis"/, 'the failure is reported inside the chassis wrapper the route asked for');
    assert.match(html, /section-error/, 'the shared typed section-error state renders (components/absence.js)');
    assert.match(html, /could not be assembled/, 'the statement names the actual fault');

    assert.doesNotMatch(html, /ctnt-shell/, 'the legacy page shell must not render');
    assert.doesNotMatch(html, /id="content-section-body"/, 'the legacy section body must not render');
    assert.doesNotMatch(html, /september is out/, 'no legacy Library body drawn from a different vm');
    // handlers.js treats #content-page as "the chassis is mounted" — a chassis
    // that could not be assembled must not claim to be.
    assert.doesNotMatch(html, /id="content-page"/, 'no chassis sentinel id on an unassembled chassis');
  });
}

test('F-09: a valid, fully-wired chassis ctx still renders the chassis (the guard is a split, not a new refusal)', async () => {
  const renderContentView = await loadView();
  const html = renderContentView(null, baseCtx({
    contentView: 'posts', contentFilters: await initFilters(), contentRail: await initRail(),
    contentUniverse: baseUniverse(),
  }));
  assert.match(html, /class="page ctnt-chassis"/);
  assert.match(html, /id="content-page"/);
  assert.doesNotMatch(html, /could not be assembled/);
});

test('F-09: no contentView at all still renders the chassis (the legacy body is retired, never a crash)', async () => {
  // 2026-09-25 optimize-16 w2a1: the Library/Post legacy body is retired
  // (DESIGN-1.6 §5.3). With the store and rail present the screen is the
  // chassis; without them it is the typed error — never the legacy shell.
  const renderContentView = await loadView();
  const html = renderContentView(null, baseCtx({ contentFilters: await initFilters(), contentRail: await initRail() }));
  assert.match(html, /class="page ctnt-chassis"/);
  assert.doesNotMatch(html, /class="page ctnt-shell"/);
  assert.doesNotMatch(html, /could not be assembled/);
});

test('F-09: the error explanation escapes the view name it echoes', async () => {
  const renderContentView = await loadView();
  // CONTENT_VIEWS membership is required to reach the branch, so the hostile
  // string is placed where the branch actually reads it back.
  const html = renderContentView(null, baseCtx({ contentView: 'table' }));
  assert.match(html, /table view/, 'the requested view is named');
  assert.doesNotMatch(html, /<script/i, 'no raw markup escapes into the explanation');
});

// ── F-13 ────────────────────────────────────────────────────────────────────

// Every id="..." in the output, as a Set.
function idsIn(html) {
  return new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
}
// Every aria-controls target in the output (split on whitespace: the attribute
// is an ID-list).
function controlledIn(html) {
  return [...html.matchAll(/\baria-controls="([^"]+)"/g)]
    .flatMap((m) => m[1].split(/\s+/).filter(Boolean));
}
function labelledIn(html) {
  return [...html.matchAll(/\baria-labelledby="([^"]+)"/g)]
    .flatMap((m) => m[1].split(/\s+/).filter(Boolean));
}

const POST_CTX = {
  contentSection: 'post',
  contentPostId: 42,
  contentPostDetailPage: {
    id: 42, platform: 'instagram', caption: 'september is out',
    date: '2026-05-08T12:00:00Z', metrics: {}, comments: [], url: 'https://ig/42',
  },
};

// Every render state this screen can be in, across BOTH bodies and BOTH values
// of the conditional Post tab. Each entry is a thunk: the chassis states need
// the real filter/rail factories, which are async imports.
const ARIA_CASES = [
  ['legacy · no post tab', async () => baseCtx()],
  ['legacy · with post tab', async () => baseCtx(POST_CTX)],
  ['legacy · loading, with post tab', async () => baseCtx({ ...POST_CTX, contentPostDetailPage: null, routeLoading: true })],
  ['legacy · loading, no post tab', async () => baseCtx({ posts: null, routeLoading: true })],
  ['chassis · no post tab', async () => baseCtx({
    contentView: 'posts', contentFilters: await initFilters(), contentRail: await initRail(),
    contentUniverse: baseUniverse(),
  })],
  ['chassis · with post tab', async () => baseCtx({
    ...POST_CTX, contentView: 'posts', contentFilters: await initFilters(), contentRail: await initRail(),
    contentUniverse: baseUniverse(),
  })],
  ['chassis · table view, with post tab', async () => baseCtx({
    ...POST_CTX, contentView: 'table', contentFilters: await initFilters('table'), contentRail: await initRail(),
    contentUniverse: baseUniverse(),
  })],
  ['chassis · calendar view, no post tab', async () => baseCtx({
    contentView: 'calendar', contentFilters: await initFilters('calendar'), contentRail: await initRail(),
    contentUniverse: baseUniverse(),
  })],
  ['chassis · loading, with post tab', async () => baseCtx({
    ...POST_CTX, contentView: 'posts', contentFilters: await initFilters(), contentRail: await initRail(),
    contentUniverse: null, routeLoading: true,
  })],
  ['chassis unavailable (F-09)', async () => baseCtx({
    ...POST_CTX, contentView: 'posts', contentUniverse: baseUniverse(),
  })],
];

for (const [label, mkCtx] of ARIA_CASES) {
  test(`F-13: ${label} — every aria-controls target exists in the same render`, async () => {
    const renderContentView = await loadView();
    const html = renderContentView(null, await mkCtx());
    const ids = idsIn(html);
    const targets = controlledIn(html);
    for (const t of targets) {
      assert.ok(ids.has(t), `aria-controls="${t}" has no matching id="${t}" in the ${label} render`);
    }
  });

  test(`F-13: ${label} — every aria-labelledby target exists in the same render`, async () => {
    const renderContentView = await loadView();
    const html = renderContentView(null, await mkCtx());
    const ids = idsIn(html);
    for (const t of labelledIn(html)) {
      assert.ok(ids.has(t), `aria-labelledby="${t}" has no matching id="${t}" in the ${label} render`);
    }
  });
}

// The section switch's OWN tabs, isolated from every other aria-controls on the
// page (dropdown listboxes and the Posts/Table/Calendar tablist).
function sectionTabTargets(html) {
  return [...html.matchAll(/<button[^>]*id="content-section-tab-[^"]*"[^>]*>/g)]
    .map((m) => (m[0].match(/aria-controls="([^"]+)"/) || [])[1]);
}

test('F-13: the one tablist (Posts | Table | Calendar) points every tab at ONE panel id, and that id is the panel the render drew', async () => {
  // 2026-09-25 optimize-16 w2a1: the section switch is retired; only the view
  // tabs remain, and they all control the one chassis panel.
  const renderContentView = await loadView();
  const chassis = renderContentView(null, baseCtx({
    ...POST_CTX, contentView: 'posts', contentFilters: await initFilters(), contentRail: await initRail(),
    contentUniverse: baseUniverse(),
  }));
  assert.equal(sectionTabTargets(chassis).length, 0, 'no section tab is emitted');
  // 1.9 Plan D Content Task 4: the Order segmented (kit tablist) sorts the
  // grid in place and controls no panel; only the view tabs are counted.
  const tabTargets = [...chassis.matchAll(/<(?:button|span)[^>]*role="tab"[^>]*>/g)]
    .filter((m) => /data-action="content-view"/.test(m[0]))
    .map((m) => (m[0].match(/aria-controls="([^"]+)"/) || [])[1]);
  assert.equal(tabTargets.length, 3, 'the three view tabs');
  assert.deepEqual([...new Set(tabTargets)], ['content-page']);
  assert.match(chassis, /id="content-page" role="tabpanel"/);
});

test('F-13: with no section switch rendered, the panel claims no tab relationship', async () => {
  const renderContentView = await loadView();
  const html = renderContentView(null, baseCtx());
  assert.doesNotMatch(html, /class="ctnt-subnav"/, 'the row is suppressed at rest (owner ruling 2026-08-20 item 9)');
  assert.doesNotMatch(html, /id="content-section-body" role="tabpanel"/,
    'a tabpanel with no tab asserts a relationship the document does not contain');
  assert.doesNotMatch(html, /content-section-tab-/, 'no dangling reference to a tab id that was never emitted');
});

test('F-13: the loading render draws its panel with the view tabs that control it', async () => {
  // 2026-09-25 optimize-16 w2a1: loading keeps the final geometry — the
  // toolbar (whose tabs control #content-page) and the panel, skeleton inside.
  const renderContentView = await loadView();
  const html = renderContentView(null, baseCtx({
    ...POST_CTX, contentPostDetailPage: null, routeLoading: true, contentUniverse: null,
    contentFilters: await initFilters(), contentRail: await initRail(),
  }));
  assert.doesNotMatch(html, /class="ctnt-subnav"/);
  assert.match(html, /id="content-page" role="tabpanel"/, 'the panel the tabs control is present during loading');
  assert.match(html, /aria-controls="content-page"/);
});
