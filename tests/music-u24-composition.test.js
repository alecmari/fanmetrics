'use strict';

// tests/music-u24-composition.test.js — UNIT U2.4, "Music composition
// convergence" (audit F-11 + the Compact and Release residue findings, owner
// gate G4).
//
// Five groups, one per acceptance clause:
//   (1) COMPACT — the compact view mode emits the chassis + rail and the
//       workbench's own dense listing, never the retired legacy Discography
//       Releases composition.
//   (2) G4 SINGLE SCOPE — with BOTH pitching VMs populated exactly one scope
//       surface renders; the switch renders both segments with honest aria
//       state; flipping it through the REAL handler swaps the surfaces; the
//       retired A203 scope separator is gone.
//   (3) THREE-PANE INVARIANT — every settled, non-placeholder render emits
//       `.mus-page--3` and an `<aside class="mus-right">`, and the data-absent
//       cases fill it with a typed absence block carrying a real statement.
//       U2.1's placeholder suppression still stands.
//   (4) RELEASE — each duplicated block retired from the composed pane appears
//       exactly ONCE in the composed output.
//   (5) THE MALFORMED-VM GUARD — a half-shaped playlisting VM renders the typed
//       absence state instead of throwing the whole route down.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

// 2026-09-27 optimize-16 held-writes: Releases now defaults to Grid
// (music-u24-composition — the Report/Table view-mode toggle picks the
// dense listing, decision music-u24-composition), so group (1)'s dense-
// listing assertions need the remembered List choice pinned the same way
// tests/discography-fidelity.test.js does.
if (typeof globalThis.localStorage === 'undefined') {
  const _ls = new Map([['sa_catalog_releases_view', 'list']]);
  globalThis.localStorage = { getItem: (k) => (_ls.has(k) ? _ls.get(k) : null), setItem: (k, v) => _ls.set(k, String(v)), removeItem: (k) => _ls.delete(k) };
}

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
async function loadPitchAdapter() {
  return import(rendererUrl('adapters/music-pitch-adapter.js'));
}

// ── fixtures ────────────────────────────────────────────────────────────────

function discographyVm(overrides = {}) {
  return {
    summary: [
      { label: 'Catalog streams', value: '275,927', delta: '+5,594 this week (+2.1%)', deltaTone: 'pos', spark: [255, 259, 262, 266], releaseId: null },
    ],
    sourceMix: [{ platformKey: 'spotify', name: 'Spotify', hue: 145, total: 200000, pct: 100 }],
    releases: [
      {
        id: 'rel-1', title: 'Midnight Run', releaseType: 'EP', releaseDate: '2025-09-01',
        meta: 'EP · 2025', total: '106,698', totalNum: 106698, week: '+1.3%', weekTone: 'pos',
        weekAbsFormatted: '+1,402', sources: ['spotify'], latestSources: { spotify: 'api' },
        spark: [100, 102, 104, 106], artworkUrl: null,
      },
      {
        id: 'grp-1', title: 'Nightfall', isGroup: true, typeLabel: 'Album', meta: 'Album · 2 songs',
        total: '20,000', totalNum: 20000, week: '—', weekTone: null, sources: ['spotify'],
        latestSources: { spotify: 'api' }, spark: [10, 12], artworkUrl: null,
        members: [{ id: 'm1', title: 'Dusk', meta: 'Song', total: '12,000', totalNum: 12000, week: '+5%', weekTone: 'pos', sources: ['spotify'], spark: [1, 2], artworkUrl: null }],
      },
    ],
    coverage: null,
    streamingFreshness: null,
    ...overrides,
  };
}

function releaseDetailVm(overrides = {}) {
  return {
    id: 'rel-1',
    title: 'Midnight Run',
    releaseType: 'EP',
    releaseDate: '2025-09-01',
    isrc: 'USABC2600123',
    lastSyncedAgo: '4h ago',
    artworkUrl: null,
    meta: 'EP · 2025',
    summary: [],
    chart: { xLabels: [], dates: [], series: [], hasData: false },
    table: [{ platformKey: 'spotify', name: 'Spotify', total: '12,400', source: 'api' }],
    total: { total: '12,400', week: '+1,200', weekTone: 'pos' },
    columns: {},
    history: [],
    demographics: null,
    geo: null,
    signals: [],
    placements: [],
    warRoomEligible: false,
    ...overrides,
  };
}

function groupReleaseDetailVm() {
  return releaseDetailVm({
    id: 'grp-1',
    title: 'Nightfall',
    isGroup: true,
    typeLabel: 'Album',
    memberCount: 2,
    members: [
      { id: 'm1', title: 'Dusk', total: '12,000', week: '+500', weekPct: '+4.3%', weekTone: 'pos' },
      { id: 'm2', title: 'Dawn', total: '8,000', week: '—', weekPct: null, weekTone: null },
    ],
  });
}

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

function playlistingVm(overrides = {}) {
  return {
    summary: [{ label: 'Total pitched', value: '1', sub: null }],
    funnel: { submitted: 1, responded: 1, accepted: 1, pending: 0 },
    filters: { statuses: ['accepted'], platforms: ['submithub'] },
    submissions: [submissionRow()],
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
    releaseDetailError: null,
    musicEntryPending: false,
    routeLoading: false,
    playlisting: null,
    musicPitch: null,
    musicPitchScope: null,
    musicPitchUi: { lane: 'all', page: 0, sel: 0 },
    musicRail: null,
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

// A pitching ctx with BOTH halves genuinely populated: the catalog-wide Pitch
// Desk VM, and the release-scoped VM built by the REAL adapter from it.
async function pitchingCtx(extra = {}) {
  const { buildMusicPitchVM, pickPitchRelease } = await loadPitchAdapter();
  const ctx = baseCtx({
    musicSection: 'pitching',
    playlisting: playlistingVm(),
    currentReleaseId: 'rel-1',
    releaseDetailPage: releaseDetailVm(),
    ...extra,
  });
  ctx.musicPitch = buildMusicPitchVM(ctx.playlisting, pickPitchRelease(ctx), ctx.musicPitchUi);
  return ctx;
}

// The chassis frame every settled render must carry (U2.1's invariant, which
// U2.4 must not regress while it changes what the panes hold).
function assertChassis(html, label) {
  assert.match(html, /class="page mus-chassis" data-panes="1"/, `${label}: the pane-scroll chassis`);
  assert.match(html, /<aside class="mus-rail"/, `${label}: the catalog rail`);
}

// ═══ (1) COMPACT — the workbench's own dense listing ════════════════════════

test('U2.4 (1) compact mode emits the chassis + rail and the workbench dense listing — never the retired legacy Discography composition', async () => {
  const render = await loadView();
  const html = render(null, baseCtx({ musicSection: 'catalog', catalogViewMode: 'compact' }));

  assertChassis(html, 'compact');
  // 1.9 Plan D Task 7: the dense listing is the sortable kit table.
  assert.match(html, /<div class="kit-table" id="catr-list"/, 'the dense listing mounted');
  assert.match(html, /<tr class="kit-table__row" data-row="rel-1"/, 'with real release rows');
  assert.match(html, /Midnight Run/);

  // The RETIRED legacy selectors, each named explicitly.
  for (const [re, what] of [
    [/data-recompose="catalog-releases"/, 'the legacy Releases section marker'],
    [/id="cat-releases-h"/, 'its section heading id'],
    [/class="disc-head"/, 'its table header grid'],
    [/class="disc-row/, 'its table rows'],
    [/class="disc-group-bar"/, 'its select-mode group bar'],
  ]) {
    assert.doesNotMatch(html, re, `${what} must not render in compact mode`);
  }
});

test('U2.4 (1) compact mode carries ONE toolbar — the view toggle and a single sort control, never two', async () => {
  const render = await loadView();
  const html = render(null, baseCtx({ musicSection: 'catalog', catalogViewMode: 'compact' }));
  assert.strictEqual((html.match(/data-action="catalog-view-mode-set"/g) || []).length, 2,
    'exactly one segmented toggle (two segments)');
  // 2026-09-25 optimize-16 w2a1 (u24): the Report (formerly "cards") has no
  // sort of its own — it is ranked by this week's figure (DESIGN-1.6 §5.4) —
  // so "the same count as cards" became 1 vs 0. The invariant this test
  // exists for is unchanged: the Table carries exactly ONE sort select, never
  // the legacy table's second one.
  // 1.9 Plan D Task 7: List sorts by its table headers (one sort state,
  // discography-set-sort); the select shows in Grid only. Still one control:
  // no sort select beside the headers.
  assert.strictEqual((html.match(/<select[^>]*data-action="discography-set-sort"/g) || []).length, 0,
    'List carries no sort select beside its sortable headers');
  assert.match(html, /<button type="button" class="kit-table__sort" data-action="discography-set-sort" data-sort-key="week">/,
    'the headers carry the one sort');
  const report = render(null, baseCtx({ musicSection: 'catalog', catalogViewMode: 'cards' }));
  assert.ok((report.match(/<select[^>]*data-action="discography-set-sort"/g) || []).length <= 1,
    'the Report never adds a second sort select either');
});

test('U2.4 (1) every datum and control the retired legacy table carried still renders in the dense listing', async () => {
  const render = await loadView();
  const html = render(null, baseCtx({ musicSection: 'catalog', catalogViewMode: 'compact' }));
  assert.match(html, /data-action="open-release"[^>]*data-release-id="rel-1"/, 'the release drill-in');
  assert.match(html, /data-action="discography-toggle-group"[^>]*data-group-id="grp-1"/, 'the group expander');
  // 2026-09-25 optimize-16 w2a1 (u24): the legacy `total` (106,698) and its
  // weekly delta (+1,402) are the CROSS-SERVICE sum (discography-read-model
  // totalsByCapture adds every platform's lifetime count). DESIGN-1.6 §5.4
  // puts Spotify's own figures in the Table (7 days · the 7 days before · all
  // time · a usual week) and the honesty laws forbid an unlabelled
  // cross-platform total, so neither may print. With no Spotify read loaded
  // each figure column states its absence instead of a number.
  assert.doesNotMatch(html, /106,698/, 'the cross-service total is not printed');
  assert.doesNotMatch(html, /\+1,402/, 'nor its cross-service weekly delta');
  // 1.9 Plan D Task 7: each figure column is a kit gap mark (never 0); the
  // Gained column says why in words.
  const row = /<tr class="kit-table__row" data-row="rel-1"[\s\S]*?<\/tr>/.exec(html)[0];
  assert.equal((row.match(/class="kit-gap" role="img" aria-label="No reading"/g) || []).length, 5, 'every figure column states its absence');
  assert.match(row, /<span class="mus-lt-why">no streaming reading yet<\/span>/, 'the gained column says why');
});

test('U2.4 (1) select mode still reaches every grouping control from the dense listing', async () => {
  const render = await loadView();
  const html = render(null, baseCtx({
    musicSection: 'catalog',
    catalogViewMode: 'compact',
    discographySelect: { active: true, picked: { 'rel-1': true }, type: 'album', name: '', error: null, busy: false },
  }));
  for (const action of [
    'discography-toggle-pick', 'discography-group-type',
    'discography-group-name', 'discography-group-create', 'discography-select-toggle',
  ]) {
    assert.ok(html.includes(`data-action="${action}"`), `select-mode control ${action} survives`);
  }
  assert.match(html, /class="mus-cgbar"/, 'the group bar renders in the listing\'s own grammar');
});

// ═══ (2) G4 — ONE PITCHING SCOPE AT A TIME ══════════════════════════════════

test('U2.4 (2) G4: with BOTH pitching VMs populated exactly ONE scope surface renders', async () => {
  const render = await loadView();
  const ctx = await pitchingCtx();
  assert.ok(ctx.musicPitch, 'fixture sanity: the release-scoped VM was built');

  // 2026-09-25 optimize-16 w2b1 (u25): Pitching is ONE screen (DESIGN-1.6 §5.4). The
  // release-scoped surface is retired; both scopes of the (2.3-owned) switch
  // render that one screen exactly once, and never the old release lanes.
  const releaseHtml = render(null, { ...ctx, musicPitchScope: 'release' });
  assert.equal((releaseHtml.match(/class="page ptc"/g) || []).length, 1, 'one Pitching screen in the release scope');
  assert.doesNotMatch(releaseHtml, /<section class="mpt"/, 'the retired release-scoped surface never renders');

  const catalogHtml = render(null, { ...ctx, musicPitchScope: 'catalog' });
  assert.equal((catalogHtml.match(/class="page ptc"/g) || []).length, 1, 'one Pitching screen in the catalog scope');
  assert.doesNotMatch(catalogHtml, /<section class="mpt"/, 'the retired release-scoped surface never renders');

  // F-11's own artefact — the stacked pair and its separator — is gone from both.
  assert.doesNotMatch(releaseHtml, /mus-scopebreak/, 'the A203 scope separator is retired');
  assert.doesNotMatch(catalogHtml, /mus-scopebreak/, 'the A203 scope separator is retired');
});

test('U2.4 (2) the scope switch renders BOTH segments with honest aria state, and the unavailable one is inert with a visible reason', async () => {
  const render = await loadView();
  const ctx = await pitchingCtx();

  const html = render(null, { ...ctx, musicPitchScope: 'release' });
  assert.match(html, /data-action="music-pitch-scope"[^>]*data-value="release"[^>]*aria-pressed="true"/);
  assert.match(html, /data-action="music-pitch-scope"[^>]*data-value="catalog"[^>]*aria-pressed="false"/);

  // No release in focus → the release segment still RENDERS, disabled, with its
  // reason on the surface (never in a `title` alone).
  const noRelease = render(null, baseCtx({
    musicSection: 'pitching', playlisting: playlistingVm(), musicPitch: null,
  }));
  assert.match(noRelease, /data-value="release"[^>]*disabled aria-disabled="true"/, 'the unavailable segment is honestly inert');
  assert.match(noRelease, /class="mus-scope-why">[^<]+</, 'and carries a visible reason');
  assert.match(noRelease, /data-value="catalog"[^>]*aria-pressed="true"/, 'the default falls back to the catalog scope');
});

test('U2.4 (2) flipping the switch through the REAL handler swaps which surface renders', async () => {
  const render = await loadView();
  const { actions } = await loadHandlers();
  const ctx = await pitchingCtx();

  assert.ok(actions['music-pitch-scope'], 'the action is registered');
  assert.match(render(null, ctx), /class="page ptc"/, 'default scope renders the one Pitching screen'); // 2026-09-25 optimize-16 w2b1 (u25):

  let renderCount = 0;
  const handlerCtx = { musicPitchScope: null, _render: () => { renderCount += 1; } };
  actions['music-pitch-scope']({ getAttribute: (n) => (n === 'data-value' ? 'catalog' : null) }, handlerCtx, 'click');
  assert.strictEqual(handlerCtx.musicPitchScope, 'catalog');
  assert.strictEqual(renderCount, 1);

  assert.match(render(null, { ...ctx, musicPitchScope: 'catalog' }), /class="page ptc"/, 'after the flip the same screen renders'); // 2026-09-25 optimize-16 w2b1 (u25):

  // Re-selecting the same scope is a no-op; an unknown value never mutates.
  actions['music-pitch-scope']({ getAttribute: () => 'catalog' }, handlerCtx, 'click');
  actions['music-pitch-scope']({ getAttribute: () => 'bogus' }, handlerCtx, 'click');
  assert.strictEqual(handlerCtx.musicPitchScope, 'catalog');
  assert.strictEqual(renderCount, 1);
});

test('U2.4 (2) the scope is orthogonal to musicSection — flipping it never touches the section', async () => {
  const { actions } = await loadHandlers();
  const handlerCtx = { musicSection: 'pitching', musicSectionLast: 'pitching', musicPitchScope: null, _render: () => {} };
  actions['music-pitch-scope']({ getAttribute: () => 'catalog' }, handlerCtx, 'click');
  assert.strictEqual(handlerCtx.musicSection, 'pitching', 'the section is untouched');
  assert.strictEqual(handlerCtx.musicSectionLast, 'pitching', 'and so is its history stamp');
});

// ═══ (3) THE THREE-PANE INVARIANT ═══════════════════════════════════════════

function assertThirdPane(html, label) {
  assert.match(html, /class="mus-page mus-page--3"/, `${label}: the 3-track grid is on`);
  assert.match(html, /<aside class="mus-right"/, `${label}: the third pane is present`);
}

function assertTypedAbsence(html, label) {
  const m = html.match(/<aside class="mus-right"[^>]*>([\s\S]*?)<\/aside>/);
  assert.ok(m, `${label}: the third pane could be isolated`);
  assert.match(m[1], /class="absence absence--[a-z-]+/, `${label}: it holds a typed absence block`);
  // 1.9 Plan B, Task 18: noData() draws the kit's empty state; its statement is the line.
  const statement = m[1].match(/<p class="kit-empty__line">([\s\S]*?)<\/p>/);
  assert.ok(statement && statement[1].trim().length > 0, `${label}: the typed block states something`);
}

test('U2.4 (3) EVERY settled non-placeholder render emits .mus-page--3 and a third pane', async () => {
  const render = await loadView();
  const withPitch = await pitchingCtx();

  // 2026-09-24 optimize-16 (item 2): the catalog with no release open no
  // longer emits the third pane — "No release is open" took a quarter of the
  // screen. It collapses to two tracks (asserted in the next test); every
  // other settled state below keeps its third pane.
  const cases = [
    // 2026-09-27 optimize-16 w2c (unit 2.3): an open release no longer emits
    // the "Release facts" column — the release page states its facts in its
    // own header (type, artist, day; ISRC under •••). Asserted in the
    // dedicated test below.
    // 2026-09-25 optimize-16 w2b1 (u25): Pitching (release scope) takes the full width:
    // no submission is "in focus", so there is no facts column (asserted below).
    ['pitching, catalog scope', { ...withPitch, musicPitchScope: 'catalog' }, true],
    ['pitching, no release-scoped data', baseCtx({ musicSection: 'pitching', playlisting: playlistingVm(), musicPitch: null }), true],
    // Wave 2 DIRECTOR RULING: a typed ERROR is a SETTLED render, not a
    // placeholder — the read is over and the screen is stating that it failed.
    // It therefore keeps the three-pane frame like every other settled state,
    // with the facts column carrying its own typed absence.
    ['release read refused', baseCtx({
      musicSection: 'release', currentReleaseId: 'rel-1',
      releaseDetailError: { releaseId: 'rel-1', kind: 'read-rejected', message: 'nope' },
    }), true],
  ];

  for (const [label, ctx, expectAbsent] of cases) {
    const html = render(null, ctx);
    assertChassis(html, label);
    assertThirdPane(html, label);
    if (expectAbsent) assertTypedAbsence(html, label);
  }
});

test('2026-09-27 optimize-16 w2c: an open release takes the width — no facts column, with or without data', async () => {
  const render = await loadView();
  for (const [label, ctx] of [
    ['release, data present', baseCtx({ musicSection: 'release', currentReleaseId: 'rel-1', releaseDetailPage: releaseDetailVm() })],
    ['release, data absent', baseCtx({ musicSection: 'release', currentReleaseId: 'rel-1', releaseDetailPage: null })],
  ]) {
    const html = render(null, ctx);
    assertChassis(html, label);
    assert.doesNotMatch(html, /<aside class="mus-right"/, `${label}: no facts column`);
  }
});

test('optimize-16 w2b1 (u25): Pitching in the release scope has no facts column — the screen takes the width', async () => {
  const render = await loadView();
  const withPitch = await pitchingCtx();
  const html = render(null, { ...withPitch, musicPitchScope: 'release' });
  assert.doesNotMatch(html, /<aside class="mus-right"/, 'no facts column');
  assert.match(html, /class="page ptc"[^>]*data-rail="collapsed"/, 'the screen asks the chassis to drop the rail');
});

test('optimize-16 item 2: the catalog with no release open collapses the right column', async () => {
  const render = await loadView();
  for (const [label, ctx] of [
    ['catalog (cards)', baseCtx({ musicSection: 'catalog' })],
    ['catalog (compact)', baseCtx({ musicSection: 'catalog', catalogViewMode: 'compact' })],
  ]) {
    const html = render(null, ctx);
    assertChassis(html, label);
    assert.doesNotMatch(html, /<aside class="mus-right"/, `${label}: no empty facts column`);
    assert.doesNotMatch(html, /mus-page--3/, `${label}: the main column takes the width`);
    assert.doesNotMatch(html, /No release is open\./, `${label}: the placeholder copy is gone`);
  }
});

test('U2.4 (3) placeholder suppression still stands — but ONLY for true loading skeletons (Wave 2 ruling)', async () => {
  const render = await loadView();
  const cases = [
    ['entry pending', baseCtx({ musicEntryPending: true })],
    ['first paint', baseCtx({ routeLoading: true, discography: null })],
    ['pitching lazy load in flight', baseCtx({ musicSection: 'pitching', playlisting: null })],
  ];
  for (const [label, ctx] of cases) {
    const html = render(null, ctx);
    assertChassis(html, label);
    assert.doesNotMatch(html, /<aside class="mus-right"/, `${label}: no third pane beside a skeleton`);
    assert.doesNotMatch(html, /mus-page--3/, `${label}: and the grid stays two-track`);
  }
});

// ── Wave 2 live-QA bug 2 — the ERROR state is settled, so it keeps the frame ──
test('U2.4 (3) the release-read ERROR state renders the third pane with a typed absence naming the failing read', async () => {
  const render = await loadView();
  const html = render(null, baseCtx({
    musicSection: 'release', currentReleaseId: 'rel-1',
    releaseDetailError: { releaseId: 'rel-1', kind: 'read-rejected', message: 'nope' },
  }));
  assertChassis(html, 'release read refused');
  assertThirdPane(html, 'release read refused');
  assertTypedAbsence(html, 'release read refused');
  const pane = html.match(/<aside class="mus-right"[^>]*>([\s\S]*?)<\/aside>/)[1];
  assert.match(pane, /Release facts are unavailable while this read is failing/,
    'the facts column names the failing read rather than claiming absent data');
  // One failure, one affordance: the retry lives in the centre pane only.
  assert.strictEqual((html.match(/data-action="music-release-retry"/g) || []).length, 1,
    'the retry action is not duplicated into the third pane');
});

// ═══ (4) RELEASE — each retired duplicated block appears exactly ONCE ════════

// 2026-09-27 optimize-16 w2c (unit 2.3): the composed release pane is the
// 1.6 release page. The retired duplicates stay retired; the facts moved to
// the page header (ISRC under •••) and the tracks to its Tracks section.
test('U2.4 (4) the retired chip row: Type / Released / ISRC appear exactly once in the composed release pane', async () => {
  const render = await loadView();
  const html = render(null, baseCtx({
    musicSection: 'release', currentReleaseId: 'rel-1', releaseDetailPage: releaseDetailVm(),
  }));
  assert.doesNotMatch(html, /class="rel-head-chips"/, 'the dossier metadata chip row is retired from the pane');
  assert.strictEqual((html.match(/USABC2600123/g) || []).length, 1, 'the ISRC is stated exactly once');
  for (const action of ['upload-release-cover', 'open-import', 'release-delete']) {
    assert.ok(html.includes(`data-action="${action}"`), `release control ${action} survives (under •••)`);
  }
});

test('U2.4 (4) the retired members card: each track title appears exactly once, with its drill-in', async () => {
  const render = await loadView();
  const html = render(null, baseCtx({
    musicSection: 'release', currentReleaseId: 'grp-1', releaseDetailPage: groupReleaseDetailVm(),
  }));
  assert.doesNotMatch(html, /rel-members-card/, 'the dossier members card is retired from the pane');
  assert.strictEqual((html.match(/>Dusk</g) || []).length, 1, 'the track title is stated exactly once');
  assert.match(html, /data-action="open-release" data-release-id="m1"/, 'the per-track drill-in survives');
  // A member's `total` adds services together; the Tracks section prints
  // Spotify's own figures only, so the cross-service sum never appears.
  assert.doesNotMatch(html, /12,000/, 'no cross-service per-track total');
});

test('U2.4 (4) the STANDALONE release route is untouched — it keeps the chip row and the members card', async () => {
  const mod = await import(rendererUrl('screens/music/release/view.js'));
  const html = mod.renderReleaseDetailView(groupReleaseDetailVm(), {});
  assert.match(html, /class="rel-head-chips"/, 'paneMode false keeps the chip row');
  assert.match(html, /rel-members-card/, 'paneMode false keeps the members card');
});

test('U2.4 (4) the pane no longer states per-track streams as "never captured" while printing them', async () => {
  const render = await loadView();
  const html = render(null, baseCtx({
    musicSection: 'release', currentReleaseId: 'grp-1', releaseDetailPage: groupReleaseDetailVm(),
  }));
  assert.doesNotMatch(html, /per-track streams: never captured/,
    'a surface must not claim "never captured" beside the number it just printed');
});

// ═══ (5) THE MALFORMED-PLAYLISTING-VM GUARD ═════════════════════════════════

test('U2.4 (5) a malformed playlisting VM renders the typed absence state — it does NOT throw the route down', async () => {
  const render = await loadView();
  // Truthy, but missing `filters` — the exact shape renderPlaylistingView
  // dereferences unconditionally (pitching/view.js:182).
  const malformed = { summary: [], submissions: [] };
  const ctx = baseCtx({ musicSection: 'pitching', playlisting: malformed, musicPitch: null });

  let html;
  assert.doesNotThrow(() => { html = render(null, ctx); }, 'a half-shaped VM must not throw');
  assert.match(html, /class="absence absence--section-error/, 'it degrades to the typed section-error state');
  assert.match(html, /data-action="music-pitch-reload"/, 'carrying its ONE recovery action');
  assertChassis(html, 'malformed VM');
  assert.match(html, /data-value="catalog"[^>]*disabled aria-disabled="true"/,
    'and the catalog segment is honestly inert while the record is unreadable');

  // NEUTERING PROBE: the SAME ctx with a well-formed VM genuinely renders the
  // desk, so the assertions above are load-bearing rather than vacuous.
  const ok = render(null, { ...ctx, playlisting: playlistingVm() });
  assert.match(ok, /class="page ptc"/, 'neutering probe: a well-shaped VM does render the Pitching screen'); // 2026-09-25 optimize-16 w2b1 (u25):
});

test('U2.4 (5) a NULL playlisting VM is still a legal state — the desk keeps its own honest empty, not the error', async () => {
  const render = await loadView();
  // playlisting null with the section active is the lazy-load skeleton; the
  // guard must not hijack that. Prove the guard is shape-specific.
  const mod = await import(rendererUrl('screens/music/view.js'));
  const html = mod.renderMusicView(null, baseCtx({ musicSection: 'pitching', playlisting: null }));
  assert.doesNotMatch(html, /absence--section-error/, 'a null VM is not a malformed VM');
  void render;
});
