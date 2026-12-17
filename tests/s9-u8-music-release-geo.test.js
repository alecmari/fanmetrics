'use strict';

// S9 U8 — Music release-geo panel (§7 of docs/v5-redesign/S9-EXPLORE-REDESIGN.md).
//
// Covers the unit's accept criteria:
//   1. BYTE PARITY (E-9): adapters/release-geo-adapter.js's ranked
//      countries/total/metro numbers, for one release, byte-match what
//      screens/explore/families/geo.js's own loadGeoFamilyVM + geoVM compute
//      for the SAME release from the SAME window.api stub — the two doors can
//      never disagree.
//   2. Typed absence for a release with no captured geo (available:false),
//      distinct from the unread (store-unreadable) state.
//   3. Chassis-invariant: the section ALWAYS renders inside a `.sg-sec`
//      wrapper — skeleton/error/typed-absent/populated all emit the frame,
//      never a bare disappearance.
//   4. Top-8 + "SEE ALL N →" in-place expansion (§1.6).
//   5. Escaping of place names (XSS).
//   6. The as-of honesty line is present, and NO movement/delta copy ever
//      renders (§7 round-4: the panel ships STATIC).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

function fileUrl(...parts) {
  return 'file://' + path.resolve(__dirname, '..', ...parts);
}

async function loadReleaseGeoAdapter() {
  const mod = await import(fileUrl('renderer', 'social', 'adapters', 'release-geo-adapter.js'));
  return mod.loadReleaseGeoPanelVM;
}
async function loadGeoFamily() {
  return import(fileUrl('renderer', 'social', 'screens', 'explore', 'families', 'geo.js'));
}
async function loadGeoSectionView() {
  const mod = await import(fileUrl('renderer', 'social', 'screens', 'music', 'release', 'geo-section.js'));
  return mod.renderReleaseGeoSection;
}

// ── the read-model-shaped fixture (mirrors loadReleaseGeoAll's real shape:
// electron/v2/read-models/audience-read-model.js) ──────────────────────────
const RELEASE_ID = 'ambersignal';
const CAPTURED_AT = '2026-08-23';

function tenCountryEntries() {
  // 10 countries so the top-8 + "SEE ALL" expansion has real rows behind it.
  const names = [
    ['US', 'United States', 3000],
    ['GB', 'United Kingdom', 1200],
    ['CA', 'Canada', 900],
    ['AU', 'Australia', 700],
    ['DE', 'Germany', 500],
    ['FR', 'France', 400],
    ['BR', 'Brazil', 300],
    ['MX', 'Mexico', 250],
    ['JP', 'Japan', 150],
    ['<script>evil</script>', '<script>alert(1)</script>', 90],
  ];
  return names.map(([code, name, listeners]) => ({ code, name, region: null, listeners }));
}

function cityEntries() {
  return [
    { code: 'US', name: 'Kansas City', region: 'MO', listeners: 900 },
    { code: 'US', name: 'Overland Park', region: 'KS', listeners: 200 },
  ];
}

function fixtureRaw() {
  return {
    available: true,
    songs: [
      {
        releaseId: RELEASE_ID,
        title: 'Ambersignal',
        plays: 8490,
        geo: {
          available: true,
          releaseId: RELEASE_ID,
          platforms: [
            {
              platformKey: 'applemusic',
              capturedAt: CAPTURED_AT,
              source: 'extension',
              scopes: [
                { scope: 'country', period: 'lifetime', entries: tenCountryEntries() },
                { scope: 'city', period: 'lifetime', entries: cityEntries() },
              ],
            },
          ],
        },
      },
      // A second release with NO geo entry at all — the store's real "only
      // some releases have per-song geo" shape.
      {
        releaseId: 'other-release',
        title: 'Other Song',
        plays: 10,
        geo: { available: true, releaseId: 'other-release', platforms: [] },
      },
    ],
  };
}

function installApiStub(raw) {
  const calls = [];
  globalThis.window = {
    api: {
      v2: {
        audience: {
          releaseGeo: async (accountId, releaseId, opts) => {
            calls.push({ accountId, releaseId, opts });
            return raw;
          },
        },
      },
    },
  };
  return calls;
}

function clearApiStub() {
  delete globalThis.window;
}

// ── 1 · BYTE PARITY (E-9) ────────────────────────────────────────────────────

test('S9 U8: numbers byte-match Explore\'s geo family for the same release fixture', async () => {
  const loadReleaseGeoPanelVM = await loadReleaseGeoAdapter();
  const { loadGeoFamilyVM, geoVM } = await loadGeoFamily();

  installApiStub(fixtureRaw());
  const musicVm = await loadReleaseGeoPanelVM('artist-1', RELEASE_ID);

  // Explore's OWN derivation, run directly against the same stub + release id.
  const exploreRaw = await loadGeoFamilyVM('artist-1');
  const g = geoVM(exploreRaw, { geo: { song: RELEASE_ID } });

  assert.ok(musicVm.available, 'Music panel VM is available for this release');
  assert.equal(musicVm.total, g.total, 'total byte-matches');
  assert.equal(musicVm.metro, g.metro, 'metro byte-matches');
  assert.equal(musicVm.metroPct, g.metroPct, 'metroPct byte-matches');
  assert.equal(musicVm.homeTotal, g.homeTotal, 'homeTotal byte-matches');
  assert.equal(musicVm.restHome, g.restHome, 'restHome byte-matches');
  assert.equal(musicVm.intl, g.intl, 'intl byte-matches');
  assert.equal(musicVm.capturedAt, g.capturedAt, 'capturedAt byte-matches');
  assert.equal(musicVm.platformKey, g.platformKey, 'platformKey byte-matches');

  assert.equal(musicVm.ranked.length, g.countries.length, 'same country row count');
  for (let i = 0; i < g.countries.length; i += 1) {
    assert.equal(musicVm.ranked[i].name, g.countries[i].name, `row ${i} name byte-matches`);
    assert.equal(musicVm.ranked[i].value, g.countries[i].value, `row ${i} value byte-matches`);
  }
  clearApiStub();
});

// ── 2 · TYPED ABSENCE ────────────────────────────────────────────────────────

test('S9 U8: a release with no captured geo renders available:false (typed absence, not unread)', async () => {
  const loadReleaseGeoPanelVM = await loadReleaseGeoAdapter();
  installApiStub(fixtureRaw());
  const vm = await loadReleaseGeoPanelVM('artist-1', 'other-release');
  assert.equal(vm.available, false);
  assert.equal(vm.unread, false, 'a real (empty) read, not an unreadable store');
  clearApiStub();
});

test('S9 U8: an unreachable window.api renders unread:true, distinct from available:false', async () => {
  const loadReleaseGeoPanelVM = await loadReleaseGeoAdapter();
  clearApiStub();
  globalThis.window = { api: {} }; // no v2.audience.releaseGeo at all
  const vm = await loadReleaseGeoPanelVM('artist-1', RELEASE_ID);
  assert.equal(vm.unread, true);
  assert.equal(vm.available, false);
  clearApiStub();
});

// ── 3 · CHASSIS INVARIANT ────────────────────────────────────────────────────

test('S9 U8: the section frame renders for unread, typed-absent, AND populated states alike', async () => {
  const renderReleaseGeoSection = await loadGeoSectionView();

  const unreadHtml = renderReleaseGeoSection({ geo: { unread: true, available: false } }, {});
  const absentHtml = renderReleaseGeoSection({ geo: { unread: false, available: false } }, {});

  installApiStub(fixtureRaw());
  const loadReleaseGeoPanelVM = await loadReleaseGeoAdapter();
  const geoVm = await loadReleaseGeoPanelVM('artist-1', RELEASE_ID);
  const populatedHtml = renderReleaseGeoSection({ geo: geoVm }, { releaseDetail: {} });
  clearApiStub();

  for (const html of [unreadHtml, absentHtml, populatedHtml]) {
    assert.match(html, /class="sg-sec"/, 'every settled state emits the same section frame');
    assert.match(html, /Geography/, 'the section title is present in every state');
  }
  assert.notEqual(unreadHtml, absentHtml, 'unread and typed-absent say different things');
});

// ── 4 · TOP-8 + SEE ALL EXPANSION ───────────────────────────────────────────

test('S9 U8: ranked table caps at 8 rows with a "SEE ALL N →" affordance, expanding in place', async () => {
  const loadReleaseGeoPanelVM = await loadReleaseGeoAdapter();
  const renderReleaseGeoSection = await loadGeoSectionView();
  installApiStub(fixtureRaw());
  const vm = await loadReleaseGeoPanelVM('artist-1', RELEASE_ID);
  clearApiStub();

  assert.equal(vm.topN.length, 8, 'topN caps at 8');
  assert.equal(vm.remainderCount, vm.ranked.length - 8);

  const collapsedHtml = renderReleaseGeoSection({ geo: vm }, { releaseDetail: { geoExpanded: false } });
  const collapsedRows = collapsedHtml.match(/class="geo-row"/g) || [];
  assert.equal(collapsedRows.length, 8, 'collapsed view shows only the top 8 rows');
  assert.match(collapsedHtml, /SEE ALL \d+ →/, 'the SEE ALL affordance names the full count');
  assert.match(collapsedHtml, /data-action="release-geo-expand"/, 'expansion is a delegated data-action');

  const expandedHtml = renderReleaseGeoSection({ geo: vm }, { releaseDetail: { geoExpanded: true } });
  const expandedRows = expandedHtml.match(/class="geo-row"/g) || [];
  assert.equal(expandedRows.length, vm.ranked.length, 'expanded view shows every ranked row');
  assert.match(expandedHtml, /Show top 8/, 'expanded state offers the collapse affordance');
});

// ── 5 · ESCAPING ──────────────────────────────────────────────────────────────

test('S9 U8: a malicious place name is escaped, never rendered as live markup', async () => {
  const loadReleaseGeoPanelVM = await loadReleaseGeoAdapter();
  const renderReleaseGeoSection = await loadGeoSectionView();
  installApiStub(fixtureRaw());
  const vm = await loadReleaseGeoPanelVM('artist-1', RELEASE_ID);
  clearApiStub();

  const html = renderReleaseGeoSection({ geo: vm }, { releaseDetail: { geoExpanded: true } });
  assert.ok(!html.includes('<script>alert(1)</script>'), 'raw script tag never reaches the DOM string');
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'), 'the name is HTML-escaped');
});

// ── 6 · HONESTY NOTE, STATIC BY DATA ────────────────────────────────────────

test('S9 U8: the as-of honesty line is present and NO movement/delta copy ever renders', async () => {
  const loadReleaseGeoPanelVM = await loadReleaseGeoAdapter();
  const renderReleaseGeoSection = await loadGeoSectionView();
  installApiStub(fixtureRaw());
  const vm = await loadReleaseGeoPanelVM('artist-1', RELEASE_ID);
  clearApiStub();

  const html = renderReleaseGeoSection({ geo: vm }, { releaseDetail: { geoExpanded: true } });
  assert.match(html, /per-song capture/, 'the capture-method honesty note is present');
  // 2026-09-24 optimize-16 U2b: the clause said "one capture" — false once a 2nd capture day landed; it now states the latest-window-only rule.
  assert.match(html, /latest capture only — earlier captures are not compared/, 'the §7 static honesty idiom is present');
  assert.match(html, /as of Aug 23/, 'the as-of date is stated');

  // NO movement affordance anywhere in the panel (U8 accept criterion).
  assert.ok(!/this week/i.test(html), 'no "this week" delta copy');
  assert.ok(!/\bdelta\b/i.test(html), 'no delta class/copy');
  assert.ok(!html.includes('class="delta'), 'no delta chip markup');
  assert.ok(!/trend/i.test(html), 'no trend copy');
});

test('S9 U8: a city-only window (no country rows) falls back to city ranking, share stays honest null', async () => {
  const loadReleaseGeoPanelVM = await loadReleaseGeoAdapter();
  const raw = fixtureRaw();
  raw.songs[0].geo.platforms[0].scopes = [
    { scope: 'city', period: 'lifetime', entries: cityEntries() },
  ];
  installApiStub(raw);
  const vm = await loadReleaseGeoPanelVM('artist-1', RELEASE_ID);
  clearApiStub();

  assert.equal(vm.scopeUsed, 'city');
  assert.equal(vm.ranked.length, 2);
  for (const r of vm.ranked) {
    assert.equal(r.sharePct, null, 'no country total to divide a city-only window by — share stays honest null');
  }
});
