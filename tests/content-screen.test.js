'use strict';

// tests/content-screen.test.js — Content screen (S6-C0, D1:
// docs/v5-redesign/S6-CONTENT-DECISIONS.md) view + wiring tests.
//
// Mirrors the conventions of tests/data-screen.test.js and
// tests/music-screen.test.js: node:test + node:assert/strict, ESM dynamic
// import via file:// URL, pure HTML-string assertions.
//
// Covers:
//   A) pill rendering — Library/Comments always present, conditional Post
//      pill only when contentPostId is set (truncated + escaped label).
//   B) lazy Comments trigger fires once (contentCommentsSeen flips true on
//      first open, stays true on repeat opens — the "fires once" contract).
//   C) disjointness pin — attribution-tag-post / open-post-detail registered
//      exactly once each in this screen's own merged action map (no
//      accidental double-registration of the two suspects the brief flagged).
//   D) populated fixture — all THREE sections (library/comments/post) render
//      under a realistic VM without crashing (DESIGN-SPEC §6 "mandatory
//      populated fixture" bar, mirrors data-screen.test.js's own coverage).
//   E) XSS — hostile strings across every section are escaped.
//   F) S6-C3: FB reaction three-state honesty ladder (adapter + view, all
//      three states + the non-Facebook no-op + the all-zero/null degrade).
//   G) S6-C3: G3 drill — engagement (top comment) → comment thread, wired via
//      drillTo(bypassNavigate) into the conditional Post pill.
//   H) S6-C3: XSS torture over comment-intel text — hostile authors/text,
//      emoji, RTL — the comment-intel body is real user-generated fan text,
//      the hostile-input norm this codebase's escaping law exists for.

const test = require('node:test');
// ── toast spy ────────────────────────────────────────────────────────────────
// The legacy `ctx.notice = { kind, text }` write channel migrated to direct
// core/toast.js showToast() calls; tests observe notifications through the
// __SA_TOAST_SPY__ test seam (see renderer/social/core/toast.js) instead of
// reading ctx.notice.
const _toasts = [];
globalThis.__SA_TOAST_SPY__ = (t) => { _toasts.push(t); };
require('node:test').beforeEach(() => { _toasts.length = 0; });
const lastToast = () => (_toasts.length ? _toasts[_toasts.length - 1] : null);

const assert = require('node:assert/strict');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const VIEW_PATH = 'file://' + path.join(ROOT, 'renderer', 'social', 'screens', 'content', 'view.js');
const HANDLERS_PATH = 'file://' + path.join(ROOT, 'renderer', 'social', 'screens', 'content', 'handlers.js');
// TASK 4-TESTS: index.js's side-effecting registerScreen() call — the pill
// rail's new home (subbar(ctx)) lives there now, mirroring
// tests/music-screen.test.js's own INDEX_PATH/getScreen convention.
const INDEX_PATH = 'file://' + path.join(ROOT, 'renderer', 'social', 'screens', 'content', 'index.js');
const SCREENS_PATH = 'file://' + path.join(ROOT, 'renderer', 'social', 'core', 'screens.js');

async function loadView() {
  const mod = await import(VIEW_PATH);
  return mod.renderContentView;
}

// 2026-09-25 optimize-16 w2a1 — Content's Library pill and conditional Post
// pill are UNROUTED (DESIGN-1.6 §5.3: one toolbar over Posts | Table |
// Calendar; a post opens in the Posts workspace). Exactly as the Comments pane
// before them (owner ruling 2026-08-20 item 9), the modules stay in the tree
// and every body assertion below keeps running, against the modules DIRECTLY:
// this helper composes them the way the retired pill rendered them.
async function loadLegacyPills() {
  const lib = await import('file://' + path.join(ROOT, 'renderer', 'social', 'screens', 'content', 'library', 'view.js'));
  const post = await import('file://' + path.join(ROOT, 'renderer', 'social', 'screens', 'content', 'post', 'view.js'));
  const extras = await import('file://' + path.join(ROOT, 'renderer', 'social', 'screens', 'content', 'post-extras.js'));
  const cv = await import('file://' + path.join(ROOT, 'renderer', 'social', 'screens', 'content', 'comments-view.js'));
  return (vm, ctx) => {
    if (ctx.contentSection === 'post' && ctx.contentPostId) {
      const c = { ...ctx, postDetailSort: ctx.contentPostDetailSort || 'top', postDetailOrigin: ctx.contentPostDetailOrigin || { route: 'content', label: 'Library' }, postDetailVsTypical: ctx.contentPostDetailVsTypical || null };
      const body = post.renderPostDetailView(ctx.contentPostDetailPage, c, {
        headerExtras: extras.renderMetricHeaderExtras(ctx.contentPostDetailPage, c),
        reactionLadder: cv.renderReactionLadder(ctx.contentReactionLadder),
      });
      return body + extras.renderEvidenceExpandable(ctx.contentPostDetailPage, c) + extras.renderCohortComparison(ctx.contentCohortComparison, c);
    }
    return lib.renderPostsView(ctx.posts, ctx);
  };
}

async function loadHandlers() {
  return import(HANDLERS_PATH);
}

// OWNER RULING 2026-08-20 item 9 — Comments is UNROUTED from the Content
// screen, but screens/content/comments-view.js is deliberately left in the tree
// so the pane is recoverable. Every comment-body assertion below therefore
// stays, exercised against the module DIRECTLY instead of through
// renderContentView (which no longer mounts it). Not one clause is dropped:
// the pane must still be correct on the day it is re-routed, and that is
// exactly what these tests are for.
async function loadCommentIntelBody() {
  const mod = await import('file://' + path.join(ROOT, 'renderer', 'social', 'screens', 'content', 'comments-view.js'));
  return (intel, ctx) => mod.renderCommentIntelBody(intel, ctx || baseCtx({}));
}

function basePostsVm(overrides = {}) {
  return {
    posts: [
      {
        id: 42, platform: 'instagram', basePlatform: 'instagram', accountLabel: '@eliasthorneiii',
        profileUrl: 'https://instagram.com/eliasthorneiii', caption: 'september is out',
        date: '2026-05-08T12:00:00Z', url: 'https://ig/42', postType: 'reel',
        likes: 3635, comments: 44, views: 25900, engagementRate: 14.2, typicalMultiple: 2.1,
      },
    ],
    summary: [
      { label: 'Posts', value: '1' },
      { label: 'Total views', value: '25.9K' },
      { label: 'Avg engagement', value: '14.2%' },
      { label: 'Top post', value: 'september is out' },
    ],
    total: 1,
    loadedCount: 1,
    filter: { platform: [], type: null, sort: 'recent', range: 0, q: null, viewMode: 'list' },
    ...overrides,
  };
}

function basePostDetailVm(overrides = {}) {
  return {
    id: 42, platform: 'instagram', basePlatform: 'instagram', platformName: 'Instagram',
    typeLabel: 'Reel', coverUrl: null, caption: 'september is out',
    publishedAt: '2026-05-08T12:00:00Z', publishedLabel: 'May 8, 2026', url: 'https://ig/42',
    metrics: [
      { label: 'Views', value: '25,900' },
      { label: 'Likes', value: '3,635' },
      { label: 'Comments', value: '44' },
      { label: 'Engagement', value: '14.2%' },
    ],
    imported: null,
    chart: { hasData: false, xLabels: [], series: [] },
    comments: [],
    commentCount: 0,
    commentsShown: 0,
    sort: 'top',
    insights: [],
    creativeState: null,
    promo: null,
    ...overrides,
  };
}

function baseCommentIntelVm(overrides = {}) {
  return {
    accountId: 'artist-1',
    windowDays: 90,
    hasAnyData: true,
    // FIX-WAVE: the volume VM now also carries the Movement facts and the
    // Evidence counts the chart was missing (it was Level-only — a line and a
    // bare total). `movement` is null here on purpose for the base fixture's
    // 3-day window: the adapter refuses to split a window shorter than 4
    // observed days, so the view renders the Level alone rather than a
    // half-statement. The dedicated test below supplies a splittable window.
    volume: {
      hasTrend: true,
      xLabels: ['May 1', 'May 2', 'May 3'],
      points: [4, 9, 2],
      totalInWindow: 15,
      observedDays: 3,
      firstDayLabel: 'May 1',
      lastDayLabel: 'May 3',
      movement: null,
    },
    topComments: [
      { id: 1, postId: 42, platform: 'instagram', platformName: 'Instagram', author: 'fan_one', text: 'love this track', likes: 12, replies: 2, postedAt: '2026-05-08T00:00:00Z', postedLabel: '2d ago', drillable: true },
      { id: 2, postId: null, platform: 'facebook', platformName: 'Facebook', author: 'fan_two', text: 'when is the next single', likes: null, replies: null, postedAt: null, postedLabel: null, drillable: false },
    ],
    platformGroups: [
      { platform: 'instagram', platformName: 'Instagram', comments: [
        { id: 1, postId: 42, platform: 'instagram', platformName: 'Instagram', author: 'fan_one', text: 'love this track', likes: 12, replies: 2, postedAt: '2026-05-08T00:00:00Z', postedLabel: '2d ago', drillable: true },
      ] },
      { platform: 'facebook', platformName: 'Facebook', comments: [
        { id: 2, postId: null, platform: 'facebook', platformName: 'Facebook', author: 'fan_two', text: 'when is the next single', likes: null, replies: null, postedAt: null, postedLabel: null, drillable: false },
      ] },
    ],
    repeatCommenters: [
      { author: 'fan_one', count: 4, platforms: ['instagram', 'tiktok'], lastSeenLabel: '1d ago' },
    ],
    replyStats: { withReplies: 3, totalWithReplyData: 10, note: 'Reply counts are only available for 10 of 15 comments — coverage varies by platform.' },
    totals: { comments: 15, postsWithComments: 3 },
    ...overrides,
  };
}

function baseCtx(extra = {}) {
  return {
    artistName: 'Test Artist',
    activeArtistId: 'artist-1',
    workspace: { artists: [{ id: 'artist-1', name: 'Test Artist' }] },
    contentSection: 'library',
    contentPostId: null,
    contentPostDetailPage: null,
    contentPostDetailSort: 'top',
    contentPostDetailOrigin: null,
    contentPostDetailVsTypical: null,
    contentCommentsSeen: false,
    contentCommentsIntel: null,
    contentReactionLadder: null,
    // S6-C4 (D4): cohort-comparison VM + the Evidence expandable's
    // open/closed toggle + the shell-level Compare Tray pin set (already
    // defaulted here so every existing test above keeps working unchanged —
    // the new sections all no-op on these defaults).
    contentCohortComparison: null,
    contentEvidenceOpen: false,
    comparePins: [],
    posts: basePostsVm(),
    currentArtist: 'Test Artist',
    releaseOptionsForTagPicker: [],
    personaOptions: [],
    selectedPersonaId: null,
    mediaCache: {},
    ...extra,
  };
}

function baseCohortComparisonVm(overrides = {}) {
  // Cross-platform same-post VM shape (owner ruling 2026-07-13): the chart
  // compares THIS post against its own copies on other platforms.
  return {
    status: 'ready', postCount: 2, platforms: ['Instagram', 'TikTok'], spanDays: 0, omittedMateCount: 0,
    chart: {
      hasData: true,
      focal: { points: [2.1, 4.5, 6.0], xFracs: [0, 0.5, 1], color: 'var(--accent)', name: 'This post (Instagram)' },
      band: [{ points: [1.0, 2.0, 3.0], xFracs: [0, 0.5, 1], color: 'var(--text-3)', name: 'TikTok · May 5', caption: 'same clip', postId: 43 }],
      yMax: 8, yTicks: [0, 4, 8], yFmt: (v) => `${v}%`, maxOffset: 6,
    },
    ...overrides,
  };
}

// ── A) Section switch rendering ─────────────────────────────────────────────
//
// TASK 4-JS (overnight-shell unit 4) originally moved the Library/Comments/
// conditional-Post pill rail OUT of the page body into the topbar subbar
// (screens/content/index.js's registered subbar(ctx) selector). OSB-2/FR-12
// (owner ruling, 2026-08-18 ~13:xx, docs/v5-redesign/PORT-CAMPAIGN/
// BRIEF-PREAMBLE.md: "in-body section switches WIN, the shell subbar retires
// on every screen that has an in-body equivalent") retired that topbar
// subbar A SECOND TIME in favor of an in-body switch — screens/content/
// view.js's `_renderSectionSwitch` (`.ctnt-subnav`), ported verbatim from
// Music's own `.mus-subnav` precedent (screens/music/view.js's `_subnav()`)
// — mirroring how Music's OWN topbar subbar is retired in favor of its
// in-body `.mus-subnav` xtabs (see tests/music-screen.test.js's own
// "subbar(ctx) is a function that always returns null" test). Unlike Music,
// which dispatches a differently-named action from its in-body switch
// (`music-subnav-select`, to dodge this file's own then-frozen pin on
// `music-section-set`), Content's in-body switch reuses the SAME
// `content-section-set` action the original pre-TASK-4-JS pill rail used —
// index.js's own header comment on `subbar(ctx)` records this explicitly.
//
// The three tests below replace the three that pinned the retired topbar
// subbar(ctx) contract ("registers a subbar(ctx) selector…" + "the page body
// no longer renders…" + "the Post segment label is truncated…"): a positive
// contract test for the in-body switch's segments/active-marker/conditional-
// Post/skeleton-fallback behavior (equal-strength transcription of the
// retired subbar(ctx) contract test, now proven through the real rendered
// HTML instead of a subbar(ctx) return value), a subbar(ctx)-is-always-null
// test (mirrors Music's own FR-12 transcription verbatim), and a dedicated
// truncation test read off the rendered switch.

// Parses screens/content/view.js's `_renderSectionSwitch` output
// (`<button … id="content-section-tab-{id}" … data-value="{id}" …
// aria-selected="{bool}">{label}</button>`) in DOM order — the in-body
// equivalent of shell-subbar-active-marker.test.js's own `renderedSegments`
// helper for the (now-retired-for-Content) topbar subbar markup.
function renderedSectionSwitchTabs(html) {
  return [...html.matchAll(
    /<button type="button" class="tab" role="tab" id="content-section-tab-[^"]+"[^>]*data-value="([^"]+)"[^>]*aria-selected="(true|false)">([^<]*)<\/button>/g,
  )].map((m) => ({ id: m[1], active: m[2] === 'true', label: m[3] }));
}

// AMENDED for OWNER RULING 2026-08-20 item 9 ("Comments can be removed so we can
// shift the whole nav page up for that"). Comments is unrouted from this screen
// and, with it gone, Library is the only PERMANENT segment — so the row itself
// only renders when the conditional Post segment makes it a real two-option
// switch. Every clause of the pre-ruling test survives below, restated against
// the new truth rather than deleted: the no-artist case, the action name, the
// segment set and its active marker, the conditional Post segment's own caption
// label, and the skeleton's static "Post" fallback. The one NEW clause is the
// at-rest suppression, which is the behaviour the ruling actually bought.
test('view: the in-body section switch (.ctnt-subnav) is retired in every state — a post opens in the Posts workspace (DESIGN-1.6 §5.3)', async () => {
  // 2026-09-25 optimize-16 w2a1: the Library | Post switch pinned here is retired; the one
  // view switch is Posts | Table | Calendar in the toolbar.
  const renderContentView = await loadView();
  const withChassis = (extra) => baseCtx({ contentFilters: null, contentRail: null, ...extra });
  const { initContentFilters } = await import('file://' + path.join(ROOT, 'renderer', 'social', 'screens', 'content', 'filters.js'));
  const { initContentRail } = await import('file://' + path.join(ROOT, 'renderer', 'social', 'screens', 'content', 'rail.js'));
  for (const extra of [{ activeArtistId: null }, { contentSection: 'library' }, { contentSection: 'post', contentPostId: 42, contentPostDetailPage: basePostDetailVm() }]) {
    const html = renderContentView(null, withChassis({ ...extra, contentFilters: initContentFilters(), contentRail: initContentRail() }));
    assert.doesNotMatch(html, /class="ctnt-subnav"/);
    assert.deepEqual(renderedSectionSwitchTabs(html), []);
    assert.doesNotMatch(html, /data-value="comments"/);
    // 1.9 Plan D Content Task 1: the one view switch is the kit segmented in the page head.
    assert.match(html, /role="tablist" aria-label="Content view"/, 'the one view switch renders');
    assert.doesNotMatch(html, /id="content-xtabs"/);
  }
});

// A persisted contentSection:'comments' from a session before the ruling must
// resolve to Library, never mount a body with no control to leave it.
test('view: a persisted contentSection of "comments" resolves to Library (owner ruling 2026-08-20 item 9)', async () => {
  const renderContentView = await loadView();
  const html = renderContentView(null, baseCtx({ contentSection: 'comments' }));
  assert.doesNotMatch(html, /class="ctnt-subnav"/, 'no row — the reader is on Library');
  assert.doesNotMatch(html, /cmi-body/, 'the comment-intel body is not mounted');
});

// The pill rail's topbar-subbar home is retired outright (OSB-2/FR-12) —
// screens/content/index.js's subbar(ctx) is KEPT as a function (never
// removed, per that file's own header comment) so layout/shell.js's
// `renderSubbar()` (`if (!subbar) return '';`) renders nothing for Content,
// but it always returns null now, for every ctx shape, including the ones
// that used to produce live Library/Comments/conditional-Post segments under
// the once-current (TASK 4-JS) contract. Mirrors tests/music-screen.test.js's
// own "subbar(ctx) is a function that always returns null" transcription
// verbatim.
test('screens/content/index.js: subbar(ctx) is a function that always returns null (OSB-2/FR-12 — the topbar subbar retired a second time, in favor of the in-body .ctnt-subnav switch)', async () => {
  await import(INDEX_PATH);
  const { getScreen } = await import(SCREENS_PATH);
  const screen = getScreen('content');
  assert.ok(screen, 'content must be registered');
  assert.strictEqual(typeof screen.subbar, 'function', 'subbar is kept as a function, not removed outright');

  // No active artist → no subbar at all (matches layout/shell.js's
  // renderSubbar() no-op-on-falsy contract).
  assert.strictEqual(screen.subbar({ activeArtistId: null }), null);
  assert.strictEqual(screen.subbar(null), null, 'must not throw on a missing ctx');

  // No post open: under the retired contract this used to produce
  // Library+Comments segments. It must now be null.
  const noPost = screen.subbar({ activeArtistId: 'artist-1', contentSection: 'library', contentPostId: null });
  assert.strictEqual(noPost, null, 'an ordinary Library/Comments ctx must not resurrect the retired segment rail');

  // A post open: under the retired contract this used to add a conditional
  // Post segment labeled with the post's own caption. It must now be null
  // too — an open post does not special-case the ruling.
  const withPost = screen.subbar({
    activeArtistId: 'artist-1', contentSection: 'post',
    contentPostId: 42, contentPostDetailPage: basePostDetailVm(),
  });
  assert.strictEqual(withPost, null, 'a post being open must not resurrect the retired segment rail either');
});

// The old truncation contract (POST_PILL_LABEL_MAX = 24 chars + ellipsis)
// lived inside subbar(ctx)'s own segment label field; OSB-2/FR-12 moves the
// SAME constant and the SAME `_truncatePostLabel` helper into
// screens/content/view.js's `_renderSectionSwitch` (see that file's own
// header comment) rather than deleting it — unlike Music's Release segment,
// Content's conditional Post segment survives the retirement, just in-body
// now, so the truncation behavior is read off the rendered switch instead of
// a subbar(ctx) return value.
test('view: no Post segment label is ever rendered, whatever the caption (the section switch is retired)', async () => {
  // 2026-09-25 optimize-16 w2a1: the truncated Post segment label went with the switch.
  const renderContentView = await loadView();
  const { initContentFilters } = await import('file://' + path.join(ROOT, 'renderer', 'social', 'screens', 'content', 'filters.js'));
  const { initContentRail } = await import('file://' + path.join(ROOT, 'renderer', 'social', 'screens', 'content', 'rail.js'));
  const html = renderContentView(null, baseCtx({
    contentSection: 'post', contentPostId: 42, contentFilters: initContentFilters(), contentRail: initContentRail(),
    contentPostDetailPage: basePostDetailVm({ caption: 'a'.repeat(60) }),
  }));
  assert.equal(renderedSectionSwitchTabs(html).length, 0);
  assert.doesNotMatch(html, /a{23}…/);
});







// ── FIX-WAVE: THE TRACE on the Comment-volume chart ─────────────────────────
//
// The confirmed finding: this chart rendered Level only — a line plus
// `${total} comments in this window` — with no Movement statement and no
// Evidence/provenance door, while the sibling cohort chart in the same unit
// had both. GROUND-TRUTH-DIGEST §2.12 makes the 4-part Movement statement
// "inseparable" and Q11 → A requires one provenance inspect affordance per
// chart.






test('view: a persisted contentSection of "post" (with or without an open post) resolves to the Content screen, never a crash', async () => {
  // 2026-09-25 optimize-16 w2a1: 'post' is not a section any more; it resolves to the screen.
  const renderContentView = await loadView();
  const { resolveContentSection } = await import(VIEW_PATH);
  assert.equal(resolveContentSection('post', false), 'library');
  assert.equal(resolveContentSection('post', true), 'library');
  const { initContentFilters } = await import('file://' + path.join(ROOT, 'renderer', 'social', 'screens', 'content', 'filters.js'));
  const { initContentRail } = await import('file://' + path.join(ROOT, 'renderer', 'social', 'screens', 'content', 'rail.js'));
  const html = renderContentView(null, baseCtx({ contentSection: 'post', contentPostId: null, contentFilters: initContentFilters(), contentRail: initContentRail() }));
  assert.match(html, /class="page ctnt-chassis"/);
  assert.doesNotMatch(html, /data-value="post"/);
});

test('view: routeLoading with no universe yet draws the final geometry — the toolbar and skeleton cards, never a blank', async () => {
  // 2026-09-25 optimize-16 w2a1: the loading state is the Posts workspace's own skeleton at
  // its final geometry (§5.3 States), not the shared route skeleton.
  const renderContentView = await loadView();
  const { initContentFilters } = await import('file://' + path.join(ROOT, 'renderer', 'social', 'screens', 'content', 'filters.js'));
  const { initContentRail } = await import('file://' + path.join(ROOT, 'renderer', 'social', 'screens', 'content', 'rail.js'));
  await import(INDEX_PATH);
  const html = renderContentView(null, baseCtx({ contentUniverse: null, routeLoading: true, contentFilters: initContentFilters(), contentRail: initContentRail() }));
  assert.match(html, /id="content-tbar"/);
  // 1.9 Task 7: the kit's static tiles (K17), shown after the kit's own hold.
  assert.match(html, /class="kit-skel kit-skel--tile" data-skel-delay/);
  assert.match(html, /aria-busy="true"/);
});

test('view: stale-while-revalidate — routeLoading keeps the loaded universe on screen (S5-FIX-2 lesson)', async () => {
  // 2026-09-25 optimize-16 w2a1: restated against the Posts workspace.
  const renderContentView = await loadView();
  const { initContentFilters } = await import('file://' + path.join(ROOT, 'renderer', 'social', 'screens', 'content', 'filters.js'));
  const { initContentRail } = await import('file://' + path.join(ROOT, 'renderer', 'social', 'screens', 'content', 'rail.js'));
  const { contentWindows } = await import('file://' + path.join(ROOT, 'renderer', 'social', 'adapters', 'content-adapter.js'));
  await import(INDEX_PATH);
  const post = { id: 0, postId: 42, d: '2026-05-08', prec: 'exact', publishedAt: '2026-05-08T17:00:00Z', pk: 'instagram', bp: 'instagram', handle: 'eliasthorneiii', caption: 'september is out', type: 'reel', typeLabel: 'Reel', cat: 'reel', url: 'https://ig/42', cover: null, views: 25900, likes: 3635, comments: 44, shares: null, saves: null, capturedAt: '2026-05-18T12:00:00Z', capDay: '2026-05-18', history: [], groupId: null, captionMissing: false, hasMetrics: true };
  const vm = { ok: true, accountId: 'artist-1', posts: [post], accounts: ['instagram'], handles: { instagram: 'eliasthorneiii' }, personas: [], personaOf: {}, types: ['Reel'], anchor: '2026-05-18', windows: contentWindows('2026-05-18'), win: { from: '2026-05-08', to: '2026-05-08' }, complete: true, hidden: 0, total: 1 };
  const html = renderContentView(null, baseCtx({ routeLoading: true, contentUniverse: vm, contentFilters: initContentFilters(), contentRail: initContentRail() }));
  assert.doesNotMatch(html, /ctnt-card--sk/);
  assert.match(html, /september is out/);
});

// ── B) Lazy Comments trigger fires once (stale-guarded first-open) ─────────

// AMENDED for OWNER RULING 2026-08-20 item 9. This pinned the lazy first-open
// Comments fetch; Comments is unrouted, so the equal-strength replacement pins
// that the action REFUSES it — same two call shapes, opposite expectation, and
// the no-fetch guarantee is now stated positively rather than implied.
test('handlers: content-section-set is inert for "comments" — the section switch is retired, the reader stays on the one Content screen', async () => {
  // 2026-09-25 optimize-16 w2a1: a stale dispatch of the retired switch never changes the
  // section and never re-renders (was: content-section-set refuses "comments").
  const { actions } = await loadHandlers();
  let renders = 0;
  const ctx = baseCtx({ _render: () => { renders += 1; } });
  const target = { getAttribute: (k) => (k === 'data-value' ? 'comments' : null) };
  actions['content-section-set'](target, ctx);
  actions['content-section-set'](target, ctx);
  assert.strictEqual(ctx.contentSection, 'library');
  assert.notStrictEqual(ctx.contentCommentsSeen, true);
  assert.strictEqual(renders, 0);
});

test('handlers: content-section-set is inert for "post" — the section switch is retired, the reader stays on the one Content screen', async () => {
  // 2026-09-25 optimize-16 w2a1: a stale dispatch of the retired switch never changes the
  // section and never re-renders (was: content-section-set to "post" is a no-op when no post is open).
  const { actions } = await loadHandlers();
  let renders = 0;
  const ctx = baseCtx({ _render: () => { renders += 1; } });
  const target = { getAttribute: (k) => (k === 'data-value' ? 'post' : null) };
  actions['content-section-set'](target, ctx);
  actions['content-section-set'](target, ctx);
  assert.strictEqual(ctx.contentSection, 'library');
  assert.notStrictEqual(ctx.contentCommentsSeen, true);
  assert.strictEqual(renders, 0);
});

test('handlers: content-section-set is inert for "post-open" — the section switch is retired, the reader stays on the one Content screen', async () => {
  // 2026-09-25 optimize-16 w2a1: a stale dispatch of the retired switch never changes the
  // section and never re-renders (was: content-section-set to "post" switches when a post IS open).
  const { actions } = await loadHandlers();
  let renders = 0;
  const ctx = baseCtx({ contentPostId: 42, _render: () => { renders += 1; } });
  const target = { getAttribute: (k) => (k === 'data-value' ? 'post' : null) };
  actions['content-section-set'](target, ctx);
  actions['content-section-set'](target, ctx);
  assert.strictEqual(ctx.contentSection, 'library');
  assert.notStrictEqual(ctx.contentCommentsSeen, true);
  assert.strictEqual(renders, 0);
});

test('handlers: content-section-set is inert for "bogus" — the section switch is retired, the reader stays on the one Content screen', async () => {
  // 2026-09-25 optimize-16 w2a1: a stale dispatch of the retired switch never changes the
  // section and never re-renders (was: content-section-set ignores an unknown section value).
  const { actions } = await loadHandlers();
  let renders = 0;
  const ctx = baseCtx({ _render: () => { renders += 1; } });
  const target = { getAttribute: (k) => (k === 'data-value' ? 'bogus' : null) };
  actions['content-section-set'](target, ctx);
  actions['content-section-set'](target, ctx);
  assert.strictEqual(ctx.contentSection, 'library');
  assert.notStrictEqual(ctx.contentCommentsSeen, true);
  assert.strictEqual(renders, 0);
});

// ── C) Disjointness pin ──────────────────────────────────────────────────────

test('handlers: attribution-tag-post is registered exactly once in this screen\'s merged action map', async () => {
  const { actions } = await loadHandlers();
  assert.strictEqual(typeof actions['attribution-tag-post'], 'function');
  // Object.keys on a plain object can never contain a duplicate string key —
  // this assertion is the honest form of "registered exactly once": the spread
  // merge in handlers.js can only ever leave ONE 'attribution-tag-post' entry
  // in the resulting actions object, by construction. What we additionally
  // pin here is that IT'S PRESENT (not accidentally dropped by the dedup).
  const count = Object.keys(actions).filter((k) => k === 'attribution-tag-post').length;
  assert.strictEqual(count, 1);
});

test('handlers: this screen\'s OWN action map carries open-post/open-post-detail as openPostInContent (global), but omits post-detail-sort (route-scoped only)', async () => {
  const { actions } = await loadHandlers();
  // S6-C5 (THE SWAP): open-post/open-post-detail are assigned directly onto
  // this screen's own flat `actions` object (see the registerActions() call
  // site's own comment for why they must be GLOBAL, not route-scoped —
  // Today's surge cards fire them from state.route === 'today'). Only
  // post-detail-sort stays out of this map, registered via
  // registerRouteActions('content', …) instead — asserted below via
  // getRegisteredAction in the sibling tests.
  assert.strictEqual(typeof actions['open-post-detail'], 'function');
  assert.strictEqual(typeof actions['open-post'], 'function');
  assert.strictEqual(actions['open-post'], actions['open-post-detail'], 'both alias the same openPostInContent function');
  assert.strictEqual(actions['post-detail-sort'], undefined);
});

test('handlers: open-post / open-post-detail are GLOBAL (reachable from any route — Today\'s surge cards need this), post-detail-sort is route-scoped for \'content\' only', async () => {
  const { getRegisteredAction } = await import('file://' + path.join(ROOT, 'renderer', 'social', 'core', 'events.js'));
  await loadHandlers();
  // S6-C5 (THE SWAP): unlike post-detail-sort, open-post/open-post-detail
  // must be reachable from ANY route, not just 'content' — adapters/
  // surge-adapter.js's buildSurgeItems() emits data-action="open-post-detail"
  // on Today's own "surge" signal cards, which fire while state.route ===
  // 'today'. A route-scoped-only registration would leave that click dead
  // the instant post-detail's own former (dormant-but-real, pre-C5) global
  // registration is deleted — mirrors screens/music/release/handlers.js's
  // own openRelease(), also global, also fired from Today's "release" surge
  // cards. Verified from a non-'content' route AND with no route at all.
  const openPostGlobal = getRegisteredAction('open-post');
  const openPostDetailGlobal = getRegisteredAction('open-post-detail');
  const openPostDetailFromToday = getRegisteredAction('open-post-detail', 'today');
  assert.strictEqual(typeof openPostGlobal, 'function');
  assert.strictEqual(typeof openPostDetailGlobal, 'function');
  assert.strictEqual(typeof openPostDetailFromToday, 'function');
  assert.strictEqual(openPostDetailGlobal, openPostDetailFromToday, 'the global entry IS the one Today\'s surge cards resolve to');
  // post-detail-sort stays narrower: it's a <select> inside the post-detail
  // body itself, only ever rendered under Content's own Post pill, so it has
  // no cross-screen caller and keeps the route-scoped-only registration.
  assert.strictEqual(getRegisteredAction('post-detail-sort'), undefined);
  const sortAction = getRegisteredAction('post-detail-sort', 'content');
  assert.strictEqual(typeof sortAction, 'function');
  // Firing 'open-post' (from ANY route, e.g. Today's surge card) sets
  // Content's OWN contentPostId (never the global currentPostId/
  // postDetailPage router.js's preamble now unconditionally nulls) and
  // drills to route 'content'.
  // 2026-09-25 optimize-16 w2a1: the post opens IN the Posts workspace —
  // it is selected (contentSel) and revealed (contentSelReveal: the loader
  // pages and widens the window until it is in view); there is no Post pill.
  const ctx = baseCtx({ route: 'today', drillStack: [] });
  const target = { dataset: { postId: '99', vsTypical: '×2.1' } };
  openPostGlobal(target, ctx);
  assert.strictEqual(ctx.contentSel, 99);
  assert.strictEqual(ctx.contentSelReveal, 99);
  assert.strictEqual(ctx.route, 'content');
  assert.strictEqual(ctx.contentSection, 'library');
  assert.strictEqual(ctx.contentView, 'posts');
  assert.strictEqual(ctx.contentFilters.view, 'posts');
});

test('handlers (S6-C5, THE SWAP): post-detail-sort has no global fallback at all — a lookup scoped to a retired route name resolves to undefined, not a dormant global', async () => {
  const { getRegisteredAction } = await import('file://' + path.join(ROOT, 'renderer', 'social', 'core', 'events.js'));
  await loadHandlers();
  // Pre-C5, 'post-detail-sort' had a dormant-but-real global registration
  // (screens/post-detail/index.js's own registerActions() call) that a
  // lookup scoped to the (now nonexistent) 'posts'/'post-detail' route
  // strings would still resolve. At C5 that source index.js is DELETED (not
  // relocated): screens/content/handlers.js filters the key out of its own
  // spread (see that file's header comment) and content/post/handlers.js —
  // the relocated former post-detail/handlers.js — never calls
  // registerActions() itself, so there is genuinely no global fallback left
  // for this ONE action (unlike open-post/open-post-detail, which — per the
  // sibling test above — DO have a real global registration post-C5, just
  // via content/handlers.js's OWN openPostInContent rather than content/
  // post/handlers.js's copy; a 'posts'/'post-detail'-scoped lookup for THOSE
  // two correctly falls through to that same global entry, which is why this
  // test does not assert undefined for them).
  assert.strictEqual(getRegisteredAction('post-detail-sort'), undefined);
  assert.strictEqual(getRegisteredAction('post-detail-sort', 'posts'), undefined);
  assert.strictEqual(getRegisteredAction('post-detail-sort', 'post-detail'), undefined);
});

// ── D) Populated fixture — every section renders without crashing ──────────

test('view: populated fixture — all three sections render under a realistic VM (including S6-C3 comment intel + reaction ladder)', async () => {
  const renderContentView = await loadView();
  for (const section of ['library', 'comments', 'post']) {
    const html = renderContentView(null, baseCtx({
      contentSection: section,
      contentPostId: 42,
      contentPostDetailPage: basePostDetailVm({
        basePlatform: 'facebook', platform: 'facebook', platformName: 'Facebook',
        comments: [{ author: 'fan1', text: 'love this', likedCount: 12, publishedAt: '2026-05-09T00:00:00Z' }],
        commentCount: 1, commentsShown: 1,
        chart: { hasData: true, xLabels: ['May 8', 'May 9'], series: [{ key: 'views', points: [100, 200] }] },
      }),
      contentCommentsSeen: true,
      contentCommentsIntel: baseCommentIntelVm(),
      contentReactionLadder: { state: 'exact', segments: [{ key: 'like', label: 'Like', value: 40 }, { key: 'love', label: 'Love', value: 10 }], total: 50 },
    }));
    assert.strictEqual(typeof html, 'string');
    assert.ok(html.length > 0, `section '${section}' rendered empty output`);
  }
});

// ── E) XSS escaping ──────────────────────────────────────────────────────────


test('view: XSS — a hostile post caption cannot break out of the pill label', async () => {
  const renderContentView = await loadView();
  const hostile = '"><svg onload=alert(1)>';
  const html = renderContentView(null, baseCtx({
    contentPostId: 42,
    contentPostDetailPage: basePostDetailVm({ caption: hostile }),
  }));
  assert.doesNotMatch(html, /<svg onload=alert\(1\)>/);
});

test('view: XSS — a hostile Library post caption is escaped (reused verbatim posts view)', async () => {
  const renderContentView = await loadView();
  const hostile = '<script>alert(1)</script>';
  const html = renderContentView(null, baseCtx({
    posts: basePostsVm({ posts: [{ id: 1, platform: 'instagram', basePlatform: 'instagram', caption: hostile, date: '2026-05-08T00:00:00Z', views: 10, likes: 1, comments: 0 }] }),
  }));
  assert.doesNotMatch(html, /<script>alert\(1\)<\/script>/);
});

test('view: no inline on* handlers anywhere in the rendered output', async () => {
  const renderContentView = await loadView();
  const html = renderContentView(null, baseCtx({
    contentPostId: 42,
    contentPostDetailPage: basePostDetailVm(),
  }));
  assert.doesNotMatch(html, /\son[a-z]+\s*=/i);
});

// ── F) FB reaction three-state honesty ladder (S6-C3, D3) ──────────────────











test('view: reaction ladder — null (non-Facebook post) renders nothing extra', async () => {
  const renderContentView = await loadView();
  const html = renderContentView(null, baseCtx({
    contentSection: 'post', contentPostId: 42,
    contentPostDetailPage: basePostDetailVm({ basePlatform: 'instagram' }),
    contentReactionLadder: null,
  }));
  assert.doesNotMatch(html, /Reaction mix/);
  assert.doesNotMatch(html, /cmi-rxn-card/);
});

// ── G) G3 drill: engagement → comment-thread ────────────────────────────────

test('handlers: comment-open-thread drills into the Post pill via bypassNavigate (not a real route change)', async () => {
  const { actions } = await loadHandlers();
  let renders = 0;
  const ctx = baseCtx({ route: 'content', drillStack: [], _render: () => { renders += 1; } });
  const target = { dataset: { postId: '42' } };
  actions['comment-open-thread'](target, ctx);
  // 2026-09-25 optimize-16 w2a1: the comment's post opens in the Posts
  // workspace (its Top comments section), not in the retired Post pill.
  assert.strictEqual(ctx.contentSel, 42);
  assert.strictEqual(ctx.route, 'content'); // never navigated away
  assert.strictEqual(ctx.contentView, 'posts');
  assert.strictEqual(renders, 1);
  // Drill-stack breadcrumb was pushed (INTERACTION-SPEC §2 VERB 2 — every
  // drill grows a deep-linkable breadcrumb, not just a bare state mutation).
  assert.strictEqual(ctx.drillStack.length, 1);
});

test('handlers: comment-open-thread ignores an invalid/missing postId (no crash, no-op)', async () => {
  const { actions } = await loadHandlers();
  let renders = 0;
  const ctx = baseCtx({ route: 'content', drillStack: [], _render: () => { renders += 1; } });
  actions['comment-open-thread']({ dataset: { postId: 'not-a-number' } }, ctx);
  actions['comment-open-thread']({ dataset: {} }, ctx);
  assert.strictEqual(ctx.contentPostId, null);
  assert.strictEqual(ctx.contentSel, undefined);
  assert.strictEqual(renders, 0);
});


// ── H) XSS torture — comment-intel text (hostile fan text is the norm) ─────




test('view: XSS — a hostile Facebook connection-signpost path stays static markup (no interpolated hostile value reaches the no-token card)', async () => {
  const renderContentView = await loadView();
  // The no-token card has no user-supplied interpolation at all (static copy
  // + a fixed route/section) — this pins that invariant so a future edit
  // can't accidentally splice a raw platform/account name into it.
  const html = renderContentView(null, baseCtx({
    contentSection: 'post', contentPostId: 42,
    contentPostDetailPage: basePostDetailVm({ basePlatform: 'facebook' }),
    contentReactionLadder: { state: 'no-token', segments: [], total: null },
  }));
  assert.doesNotMatch(html, /\son[a-z]+\s*=/i);
});

// ── I) S6-C4: metric-header extras, Evidence expandable, cohort comparison,
// COMPARE pin (post-extras.js + adapters/cohort-comparison-adapter.js +
// adapters/compare-ref.js's fromPostDetail) ────────────────────────────────



test('view: metric-header extras — no engagement-source note when vm.engagementSource is absent (the honest today-state; backend gap not yet shipped)', async () => {
  const renderContentView = await loadView();
  const html = renderContentView(null, baseCtx({
    contentSection: 'post', contentPostId: 42, contentPostDetailPage: basePostDetailVm(),
  }));
  assert.doesNotMatch(html, /pxt-src-note/);
});


test('handlers: content-post-pin adds a pin built from the OPEN post-detail VM (fromPostDetail), not the Library row shape', async () => {
  const { actions } = await loadHandlers();
  let renders = 0;
  const ctx = baseCtx({
    contentPostId: 42, contentPostDetailPage: basePostDetailVm(), _render: () => { renders += 1; },
  });
  actions['content-post-pin']({ dataset: { postId: '42' } }, ctx);
  assert.strictEqual(ctx.comparePins.length, 1);
  assert.strictEqual(ctx.comparePins[0].entityRef, 'post:42');
  assert.strictEqual(ctx.comparePins[0].kind, 'post');
  assert.strictEqual(ctx.comparePins[0].base, 'social');
  assert.strictEqual(ctx.comparePins[0].snapshot.total, '25,900');
  assert.strictEqual(renders, 1);
});

test('handlers: content-post-pin unpins when already pinned (toggle)', async () => {
  const { actions } = await loadHandlers();
  let renders = 0;
  const ctx = baseCtx({
    contentPostId: 42, contentPostDetailPage: basePostDetailVm(),
    comparePins: [{ kind: 'post', entityRef: 'post:42', base: 'social', label: 'september is out', sublabel: 'Instagram', color: null, snapshot: { total: '25,900' } }],
    _render: () => { renders += 1; },
  });
  actions['content-post-pin']({ dataset: { postId: '42' } }, ctx);
  assert.strictEqual(ctx.comparePins.length, 0);
  assert.strictEqual(renders, 1);
});

test('handlers: content-post-pin is a no-op when the target postId does not match the currently-open post', async () => {
  const { actions } = await loadHandlers();
  let renders = 0;
  const ctx = baseCtx({
    contentPostId: 42, contentPostDetailPage: basePostDetailVm(), _render: () => { renders += 1; },
  });
  actions['content-post-pin']({ dataset: { postId: '999' } }, ctx);
  assert.strictEqual(ctx.comparePins.length, 0);
  assert.strictEqual(renders, 0);
});

test('handlers: content-post-pin surfaces canPin()\'s rejection reason (e.g. cross-base conflict) as a notice, never a silent drop', async () => {
  const { actions } = await loadHandlers();
  let renders = 0;
  const ctx = baseCtx({
    contentPostId: 42, contentPostDetailPage: basePostDetailVm(), _render: () => { renders += 1; },
    comparePins: [{ kind: 'release', entityRef: 'release:1', base: 'streaming', label: 'Some Release', sublabel: null, color: null, snapshot: {} }],
  });
  actions['content-post-pin']({ dataset: { postId: '42' } }, ctx);
  assert.strictEqual(ctx.comparePins.length, 1); // unchanged — rejected
  assert.ok(lastToast() && lastToast().kind === 'error');
  assert.match(lastToast().text, /different measurement bases/);
});

test('handlers: content-evidence-toggle flips ctx.contentEvidenceOpen and re-renders', async () => {
  const { actions } = await loadHandlers();
  let renders = 0;
  const ctx = baseCtx({ _render: () => { renders += 1; } });
  actions['content-evidence-toggle']({}, ctx);
  assert.strictEqual(ctx.contentEvidenceOpen, true);
  actions['content-evidence-toggle']({}, ctx);
  assert.strictEqual(ctx.contentEvidenceOpen, false);
  assert.strictEqual(renders, 2);
});

// TASK 4-TESTS: `.pxt-evidence-card` (the retired `.card` shell) was replaced
// by `section({id: 'pxt-evidence', …})` (see post-extras.js's own header
// comment) — the section's stable `aria-labelledby="pxt-evidence-h"` id is
// the new omitted/present marker in all three tests below.
test('view: Evidence expandable — omitted entirely when there is no creative analysis', async () => {
  const renderContentView = await loadView();
  const html = renderContentView(null, baseCtx({
    contentSection: 'post', contentPostId: 42, contentPostDetailPage: basePostDetailVm({ creativeState: null }),
  }));
  assert.doesNotMatch(html, /id="pxt-evidence-h"/);
});

test('view: Evidence expandable — omitted when analysis.evidence is empty/non-object (D4: never an empty header)', async () => {
  const renderContentView = await loadView();
  const html = renderContentView(null, baseCtx({
    contentSection: 'post', contentPostId: 42,
    contentPostDetailPage: basePostDetailVm({
      creativeState: { analysis: { id: 1, postId: 42, evidence: {}, payload: {} }, activeJob: null, lastJob: null, visualAsset: null },
    }),
  }));
  assert.doesNotMatch(html, /id="pxt-evidence-h"/);
});











test('view: cohort comparison — null (not yet loaded / no channel) renders nothing extra', async () => {
  const renderContentView = await loadView();
  const html = renderContentView(null, baseCtx({
    contentSection: 'post', contentPostId: 42, contentPostDetailPage: basePostDetailVm(),
    contentCohortComparison: null,
  }));
  assert.doesNotMatch(html, /pxt-cohort-card/);
});

// ── adapters/cohort-comparison-adapter.js — loadCohortComparisonVM ─────────

function installCohortComparisonApiStub(raw) {
  // Stub for the cross-platform same-post channel (owner ruling 2026-07-13).
  globalThis.window = { api: { v2: { samePostTrajectories: { load: async () => raw } } } };
}







// ── adapters/compare-ref.js — fromPostDetail ────────────────────────────────

test('adapter: fromPostDetail — builds a pin candidate from the post-detail VM shape (not the Library row shape)', async () => {
  const { fromPostDetail } = await import('file://' + path.join(ROOT, 'renderer', 'social', 'adapters', 'compare-ref.js'));
  const pin = fromPostDetail(basePostDetailVm());
  assert.strictEqual(pin.kind, 'post');
  assert.strictEqual(pin.entityRef, 'post:42');
  assert.strictEqual(pin.base, 'social');
  assert.strictEqual(pin.label, 'september is out');
  assert.strictEqual(pin.sublabel, 'Instagram');
  assert.strictEqual(pin.snapshot.total, '25,900');
});

test('adapter: fromPostDetail — falls back to the Engagement tile when Views is honestly absent (Facebook/Bluesky)', async () => {
  const { fromPostDetail } = await import('file://' + path.join(ROOT, 'renderer', 'social', 'adapters', 'compare-ref.js'));
  const vm = basePostDetailVm({
    basePlatform: 'facebook', platformName: 'Facebook',
    metrics: [{ label: 'Likes', value: '3,635' }, { label: 'Comments', value: '44' }, { label: 'Engagement', value: '14.2%' }],
  });
  const pin = fromPostDetail(vm);
  assert.strictEqual(pin.snapshot.total, null);
  assert.strictEqual(pin.snapshot.headline, '14.2% engagement');
});

test('adapter: fromPostDetail — returns null for a null/id-less vm', async () => {
  const { fromPostDetail } = await import('file://' + path.join(ROOT, 'renderer', 'social', 'adapters', 'compare-ref.js'));
  assert.strictEqual(fromPostDetail(null), null);
  assert.strictEqual(fromPostDetail({ caption: 'no id' }), null);
});
