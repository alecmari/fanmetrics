// tests/l06-catalog-redraw.test.js — POLISH ITERATION 1, lane L06.
//
// The Music CATALOG redraw (FR-P10). Each test names the finding it pins and
// the DESIGN-STANDARD section that finding cited. These are ADDITIONS: no
// existing assertion is relaxed here (two were amended in place, at greater
// strength, in tests/discography-fidelity.test.js and tests/music-screen.test.js
// — see the comments there).
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

async function loadCatalogView() {
  const mod = await import('file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'screens', 'music', 'catalog', 'view.js'));
  return mod.renderDiscographyView;
}
async function loadRail() {
  const mod = await import('file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'screens', 'music', 'rail.js'));
  return mod.renderMusicRail;
}
async function loadClock() {
  return import('file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'adapters', '_shared', 'dataset-clock.js'));
}
async function loadCards() {
  const mod = await import('file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'screens', 'music', 'catalog-cards.js'));
  return mod.renderCatalogCards;
}

const ctx = { discographySort: 'streams', artistName: 'Elias Thorne III' };

function vm(overrides = {}) {
  return {
    summary: [
      { label: 'Catalog streams', value: '275,927', delta: '+5,594 this week (+2.1%)', deltaTone: 'pos', spark: [255, 259, 262, 266, 270, 276], releaseId: null },
      { label: 'Releases', value: '6', delta: null, deltaTone: null, spark: [], releaseId: null, subline: 'songs — album tracks counted individually · 5 catalog entries' },
      { label: 'Top release', value: 'EP · 106,698', delta: null, deltaTone: null, spark: [1, 2], releaseId: 'ep' },
      { label: 'Fastest this week', value: 'EP · +1,271', delta: null, deltaTone: null, spark: [1, 2], releaseId: 'ep' },
    ],
    sourceMix: [{ platformKey: 'spotify', name: 'Spotify', total: 200000, pct: 100 }],
    releases: [],
    ...overrides,
  };
}

// ── 2026-09-25 optimize-16 w2a1 (u24) ──────────────────────────────────────
// The hero, the KPI row (B208/B209/B210) and its Top/Fastest collapse are
// retired with the Catalog report (DESIGN-1.6 §5.4). What those pins
// protected carries over: one display anchor per screen (now the sans 26/650
// report title, zero Fraunces on Catalog), the catalog figure stated once (the
// whole-catalog Spotify line), and Import CSV kept in the ghost register.
test('L06/B211: the Catalog report has ONE display anchor and no KPI row', async () => {
  const render = await loadCatalogView();
  const html = render(vm(), ctx);
  assert.equal((html.match(/<h1 /g) || []).length, 1, 'one title per screen');
  assert.match(html, /<h1 class="pa-title">/, 'the report title is the anchor');
  assert.ok(!/scard|cat-hero/.test(html), 'the hero and KPI row are retired');
  assert.ok(!/275,927/.test(html), 'the cross-service catalog total is not printed on the report');
});

test('L06/B211: Import CSV keeps its action; 1.9 Plan D Releases Task 4 makes it the one primary (writer only)', async () => {
  const render = await loadCatalogView();
  const html = render(vm({ releases: [{ id: 'ep', title: 'EP', meta: 'EP · 2025' }] }), ctx);
  assert.match(html, /class="btn sm primary catr-import" data-action="open-import"/, 'the one primary, same action');
  assert.equal((html.match(/class="btn[^"]*\bprimary\b/g) || []).length, 1, 'the only primary on the page');
});

// ── B205 (§10 in-flight is not terminal) ────────────────────────────────────
const railVm = (rowOverrides = {}) => ({
  rows: [{
    id: 'r1', title: 'The Daydreamer', meta: 'Album · 2025-02', total: 127089, weekAbs: 3402, band: 'surge',
    spark: [1, 2, 3], artworkUrl: 'https://cdn.example/cover.jpg', isGroup: false, ...rowOverrides,
  }],
  empty: [],
  counts: { releases: 1, live: 1, empty: 0 },
  maxTotal: 127089,
  lifetime: { total: 127089, delta: 3402, deltaKnown: 1, deltaOf: 1 },
  platforms: [],
});

test('L06/B205: a cover still in flight renders a neutral tile with NO text — "no art" stays terminal', async () => {
  const renderRail = await loadRail();
  // Nothing in the cache yet: the proxy fetch has not resolved (first paint).
  const pending = renderRail(railVm(), { mediaCache: {} });
  assert.match(pending, /class="mrl-art mrl-art--loading"/, 'in-flight tile');
  assert.ok(!/no art/.test(pending), 'the terminal never-stored string is NOT painted over a loading cover');
  assert.ok(!/mrl-art--none|mrl-art--failed/.test(pending), 'an in-flight cover is not typed as terminal');

  // Explicit 'pending' behaves the same.
  const pending2 = renderRail(railVm(), { mediaCache: { 'https://cdn.example/cover.jpg': 'pending' } });
  assert.ok(!/no art/.test(pending2), 'explicit pending is still not terminal');

  // TERMINAL failure: the fetch ran and failed. It is named, and it is NOT
  // worded as loading (FR-P2: 'error' is terminal).
  const failed = renderRail(railVm(), { mediaCache: { 'https://cdn.example/cover.jpg': 'error' } });
  assert.match(failed, /class="mrl-art mrl-art--failed"/, 'terminal failure has its own state');
  assert.match(failed, /proxy could not fetch it/, 'and its own reason');
  assert.ok(!/mrl-art--loading/.test(failed), 'a failed fetch never renders as in-flight');

  // Never stored: no artworkUrl on record at all.
  const never = renderRail(railVm({ artworkUrl: null }), { mediaCache: {} });
  // design-17 U2: the same two-letter monogram the cover grid draws, reason on hover.
  assert.match(never, /class="mrl-art mrl-art--none"[^>]*title="No cover image is stored[^"]*"[^>]*>TH</, 'never-stored wears the grid monogram');

  // Resolved.
  const ok = renderRail(railVm(), { mediaCache: { 'https://cdn.example/cover.jpg': 'data:image/png;base64,AAA' } });
  assert.match(ok, /<img class="mrl-art"/, 'a resolved cover is the image');
});

// ── 2026-09-25 optimize-16 w2a1 (u24): the rail's value bar, its order note
// and momentum ranking are retired (DESIGN-1.6 §5.4 "Rail"): the figure IS the
// ranking. The pins keep one row grammar (every release a clickable two-line
// row, figure or not), the marks named in the body face, and no trace in the
// accent.
const { streams } = require('./_numbers17-streams.cjs');
const railFacts = () => ({ releases: [{ id: 'r1', ...streams({ spotify: { lifetime: 100847, gain: 1048, span: 7 } }, { coverageOf: 1 }) }, { id: 'r2' }] });
const railNew = () => ({
  all: [
    { id: 'r1', title: 'The Daydreamer', line2: 'Album · 5 tracks · 2025', week: { n: 1048, partial: null, day: '2026-09-20' },
      allTime: 100847, upcoming: null, reason: null, isGroup: true, releaseDay: '2025-02-28', artworkUrl: null },
    { id: 'r2', title: 'Blue Skies', line2: 'Release · 2026', week: null, allTime: null,
      upcoming: { days: 49, day: '2026-11-13' }, reason: 'upcoming', isGroup: false, releaseDay: '2026-11-13', artworkUrl: null },
  ],
  endDay: '2026-09-20', counts: { releases: 2, live: 1, empty: 1 },
});

test('L06/B214: every release is a two-line clickable row — one without a figure sits under the divider', async () => {
  const renderRail = await loadRail();
  const html = renderRail(railNew(), { mediaCache: {}, discography: railFacts() });
  const rows = html.match(/<button type="button" class="mrl-row[\s\S]*?<\/button>/g) || [];
  assert.equal(rows.length, 2, 'both rows rendered');
  for (const row of rows) {
    assert.match(row, /data-action="open-release"/, 'every row opens its release');
    assert.match(row, /class="mrl-l1"/);
    assert.match(row, /class="mrl-l2"/);
  }
  assert.ok(html.indexOf('class="mrl-div"') > html.indexOf('data-id="r1"') && html.indexOf('class="mrl-div"') < html.indexOf('data-id="r2"'), 'the divider separates rows with and without a figure');
  // 2026-09-25 optimize-16 w2a1 (u24 fix round): the spec's "— none on Sep 20".
  // numbers-17: the divider says what it is, with no Spotify date.
  assert.match(html, /— <\/span>no gain to show yet/);
  assert.match(html, /class="mrl-pill">in 49 days</, 'the upcoming pill');
  assert.match(html, /<span class="mrl-fig n"[^>]*>\+1,048<\/span>/);
});

test('L06/B214+B216: the rail names its columns once, in the body face', async () => {
  const renderRail = await loadRail();
  const html = renderRail(railNew(), { mediaCache: {} });
  // design-17 U2: a real segmented control (the sort), not plain text; no Captured stamp.
  // 1.9 Task 8a: the K2 kit tablist (was `.segmented` role="group" of `.seg` buttons).
  // 1.9 Plan D Task 7: one K2 control (Gained | Total | Newest | A–Z); the rail holds no <select>.
  assert.match(html, /<div class="kit-seg kit-seg--sm" role="tablist"[^>]*><span class="kit-seg-pill" aria-hidden="true"><\/span><button [^>]*role="tab"[^>]*data-action="discography-set-sort" data-value="week"[^>]*><span class="kit-seg-label">Gained<\/span><\/button><button [^>]*role="tab"[^>]*data-action="discography-set-sort" data-value="total"[^>]*><span class="kit-seg-label">Total<\/span><\/button><button [^>]*data-value="newest"[^>]*><span class="kit-seg-label">Newest<\/span><\/button><button [^>]*data-value="az"[^>]*><span class="kit-seg-label">A–Z<\/span><\/button><\/div>/);
  assert.ok(!/<select/.test(html));
  assert.ok(!/class="mrl-cap"|Captured/.test(html), 'the rail prints no caption and no Captured stamp');
  assert.ok(!/mrl-ordernote|mrl-vbar/.test(html), 'the bar and its note are retired');
});

test('L06/B234: the rail draws no trace, and nothing in the accent', async () => {
  const renderRail = await loadRail();
  const html = renderRail(railNew(), { mediaCache: {} });
  assert.ok(!/<polyline|<path d="M[\d.]+ [\d.]+ L/.test(html), 'no per-row trace is drawn');
  assert.ok(!/stroke="var\(--chart-1\)"/.test(html), 'nothing in --chart-1 (the accent)');
  assert.ok(!/var\(--mus-trend,/.test(html), 'no nested var() fallback');
});

// ── B232 (§10 typed absence / §7 one grammar) ──────────────────────────────
test('L06/B232: a future-dated, never-captured release is typed on the card exactly as in the rail', async () => {
  const renderCards = await loadCards();
  // The classifier reads the DATASET clock (never the wall clock), exactly as
  // adapters/music-adapter.js's rail rows do. Seed it, then restore.
  const clock = await loadClock();
  clock.setDatasetDate('2026-08-18');
  const html = renderCards([{
    id: 'blue', title: 'Blue Skies', releaseType: 'Single', releaseDate: '2099-11-13', meta: 'Single · 2099',
    total: '0', totalNum: 0, week: '—', weekTone: null, weekAbs: null, spark: [0, 0, 0],
    sources: ['spotify'], latestSources: {}, platformShares: [{ platformKey: 'spotify', name: 'Spotify', total: 0, totalFormatted: '0', pct: 0, provenance: null, capturedAt: null }],
    artworkUrl: null,
  }], 'streams', {}, [], {});
  assert.match(html, /class="mc-card-total mc-card-total--absent">— unreleased — 11\/13</, 'the rail\'s own typed reason');
  assert.ok(!/mc-card-total">0</.test(html), 'no fabricated measured-zero');
  assert.ok(!/mc-split-seg/.test(html), 'no share sliver drawn from a share nobody captured');
  assert.match(html, /aria-label="Blue Skies, Single · 2099, unreleased — 11\/13"/, 'the accessible name states the same fact');
  clock.resetDatasetClock();
});

test('L06/B232: a MEASURED release is untouched — figure, delta and real share segments all still render', async () => {
  const renderCards = await loadCards();
  const html = renderCards([{
    id: 'ep', title: 'Midnight EP', releaseType: 'EP', releaseDate: '2025-09-01', meta: 'EP · 2025',
    total: '106,698', totalNum: 106698, week: '+1.3%', weekTone: 'pos', weekAbs: 1271, spark: [1, 2, 3],
    sources: ['spotify'], latestSources: { spotify: 'api' },
    platformShares: [{ platformKey: 'spotify', name: 'Spotify', total: 106698, totalFormatted: '106,698', pct: 100, provenance: 'api', capturedAt: null }],
    artworkUrl: null,
  }], 'streams', {}, [], {});
  assert.match(html, /class="mc-card-total">106,698</, 'the real figure still renders');
  assert.match(html, /mc-split-seg/, 'real shares still render');
  assert.ok(!/mc-card-total--absent/.test(html), 'a measured release is never typed as absent');
});

// ── B204 (§9 cover-art-forward release headers / FR-P4 mockup floor,
//    §10 typed absence + §7 one grammar per surface) ─────────────────────────
// The RELEASE DOSSIER header's cover plate. Measured before (rig/vl06.js at
// 1440/1920/2000): `dossierCover:false` — no plate at all, while the mockup
// draws a 113×113 cover in that exact slot. The cause was one missing argument
// (`resolveArtworkUrl(vm.artworkUrl)` with no media cache never resolves an
// http(s) cover) compounded by the dossier VM carrying no artwork for an
// album/EP parent, which the RAIL VM already resolves (A195).
async function loadReleasePanels() {
  const mod = await import('file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'screens', 'music', 'release-detail.js'));
  return mod.renderReleaseDetailPanels;
}

function relVm(overrides = {}) {
  return {
    id: 'r1',
    title: 'Midnight Drive',
    releaseType: 'single',
    releaseDate: '2026-01-05',
    total: { total: '12,300', week: '+540', weekTone: 'pos' },
    sparkChart: { hasData: false, dates: [], series: [] },
    table: [],
    ...overrides,
  };
}

test('L06/B204: the dossier header renders the cover through the media cache', async () => {
  const render = await loadReleasePanels();
  const url = 'https://cdn.example/cover.jpg';
  const html = render(relVm({ artworkUrl: url }), { mediaCache: { [url]: 'data:image/jpeg;base64,AAAA' } });
  // 2026-09-25 optimize-16: U23 adds an optional data-vt-detail morph hook to this element.
  assert.match(html, /<img class="mrd-art"(?: data-vt-detail="[^"]*")? src="data:image\/jpeg;base64,AAAA"/, 'the warmed cover paints in the header');
});

test('L06/B204: an album parent inherits the rail row\'s resolved cover — one release, one typing', async () => {
  const render = await loadReleasePanels();
  const url = 'https://cdn.example/member.jpg';
  // The dossier VM for a group carries NO artworkUrl (adapters/discography-
  // adapter.js); the rail row for the same id does (A195 member inheritance).
  const html = render(
    relVm({ id: 'grp', artworkUrl: null, isGroup: true, memberCount: 5, typeLabel: 'Album' }),
    { mediaCache: { [url]: 'data:image/png;base64,BBBB' }, musicRail: { rows: [{ id: 'grp', artworkUrl: url }], empty: [] } },
  );
  // 2026-09-25 optimize-16: U23 adds an optional data-vt-detail morph hook to this element.
  assert.match(html, /<img class="mrd-art"(?: data-vt-detail="[^"]*")? src="data:image\/png;base64,BBBB"/, 'the header agrees with the rail');
  assert.ok(!/mrd-art--none/.test(html), 'a release the rail shows art for is never typed "no art" here');
});

test('L06/B204: the header cover carries the SAME three honest states as the rail', async () => {
  const render = await loadReleasePanels();
  const url = 'https://cdn.example/cover.jpg';
  // in flight (cache miss / pending) → neutral plate, NO text
  const loading = render(relVm({ artworkUrl: url }), { mediaCache: {} });
  // 2026-09-25 optimize-16: U23 adds an optional data-vt-detail morph hook to this element.
  assert.match(loading, /class="mrd-art mrd-art--loading"(?: data-vt-detail="[^"]*")? aria-busy="true"/, 'in-flight is a silent plate');
  assert.ok(!/mrd-art--loading[^>]*>no art/.test(loading), 'an in-flight cover never asserts the terminal string');
  // terminal proxy failure → typed, and worded as NOT never-stored
  const failed = render(relVm({ artworkUrl: url }), { mediaCache: { [url]: 'error' } });
  assert.match(failed, /class="mrd-art mrd-art--failed"[^>]*title="A cover image is on record[^"]*not the same as no cover having been stored\."[^>]*>no art</, 'terminal failure states its own reason');
  // never stored → the terminal never-stored plate
  const none = render(relVm({ artworkUrl: null }), { mediaCache: {} });
  assert.match(none, /class="mrd-art mrd-art--none"(?: data-vt-detail="[^"]*")? title="No cover image is stored for this release\.">no art</, 'never-stored is typed with its reason');
});
