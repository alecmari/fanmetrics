'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// route-loading-skeleton.test.js
//
// Verifies that every converted view renders routeSkeleton() (containing
// .sk-route and role="status") when vm=null + ctx.routeLoading=true, and
// renders its original terminal copy when vm=null + no routeLoading.
//
// Also verifies routeSkeleton() directly: presence of .sk-route, role=status.
// ─────────────────────────────────────────────────────────────────────────────

const { test } = require('node:test');
const assert = require('node:assert/strict');

// ── Lazy ESM loaders ─────────────────────────────────────────────────────────

let routeSkeleton;
async function _loadSkeleton() {
  if (!routeSkeleton) {
    const mod = await import('../renderer/social/components/skeleton.js');
    routeSkeleton = mod.routeSkeleton;
  }
}

// S4-U2 (THE HOME SWAP) then U-90 (W4, U20-SWAP-RECIPE.md §5 — THE TODAY
// SWAP): screens/dashboard/view.js was deleted for screens/today/view.js's
// renderTodayView (the briefing), which is ITSELF now deleted for the
// customizable widget board's renderTodayBoardPage. The routeLoading→
// skeleton / no-routeLoading→terminal-empty-state contract does NOT carry
// over this time — see the block below for why, pinned as the real current
// behavior rather than repointed to a distinction that no longer exists.
let renderTodayBoardPage;
async function _loadToday() {
  if (!renderTodayBoardPage) {
    const mod = await import('../renderer/social/screens/today/view.js');
    renderTodayBoardPage = mod.renderTodayBoardPage;
  }
}

// S3-T4: the standalone Calendar screen (screens/calendar/view.js) retired —
// see the retired test block below (near the former "── calendar ──" divider)
// for where its skeleton/empty-state coverage moved.

// S2-X4: the standalone Trends screen (screens/trends/view.js) retired —
// Explore (screens/explore/view.js) replaces it as the live chart route.
let renderExploreView;
async function _loadExplore() {
  if (!renderExploreView) {
    const mod = await import('../renderer/social/screens/explore/view.js');
    renderExploreView = mod.renderExploreView;
  }
}

// S6-C5 (THE CONTENT SWAP): screens/posts/view.js relocated under
// screens/content/library/view.js — no standalone route anymore (Library pill).
let renderPostsView;
async function _loadPosts() {
  if (!renderPostsView) {
    const mod = await import('../renderer/social/screens/content/library/view.js');
    renderPostsView = mod.renderPostsView;
  }
}

// S5-M4 (THE MUSIC SWAP): screens/discography/view.js relocated under
// screens/music/catalog/view.js — no standalone route anymore (Catalog pill).
let renderDiscographyView;
async function _loadDiscography() {
  if (!renderDiscographyView) {
    const mod = await import('../renderer/social/screens/music/catalog/view.js');
    renderDiscographyView = mod.renderDiscographyView;
  }
}

// S5-M4: screens/playlisting/view.js relocated under
// screens/music/pitching/view.js — no standalone route anymore (Pitching pill).
let renderPlaylistingView;
async function _loadPlaylisting() {
  if (!renderPlaylistingView) {
    const mod = await import('../renderer/social/screens/music/pitching/view.js');
    renderPlaylistingView = mod.renderPlaylistingView;
  }
}

// U4.3/U1.1b: screens/data/scrapers/view.js's skeleton-gating coverage
// retired with the tree — the file is deleted outright (R3), not a
// KEEP-DORMANT module, and has no replacement to repoint to.

// S6-C5: screens/post-detail/view.js relocated under
// screens/content/post/view.js — no standalone route anymore (conditional
// Post pill).
let renderPostDetailView;
async function _loadPostDetail() {
  if (!renderPostDetailView) {
    const mod = await import('../renderer/social/screens/content/post/view.js');
    renderPostDetailView = mod.renderPostDetailView;
  }
}

// S5-M4: screens/release-detail/view.js relocated under
// screens/music/release/view.js — no standalone route anymore (conditional
// Release pill).
let renderReleaseDetailView;
async function _loadReleaseDetail() {
  if (!renderReleaseDetailView) {
    const mod = await import('../renderer/social/screens/music/release/view.js');
    renderReleaseDetailView = mod.renderReleaseDetailView;
  }
}

// screens/data/export/view.js's routeLoading-skeleton coverage RETIRED
// (S9-EXPLORE-REDESIGN.md §2.5b, U10): the export workbench view — and the
// 'export' route it rendered for — is deleted. No survivor renders a
// routeLoading-gated skeleton for the capability; Explore › Report
// (screens/explore/report/**) has its own skeleton posture, out of this
// file's scope.

// ── skeleton component ────────────────────────────────────────────────────────

test('routeSkeleton: contains .sk-route and role="status"', async () => {
  await _loadSkeleton();
  const html = routeSkeleton();
  assert.match(html, /sk-route/);
  assert.match(html, /role="status"/);
});

// 2026-09-24 optimize-16 C2: removed cases for screens/data/team/view.js (deleted runtime orphan)

// ── today (U-90, THE TODAY SWAP: no routeLoading-aware skeleton branch) ──────
//
// U-91 (W4): the briefing Today's routeLoading→static-skeleton /
// no-routeLoading→no-artist-empty distinction is GONE, and not by a softened
// test — by the actual shape of the new route. screens/today/index.js's
// registerScreen('today').render is `(state) => { ...; return
// renderTodayBoardPage(_boardVm, {}, boardSnapshot()); }`: it hands the view
// a HARDCODED `{}` for ctx, never `state`'s own ctx.routeLoading, and
// renderTodayBoardPage(vm, ctx, board) itself reads NOTHING off its `ctx`
// argument (screen-ctx-contract.test.js's test (f) pins `ctxKeys: []` for
// exactly this reason). The one branch that exists reads `board.ready`
// instead — `handlers.js`'s module-level `BOARD.ready` starts `false` and
// only flips once `initBoard()` resolves a workspace — so a fresh render
// before that resolves renders the SAME "no artist workspace to draw a board
// for" honest-empty markup a genuinely-artist-less workspace renders, with no
// way for a caller to tell the two apart from the HTML alone. This matches
// the run sheet's own LIVE FINDING (BRIEF-PREAMBLE.md, ~12:35): "the widget
// BOARD AREA IS EMPTY" on a seeded real-store profile is exactly this — no
// first-load skeleton exists to cover the gap between render() and load()
// resolving. Flagged out-of-lane via spawn_task (handlers.js/index.js are not
// tests/** files this lane may touch); pinned here as what the route
// ACTUALLY does today, not as an endorsement of the gap.
test('today: routeLoading=true changes nothing — the board render path never reads ctx.routeLoading', async () => {
  await _loadToday();
  const withLoading = renderTodayBoardPage({ datasetDate: null, workspaceName: null, findings: { tierGraded: false } }, { routeLoading: true }, { ready: false, items: [] });
  const withoutLoading = renderTodayBoardPage({ datasetDate: null, workspaceName: null, findings: { tierGraded: false } }, { routeLoading: false }, { ready: false, items: [] });
  assert.strictEqual(withLoading, withoutLoading, 'ctx.routeLoading is not read by renderTodayBoardPage at all');
  assert.doesNotMatch(withLoading, /sk-route/, 'no shared route skeleton renders while a board is unresolved');
});

test('today: an unresolved board (board.ready=false) renders the SAME honest empty a genuinely artist-less workspace renders', async () => {
  await _loadToday();
  const html = renderTodayBoardPage({ datasetDate: null, workspaceName: null, findings: { tierGraded: false } }, {}, { ready: false, items: [] });
  assert.match(html, /There is no artist workspace to draw a board for\./, 'the one honest-empty branch the board has');
  assert.doesNotMatch(html, /sk-route/, 'not the shared route skeleton — this branch has no loading-vs-empty distinction');
});

// ── calendar (S3-T4: retired) ────────────────────────────────────────────────
// screens/calendar/view.js is deleted. Its null-VM routeLoading→skeleton and
// no-routeLoading→"A quiet month" empty-state contract is not lost — Timeline
// (its direct replacement) pins the IDENTICAL contract shape (routeLoading→
// sk-route; no-routeLoading→"A quiet window" honest empty card) directly in
// tests/timeline-screen.test.js ('renderTimelineView: routeLoading with no
// data yet renders the shared route skeleton' and 'renderTimelineView: an
// empty window... renders an honest empty card'), so repointing here would
// be pure duplication of an assertion that already exists under the real
// current markup. See tests/screen-ctx-contract.test.js's dedicated timeline
// populated-fixture tests too.

// ── explore (S2-X4: replaces the retired standalone trends screen) ───────────

test('explore: null VM + routeLoading + activeArtistId → sk-route', async () => {
  await _loadExplore();
  const html = renderExploreView(null, { routeLoading: true, activeArtistId: 'a1' });
  assert.match(html, /sk-route/);
  assert.match(html, /role="status"/);
});

test('explore: null VM + no routeLoading + activeArtistId → own empty/starter state; no sk-route', async () => {
  await _loadExplore();
  const html = renderExploreView(null, { activeArtistId: 'a1' });
  assert.doesNotMatch(html, /sk-route/);
});

// ── posts ─────────────────────────────────────────────────────────────────────



// 2026-09-24 optimize-16 C2: removed cases for screens/data/sync/view.js (deleted runtime orphan)

// ── discography ───────────────────────────────────────────────────────────────

test('discography: null VM + routeLoading → sk-route; not empty state', async () => {
  await _loadDiscography();
  const html = renderDiscographyView(null, { routeLoading: true });
  // 2026-09-25 optimize-16 w2a1 (u24): the Catalog report paints its OWN
  // skeleton at its final geometry (DESIGN-1.6 §5.4 states), not sk-route.
  // 1.9 Plan D Releases Task 5: the kit skeleton (K17), not the report's own.
  assert.match(html, /kit-skel kit-skel--tile/);
  assert.match(html, /aria-busy="true"/);
  assert.match(html, /role="status"/);
  assert.doesNotMatch(html, /kit-empty/);
});

test('discography: null VM + no routeLoading → empty state; no sk-route', async () => {
  await _loadDiscography();
  const html = renderDiscographyView(null, {});
  // 2026-09-25 optimize-16 w2a1 (u24): the Catalog report's one-line empty state.
  assert.match(html, /Releases appear after the first streaming capture/);
  assert.doesNotMatch(html, /sk-route|kit-skel/);
});

// ── playlisting ───────────────────────────────────────────────────────────────

test('playlisting: null VM + routeLoading → sk-route; not empty state', async () => {
  await _loadPlaylisting();
  const html = renderPlaylistingView(null, { routeLoading: true });
  // 2026-09-25 optimize-16 w2b1 (u25): Pitching's own skeleton at the screen's final geometry.
  assert.match(html, /class="page ptc" data-rail="collapsed" data-state="loading"/);
  assert.match(html, /role="status"/);
  assert.doesNotMatch(html, /No pitches logged yet/);
  // 1.9 Plan D Task 11: the skeleton is the kit's K17, nothing hand-drawn.
  assert.match(html, /class="kit-skel kit-skel--/);
  assert.doesNotMatch(html, /ptc-skel/);
});

test('playlisting: null VM + no routeLoading → empty state; no sk-route', async () => {
  await _loadPlaylisting();
  const html = renderPlaylistingView(null, {});
  assert.match(html, /No pitches logged yet\./); // 1.9 Plan D Task 11: the K17 empty line
  assert.doesNotMatch(html, /data-state="loading"/);
});

// ── scrapers ──────────────────────────────────────────────────────────────────
// U4.3/U1.1b: both scrapers skeleton-gating pins retired with the tree —
// screens/data/scrapers/view.js is deleted outright (R3).

// ── post-detail ───────────────────────────────────────────────────────────────



// ── release-detail ────────────────────────────────────────────────────────────

test('release-detail: null VM + routeLoading → sk-route; not "Release not found"', async () => {
  await _loadReleaseDetail();
  const html = renderReleaseDetailView(null, { routeLoading: true });
  assert.match(html, /sk-route/);
  assert.match(html, /role="status"/);
  assert.doesNotMatch(html, /Release not found/);
});

test('release-detail: null VM + no routeLoading → "Release not found"; no sk-route', async () => {
  await _loadReleaseDetail();
  const html = renderReleaseDetailView(null, {});
  assert.match(html, /Release not found/);
  assert.doesNotMatch(html, /sk-route/);
});

// ── export ────────────────────────────────────────────────────────────────────
//
// RETIRED (S9-EXPLORE-REDESIGN.md §2.5b, U10): both tests here asserted on the
// export workbench view's routeLoading-skeleton branch — deleted along with
// screens/data/export/view.js and the 'export' route.
