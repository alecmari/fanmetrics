'use strict';

// Explore screen tests.
//
// S9 · U1 (excision) retired 40 cases from this file — the entire series-builder
// and Compare-canvas surface. They are listed by name, with their replacements,
// in the RETIRED block below. What this file covers NOW is the surface Explore
// actually renders:
//   - the chassis: the two segments (Investigations, Audience), the question
//     bar, and the canvas/evidence-rail grid
//   - the universal Lens over the canvas: content, escaping, and an honest
//     no-op for a click that misses every hit target
//   - the Audience segment's absorbed geography rows (U2.3 / D-03 / D-05): an
//     UNKNOWN capability says it is unknown, a MIXED row names each scope, and
//     no row claims a capture that reported nothing

const test = require('node:test');
// ── toast spy ────────────────────────────────────────────────────────────────
// The legacy `ctx.notice = { kind, text }` write channel migrated to direct
// core/toast.js showToast() calls; tests observe notifications through the
// __SA_TOAST_SPY__ test seam (see renderer/social/core/toast.js) instead of
// reading ctx.notice.
const _toasts = [];
globalThis.__SA_TOAST_SPY__ = (t) => { _toasts.push(t); };
require('node:test').beforeEach(() => { _toasts.length = 0; });

const assert = require('node:assert/strict');
const path = require('path');
const { allAudiencePages } = require('./fixtures/audience-all-pages.cjs');

async function loadView() {
  return import('file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'screens', 'explore', 'view.js'));
}
async function loadHandlers() {
  return import('file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'screens', 'explore', 'handlers.js'));
}

// A realistic loadTrendsHubVM()-shaped payload (mirrors
// tests/trends-comparison-builder.test.js's hubFixture — same read-model
// contract, independent copy since this file must stand alone).
function hubFixture() {
  return {
    artist: { id: 'artist-1', name: 'Elias Thorne III' },
    rangeStart: '2026-04-01',
    rangeEnd: '2026-05-06',
    rangeDays: 90,
    group: 'daily',
    metrics: {
      followers: {
        perPlatform: [
          {
            platformKey: 'instagram', basePlatform: 'instagram', username: 'eliasthorne',
            points: [
              { date: '2026-04-01', value: 100 }, { date: '2026-04-15', value: 120 },
              { date: '2026-04-22', value: 130 }, { date: '2026-05-06', value: 150 },
            ],
          },
          {
            platformKey: 'tiktok', basePlatform: 'tiktok', username: 'eliasthornetok',
            // Staggered start — begins a period AFTER instagram's first point,
            // so indexed-100's "first COMMON date" anchor is exercised.
            points: [
              { date: '2026-04-15', value: 40 }, { date: '2026-04-22', value: 44 },
              { date: '2026-05-06', value: 60 },
            ],
          },
        ],
      },
      engagement: {
        perPlatform: [
          { platformKey: 'instagram', basePlatform: 'instagram', points: [{ date: '2026-04-15', value: 40 }, { date: '2026-04-22', value: 90 }, { date: '2026-05-06', value: 55 }] },
        ],
      },
      postViews: { empty: true, reason: 'No posts with view counts in this window' },
      postsPublished: { empty: true, reason: 'No posts published in this window' },
      streamsTotal: {
        points: [
          { date: '2026-04-05', value: 500 }, { date: '2026-04-14', value: 520 },
          { date: '2026-04-19', value: 540 }, { date: '2026-05-03', value: 600 },
        ],
      },
      streamsPerPlatform: { perPlatform: [{ platformKey: 'spotify', basePlatform: 'spotify', points: [{ date: '2026-04-05', value: 500 }, { date: '2026-05-03', value: 600 }] }] },
      monthlyListeners: { empty: true, reason: 'No listener data in this window' },
      pitchesSent: { points: [{ date: '2026-04-02', value: 3 }, { date: '2026-04-30', value: 5 }] },
      pitchesAccepted: { points: [{ date: '2026-04-02', value: 0 }, { date: '2026-04-30', value: 2 }] },
    },
    markers: { releases: [{ id: 'rel-1', title: 'Midnight Run', date: '2026-04-15' }], milestones: [] },
    modules: {},
  };
}
// ─────────────────────────────────────────────────────────────────────────────
// RETIRED WITH THE SERIES BUILDER — S9 · U1 (excision).
//
// docs/v5-redesign/S9-EXPLORE-REDESIGN.md §2.3/§2.4 delete Explore's series
// builder and the Compare canvas outright: screens/explore/{hub,series-model,
// chart-metrics,compare-view,compare-handlers}.js are gone; adapters/
// explore-adapter.js keeps only the correlation VOCABULARY plus the two chassis
// reads; the 20 `explore-*` actions and the whole `compare-*` set are
// unregistered; and the trendsHub / correlation-shelf / compare-mode route
// loads are removed from load(). FR-14 had already deleted the builder BODY
// from view.js, so every case named below was asserting behaviour that no
// rendered element could reach.
//
// The 40 cases retired from this file, by name:
//   · saved views: save current config then apply round-trips seriesRefs/group/rangeDays/normalization
//   · saved views: pin toggle persists to sa_explore_pins independently of sa_explore_views
//   · normalization: indexed-100 anchors every series to 100 at the first COMMON date
//   · normalization: indexed-100 never divides by zero — a zero anchor yields a flat 100 line
//   · normalization: per-follower divides a flow series by the SAME-platform follower level, per day
//   · normalization: per-follower is HONEST NULL (never 0 or a fabricated value) where the follower series has no reading that day
//   · normalization: per-follower for an aggregate/single series (no platform) divides by the SUM of every follower series that day
//   · normalizeSeries: unrecognized/absolute mode passes through unchanged (never silently corrupts the chart)
//   · buildExploreOverlayVM: composes chartable series + muted metrics + a fitted y-axis from a hub fixture
//   · buildExploreOverlayVM: a hidden platform chip drops that series and surfaces it as a "hidden" muted chip
//   · buildCorrelationShelfVM: composes rows/cols/cells from a stubbed leadLag-shaped results Map
//   · buildCorrelationShelfVM: a metric outside the correlation allowlist is surfaced as "unsupported" with an honest reason, never silently dropped
//   · buildCorrelationShelfVM: a notComputable leadLag result yields an honest blank cell, never a fabricated 0
//   · applyLagShift: shifts ONE series' xFracs by the lag and labels it "shifted +Nd"
//   · applyLagShift: a negative lag labels "shifted -Nd" and a point shifted outside [0,1] is DROPPED, never clamped
//   · handlers: explore-corr-cell-apply resolves the clicked cell from the real event target and shifts from the PRISTINE baseChartSeries (never compounds)
//   · handlers: explore-corr-cell-apply is a no-op for a click outside any .corr-cell (no fabricated shift)
//   · buildMultiplesPanels: a series with no finite points is skipped (never a fabricated flat line)
//   · buildRankedDeltaVM: excludes a series with fewer than 2 finite points (no delta computable)
//   · handlers: explore-set-mode only accepts a known mode and is render-only (no reload)
//   · handlers: explore-set-mode entering "compare" triggers a full reload (unlike overlay/multiples/ranked)
//   · compare action names are unchanged — Explore reuses every compare-* handler verbatim (no renames, no new duplicates)
//   · explore: first-visit default is EMPTY seriesRefs (starter cards reachable)
//   · explore: clicking a starter preset applies its exact seriesRefs + normalization; an unknown preset id is a no-op
//   · handlers: compare-pin (Explore) pins the exact series resolved off ctx.explore.chartSeries, classifying base from series.platform
//   · handlers: compare-pin (Explore) an aggregate series with no platform classifies base "streaming" via its metricId
//   · handlers: compare-pin (Explore) toggles OFF when the same series is clicked again
//   · handlers: compare-pin (Explore) a rejected pin (same-base conflict) surfaces an honest ctx.notice
//   · handlers: compare-pin (Explore) a missing/unresolvable seriesRef is a silent no-op
//   · movement (level): the adapter emits value + signed change + a real baseline + the interval, not a bare last value
//   · movement (flow): a window total refuses to invent a delta, and the refusal still names the window
//   · movement (flow, catalog streams): headlines the cumulative catalog level and demotes the window flow to the change
//   · movement (level, tracking-start cliff): the baseline is the first STABLE capture, never a near-zero pre-tracking reading
//   · movement: a series with no finite observation yields null facts (honest absence, never a fabricated zero)
//   · evidence: the cadence rail states observed-vs-expected against the series OWN cadence, and hatches only real outages
//   · evidence: with only FLOW series selected, no gap is claimed and no cadence is stated (a missing flow bucket may be a genuine zero)
//   · evidence: today is omitted (not clamped) when the window ends before today
//   · handlers: explore-overlay-force toggles the override, and an explicit mode pick clears it
//   · multiples: each panel head carries the same movement facts the overlay legend states
//   · normalization: an indexed/per-follower statement names its OWN unit, never the raw metric unit
//
// RETIRED, NOT WEAKENED. Every capability's disposition is recorded in §2.3
// rather than merely dropped, and each honesty rule these cases carried lives
// on where it still has a subject:
//   · true-time-axis geometry (buildXLabels / buildAxis) -> transcribed into
//     tests/chart-axis.test.js against the extracted shared util, same fixtures
//     and tolerances.
//   · the follower-LEVEL sum's leading-placeholder-zero trim (LF-2) ->
//     tests/followers-level-sum-leading-zero-trim.test.js, repointed at
//     screens/explore/series-catalog.js.
//   · correlation's honest-refusal vocabulary (correlationSupportReason /
//     isCorrelationSupportedMetric) is GONE too, at S9 U7 (fossil sweep):
//     its only caller, adapters/timeline-adapter.js, was itself deleted as
//     an orphan (zero real renderer importers), which made this vocabulary
//     transitively dead — removed from explore-adapter.js in the same pass.
//   · never-fabricate-a-denominator, never-invent-a-delta and
//     honest-null-over-zero are enforced across every surviving family body by
//     the Investigations/Audience cases in this file and the per-family files.
//   · the Compare CAPABILITY returns as a fresh §2.6 segment; its tests belong
//     to that unit, written against the surface it actually ships.
// ─────────────────────────────────────────────────────────────────────────────


// ===========================================================================
// (F) S2-X2 — correlation shelf: composition, n<10 guard, unsupported metrics
// ===========================================================================

function baseCtx(overrides = {}) {
  return {
    activeArtistId: 'artist-1', artistName: 'Elias Thorne III', routeLoading: false,
    exploreConfig: { seriesRefs: ['followers:instagram', 'streamsTotal'], group: 'daily', rangeDays: 90, normalization: 'absolute' },
    exploreMode: 'overlay', exploreHiddenPlatforms: [], explorePickerOpen: false,
    explorePickerMetric: null, exploreSaveOpen: false, exploreSaveDraft: '',
    exploreSavedViews: [], explorePinnedIds: new Set(),
    exploreShelf: null, exploreRankedMetric: null,
    // W-INT-2: the click-drill popover is now the universal Lens (ctx.lens,
    // a GLOBAL_CTX_KEYS entry) — was ctx.explorePointPopover.
    lens: null,
    // S2-X3 default: no compare data yet. S7-A3 retired the sibling TEMP
    // audience panel state (exploreAudiencePanelOpen/exploreAudienceTrends).
    compare: null, personaOptions: [], selectedPersonaId: null,
    ...overrides,
  };
}

function twoSeriesVm(extra = {}) {
  const base = {
    seriesRefs: ['followers:instagram', 'streamsTotal'],
    railPlatforms: [],
    chartSeries: [
      { seriesId: 'followers:instagram', ref: 'followers:instagram', metricId: 'followers', name: 'Instagram · Followers', platform: 'instagram', color: 'var(--chart-1)', unit: 'followers', points: [100, 110, 120], xFracs: [0, 0.5, 1], sw: 2.2 },
      { seriesId: 'streamsTotal', ref: 'streamsTotal', metricId: 'streamsTotal', name: 'Catalog streams', platform: null, color: 'var(--chart-2)', unit: 'streams', points: [500, 520, 600], xFracs: [0, 0.5, 1], sw: 2.2 },
    ],
    mutedMetrics: [],
    yMin: 0, yMax: 700, yTicks: [0, 350, 700], yFmt: (v) => String(v),
    xLabels: ['Apr 1', 'Apr 15', 'May 1'], xLabelFracs: [0, 0.5, 1],
    pointLabels: ['2026-04-01', '2026-04-15', '2026-05-01'], pointCount: 3,
    releaseMarkers: [],
    rangeStart: '2026-04-01', rangeEnd: '2026-05-01',
  };
  return { ...base, ...extra, baseChartSeries: extra.chartSeries || base.chartSeries };
}

// ===========================================================================
// (I) W-INT-2 — drill-through, now the universal Lens: content + escaping
// ===========================================================================
//
// S2-X2's own 'explore-point-popover-open'/'-close' handlers were promoted to
// components/lens.js's generic 'lens-open'/'lens-close' actions (registered
// once, app-wide) — Explore no longer registers its own popover actions, so
// these tests exercise THAT module directly (mirroring how the pre-existing
// coverage exercised explore/handlers.js's own copy) plus the view's
// integration (renderExploreLens → lensHtml).

async function loadLens() {
  return import('file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'components', 'lens.js'));
}

test('lens.js: openLensFromHit resolves the real .chart-hit target and reads its data-cv/data-cl/data-cs/data-cc', async () => {
  const { openLensFromHit } = await loadLens();
  const ctx = {};
  const hitEl = {
    getAttribute: (name) => ({
      'data-cv': '101.2', 'data-cl': '2026-05-16', 'data-cs': 'Instagram · Followers', 'data-cc': 'var(--chart-1)',
    }[name] || null),
  };
  openLensFromHit(ctx, hitEl, { dataset: {} });
  assert.equal(ctx.lens.date, '2026-05-16');
  assert.equal(ctx.lens.value, '101.2');
  assert.equal(ctx.lens.seriesName, 'Instagram · Followers');
  assert.equal(ctx.lens.color, 'var(--chart-1)');
  assert.equal(ctx.lens.prov, null);
  assert.equal(ctx.lens.capturedAt, null);
});

test('actions[lens-open]: is a no-op for a click that misses every .chart-hit (blank canvas space)', async () => {
  const { actions } = await loadHandlers();
  await import('file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'components', 'lens.js'));
  const { getRegisteredAction } = await import('file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'core', 'events.js'));
  const lensOpen = getRegisteredAction('lens-open');
  const ctx = { lens: null };
  const event = { target: { closest: () => null } };
  lensOpen({ dataset: {} }, ctx, 'click', event);
  assert.equal(ctx.lens, null, 'a miss must never open a Lens with fabricated content');
  // explore/handlers.js's own `actions` object no longer registers a popover
  // action at all — asserting its absence pins the migration (a stray re-add
  // would silently shadow the shared lens-open action for Explore only).
  assert.equal(actions['explore-point-popover-open'], undefined);
});

test('lens.js: openLensFromHit recovers provenance/capturedAt from the wrapper\'s data-prov-map when present', async () => {
  const { openLensFromHit } = await loadLens();
  const provMap = { 'Instagram · Followers|2026-05-16': { prov: 'exact', capturedAt: '2026-05-16T08:00:00Z' } };
  const ctx = {};
  const hitEl = {
    getAttribute: (name) => ({
      'data-cv': '101.2', 'data-cl': '2026-05-16', 'data-cs': 'Instagram · Followers', 'data-cc': 'var(--chart-1)',
    }[name] || null),
  };
  const wrapperTarget = { dataset: { provMap: JSON.stringify(provMap) } };
  openLensFromHit(ctx, hitEl, wrapperTarget);
  assert.equal(ctx.lens.prov, 'exact');
  assert.equal(ctx.lens.capturedAt, '2026-05-16T08:00:00Z');
});

test('lens.js: closeLens nulls the Lens', async () => {
  const { closeLens } = await loadLens();
  const ctx = { lens: { date: '2026-05-16', value: '1', seriesName: 'x', color: 'y', prov: null, capturedAt: null } };
  closeLens(ctx);
  assert.equal(ctx.lens, null);
});


// ===========================================================================
// (N) FIX WAVE — THE TRACE on the Explore overlay
//
// explore.C0  the 4-part Movement statement per legend row (level/flow-aware,
//             adapter-computed — never a naive last-vs-first in the view)
// explore.C1  the Capture Cadence Rail + Honest Gap hatch (adopted from the
//             shared kit, never hand-rolled and never synthesized)
// explore.C3  the ≤4 line-overlay comparison budget + small-multiples fallback
// explore.C2  correlation methodology behind hover, not a standing caption
// plus the banned draw-in-on-mount opt-in.
// ===========================================================================


test('view: the overlay chart no longer opts into draw-in-on-mount', async () => {
  const { renderExploreView } = await loadView();
  const vm = twoSeriesVm();
  const html = renderExploreView(vm, baseCtx({ exploreMode: 'overlay', explore: vm }));
  assert.ok(!html.includes('data-chart-anim'), 'draw-in on mount is banned (motion law) — the chart must render at rest');
});


test('budget: exactly 4 chartable series still overlay (the budget is ≤4, not <4)', async () => {
  const { renderExploreView } = await loadView();
  const chartSeries = [];
  for (let i = 0; i < 4; i += 1) {
    chartSeries.push({
      seriesId: `followers:p${i}`, ref: `followers:p${i}`, metricId: 'followers',
      name: `Platform ${i}`, platform: 'instagram', color: 'var(--chart-1)', unit: 'followers',
      points: [100 + i, 120 + i], xFracs: [0, 1], sw: 2.2,
    });
  }
  const vm = twoSeriesVm({ chartSeries, seriesRefs: chartSeries.map((s) => s.ref) });
  const html = renderExploreView(vm, baseCtx({ exploreMode: 'overlay', explore: vm }));
  assert.ok(!html.includes('chart-smallmult'));
  assert.ok(!html.includes('overlay budget'));
});

// ── U2.3 ABSORB (audit F-32/F-23, owner gate G3) ────────────────────────────
//
// The standalone Audience route is retired. Its capability MATRIX stated, for
// every connected platform, whether GEOGRAPHY is structurally unavailable,
// available-but-uncaptured, or captured — and Explore's Audience segment stated
// none of that: `geoPanel` filters to the platforms that have rows, so a
// platform that never reports geography simply vanished, which reads as "no
// listeners there" rather than "this platform never says". These rows prove the
// absorbed fact renders, that it uses Explore's OWN grammar rather than a
// transplant of the retired screen's markup, and that it never contradicts the
// rows drawn above it.
//
// No new read: explore-audience-adapter.js has returned capability[].geoCountry
// / .geoCity since U-53 and nothing consulted them.
async function loadExploreAudienceSegment() {
  const view = await loadView();
  await import('file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'screens', 'explore', 'audience.js'));
  return view;
}

function audienceVmFixture(overrides) {
  return {
    audience: {
      unread: false,
      historyUnread: false,
      accounts: [],
      personaMap: { byPlatformKey: {}, names: [] },
      demographics: [],
      geo: [{
        platformKey: 'spotify',
        capturedAt: '2026-08-01',
        source: 'extension',
        countries: { period: 'last_28_days', rows: [{ code: 'US', name: 'United States', region: null, value: 800, activePct: null }] },
        cities: { period: 'last_28_days', rows: [] },
      }],
      capability: [
        { platformKey: 'spotify', demographics: 'available', geoCountry: 'available', geoCity: 'available' },
        { platformKey: 'instagram', demographics: 'available', geoCountry: 'not-provided-by-platform', geoCity: 'not-provided-by-platform' },
        { platformKey: 'apple', demographics: 'available', geoCountry: 'not-captured-yet', geoCity: 'not-captured-yet' },
      ],
      ...(overrides || {}),
    },
  };
}

function renderAudSegment(view, vm, ctx) {
  const c = { exploreSeg: 'audience', ...(ctx || {}) };
  // release-18 (Summary → detail): the sections live on detail pages now; an
  // eager render reads every page.
  if (!c.audEager) return view.renderExploreView(vm, c);
  return allAudiencePages((x) => view.renderExploreView(vm, x), c);
}

// 2026-09-25 optimize-16 w2a1: the 1.6 Audience page (DESIGN-1.6 §5.5) keeps
// this absorbed fact inside Where, as a "Services with no places" disclosure
// (screens/explore/audience/where.js noPlaces). The typed reasons and the
// D-03 / D-05 rules below are unchanged; the explanation that used to sit
// behind an ⓘ pop key is now printed inline on each row (`aud-nogeo__x`).
function noPlacesBlock(html) {
  const at = html.indexOf('Services with no places');
  if (at < 0) return '';
  return html.slice(at, html.indexOf('</details>', at));
}

test('U2.3 absorb — the Explore Audience segment states the GEOGRAPHY capability of every platform that has no rows', async () => {
  const view = await loadExploreAudienceSegment();
  const html = renderAudSegment(view, audienceVmFixture(), { audEager: true });

  assert.match(html, /not exposed by this platform/, 'a platform that structurally cannot report geography says so');
  assert.match(html, /no geography rows stored/, 'a platform that CAN report it but has no capture states the gap instead');
  assert.match(html, /Services with no places \(2\)/, 'the absorbed list carries its own header with its count');
  assert.match(html, /class="aud-nogeo"/, 'the rows use the page\'s own grammar');
  assert.doesNotMatch(html, /aud-cap-grid|aud-cap-cell|aud-cap-row/, 'no markup is copied from the retired screen');
  assert.doesNotMatch(noPlacesBlock(html), /Spotify/, 'a platform that DOES report geography is never listed under "no places"');
});

test('U2.3 absorb — each absorbed row carries its own geography-shaped explanation, never the gender sentence', async () => {
  const view = await loadExploreAudienceSegment();
  const block = noPlacesBlock(renderAudSegment(view, audienceVmFixture(), { audEager: true }));
  const why = [...block.matchAll(/class="aud-nogeo__x">([^<]*)</g)].map((m) => m[1]);
  assert.ok(why.length >= 2, 'every absorbed row explains itself');
  for (const w of why) {
    assert.ok(w.length > 0, 'the explanation is a real sentence');
    assert.doesNotMatch(w, /gender/i, 'the geography reason never borrows the gender panel\'s sentence');
  }
});

// ── D-03 / D-05 (Wave 2 read-model audit) ──────────────────────────────────
// D-03: an unknown/null capability must say it is unknown, never a fabricated
// "reported nothing". D-05: country and city are SEPARATE capabilities; a
// mixed row names each scope instead of one blanket verdict.

function noPlacesFor(view, vm) {
  const html = renderAudSegment(view, vm, { audEager: true });
  return { html, block: noPlacesBlock(html) };
}

test('D-03 — an UNKNOWN geography capability says it is unknown; it never claims a capture that reported nothing', async () => {
  const view = await loadExploreAudienceSegment();
  const vm = audienceVmFixture({
    capability: [
      { platformKey: 'spotify', demographics: 'available', geoCountry: 'available', geoCity: 'available' },
      { platformKey: 'tiktok', demographics: 'available', geoCountry: null, geoCity: null },
    ],
  });
  const { html, block } = noPlacesFor(view, vm);
  assert.match(html, /geography capability not reported/, 'the row names its own ignorance');
  assert.doesNotMatch(html, /no country or city rows in the latest window/, 'the fabricated "reported nothing" line is gone');
  assert.doesNotMatch(block, /has geography captures/, 'an unknown capability is not evidence that a capture happened');
  assert.match(block, /UNKNOWN/, 'the explanation names the unknown state outright');
  assert.match(block, /TikTok/i, 'an unknown-capability platform is still named');
});

test('D-05 — a MIXED row (country not exposed, city not captured) names each scope instead of one blanket verdict', async () => {
  const view = await loadExploreAudienceSegment();
  const vm = audienceVmFixture({
    capability: [
      { platformKey: 'spotify', demographics: 'available', geoCountry: 'available', geoCity: 'available' },
      { platformKey: 'instagram', demographics: 'available', geoCountry: 'not-provided-by-platform', geoCity: 'not-captured-yet' },
    ],
  });
  const { html, block } = noPlacesFor(view, vm);
  assert.match(html, /no city rows stored; country is not exposed/,
    'the record gap leads, then the capability fact — each named by its scope');
  assert.doesNotMatch(html, />no geography rows stored</, 'the blanket both-scopes line is not used for a mixed row');
  assert.doesNotMatch(block, /The platform does expose this/, 'the mixed row never asserts exposure that is false for half of it');
  assert.match(block, /Country and city are separate capabilities/);
});

test('D-05 — the reverse mix (country not captured, city not exposed) names its own scopes too', async () => {
  const view = await loadExploreAudienceSegment();
  const vm = audienceVmFixture({
    capability: [
      { platformKey: 'spotify', demographics: 'available', geoCountry: 'available', geoCity: 'available' },
      { platformKey: 'apple', demographics: 'available', geoCountry: 'not-captured-yet', geoCity: 'not-provided-by-platform' },
    ],
  });
  assert.match(noPlacesFor(view, vm).html, /no country rows stored; city is not exposed/);
});

test('D-03/D-05 — a PARTIALLY unknown row states the scope it knows and the scope it does not', async () => {
  const view = await loadExploreAudienceSegment();
  const vm = audienceVmFixture({
    capability: [
      { platformKey: 'spotify', demographics: 'available', geoCountry: 'available', geoCity: 'available' },
      { platformKey: 'youtube', demographics: 'available', geoCountry: null, geoCity: 'not-captured-yet' },
    ],
  });
  assert.match(noPlacesFor(view, vm).html, /no city rows stored; country capability not reported/,
    'the known half is still stated, and the unknown half is not guessed');
});

test('D-03/D-05 — the pure both-scopes states are UNCHANGED by the fix', async () => {
  const view = await loadExploreAudienceSegment();
  const { html } = noPlacesFor(view, audienceVmFixture());
  assert.match(html, /not exposed by this platform/, 'both not-provided keeps its verbatim line');
  assert.match(html, /no geography rows stored/, 'both not-captured keeps its verbatim line');
  assert.doesNotMatch(html, /capability not reported/, 'and neither is re-labelled as unknown');
});

test('U2.3 absorb — the capability list also renders when NOTHING has geography, and stays silent when everything does', async () => {
  const view = await loadExploreAudienceSegment();
  const noneHtml = renderAudSegment(view, audienceVmFixture({ geo: [] }), { audEager: true });
  assert.match(noneHtml, /No geography rows captured yet/, 'the empty state still states itself');
  assert.match(noneHtml, /not exposed by this platform/, 'and the absorbed capability list rides along with it');
  const allVm = audienceVmFixture({
    capability: [{ platformKey: 'spotify', demographics: 'available', geoCountry: 'available', geoCity: 'available' }],
  });
  const allHtml = renderAudSegment(view, allVm, { audEager: true });
  assert.doesNotMatch(allHtml, /Services with no places/, 'no header is printed when there is nothing to list under it');
});
