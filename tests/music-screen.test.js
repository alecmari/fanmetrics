'use strict';

// tests/music-screen.test.js — Music screen (S5-M0 scaffold, D1/D3/D4;
// docs/v5-redesign/S5-MUSIC-DECISIONS.md) view + registration tests.
//
// Mirrors the conventions of tests/data-screen.test.js: node:test +
// node:assert/strict, ESM dynamic import via file:// URL, pure HTML-string
// assertions. Music merges the ALREADY-REGISTERED Discography, Release
// detail and Playlisting screens behind a three/four-pill switch — this
// file asserts:
//   (1) the three pills render, plus the conditional Release pill only when
//       state.currentReleaseId is set, with the release's own (truncated,
//       escaped) title as its label;
//   (2) the lazy Pitching-load trigger fires exactly once per visit (D3);
//   (3) the disjointness pin (S5-DECISIONS ruling 2): the four merged action
//       maps (discography + release-detail + playlisting + music's own) have
//       zero key collisions — registered count === union size;
//   (4) a populated fixture renders all three sections (+ the conditional
//       Release pill) under real data, not just the empty state.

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
function rendererUrl(rel) {
  return 'file://' + path.join(ROOT, 'renderer', 'social', rel);
}

async function loadView() {
  const mod = await import(rendererUrl('screens/music/view.js'));
  return mod.renderMusicView;
}

async function loadHandlers() {
  return import(rendererUrl('screens/music/handlers.js'));
}

// ── Fixtures ──────────────────────────────────────────────────────────────────

function discographyVm(overrides = {}) {
  return {
    summary: [
      { label: 'Catalog streams', value: '275,927', delta: '+5,594 this week (+2.1%)', deltaTone: 'pos', spark: [255, 259, 262, 266, 270, 276], releaseId: null },
      { label: 'Releases', value: '2', delta: null, deltaTone: null, spark: [], releaseId: null },
    ],
    sourceMix: [
      { platformKey: 'spotify', name: 'Spotify', hue: 145, total: 200000, pct: 100 },
    ],
    releases: [
      { id: 'rel-1', title: 'Midnight EP', releaseType: 'EP', releaseDate: '2025-09-01', meta: 'EP · 2025', total: '106,698', totalNum: 106698, week: '+1.3%', weekTone: 'pos', sources: ['spotify'], latestSources: { spotify: 'api' }, spark: [100, 102, 104, 106], artworkUrl: null },
    ],
    ...overrides,
  };
}

// S5-M1: a discography VM carrying real audience data (Discovery only, kept
// minimal) so the collapsed "Audience" card's populated (non-empty) branch
// can be exercised under the SAME enforcing tests as the empty-VM fixture.
function discographyVmWithAudience(overrides = {}) {
  return discographyVm({
    discovery: {
      platforms: [
        { platformKey: 'spotify', label: 'Spotify', available: true, segments: [{ source: 'playlist', pct: 70 }, { source: 'organic', pct: 30 }] },
      ],
    },
    ...overrides,
  });
}

function releaseDetailVm(overrides = {}) {
  return {
    id: 'rel-1',
    title: 'Midnight EP',
    artworkUrl: null,
    summary: [
      { label: 'Total streams', value: '106,698', delta: '+1.3%', deltaTone: 'pos', spark: [100, 102, 104, 106], info: null, isEmpty: false },
    ],
    chart: { hasData: true, series: [], xLabels: [], xLabelFracs: [] },
    history: [],
    ...overrides,
  };
}

// F-1 (PORT POLISH): a release VM with enough real capture data
// (vm.sparkChart + vm.table) for release-detail.js's buildCaptureGrid/
// releaseStatus to resolve 'live' — the branch that actually draws the
// ported chart panel (release-detail.js's _chartPanel). The thin
// releaseDetailVm() fixture above never clears that bar (no sparkChart), so
// it always falls into the ported panels' "calm" branch and cannot prove
// F-1's "exactly one chart, and it works" claim on its own.
function richReleaseDetailVm(overrides = {}) {
  const dates = ['2026-07-01', '2026-07-08', '2026-07-15', '2026-07-22', '2026-07-29', '2026-08-05', '2026-08-12'];
  const points = [1000, 1200, 1500, 1800, 2100, 2400, 2700];
  return releaseDetailVm({
    releaseDate: '2026-07-01',
    table: [{ platformKey: 'spotify', name: 'Spotify', total: '2,700', source: 'api' }],
    sparkChart: {
      dates,
      series: [{ platformKey: 'spotify', name: 'Spotify', points, measured: points.map(() => true) }],
    },
    ...overrides,
  });
}

function playlistingVm(overrides = {}) {
  return {
    summary: [
      { label: 'Total pitched', value: '10', sub: null },
    ],
    funnel: null,
    filters: { statuses: [], platforms: [] },
    submissions: [],
    ...overrides,
  };
}

// TASK 3-PITCHDESK: a MAPPED submission row (the shape pitching/adapter.js's
// mapSubmission emits, and the shape pitching/compute.js's pure helpers
// read directly) — used by the one-view Pitch Desk tests below to populate
// the funnel/curators/kanban/bySong sections that used to be fed by the now-
// retired standalone Pitch-ROI ledger (pitchRoiVm() below, kept only for the
// bySong popularity/shared join — see ctx.pitchRoi's own reduced role,
// documented in pitching/view.js's `_bySongPopularityIndex` header comment).
function submissionRow(overrides = {}) {
  return {
    id: 'sub-1', curator: 'DJ Nova', playlist: 'Fresh Finds', playlistUrl: '',
    playlistSaves: null, curatorEmail: '', commentLink: '',
    platformKey: 'submithub', platformName: 'SubmitHub',
    statusKey: 'accepted', statusLabel: 'Accepted', statusTone: 'pos',
    pitchType: '', track: 'Midnight Run', trackKey: 'midnight run',
    datePitched: '2026-06-01', dateResolved: '2026-06-05', dateIsResolved: false,
    feedback: '', creditsNum: null, credits: '—', source: 'extension', sourceBadge: null,
    ...overrides,
  };
}

function baseCtx(extra = {}) {
  return {
    artistName: 'Elias Thorne III',
    musicSection: 'catalog',
    catalogViewMode: 'cards',
    discography: discographyVm(),
    releaseDetailPage: null,
    currentReleaseId: null,
    playlisting: null,
    discographySort: 'streams',
    discographyExpandedGroups: {},
    discographySelect: { active: false, picked: {}, type: 'album', name: '', error: null, busy: false },
    releaseDetail: null,
    pitchCallouts: [],
    playlistingFilter: { status: '', platform: '', track: '', window: 'all', search: '' },
    playlistingFunnelPlatform: '',
    playlistingBySongPlatform: '',
    playlistingLogPitchBusy: false,
    playlistingLogPitchDraft: {},
    playlistingLogPitchError: '',
    playlistingLogPitchOpen: false,
    playlistingPage: 0,
    playlistingRowsPerPage: 15,
    playlistingSongsExpanded: false,
    playlistingSort: { key: 'date', dir: 'desc' },
    playlistingViewMode: 'rows',
    mediaCache: {},
    pitchRoi: null,
    pitchRoiCuratorsExpanded: false,
    ...extra,
  };
}

// S5-M3: a formatted Pitch-ROI ledger VM (pitch-roi.js's formatPitchRoiVM
// output shape) with one curator, one aging row, one bySong row — enough to
// exercise every ledger sub-section's populated branch.
function pitchRoiVm(overrides = {}) {
  return {
    hasAnyPitches: true,
    funnel: {
      submitted: 20, pending: 5, accepted: 10, rejected: 5, acceptRatePct: 66.7,
      perPlatform: [],
    },
    costs: {
      creditsSpentLabel: '42 credits',
      creditsRefundedLabel: null,
      costPerAcceptanceLabel: '4.2 credits',
    },
    curators: [
      { name: 'DJ Nova', pitches: 8, accepted: 5, rejected: 2, pending: 1, acceptRatePct: 71.4, lastOutcomeLabel: '3d ago', platforms: ['submithub'] },
    ],
    aging: [
      { trackTitle: 'Midnight Run', curator: 'DJ Nova', platform: 'submithub', datePitchedLabel: '20d ago', ageDays: 20, ageLabel: '20d', warnTone: true },
    ],
    bySong: [
      {
        platformKey: 'submithub', slug: 'midnight-run', trackTitle: 'Midnight Run', artistName: 'Elias Thorne III',
        popularityScore: 42, popularityThreshold: 50, totalCreditsLabel: '12 credits', refundedCreditsLabel: null,
        approvedCount: 5, approvalPct: 62.5, recipients: 8, responses: 8, shared: 3, genres: ['house'],
      },
    ],
    ...overrides,
  };
}

// ── (1) Pills ─────────────────────────────────────────────────────────────────
//
// TASK 3-SHELL (overnight-shell unit 3): the Catalog/Pitching/conditional-
// Release pill rail moved OUT of the page body into the topbar subbar
// (screens/music/index.js's registered subbar(ctx) selector) — mirrors
// Timeline's own Spine/Month toggle reconciliation exactly (see
// tests/timeline-screen.test.js's "the page body no longer renders the
// spine|month toggle" + "registers a subbar(ctx) selector" pair). The three
// tests this block used to hold (in-body pill assertions) are replaced below:
// one explicit negative pin (the in-body rail must never come back) plus a
// subbar(ctx) contract test covering the same three cases (no release / a
// release open / a long-hostile release title) the retired tests covered.

test('view: the page body no longer renders the Catalog/Pitching/Release pill rail (moved to the topbar subbar)', async () => {
  const render = await loadView();
  const noRelease = render(null, baseCtx());
  assert.doesNotMatch(noRelease, /data-action="music-section-set"/, 'the in-body pill rail is retired — its home is now the topbar subbar');
  const withRelease = render(null, baseCtx({
    currentReleaseId: 'rel-1',
    releaseDetailPage: releaseDetailVm(),
  }));
  assert.doesNotMatch(withRelease, /data-action="music-section-set"/, 'no in-body pill rail even with a release open');
});

// FR-12 (owner ruling, 2026-08-18 ~12:50, docs/v5-redesign/PORT-CAMPAIGN
// BRIEF-PREAMBLE.md): "in-body section switches WIN. The shell subbar
// retires on every screen that has an in-body equivalent — Music's
// Streaming|Pitching xtabs is the canonical case, the owner ruled it
// explicitly." The Catalog/Pitching/conditional-Release pill rail that used
// to live in screens/music/index.js's subbar(ctx) selector (mirroring
// Timeline's own Spine/Month toggle) is RETIRED, not relocated a second
// time — Music's `.mus-subnav` xtabs (screens/music/view.js's _subnav(),
// data-action="music-subnav-select") already switch Streaming/Pitching
// in-body, and the topbar subbar was rendering the identical choice a
// second time. subbar(ctx) itself is KEPT as a function (never removed
// outright, per index.js's own header comment) so layout/shell.js's
// `renderSubbar()` — `if (!subbar) return '';` — renders nothing for Music;
// it always returns null now, for every ctx shape, including one that would
// have produced live Catalog/Pitching/Release segments under the retired
// contract.
test('screens/music/index.js: subbar(ctx) is a function that always returns null (FR-12 — the topbar subbar retired in favor of the in-body .mus-subnav xtabs)', async () => {
  await import(rendererUrl('screens/music/index.js'));
  const { getScreen } = await import(rendererUrl('core/screens.js'));
  const screen = getScreen('music');
  assert.ok(screen, 'music must be registered');
  assert.strictEqual(typeof screen.subbar, 'function', 'subbar is kept as a function, not removed outright');

  // No active artist → no subbar at all (matches layout/shell.js's
  // renderSubbar() no-op-on-falsy contract).
  assert.strictEqual(screen.subbar({ activeArtistId: null }), null);
  assert.strictEqual(screen.subbar(null), null, 'must not throw on a missing ctx');

  // No release open: under the retired contract this used to produce
  // Catalog+Pitching segments. It must now be null.
  const noRelease = screen.subbar({ activeArtistId: 'artist-1', musicSection: 'catalog', currentReleaseId: null });
  assert.strictEqual(noRelease, null, 'an ordinary Catalog/Pitching ctx must not resurrect the retired segment rail');

  // A release open: under the retired contract this used to add a
  // conditional Release segment labeled with the release's own title. It
  // must now be null too — a release being open does not special-case the
  // ruling.
  const withRelease = screen.subbar({
    activeArtistId: 'artist-1', musicSection: 'release',
    currentReleaseId: 'rel-1', releaseDetailPage: releaseDetailVm(),
  });
  assert.strictEqual(withRelease, null, 'an open release must not resurrect the retired segment rail either');
});

// The old truncation contract (RELEASE_PILL_LABEL_MAX = 24 chars + ellipsis,
// unescaped at this layer) lived entirely inside the retired Release
// segment's label field. FR-12 deletes the segment, not just its escaping —
// _truncateReleaseLabel had exactly one call site (index.js's own header
// comment) and is deleted with it, so there is no truncated label left to
// pin. What survives is the same fact index.js's header comment states: a
// hostile/long release title must not make subbar(ctx) throw or leak a
// segment object of any shape — it stays the flat null every other ctx
// shape gets.
test('screens/music/index.js subbar(ctx): a long/hostile release title still resolves to null, never a truncated-or-raw segment object', async () => {
  await import(rendererUrl('screens/music/index.js'));
  const { getScreen } = await import(rendererUrl('core/screens.js'));
  const screen = getScreen('music');
  const hostileTitle = '<script>alert(1)</script> a very long release title that keeps going';
  const result = screen.subbar({
    activeArtistId: 'artist-1', musicSection: 'release',
    currentReleaseId: 'rel-1', releaseDetailPage: releaseDetailVm({ title: hostileTitle }),
  });
  assert.strictEqual(result, null, 'a hostile/long release title must not resurrect a segment object of any shape');
});

// 2026-09-25 optimize-16 w2a1 (u24): the default Catalog form is the Catalog
// REPORT (DESIGN-1.6 §5.4); the momentum-card grid is retired. This fixture has
// no Spotify readings, so the report says so and still lists every release.
test('view: selecting the Catalog pill (cards mode, the D4 default) renders the Catalog report, not the momentum cards', async () => {
  const render = await loadView();
  const html = render(null, baseCtx({ musicSection: 'catalog', catalogViewMode: 'cards' }));
  assert.match(html, /class="catr"/);
  assert.match(html, /Midnight EP/);
  assert.doesNotMatch(html, /mc-grid|mc-card/, 'the momentum cards are retired');
  assert.doesNotMatch(html, /data-recompose="catalog-releases"/, 'the report never carries the legacy slice marker');
});

// AMENDED (U2.4, audit "Compact residue"). The retired assertions were:
//
//   test('view: selecting the Catalog pill in compact mode renders the verbatim Discography table', …)
//     assert.match(html, /data-recompose="catalog-releases"/);
//     assert.match(html, /id="cat-releases-h"/);
//     assert.match(html, /Midnight EP/);
//     assert.doesNotMatch(html, /mc-grid/, 'compact mode must not also render the cards grid');
//
// They pinned exactly the composition the audit calls migration residue: the
// compact branch re-mounting the pre-merge Discography Releases section
// verbatim (its own section shell, title, count note, sort select and Group
// button) inside the workbench's centre pane. Compact is now the workbench's
// own dense listing (screens/music/catalog-compact.js). The replacement is not
// weaker: it keeps the release-rendered and no-cards-grid assertions verbatim
// and adds the retired selectors as explicit negatives plus the drill-in that
// must survive the swap.
// 2026-09-27 optimize-16: Table mode's browsing view now defaults to the
// cover GRID (catgr), with the workbench's dense listing (mus-clist) as the
// explicit List option (a per-Mac localStorage choice, catalog/view.js's
// catalogReleasesViewMode) — still never the retired legacy Discography table.
test('view: selecting the Catalog pill in compact mode renders the release grid (default) or the workbench dense listing, never the legacy Discography table (U2.4)', async () => {
  const render = await loadView();
  const html = render(null, baseCtx({ musicSection: 'catalog', catalogViewMode: 'compact' }));
  assert.match(html, /class="catgr"/, 'the release grid mounted (Grid is the default view)');
  assert.match(html, /class="catgr-card"/, 'it drew real release cards');
  assert.match(html, /Midnight EP/);
  assert.doesNotMatch(html, /mc-grid/, 'compact mode must not also render the retired cards grid');
  // The retired legacy composition, by its own selectors.
  assert.doesNotMatch(html, /data-recompose="catalog-releases"/, 'the verbatim legacy Releases section is retired from compact mode');
  assert.doesNotMatch(html, /id="cat-releases-h"/, 'and so is its section header');
  assert.doesNotMatch(html, /class="disc-head"/, 'and its table header grid');
  // The drill-in the legacy rows carried survives the swap unchanged.
  assert.match(html, /data-action="open-release"[^>]*data-release-id="rel-1"/, 'the release drill-in survives');
});

test('view: the catalogViewMode toggle is present in both modes and expresses the active mode', async () => {
  const render = await loadView();
  const cards = render(null, baseCtx({ catalogViewMode: 'cards' }));
  assert.match(cards, /data-action="catalog-view-mode-set"/);
  assert.match(cards, /data-value="cards"/);
  assert.match(cards, /data-value="compact"/);
  const compact = render(null, baseCtx({ catalogViewMode: 'compact' }));
  assert.match(compact, /data-action="catalog-view-mode-set"/);
});

// S5-FIX-1 (live-qa #1) regression: the toggle's Cards/Compact labels used to
// smuggle a pre-rendered icon() SVG string inside segmented()'s `label`,
// which escapeHtml then correctly turned into literal "&lt;svg" text on
// screen. segmented() now takes an icon NAME and renders the <svg> itself.
// 2026-09-25 optimize-16 w2a1 (u24): the toggle is the report's "Report |
// Table" segment (DESIGN-1.6 §5.4), plain labels, no icons; still never
// literal escaped markup.
test('view: the catalogViewMode toggle renders plain Report | Table labels, never literal escaped markup', async () => {
  const render = await loadView();
  const html = render(null, baseCtx({ catalogViewMode: 'cards' }));
  // 1.9 Task 8a: segmented() is the K2 kit tablist (was `.segmented` role="group").
  const toggleMatch = html.match(/<div class="kit-seg kit-seg--md" role="tablist"[^>]*>[\s\S]*?catalog-view-mode-set[\s\S]*?<\/div>/);
  assert.ok(toggleMatch, 'the catalog view-mode toggle markup must be present');
  const toggleHtml = toggleMatch[0];
  assert.ok(!toggleHtml.includes('&lt;'), 'no literal escaped markup in the toggle');
  // 2026-09-30: Releases (the cover grid, default) | Streams (the report).
  assert.match(toggleHtml, />Releases<\/span><\/button>/);
  assert.match(toggleHtml, />Streams<\/span><\/button>/);
});

test('view: momentum cards preserve the existing open-release drill-in action, unchanged from the compact table', async () => {
  const render = await loadView();
  const html = render(null, baseCtx({ catalogViewMode: 'cards' }));
  assert.match(html, /data-action="open-release"/);
  assert.match(html, /data-release-id="rel-1"/);
});

// 2026-09-25 optimize-16 w2a1 (u24): the momentum cards' per-service split
// bar, its Lens segments, provenance glyphs and presence fallback are retired
// with the cards. Service figures are never put side by side as shares on the
// catalog any more (§1.5 "Service table: never totalled"); each service's
// all-time count sits in the report's "Other services" disclosure, never
// added up (tests/opt-w2-u24-catalog-view.test.js).
test('view: the Catalog report draws no per-service split bar and no share segment', async () => {
  const render = await loadView();
  const html = render(null, baseCtx({ musicSection: 'catalog', catalogViewMode: 'cards' }));
  assert.doesNotMatch(html, /mc-split|mix-seg|mc-prov-target/);
});

test('view: the retired Audience card never renders in either catalogViewMode, even if a stale VM still carries discovery/demographics/geo fields', async () => {
  const render = await loadView();
  const staleVmWithAudienceFields = discographyVmWithAudience();
  const cards = render(null, baseCtx({ discography: staleVmWithAudienceFields, catalogViewMode: 'cards' }));
  const compact = render(null, baseCtx({ discography: staleVmWithAudienceFields, catalogViewMode: 'compact' }));
  for (const html of [cards, compact]) {
    assert.doesNotMatch(html, /mus-audience-panel/, 'the retired Audience card markup must never render');
    assert.doesNotMatch(html, /How listeners find your music/, 'the retired Discovery section body must never render');
  }
});

test('handlers: catalog-view-mode-set toggles catalogViewMode and re-renders, ignoring an unknown value', async () => {
  const { actions } = await loadHandlers();
  let renderCount = 0;
  const ctx = { catalogViewMode: 'cards', _render: () => { renderCount += 1; } };
  actions['catalog-view-mode-set']({ getAttribute: (n) => (n === 'data-value' ? 'compact' : null) }, ctx);
  assert.strictEqual(ctx.catalogViewMode, 'compact');
  assert.strictEqual(renderCount, 1);
  // Re-selecting the SAME mode is a no-op (no redundant render).
  actions['catalog-view-mode-set']({ getAttribute: (n) => (n === 'data-value' ? 'compact' : null) }, ctx);
  assert.strictEqual(renderCount, 1);
  // An unrecognized value never mutates state.
  actions['catalog-view-mode-set']({ getAttribute: (n) => (n === 'data-value' ? 'bogus' : null) }, ctx);
  assert.strictEqual(ctx.catalogViewMode, 'compact');
  assert.strictEqual(renderCount, 1);
});

// F-1 (PORT POLISH, 2026-08-18, NEW): the range control on the now-unified
// streams chart (the mockup's 7D/30D/3MO/LIFETIME select on the ported
// panel) is the one control that survives the dossier's duplicate-chart
// deletion — this pins that it is actually wired end-to-end, not just
// present in the markup. Matches 'discography-set-sort's own read pattern:
// the dropdown engine's hidden backing <select> fires a native 'change'
// with the new value on target.value (FR-5).
test('handlers: music-release-range-set (F-1\'s surviving range control) updates ctx.releaseDetail.portChartRange on change and re-renders', async () => {
  const { actions } = await loadHandlers();
  let renderCount = 0;
  const ctx = { releaseDetail: {}, _render: () => { renderCount += 1; } };
  actions['music-release-range-set']({ value: '30d' }, ctx, 'change');
  assert.strictEqual(ctx.releaseDetail.portChartRange, '30d');
  assert.strictEqual(renderCount, 1);
  // A non-'change' event (e.g. a stray click bubbling off the wrapper) must
  // not move the range — only the dropdown engine's real value change does.
  actions['music-release-range-set']({ value: 'life' }, ctx, 'click');
  assert.strictEqual(ctx.releaseDetail.portChartRange, '30d', 'a click must not move the range');
  assert.strictEqual(renderCount, 1);
});

// S7-A3: 'catalog-audience-toggle' is retired along with the Audience card
// it opened/closed — see the retirement note above the view test block.

// ── W-INT-4 (INTERACTION-SPEC.md §2 VERB 3 COMPARE) ─────────────────────────

// 2026-09-25 optimize-16 w2a1 (u24): the momentum card's compare-pin button
// is retired with the cards; the Catalog report and the rail emit no compare
// marker (no orphaned data-entity-ref). The compare-pin HANDLER below is kept
// for the surfaces that still pin releases.
test('view: the Catalog report emits no orphaned compare marker', async () => {
  const render = await loadView();
  const html = render(null, baseCtx({ musicSection: 'catalog', catalogViewMode: 'cards' }));
  assert.doesNotMatch(html, /data-entity-ref=|data-action="compare-pin"/);
});

test('handlers: compare-pin (Music) pins a release with base "streaming", derived from ctx.discography.releases', async () => {
  // W-INTERACT-FIX-2 (send-back Bug 2): compare-pin moved from the flat
  // `actions` map to a route-scoped `routeActions` map (registered via
  // registerRouteActions('music', ...) — see handlers.js's header comment)
  // so Music's handler no longer silently shadows Explore's/Timeline's own
  // 'compare-pin' via last-import-wins on the flat global registry.
  const { routeActions } = await loadHandlers();
  let renderCount = 0;
  const ctx = {
    discography: discographyVm(),
    comparePins: [],
    _render: () => { renderCount += 1; },
  };
  routeActions['compare-pin']({ dataset: { releaseId: 'rel-1' } }, ctx, 'click');
  assert.strictEqual(ctx.comparePins.length, 1);
  assert.strictEqual(ctx.comparePins[0].kind, 'release');
  assert.strictEqual(ctx.comparePins[0].entityRef, 'release:rel-1');
  assert.strictEqual(ctx.comparePins[0].base, 'streaming');
  assert.strictEqual(ctx.comparePins[0].label, 'Midnight EP');
  assert.strictEqual(renderCount, 1);
});

test('handlers: compare-pin (Music) toggles OFF when the same release is clicked again', async () => {
  const { routeActions } = await loadHandlers();
  const ctx = { discography: discographyVm(), comparePins: [], _render: () => {} };
  routeActions['compare-pin']({ dataset: { releaseId: 'rel-1' } }, ctx, 'click');
  assert.strictEqual(ctx.comparePins.length, 1);
  routeActions['compare-pin']({ dataset: { releaseId: 'rel-1' } }, ctx, 'click');
  assert.strictEqual(ctx.comparePins.length, 0);
});

test('handlers: compare-pin (Music) a rejected pin (same-base conflict) surfaces an honest ctx.notice, never a silent failure', async () => {
  const { routeActions } = await loadHandlers();
  const ctx = {
    discography: discographyVm(),
    comparePins: [{ kind: 'platform', entityRef: 'series:followers:instagram', base: 'social', label: 'Instagram · Followers' }],
    notice: null,
    _render: () => {},
  };
  routeActions['compare-pin']({ dataset: { releaseId: 'rel-1' } }, ctx, 'click');
  assert.strictEqual(ctx.comparePins.length, 1, 'the conflicting pin must not have been added');
  assert.ok(lastToast(), 'a rejection must surface an explanation');
  assert.strictEqual(lastToast().kind, 'error');
  assert.match(lastToast().text, /streaming/i);
});

test('handlers: compare-pin (Music) a missing/unknown releaseId is a silent no-op', async () => {
  const { routeActions } = await loadHandlers();
  let renderCount = 0;
  const ctx = { discography: discographyVm(), comparePins: [], _render: () => { renderCount += 1; } };
  routeActions['compare-pin']({ dataset: {} }, ctx, 'click');
  routeActions['compare-pin']({ dataset: { releaseId: 'does-not-exist' } }, ctx, 'click');
  assert.strictEqual(ctx.comparePins.length, 0);
  assert.strictEqual(renderCount, 0);
});

// 2026-09-27 optimize-16 w2c (unit 2.3): the Release pill renders the 1.6
// release page (release/page.js) instead of the ported panels stacked over
// the pane-mode dossier. The A184 / F-1 guarantees are kept on the new page:
// one title, no second page header, every release control reachable, and
// exactly ONE streams chart (the kernel's).
test('view: selecting the Release pill renders the release page (A184: one title, no second page header, every control kept)', async () => {
  const render = await loadView();
  const html = render(null, baseCtx({
    musicSection: 'release',
    currentReleaseId: 'rel-1',
    releaseDetailPage: releaseDetailVm(),
  }));
  assert.match(html, /class="rp"/, 'the release page mounts');
  assert.strictEqual((html.match(/<h1 class="pa-title"/g) || []).length, 1, 'one title (pageTitle)');
  assert.doesNotMatch(html, /page-head rel-head/, 'no duplicated full-page release header');
  assert.doesNotMatch(html, /<h1 class="page-title"/);
  for (const action of ['upload-release-cover', 'open-import', 'release-delete']) {
    assert.ok(html.includes(`data-action="${action}"`), `release control ${action} survives`);
  }
});

test('view: the Release page draws at most ONE streams chart — never the legacy dossier\'s duplicate (F-1)', async () => {
  const render = await loadView();
  const html = render(null, baseCtx({
    musicSection: 'release',
    currentReleaseId: 'rel-1',
    releaseDetailPage: richReleaseDetailVm(),
  }));
  assert.ok((html.match(/data-chart-kernel/g) || []).length <= 1, 'at most one chart');
  assert.doesNotMatch(html, /Streams over time/);
  assert.doesNotMatch(html, /Weekly history/);
  assert.doesNotMatch(html, /class="rel-mid"/);
  assert.doesNotMatch(html, /class="mrd-chart"/, 'the ported panel chart is retired with the panels');
  assert.doesNotMatch(html, /lifetime streams/i, 'the page never leads with a cross-service lifetime sum');
});

test('view: selecting the Pitching pill with a populated VM renders the verbatim Playlisting body', async () => {
  const render = await loadView();
  const html = render(null, baseCtx({ musicSection: 'pitching', playlisting: playlistingVm({ submissions: [submissionRow()] }) }));
  // 2026-09-25 optimize-16 w2b1 (u25): Pitching is the 1.6 screen (Follow-ups | Curators | Log).
  assert.match(html, /class="page ptc"/);
  // 1.9 Plan D Task 11 (S15): the tabs are the kit's K2.
  assert.match(html, /role="tab" aria-selected="true"[^>]*data-action="playlisting-set-view" data-value="followups"/);
});

test('view: selecting the Pitching pill BEFORE its lazy load resolves renders a skeleton, not the playlisting empty state', async () => {
  const render = await loadView();
  const html = render(null, baseCtx({ musicSection: 'pitching', playlisting: null }));
  assert.match(html, /sk-route/);
  assert.doesNotMatch(html, /The desk is clear/, 'must not show playlisting\'s "no vm" empty state while the lazy load is in flight');
});

// TASK 3-SHELL: the pill rail no longer lives in the page body at all (its
// home is the topbar subbar, which layout/shell.js renders independently of
// ctx.routeLoading — the subbar(ctx) selector reads ctx.musicSection/
// currentReleaseId only, so it stays visible through a loading render for
// free). This just pins the bare skeleton branch.
test('view: routeLoading with no section vm yet (first paint) renders the shared bare skeleton, no in-body pill rail', async () => {
  const render = await loadView();
  const html = render(null, baseCtx({ routeLoading: true, discography: null }));
  assert.match(html, /sk-route/);
  assert.doesNotMatch(html, /data-action="music-section-set"/, 'the pill rail is retired from the page body — its home is the topbar subbar');
});

// S5-FIX-2 (live-qa #2 root cause): a background reload (e.g. a filter/sort
// handler's ctx._rerenderWithLoad()) sets routeLoading while the active
// section's data is ALREADY present. Music must stay mounted on that
// immediate render (stale-while-revalidate) — same idiom as
// screens/explore/view.js's `routeLoading && !vm` — so scroll-keeper's
// restoreFocus has a live DOM node (e.g. the pitching status dropdown) to
// land focus back on. This used to skeleton unconditionally, which is
// exactly what tore the dropdown out of the DOM and killed focus restore.
test('view: routeLoading with the active section\'s vm already populated stays mounted (stale-while-revalidate), no bare skeleton', async () => {
  const render = await loadView();
  const html = render(null, baseCtx({ routeLoading: true, musicSection: 'catalog', discography: discographyVm() }));
  assert.doesNotMatch(html, /sk-route/, 'catalog data is already in hand — must not tear the body out for a background reload');
  assert.match(html, /Midnight EP/, 'the populated catalog body must stay rendered during the reload');
});

test('view: routeLoading on the Pitching pill with playlisting already populated stays mounted, not the bare skeleton', async () => {
  const render = await loadView();
  const html = render(null, baseCtx({ routeLoading: true, musicSection: 'pitching', playlisting: playlistingVm() }));
  assert.doesNotMatch(html, /sk-route/, 'playlisting data is already in hand — must not tear the body (incl. the status dropdown) out for a background reload');
  assert.match(html, /class="page ptc"/, 'the populated pitching body must stay rendered during the reload'); // 2026-09-25 optimize-16 w2b1 (u25):
});

test('view: routeLoading on the Release pill with releaseDetailPage already populated stays mounted, not the bare skeleton', async () => {
  const render = await loadView();
  const html = render(null, baseCtx({
    routeLoading: true,
    musicSection: 'release',
    currentReleaseId: 'rel-1',
    releaseDetailPage: releaseDetailVm(),
  }));
  assert.doesNotMatch(html, /sk-route/, 'release-detail data is already in hand — must not tear the body out for a background reload');
  assert.match(html, /Midnight EP/, 'the populated release-detail body must stay rendered during the reload');
});

// S5-FIX-2 (live-qa #2 repro, end-to-end): the exact scenario from the send-
// back — focus the Pitching status dropdown's trigger, then a filter-change
// handler fires ctx._rerenderWithLoad() (routeLoading=true render, then a
// finally-render once the reload resolves). Because playlisting-set-status's
// handler already has the full submission set in ctx.playlisting, BOTH
// renders must keep the SAME dropdown trigger id mounted (never fall back to
// the bare route skeleton) so scroll-keeper's real restoreFocus lands back on
// it. Exercises the REAL core/scroll-keeper.js (not a re-derived assertion),
// same DOM-shim convention as tests/dropdown-engine.test.js's own live-qa
// repro test.
test('view+scroll-keeper: focus on the Pitching status dropdown survives a routeLoading reload', async () => {
  const prevCSS = globalThis.CSS;
  globalThis.CSS = { escape: (s) => String(s) };
  try {
    const render = await loadView();
    const { snapshotFocus, restoreFocus } = await import(
      'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'core', 'scroll-keeper.js')
    );

    // 2026-09-25 optimize-16 w2b1 (u25): the status filter lives in the Log tab.
    const ctx = baseCtx({ musicSection: 'pitching', playlisting: playlistingVm({ submissions: [submissionRow()] }), playlistingViewMode: 'log' });

    // Render 1 (settled): find the real trigger id the pitching status
    // dropdown renders with today.
    const htmlSettled = render(null, ctx);
    const idMatch = htmlSettled.match(/id="(sa-ddbtn-playlisting-set-status[^"]*)"/);
    assert.ok(idMatch, 'the playlisting-set-status trigger must render with a discoverable sa-ddbtn- id');
    const triggerId = idMatch[1];

    // Simulate focus on that trigger (a hand-rolled DOM shim, not jsdom —
    // house convention per tests/dropdown-engine.test.js).
    let trigger = { id: triggerId, dataset: {}, focus() { doc.activeElement = trigger; } };
    const app = { contains: (el) => el === trigger };
    const doc = {
      activeElement: trigger,
      getElementById: (id) => (id === 'app' ? app : (trigger && trigger.id === id ? trigger : null)),
      querySelector(sel) {
        const m = sel.match(/^#(.+)$/);
        return m && trigger && trigger.id === m[1] ? trigger : null;
      },
    };
    doc.activeElement = trigger;

    const snap = snapshotFocus(doc);
    assert.ok(snap, 'a stable selector must be captured for the focused dropdown trigger');
    assert.equal(snap.selector, `#${triggerId}`);

    // Render 2: routeLoading=true (the handler's immediate render()) — data
    // is already in ctx.playlisting, so the trigger must still be present in
    // the output, not replaced by the bare route skeleton.
    const htmlLoading = render(null, { ...ctx, routeLoading: true });
    assert.doesNotMatch(htmlLoading, /sk-route/, 'must stay stale-while-revalidate, not skeleton, during the reload render');
    assert.match(htmlLoading, new RegExp(`id="${triggerId}"`), 'the SAME trigger id must still be present in the reload render');

    // A real innerHTML swap always resets focus to <body> and produces a NEW
    // DOM node with the SAME id (since render output is unchanged for this
    // node) — mirror that here, then confirm restoreFocus finds it.
    doc.activeElement = null;
    const trigger2 = { id: triggerId, dataset: {}, focus() { doc.activeElement = trigger2; } };
    trigger = trigger2;

    restoreFocus(snap, doc);
    assert.equal(doc.activeElement, trigger2, 'restoreFocus must land back on the reloaded trigger, not silently no-op');
  } finally {
    globalThis.CSS = prevCSS;
  }
});

// ── (2) Lazy pitching-load trigger fires once per visit (D3) ─────────────────

test('handlers: switching to the Pitching pill triggers exactly one loadPlaylistingVM + pitchRoi.load pair, not a re-fetch on a second select', async () => {
  const { actions } = await loadHandlers();
  let playlistingCalls = 0;
  let pitchRoiCalls = 0;
  let calloutsCalls = 0;
  globalThis.window = {
    api: {
      v2: {
        playlisting: { load: async () => { playlistingCalls += 1; return { summary: [], funnel: null, filters: { statuses: [], platforms: [] }, submissions: [] }; } },
        pitchRoi: { load: async () => { pitchRoiCalls += 1; return { ledger: null }; } },
        notifications: { loadCallouts: async () => { calloutsCalls += 1; return { events: [] }; } },
      },
    },
  };
  try {
    let renderCount = 0;
    const ctx = {
      activeArtistId: 'artist-1',
      musicSection: 'catalog',
      playlisting: null,
      _render: () => { renderCount += 1; },
    };
    const target = { getAttribute: (n) => (n === 'data-value' ? 'pitching' : null) };

    // First switch: fires the lazy load.
    actions['music-section-set'](target, ctx);
    assert.strictEqual(ctx.musicSection, 'pitching');
    // Allow the queued microtask (Promise.resolve().then(...)) to run.
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    assert.strictEqual(playlistingCalls, 1, 'loadPlaylistingVM must fire exactly once on the first switch');
    assert.strictEqual(pitchRoiCalls, 1, 'pitchRoi.load must fire exactly once on the first switch');
    assert.strictEqual(calloutsCalls, 1);
    assert.ok(ctx.playlisting, 'state.playlisting must be populated after the lazy load resolves');

    // Second switch (e.g. Catalog then back to Pitching within the same
    // visit): state.playlisting is already populated, so no re-fetch fires.
    actions['music-section-set']({ getAttribute: (n) => (n === 'data-value' ? 'catalog' : null) }, ctx);
    actions['music-section-set'](target, ctx);
    await new Promise((resolve) => setImmediate(resolve));
    assert.strictEqual(playlistingCalls, 1, 'a second switch back to Pitching must NOT re-fetch (already populated this visit)');
    assert.strictEqual(pitchRoiCalls, 1);
  } finally {
    delete globalThis.window;
  }
});

test('handlers: switching to the Release pill without an open release is a no-op (defensive guard)', async () => {
  const { actions } = await loadHandlers();
  let rendered = false;
  const ctx = { musicSection: 'catalog', currentReleaseId: null, _render: () => { rendered = true; } };
  actions['music-section-set']({ getAttribute: (n) => (n === 'data-value' ? 'release' : null) }, ctx);
  assert.strictEqual(ctx.musicSection, 'catalog', 'must not switch to the Release section when no release is open');
  assert.strictEqual(rendered, false);
});

// ── (3) Disjointness pin (S5-DECISIONS ruling 2) ─────────────────────────────

test('disjointness pin: the four merged action maps have zero key collisions — registered count === union size', async () => {
  const [discography, releaseDetail, playlisting, music] = await Promise.all([
    import(rendererUrl('screens/music/catalog/handlers.js')),
    import(rendererUrl('screens/music/release/handlers.js')),
    import(rendererUrl('screens/music/pitching/handlers.js')),
    import(rendererUrl('screens/music/handlers.js')),
  ]);
  const maps = [discography.actions, releaseDetail.actions, playlisting.actions, music.actions];
  const allKeys = maps.flatMap((m) => Object.keys(m));
  const uniqueKeys = new Set(allKeys);
  assert.strictEqual(
    allKeys.length,
    uniqueKeys.size,
    `expected zero collisions across the 4 merged action maps, but found ${allKeys.length - uniqueKeys.size} duplicate key(s): ${
      allKeys.filter((k, i) => allKeys.indexOf(k) !== i).join(', ')
    }`,
  );
  // 'open-release' is the one the brief specifically flagged as "known to
  // exist in ≥2" — pin that it is registered EXACTLY ONCE (by release-detail),
  // not duplicated/namespaced elsewhere.
  const openReleaseOwners = maps.filter((m) => Object.prototype.hasOwnProperty.call(m, 'open-release'));
  assert.strictEqual(openReleaseOwners.length, 1, "'open-release' must be registered by exactly one of the four merged screens");
  assert.ok(Object.prototype.hasOwnProperty.call(releaseDetail.actions, 'open-release'), "'open-release' must be release-detail's own registration");
});

test("registration: screens/music/index.js registers 'music-section-set' into the central action registry alongside the three source screens' actions", async () => {
  const { _clearActions, getRegisteredAction, hasRegisteredAction } = await import(rendererUrl('core/events.js'));
  // Import the real boot barrel (side-effect registerScreen()/registerActions()
  // calls), mirroring tests/screen-ctx-contract.test.js's own convention.
  await import(rendererUrl('screens/index.js'));
  assert.ok(hasRegisteredAction('music-section-set'));
  assert.ok(hasRegisteredAction('open-release'), 'the reused release-detail action must still be reachable after Music registers');
  assert.ok(hasRegisteredAction('discography-set-sort'));
  assert.ok(hasRegisteredAction('playlisting-set-status'));
  assert.strictEqual(typeof getRegisteredAction('music-section-set'), 'function');
  void _clearActions; // not invoked — this is the shared production registry, not reset between tests here
});

test("registration: screens/music/index.js registers route 'music' with the expected stateInit + ctxKeys", async () => {
  const { getScreen, getScreenMeta } = await import(rendererUrl('core/screens.js'));
  await import(rendererUrl('screens/index.js'));
  const screen = getScreen('music');
  assert.ok(screen, "route 'music' must be registered");
  assert.strictEqual(typeof screen.render, 'function');
  assert.strictEqual(typeof screen.load, 'function');
  const { ctxKeys, stateInit } = getScreenMeta('music');
  assert.strictEqual(stateInit.musicSection, 'catalog');
  // S5-M1 (D4): ranked cards is the default view mode. S7-A3 retired the
  // sibling catalogAudienceOpen stateInit along with the Audience card.
  // 2026-09-30 (owner decision #13): the Releases cover grid is the default.
  assert.strictEqual(stateInit.catalogViewMode, 'compact');
  assert.strictEqual(stateInit.catalogAudienceOpen, undefined, 'catalogAudienceOpen no longer exists (retired S7-A3)');
  for (const key of ['musicSection', 'discography', 'releaseDetailPage', 'currentReleaseId', 'playlisting', 'catalogViewMode']) {
    assert.ok(ctxKeys.includes(key), `expected ctxKeys to include '${key}'`);
  }
  assert.ok(!ctxKeys.includes('catalogAudienceOpen'), 'catalogAudienceOpen must not be a declared ctxKey (retired S7-A3)');
  assert.ok(!ctxKeys.includes('discographyAudience'), 'discographyAudience must not be a declared ctxKey (retired S7-A3)');
});

// ── (4) Populated fixture — all three sections under enforcement ────────────

test('screen-ctx-contract style: Music populated fixture renders under enforcement for catalog / release / pitching', async () => {
  const { getScreen, getScreenMeta } = await import(rendererUrl('core/screens.js'));
  const { buildCtx, GLOBAL_CTX_KEYS } = await import(rendererUrl('ctx/build-ctx.js'));
  const { state } = await import(rendererUrl('state/index.js'));
  await import(rendererUrl('screens/index.js'));

  const screen = getScreen('music');
  const { ctxKeys } = getScreenMeta('music');
  const allowedKeys = new Set([...GLOBAL_CTX_KEYS, ...ctxKeys]);

  function makeEnforcingProxy(target, allow, label) {
    return new Proxy(target, {
      get(t, prop, receiver) {
        if (typeof prop === 'symbol' || prop === 'then' || prop === 'toJSON' || prop === 'constructor') {
          return Reflect.get(t, prop, receiver);
        }
        if (!allow.has(prop)) {
          throw new Error(`[music-screen] '${label}' read undeclared ctx key '${String(prop)}'`);
        }
        return Reflect.get(t, prop, receiver);
      },
    });
  }

  const prevArtistId = state.activeArtistId;
  const prevRoute = state.route;
  const prevDiscography = state.discography;
  const prevReleaseDetailPage = state.releaseDetailPage;
  const prevCurrentReleaseId = state.currentReleaseId;
  const prevPlaylisting = state.playlisting;
  const prevMusicSection = state.musicSection;
  const prevCatalogViewMode = state.catalogViewMode;
  function buildLocals() {
    return {
      activeArtistInFlight: [], activeArtistCommentsInFlight: [], activeArtistPlatformsInFlight: [],
      recentRuns: [], platformRefreshingForArtist: {}, artistName: 'Elias Thorne III',
      activeArtistRefreshing: false, hasUmbrellaInFlight: false, hasUmbrellaComments: false,
    };
  }
  try {
    state.activeArtistId = 'artist-1';
    state.route = 'music';
    // S7-A3: discographyVmWithAudience() is kept only as a stale-VM-shape
    // regression fixture (the retired Audience card's fields on the VM must
    // never resurrect the card — see the dedicated test above); the
    // populated fixture here uses the plain discographyVm() since the
    // Audience card no longer exists to sweep.
    state.discography = discographyVm();
    state.currentReleaseId = 'rel-1';
    state.releaseDetailPage = releaseDetailVm();
    state.playlisting = playlistingVm();

    for (const section of ['catalog', 'release', 'pitching']) {
      state.musicSection = section;
      // S5-M1 (D4): sweep BOTH catalogViewMode branches on the Catalog
      // section, so the cards/compact branches both render at least once
      // under the SAME enforcing proxy this test already uses for the pill
      // sections (mandatory populated fixture per DESIGN-SPEC §6 — not just
      // the pristine/default combo). S7-A3 retired the sibling Audience-card
      // sweep (catalogAudienceOpen no longer exists).
      const viewModes = section === 'catalog' ? ['cards', 'compact'] : ['cards'];
      for (const mode of viewModes) {
        state.catalogViewMode = mode;
        const rawCtx = buildCtx(state, buildLocals());
        const proxyCtx = makeEnforcingProxy(rawCtx, allowedKeys, `music/${section}/${mode}`);
        let html;
        assert.doesNotThrow(() => {
          html = screen.render(state, proxyCtx);
        }, (err) => {
          throw new Error(`music section '${section}' mode '${mode}' (populated fixture) threw: ${err && err.message}`);
        });
        assert.strictEqual(typeof html, 'string');
        if (section === 'catalog') {
          assert.ok(html.includes('Midnight EP'));
          // 2026-09-25 optimize-16 w2a1 (u24): cards mode is the Catalog report.
          if (mode === 'cards') assert.ok(html.includes('class="catr"'));
          // AMENDED (U2.4, then 2026-09-27 optimize-16). Retired assertion:
          //   if (mode === 'compact') assert.ok(html.includes('data-recompose="catalog-releases"'));
          // Compact no longer re-mounts the legacy Discography Releases
          // section; it renders the release grid by default (catgr), never
          // the retired legacy composition.
          if (mode === 'compact') assert.ok(html.includes('catgr') && !html.includes('data-recompose="catalog-releases"'));
        }
        // AMENDED (port-polish A184, EQUAL STRENGTH): `rel-head` was the
        // duplicated full-page header this fix removes; `rel-dossier` is the
        // dossier's own wrapper on the same body and asserts the same thing
        // (the release body rendered), plus the pane-mode action bar that
        // replaced the header, so no control is silently dropped.
        // 2026-09-27 optimize-16 w2c (unit 2.3): the release page replaces the
        // pane-mode dossier; its controls sit in the header and under •••.
        if (section === 'release') {
          assert.ok(html.includes('Midnight EP') && html.includes('class="rp"'));
          assert.ok(html.includes('data-action="release-delete"'));
        }
        // AMENDED (U2.4, owner gate G4). Retired assertion:
        //   if (section === 'pitching') assert.ok(html.includes('Total pitched'));
        // 'Total pitched' is a CATALOG-WIDE Pitch Desk figure, and the Desk is
        // no longer stacked under the release-scoped surface — ONE scope
        // renders at a time. With this fixture (a release detail in hand) the
        // default scope is 'release', so the assertion now pins the switch
        // itself plus the scope that actually rendered.
        if (section === 'pitching') {
          assert.ok(html.includes('data-action="music-pitch-scope"'), 'the release⇄catalog scope switch renders');
          assert.ok(html.includes('data-value="release"') && html.includes('data-value="catalog"'), 'both scope segments render');
        }
      }
    }
  } finally {
    state.activeArtistId = prevArtistId;
    state.route = prevRoute;
    state.discography = prevDiscography;
    state.releaseDetailPage = prevReleaseDetailPage;
    state.currentReleaseId = prevCurrentReleaseId;
    state.playlisting = prevPlaylisting;
    state.musicSection = prevMusicSection;
    state.catalogViewMode = prevCatalogViewMode;
  }
});

// ── (5) Pitch Desk one-view consolidation (TASK 3-PITCHDESK) ────────────────
//
// The standalone Pitch-ROI ledger module (pitch-roi-view.js, renderPitchRoiLedger,
// the "pr-ledger sits ABOVE the verbatim Playlisting body" composition) is
// RETIRED — the Pitch Desk is now ONE view (renderPlaylistingView) built from
// flat section()s ("The story" / "By song" / "The curators" / "The log"). The
// funnel/cost·rate/curator-scorecard/aging-board contracts these tests used to
// pin against the separate ledger's `pr-*` markup STILL EXIST, just computed
// inline from the SCOPE-filtered playlisting submissions (pitching/compute.js)
// and rendered as `pd-*` markup — rewritten below against the real thing.
// ctx.pitchRoi is no longer a rendered ledger at all; its only remaining
// consumer is the bySong popularity/shared join (see the bySong tests further
// down) — pitchRoiVm() is kept as a fixture purely for that join.

// // 2026-09-25 optimize-16 w2b1 (u25): the Pitch Desk's funnel, COST · RATE panel,
// curator scorecards, kanban and by-song cards are RETIRED with it (DESIGN-1.6
// §5.4, decision 6). The replacement contracts are pinned here and in
// tests/opt-w2-u25-*.test.js: one approval rate with its denominator, curators
// as a real table, and the never-pitched state as a fact.
test('view: the one approval rate prints once in Performance, with its denominator', async () => {
  const render = await loadView();
  const rows = [
    submissionRow({ id: 'a', statusKey: 'accepted' }), submissionRow({ id: 'b', statusKey: 'accepted' }),
    submissionRow({ id: 'c', statusKey: 'rejected' }), submissionRow({ id: 'd', statusKey: 'pending', dateResolved: null }),
  ];
  const html = render(null, baseCtx({ musicSection: 'pitching', playlisting: playlistingVm({ submissions: rows }) }));
  assert.match(html, /66\.7% of decided pitches were approved \(2 of 3 decided\)\. The 1 awaiting a reply are left out\./);
  // B6 #42 (2026-09-30): the page's lead figure (last 90 days) prints the same rate.
  // 1.9 Plan D Task 11: the lead's rate also names itself to its number menu
  // (data-num-value), so count the printed text only.
  const printed = html.replace(/<[^>]+>/g, ' ');
  assert.equal((printed.match(/66\.7%/g) || []).length, 4, 'the lead figure, the lede, the platform row and the song row: one rate, one basis');
});

test('view: Curators is a real table ranked by approvals, with the rate and its denominator per curator', async () => {
  const render = await loadView();
  const rows = [
    submissionRow({ id: 'a', curator: 'Zed', playlist: 'Z', statusKey: 'accepted' }),
    submissionRow({ id: 'b', curator: 'Amy', playlist: 'A', statusKey: 'accepted' }),
    submissionRow({ id: 'c', curator: 'Amy', playlist: 'A', statusKey: 'accepted', track: 'Other', trackKey: 'other' }),
  ];
  const html = render(null, baseCtx({ musicSection: 'pitching', playlisting: playlistingVm({ submissions: rows }), playlistingViewMode: 'curators' }));
  assert.match(html, /<table class="ptc-tbl ptc-cur__t">/);
  assert.match(html, /<th scope="col" class="r">Approval rate<\/th>/);
  assert.ok(html.indexOf('Amy') < html.indexOf('Zed'), 'two approvals rank above one');
  assert.match(html, /100(\.0)?%<\/span><span class="ptc-rate__sub">2 of 2</);
});

test('view: never-pitched states the fact and offers one action — the hand log', async () => {
  const render = await loadView();
  const html = render(null, baseCtx({ musicSection: 'pitching', playlisting: playlistingVm({ submissions: [] }) }));
  // 1.9 Plan D Task 11 (S16): one line (K17), no figure in it.
  assert.match(html, /No pitches logged yet\./);
  // r18-writing fix 3: one action; Import CSV stays in the palette and Today.
  assert.doesNotMatch(html.slice(html.indexOf('kit-empty')), /data-action="open-import"/);
  assert.match(html, /data-action="playlisting-log-pitch"/);
});

test('handlers: pitch-roi-curators-toggle flips pitchRoiCuratorsExpanded and re-renders', async () => {
  const { actions } = await loadHandlers();
  let renderCount = 0;
  const ctx = { pitchRoiCuratorsExpanded: false, _render: () => { renderCount += 1; } };
  actions['pitch-roi-curators-toggle']({}, ctx, 'click');
  assert.strictEqual(ctx.pitchRoiCuratorsExpanded, true);
  assert.strictEqual(renderCount, 1);
  actions['pitch-roi-curators-toggle']({}, ctx, 'click');
  assert.strictEqual(ctx.pitchRoiCuratorsExpanded, false);
  assert.strictEqual(renderCount, 2);
});

// TASK 3-PITCHDESK: the retired ledger's separate "aging board" list is not
// rebuilt as its own section — the kanban's Pending column already sorts
// oldest-first and flags a card `hot` above AGING_HOT_DAYS (14d), so a second
// list would just restate the same rows a bar already draws (banned by the
// microcopy law). "The curators" section (renderCurators, pd-kanban) IS the
// aging board now — rewritten against its real pd-k-card/pd-k-age markup.
// 2026-09-25 optimize-16 w0r (r8-curators MUST-FIX 2): ages are counted to
// the PITCH DATASET CLOCK (the newest pitch capture for the artist), never
// the real clock. The fixture pins fixed calendar dates and the capture clock
// the pitching adapter attaches to vm.submissions (pitchesClock), so the
// test no longer depends on the day it runs. Was: wall-clock-relative dates.
const PITCH_CLOCK = { asOf: '2026-07-10', basis: 'capture', newestCapture: '2026-07-10', newestRecord: '2026-07-08' };
function withPitchClock(rows, clock = PITCH_CLOCK) {
  Object.defineProperty(rows, 'pitchesClock', { value: clock, enumerable: false });
  return rows;
}

test('adapter: formatPitchRoiVM shapes the raw read-model response and renders costPerAcceptance honestly at zero acceptances', async () => {
  const { formatPitchRoiVM } = await import(rendererUrl('screens/music/pitch-roi.js'));
  const raw = {
    funnel: { submitted: 4, pending: 4, accepted: 0, rejected: 0, acceptRatePct: null, perPlatform: [] },
    costs: { creditsSpent: 12, creditsRefunded: 0, costPerAcceptance: null },
    curators: [],
    aging: [{ trackTitle: 'T', curator: 'C', platform: 'groover', datePitched: '2020-01-01T00:00:00.000Z', ageDays: 30 }],
    bySong: [],
  };
  const vm = formatPitchRoiVM(raw);
  assert.strictEqual(vm.hasAnyPitches, true);
  assert.strictEqual(vm.costs.costPerAcceptanceLabel, null, 'zero acceptances must yield a null label, never a fabricated number');
  assert.strictEqual(vm.aging[0].warnTone, true, 'ageDays=30 must be tagged warn (>14d)');
});

test('adapter: formatPitchRoiVM returns null for a null/undefined raw response (channel missing/rejected), never throws', async () => {
  const { formatPitchRoiVM } = await import(rendererUrl('screens/music/pitch-roi.js'));
  assert.strictEqual(formatPitchRoiVM(null), null);
  assert.strictEqual(formatPitchRoiVM(undefined), null);
});

test('adapter: formatPitchRoiVM reports hasAnyPitches=true from bySong rows alone, even with zero pitch_submissions', async () => {
  // Mirrors pitch-roi-read-model.js's own contract: bySong reads
  // pitch_song_stats independently of pitch_submissions.
  const { formatPitchRoiVM } = await import(rendererUrl('screens/music/pitch-roi.js'));
  const raw = {
    funnel: { submitted: 0, pending: 0, accepted: 0, rejected: 0, acceptRatePct: null, perPlatform: [] },
    costs: { creditsSpent: 0, creditsRefunded: 0, costPerAcceptance: null },
    curators: [],
    aging: [],
    bySong: [{ platformKey: 'submithub', slug: 'x', trackTitle: 'Y', artistName: null, popularityScore: 10, popularityThreshold: 50, totalCredits: 5, refundedCredits: 0, approvedCount: 1, approvalPct: 100, recipients: 1, responses: 1, shared: 0, genres: [] }],
  };
  const vm = formatPitchRoiVM(raw);
  assert.strictEqual(vm.hasAnyPitches, true);
});

// XSS-escaping is a permanent contract (never deleted, only rewritten against
// new markup). Curator/track/playlist names now originate from the SCOPE-
// filtered submission rows themselves (kanban cards, curator scorecards, By
// song cards, the log table), not the retired ledger — one hostile row
// exercises all four surfaces in a single populated render.
test('XSS: a hostile curator name / track / playlist title is escaped everywhere it renders', async () => {
  const render = await loadView();
  const hostile = '<img src=x onerror=alert(1)>';
  const submissions = [submissionRow({
    curator: hostile, playlist: hostile, track: hostile, trackKey: 'hostile',
    statusKey: 'pending', dateResolved: null,
  })];
  const html = render(null, baseCtx({ musicSection: 'pitching', playlisting: playlistingVm({ submissions }) }));
  assert.doesNotMatch(html, /<img src=x onerror=alert\(1\)>/);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
});

// ── (6) Playlisting a11y fix pin (S5-M3, inherited axe hit) ─────────────────

// ── XSS / escaping ────────────────────────────────────────────────────────────

test('view: no inline on* handlers anywhere in the rendered output', async () => {
  const render = await loadView();
  const html = render(null, baseCtx({
    musicSection: 'release',
    currentReleaseId: 'rel-1',
    releaseDetailPage: releaseDetailVm(),
  }));
  assert.doesNotMatch(html, /\son[a-z]+\s*=/i);
});

test('view: a hostile artist name in the subtitle is escaped', async () => {
  const render = await loadView();
  const html = render(null, baseCtx({ artistName: '<img src=x onerror=alert(1)>' }));
  // The header band no longer prints the artist (the sidebar switcher names them).
  assert.doesNotMatch(html, /<img src=x onerror=alert\(1\)>/);
});

