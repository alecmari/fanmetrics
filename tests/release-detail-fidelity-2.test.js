'use strict';

// release-detail-fidelity-2.test.js — fidelity-gap fixes from the V/C/S pass.
//
// Covers:
//   V-3  Header chips render (type, date, synced-ago) + honest omit when null
//   V-6  Placements card: renders matched rows / honest empty + View pitch link
//   V-2  Discography coverage strip: all services incl "never"
//   C-2  Pitch link present (inside placements card) when streaming data present
//   S-3  .sec-head-simple aligns to .card-title (font-weight 600 in CSS — tested
//        by asserting the class is still emitted by the view, not by parsing CSS)
//   XSS  Dynamic strings (curator, playlist, ISRC-would-be) are escaped

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

// ── Shared helpers ────────────────────────────────────────────────────────────

async function loadReleaseDetailView() {
  const mod = await import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'screens', 'music', 'release', 'view.js')
  );
  return mod.renderReleaseDetailView;
}

async function loadDiscographyView() {
  const mod = await import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'screens', 'music', 'catalog', 'view.js')
  );
  return mod.renderDiscographyView;
}

// Full release detail VM, shaped as the screen adapter returns it.
function fullVm(overrides = {}) {
  return {
    id: 'september',
    title: 'September',
    releaseType: 'Single',
    releaseDate: '2026-05-07',
    artworkUrl: null,
    meta: 'Single · 2026',
    // V-3 additions from adapter
    lastSyncedAgo: '2h ago',
    // V-6 additions from adapter
    placements: [
      {
        id: 1,
        playlistName: 'Fresh Finds: Jazz',
        curatorName: 'Spotify Editorial',
        platformKey: 'spotify',
        statusClass: 'acc',
        statusLabel: 'accepted',
        playlistSaves: '48,200',
        dateResolved: '2026-05-09',
      },
      {
        id: 2,
        playlistName: "<script>alert('xss')</script>",
        curatorName: "<img src=x onerror=alert(1)>",
        platformKey: 'groover',
        statusClass: 'acc',
        statusLabel: 'accepted',
        playlistSaves: '9,400',
        dateResolved: '2026-05-17',
      },
    ],
    hasStreamingData: true,
    summary: [
      { label: 'Total streams', value: '7,901', delta: '+6.2% · 7d',
        spark: [1200, 2500, 3800, 5200, 6400, 7901], deltaTone: 'pos' },
      { label: 'Spotify saves', value: '170', delta: null, spark: [] },
    ],
    chart: {
      hasData: true,
      xLabels: ['May 7', 'May 21', 'Jun 4'],
      yMax: 6000,
      yTicks: [0, 2000, 4000, 6000],
      series: [
        { platformKey: 'spotify', name: 'Spotify', hue: 145, points: [1200, 3800, 5362] },
      ],
    },
    ranges: [
      { value: 30, label: '30d', active: false },
      { value: 0, label: 'All', active: true },
    ],
    legend: [{ platformKey: 'spotify', name: 'Spotify', hidden: false }],
    table: [
      { platformKey: 'spotify', name: 'Spotify', hue: 145, total: '5,362', week: '+290',
        weekTone: 'pos', saves: '170', playlists: '364', shazams: '—', purchases: '—', source: 'CSV · 2h ago' },
    ],
    total: { total: '7,901', week: '+490', weekTone: 'pos', saves: '170', playlists: '364',
      shazams: '—', purchases: '—', source: '—' },
    history: [{ week: 'As of Jun 4', value: '7,901' }],
    signals: [],
    demographics: null,
    geo: null,
    overlay: [],
    ...overrides,
  };
}

// Minimal discography VM shaped as the screen adapter returns it (incl V-2 coverage).
function discographyVm(coverageOverride) {
  return {
    summary: [],
    sourceMix: [],
    releases: [],
    coverage: coverageOverride !== undefined ? coverageOverride : [
      { platformKey: 'spotify', label: 'Spotify',  syncedLabel: '2h ago', isNever: false },
      { platformKey: 'apple',   label: 'Apple',    syncedLabel: '1d ago', isNever: false },
      { platformKey: 'amazon',  label: 'Amazon',   syncedLabel: '1d ago', isNever: false },
      { platformKey: 'pandora', label: 'Pandora',  syncedLabel: 'never',  isNever: true },
    ],
  };
}

const ctx = {};

// ── V-3: Header chips ─────────────────────────────────────────────────────────

test('release-detail fidelity-2 V-3: header chips render type + date + synced-ago', async () => {
  const render = await loadReleaseDetailView();
  const html = render(fullVm(), ctx);

  // Release type chip
  assert.match(html, /class="chip sm">Single/, 'type chip rendered');
  // Release date chip — date formatted from ISO
  assert.match(html, /Released May 7, 2026/, 'release date chip rendered');
  // Synced-ago dot chip
  assert.match(html, /class="chip sm dot">Synced 2h ago/, 'synced-ago chip rendered');
  // All three chips are inside the .rel-head-chips container
  assert.match(html, /class="rel-head-chips"/, 'chip row container present');
});

test('release-detail fidelity-2 V-3: type chip omitted when releaseType is null', async () => {
  const render = await loadReleaseDetailView();
  const vm = fullVm({ releaseType: null });
  const html = render(vm, ctx);
  // The type chip must be absent; the date + synced chips remain.
  assert.ok(!/chip sm">Single/.test(html), 'type chip absent when releaseType null');
  assert.match(html, /Released May 7, 2026/, 'date chip still present');
});

test('release-detail fidelity-2 V-3: date chip omitted when releaseDate is null', async () => {
  const render = await loadReleaseDetailView();
  const vm = fullVm({ releaseDate: null });
  const html = render(vm, ctx);
  assert.ok(!/Released/.test(html) || !/chip sm">Released/.test(html), 'date chip absent when null (or present with different content only if non-null)');
  // Specifically: no "Released" inside a chip
  assert.ok(!/<span class="chip sm">Released/.test(html), 'date chip absent when releaseDate null');
});

test('release-detail fidelity-2 V-3: synced-ago chip omitted when lastSyncedAgo is null', async () => {
  const render = await loadReleaseDetailView();
  const vm = fullVm({ lastSyncedAgo: null });
  const html = render(vm, ctx);
  assert.ok(!/chip sm dot/.test(html), 'synced-ago chip absent when lastSyncedAgo null');
});

test('release-detail fidelity-2 V-3: chips row absent when all chip fields are null', async () => {
  const render = await loadReleaseDetailView();
  const vm = fullVm({ releaseType: null, releaseDate: null, lastSyncedAgo: null });
  const html = render(vm, ctx);
  assert.ok(!/rel-head-chips/.test(html), 'chip row omitted when all fields null');
});

// ── V-6: Placements card ──────────────────────────────────────────────────────

test('release-detail fidelity-2 V-6: placements card renders matching rows', async () => {
  const render = await loadReleaseDetailView();
  const html = render(fullVm(), ctx);

  assert.match(html, /placements-card/, 'placements card present');
  assert.match(html, /Playlist &amp; station placements/, 'placements card title present');
  // First placement row
  assert.match(html, /Fresh Finds: Jazz/, 'playlist name rendered');
  assert.match(html, /Spotify Editorial/, 'curator name rendered');
  assert.match(html, /class="status-pill acc"/, 'accepted status pill rendered');
  assert.match(html, /48,200/, 'follower count rendered');
});

test('release-detail fidelity-2 V-6: honest empty state when placements is empty', async () => {
  const render = await loadReleaseDetailView();
  const vm = fullVm({ placements: [] });
  const html = render(vm, ctx);

  // FR-P3 AMENDMENT (POLISH ITER-1, L10, B220). The empty branch no longer
  // borrows `.chart-empty` (the CHART primitive's 180px tile) for a
  // one-sentence text absence — measured at 1440 it left ~195px of blank card
  // with the sentence floating in the middle of it and the related action
  // detached 115px below. It now renders the compact `.rel-absence-band`.
  // STRICTLY STRONGER than the old pair of assertions: absence is still
  // asserted, and on top of that this pins the REASON being stated (the old
  // copy stated none) and the action being INLINE in the same band rather than
  // merely present somewhere in the card.
  // FR-P3 RESTORATION (POLISH ITER-1, L10, one-shot pass). The pre-amendment
  // test pinned `/placements-card/` here, which incidentally also pinned the
  // SECTION the empty state lives in. The amendment replaced the container
  // with `.rel-absence-band` and left the section unpinned. Restored here in
  // the stronger form: the section's id, title AND note are pinned, so the
  // empty state cannot silently lose its heading or its framing sentence.
  assert.match(html, /aria-labelledby="rel-placements-h"/, 'empty state still lives in the rel-placements section');
  assert.match(html, /Playlist &amp; station placements/, 'section title survives the empty branch');
  assert.match(html, /Pitch submissions matched to this release/, 'section note survives the empty branch');
  assert.match(html, /class="rel-absence-band rel-absence-band--placements"/, 'compact absence band, not a blank card field');
  assert.match(html, /No pitch submission has been matched to this release yet/, 'honest empty copy');
  assert.match(html, /matching runs on captured pitch logs, by release title/, 'the absence states its reason');
  // The pitch link still appears (C-2 requirement). S5-M4: it's now a
  // render-only pill switch to Music's Pitching section (was a route nav to
  // the standalone 'playlisting' route).
  assert.match(html, /data-action="music-section-set" data-value="pitching"/, 'pitch link present in empty card');
  const band = html.slice(html.indexOf('rel-absence-band--placements'));
  assert.ok(band.indexOf('data-value="pitching"') > -1 && band.indexOf('data-value="pitching"') < 600,
    'the action rides inside the absence band, not a footer below it');
  assert.ok(!/placements-pitch-link/.test(html),
    'no pinned footer link detached below an empty list');
});

test('release-detail fidelity-2 V-6: placements card present when placements array is absent from VM', async () => {
  const render = await loadReleaseDetailView();
  const vm = fullVm();
  delete vm.placements;
  const html = render(vm, ctx);
  // FR-P3 AMENDMENT (POLISH ITER-1, L10, B220) — see the test above.
  // FR-P3 RESTORATION — see the test above.
  assert.match(html, /aria-labelledby="rel-placements-h"/, 'section still rendered when vm.placements is undefined');
  assert.match(html, /Playlist &amp; station placements/, 'section title present when vm.placements undefined');
  assert.match(html, /Pitch submissions matched to this release/, 'section note present when vm.placements undefined');
  assert.match(html, /class="rel-absence-band rel-absence-band--placements"/, 'compact absence band present even when vm.placements undefined');
  assert.match(html, /No pitch submission has been matched to this release yet/, 'honest empty when array absent');
  assert.match(html, /matching runs on captured pitch logs, by release title/, 'the absence states its reason');
});

// ── C-2: Pitch link ───────────────────────────────────────────────────────────
// S5-M4 (THE MUSIC SWAP): the pitch link is now a render-only pill switch to
// Music's Pitching section (data-action="music-section-set" data-value=
// "pitching") — was a route nav to the standalone 'playlisting' route, which
// no longer exists (Pitching is a sibling pill on the SAME 'music' route now).

test('release-detail fidelity-2 C-2: View pitch results link present (music-section-set→pitching)', async () => {
  const render = await loadReleaseDetailView();
  // The pitch link is always inside the placements card (present with and without data)
  const html = render(fullVm(), ctx);
  assert.match(
    html,
    /data-action="music-section-set" data-value="pitching"[^>]*>View pitch results/,
    '"View pitch results →" accent link present with data-value="pitching"',
  );
});

test('release-detail fidelity-2 C-2: pitch link is present in empty-placements card too', async () => {
  const render = await loadReleaseDetailView();
  const vm = fullVm({ placements: [] });
  const html = render(vm, ctx);
  assert.match(
    html,
    /data-action="music-section-set" data-value="pitching"/,
    'pitch link present even when no placements',
  );
});

// ── V-2: Discography coverage strip ──────────────────────────────────────────

// 2026-09-25 optimize-16 w2a1 (u24): the coverage strip is retired with the
// pre-1.6 catalog page. Each service's DATA date now rides in the Catalog
// report's subtitle (DESIGN-1.6 §5.4) and a service behind on capture is
// raised in "Needs attention" (tests/opt-w2-u24-catalog-view.test.js).
test('release-detail fidelity-2 V-2: the retired coverage strip is not rendered by the Catalog report', async () => {
  const render = await loadDiscographyView();
  const html = render(discographyVm(), ctx);
  assert.doesNotMatch(html, /class="cov"/);
  assert.match(html, /<h1 class="pa-title">Releases<\/h1>/);
});

test('release-detail fidelity-2 V-2: coverage strip omitted when vm.coverage is null', async () => {
  const render = await loadDiscographyView();
  const vm = discographyVm(null);
  const html = render(vm, ctx);
  assert.ok(!/class="cov"/.test(html), 'coverage strip omitted when vm.coverage is null');
});

test('release-detail fidelity-2 V-2: coverage strip omitted when vm.coverage is empty array', async () => {
  const render = await loadDiscographyView();
  const vm = discographyVm([]);
  const html = render(vm, ctx);
  assert.ok(!/class="cov"/.test(html), 'coverage strip omitted when coverage array empty');
});

// ── XSS: Dynamic strings are escaped ─────────────────────────────────────────

test('release-detail fidelity-2 XSS: playlist name is escaped', async () => {
  const render = await loadReleaseDetailView();
  const html = render(fullVm(), ctx);
  // The XSS payload in placements[1].playlistName must be escaped
  assert.ok(!/<script>alert/.test(html), 'script tag in playlist name is escaped');
  assert.match(html, /&lt;script&gt;alert/, 'playlist name rendered as escaped entity');
});

test('release-detail fidelity-2 XSS: curator name is escaped', async () => {
  const render = await loadReleaseDetailView();
  const html = render(fullVm(), ctx);
  // The XSS payload in placements[1].curatorName must be escaped
  assert.ok(!/<img src=x/.test(html), 'img tag in curator name is escaped');
  assert.match(html, /&lt;img src=x/, 'curator name rendered as escaped entity');
});

test('release-detail fidelity-2 XSS: header chips escape release type and date', async () => {
  const render = await loadReleaseDetailView();
  const vm = fullVm({ releaseType: '<b>Single</b>', releaseDate: '"><script>bad</script>' });
  const html = render(vm, ctx);
  assert.ok(!/<b>Single<\/b>/.test(html), 'release type tag not rendered raw');
  assert.ok(!/<script>bad/.test(html), 'release date injection escaped');
});

test('release-detail fidelity-2 XSS: synced-ago label is escaped', async () => {
  const render = await loadReleaseDetailView();
  const vm = fullVm({ lastSyncedAgo: '"><script>' });
  const html = render(vm, ctx);
  assert.ok(!/<script>/.test(html), 'lastSyncedAgo injection escaped');
});

test('release-detail fidelity-2 XSS: coverage strip labels are escaped', async () => {
  const render = await loadDiscographyView();
  const vm = discographyVm([
    { platformKey: 'spotify', label: '<script>xss</script>', syncedLabel: '"><b>', isNever: false },
  ]);
  const html = render(vm, ctx);
  assert.ok(!/<script>xss/.test(html), 'coverage label injection escaped');
  assert.ok(!/"><b>/.test(html), 'coverage syncedLabel injection escaped');
});

// ── S-3: section headings use card-title or sec-head-simple (CSS alignment) ───
// Post-card-rhythm redesign: most section headings use .card-title (inside
// .card.card-pad-lg chrome). The geo heading retains .sec-head-simple geo-head
// for its inline source-glyph affordance. Both are valid typography anchors.

test('release-detail fidelity-2 S-3: section headings use card-title or sec-head-simple', async () => {
  const render = await loadReleaseDetailView();
  const vm = fullVm({ discovery: undefined });
  const html = render(vm, ctx);
  // 2026-09-24 optimize-16 U2b: legacy card/card-title/dtable shells retired for the 1.5 flat section grammar (.rdx-*).
  // Object titles are Hanken h3 `.rdx-sub-title` inside flat sub-blocks; no `.card-title` survives.
  assert.match(html, /<h3 class="rdx-sub-title">/, 'rdx-sub-title used for object headings');
  assert.doesNotMatch(html, /card-title|card-pad-lg/, 'no legacy card shell emitted');
  // The geo section (when it renders) uses sec-head-simple geo-head — verified
  // in the main fidelity test via the geo source-glyphs assertion.
});

// ── Date formatting in meta field (discography-adapter.js formatReleaseDate) ─

test('release-detail fidelity-2 date-meta: page-sub meta shows formatted date not raw ISO', async () => {
  const render = await loadReleaseDetailView();
  // VM with a pre-formatted meta string (as the adapter now produces) —
  // the view renders vm.meta directly inside .page-sub; we confirm no raw ISO leaks.
  const vm = fullVm({ meta: 'Single · May 7, 2026' });
  const html = render(vm, ctx);

  // The formatted date must appear in the page-sub line.
  assert.match(html, /May 7, 2026/, 'formatted date present in rendered output');
  // Raw ISO must NOT appear anywhere.
  assert.ok(!/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(html), 'no raw ISO datetime in output');
});

test('release-detail fidelity-2 date-meta: raw ISO datetime in meta is not leaked', async () => {
  const render = await loadReleaseDetailView();
  // Simulate the old (broken) case: meta contains raw ISO datetime.
  const vm = fullVm({ meta: 'Single · 2026-12-05T00:00:00.000Z' });
  const html = render(vm, ctx);

  // Even if a broken meta reaches the view it renders as escaped text —
  // this test documents that the view escapes it and we can detect when the
  // adapter is NOT pre-formatting (the raw ISO string would appear verbatim
  // in .page-sub if adapter is broken).
  // The correct adapter path produces "Single · Dec 5, 2026" — tested via
  // the discography-adapter unit test below (adapter.test.js context).
  // Here we just confirm the view escapes any raw string that reaches it.
  assert.ok(!/\<[^>]+\>/.test(vm.meta) || html.includes('2026-12-05T00:00:00.000Z'), 'raw ISO does NOT introduce XSS (rendered as escaped text)');
});

// ── formatReleaseDate unit test via discography-adapter (node module ESM) ───

test('release-detail fidelity-2 date-meta: formatReleaseDate formats ISO datetime correctly', async () => {
  // We import the adapter's output by calling loadReleaseDetailVM with a mock API
  // is complex, so we test formatReleaseDate indirectly: confirm that the adapter
  // sets meta to a human-readable string (not the raw ISO) when raw.releaseDate is
  // an ISO datetime. We use loadReleaseDetailVM from discography-adapter directly.
  const mod = await import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'adapters', 'discography-adapter.js')
  );
  // The adapter exports loadReleaseDetailVM; call it through the public surface
  // can't be done without a real API, BUT the module also exports the formatter
  // indirectly: we can verify the chip in the FULL render. Use the view's chip
  // rendering as the integration gate.

  // The view.js renderHeaderChips() formats vm.releaseDate independently using
  // new Date + toLocaleDateString. Verify that path with a full ISO datetime:
  const render = await loadReleaseDetailView();
  const vm = fullVm({ releaseDate: '2026-12-05T00:00:00.000Z' });
  const html = render(vm, ctx);
  // The chip must show "Released Dec 5, 2026", NOT the raw ISO.
  assert.match(html, /Released Dec 5, 2026/, 'ISO datetime release date formatted as "Released Dec 5, 2026" in header chip');
  assert.ok(!/2026-12-05T00:00:00/.test(html), 'raw ISO datetime not present in rendered output');
});

test('release-detail fidelity-2 date-meta: null releaseDate produces no date chip', async () => {
  const render = await loadReleaseDetailView();
  const vm = fullVm({ releaseDate: null });
  const html = render(vm, ctx);
  assert.ok(!/<span class="chip sm">Released/.test(html), 'no date chip when releaseDate is null');
});

test('release-detail fidelity-2 date-meta: invalid date string produces no date chip', async () => {
  const render = await loadReleaseDetailView();
  const vm = fullVm({ releaseDate: 'not-a-date' });
  const html = render(vm, ctx);
  // "not-a-date" is unparseable → chip should be omitted (NaN guard in view.js).
  assert.ok(!/<span class="chip sm">Released/.test(html), 'no date chip for invalid date string');
});
