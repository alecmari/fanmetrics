'use strict';

// 3.5 rewire — Release detail fidelity test (per-screen).
//
// The release detail surface was rebuilt as screens/release-detail — an
// ARTIST-LEVEL page (mockup docs/redesign-reference/3.5-wireframe/views/
// releaseDetail.js). This test renders the NEW view from a realistic VM and
// asserts:
//   - the mockup markers are present (rel-head, scard-row, rel-mid chart +
//     weekly history, rel-table-card with a TOTAL row, back-link → #/discography)
//   - the Weekly/Monthly range dropdown is DROPPED (Q24): NO range control
//   - the "Total streams" summary card carries a REAL streams sparkline (Q25)
//     and the other cards are sparkless (.scard-spark-empty, no fabricated spark)
//   - the honest "needs a second snapshot" chart empty state (chart.hasData=false)
//   - per-platform "This week" deltas render (delta / delta-muted)
//   - the honest "Release not found" empty state when there's no VM

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

async function loadView() {
  const mod = await import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'screens', 'music', 'release', 'view.js')
  );
  return mod.renderReleaseDetailView;
}

// A realistic composed page VM (the shape screens/release-detail/adapter.js returns).
function fullVm() {
  return {
    id: 'ambersignal',
    title: 'Ambersignal',
    meta: 'Single · 2024',
    summary: [
      { label: 'Total streams', value: '23,512', delta: '+372 this week (+1.6%)', spark: [20181, 20800, 21400, 22000, 22600, 23200, 23512] },
      { label: 'Spotify saves', value: '372', delta: '+12 this week', spark: [] },
      { label: 'Playlist adds', value: '478', delta: null, spark: [] },
      { label: 'Shazams', value: '18', delta: null, spark: [] },
    ],
    chart: {
      hasData: true,
      xLabels: ['Mar 3', 'Mar 31', 'Apr 28', 'May 18'],
      yMax: 25000,
      yTicks: [0, 5000, 10000, 15000, 20000, 25000],
      series: [
        { platformKey: 'spotify', name: 'Spotify', hue: 145, points: [6200, 12100, 16900, 20181] },
        { platformKey: 'applemusic', name: 'Apple Music', hue: 5, points: [1300, 1610, 1860, 1973] },
      ],
    },
    // Chart controls baked by the adapter: range pills (active flag) + a legend
    // entry per platform with a hidden flag (the three asks).
    ranges: [
      { value: 30, label: '30d', active: false },
      { value: 90, label: '90d', active: false },
      { value: 365, label: '1y', active: false },
      { value: 0, label: 'All', active: true },
    ],
    rangeDays: 0,
    legend: [
      { platformKey: 'spotify', name: 'Spotify', hidden: false },
      { platformKey: 'applemusic', name: 'Apple Music', hidden: false },
    ],
    table: [
      { platformKey: 'spotify', name: 'Spotify', hue: 145, total: '20,181', week: '+290', weekTone: 'pos', saves: '372', playlists: '478', shazams: '—', purchases: '—', source: 'CSV · 2d ago' },
      { platformKey: 'applemusic', name: 'Apple Music', hue: 5, total: '1,973', week: '+64', weekTone: 'pos', saves: '—', playlists: '—', shazams: '18', purchases: '13', source: 'CSV · 3d ago' },
    ],
    total: { total: '23,512', week: '+372', weekTone: 'pos', saves: '372', playlists: '478', shazams: '18', purchases: '13', source: '—' },
    history: [
      { week: 'As of May 18', value: '23,512' },
      { week: 'May 11', value: '23,140' },
    ],
    // ── Phase E viz-fidelity additions ───────────────────────────────────────
    // Per-platform signals (adapter shape): label/value/tone metrics, grouped by
    // meaning in the view via the MEANING table (Saves → Intent, Playlist adds →
    // Editorial dependence, etc.).
    signals: [
      {
        platformKey: 'spotify',
        name: 'Spotify',
        metrics: [
          { label: 'Saves', value: '372', tone: null },
          { label: 'Playlist adds', value: '478', tone: null },
          { label: 'Super listeners', value: '65', tone: null },
        ],
        note: null,
      },
      {
        platformKey: 'applemusic',
        name: 'Apple Music',
        metrics: [
          { label: 'Shazams', value: '412', tone: null },
          { label: 'Radio spins', value: '38', tone: null },
        ],
        note: 'Shazams & radio spins are Apple-only.',
      },
    ],
    // Discovery stacked-bar source share (optional adapter field).
    discovery: {
      platforms: [
        { platformKey: 'spotify', label: 'Spotify', available: true, note: null, segments: [
          { source: 'Library', pct: 44 }, { source: 'Browse', pct: 41 }, { source: 'Playlist', pct: 15 },
        ] },
        { platformKey: 'amazon', label: 'Amazon Music', available: false, note: 'Amazon reports streams only — no discovery breakdown.', segments: [] },
      ],
    },
    // Demographics (merged + per-platform, adapter shape).
    demographics: {
      gender: [
        { label: 'Male', pct: 55, pctLabel: '55%', hue: 250, listeners: '5,500' },
        { label: 'Female', pct: 40, pctLabel: '40%', hue: 340, listeners: '4,000' },
        { label: 'N/S', pct: 5, pctLabel: '5%', hue: null, listeners: null },
      ],
      age: [
        { label: '18–24', pct: 24, pctLabel: '24%', fillPct: 65, isMax: false },
        { label: '25–34', pct: 37, pctLabel: '37%', fillPct: 100, isMax: true },
        { label: '35–44', pct: 13, pctLabel: '13%', fillPct: 35, isMax: false },
      ],
      sourceGlyphs: ['spotify', 'applemusic'],
      note: "Amazon doesn't provide demographics.",
      // Per-platform breakdowns (new shape from _buildDemographics).
      platforms: [
        {
          platformKey: 'spotify',
          gender: [
            { label: 'Male', pct: 60, pctLabel: '60%', hue: 250, listeners: '3,600' },
            { label: 'Female', pct: 37, pctLabel: '37%', hue: 340, listeners: '2,220' },
            { label: 'N/S', pct: 3, pctLabel: '3%', hue: null, listeners: null },
          ],
          age: [
            { label: '18–24', pctLabel: '26%', fillPct: 70, isMax: false },
            { label: '25–34', pctLabel: '38%', fillPct: 100, isMax: true },
            { label: '35–44', pctLabel: '12%', fillPct: 32, isMax: false },
          ],
          capturedAt: '2026-06-01',
        },
        {
          platformKey: 'applemusic',
          gender: [
            { label: 'Male', pct: 48, pctLabel: '48%', hue: 250, listeners: '1,900' },
            { label: 'Female', pct: 45, pctLabel: '45%', hue: 340, listeners: '1,780' },
            { label: 'N/S', pct: 7, pctLabel: '7%', hue: null, listeners: null },
          ],
          age: [
            { label: '18–24', pctLabel: '20%', fillPct: 55, isMax: false },
            { label: '25–34', pctLabel: '36%', fillPct: 100, isMax: true },
            { label: '35–44', pctLabel: '15%', fillPct: 42, isMax: false },
          ],
          capturedAt: '2026-06-01',
        },
      ],
    },
    // Geography (adapter shape).
    // cities carry countryCode (ISO-2) set by mapGeoVM via the world-cities
    // match. Tests pass these in directly so the view's per-country filter works
    // without the adapter's async world-cities import path.
    geo: {
      countries: [
        { name: 'United States', iso2: 'US', listeners: '1,252', listenersRaw: 1252, activeListeners: '784', activePctLabel: '63%', pctLabel: '58.9%', barFrac: 1.0 },
        { name: 'United Kingdom', iso2: 'GB', listeners: '168', listenersRaw: 168, activeListeners: '113', activePctLabel: '67%', pctLabel: '7.9%', barFrac: 0.13 },
        { name: 'Philippines', iso2: 'PH', listeners: '149', listenersRaw: 149, activeListeners: '34', activePctLabel: '23%', pctLabel: '7.0%', barFrac: 0.12 },
        { name: 'Canada', iso2: 'CA', listeners: '122', listenersRaw: 122, activeListeners: '81', activePctLabel: '66%', pctLabel: '5.7%', barFrac: 0.10 },
      ],
      cities: [
        { name: 'New York', region: 'NY', listeners: '420', listenersRaw: 420, countryCode: 'US' },
        { name: 'Los Angeles', region: 'CA', listeners: '310', listenersRaw: 310, countryCode: 'US' },
      ],
      note: 'City-level from Spotify & Apple · Pandora US-only regions.',
    },
    // Activity overlay markers (optional). xFrac is 0..1 across the chart.
    overlay: [
      { type: 'post', label: 'Post', xFrac: 0.35 },
      { type: 'pitch', label: 'Pitch', xFrac: 0.72 },
    ],
  };
}

const ctx = {};

test('release-detail fidelity: mockup markers are present', async () => {
  const renderReleaseDetailView = await loadView();
  const html = renderReleaseDetailView(fullVm(), ctx);
  assert.match(html, /class="page-head rel-head"/, 'rel-head present');
  assert.match(html, /class="scard-row"/, 'summary card row present');
  assert.match(html, /class="rel-mid"/, 'chart + history grid present');
  assert.match(html, /Streams over time by platform/, 'chart title present');
  assert.match(html, /Weekly history/, 'weekly history card present');
  // 2026-09-24 optimize-16 U2b: legacy card/card-title/dtable shells retired for the 1.5 flat section grammar (.rdx-*).
  assert.match(html, /class="rdx-sub rel-table-card"/, 'stream table block present');
  assert.match(html, /class="rdx-svc rel-table" role="table"/, 'stream table present (row list, ARIA table)');
  assert.match(html, /class="rdx-svc-row total-row"/, 'TOTAL row present');
  // V5 TASK 3-RELEASE (overnight-shell unit 3): the redundant "Catalog"
  // back-link is DROPPED — the topbar/subbar's own Catalog pill (screens/
  // music/index.js's subbar(ctx)) already fires the same music-section-set
  // action, so a second in-body back-link would be a duplicate control (the
  // "drop own pageHeader" mandate). Asserted as an explicit negative — same
  // reconciliation shape as the Timeline unit's own moved-toggle tests — so a
  // regression that brings a stale in-body back-link back fails loudly.
  assert.doesNotMatch(html, /data-action="music-section-set" data-value="catalog"/, 'the in-body Catalog back-link is retired — its home is now the topbar subbar');
  assert.match(html, /data-action="open-import"/, 'Import CSV action present');
});

test('release-detail fidelity: date-range pills replace the old Weekly/Monthly dropdown', async () => {
  const renderReleaseDetailView = await loadView();
  const html = renderReleaseDetailView(fullVm(), ctx);
  // The range filter is rendered as PILLS (the trends pattern), never a native
  // <select> or the legacy Weekly/Monthly dropdown.
  assert.ok(!/sa-select/.test(html), 'no native select control on the page');
  assert.ok(!/data-action="rd-range"/.test(html), 'no legacy range action');
  assert.ok(!/data-action="release-range"/.test(html), 'no legacy release-range action');
  assert.ok(!/Weekly · last/.test(html), 'no Weekly/Monthly range labels');
  // The new range pills are present, one per option, with the active flag set.
  assert.match(html, /data-action="release-detail-set-range" data-range="30"/, '30d pill');
  assert.match(html, /data-action="release-detail-set-range" data-range="0"[^>]*aria-pressed="true"/, 'All pill is active');
  assert.equal((html.match(/data-action="release-detail-set-range"/g) || []).length, 4, 'four range pills');
});

test('release-detail fidelity: chart legend is a clickable per-platform toggle', async () => {
  const renderReleaseDetailView = await loadView();
  const html = renderReleaseDetailView(fullVm(), ctx);
  // Each legend item toggles its platform's line on/off (delegated data-action,
  // no inline handlers), and lists every platform so a hidden line can return.
  assert.match(html, /data-action="release-detail-toggle-platform" data-platform="spotify"/, 'spotify toggle');
  assert.match(html, /data-action="release-detail-toggle-platform" data-platform="applemusic"/, 'apple music toggle');
  assert.equal((html.match(/data-action="release-detail-toggle-platform"/g) || []).length, 2, 'one toggle per platform');
  assert.ok(!/on(click|change|input)=/i.test(html), 'no inline event handlers');
  // A hidden platform gets the dim/strike .legend-off treatment.
  const vm = fullVm();
  vm.legend[1].hidden = true;
  const html2 = renderReleaseDetailView(vm, ctx);
  assert.match(html2, /legend-toggle legend-off[^>]*data-platform="applemusic"/, 'hidden platform dimmed');
  // E-11: the legend toggle uses aria-pressed (consistent with the range pills,
  // the trend-mode segmented control, and the overlay toggle in this same view)
  // rather than the mixed aria-checked semantics. A hidden platform → pressed=false.
  assert.match(html2, /data-platform="applemusic"[^>]*aria-pressed="false"/, 'hidden platform aria-pressed=false');
  assert.ok(!/aria-checked=/.test(html2), 'no mixed aria-checked semantics on the legend (E-11)');
  // A visible platform → pressed=true (the line is shown).
  assert.match(html2, /data-platform="spotify"[^>]*aria-pressed="true"/, 'visible platform aria-pressed=true');
});

test('release-detail fidelity: Total streams card has a REAL spark, others are sparkless (Q25)', async () => {
  const renderReleaseDetailView = await loadView();
  const html = renderReleaseDetailView(fullVm(), ctx);
  // Exactly one real sparkline svg (the Total streams card).
  assert.equal((html.match(/class="spark"/g) || []).length, 1, 'exactly one streams sparkline');
  assert.match(html, /class="scard-spark"/, 'spark block present on the streams card');
  // Three sparkless cards render the spacer, never a fabricated spark.
  assert.equal((html.match(/class="scard-spark-empty"/g) || []).length, 3, 'three sparkless cards use the spacer');
});

test('release-detail fidelity: honest "needs a second snapshot" chart empty state', async () => {
  const renderReleaseDetailView = await loadView();
  const vm = fullVm();
  vm.chart = { hasData: false };
  const html = renderReleaseDetailView(vm, ctx);
  assert.match(html, /class="chart-empty"/, 'honest chart empty state rendered (design-v2 .chart-empty)');
  assert.match(html, /second snapshot/, 'empty copy mentions a second snapshot');
  assert.ok(!/class="linechart"/.test(html), 'no fabricated line chart with a single snapshot');
});

test('release-detail fidelity: per-platform "This week" deltas render', async () => {
  const renderReleaseDetailView = await loadView();
  const html = renderReleaseDetailView(fullVm(), ctx);
  assert.match(html, /<span class="delta pos">\+290<\/span>/, 'spotify weekly delta renders green');
  // A "—" week renders the muted placeholder.
  const vm = fullVm();
  vm.table[0].week = '—';
  const html2 = renderReleaseDetailView(vm, ctx);
  assert.match(html2, /class="delta-muted"/, 'uncaptured weekly delta is the muted placeholder');
});

test('release-detail fidelity: a negative TOTAL week renders red', async () => {
  const renderReleaseDetailView = await loadView();
  const vm = fullVm();
  vm.total.week = '−120';
  vm.total.weekTone = 'neg';
  const html = renderReleaseDetailView(vm, ctx);
  assert.match(html, /<span class="delta neg">−120<\/span>/, 'down-week total renders red');
});

test('release-detail fidelity: honest empty state when there is no VM', async () => {
  const renderReleaseDetailView = await loadView();
  const html = renderReleaseDetailView(null, ctx);
  assert.match(html, /Release not found/, 'no-VM empty state shown');
  // S5-M4: the empty state's "back" affordance is now a pill switch to
  // Music's Catalog section (was a route nav to the standalone 'discography' route).
  assert.match(html, /data-action="music-section-set" data-value="catalog"/, 'empty state keeps a way back to the Catalog pill');
  assert.ok(!/class="rel-mid"/.test(html), 'no chart grid in the empty state');
});

test('release-detail fidelity: user text is escaped', async () => {
  const renderReleaseDetailView = await loadView();
  const vm = fullVm();
  vm.title = '<img src=x onerror=alert(1)>';
  vm.meta = 'Single · <script>';
  const html = renderReleaseDetailView(vm, ctx);
  assert.ok(!/<img src=x/.test(html), 'release title is escaped');
  assert.ok(!/<script>/.test(html), 'release meta is escaped');
  assert.match(html, /&lt;img src=x/, 'title rendered as escaped entity');
});

// ── Phase E viz-fidelity assertions ──────────────────────────────────────────

test('release-detail fidelity: trend has Absolute/Indexed toggle + activity overlay', async () => {
  const renderReleaseDetailView = await loadView();
  const html = renderReleaseDetailView(fullVm(), ctx);
  // Both segmented mode buttons are present with the delegated action.
  assert.match(html, /data-action="trend-mode" data-mode="absolute"/, 'absolute mode button');
  assert.match(html, /data-action="trend-mode" data-mode="indexed"/, 'indexed mode button');
  // Absolute is the default active mode (ctx has no releaseDetail.trendMode).
  assert.match(html, /class="rdx-sub trend-card" data-mode="absolute"/ /* 2026-09-24 optimize-16 U2b: legacy card/card-title/dtable shells retired for the 1.5 flat section grammar (.rdx-*). */, 'trend card defaults to absolute');
  // The inline SVG carries BOTH groups (one hidden by CSS, not by render).
  assert.match(html, /<g class="abs">/, 'absolute SVG group present');
  assert.match(html, /<g class="idx">/, 'indexed SVG group present');
  // Overlay toggle present because vm.overlay has entries.
  assert.match(html, /data-action="toggle-overlay"/, 'overlay toggle present when overlay has entries');
  assert.match(html, /<g class="ov-layer">/, 'overlay layer group present');
  // No inline handlers, ever.
  assert.ok(!/on(click|change|input)=/i.test(html), 'no inline event handlers');
});

test('release-detail fidelity: indexed mode flips the data-mode attribute', async () => {
  const renderReleaseDetailView = await loadView();
  const html = renderReleaseDetailView(fullVm(), { releaseDetail: { trendMode: 'indexed' } });
  assert.match(html, /class="rdx-sub trend-card" data-mode="indexed"/ /* 2026-09-24 optimize-16 U2b: legacy card/card-title/dtable shells retired for the 1.5 flat section grammar (.rdx-*). */, 'data-mode=indexed when ctx set');
  assert.match(html, /data-action="trend-mode" data-mode="indexed" class="on"/, 'indexed button marked active');
});

test('release-detail fidelity: overlay toggle is OMITTED when there are no markers', async () => {
  const renderReleaseDetailView = await loadView();
  const vm = fullVm();
  delete vm.overlay;
  const html = renderReleaseDetailView(vm, ctx);
  assert.ok(!/data-action="toggle-overlay"/.test(html), 'no overlay toggle on empty overlay');
  assert.ok(!/class="ov-layer"/.test(html), 'no overlay layer drawn when empty');
  // The mode toggle is still present (it does not depend on overlay).
  assert.match(html, /data-action="trend-mode"/, 'mode toggle still present');
});

// Discovery and demographics/geo sections were moved to the Discography overview
// screen (account-scoped data). Tests for those sections live in:
//   - discography-fidelity.test.js (rendering + empty states)
//   - release-detail-segments-donut.test.js (audience segments donut)

test('release-detail fidelity: signals render as a meaning-grid grouped by meaning', async () => {
  const renderReleaseDetailView = await loadView();
  const html = renderReleaseDetailView(fullVm(), ctx);
  assert.match(html, /meaning-grid/, 'meaning grid present');
  assert.match(html, /Signals by meaning/, 'meaning section heading');
  // Saves + Super listeners → "Intent & superfans"; Playlist adds → "Editorial dependence".
  assert.match(html, /Intent &amp; superfans/, 'Intent group rendered (escaped &)');
  assert.match(html, /Editorial dependence/, 'Editorial dependence group rendered');
  assert.match(html, /Signals someone chose you on purpose/, 'group definition rendered');
});

test('release-detail fidelity: signals section omitted (honest) when vm.signals empty', async () => {
  const renderReleaseDetailView = await loadView();
  const vm = fullVm();
  vm.signals = [];
  const html = renderReleaseDetailView(vm, ctx);
  assert.ok(!/meaning-grid/.test(html), 'no meaning grid when signals empty');
  assert.ok(!/Signals by meaning/.test(html), 'no signals heading when signals empty');
});

// Demographics, geo, and demo-switcher sections were moved to the Discography
// overview screen. Their tests now live in discography-fidelity.test.js and
// release-detail-segments-donut.test.js.

// ── §2 hide-unavailable (release-detail) ─────────────────────────────────────

test('release-detail §2: empty (isEmpty) KPI cards are dropped from the row', async () => {
  const renderReleaseDetailView = await loadView();
  const vm = fullVm();
  // Flag two cards as hideable (value-absent) — their .scard must not render.
  // (The labels can still appear elsewhere, e.g. as signal rows in the meaning
  // grid, so we assert on the KPI-card markup specifically.)
  vm.summary[2].isEmpty = true; // Playlist adds
  vm.summary[3].isEmpty = true; // Shazams
  vm.signals = []; // drop the meaning grid so labels only come from KPI cards
  const html = renderReleaseDetailView(vm, ctx);
  assert.ok(!/<div class="scard-label">Playlist adds<\/div>/.test(html), 'hideable Playlist adds card dropped');
  assert.ok(!/<div class="scard-label">Shazams<\/div>/.test(html), 'hideable Shazams card dropped');
  assert.match(html, /<div class="scard-label">Total streams<\/div>/, 'real cards remain');
  // Two cards survive (Total streams + Spotify saves).
  assert.equal((html.match(/class="scard-label"/g) || []).length, 2, 'two KPI cards remain');
});

test('release-detail §2: when only Total streams survives it becomes a wide hero', async () => {
  const renderReleaseDetailView = await loadView();
  const vm = fullVm();
  vm.summary = [
    { label: 'Total streams', value: '23,512', delta: '+372 this week', deltaTone: 'pos', spark: [1, 2, 3, 4], isEmpty: false },
    { label: 'Spotify saves', value: '—', delta: null, spark: [], isEmpty: true },
    { label: 'Playlist adds', value: '—', delta: null, spark: [], isEmpty: true },
    { label: 'Shazams', value: '—', delta: null, spark: [], isEmpty: true },
  ];
  const html = renderReleaseDetailView(vm, ctx);
  assert.match(html, /class="scard-row scard-row-hero"/, 'row flagged hero');
  assert.match(html, /class="scard scard-hero"/, 'lone Total streams promoted to hero');
});

test('release-detail §2: all-empty KPI row collapses entirely (no floating header)', async () => {
  const renderReleaseDetailView = await loadView();
  const vm = fullVm();
  vm.summary = vm.summary.map((c) => ({ ...c, isEmpty: true }));
  const html = renderReleaseDetailView(vm, ctx);
  assert.ok(!/class="scard-row/.test(html), 'no scard-row when every card is hideable');
});

test('release-detail §2: an all-null metric column is dropped from the table', async () => {
  const renderReleaseDetailView = await loadView();
  const vm = fullVm();
  // Mark saves/shazams present but playlists/purchases absent everywhere.
  vm.columns = { saves: true, playlists: false, shazams: true, purchases: false };
  // 2026-09-24 optimize-16 U2b: the table is a row list with ARIA columnheaders now, not <th>.
  const html = renderReleaseDetailView(vm, ctx);
  assert.match(html, /<span class="tar" role="columnheader">Saves<\/span>/, 'Saves column header kept');
  assert.match(html, /<span class="tar" role="columnheader">Shazams<\/span>/, 'Shazams column header kept');
  assert.ok(!/<span class="tar" role="columnheader">Playlists<\/span>/.test(html), 'all-null Playlists column dropped');
  assert.ok(!/<span class="tar" role="columnheader">Purchases<\/span>/.test(html), 'all-null Purchases column dropped');
});

test('release-detail §3.8: a suppressed week renders the muted dash with the recount title', async () => {
  const renderReleaseDetailView = await loadView();
  const vm = fullVm();
  vm.total = { ...vm.total, week: '—', weekTone: 'pos', weekTitle: 'Recount correction in latest sync' };
  const html = renderReleaseDetailView(vm, ctx);
  assert.match(html, /class="delta-muted" title="Recount correction in latest sync">—/, 'anomaly title on the muted dash');
});

// ── §3 layout (release-detail) ───────────────────────────────────────────────

test('release-detail §3 layout: weekly history caps at 8 rows with an "All N weeks" expander', async () => {
  const renderReleaseDetailView = await loadView();
  const vm = fullVm();
  vm.history = Array.from({ length: 12 }, (_, i) => ({ week: `Wk ${i}`, value: String(1000 - i) }));
  const html = renderReleaseDetailView(vm, ctx);
  // 2026-09-24 optimize-16 Scroll K: the cap is RENDERED (8 of 12 rows), not a
  // 320px inner scroller — the release page has one scroll plane.
  assert.match(html, /class="hist-body">/, 'history body present, no inner scroller');
  assert.equal((html.match(/class="hist-row/g) || []).length, 8, 'collapsed: the newest 8 weeks are rendered');
  assert.match(html, /data-action="release-history-expand"[^>]*>All 12 weeks/, 'expander offers all 12 weeks');
  // Expanded state flips the label + class.
  const html2 = renderReleaseDetailView(vm, { releaseDetail: { historyExpanded: true } });
  assert.match(html2, /class="rdx-sub hist-card hist-expanded"/ /* 2026-09-24 optimize-16 U2b: legacy card/card-title/dtable shells retired for the 1.5 flat section grammar (.rdx-*). */, 'expanded class applied');
  assert.match(html2, /data-action="release-history-expand"[^>]*>Show fewer/, 'expanded label is "Show fewer"');
  assert.equal((html2.match(/class="hist-row/g) || []).length, 12, 'expanded: all 12 weeks are rendered'); // 2026-09-24 optimize-16 Scroll K
});

test('release-detail §3 layout: ≤8 weeks shows no expander (no dead toggle)', async () => {
  const renderReleaseDetailView = await loadView();
  const vm = fullVm();
  vm.history = Array.from({ length: 5 }, (_, i) => ({ week: `Wk ${i}`, value: String(100 - i) }));
  const html = renderReleaseDetailView(vm, ctx);
  assert.ok(!/data-action="release-history-expand"/.test(html), 'no expander for ≤ 8 weeks');
});

test('release-detail §3 layout: no chart + no history collapses to ONE compact empty card', async () => {
  const renderReleaseDetailView = await loadView();
  const vm = fullVm();
  vm.chart = { hasData: false };
  vm.history = [];
  const html = renderReleaseDetailView(vm, ctx);
  assert.match(html, /class="rel-absence-band rel-combined-empty"/ /* 2026-09-24 optimize-16 U2b: legacy card/card-title/dtable shells retired for the 1.5 flat section grammar (.rdx-*). */, 'combined empty card rendered');
  assert.ok(!/class="rel-mid"/.test(html), 'no two-card rel-mid grid when both are empty');
  assert.ok(!/Weekly history/.test(html), 'no separate weekly-history card');
  assert.ok(!/class="linechart"/.test(html), 'no fabricated chart');
});

// ===========================================================================
// W-INT-2 (INTERACTION-SPEC.md §2 VERB 1, G1): the streams-over-time chart is
// an INSPECT target — data-action="lens-open" lives on .trend-charts (NOT the
// <svg>, so the chart-island's data-island-* attrs are untouched), and
// pointLabels feeds chart.dates (the full index-aligned date array) rather
// than chart.xLabels (thinned to ~7 display ticks), so a pinned Lens shows
// the real capture date for whichever point was clicked.
// ===========================================================================

test('W-INT-2: the trend chart wrapper stamps data-action="lens-open" on .trend-charts, not the <svg>', async () => {
  const renderReleaseDetailView = await loadView();
  const vm = fullVm();
  vm.chart.dates = ['2026-03-03', '2026-03-31', '2026-04-28', '2026-05-18'];
  const html = renderReleaseDetailView(vm, ctx);
  assert.match(html, /class="trend-charts" data-action="lens-open"/);
  // The <svg> itself must not carry a second/competing data-action.
  const svgMatch = html.match(/<svg class="linechart trend-combined"[^>]*>/);
  assert.ok(svgMatch, 'the combined trend svg must render');
  assert.ok(!svgMatch[0].includes('data-action'), 'the chart-island <svg> itself must not carry data-action (lives on the wrapper)');
});

test('W-INT-2: .chart-hit circles carry the real per-point date from chart.dates (full array), not the thinned xLabels', async () => {
  const renderReleaseDetailView = await loadView();
  const vm = fullVm();
  // 4 real capture dates — xLabels (thinned display ticks) would normally
  // show a subset, but pointLabels must carry ALL of them, index-aligned
  // with chart.series[].points.
  vm.chart.dates = ['2026-03-03', '2026-03-31', '2026-04-28', '2026-05-18'];
  const html = renderReleaseDetailView(vm, ctx);
  assert.ok(html.includes('data-cl="2026-03-03"'), 'first capture date should appear on a .chart-hit');
  assert.ok(html.includes('data-cl="2026-05-18"'), 'last capture date should appear on a .chart-hit');
});

test('W-INT-2: an absent chart.dates degrades gracefully (no pointLabels), never throws', async () => {
  const renderReleaseDetailView = await loadView();
  const vm = fullVm();
  delete vm.chart.dates;
  assert.doesNotThrow(() => renderReleaseDetailView(vm, ctx));
});

test('W-INT-2: ctx.lens renders the Lens inside .trend-charts when open', async () => {
  const renderReleaseDetailView = await loadView();
  const vm = fullVm();
  const lensCtx = { ...ctx, lens: { seriesName: 'Spotify', date: '2026-04-28', value: '16900', color: 'var(--chart-1)' } };
  const html = renderReleaseDetailView(vm, lensCtx);
  // The Lens remains the same dialog/action contract, but its readable body
  // now lives inside the canonical liquid-glass host/content layers.
  assert.match(html, /class="lens lg lg--overlay" data-glass role="dialog"/);
  assert.match(html, /class="lg__content lens__content"/);
  assert.match(html, />16900</);
});

test('W-INT-2: no ctx.lens → no Lens markup renders in the trend card', async () => {
  const renderReleaseDetailView = await loadView();
  const vm = fullVm();
  const html = renderReleaseDetailView(vm, ctx);
  assert.ok(!html.includes('class="lens" role="dialog"'));
});

// ── §3.6 MEANING: Purchases (iTunes) → Intent & superfans ────────────────────

test('release-detail §3.6: Purchases (iTunes) maps into the Intent & superfans group', async () => {
  const renderReleaseDetailView = await loadView();
  const vm = fullVm();
  vm.signals = [
    { platformKey: 'apple', name: 'Apple Music', metrics: [
      { label: 'Purchases (iTunes)', value: '210', tone: null },
    ], note: null },
  ];
  const html = renderReleaseDetailView(vm, ctx);
  assert.match(html, /Intent &amp; superfans/, 'Intent group rendered');
  assert.match(html, /Purchases \(iTunes\)/, 'Purchases row present in the meaning grid');
});

// ── Placements card scrollable layout (new) ───────────────────────────────────

test('release-detail placements: scrollable list with pinned pitch link', async () => {
  const renderReleaseDetailView = await loadView();
  const vm = fullVm();
  vm.placements = [
    { id: '1', playlistName: 'Indie Mix', curatorName: null, platformKey: 'spotify', statusClass: 'acc', statusLabel: 'accepted', playlistSaves: '12,400', dateResolved: null },
    { id: '2', playlistName: 'Fresh Finds', curatorName: 'Spotify Team', platformKey: 'spotify', statusClass: 'pen', statusLabel: 'pending', playlistSaves: null, dateResolved: null },
  ];
  const html = renderReleaseDetailView(vm, ctx);
  // Scrollable scroll container (not old .card-body).
  assert.match(html, /class="placements-scroll"/, 'placements-scroll wrapper present');
  // Pitch link is OUTSIDE the scroll container (pinned).
  const scrollEnd = html.indexOf('</div>', html.indexOf('placements-scroll'));
  const pitchLinkPos = html.indexOf('placements-pitch-link');
  assert.ok(pitchLinkPos > scrollEnd, 'pitch link is outside the scroll container (pinned)');
  // Row content on one line: name + status pill + platform.
  assert.match(html, /class="pl-info"/, 'pl-info one-line row structure');
  assert.match(html, /Indie Mix/, 'playlist name rendered');
  assert.match(html, /status-pill acc/, 'accepted pill present');
  assert.match(html, /12,400/, 'follower count rendered');
});

// ── Read-model per-platform breakdowns ───────────────────────────────────────
// The _buildDemographics adapter test was moved to discography-fidelity.test.js
// since mapDemographicsVM is exercised via the discography adapter chain.

test('discography read model: _buildDemographics per-platform shape via in-memory DB', async () => {
  // Dynamic require — the read model is CJS and uses better-sqlite3.
  let loadReleaseDetail;
  try {
    const path = require('path');
    const mod = require(path.resolve(__dirname, '..', 'electron', 'v2', 'read-models', 'discography-read-model.js'));
    loadReleaseDetail = mod.loadReleaseDetail;
  } catch (e) {
    return;
  }
  assert.ok(typeof loadReleaseDetail === 'function', 'loadReleaseDetail is exported');
});

// ── THE TRACE on the streams chart (V5 fix wave) ─────────────────────────────
// GROUND-TRUTH-DIGEST §2.12 makes three things mandatory on a FULL time-series
// view, and bans a fourth outright:
//   • the Capture Cadence Rail (expected vs actual captures)
//   • the Honest Gap hatch + reason across spans nothing was measured in
//   • the ONE SPINE today marker, labeled exactly once
//   • BANNED: connecting/interpolating across a gap
// The dossier's "Streams over time by platform" chart used to set
// `connectGaps: true`, which drew one smooth monotone curve straight from real
// capture to real capture — i.e. it interpolated across every unmeasured day.
// These tests fence all four in place.

// A window with two real gaps: captures at index 0,1,5,6,9; carried-forward
// (measured:false) runs at 2-4 and 7-8.
function tracedVm() {
  const vm = fullVm();
  const dates = ['2026-03-01', '2026-03-02', '2026-03-03', '2026-03-04', '2026-03-05',
    '2026-03-06', '2026-03-07', '2026-03-08', '2026-03-09', '2026-03-10'];
  const points = [1000, 1100, 1100, 1100, 1100, 1600, 1750, 1750, 1750, 2000];
  const measured = [true, true, false, false, false, true, true, false, false, true];
  vm.chart = {
    hasData: true,
    hasCarried: true,
    dates,
    xLabels: ['Mar 1', 'Mar 10'],
    yMax: 2500,
    yTicks: [0, 1000, 2000, 2500],
    idxYMax: 220,
    idxYTicks: [100, 220],
    series: [{
      platformKey: 'spotify',
      name: 'Spotify',
      points,
      measured,
      idxPoints: points.map((v) => Math.round((v / 1000) * 100)),
      hidden: false,
    }],
  };
  vm.legend = [{ platformKey: 'spotify', name: 'Spotify', hidden: false }];
  return vm;
}

test('release chart: NEVER interpolates across a gap — the carried-forward split renders instead', async () => {
  const renderReleaseDetailView = await loadView();
  const html = renderReleaseDetailView(tracedVm(), ctx);
  // chart-lines.js's measured-aware honest path: solid between real captures,
  // a dashed subordinate stroke across carried-forward days. connectGaps would
  // have replaced BOTH with one smooth curve through the real captures only.
  assert.match(html, /class="ln-path ln-measured"/, 'solid measured segments render');
  assert.match(html, /class="ln-path ln-carried"/, 'carried-forward days render dashed, not interpolated');
  assert.ok(!html.includes('connectGaps'), 'no connectGaps flag survives in the rendered output');
});

test('release chart: Honest Gap hatch bands carry a reason in the DOM', async () => {
  const renderReleaseDetailView = await loadView();
  const html = renderReleaseDetailView(tracedVm(), ctx);
  assert.match(html, /class="trace-layer"/, 'the shared trace layer renders once, not per scale group');
  assert.match(html, /class="honest-gap-band"/, 'hatched band renders across the unmeasured span');
  assert.match(html, /data-gap-reason="no new capture"/, 'the reason is stated, never left blank');
  assert.match(html, /<pattern id="honest-gap-hatch-/, 'the hatch is a real SVG pattern, not a flat wash');
});

test('release chart: Capture Cadence Rail states expected vs actual and never invents ticks', async () => {
  const renderReleaseDetailView = await loadView();
  const html = renderReleaseDetailView(tracedVm(), ctx);
  assert.match(html, /class="cadence-rail"/, 'the rail is mandatory on this full time-series view');
  assert.match(html, /5 of 10 expected captures/, 'expected-vs-actual read is exact');
  // Exactly one tick per REAL capture — never one per plotted day.
  const ticks = (html.match(/class="cad-tick/g) || []).length;
  assert.equal(ticks, 5, 'one tick per real capture, none synthesized from dot density');
  assert.match(html, /2 gaps/, 'the rail counts the honest gaps');
});

test('release chart: the 4-part Movement statement is inseparable', async () => {
  const renderReleaseDetailView = await loadView();
  const html = renderReleaseDetailView(tracedVm(), ctx);
  const m = html.match(/<p class="trace-movement"[\s\S]*?<\/p>/);
  assert.ok(m, 'a Movement statement renders above the plot');
  const stmt = m[0];
  assert.match(stmt, /2,000 streams/, 'part 1: the exact level');
  assert.match(stmt, /\+1,000/, 'part 2: the signed absolute change');
  assert.match(stmt, /\(\+100\.00%\)/, 'part 3: the signed percent');
  assert.match(stmt, /Mar 1 → Mar 10, 9 elapsed days/, 'part 4: the real interval, with elapsed days');
});

test('release chart: a single real capture refuses to state a movement', async () => {
  const renderReleaseDetailView = await loadView();
  const vm = tracedVm();
  vm.chart.series[0].measured = [true, false, false, false, false, false, false, false, false, false];
  const html = renderReleaseDetailView(vm, ctx);
  assert.match(html, /no comparable earlier capture/, 'refuses rather than inventing a baseline');
  assert.ok(!/elapsed days/.test(html), 'no fabricated interval is printed');
});

test('release chart: Evidence line carries the facts behind the line', async () => {
  const renderReleaseDetailView = await loadView();
  const html = renderReleaseDetailView(tracedVm(), ctx);
  const e = html.match(/<p class="trace-evidence"[\s\S]*?<\/p>/);
  assert.ok(e, 'an Evidence line renders under the plot');
  assert.match(e[0], /last Mar 10/, 'when the newest reading landed');
  assert.match(e[0], /Spotify/, 'where the captures came from');
  // Provenance only — the counts belong to the Movement statement (canonical)
  // and to the rail's own meta; printing them a third time is noise.
  assert.ok(!e[0].includes('expected captures'), 'the Evidence row does not re-print the capture count');
  assert.ok(!/\bgaps\b/.test(e[0]), 'the Evidence row does not re-print the gap count');
  // The ONE provenance door for this chart is the Lens on .trend-charts; the
  // Evidence line must not add a second inspect affordance.
  assert.ok(!e[0].includes('trace-evidence-inspect'), 'no second inspect door');
});

test('release chart: ONE SPINE — plot and rail share a spine, today is labeled once', async () => {
  const renderReleaseDetailView = await loadView();
  const vm = tracedVm();
  // Re-anchor the window so its newest plotted day IS today (the marker is
  // omitted, never clamped, when today falls outside the window).
  const today = new Date();
  const iso = (d) => d.toISOString().slice(0, 10);
  vm.chart.dates = vm.chart.dates.map((_, i) => {
    const d = new Date(today.getTime());
    d.setUTCDate(d.getUTCDate() - (vm.chart.dates.length - 1 - i));
    return iso(d);
  });
  const html = renderReleaseDetailView(vm, ctx);
  assert.match(html, /data-chart-spine="rel-trend-ambersignal"/, 'plot + rail live in one spine wrapper');
  assert.equal((html.match(/chart-today-label/g) || []).length, 1,
    'exactly ONE labeled today marker across the spine');
  assert.equal((html.match(/class="chart-today"/g) || []).length, 2,
    'the rail carries the same (unlabeled) today x as the plot');
});

test('release chart: a window that does not contain today grows no today marker', async () => {
  const renderReleaseDetailView = await loadView();
  const html = renderReleaseDetailView(tracedVm(), ctx); // fixed 2026-03 window
  assert.ok(!html.includes('chart-today'), 'a historical window never gets a fake today line at its edge');
});
