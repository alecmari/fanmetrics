'use strict';

// CREATIVE EDGE-CASE — category 3: render escaping / XSS across the streaming
// surfaces. Renders the REAL views (release-detail + playlisting) from VMs whose
// user-controlled fields carry attribute-breakout and </script> payloads. The
// contract: every user-derived string is escaped — no raw <img>, no raw
// </script>, no live onerror=, and the escaped entity (&lt;) is present instead.
//
// These are the highest-blast-radius fields: release title/meta, discovery source
// names, geography country + city names, signal values, weekly-history labels,
// and (playlisting) curator / playlist / feedback / platform names.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const XSS = '"><img src=x onerror=alert(1)>';
const SCR = '</script><script>alert(1)</script>';

async function loadReleaseDetailView() {
  const mod = await import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'screens', 'music', 'release', 'view.js')
  );
  return mod.renderReleaseDetailView;
}
async function loadPlaylistingView() {
  const mod = await import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'screens', 'music', 'pitching', 'view.js')
  );
  return mod.renderPlaylistingView;
}
async function loadDiscographyView() {
  const mod = await import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'screens', 'music', 'catalog', 'view.js')
  );
  return mod.renderDiscographyView;
}

// The artist-level audience sections (discovery / demographics / geo) moved
// from release-detail to the DISCOGRAPHY overview — the XSS coverage moved
// with them. Minimal discography VM carrying the same malicious fixtures.
function discographyAudienceVm() {
  return {
    releases: [],
    summary: [],
    discovery: {
      platforms: [
        { platformKey: 'spotify', label: XSS, available: true, note: null, segments: [{ source: XSS, pct: 44 }] },
        { platformKey: 'amazon', label: 'Amazon Music', available: false, note: SCR, segments: [] },
      ],
    },
    demographics: {
      gender: [{ label: XSS, pct: 55, pctLabel: '55%', normFrac: 0.55, hue: 250, listeners: XSS }],
      age: [{ label: XSS, pct: 30, pctLabel: '30%', fillPct: 100, isMax: true }],
      ageScaleMax: 50,
      sourceGlyphs: ['spotify'],
      note: SCR,
      notProvided: [],
      segments: [{ label: XSS, pct: 81, pctLabel: '81%', normFrac: 0.81, listeners: XSS }],
      segmentsListenerTotal: null,
      platforms: [],
    },
    geo: {
      countries: [{ name: 'United States', iso2: 'US', listeners: XSS, listenersRaw: 100, pctLabel: '58.9%', barFrac: 1, activeListeners: '784', activePctLabel: '63%' }],
      cities: [{ name: XSS, region: SCR, listeners: XSS, listenersRaw: 42, countryCode: 'US' }],
      note: SCR,
      sources: [],
      citySources: [],
    },
  };
}

// Assert a rendered HTML string carries no live injection from our payloads.
// STRICT: the geo map inline script is GONE (replaced by CSP-safe data-geo-pins
// attribute transport), so we can now assert NO <script at all in the output.
function assertNoInjection(html, label) {
  assert.ok(!/<img\s+src=x/i.test(html), `${label}: no raw <img> tag survives`);
  assert.ok(!/<script/i.test(html), `${label}: no <script tag at all in rendered HTML`);
  assert.ok(!/<\/script><script>alert/i.test(html), `${label}: no raw </script> close-tag injected`);
  assert.ok(!/<script>alert\(1\)<\/script>/i.test(html), `${label}: no raw <script> injected`);
}

function releaseVm() {
  return {
    id: 'rel-xss',
    title: XSS,
    meta: `Single · ${SCR}`,
    summary: [
      { label: 'Total streams', value: XSS, delta: null, spark: [1, 2, 3] },
    ],
    chart: {
      hasData: true,
      xLabels: [XSS, 'Apr 28'],
      yMax: 1000, yTicks: [0, 500, 1000],
      series: [{ platformKey: 'spotify', name: XSS, hue: 145, points: [100, 200] }],
    },
    ranges: [{ value: 0, label: 'All', active: true }],
    legend: [{ platformKey: 'spotify', name: XSS, hidden: false }],
    table: [
      { platformKey: 'spotify', name: XSS, hue: 145, total: '200', week: '+10', weekTone: 'pos', saves: '—', playlists: '—', shazams: '—', purchases: '—', source: XSS },
    ],
    total: { total: '200', week: '+10', weekTone: 'pos', saves: '—', playlists: '—', shazams: '—', purchases: '—', source: '—' },
    history: [{ week: XSS, value: SCR }],
    signals: [
      { platformKey: 'spotify', name: XSS, metrics: [{ label: 'Saves', value: XSS, tone: null }], note: SCR },
    ],
    discovery: {
      platforms: [
        { platformKey: 'spotify', label: XSS, available: true, note: null, segments: [{ source: XSS, pct: 44 }] },
        { platformKey: 'amazon', label: 'Amazon Music', available: false, note: SCR, segments: [] },
      ],
    },
    demographics: {
      gender: [{ label: XSS, pct: 55, pctLabel: '55%', hue: 250, listeners: XSS }],
      age: [{ label: XSS, pct: 30, pctLabel: '30%', fillPct: 100, isMax: true }],
      sourceGlyphs: ['spotify'],
      note: SCR,
    },
    geo: {
      countries: [{ name: 'United States', listeners: XSS, activeListeners: '784', activePctLabel: '63%' }],
      cities: [{ name: XSS, region: SCR, listeners: XSS }],
      note: SCR,
    },
    overlay: [{ type: 'post', label: XSS, xFrac: 0.4 }],
  };
}

test('escaping: release-detail escapes title, meta, history, signals, table source', async () => {
  const render = await loadReleaseDetailView();
  const html = render(releaseVm(), {});
  assertNoInjection(html, 'release-detail (default ctx)');
  assert.match(html, /&lt;img src=x/, 'title rendered as an escaped entity');
});

// S7-A3: the discography Discovery/Demographics/Geo escaping tests below
// (source names, geo country/city + selected-country injection, demographics
// labels/segments/note, and the data-geo-pins attribute transport) are
// RETIRED along with the sections themselves — see docs/v5-redesign/
// S7-AUDIENCE-DECISIONS.md D3 and screens/music/catalog/view.js's own
// retirement note. The same escaping DISCIPLINE (every user/external value
// through escapeHtml, no raw <script>/onerror survives) is re-proven fresh
// on the real Audience surface by tests/audience-screen.test.js's own XSS
// section (hostile platform/bucket/source/country/city strings) — that is
// the live equivalent, not a gap. discographyAudienceVm() (the malicious
// fixture builder above) is KEPT only for the stale-VM regression guard
// immediately below (proving the retired sections never resurrect even when
// fed audience-shaped data), not deleted with these tests.

test('escaping: discography view never renders the retired Discovery/Demographics/Geo sections, even from a stale audience-shaped VM (no resurrection, no injection surface)', async () => {
  const render = await loadDiscographyView();
  const html = render(discographyAudienceVm(), { discographyAudience: { geoCountry: XSS } });
  assert.ok(!/discovery-section/.test(html), 'the retired Discovery section markup must never render');
  assert.ok(!/class="demo-card"/.test(html), 'the retired Demographics section markup must never render');
  assert.ok(!/data-geo-pins/.test(html), 'the retired Geo section markup must never render');
  assertNoInjection(html, 'discography view (stale audience-shaped VM)');
});

test('escaping: release-detail no longer renders the artist-level audience sections', async () => {
  // Relocation regression guard: the slimmed release page must NOT render the
  // moved sections even when a stale VM still carries their keys.
  const render = await loadReleaseDetailView();
  const html = render(releaseVm(), {});
  assert.ok(!/discovery-section/.test(html), 'discovery gone from release-detail');
  assert.ok(!/class="demo-card"/.test(html), 'demographics gone from release-detail');
  assert.ok(!/data-geo-pins/.test(html), 'geo map gone from release-detail');
});

test('escaping: playlisting escapes curator / playlist / feedback / platform names', async () => {
  const render = await loadPlaylistingView();
  const vm = {
    summary: [{ label: 'Total pitched', value: '1', sub: null }],
    funnel: { submitted: 1, responded: 1, accepted: 1, placed: 1, costs: [{ label: XSS, value: SCR }] },
    filters: { statuses: [{ value: 'accepted', label: 'Accepted' }], platforms: [{ value: 'spotify', label: 'Spotify' }] },
    submissions: [
      {
        id: '1', curator: XSS, playlist: SCR, playlistUrl: '', platformKey: 'spotify',
        platformName: XSS, statusLabel: 'Accepted', statusTone: 'pos', datePitched: XSS, feedback: SCR,
      },
    ],
  };
  const html = render(vm, { artistName: XSS });
  assertNoInjection(html, 'playlisting');
  assert.ok(!/on(click|change|input)=/i.test(html), 'no inline event handlers');
  assert.match(html, /&lt;img src=x/, 'curator rendered as escaped entity');
});

test('escaping: playlisting escapes a malicious playlist URL in the open-link button', async () => {
  const render = await loadPlaylistingView();
  const vm = {
    summary: [],
    filters: { statuses: [], platforms: [] },
    submissions: [
      {
        id: '1', curator: 'Jane', playlist: 'Indie', playlistUrl: '"><img src=x onerror=alert(1)>',
        platformKey: 'spotify', platformName: 'Spotify', statusLabel: 'Accepted', statusTone: 'pos',
        datePitched: '2026-05-01', feedback: '',
      },
    ],
  };
  const html = render(vm, {});
  assertNoInjection(html, 'playlisting playlist-url');
  // FIX-13: malicious non-https URLs are suppressed entirely (no open-link button).
  // The playlist name is still rendered as escaped plain text.
  assert.ok(!html.includes('data-action="open-link"') || !html.includes('onerror'),
    'non-https URL must not produce an open-link button with the malicious payload');
});

// S7-A3: the discography geo section's data-geo-pins attribute-transport
// escaping test is RETIRED along with the section itself — see the block
// comment above. The underlying data-geo-pins mechanism
// (components/geo-map-interactions.js) is shared infrastructure, not deleted
// here, but has zero live renderer callers as of this refit (grep-confirmed:
// no screens/**/view.js emits it any longer) — a future screen that reuses
// the interactive world map would need its own fresh escaping test against
// its own real VM shape, not a repoint of this one.
