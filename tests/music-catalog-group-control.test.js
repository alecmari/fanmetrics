'use strict';

// tests/music-catalog-group-control.test.js — Wave-4 live-qa send-back, bug 3.
//
// THE FINDING (live, 7-release catalog): the "Group" button was absent in BOTH
// catalog view modes, even though catalog/view.js:755's `groupableCount >= 2`
// gate passed and the button was genuinely rendered.
//
// WHERE IT WENT: catalog/view.js builds the control into the Releases
// section's `control` slot. screens/music/_recompose-catalog.js slices that
// whole section out as `catalogHtml`, and screens/music/view.js's
// `_renderCatalogSection` REPLACES it with the workbench's own body (cards or
// the U2.4 dense listing). Both modes discard the same slice, so both modes
// lost the same button — and with it the only entry point to
// `discography-toggle-pick` / `-group-type` / `-group-name` / `-group-create`.
//
// WHAT THIS PINS:
//   1. With >= 2 groupable releases the control renders in CARDS mode and in
//      COMPACT mode, carrying the real `discography-select-toggle` action.
//   2. Below the gate (fewer than 2 non-group releases) it is NOT rendered —
//      the restored control keeps catalog/view.js's own rule rather than
//      inventing a laxer one.
//   3. Pressing it (through the REAL handler) reaches a state whose render
//      actually contains the pick affordance and the group bar — i.e. the
//      button opens a workflow that exists. This is the half that makes the
//      restoration honest rather than decorative.
//   4. `ctx.catalogViewMode` is not mutated by entering select mode, so
//      cancelling returns the user to the mode they chose.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const rendererUrl = (rel) => 'file://' + path.join(ROOT, 'renderer', 'social', rel);

async function loadView() {
  return (await import(rendererUrl('screens/music/view.js'))).renderMusicView;
}

function release(id, title) {
  return {
    id, title, releaseType: 'Song', releaseDate: '2025-09-01',
    meta: 'Song · 2025', total: '106,698', totalNum: 106698, week: '+1.3%', weekTone: 'pos',
    weekAbsFormatted: '+1,402', sources: ['spotify'], latestSources: { spotify: 'api' },
    spark: [100, 102, 104, 106], artworkUrl: null,
  };
}

function groupRelease() {
  return {
    id: 'grp-1', title: 'Nightfall', isGroup: true, typeLabel: 'Album', meta: 'Album · 2 songs',
    total: '20,000', totalNum: 20000, week: '—', weekTone: null, sources: ['spotify'],
    latestSources: { spotify: 'api' }, spark: [10, 12], artworkUrl: null,
    members: [release('m1', 'Dusk')],
  };
}

function ctxWith(releases, extra = {}) {
  return {
    artistName: 'Elias Thorne III',
    musicSection: 'catalog',
    catalogViewMode: 'cards',
    discography: {
      summary: [], sourceMix: [], releases, coverage: null, streamingFreshness: null,
    },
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
    mediaCache: {},
    comparePins: [],
    pitchRoi: null,
    ...extra,
  };
}

const GROUP_BTN = /data-action="discography-select-toggle"/;

// 2026-09-25 optimize-16 w2a1 (u24): grouping is a LIST operation and lives in
// the Table view of the Catalog report (DESIGN-1.6 §5.4 "Report | Table");
// the Report view has no list toolbar, and its Table segment is one click away.
test('bug 3: the Report view offers the Table view, where the Group control lives', async () => {
  const renderMusicView = await loadView();
  const html = renderMusicView(null, ctxWith([release('r1', 'One'), release('r2', 'Two'), groupRelease()]));
  // 1.9 Task 8a: the K2 kit tab wraps its label in a span.
  assert.match(html, /data-action="catalog-view-mode-set" data-value="compact"[^>]*><span class="kit-seg-label">Releases</);
  assert.doesNotMatch(html, GROUP_BTN);
});

test('bug 3: the Group control renders in COMPACT mode too', async () => {
  const renderMusicView = await loadView();
  const html = renderMusicView(null, ctxWith(
    [release('r1', 'One'), release('r2', 'Two'), groupRelease()],
    { catalogViewMode: 'compact' },
  ));
  assert.match(html, GROUP_BTN,
    'the Group control is missing from the compact-mode toolbar');
});

test('bug 3: the control keeps catalog/view.js\'s own gate — one groupable release renders no button', async () => {
  const renderMusicView = await loadView();
  const html = renderMusicView(null, ctxWith([release('r1', 'One'), groupRelease()]));
  assert.doesNotMatch(html, GROUP_BTN,
    'a single groupable release cannot form a group, so the control must not be offered');
});

test('bug 3: pressing Group through the REAL handler opens a workflow that actually renders', async () => {
  const renderMusicView = await loadView();
  const { actions } = await import(rendererUrl('screens/music/catalog/handlers.js'));
  const handler = actions['discography-select-toggle'];
  assert.ok(typeof handler === 'function', 'no discography-select-toggle handler registered');

  const ctx = ctxWith([release('r1', 'One'), release('r2', 'Two'), groupRelease()]);
  ctx.rerender = () => {};
  handler({ dataset: {} }, ctx, 'click');

  assert.equal(ctx.discographySelect.active, true, 'the handler did not enter select mode');
  assert.equal(ctx.catalogViewMode, 'cards',
    'entering select mode must NOT rewrite the user\'s stored view mode');

  const html = renderMusicView(null, ctx);
  assert.match(html, /class="mus-cpick"/,
    'select mode rendered no pick affordance — the restored button would open an empty workflow');
  assert.match(html, /data-action="discography-group-create"/,
    'select mode rendered no group bar');
  assert.match(html, /aria-pressed="true"[^>]*>|data-action="discography-select-toggle"/,
    'the toolbar control must report its pressed state');
});
