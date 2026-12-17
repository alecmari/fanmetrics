'use strict';

// 3.5 rewire — Renderer surface guard (post-cleanup).
//
// After the cleanup pass that retired the OLD per-route view files + the
// theme-panel drawer, EVERY product route is owned by the screen registry
// (renderer/social/screens/**) and the import modal by the overlays barrel
// (renderer/social/overlays/**). This test locks that surface in so a future
// change that drags the old view layer (or the old dashboard layout) back in
// fails loudly:
//
//   1. Importing the screens + overlays barrels registers all 7 product
//      screens; getScreen() resolves a render + load for each.
//   2. Each registry render produces a non-empty HTML string without throwing
//      on an empty/minimal shared state.
//   3. NONE of the OLD-design markers appear in any registry-rendered route.
//   4. shell.js NAV_ITEMS has exactly the 9 sidebar routes (current count —
//      see the dedicated NAV_ITEMS test below for the up-to-date list/order).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

function rendererUrl(rel) {
  return 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel);
}

// The 7 product screens that must be registry-owned after the cleanup. (The
// 6 sidebar routes + music's own conditional Release pill and content's own
// conditional Post pill live inside 'music'/'content' respectively, not as
// separate registered routes.)
// S1-U4 strangler swap: scrapers/sync/export retired as routes — their
// behavior lives on as Data screen sections (screens/data/**). S2-X4
// strangler swap: 'trends' replaced by 'explore' — Explore replaces Trends
// (and Compare, via its own 'compare' canvas mode; Compare was never its own
// entry in this particular list). S3-T4 strangler swap: 'calendar' replaced
// by 'timeline' — Timeline (the Spine + month-grid view mode) replaces
// Calendar, sitting in the same sidebar slot. S4-U2 strangler swap (THE HOME
// SWAP): 'dashboard' replaced by 'today' — Today (the editorial briefing)
// replaces Dashboard, sitting in the same sidebar slot AND becoming the home/
// landing route. S5-M4 strangler swap (THE MUSIC SWAP): 'discography',
// 'release-detail', and 'playlisting' collapse into ONE registered route,
// 'music' (the three-pill Catalog · Pitching · conditional Release merge) —
// a THREE-for-ONE collapse. S6-C5 strangler swap (THE CONTENT SWAP): 'posts'
// and 'post-detail' collapse into ONE registered route, 'content' (the
// three-pill Library · Comments · conditional Post merge) — a TWO-for-ONE
// collapse. U-90 (W4, ruling C-1 + RUL-07): 'timeline' is DELETED — Timeline is
// killed from the IA (screens/timeline/** and styles/20-timeline.css deleted;
// its calendar surface is legitimately rehomed into Content), and 'connections'
// is PROMOTED out of a Settings sub-section into a first-class registered route
// and the island chrome's fifth tab pill. Net count is unchanged at 7.
// U1.1 (audit F-00): 'data' is REMOVED from this list. screens/index.js no
// longer imports './data/index.js' (nor './admin/index.js'), so neither
// registers a screen and getScreen('data') is undefined by design — that
// unregistration IS the last layer of the de-routing, behind the router's
// resolveRoute() rejection and the NAV_ITEMS/palette removals. The files still
// exist (U1.1b deletes them); they are simply not in the boot barrel. Net
// count 7 → 6.
const SCREEN_ROUTES = [
  'today', 'explore', 'connections', 'content',
  'music',
  'settings',
];

// Old-design markers that must NEVER reappear in a registry-rendered route.
// (The pre-rewire dashboard summary cards / stat strip / AI insights row /
// in-flight banner / recent-posts tabs, plus the inert noop action.)
const OLD_MARKERS = [
  'summary-card',
  'dash-stats',
  'insights-row',
  'inflight-card',
  'recent-tab',
  'data-action="noop"',
];

// A minimal-but-representative shared state. Every screen view guards on a
// missing VM and falls back to an empty state, so leaving the per-route VMs
// null exercises the empty-state path (which still must produce HTML and must
// NOT contain old markers). exportState/postsFilter/settingsSection mirror the
// app.js initial state shape the registry render reads off ctx/state.
function minimalState() {
  return {
    route: 'today',
    activeArtistId: null,
    workspace: { artists: [], user: { name: 'User', role: 'Admin' } },
    today: null,
    // P6-Z: state.trends (the standalone Trends route's own VM sub-object)
    // deleted from the live app's initial state (zero remaining readers) —
    // removed from this parity fixture too. Explore's own state fields (the
    // ones its registerScreen stateInit actually seeds) are added below.
    explore: null,
    exploreConfig: null,
    exploreMode: 'overlay',
    exploreHiddenPlatforms: [],
    // S3-T4: state.calendar (the standalone Calendar route's own VM) and its
    // whole state family (calendarSelectedDay/calendarCursor/calendarFilter/
    // etc) are gone — screens/calendar/** is fully retired. Timeline's own
    // state fields (the ones its registerScreen stateInit seeds) replace it.
    timelineRaw: null,
    timelineOverlay: null,
    timelineWindow: null,
    timelineZoom: 'Q',
    timelineView: 'spine',
    timelineLanesHidden: [],
    timelineImpact: null,
    timelineSelected: null,
    timelineLeadLag: null,
    timelineMonthCursor: null,
    timelineMonthSelectedDay: null,
    posts: null,
    postsFilter: { platform: null, type: null, sort: 'mostViews', range: 28 },
    postDetailPage: null,
    currentPostId: null,
    scrapers: null,
    fbManual: null,
    discography: null,
    discographySort: 'streams',
    releaseDetail: null,
    releaseDetailPage: null,
    currentReleaseId: null,
    export: null,
    exportState: { mode: 'report', include: ['Audience'], format: 0, ssFormat: 0, activeSheet: null },
    connections: null,
    health: null,
    healthFilter: 'all',
    healthLimit: 100,
    healthCheck: null,
    healthCheckRunning: false,
    healthTechOpen: new Set(),
    settings: null,
    settingsSection: 'personas',
    personas: null,
    personaCreating: false,
    personaEditing: null,
    sheets: { config: null, connection: null, lastSync: null },
    selectedPersonaId: null,
    personaOptions: [],
    theme: { mode: 'light', preset: 'indigo', cardStyle: 'outlined' },
  };
}

// The ctx the shell's buildCtx hands every registry render. Only the fields a
// screen reads matter; provide the union so no render throws on a missing key.
function minimalCtx(state) {
  return {
    workspace: state.workspace,
    activeArtistId: state.activeArtistId,
    selectedPersonaId: state.selectedPersonaId,
    personaOptions: state.personaOptions,
    discographySort: state.discographySort,
    postsFilter: state.postsFilter,
    exportState: state.exportState,
    settingsSection: state.settingsSection,
    personaCreating: state.personaCreating,
    personaEditing: state.personaEditing,
    fbManual: state.fbManual,
    settings: state.settings,
    sheets: state.sheets,
    sheetsAutoSync: false,
    theme: state.theme,
    artistName: null,
    // Health screen state (release 3.6) — required by dead-control rule
    healthFilter:       state.healthFilter || 'all',
    healthLimit:        state.healthLimit  || 100,
    healthCheck:        state.healthCheck  || null,
    healthCheckRunning: state.healthCheckRunning || false,
    healthTechOpen:     state.healthTechOpen instanceof Set ? state.healthTechOpen : new Set(),
  };
}

test('screens + overlays barrels register the 6 product screens (U1.1: Data unregistered)', async () => {
  // Importing the barrels runs every per-screen index module's registerScreen()
  // side effect. Importing the overlays barrel must not throw.
  await import(rendererUrl('screens/index.js'));
  const overlays = await import(rendererUrl('overlays/index.js'));
  assert.equal(typeof overlays.renderImportModal, 'function', 'overlays barrel re-exports renderImportModal');

  const { getScreen } = await import(rendererUrl('core/screens.js'));
  for (const route of SCREEN_ROUTES) {
    const screen = getScreen(route);
    assert.ok(screen, `screen registered for route "${route}"`);
    assert.equal(typeof screen.render, 'function', `"${route}" resolves a render fn`);
    assert.equal(typeof screen.load, 'function', `"${route}" resolves a load fn`);
  }
  // U1.1 (audit F-00): the positive half above is only half the contract — the
  // de-routing is only real if the retired routes resolve to NOTHING. A
  // registered Data/Admin screen would mean a stray state.route write could
  // still paint the retired chassis.
  const { RETIRED_ROUTES } = await import(rendererUrl('router/index.js'));
  for (const retired of RETIRED_ROUTES) {
    assert.equal(getScreen(retired), undefined, `retired route "${retired}" must resolve to NO registered screen`);
  }
});

test('each registry render produces HTML without throwing on minimal state, and no old markers', async () => {
  await import(rendererUrl('screens/index.js'));
  const { getScreen } = await import(rendererUrl('core/screens.js'));

  for (const route of SCREEN_ROUTES) {
    const screen = getScreen(route);
    const state = minimalState();
    state.route = route;
    const ctx = minimalCtx(state);

    let html;
    assert.doesNotThrow(() => {
      html = screen.render(state, ctx);
    }, `"${route}" render must not throw on minimal state`);
    assert.equal(typeof html, 'string', `"${route}" render returns a string`);
    assert.ok(html.length > 0, `"${route}" render returns non-empty HTML`);

    for (const marker of OLD_MARKERS) {
      assert.ok(
        !html.includes(marker),
        `"${route}" render must NOT contain old-design marker "${marker}"`,
      );
    }
  }
});

test('shell NAV_ITEMS has exactly the 7 nav routes matching the final nav order (U2.3: Audience de-routed too)', async () => {
  const { NAV_ITEMS } = await import(rendererUrl('layout/shell.js'));
  assert.ok(Array.isArray(NAV_ITEMS), 'NAV_ITEMS is exported as an array');
  // Filter to route items only (section label objects have no .route).
  const routes = NAV_ITEMS.filter((item) => item.route).map((item) => item.route);
  assert.deepEqual(
    routes,
    ['roster', 'today', 'content', 'music', 'explore', 'connections', 'settings'],
    'NAV_ITEMS routes match the approved island chrome\'s canonical flat order exactly (U-90/W4: '
    + 'roster/today/content/music/explore/connections/audience/data/settings/admin). '
    + 'THE ISLAND ORDER IS THE TAB ORDER: layout/shell.js renderTabs() filters this array for '
    + 'placement:\'primary\' and renders it in ARRAY ORDER, so the five primary entries must sit '
    + 'in exactly the order ELEVATED-APP.html:4496-4501 draws them — today · content · music · '
    + 'explore · connections. RUL-07: timeline is KILLED from the IA (not hidden) — its screen '
    + 'dir and CSS partial are deleted and its calendar surface is rehomed into Content. '
    + 'Ruling C-1: connections is PROMOTED out of Settings into a first-class route and the '
    + 'fifth tab pill. Audience is DEMOTED from a tab pill back to a palette-only entry (the '
    + 'approved chrome draws five pills and no overflow menu) but stays REGISTERED and '
    + 'REACHABLE via ⌘K — contract question G4; U2.3 (audit F-32/F-23, gate G3) then RETIRES '
    + 'the route outright, so the entry is DELETED and the palette row goes with it — Explore\'s '
    + 'own Audience segment is the one audience authority now. '
    + 'S1-U4 strangler swap: scrapers/sync/export retired into the Data screen; '
    + 'S2-X4 strangler swap: trends+compare retired into Explore; S3-T4 strangler swap: '
    + 'calendar retired into Timeline, and RUL-07 then retired Timeline itself into Content; '
    + 'S4-U2 strangler swap: dashboard retired into Today, '
    + 'now the home/landing route; S5-M4 strangler swap: discography+playlisting retired '
    + 'into Music; S6-C5 strangler swap: posts retired into Content (post-detail was never '
    + 'its own nav entry); S7-FIX-1: Audience promoted from registered-but-unreachable to a '
    + 'real nav entry; S8-I1 (D4, THE TEAM RETIREMENT): Team & Devices retired — its '
    + 'pairing/sync half recomposed into Data\'s new "Devices & Sync" section pill, its '
    + 'fleet-health half superseded by the new Admin screen (adminOnly-gated, hidden not '
    + 'disabled for members); U-90 then reordered the whole array to the island\'s drawn tab '
    + 'sequence; Roster Manager-only. '
    + 'U1.1 (audit F-00 / D1 + A1): Data and Admin are DE-ROUTED — both are '
    + 'RETIRED_ROUTES members, unreachable at every layer, so their account-popover '
    + 'entries are deleted from this array. Settings is the sole placement:\'menu\' entry '
    + 'now. The five primary tab pills are untouched.)',
  );
  assert.equal(routes.length, 7, 'NAV_ITEMS has exactly 7 routes (U1.1: data + admin de-routed, was 10; U2.3: audience de-routed, 8 → 7)');
  // U1.1: sourced from the router's own Set so this can never disagree with
  // the resolver — an entry re-added by hand fails here, not in production.
  const { RETIRED_ROUTES } = await import(rendererUrl('router/index.js'));
  for (const retired of RETIRED_ROUTES) {
    assert.ok(!routes.includes(retired), `retired route "${retired}" must not be a NAV_ITEMS entry`);
  }
});

test('live route is absent from NAV_ITEMS (reversible hide regression guard)', async () => {
  const { NAV_ITEMS } = await import(rendererUrl('layout/shell.js'));
  const routes = NAV_ITEMS.filter((item) => item.route).map((item) => item.route);
  assert.ok(!routes.includes('live'), 'live route must not appear in NAV_ITEMS while hidden');
});
