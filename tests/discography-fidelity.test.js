'use strict';

// 3.5 rewire — Discography fidelity test (per-screen view test).
//
// The Discography screen was rebuilt as screens/discography against the 3.5
// mockup (docs/redesign-reference/3.5-wireframe/views/discographyOverview.js).
// This test renders the NEW view from a realistic VM and asserts:
//   - the mockup markers are present (scard-row, disc-mix-card, mix-bar,
//     disc-row, src-row, src-circle, "↑ fastest" badge)
//   - the header drives real behavior: "+ Import CSV" → open-import; rows →
//     open-release; sort dropdown → discography-set-sort (controls.select)
//   - DECISION Q22: the no-op date-range dropdown is DROPPED (no disc-range)
//   - DECISION Q23: the "Top release" + "Fastest this week" summary cards are
//     CLICKABLE drill-ins (open-release with the VM's releaseId)
//   - user text is escaped, and there is NO needs-wiring stub on this screen.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

async function loadView() {
  const mod = await import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'screens', 'music', 'catalog', 'view.js')
  );
  return mod.renderDiscographyView;
}

// A realistic Discography VM (the shape adapters/discography-adapter.js returns).
// "Top release" / "Fastest this week" carry a releaseId so they render clickable.
function fullVm() {
  return {
    summary: [
      { label: 'Catalog streams', value: '275,927', delta: '+5,594 this week (+2.1%)', deltaTone: 'pos', spark: [255, 259, 262, 266, 270, 276], releaseId: null },
      { label: 'Releases', value: '6', delta: null, deltaTone: null, spark: [], releaseId: null },
      { label: 'Top release', value: 'EP · 106,698', delta: null, deltaTone: null, spark: [], releaseId: 'ep' },
      { label: 'Fastest this week', value: 'September · +1,271', delta: null, deltaTone: null, spark: [], releaseId: 'september' },
    ],
    sourceMix: [
      { platformKey: 'spotify', name: 'Spotify', hue: 145, total: 200000, pct: 73 },
      { platformKey: 'applemusic', name: 'Apple Music', hue: 5, total: 50000, pct: 18 },
      { platformKey: 'amazon', name: 'Amazon Music', hue: 220, total: 25927, pct: 9 },
    ],
    releases: [
      { id: 'ep', title: 'EP', releaseType: 'EP', releaseDate: '2025-09-01', meta: 'EP · 2025', total: '106,698', totalNum: 106698, week: '+1.3%', weekTone: 'pos', sources: ['spotify', 'applemusic'], spark: [100, 102, 104, 106] },
      { id: 'september', title: 'September <script>', releaseType: 'Single', releaseDate: '2026-05-01', meta: 'Single · 2026', total: '1,955', totalNum: 1955, week: '+65.0%', weekTone: 'pos', fastest: true, sources: ['spotify'], spark: [1, 2, 3, 4] },
    ],
  };
}

const ctx = { discographySort: 'streams', artistName: 'Elias Thorne III', catalogViewMode: 'cards' };

// 2026-09-25 optimize-16 w2a1 (u24): the Discography page is the Catalog
// REPORT now (DESIGN-1.6 §5.4). The hero, KPI cards, source-mix bar and the
// legacy Releases table are retired; the release list is the report's
// Streams rows (with Spotify readings) and its Table view (catalog-compact.js).
// These pins keep what the old ones protected: real markers, the artist name,
// Import CSV, release drill-ins with a reload-safe deep link, the shared sort,
// escaping and honest empty states.
const tableCtx = { ...ctx, catalogViewMode: 'compact' };

// 2026-09-27 optimize-16: the Releases table now defaults to a cover Grid;
// these fidelity checks cover the List view, so pin the remembered choice.
if (typeof globalThis.localStorage === 'undefined') {
  const _ls = new Map([['sa_catalog_releases_view', 'list']]);
  globalThis.localStorage = { getItem: (k) => (_ls.has(k) ? _ls.get(k) : null), setItem: (k, v) => _ls.set(k, String(v)), removeItem: (k) => _ls.delete(k) };
}

test('discography fidelity: report markers are present', async () => {
  const render = await loadView();
  const html = render(fullVm(), ctx);
  assert.match(html, /<div class="catr" data-rail="shown"/, 'the report frame (rail left open with no Spotify readings)');
  assert.match(html, /<h1 class="pa-title">Releases<\/h1>/, 'the screen title');
  assert.match(html, /data-action="catalog-view-mode-set" data-value="compact"/, 'Releases | Streams segment');
  const table = render(fullVm(), tableCtx);
  // 1.9 Plan D Task 7: List is the sortable kit table; each row's title opens the release.
  assert.match(table, /<div class="kit-table" id="catr-list"/, 'the Table view lists every release');
  assert.match(table, /<a class="mus-lt-open" data-action="open-release"/, 'release rows present');
  assert.ok(!/scard-row|mix-bar|data-recompose="catalog-releases"/.test(html + table), 'the pre-1.6 page is retired');
});

test('discography fidelity: subtitle threads the artist name (artist-level)', async () => {
  const render = await loadView();
  const html = render(fullVm(), ctx);
  assert.ok(!/catr-sub|Elias Thorne III<\/span>/.test(html), 'no artist chip or floating subtitle (the sidebar names the artist)');
  assert.ok(!/persona-set/.test(html), 'no persona selector on discography');
});

test('discography fidelity: Import CSV opens the modal; rows open release detail', async () => {
  const render = await loadView();
  const html = render(fullVm(), tableCtx);
  assert.match(html, /data-action="open-import"/, 'Import CSV wired to open-import');
  assert.match(html, /Import CSV/, 'Import CSV button label present');
  assert.doesNotMatch(render(fullVm(), { ...tableCtx, collectRole: 'reader' }), /data-action="open-import"/,
    'a reader never sees the import control (writerOnly)');
  assert.match(html, /data-action="open-release" data-drill data-drill-mode="descend"\s+data-release-id="ep"/, 'EP row opens release detail');
  assert.match(html, /href="#\/music\?drill=%5B%7B%22level%22%3A%22entity%22%2C%22label%22%3A%22Release%22%2C%22route%22%3A%22music%22%2C%22section%22%3A%22release%22%2C%22sectionKey%22%3A%22musicSection%22%2C%22bypassNavigate%22%3Atrue%2C%22seed%22%3A%7B%22currentReleaseId%22%3A%22ep%22%7D%2C%22anchorId%22%3A%22ep%22%7D%5D"/, 'row carries a real, reload-safe release-detail deep-link href');
});

test('discography fidelity Q22: the no-op date-range dropdown is DROPPED', async () => {
  const render = await loadView();
  const html = render(fullVm(), ctx);
  assert.ok(!/disc-range/.test(html), 'no date-range dropdown action id');
  assert.ok(!/Last 28 days/.test(html), 'no date-range option text');
});

// 2026-09-25 optimize-16 w2a1 (u24): the Top release / Fastest KPI cards are
// retired with the Catalog report; the Streams rows (Spotify's own 7-day
// figure, largest first) are the drill-ins now (tests/opt-w2-u24-catalog-view).
test('discography fidelity Q23 (retired): no KPI card row renders on the report', async () => {
  const render = await loadView();
  const html = render(fullVm(), ctx);
  assert.ok(!/scard/.test(html), 'no KPI cards');
});

// 1.9 Plan D Task 7: the sort dropdown shows in Grid only (List sorts by its
// table headers through the same discography-set-sort state).
test('discography fidelity: sort dropdown uses controls.select wired to discography-set-sort', async () => {
  const render = await loadView();
  const grid = tableCtx;
  const prev = globalThis.localStorage.getItem('sa_catalog_releases_view');
  globalThis.localStorage.setItem('sa_catalog_releases_view', 'grid');
  let html, total, az;
  try {
    html = render(fullVm(), grid);
    total = render(fullVm(), { ...grid, discographySort: 'total' });
    az = render(fullVm(), { ...grid, discographySort: 'az' });
  } finally { globalThis.localStorage.setItem('sa_catalog_releases_view', prev || 'list'); }
  assert.match(html, /class="sa-select-wrap sa-dd-wrap"/, 'uses the custom dropdown wrapper (.sa-select-wrap.sa-dd-wrap)');
  assert.match(html, /data-action="discography-set-sort"/, 'sort dropdown wired to discography-set-sort');
  assert.match(html, /data-dd-action="discography-set-sort"/, 'wrapper marks action for the engine');
  // numbers-17: the legacy initial 'streams' means "no explicit choice yet" and
  // resolves to the default sort, Streams gained ('week'); an explicit choice is kept.
  assert.match(html, /value="week" selected/, 'default sort is selected in hidden select');
  assert.match(total, /value="total" selected/, 'an explicit sort stays selected');
  assert.match(az, /value="az" selected/, 'A-Z stays selected');
  assert.doesNotMatch(render(fullVm(), tableCtx), /class="sa-select-wrap sa-dd-wrap"/, 'List carries no sort select');
  assert.match(render(fullVm(), tableCtx), /data-action="discography-set-sort" data-sort-key="week"/, 'List sorts by its headers');
  assert.match(html, /class="sa-dd-btn"/, 'custom trigger button present');
  assert.match(html, /class="sa-dd-menu"/, 'custom menu panel present');
});

test('discography fidelity: user text is escaped, no needs-wiring stub', async () => {
  const render = await loadView();
  const html = render(fullVm(), ctx) + render(fullVm(), tableCtx);
  assert.ok(!/September <script>/.test(html), 'raw release title is not injected');
  assert.match(html, /September &lt;script&gt;/, 'release title is HTML-escaped');
  assert.ok(!/data-action="needs-wiring"/.test(html), 'no needs-wiring stub on discography');
});

test('discography fidelity: honest empty states (no VM, no releases)', async () => {
  const render = await loadView();
  const noVm = render(null, ctx);
  // 1.9 Plan D Releases Task 5: one kit empty state, one line, one action.
  assert.match(noVm, /Releases appear after the first streaming capture\./, 'no-VM empty state');
  assert.match(noVm, /data-action="route" data-route="connections"/, 'no-VM state offers Open Connections');
  assert.doesNotMatch(noVm, /data-action="open-import"/, 'and no second button');
  const noReleases = render({ summary: [], sourceMix: [], releases: [] }, ctx);
  assert.match(noReleases, /No releases yet\./, 'no-releases empty state');
});

test('discography fidelity: sort=A–Z reorders rows alphabetically', async () => {
  const render = await loadView();
  const html = render(fullVm(), { ...tableCtx, discographySort: 'az' });
  const epIdx = html.indexOf('data-release-id="ep"');
  const sepIdx = html.indexOf('data-release-id="september"');
  assert.ok(epIdx > -1 && sepIdx > -1, 'both rows render');
  assert.ok(epIdx < sepIdx, 'A–Z puts EP before September');
});

// ── §2 / R2-09 / R2-10 (discography) ─────────────────────────────────────────

// numbers-17 (owner ruling 2026-10-12): the "Other services" disclosure that
// listed each service's own total and refused to add them is DELIBERATELY
// replaced. The catalog now leads with ONE combined total ("this is how many
// streams we got") and the per-service breakdown sits right beside it; a
// service with no reading is not listed, and no zero is invented. The old
// "never a sum" rule is superseded by the owner's second message.
test('discography §2: the catalog total is one combined figure with every service beside it, no zeros', async () => {
  const render = await loadView();
  const vm = fullVm();
  const svc = (platform, label, lifetime, extra = {}) => ({ platform, label, lifetime, dataThrough: '2026-09-20', lifetimeFrom: '2026-09-20', gain: null, included: false, excludedReason: 'first-reading', tracks: { read: 1, measured: 0, total: 1 }, ...extra });
  vm.releases = [{
    id: 'ep', title: 'EP', releaseType: 'EP', releaseDate: '2025-09-01', meta: 'EP · 2025', total: '218,000', totalNum: 218000, sources: [], spark: [],
    combinedGain: null,
    combinedLifetime: { value: 218000, coverage: { n: 2, of: 2 }, dataThroughFrom: '2026-09-20', dataThroughTo: '2026-09-20', dataThroughByPlatform: [], tracks: { total: 1, withReading: 1 } },
    lifetimeByPlatform: [svc('spotify', 'Spotify', 200000), svc('applemusic', 'Apple Music', 18000), svc('pandora', 'Pandora', null, { dataThrough: null, lifetimeFrom: null, tracks: { read: 0, measured: 0, total: 1 } })],
  }];
  vm.report = { ok: true, endDay: '2026-09-20', baseDay: '2026-09-12', rows: [{ id: 'ep', title: 'EP', upcoming: false }], columns: [], catalog: null, upcoming: [], moved: [] };
  const { catalogStreams, streamsFacts } = await import('file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'screens', 'music', 'catalog', 'report-model.js'));
  vm.releases = vm.releases.map((r) => ({ ...r, streams: streamsFacts(r) }));
  vm.report.rows = vm.releases.map((r) => ({ id: r.id, title: r.title, upcoming: false, streams: r.streams }));
  const html = render(vm, ctx);
  const cs = catalogStreams(vm.report.rows);
  assert.equal(cs.lifetime, 218000, 'one combined catalog total');
  assert.deepEqual(cs.byService.filter((s) => s.lifetime != null).map((s) => [s.platform, s.lifetime]), [['spotify', 200000], ['applemusic', 18000]], 'the breakdown keeps each service\'s own total');
  // VISUAL-FIRST-17: the services are drawn as logos. 1.9 Plan D Releases
  // Task 4: the per-service list is drawn as visible quiet lines under the
  // hero (no tip over 80 characters), so it is read from the page's text too.
  const pops = Array.from(html.matchAll(/data-pop="([^"]*)"/g)).map((m) => m[1])
    .concat([html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')]).join(' | ');
  assert.match(pops, /Apple Music: /, 'each service is listed beside the total (in the ⓘ or drawn under the hero)');
  assert.match(html, /sv-cov-logos/, 'the services are drawn as logos beside the total');
  assert.match(html, /218,000/, 'the combined figure is what the page prints');
  assert.ok(!/catr-os-n/.test(html), 'the old Other-services disclosure is gone');
  // A service with no reading is named (so "N of M services" is checkable) but
  // never given a number: it shows an em dash with "no gain yet", not 0.
  // Live-look fix 2026-11-17: the per-service lines are the ⓘ cards (and the
  // figures' hidden descriptions); the gain card names Pandora with no gain.
  const pandora = /Pandora: (no gain yet[^;|]*)/.exec(pops);
  assert.ok(pandora, 'the service with no reading is named, with no gain yet');
  assert.ok(!/Pandora: [+−-]?0\b/.test(pops), 'no zero is invented');
});

test('discography R2-09: release-row sparks render with dots:false (no circle dots)', async () => {
  const render = await loadView();
  const html = render(fullVm(), ctx);
  // The in-row trend sparks must not emit dot circles (noise at 140px). The
  // sparkline primitive emits <circle ... r="2"> dots only when dots:true.
  assert.ok(!/<circle[^>]*r="2"/.test(html), 'no sparkline dot circles in discography rows');
});

// 2026-09-25 optimize-16 w2a1 (u24): the Releases KPI card and its sub-line
// are retired with the Catalog report (the subtitle states the release count).
test('discography R2-10: sub-line is escaped', async () => {
  const render = await loadView();
  const vm = fullVm();
  vm.summary[1] = { ...vm.summary[1], subline: '<img src=x>' };
  const html = render(vm, ctx);
  assert.ok(!/<img src=x>/.test(html), 'sub-line injection escaped');
});


// ══════════════════════════════════════════════════════════════════════════════
// S7-A3: the Audience sections (Discovery / Demographics / Geo — account-
// scoped, formerly rendered below the releases table on this screen) are
// RETIRED per docs/v5-redesign/S7-AUDIENCE-DECISIONS.md D3. That data now
// lives on the real Audience surface (screens/audience/**, covered by
// tests/audience-screen.test.js) — see renderer/social/screens/music/
// catalog/view.js's own retirement note for the full rationale. The tests
// this file used to hold below this point (discovery stacked bars,
// demographics gender/age bars + platform switcher, the audience-segments
// donut, the geo world map + country/city drill-down, and the
// discographyAudience wiring pins in build-ctx.js/router/index.js) are
// honestly retired — there is no repoint target (the feature is gone, not
// renamed or relocated within this screen). No regression guard is added
// here for "the card never reappears" — that guard already lives in
// tests/music-screen.test.js (view.js's own catalog-page composition test),
// which is the correct location since this file only ever covered the
// releases-table half of that composed page.
// ══════════════════════════════════════════════════════════════════════════════
