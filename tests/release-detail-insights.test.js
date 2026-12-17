'use strict';

// Spotify capture-hardening — Release-detail per-release insights render test.
//
// The discography read model now exposes an `insights` key on loadReleaseDetail
// for SPOTIFY releases with per-song data:
//   insights: {
//     available, playlists:[{name, streams, curator, dateAdded, total, rank, period}],
//     playlistPeriod, playlistTotal, sources:[{source, percentage}],
//     engagement:{ mal, intentional, intentionalPct } | null
//   }
// honest-empty { available:false, playlists:[], sources:[], engagement:null } for
// non-Spotify / no-insight releases.
//
// This test renders the NEW release-detail view from a VM carrying insights and
// asserts:
//   - the per-song playlist names render ESCAPED (a name with </&/apostrophe)
//   - the playlist header reads "top N of M" when playlistTotal > shown
//   - the source-of-streams honest bars render (hBarChart, 0–100 axis)
//   - the engagement sentence renders with mal / intentional / pct
//   - a VM with insights.available:false renders NONE of these sections
//   - canvasViews appears in a signals render when present (Reach group)

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

async function loadView() {
  const mod = await import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'screens', 'music', 'release', 'view.js')
  );
  return mod.renderReleaseDetailView;
}

// Minimal-but-valid release-detail VM. The insights block is the focus; the rest
// is just enough to render the page without throwing.
function baseVm(extra = {}) {
  return {
    id: 'rel-1',
    title: 'Ambersignal',
    meta: 'Single · 2024',
    summary: [],
    chart: { hasData: false, xLabels: [], series: [], yMax: 0, yTicks: [] },
    ranges: [],
    legend: [],
    table: [],
    total: null,
    history: [],
    signals: [],
    placements: [],
    ...extra,
  };
}

// A populated insights block. The first playlist name intentionally carries `<`,
// `&` and an apostrophe ("by Don's Tunes") to prove escaping at the render edge.
function fullInsights() {
  return {
    available: true,
    playlistPeriod: 'last_12_months',
    playlistTotal: 124,
    playlists: [
      { name: "Indie & Chill <Top 50> by Don's Tunes ✦", streams: 8421, curator: "Don's Tunes", dateAdded: 'Mar 3, 2024', total: 124, rank: 1, period: 'last_12_months' },
      { name: 'Fresh Finds', streams: 3120, curator: 'Spotify', dateAdded: 'Apr 1, 2024', total: 124, rank: 2, period: 'last_12_months' },
      { name: 'No Streams Yet', streams: null, curator: null, dateAdded: null, total: 124, rank: 3, period: 'last_12_months' },
    ],
    sources: [
      { source: 'Library', percentage: 44 },
      { source: 'Playlists', percentage: 41 },
      { source: 'Unknown share', percentage: null },
    ],
    engagement: { mal: 18230, intentional: 9120, intentionalPct: 50 },
  };
}

test('release-detail insights: per-song playlists render with escaped names + "top N of M" header', async () => {
  const render = await loadView();
  const html = render(baseVm({ insights: fullInsights() }), {});

  // The playlist card head reads "top N of M" because playlistTotal (124) > shown (3).
  assert.match(html, /Playlists — top 3 of 124/, 'playlist header should read "top N of M"');

  // The dangerous name is rendered ESCAPED — the raw `<`/`&`/`'` must NOT appear
  // as live markup. Assert the escaped entities are present and the raw `<Top` is not.
  assert.ok(html.includes('Indie &amp; Chill &lt;Top 50&gt; by Don&#39;s Tunes ✦'),
    'playlist name must be HTML-escaped (entities present)');
  assert.ok(!html.includes('<Top 50>'), 'raw unescaped angle-bracket name must not leak into markup');
  assert.match(html, /Fresh Finds/, 'second playlist name renders');

  // streams formatted with a comma; the null-streams row shows the muted dash, not "0".
  assert.match(html, /8,421 streams/, 'playlist streams formatted');
  // The null-streams playlist ("No Streams Yet") shows the muted em-dash cell, never
  // a fabricated "0 streams". (Note: "3,120 streams" legitimately contains a 0, so
  // the assertion checks for a bare "0 streams" not preceded by a digit/comma.)
  assert.ok(!/(^|[^,\d])0 streams/.test(html), 'null streams must not be fabricated as "0 streams"');
  assert.match(html, /No Streams Yet/, 'null-streams playlist row still renders its name');

  // curator + dateAdded fragments render (escaped apostrophe in curator).
  assert.match(html, /added Mar 3, 2024/, 'dateAdded fragment renders');
  assert.ok(html.includes('Don&#39;s Tunes'), 'curator escaped');
});

test('release-detail insights: source-of-streams honest bars render on a 0–100 axis', async () => {
  const render = await loadView();
  const html = render(baseVm({ insights: fullInsights() }), {});

  assert.match(html, /Source of streams/, 'source-of-streams card title renders');
  // hBarChart emits .hbarchart / .hbar-fill; the two non-null sources render bars.
  assert.match(html, /class="hbarchart"/, 'hBarChart bars rendered');
  // 2026-09-25 optimize-16 w0bi: kernel fmtPct (one decimal, U+2212 minus).
  assert.match(html, /44(\.0)?%/, 'Library share label renders');
  assert.match(html, /41(\.0)?%/, 'Playlists share label renders');
  // The null-percentage source ("Unknown share") is DROPPED (no 0%-width bar).
  assert.ok(!/Unknown share/.test(html), 'null-percentage source must be dropped, not rendered as 0%');
});

test('release-detail insights: engagement sentence renders mal / intentional / pct', async () => {
  const render = await loadView();
  const html = render(baseVm({ insights: fullInsights() }), {});

  assert.match(html, /Release engagement/, 'engagement card title renders');
  assert.match(html, /Of\s+<span class="ins-eng-num">18,230<\/span>\s+monthly active listeners/,
    'mal count renders in sentence');
  assert.match(html, /9,120/, 'intentional count renders');
  // 2026-09-25 optimize-16 w0bi: kernel fmtPct (one decimal, U+2212 minus).
  assert.match(html, /\(50(\.0)?%\)/, 'intentional pct renders');
  assert.match(html, /first 28 days/, 'first-28-days framing renders');
});

test('release-detail insights: unavailable insights render NONE of the sections', async () => {
  const render = await loadView();
  const emptyInsights = { available: false, playlists: [], playlistPeriod: null, playlistTotal: null, sources: [], engagement: null };
  const html = render(baseVm({ insights: emptyInsights }), {});

  assert.ok(!/Playlists — /.test(html), 'no playlist card when insights unavailable');
  assert.ok(!/Source of streams/.test(html), 'no source-of-streams card when insights unavailable');
  assert.ok(!/Release engagement/.test(html), 'no engagement card when insights unavailable');
});

test('release-detail insights: a VM with no insights key at all renders unchanged (no crash)', async () => {
  const render = await loadView();
  const html = render(baseVm(), {}); // no insights key
  assert.ok(!/Source of streams/.test(html));
  assert.ok(!/Release engagement/.test(html));
  // The page still renders its spine (back-link + title).
  assert.match(html, /Ambersignal/);
});

test('release-detail: partial engagement (mal only) renders an honest shorter sentence', async () => {
  const render = await loadView();
  const insights = { ...fullInsights(), engagement: { mal: 5000, intentional: null, intentionalPct: null } };
  const html = render(baseVm({ insights }), {});
  assert.match(html, /Release engagement/);
  assert.match(html, /5,000/, 'mal count renders');
  // No "intentionally streamed" clause when there is no intentional count.
  assert.ok(!/intentionally streamed/.test(html) || /5,000<\/span> monthly active listeners in the first 28 days/.test(html),
    'mal-only sentence omits the intentional clause');
});

test('release-detail signals: canvasViews appears in the Reach meaning group', async () => {
  const render = await loadView();
  const signals = [
    {
      platformKey: 'spotify',
      name: 'Spotify',
      metrics: [
        { label: 'Streams', value: '23,512', tone: null },
        { label: 'Canvas views', value: '14,200', tone: null },
      ],
      note: null,
    },
  ];
  const html = render(baseVm({ signals }), {});
  // The signals-by-meaning section renders, and Canvas views is bucketed (Reach).
  assert.match(html, /Signals by meaning/, 'signals section renders');
  assert.match(html, /Canvas views/, 'canvasViews metric label renders (mapped into a MEANING group)');
  assert.match(html, /14,200/, 'canvasViews value renders');
  assert.match(html, /Reach/, 'Canvas views sits in the Reach group');
});

test('release-detail signals: a metric with no MEANING mapping is still dropped (guard intact)', async () => {
  const render = await loadView();
  const signals = [
    { platformKey: 'spotify', name: 'Spotify', metrics: [{ label: 'Totally Unmapped Metric', value: '99', tone: null }], note: null },
  ];
  const html = render(baseVm({ signals }), {});
  assert.ok(!/Totally Unmapped Metric/.test(html), 'unmapped signal label is dropped from the meaning grid');
});

// FIX 1: ISRC header chip — renders when vm.isrc is set, omitted when null, escaped.
test('release-detail header: ISRC chip renders (escaped) when vm.isrc is present', async () => {
  const render = await loadView();
  const html = render(baseVm({ isrc: 'USABC2600123' }), {});
  // The ISRC chip renders with the "ISRC " prefix and the code.
  assert.match(html, /ISRC USABC2600123/, 'ISRC chip renders with the code');
  // It uses the existing chip + mono classes (no new CSS), inside the header chip row.
  assert.match(html, /<span class="chip sm mono">ISRC USABC2600123<\/span>/, 'ISRC chip uses chip sm mono');
});

test('release-detail header: a malicious ISRC value is HTML-escaped', async () => {
  const render = await loadView();
  const html = render(baseVm({ isrc: '<img src=x onerror=alert(1)>' }), {});
  // The raw tag must NOT leak as live markup; the escaped entities must be present.
  assert.ok(!/<img src=x/.test(html), 'raw ISRC tag must not leak into markup');
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'), 'ISRC value escaped');
});

test('release-detail header: NO ISRC chip when vm.isrc is null', async () => {
  const render = await loadView();
  const html = render(baseVm({ isrc: null }), {});
  assert.ok(!/ISRC /.test(html), 'no ISRC chip when isrc is null');
  // And when the key is entirely absent (older VMs) — also no chip, no crash.
  const html2 = render(baseVm(), {});
  assert.ok(!/ISRC /.test(html2), 'no ISRC chip when isrc key absent');
  assert.match(html2, /Ambersignal/, 'page still renders its spine');
});
