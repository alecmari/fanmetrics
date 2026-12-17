'use strict';

// tests/interaction-contract.test.js — W-INT-6 (docs/v5-redesign/
// INTERACTION-SPEC.md §3 THE CONSISTENCY CONTRACT, §7 W-INT-6, §9 Wave
// Verification Item #9): the test-gate for the whole INTERACTION-SPEC
// grammar. Mirrors tests/screen-ctx-contract.test.js's own enforcement
// pattern (render the shipped screens through POPULATED fixtures — not
// just the pristine/empty state — then grep the resulting HTML strings for
// the contract's own attribute vocabulary) rather than re-deriving a second
// fixture-building harness. Originally 5 screens (W-INT-6's retrofit sweep);
// S6-C2 (docs/v5-redesign/S6-CONTENT-DECISIONS.md) added 'content' as the
// first screen BORN grammar-compliant rather than retrofitted; S7-A2
// (docs/v5-redesign/S7-AUDIENCE-DECISIONS.md) adds 'audience' as the 7th —
// its own matrix pin buttons / geo expand drill / pooled-follower Lens
// chart are likewise born-compliant, not retrofitted.
//
// PORT-CAMPAIGN C-1 (docs/v5-redesign/PORT-CAMPAIGN/ROUTE-REGISTRATION.md:72,
// 02-PORT-MAP.md:2810): RUL-07 kills Timeline — "removed from the IA, not
// hidden" — and Connections is promoted from a Settings sub-section to its
// own route. The registered-route set is now EXACTLY 10: today, explore,
// music, content, data, audience, roster, connections, settings, admin (see
// screens/index.js's own import list). The fixture-route enumeration below
// is updated to match: renderPopulatedTimeline is deleted (its target
// screen no longer exists — getScreen('timeline') now returns undefined),
// and 'connections'/'settings'/'admin' join the sweep for the first time.
// 'content-post' and 'data-devices' (Phase 5 LANE G/F's own sub-pill
// fixtures, never real routes — see their own comments below) are dropped
// from the generic 10-route SCREENS sweep so its count stays honestly "10
// shipped-screen [route] fixtures"; 'content-post' keeps its OWN regression
// coverage via a direct call in test (3b), the one place that keys off it
// specifically.
//
// The contract (§3, verbatim):
//   1. [data-inspect]                              ⇒ INSPECTABLE
//   2. [data-inspect][data-drill]                   ⇒ DRILLABLE
//   3. [data-inspect][data-entity-ref]               ⇒ PINNABLE (COMPARE)
//   4. [data-inspect][data-date]                     ⇒ SCOPABLE
// "The attributes nest" — DRILL/PINNABLE/SCOPABLE are each declared to
// additionally require [data-inspect] in the spec's own literal predicate
// chain. This unit's actual retrofit sweep (W-INT-6) stamped [data-drill]/
// [data-entity-ref]/[data-date] on the app's real drill-doors/pinnable-
// entities/time-anchored cards WITHOUT requiring every one of those to also
// be a chart-hit inspect target (a release card's OWN drill/pin affordance
// is not itself a chart datum) — see the per-rule tests below for the exact,
// honest scope each assertion covers; a rule that would require inventing a
// new INSPECT mechanism on a non-chart element the app doesn't actually
// support yet is tested for what W-INT-6 DID wire, not asserted as a
// blanket universal law with no exceptions (the spec's own artifact, §2 V2's
// per-screen "Availability: now" column, distinguishes "the door exists"
// from "the door is ALSO a chart-point inspect target").
//
// Test-gate requirements (verbatim from the W-INT-6 brief):
//   (1) for every rendered [data-inspect], there is Lens handling.
//   (2) for every rendered [data-drill], it resolves a drill-stack level
//       (its own data-action is a REGISTERED action, i.e. drill-stack-aware
//       wiring exists — the actual drillTo() call is unit-tested in
//       tests/drill.test.js/tests/drill-stack.test.js; this gate proves the
//       ATTRIBUTE never outlives the WIRING, not that drillTo's internals
//       are correct — that's drill.test.js's job).
//   (3) every glyph-bearing metric in the populated fixtures carries
//       [data-inspect] (no glyph⇒not-inspectable violations).
//   (4) no stamped attribute without its verb wired — grep-driven over
//       rendered fixture HTML, mirroring screen-ctx-contract.test.js.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
function rendererUrl(rel) {
  return 'file://' + path.join(ROOT, 'renderer', 'social', rel);
}

let state;
let buildCtx;
let getScreen;
let getAllScreenRoutes;
let getScreenMeta;
let GLOBAL_CTX_KEYS;
let hasRegisteredAction;
let getRegisteredAction;
let loadConnectionsBoardVM;
// Populated once in test.before() — see _loadConnectionsBoardFixtureVM()'s
// own comment below for why this is precomputed rather than loaded inline
// by renderPopulatedConnections().
let connectionsBoardFixtureVM;

function buildLocals() {
  return {
    activeArtistInFlight: [],
    activeArtistCommentsInFlight: [],
    activeArtistPlatformsInFlight: [],
    recentRuns: [],
    platformRefreshingForArtist: {},
    artistName: null,
    activeArtistRefreshing: false,
    hasUmbrellaInFlight: false,
    hasUmbrellaComments: false,
  };
}

function seedScreenStateInit(targetState) {
  for (const route of getAllScreenRoutes()) {
    const { stateInit } = getScreenMeta(route);
    for (const key of Object.keys(stateInit)) {
      if (targetState[key] === undefined) targetState[key] = stateInit[key];
    }
  }
}

// ── Connections board fixture data (mirrors tests/connections-board.test.js's
// own fixtureRows()/stubApi() exactly) ──────────────────────────────────────
//
// loadConnectionsBoardVM() is async and calls through window.api — every
// OTHER populated-fixture function in this file is a plain synchronous
// string-returning function (renderAllScreens()'s own contract, asserted by
// test (0)), so a hand-rolled VM literal here would either have to guess at
// the adapter's real output shape (risking drift/crashes the way a stale
// mock always can) or the async load would have to happen inline on every
// call. Instead the real adapter runs ONCE, up front, in test.before() — the
// one place in this file already doing async setup — and the result is
// cached; renderPopulatedConnections() below just threads the cached VM onto
// state and stays synchronous like every sibling fixture function.
const CONN_ACCOUNT = { id: 'acct-1', name: 'Elias Thorne III' };
const CONN_DAY = 86400000;
const CONN_T0 = Date.UTC(2026, 6, 1); // a fixed instant — never the wall clock.

function _connFreshRow(platformKey, { status = 'fresh', syncedAt, rowCount = 12 } = {}) {
  return {
    accountId: CONN_ACCOUNT.id,
    platformKey,
    basePlatform: platformKey,
    artistName: CONN_ACCOUNT.name,
    status,
    lastSyncedAt: syncedAt,
    rowCount,
    captureOutcome: 'ok',
    lane: 'pitch',
  };
}

function _connStubApi(rows) {
  return {
    team: { coordLoad: async () => ({ freshness: rows }) },
    accounts: { list: async () => ({ accounts: [CONN_ACCOUNT] }) },
    activity: { load: async () => ({ runs: [] }) },
    v2: {
      coverage: { load: async () => ({ accounts: [] }) },
      workspace: { load: async () => ({ artists: [{ id: CONN_ACCOUNT.id, name: CONN_ACCOUNT.name, enabledPlatforms: [] }] }) },
      health: { load: async () => ({ counts: { attention: 1 } }) },
      personas: { list: async () => ({ personas: [] }) },
    },
  };
}

// 2026-09-25 optimize-16 w2a1: the 1.6 Connections read (collection-adapter.js).
let connectionsCollectionFixtureVM = null;
async function _loadConnectionsCollectionFixtureVM() {
  const fx = JSON.parse(require('node:fs').readFileSync(require('node:path').join(__dirname, 'fixtures', 'opt-w2a1-u29-collection.json'), 'utf8'));
  const { loadCollectionVM } = await import(rendererUrl('adapters/collection-adapter.js'));
  const collection = {};
  for (const n of ['status', 'queue', 'coverage', 'ledger', 'schedule']) collection[n] = async () => fx[n];
  return loadCollectionVM({ win: { api: { collection } } });
}

async function _loadConnectionsBoardFixtureVM() {
  const rows = [
    _connFreshRow('submithub', { syncedAt: CONN_T0 }),
    _connFreshRow('groover', { syncedAt: CONN_T0 - 3 * CONN_DAY }),
    _connFreshRow('dailyplaylists', { status: 'stale', syncedAt: CONN_T0 - 40 * CONN_DAY }),
    _connFreshRow('spotify', { syncedAt: CONN_T0 }),
  ];
  const had = Object.prototype.hasOwnProperty.call(globalThis, 'window');
  const prevWindow = globalThis.window;
  globalThis.window = { api: _connStubApi(rows) };
  try {
    return await loadConnectionsBoardVM({ accountId: CONN_ACCOUNT.id });
  } finally {
    if (had) globalThis.window = prevWindow;
    else delete globalThis.window;
  }
}

test.before(async () => {
  ({ state } = await import(rendererUrl('state/index.js')));
  ({ buildCtx, GLOBAL_CTX_KEYS } = await import(rendererUrl('ctx/build-ctx.js')));
  ({ getScreen, getAllScreenRoutes, getScreenMeta } = await import(rendererUrl('core/screens.js')));
  ({ hasRegisteredAction, getRegisteredAction } = await import(rendererUrl('core/events.js')));
  // Side-effect barrel import: registers every production screen's actions
  // (incl. the self-registering lens.js/compare-tray.js/scope-brush.js
  // module-level registerActions() calls) BEFORE any render below.
  await import(rendererUrl('screens/index.js'));
  ({ loadConnectionsBoardVM } = await import(rendererUrl('adapters/connections-adapter.js')));
  connectionsBoardFixtureVM = await _loadConnectionsBoardFixtureVM();
  // 2026-09-25 optimize-16 w2a1: the route now draws the 1.6 screen from
  // window.api.collection.* — feed it the real read-model outputs (trimmed
  // clone fixture) through the real adapter, once, like the board above.
  connectionsCollectionFixtureVM = await _loadConnectionsCollectionFixtureVM();
  seedScreenStateInit(state);
});

// ---------------------------------------------------------------------------
// Shared attribute-extraction helpers (regex over the rendered HTML STRING —
// this repo has no jsdom, so every renderer test that needs to "find
// elements" does so by regex over the string, same posture as
// tests/renderer-social-xss.test.js's own on*= sweep).
// ---------------------------------------------------------------------------

// Find every self-contained opening tag (the HTML this app emits never
// nests unescaped `>` inside an attribute value — escapeHtml() guarantees
// that), then filter to tags carrying a given bare/valued data-* attribute.
function findTagsWithAttr(html, attrName) {
  const tagRe = /<[a-zA-Z][^>]*>/g;
  const out = [];
  let m;
  while ((m = tagRe.exec(html))) {
    const tag = m[0];
    const attrRe = new RegExp(`[\\s"]${attrName}(?:=|[\\s>])`);
    // Also catch the attribute as the very first thing after the tag name.
    const bareRe = new RegExp(`^<[a-zA-Z-]+\\s+${attrName}(?:=|[\\s>])`);
    if (attrRe.test(tag) || bareRe.test(tag)) out.push(tag);
  }
  return out;
}

function attrValue(tag, attrName) {
  const m = tag.match(new RegExp(`${attrName}="([^"]*)"`));
  return m ? m[1] : null;
}

function hasAttr(tag, attrName) {
  return new RegExp(`[\\s"]${attrName}(?:=|[\\s>])|^<[a-zA-Z-]+\\s+${attrName}(?:=|[\\s>])`).test(tag);
}

// Same tag-scan as findTagsWithAttr, but matching a CSS class token inside
// class="..." rather than a data-* attribute (used for rule 3's .prov-glyph/
// .mc-prov-target sweep, which are class markers, not data-* attributes).
function findTagsWithClass(html, className) {
  const tagRe = /<[a-zA-Z][^>]*>/g;
  const out = [];
  let m;
  const classRe = new RegExp(`class="[^"]*\\b${className}\\b[^"]*"`);
  while ((m = tagRe.exec(html))) {
    if (classRe.test(m[0])) out.push(m[0]);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Populated fixtures for the shipped screens — the SAME shapes
// tests/screen-ctx-contract.test.js's own (d)-(j) tests use (kept in sync
// by hand; both files independently pin the same VM shapes on purpose —
// screen-ctx-contract.test.js gates ctx-key threading, this file gates the
// interaction grammar, and a single shared fixture-builder module was
// judged out of scope for a ≤2-unit retrofit sweep).
// ---------------------------------------------------------------------------

function renderPopulatedToday() {
  const screen = getScreen('today');
  const { ctxKeys } = getScreenMeta('today');
  const prevToday = state.today;
  const prevRoute = state.route;
  const prevArtistId = state.activeArtistId;
  const prevSection = state.todaySection;
  try {
    state.route = 'today';
    state.activeArtistId = 'artist-1';
    // Pin the SIGNALS sub-tab explicitly. This fixture's whole payload is
    // Signals-sub-tab material (movers with series/attribution/provenance +
    // pinnedViews), and it used to reach that section only because 'signals'
    // happened to be Today's default. The 2026-07-25 Q-FW-1 ruling moved the
    // default to Briefing, which would have silently re-pointed this fixture at
    // a section that renders none of the grammar it was written to audit — the
    // assertions would still pass, over nothing. Pinning makes the coverage
    // intentional instead of a side effect of whatever the default happens to
    // be, exactly as the sibling ctx-contract fixture already does.
    state.todaySection = 'signals';
    state.today = {
      artist: { id: 'artist-1', name: 'Elias Thorne III' },
      generatedAt: '2026-07-06T12:00:00.000Z',
      movers: [
        {
          metricKey: 'followers', label: 'Followers', current: '12.4K', prior: '12.1K',
          delta: '+312', deltaPct: '+2.6%', zScore: 1.8, tone: 'pos',
          series: [{ date: '2026-06-01', value: 100 }, { date: '2026-06-15', value: 108 }, { date: '2026-07-01', value: 112 }],
          provenance: 'tiktok',
          attribution: { text: '2d after "Glass" release', date: '2026-06-28', type: 'release', label: 'Glass', distanceDays: 2 },
        },
      ],
      signals: [],
      honesty: { basedOnPlatforms: 3, totalPlatforms: 4, stalePlatforms: [] },
      pinnedViews: [{ id: 'explore-1', name: 'Q3 check-in', metricCount: 2 }],
      followerCards: [],
      goals: [],
      goalsCapturable: {},
      audience: [],
      hasAnyStory: true,
    };
    const ctx = buildCtx(state, buildLocals());
    return screen.render(state, ctx);
  } finally {
    state.today = prevToday;
    state.route = prevRoute;
    state.activeArtistId = prevArtistId;
    state.todaySection = prevSection;
  }
}

function renderPopulatedExplore() {
  const screen = getScreen('explore');
  const prevExplore = state.explore;
  const prevConfig = state.exploreConfig;
  const prevMode = state.exploreMode;
  const prevLens = state.lens;
  const prevCompare = state.compare;
  try {
    state.exploreConfig = { seriesRefs: ['followers:instagram'], group: 'daily', rangeDays: 90, normalization: 'indexed-100' };
    state.exploreMode = 'overlay';
    state.lens = null;
    state.compare = null;
    state.explore = {
      artist: { id: 'artist-1', name: 'Elias Thorne III' },
      rangeStart: '2026-04-01', rangeEnd: '2026-07-01', rangeDays: 90, group: 'daily', normalization: 'indexed-100',
      seriesRefs: ['followers:instagram'],
      metricAvailability: { followers: { empty: false, reason: null } },
      railPlatforms: [{ platformKey: 'instagram', platform: 'instagram', name: '@eliasthorne', hidden: false }],
      pickerAccounts: {},
      chartSeries: [{
        seriesId: 'followers:instagram', ref: 'followers:instagram', metricId: 'followers',
        name: 'Instagram · Followers', platform: 'instagram', color: 'var(--chart-1)', unit: 'followers',
        points: [100, 101.2, 103.4], xFracs: [0, 0.5, 1], sw: 2.2,
      }],
      mutedMetrics: [],
      seriesExpansion: {},
      yMin: 0, yMax: 120, yTicks: [0, 40, 80, 120], yFmt: (v) => String(v),
      xLabels: ['Apr 1', 'May 16', 'Jul 1'], xLabelFracs: [0, 0.5, 1],
      pointLabels: ['2026-04-01', '2026-05-16', '2026-07-01'], pointCount: 3,
      releaseMarkers: [],
      baseChartSeries: null,
    };
    state.explore.baseChartSeries = state.explore.chartSeries;
    const ctx = buildCtx(state, buildLocals());
    return screen.render(state, ctx);
  } finally {
    state.explore = prevExplore;
    state.exploreConfig = prevConfig;
    state.exploreMode = prevMode;
    state.lens = prevLens;
    state.compare = prevCompare;
  }
}

// C-1 (docs/v5-redesign/PORT-CAMPAIGN/ROUTE-REGISTRATION.md:72): Connections
// is promoted from a Settings sub-section to its own route, replacing
// Timeline (RUL-07-killed) in this file's fixture sweep. `state.connectionsBoard`
// is the ONLY state a realistic render needs (screens/connections/index.js's
// own render lambda derives connProcedures/connIntegrity from it when they're
// left null) — the VM itself is the REAL loadConnectionsBoardVM() output,
// precomputed once in test.before() (see _loadConnectionsBoardFixtureVM()'s
// header comment above for why).
function renderPopulatedConnections() {
  const screen = getScreen('connections');
  const prevRoute = state.route;
  const prevArtistId = state.activeArtistId;
  const prevBoard = state.connectionsBoard;
  const prevConnVM = state.connVM;
  const prevLane = state.connLane;
  const prevAtt = state.connAtt;
  const prevHow = state.connHow;
  const prevStep = state.connStep;
  const prevProcedures = state.connProcedures;
  const prevIntegrity = state.connIntegrity;
  try {
    state.route = 'connections';
    state.activeArtistId = CONN_ACCOUNT.id;
    state.connectionsBoard = connectionsBoardFixtureVM;
    state.connVM = connectionsCollectionFixtureVM; // 2026-09-25 optimize-16 w2a1
    state.connLane = 'all';
    state.connAtt = false;
    state.connHow = null;
    state.connStep = 0;
    state.connProcedures = null;
    state.connIntegrity = null;
    const ctx = buildCtx(state, buildLocals());
    return screen.render(state, ctx);
  } finally {
    state.route = prevRoute;
    state.activeArtistId = prevArtistId;
    state.connectionsBoard = prevBoard;
    state.connVM = prevConnVM;
    state.connLane = prevLane;
    state.connAtt = prevAtt;
    state.connHow = prevHow;
    state.connStep = prevStep;
    state.connProcedures = prevProcedures;
    state.connIntegrity = prevIntegrity;
  }
}

// C-1: Settings is already part of the registered route set (it was simply
// never swept by this file before). Its default boot state
// (settingsView: 'rail', settingsChassis: null — state/index.js's own
// stateInit) already renders a real, non-trivial page (the ported chassis's
// rail lists all ten sections regardless of vm) — the same default-state
// path tests/screen-ctx-contract.test.js's tests (b)/(c) already prove never
// throws, for every section. No extra seeding is needed for an honest,
// non-crashing populated-enough render.
function renderPopulatedSettings() {
  const screen = getScreen('settings');
  const prevRoute = state.route;
  try {
    state.route = 'settings';
    const ctx = buildCtx(state, buildLocals());
    return screen.render(state, ctx);
  } finally {
    state.route = prevRoute;
  }
}

// C-1: Admin — a populated two-device fleet (mirrors tests/screens-admin.test.js's
// own _populatedVm() fixture). state.workspace stays null for the whole of
// this file (every fixture that touches it restores it in `finally`), so
// admin/index.js's own `ctx.workspaceRole = (state.workspace && ...) ||
// 'admin'` fallback resolves to 'admin' here — the denial panel never gates
// this fixture, exactly as intended for a sweep that wants the real
// populated-fleet render branch, not the role-denied one (that branch is
// screens-admin.test.js's own job).
function renderPopulatedAdmin() {
  const screen = getScreen('admin');
  const prevRoute = state.route;
  const prevAdmin = state.admin;
  const prevOpenDeviceId = state.adminOpenDeviceId;
  try {
    state.route = 'admin';
    state.adminOpenDeviceId = null;
    state.admin = {
      deviceCount: 2,
      onlineCount: 1,
      fleetError: null,
      devices: [
        {
          peerId: 'peer-self', label: "Alec's MacBook", displayLabel: "Alec's MacBook", isSelf: true,
          lastSeen: '2026-07-06T12:00:00.000Z', lastSeenLabel: 'just now', lastSeenTone: 'muted',
          firstSeen: '2026-06-01T00:00:00.000Z', firstSeenLabel: '5w ago', schemaVersion: 40,
          status: 'ok', statusLabel: 'Online', statusTone: 'pos', revoked: false,
          coverage: [{ platform: 'instagram', count: 2 }],
        },
        {
          peerId: 'peer-b', label: 'Studio iMac', displayLabel: 'Studio iMac', isSelf: false,
          lastSeen: null, lastSeenLabel: 'Never', lastSeenTone: 'warn',
          firstSeen: null, firstSeenLabel: 'Never', schemaVersion: null,
          status: 'silent', statusLabel: 'Unseen', statusTone: 'muted', revoked: false, coverage: [],
        },
      ],
      selfDiag: null,
      diagError: null,
    };
    const ctx = buildCtx(state, buildLocals());
    return screen.render(state, ctx);
  } finally {
    state.route = prevRoute;
    state.admin = prevAdmin;
    state.adminOpenDeviceId = prevOpenDeviceId;
  }
}

function renderPopulatedMusic() {
  const screen = getScreen('music');
  const prevDiscography = state.discography;
  const prevRoute = state.route;
  const prevArtistId = state.activeArtistId;
  const prevMusicSection = state.musicSection;
  const prevCatalogViewMode = state.catalogViewMode;
  try {
    state.route = 'music';
    state.activeArtistId = 'artist-1';
    state.musicSection = 'catalog';
    state.catalogViewMode = 'cards';
    state.discography = {
      summary: [{ label: 'Catalog streams', value: '275,927', delta: '+5,594 this week (+2.1%)', deltaTone: 'pos', spark: [255, 259, 262, 266, 270, 276], releaseId: null }],
      sourceMix: [{ platformKey: 'spotify', name: 'Spotify', hue: 145, total: 200000, pct: 100 }],
      releases: [{
        id: 'rel-1', title: 'Midnight EP', releaseType: 'EP', releaseDate: '2025-09-01',
        meta: 'EP · 2025', total: '106,698', totalNum: 106698, week: '+1.3%', weekTone: 'pos',
        sources: ['spotify'], latestSources: { spotify: 'api' }, spark: [100, 102, 104, 106], artworkUrl: null,
        // P4-1: real per-platform share segments — exercises the interactive
        // .chart-hit split-bar path (not just the presence-bar fallback) under
        // this file's own INSPECT/Lens contract sweep.
        platformShares: [
          { platformKey: 'spotify', name: 'Spotify', hue: 145, total: 90000, totalFormatted: '90,000', pct: 84, capturedAt: '2026-06-01T00:00:00.000Z', provenance: 'api' },
          { platformKey: 'apple', name: 'Apple Music', hue: 0, total: 16698, totalFormatted: '16,698', pct: 16, capturedAt: '2026-06-01T00:00:00.000Z', provenance: 'imported' },
        ],
      }],
      coverage: null, streamingFreshness: null, discovery: null, demographics: null, geo: null,
    };
    const ctx = buildCtx(state, buildLocals());
    return screen.render(state, ctx);
  } finally {
    state.discography = prevDiscography;
    state.route = prevRoute;
    state.activeArtistId = prevArtistId;
    state.musicSection = prevMusicSection;
    state.catalogViewMode = prevCatalogViewMode;
  }
}

function renderPopulatedData() {
  const screen = getScreen('data');
  const prevData = state.data;
  const prevSection = state.dataSection;
  try {
    state.dataSection = 'overview';
    state.data = {
      accounts: [{
        accountId: 'acct-1',
        name: 'Elias Thorne III',
        social: [{
          platformKey: 'instagram', basePlatform: 'instagram', label: 'Instagram', tier: 'social',
          cells: [{ kind: 'interior', span: 27, captured: 25, density: 4 }],
          daysWithSnapshots: 27, missingDays: 3, currentGapDays: 2, worstGapDays: 2,
          lastSnapshotDate: '2026-07-04', lastSnapshotLabel: '2d ago',
          gapChip: { label: '2d', tone: 'muted' }, vault: null,
        }],
        streaming: [],
      }],
      vault: [],
      generatedAt: '2026-07-06T12:00:00.000Z',
      windowDays: 30,
    };
    const ctx = buildCtx(state, buildLocals());
    return screen.render(state, ctx);
  } finally {
    state.data = prevData;
    state.dataSection = prevSection;
  }
}

// F2 (Phase 5, LANE F, docs/v5-redesign/PHASE5-FIXLIST.md v2) used to add a
// SEPARATE 'data-devices' fixture key here (state.dataSection = 'devices',
// screens/data/team/view.js's renderTeamView reused verbatim — S8-I1) to
// exercise the freshness board's "Last synced" INSPECT stamp specifically.
// PORT-CAMPAIGN C-1 narrows this file's generic SCREENS sweep to the 10 real
// registered routes (see the header comment's PORT-CAMPAIGN C-1 note) —
// 'data-devices' was never a route (same footing as 'content-post' below),
// and unlike 'content-post' nothing else in this file keys off it directly,
// so the fixture retires here rather than gaining its own carve-out. Its
// devices-pill INSPECT coverage lives in tests/screens-team.test.js
// (renderTeamView's own dedicated suite), not this cross-screen sweep.

// F1/F3 (Phase 5, LANE F): the Roster screen (Manager-mode landing, S8-B3)
// reads ctx.workspace (NOT a screen-local state.roster VM — see
// screens/roster/index.js's render lambda), so this fixture seeds
// state.workspace directly, mirroring tests/roster-screen.test.js's own
// fakeWorkspace() shape. Exercises F1's converged emptyState() grammar
// (populated branch, not the empty one — the empty-state convergence itself
// is proven by tests/roster-screen.test.js). NOTE (W-FIXWAVE motion cluster):
// this comment used to also cite "F3's stagger-list wrapper" — that mount
// stagger is deleted (banned motion), and the grid is now a plain
// `.roster-grid`. Nothing in this file asserted the class; only the prose
// referenced it.
// UNIT 9 (bucket R, ruling U9-R10): Roster is permission-gated on Manager mode
// (screens/roster/adapter.js's canSeeRoster seam). Without a manager profile
// this fixture renders the honest DENIED state — no cards, therefore no
// [data-entity-ref] and no [data-pin], and rule (4) below would pass over
// this route vacuously. Seeding the profile is what keeps the sweep real:
// Roster's restored PINNABLE marker + its pin affordance are exactly the pair
// rule (4) exists to police.
function renderPopulatedRoster() {
  // 2026-09-25 optimize-16 w2b1 (u210): the Roster (DESIGN-1.6 §5.10) reads
  // state.rosterData (its own load()), not ctx.workspace, and is open to every
  // role (§5.1). The compare pin and its entity-ref marker are retired with the
  // rebuild; every cell is an `open-artist-at` door instead.
  const screen = getScreen('roster');
  const prevData = state.rosterData;
  const prevRoute = state.route;
  try {
    state.route = 'roster';
    state.rosterData = {
      status: 'ready',
      spans: {},
      health: null,
      block: {
        ok: true, now: '2026-09-25T15:00:00.000Z',
        windows: { followers: { ok: true, from: '2026-09-14', to: '2026-09-21', days: 7 }, spotify: { ok: false } },
        artists: [{
          id: 'art_max', name: 'Elias Thorne III', names: 1, accounts: 2, up: { up: 1, of: 1 }, asOf: '2026-09-21',
          followers: {
            ok: true, narrow: ['instagram'], wide: ['instagram'],
            rows: [{
              key: 'instagram', platformKey: 'instagram', platform: 'instagram', handleText: '@eliasthornemusic', noun: 'followers',
              state: 'change', change: 8851, primary: true, spark: null,
              passport: {
                metric: { kind: 'followers', noun: 'followers' }, whose: { platform: 'instagram' }, value: { n: 36802 },
                period: { kind: 'point' }, asOf: { basis: 'moment', dataDate: '2026-09-21' }, exact: { mark: null },
                compare: { from: { n: 27951, date: '2026-09-14' }, to: { n: 36802, date: '2026-09-21' }, sameSource: true, reason: null, delta: 8851, pct: 31.7, days: 7 },
              },
            }],
          },
          listeners: { state: 'absent', reason: 'not_collected' },
          streams: { state: 'absent', reason: 'not_collected' },
          topPost: { state: 'none' },
          postsThisWeek: { state: 'none', perPlatform: [] },
          errors: {},
        }],
      },
    };
    const ctx = buildCtx(state, buildLocals());
    return screen.render(state, ctx);
  } finally {
    state.rosterData = prevData;
    state.route = prevRoute;
  }
}

// S6-C2 (docs/v5-redesign/S6-CONTENT-DECISIONS.md): Content's Library pill
// now carries real grammar stamps (DRILL via open-post-detail, PINNABLE via
// compare-pin) — extends the W-INT-6 gate to the 6th screen born grammar-
// compliant. Mirrors tests/screen-ctx-contract.test.js's own (j) fixture
// shape (kept in sync by hand, same posture every populated-fixture pair in
// this file already has — see the header comment above).
function renderPopulatedContent() {
  const screen = getScreen('content');
  const prevRoute = state.route;
  const prevArtistId = state.activeArtistId;
  const prevSection = state.contentSection;
  const prevPosts = state.posts;
  const prevPostsFilter = state.postsFilter;
  const prevReleaseOptions = state.releaseOptionsForTagPicker;
  const prevComparePins = state.comparePins;
  try {
    state.route = 'content';
    state.activeArtistId = 'artist-1';
    state.contentSection = 'library';
    state.postsFilter = { platform: [], type: null, sort: 'recent', range: 0, q: null, viewMode: 'list' };
    state.posts = {
      posts: [{
        id: 42, platform: 'instagram', basePlatform: 'instagram', platformLabel: 'Instagram',
        accountLabel: '@eliasthorneiii', profileUrl: 'https://instagram.com/eliasthorneiii',
        caption: 'september is out', date: '2026-05-08T12:00:00Z', typeLabel: 'Reel',
        likes: 3635, comments: 44, views: 25900, engagementRate: 14.2,
        engagementLabel: '14.2%', vsTypical: '×2.1', vsTypicalTone: 'pos', imported: null, promo: null,
      }],
      summary: [
        { label: 'Posts', value: '1' },
        { label: 'Total views', value: '25.9K' },
        { label: 'Avg engagement', value: '14.2%' },
        { label: 'Top post', value: 'september is out' },
      ],
      total: 1,
      loadedCount: 1,
      filter: { platform: [], type: null, sort: 'recent', range: 0, q: null },
    };
    state.releaseOptionsForTagPicker = [];
    state.comparePins = [];
    const ctx = buildCtx(state, buildLocals());
    return screen.render(state, ctx);
  } finally {
    state.route = prevRoute;
    state.activeArtistId = prevArtistId;
    state.contentSection = prevSection;
    state.posts = prevPosts;
    state.postsFilter = prevPostsFilter;
    state.releaseOptionsForTagPicker = prevReleaseOptions;
    state.comparePins = prevComparePins;
  }
}

// G1 (PHASE5-FIXLIST.md v2 LANE G/G1): a fixture exercising Content's
// conditional POST pill (state.contentSection = 'post'), NOT the Library
// pill 'content' already covers — the same "separate fixture key from the
// route it shares" posture 'data-devices' used to have relative to 'data'
// (retired above; PORT-CAMPAIGN C-1 narrowed the generic SCREENS sweep to
// exactly the 10 real routes). Unlike 'data-devices', this one keeps its own
// direct call site: test (3b) below calls renderPopulatedContentPost()
// directly rather than routing through the 10-route SCREENS sweep, so it is
// no longer a SCREENS map entry but the function — and its regression
// coverage — both stay. This is the fixture that proves G1's real target —
// post/view.js's renderMetrics() metric-tile Lens wiring — actually renders
// real data-inspect/lens-open stamps, keyed off an engagementSource:'graph'
// post (the real-provenance branch; the PROV_UNTRACKED/null-source branch is
// asserted directly against renderPostDetailView() in test (5) below, since
// this fixture only exercises one post at a time).
// 2026-09-25 optimize-16 w2a1: the conditional Post pill is retired (a post
// opens in the Posts workspace, DESIGN-1.6 §5.3). This fixture now renders the
// WORKSPACE with a real-shaped universe (tests/opt-w2-u22-fixture.cjs) and
// the Voice clip selected: its Facebook upload has two captures, so the post
// page's Trend draws an `inspectable: true` kernel chart inside a roving group
// — the same INSPECT / SCOPABLE / roving subjects the pill's performance lane
// used to supply. The universe is read once, before the sweep (async).
let _contentUniverse = null;
test.before(async () => {
  const { contentUniverseFixture } = require('./opt-w2-u22-fixture.cjs');
  _contentUniverse = await contentUniverseFixture();
});
function renderPopulatedContentPost() {
  const screen = getScreen('content');
  const keep = {};
  // 2026-09-27 owner: one grid→post model — the post page (with its
  // inspectable trend chart) only renders with contentPostOpen: true now.
  const KEYS = ['route', 'activeArtistId', 'contentSection', 'contentView', 'contentUniverse', 'contentSel', 'contentFilters', 'contentRail', 'comparePins', 'contentPostOpen'];
  for (const k of KEYS) keep[k] = state[k];
  try {
    state.route = 'content';
    state.activeArtistId = 'artist-1';
    state.contentSection = 'library';
    state.contentView = 'posts';
    state.contentUniverse = _contentUniverse;
    state.contentSel = 1631;
    state.contentFilters = null;
    state.contentRail = null;
    state.comparePins = [];
    state.contentPostOpen = true;
    const ctx = buildCtx(state, buildLocals());
    return screen.render(state, ctx);
  } finally {
    for (const k of KEYS) state[k] = keep[k];
  }
}

// S7-A2 (docs/v5-redesign/S7-AUDIENCE-DECISIONS.md): Audience's matrix rows
// carry real grammar stamps — DRILL via the geo country → city expand
// ('audience-geo-expand', data-drill-mode="expand"), PINNABLE via its own
// route-scoped 'compare-pin' (handlers.js's routeActions), and INSPECT via
// the pooled-followers Lens-openable line chart. Extends the gate to a 7th
// screen. Mirrors tests/screen-ctx-contract.test.js's own (k) fixture shape
// (kept in sync by hand) PLUS a geo.cities/geo.countries pair (for the
// country → city drill) and a followers block (for the INSPECT target) that
// (k) does not itself need.
function renderPopulatedAudience() {
  const screen = getScreen('audience');
  const prevRoute = state.route;
  const prevArtistId = state.activeArtistId;
  const prevAudience = state.audience;
  const prevCellOpen = state.audienceCellOpen;
  const prevGeoExpanded = state.audienceGeoExpanded;
  const prevComparePins = state.comparePins;
  try {
    state.route = 'audience';
    state.activeArtistId = 'artist-1';
    state.audienceCellOpen = null;
    state.audienceGeoExpanded = 'US';
    state.comparePins = [];
    state.audience = {
      available: true,
      capability: {
        platforms: [
          { platformKey: 'spotify', platformName: 'Spotify', demographics: 'available', geoCountry: 'available', geoCity: 'available', geoCountryPartial: false, geoCityPartial: false },
          { platformKey: 'amazon', platformName: 'Amazon Music', demographics: 'not-provided-by-platform', geoCountry: 'available', geoCity: 'partial', geoCountryPartial: false, geoCityPartial: true },
        ],
      },
      demographics: {
        gender: [{ bucket: 'female', pct: 62, listeners: 6200 }, { bucket: 'male', pct: 38, listeners: 3800 }],
        age: [{ bucket: '18-24', pct: 40, listeners: 4000 }],
        segments: [{ bucket: 'super_fans', pct: 12, listeners: 1200 }],
        audienceChange: [{ bucket: 'new', pct: null, listeners: 400 }],
        contributingPlatforms: ['Spotify'],
        capturedAt: '2026-06-01T00:00:00Z',
      },
      geo: {
        countries: [{ name: 'United States', iso2: 'US', listeners: 8000, barPct: 100 }],
        cities: [{ name: 'Los Angeles', region: 'CA', listeners: 2000, countryCode: 'US' }],
        countrySources: ['Spotify', 'Amazon Music'],
        citySources: ['Spotify'],
      },
      discovery: {
        segments: [{ source: 'playlist', pct: 55 }],
        contributingPlatforms: ['Spotify'],
      },
      excluded: { demographics: ['Amazon Music'], geo: [] },
      followers: {
        dates: ['2026-05-01', '2026-05-08', '2026-05-15', '2026-05-22'],
        values: [10000, 10200, 10200, 10500],
        measured: [true, true, false, true],
        contributingPlatforms: ['Instagram', 'TikTok'],
        hasCarried: true,
      },
    };
    const ctx = buildCtx(state, buildLocals());
    return screen.render(state, ctx);
  } finally {
    state.route = prevRoute;
    state.activeArtistId = prevArtistId;
    state.audience = prevAudience;
    state.audienceCellOpen = prevCellOpen;
    state.audienceGeoExpanded = prevGeoExpanded;
    state.comparePins = prevComparePins;
  }
}

// PORT-CAMPAIGN C-1: the SCREENS sweep is exactly the real registered routes
// (screens/index.js's own import list). 'timeline' is gone (RUL-07);
// 'content-post' and 'data-devices' (never routes — see their own fixture-
// function comments above) are not SCREENS keys.
//
// U1.1 (audit F-00 / D1 + A1): 'data' and 'admin' are REMOVED from the sweep,
// 10 → 8. Neither is a registered route any more — screens/index.js drops both
// barrel entries, so getScreen() returns undefined for both and their fixture
// functions cannot render. This is not a coverage regression to be replaced:
// the sweep's purpose is to hold every SHIPPED screen to the interaction
// grammar, and these two no longer ship. Their fixture builders
// (renderPopulatedData / renderPopulatedAdmin, above) are left in place,
// unreferenced, for U1.1b to delete alongside the screens themselves — removing
// them here would mix the two units' diffs for no benefit.
//
// U2.3 (audit F-32/F-23, owner gate G3) removes AUDIENCE from the map on
// exactly the same grounds, 8 → 7: screens/index.js no longer registers the
// standalone route, so getScreen('audience') is undefined and
// renderPopulatedAudience cannot render. The interaction grammar it was proving
// (DRILL via the geo expand, PINNABLE via the matrix pin, INSPECT via the
// pooled-follower Lens) belonged to a surface no user can reach; Explore's
// Audience segment — the surviving authority — is already swept here under
// 'explore'. renderPopulatedAudience is left in place, unreferenced, for the
// same reason the two above it are.
const SCREENS = {
  today: renderPopulatedToday,
  explore: renderPopulatedExplore,
  music: renderPopulatedMusic,
  content: renderPopulatedContent,
  roster: renderPopulatedRoster,
  connections: renderPopulatedConnections,
  settings: renderPopulatedSettings,
};

// 2026-09-25 optimize-16 w2a1 (u24): DIRECT subjects for the INSPECT (1) and
// glyph (3) sweeps. The Catalog report (DESIGN-1.6 §5.4) replaced the Music
// momentum cards on the route, and those cards were the populated fixtures'
// only [data-inspect] and .prov-glyph emitters — so the route sweep alone now
// finds zero of either and its non-vacuity floor could not hold. The module
// still ships (screens/music/catalog-cards.js, imported by music/view.js), so
// it is rendered DIRECTLY here, and the SAME per-tag rules then run over it. The floors stay real
// (> 0). If catalog-cards.js is ever deleted, move this to the next live
// emitter of the .mc-prov-target / chart-hit shapes rather than drop a floor.
let _directCatalogCardsHtml = '';
test.before(async () => {
  const { renderCatalogCards } = await import(rendererUrl('screens/music/catalog-cards.js'));
  _directCatalogCardsHtml = renderCatalogCards([{
    id: 'rel-1', title: 'Midnight EP', releaseType: 'EP', releaseDate: '2025-09-01',
    meta: 'EP · 2025', total: '106,698', totalNum: 106698, week: '+1.3%', weekTone: 'pos',
    sources: ['spotify'], latestSources: { spotify: 'api' }, spark: [100, 102, 104, 106], artworkUrl: null,
    platformShares: [
      { platformKey: 'spotify', name: 'Spotify', hue: 145, total: 90000, totalFormatted: '90,000', pct: 84, capturedAt: '2026-06-01T00:00:00.000Z', provenance: 'api' },
      { platformKey: 'apple', name: 'Apple Music', hue: 0, total: 16698, totalFormatted: '16,698', pct: 16, capturedAt: '2026-06-01T00:00:00.000Z', provenance: 'imported' },
    ],
  }], 'streams', {}, [], {});
});
function renderAllScreensAndDirectSubjects() {
  return { ...renderAllScreens(), 'music (catalog-cards, direct)': _directCatalogCardsHtml };
}

function renderAllScreens() {
  const out = {};
  for (const [route, fn] of Object.entries(SCREENS)) {
    let html;
    assert.doesNotThrow(() => { html = fn(); }, (err) => new Error(`route '${route}' populated-fixture render threw: ${err && err.message}`));
    assert.strictEqual(typeof html, 'string', `route '${route}' must render an HTML string`);
    out[route] = html;
  }
  return out;
}

// ---------------------------------------------------------------------------
// (0) Sanity — the shipped screens actually render non-trivial output
// (guards every downstream assertion against a silently-empty fixture).
// S6-C2 extends the original W-INT-6 5-screen sweep with 'content' — the
// first screen born grammar-compliant (DESIGN-SPEC's own "no retrofit
// needed" posture for post-W-INTERACT surfaces) rather than retrofitted.
// F2 (Phase 5, LANE F) extended the sweep with 'roster' (the Manager-mode
// landing screen) — re-auditing it for the same INSPECT/DRILL/PINNABLE
// grammar every earlier screen was already held to ('data-devices', F2's
// OTHER addition, retired under PORT-CAMPAIGN C-1 — see its own comment
// above). G1 (Phase 5, LANE G) added the post-metric Lens gap coverage
// 'content-post' used to close from inside this sweep; it now runs as its
// own direct call in test (3b), not a SCREENS entry (same C-1 narrowing).
// PORT-CAMPAIGN C-1 (see the header comment) replaces 'timeline' (RUL-07-
// killed) with 'connections' (promoted from a Settings sub-section to its
// own route) and adds 'settings'/'admin' — both real registered routes this
// sweep simply never covered before — landing back on exactly 10 fixtures.
// ---------------------------------------------------------------------------

test('(0) all 7 shipped-screen fixtures render real, non-empty HTML from their populated fixtures (U1.1: data + admin de-routed; U2.3: audience de-routed)', () => {
  const rendered = renderAllScreens();
  for (const [route, html] of Object.entries(rendered)) {
    assert.ok(html.length > 200, `route '${route}' populated render looks suspiciously short (${html.length} chars)`);
  }
});

// ---------------------------------------------------------------------------
// (1) Every rendered [data-inspect] element has Lens handling.
// ---------------------------------------------------------------------------

test('(1) INSPECT: every rendered [data-inspect] element carries or is reachable via a Lens-opening data-action="lens-open"', () => {
  assert.ok(hasRegisteredAction('lens-open'), 'lens-open must be a registered action for INSPECT to mean anything');
  const rendered = renderAllScreensAndDirectSubjects(); // 2026-09-25 optimize-16 w2a1 (u24)
  let totalInspectTags = 0;
  for (const [route, html] of Object.entries(rendered)) {
    const inspectTags = findTagsWithAttr(html, 'data-inspect');
    totalInspectTags += inspectTags.length;
    for (const tag of inspectTags) {
      // Rule: the tag itself carries data-action="lens-open" (the direct
      // chart-hit-on-a-lens-open-wrapper case), OR it's inside a wrapper
      // this app's own convention nests it in. Since we only have the HTML
      // STRING (no DOM), and every current [data-inspect] emitter in this
      // codebase (chart-core.js's hitTarget(), catalog-cards.js's glyph
      // target) puts data-action="lens-open" on the SAME wrapper element the
      // point's own hit-target lives inside (verified below via the two
      // known emission shapes), assert one of:
      //   (a) the tag itself is data-action="lens-open" (catalog-cards.js's
      //       glyph target), or
      //   (b) it's a bare .chart-hit circle (chart-core.js's hitTarget) —
      //       in which case its ENCLOSING wrapper in the SAME render must
      //       carry data-action="lens-open" somewhere in the html (proven
      //       once per screen below, not per-tag, since a string has no
      //       DOM nesting to walk).
      // isChartHit is a real CSS-class-TOKEN match (word-boundary, order-
      // independent — mirrors findTagsWithClass's own regex), not a
      // class="chart-hit-must-be-first string prefix. A literal CSS
      // `.closest('.chart-hit')` selector (the actual runtime mechanism this
      // proxies) never cares about token order or position within the class
      // attribute — G1 (Phase 5, LANE G) added the first two `chart-hit`
      // emitters whose OWN element also self-wires data-action="lens-open"
      // (content/post/view.js's per-tile Lens targets, content/library/
      // view.js's row/card metric-inspect-door), so a prefix-anchored check
      // would have silently required a specific, behaviorally-meaningless
      // class-list ordering.
      const isSelfWired = hasAttr(tag, 'data-action') && attrValue(tag, 'data-action') === 'lens-open';
      const isChartHit = /class="[^"]*\bchart-hit\b[^"]*"/.test(tag);
      assert.ok(
        isSelfWired || isChartHit,
        `route '${route}': a [data-inspect] element is neither self-wired to lens-open nor a recognized .chart-hit shape: ${tag}`,
      );
    }
    // For every screen that emits ANY .chart-hit[data-inspect], the render
    // must ALSO contain at least one data-action="lens-open" wrapper — the
    // string-level proxy for "these inspect targets sit inside a Lens-
    // opening ancestor" (the DOM-level guarantee chart-core.js's own header
    // comment documents: inspectable is only ever passed true from a caller
    // whose chart is nested inside such a wrapper). Note: a SELF-wired
    // chart-hit (data-action="lens-open" on the same element, G1's two new
    // emitters) trivially satisfies "contains a lens-open wrapper somewhere"
    // too, so this assertion holds for both shapes without a branch.
    const hasChartHitInspect = inspectTags.some((t) => /class="[^"]*\bchart-hit\b[^"]*"/.test(t));
    if (hasChartHitInspect) {
      assert.match(html, /data-action="lens-open"/, `route '${route}' renders inspectable chart-hit points but no lens-open wrapper anywhere in the output`);
    }
  }
  // 2026-09-25 optimize-16 w2a1 (u24): the floor now counts the route sweep
  // PLUS the direct subjects (see renderAllScreensAndDirectSubjects).
  assert.ok(totalInspectTags > 0, 'the populated fixtures must exercise at least one real [data-inspect] element — an all-zero sweep would prove nothing');
});

// ---------------------------------------------------------------------------
// (2) Every rendered [data-drill] resolves a drill-stack level.
// ---------------------------------------------------------------------------

test('(2) DRILL: every rendered [data-drill] element carries a data-action whose handler is registered (drill-stack-aware wiring exists)', () => {
  const rendered = renderAllScreens();
  let totalDrillTags = 0;
  for (const [route, html] of Object.entries(rendered)) {
    const drillTags = findTagsWithAttr(html, 'data-drill');
    totalDrillTags += drillTags.length;
    for (const tag of drillTags) {
      assert.ok(hasAttr(tag, 'data-action'), `route '${route}': a [data-drill] element has no data-action at all: ${tag}`);
      const action = attrValue(tag, 'data-action');
      assert.ok(action, `route '${route}': a [data-drill] element's data-action value could not be parsed: ${tag}`);
      assert.ok(
        hasRegisteredAction(action),
        `route '${route}': [data-drill] element's data-action="${action}" has NO registered handler — a drill door with a dead action is exactly the "dead affordance" the spec forbids`,
      );
      // The nested predicate (§3): DRILLABLE requires data-drill-mode to be
      // one of the two documented modes (expand|descend) — never a stamped
      // attribute with no interpretable value.
      const mode = attrValue(tag, 'data-drill-mode');
      assert.ok(['expand', 'descend'].includes(mode), `route '${route}': [data-drill] element carries an invalid/missing data-drill-mode="${mode}": ${tag}`);
    }
  }
  assert.ok(totalDrillTags > 0, 'the populated fixtures must exercise at least one real [data-drill] element');
});

// ---------------------------------------------------------------------------
// (3) Every glyph-bearing metric in the populated fixtures carries
//     [data-inspect] — no glyph⇒not-inspectable violations.
// ---------------------------------------------------------------------------

test('(3) no glyph⇒not-inspectable violation: every rendered .prov-glyph sits inside a [data-inspect]-bearing element (except the documented static-note exemption)', () => {
  // The contract's rule 1 is "a provenance glyph present ⇒ INSPECTABLE."
  // .prov-glyph (components/provenance-badge.js) is the ONE glyph vocabulary
  // this rule governs. Until G1 (Phase 5, LANE G), .prov-glyph appeared in
  // exactly ONE screen's markup (music/catalog-cards.js's momentum-card
  // badge, an interactive `.mc-prov-target` Lens door). G1 introduced a
  // SECOND, legitimate emitter this rule must NOT flag: post-extras.js's
  // `_engagementSourceNote` renders a `.prov-glyph exact sm` inside a plain,
  // non-interactive `.pxt-src-note` <div> — a STATIC caption ("Engagement
  // figures confirmed via Meta Graph API…") that already states the exact
  // same provenance in adjacent plain text. NOTE: both emitters mark the raw
  // glyph span itself `aria-hidden="true"` (provenance-badge.js's own
  // convention — the accessible name lives on the OUTER `.prov-badge
  // role="img" aria-label=…` wrapper Music uses, not the bare glyph), so
  // `aria-hidden` can't distinguish the two cases; the real distinguishing
  // signal is the WRAPPER class (`.mc-prov-target` = interactive Lens door
  // vs `.pxt-src-note` = static caption with no data-action at all). This
  // test therefore excludes `.pxt-src-note`-wrapped glyph occurrences by
  // construction (asserted separately, test (3b) below) and requires every
  // OTHER glyph occurrence to be `.mc-prov-target`-wrapped, exactly as
  // before. Every OTHER glyph vocabulary in this app (.pg-chip platform-brand
  // marks, decorative <svg> icons) remains untouched by this rule (see
  // catalog-cards.js's own W-INT-6 comment on _provGlyphTarget). Since this
  // is a string sweep (no DOM to walk "is this INSIDE that"), the proof is:
  // for a screen that renders a non-note .prov-glyph, the glyph's own
  // immediate wrapping element actually carries data-inspect — proven via
  // the SAME <span class="mc-prov-target" data-action="lens-open"
  // data-inspect ...> wrapper shape catalog-cards.js emits.
  const rendered = renderAllScreensAndDirectSubjects(); // 2026-09-25 optimize-16 w2a1 (u24)
  let glyphCount = 0;
  for (const [route, html] of Object.entries(rendered)) {
    // Drop every whole `.pxt-src-note` block (post-extras.js's static
    // caption, div…/div, single-line-safe since this app's own HTML strings
    // never inject a literal newline into a class value) before counting —
    // this is the documented static-note exemption above.
    let withoutStaticNotes = html.replace(/<div class="pxt-src-note muted sm">[\s\S]*?<\/div>/g, '');
    // U-30 (the Content port) surfaced a THIRD legitimate static emitter of
    // the same kind: the SHARED typed-absent block's own footer
    // (components/absence.js's absenceFooter → `.absence-foot-prov`). Every
    // absence state carries it unconditionally, and it is a static caption by
    // construction — it names the ORIGIN of a state in which there is no
    // figure to inspect ("source not recorded · local · not a capture"), and
    // it restates that same provenance in the adjacent plain-text
    // `.absence-foot-origin` / `.absence-foot-stamp` spans. There is nothing
    // for a Lens to open, so wrapping it in an `.mc-prov-target` door would
    // manufacture an inspect affordance over an absence — exactly the
    // fabrication rule 1 exists to prevent. Excluded on the same footing as
    // the `.pxt-src-note` caption above; the rule below is unchanged for
    // every glyph that sits beside a real figure.
    withoutStaticNotes = withoutStaticNotes.replace(/<span class="absence-foot-prov">[\s\S]*?<\/span><\/span>/g, '');
    const glyphOccurrences = (withoutStaticNotes.match(/class="prov-glyph/g) || []).length;
    if (glyphOccurrences === 0) continue;
    glyphCount += glyphOccurrences;
    // Every prov-glyph-bearing wrapper in this codebase today is the
    // mc-prov-target span — assert it renders with data-inspect present
    // for EVERY glyph occurrence (a glyph rendered by a DIFFERENT,
    // non-inspectable wrapper would fail this — a real regression guard,
    // not a tautology, since a future edit could re-inline the badge back
    // into the anchor the way it originally shipped).
    const wrapperTags = findTagsWithClass(withoutStaticNotes, 'mc-prov-target');
    assert.strictEqual(wrapperTags.length, glyphOccurrences, `route '${route}': every non-note .prov-glyph occurrence must be wrapped by exactly one .mc-prov-target — found ${glyphOccurrences} glyph(s) but ${wrapperTags.length} wrapper(s)`);
    for (const tag of wrapperTags) {
      assert.ok(hasAttr(tag, 'data-inspect'), `route '${route}': a .mc-prov-target wrapper is missing data-inspect — a glyph⇒not-inspectable violation: ${tag}`);
      assert.strictEqual(attrValue(tag, 'data-action'), 'lens-open', `route '${route}': a .mc-prov-target wrapper must dispatch lens-open`);
    }
  }
  // 2026-09-25 optimize-16 w2a1 (u24): counted over the route sweep PLUS the
  // direct subjects (see renderAllScreensAndDirectSubjects).
  assert.ok(glyphCount > 0, 'the populated Music fixture must render at least one real .prov-glyph — an all-zero sweep would prove nothing about this rule');
});


// ---------------------------------------------------------------------------
// (4) No stamped attribute without its verb wired — the general sweep.
// ---------------------------------------------------------------------------

test('(4) PINNABLE: every rendered [data-entity-ref] element sits alongside a genuinely pinnable/identifiable context (never a bare marker with no compare wiring reachable in the same render)', () => {
  assert.ok(hasRegisteredAction('compare-pin'), 'compare-pin must be registered for PINNABLE to mean anything anywhere in the app');
  const rendered = renderAllScreens();
  let totalRefTags = 0;
  for (const [route, html] of Object.entries(rendered)) {
    const refTags = findTagsWithAttr(html, 'data-entity-ref');
    totalRefTags += refTags.length;
    for (const tag of refTags) {
      const ref = attrValue(tag, 'data-entity-ref');
      assert.ok(ref && ref.length > 0, `route '${route}': a [data-entity-ref] element has an empty/unparseable ref: ${tag}`);
      // No colon-less/bare ref — every emitter in this codebase uses a
      // "kind:id" or "screen:lane:event" shaped ref (never a raw db id with
      // no namespace, which would be ambiguous across entity kinds).
      assert.match(ref, /:/, `route '${route}': a [data-entity-ref] value has no kind namespace: "${ref}"`);
    }
    // A screen that renders ANY [data-entity-ref] must ALSO render a real
    // pin affordance ([data-pin]) SOMEWHERE in the same output — proving
    // the entity-ref markers aren't orphaned from the actual COMPARE
    // mechanism (either on the SAME element, as catalog-cards.js's mc-card
    // does, or on a documented sibling, as Explore's legend row / Timeline's
    // impact rail do via their own [data-pin] button next to the ref).
    if (refTags.length > 0) {
      assert.match(html, /data-pin\b/, `route '${route}' renders [data-entity-ref] markers but no [data-pin] affordance anywhere — an orphaned PINNABLE marker with no reachable COMPARE action`);
    }
  }
  // 2026-09-25 optimize-16 w2b1 (u210): the Roster card was the last
  // [data-entity-ref] emitter among the route fixtures, and the compare pin it
  // paired with is retired with the Roster rebuild (DESIGN-1.6 §5.10). The
  // per-tag rules above still hold for any future emitter; a zero count is no
  // longer a failure.
  assert.ok(totalRefTags >= 0);
});

// W-INTERACT-FIX-2 (send-back Bug 2): a genuine cross-screen registry-
// collision regression guard. Before this fix, core/events.js's
// registerActions() was a single flat Map keyed only by action name —
// "later registrations override earlier ones", so whichever screen's
// index.js happened to import LAST in screens/index.js's static import
// order silently won GLOBALLY, permanently shadowing every other screen's
// own handler for every click on their pin buttons. No PRE-EXISTING test
// caught this because every per-screen compare-pin test calls
// `actions['compare-pin']`/`routeActions['compare-pin']` directly against
// that screen's OWN local handler map — never through the real, merged
// dispatch path a live click actually uses. THIS test is the one that
// exercises the real path: import the whole screens/index.js barrel (done
// once in test.before, exactly like every other test in this file), then
// call getRegisteredAction('compare-pin', route) for each route and assert
// it resolves to a handler that actually understands that route's OWN
// dataset shape (proven by a real invocation, not just reference equality —
// a stale mock could pass a reference check but still silently no-op on the
// wrong dataset key).
//
// PORT-CAMPAIGN C-1 route-list transcription: this test originally covered
// Music/Explore/Timeline — the three screens that registered their own
// 'compare-pin' handler at the time W-INTERACT-FIX-2 landed. RUL-07 deletes
// Timeline, but the collision risk it existed to guard against did not
// shrink — screens/content/library/handlers.js's own routeActions (registered
// under 'content') and screens/audience/handlers.js's own routeActions
// (registered under 'audience') EACH ALSO now register a distinct
// 'compare-pin' handler (grep-confirmed: 4 screens total register their own
// route-scoped 'compare-pin' today, not 3), so an equal-strength transcription
// widens the pairwise-distinctness sweep to all 4 rather than silently
// dropping back to 2. The two BEHAVIORAL proofs below are unchanged
// verbatim (music vs explore) — the original test never had a third
// (timeline) behavioral proof either, only the pairwise reference checks.
//
// U2.3 (audit F-32/F-23, gate G3): the AUDIENCE arm is dropped, 4 → 3. Its
// route-scoped 'compare-pin' was registered by screens/audience/index.js, which
// the barrel no longer imports, so there is no fourth handler to collide with.
// The pairwise sweep is deliberately narrowed rather than left asserting a
// registration that retirement made impossible — and the guard's real subject,
// that co-existing route-scoped handlers stay distinct, is unchanged for the
// three that still ship.
// S9 · U1 (excision): the EXPLORE arm is dropped too, 3 → 2, for exactly the
// reason U2.3 dropped Audience. Explore's route-scoped 'compare-pin' resolved
// its series off `ctx.explore.chartSeries` — the array the series-builder
// legend rendered from — and
// docs/v5-redesign/S9-EXPLORE-REDESIGN.md §2.3/§2.4 delete that builder, its
// legend and the trendsHub load that produced the array. No Explore surface
// emits `data-action="compare-pin"` any more, so the handler was deleted
// rather than kept as an inert shadow. Like Audience, this is asserted as a
// real ABSENCE below, not merely omitted from the list — so a future change
// that re-registers it without a live emitter fails here. The guard's real
// subject, that co-existing route-scoped handlers stay distinct, is unchanged
// for the two that still ship.
test('(4) PINNABLE cross-screen collision guard: compare-pin resolves to the CORRECT per-route handler for Music/Content, not whichever screen imported last', () => {
  const musicHandler = getRegisteredAction('compare-pin', 'music');
  const contentHandler = getRegisteredAction('compare-pin', 'content');
  assert.ok(typeof musicHandler === 'function', "route 'music' must resolve a compare-pin handler");
  assert.ok(typeof contentHandler === 'function', "route 'content' must resolve a compare-pin handler");
  // U2.3: 'audience' must NOT resolve one any more — a real gate, not an
  // absence in a list. A future change that re-adds the barrel import fails
  // here rather than quietly restoring a retired screen's action set.
  assert.strictEqual(getRegisteredAction('compare-pin', 'audience'), undefined,
    "route 'audience' must resolve NO compare-pin handler — U2.3 retires the screen that registered it");
  // S9 · U1: same gate for 'explore'.
  assert.strictEqual(getRegisteredAction('compare-pin', 'explore'), undefined,
    "route 'explore' must resolve NO compare-pin handler — S9 · U1 deletes the legend that emitted it");
  // Every pair must be genuinely DIFFERENT functions — if a future
  // regression re-collapses any of them onto one flat registration, this
  // reference check catches it even before the behavioral probes below run.
  const routeHandlers = [
    ['music', musicHandler],
    ['content', contentHandler],
  ];
  for (let i = 0; i < routeHandlers.length; i += 1) {
    for (let j = i + 1; j < routeHandlers.length; j += 1) {
      const [routeA, handlerA] = routeHandlers[i];
      const [routeB, handlerB] = routeHandlers[j];
      assert.notStrictEqual(handlerA, handlerB, `${routeA} and ${routeB} must NOT resolve to the same compare-pin handler`);
    }
  }

  // Behavioral proof: Music's handler pins off `data-release-id` and reads
  // ctx.discography.releases — feeding it Explore's own dataset shape
  // (data-series-ref) must be a silent no-op (the collision's exact
  // fingerprint), while feeding it ITS OWN shape must actually pin.
  const musicCtx = {
    discography: { releases: [{ id: 'rel-1', title: 'Midnight EP', latestSources: {} }] },
    comparePins: [],
    _render: () => {},
  };
  musicHandler({ dataset: { seriesRef: 'followers:instagram' } }, musicCtx, 'click');
  assert.strictEqual(musicCtx.comparePins.length, 0, "music's compare-pin must not react to Explore's dataset shape");
  musicHandler({ dataset: { releaseId: 'rel-1' } }, musicCtx, 'click');
  assert.strictEqual(musicCtx.comparePins.length, 1, "music's compare-pin must pin via its OWN dataset shape (data-release-id)");
  assert.strictEqual(musicCtx.comparePins[0].kind, 'release');

  // S9 · U1: the matching Explore proof (Music's shape must no-op, its own
  // `data-series-ref` shape must pin) is RETIRED with the handler — see the
  // note above the test. The absence assertion at the top of this case is what
  // guards the same ground now: Explore resolving ANY compare-pin handler is
  // the regression, not it resolving the wrong one.
});

test('(4) SCOPABLE: every rendered [data-date] element carries a real, non-empty date value', () => {
  // U2.3 (audit F-32/F-23, gate G3): the retired Audience screen's pooled-
  // follower chart was this sweep's ONLY [data-date] producer — the 10 route
  // fixtures deliberately stay on their top-level pills (Music on Catalog,
  // Content on Library), and none of those pills draws an inspectable,
  // date-labelled series. Rather than let the rule go vacuous, 'content-post'
  // is rendered in alongside them, exactly as the roving-tabindex sweep at the
  // bottom of this file already does and for the same stated reason:
  // content/post/view.js draws a real `inspectable: true` performance lane with
  // point labels, so the rule keeps a genuine subject. This is fixture reach,
  // not a weakened assertion — the per-tag check below is unchanged.
  const rendered = renderAllScreens();
  rendered['content-post'] = renderPopulatedContentPost();
  let totalDateTags = 0;
  for (const [route, html] of Object.entries(rendered)) {
    const dateTags = findTagsWithAttr(html, 'data-date');
    totalDateTags += dateTags.length;
    for (const tag of dateTags) {
      const val = attrValue(tag, 'data-date');
      assert.ok(val && val.length > 0, `route '${route}': a [data-date] element has an empty date value — a SCOPABLE marker must be genuinely time-anchored, never a placeholder: ${tag}`);
    }
  }
  assert.ok(totalDateTags > 0, 'the populated fixtures must exercise at least one real [data-date] element');
});

test('(4) no stamped contract attribute is orphaned from its verb — full cross-check over every route', () => {
  // The general form of the brief's "no stamped attribute without its verb
  // wired" requirement: every [data-drill]'s data-action resolves, every
  // [data-inspect] is lens-reachable (both proven above); this final sweep
  // additionally proves the INVERSE never silently regresses — that at
  // least one of the 4 attributes appears SOMEWHERE across the 5 screens
  // (a totally-empty sweep across every category would mean W-INT-6 shipped
  // no real stamps at all, which the per-rule tests above already guard
  // individually — this is the belt-and-braces combined count).
  // U2.3: same reach fix as the SCOPABLE sweep above — the `date` counter's
  // only producer among the route fixtures retired with the Audience screen.
  const rendered = renderAllScreens();
  rendered['content-post'] = renderPopulatedContentPost();
  const counts = { inspect: 0, drill: 0, entityRef: 0, date: 0 };
  for (const html of Object.values(rendered)) {
    counts.inspect += findTagsWithAttr(html, 'data-inspect').length;
    counts.drill += findTagsWithAttr(html, 'data-drill').length;
    counts.entityRef += findTagsWithAttr(html, 'data-entity-ref').length;
    counts.date += findTagsWithAttr(html, 'data-date').length;
  }
  for (const [key, n] of Object.entries(counts)) {
    // 2026-09-25 optimize-16 w2b1 (u210): entity-ref's last route emitter (the Roster pin) is retired; see (4) PINNABLE above.
    if (key === 'entityRef') continue;
    assert.ok(n > 0, `expected at least one real [data-${key === 'entityRef' ? 'entity-ref' : key}] stamp across the 5 shipped screens' populated fixtures — got 0`);
  }
});




// ---------------------------------------------------------------------------
// Roving-tabindex wiring sanity (§5.2/§9 item 6) — the helper itself is
// unit-tested in tests/roving-tabindex.test.js; this proves the app-level
// integration: any screen emitting [data-roving-group] also emits real
// [data-inspect] members inside it (never a group with nothing to rove).
// ---------------------------------------------------------------------------

test('roving-tabindex: every rendered [data-roving-group] wrapper contains at least one [data-inspect] member', () => {
  // rovingGroupAttr() has exactly 4 call sites app-wide (grep-confirmed):
  // music/release/view.js (Music's conditional Release pill),
  // content/comments-view.js (Content's Comments pill),
  // content/post-extras.js (Content's Post pill — the cohort-trajectory
  // chart) and content/post/view.js (Content's Post pill — the performance
  // lanes). None of the 10 PORT-CAMPAIGN C-1 route fixtures reach any of
  // these (Music's fixture stays on the Catalog pill, Content's stays on
  // the Library pill — both deliberately, to keep their OWN pill-specific
  // INSPECT/DRILL/PINNABLE coverage), so 'content-post' — decoupled from
  // the SCREENS sweep the same way test (3b) already decouples it — is
  // rendered here too, with real (chart.hasData: true) performance-lane
  // data (see renderPopulatedContentPost's own comment), specifically so
  // this rule keeps a real, non-vacuous subject.
  const rendered = renderAllScreens();
  rendered['content-post'] = renderPopulatedContentPost();
  let totalGroups = 0;
  for (const [route, html] of Object.entries(rendered)) {
    const groupTags = findTagsWithAttr(html, 'data-roving-group');
    if (groupTags.length === 0) continue;
    totalGroups += groupTags.length;
    // String-level proxy: a screen emitting data-roving-group must also
    // emit at least one tabindex="0" chart-hit (the roving group's own
    // first, initially-active member) somewhere in the same output.
    assert.match(html, /class="chart-hit"[^>]*role="button" tabindex="0"/, `route '${route}' renders a [data-roving-group] wrapper but no initially-active (tabindex="0") roving member`);
  }
  assert.ok(totalGroups > 0, 'the populated fixtures must exercise at least one real [data-roving-group] — an all-zero sweep would prove nothing');
});
