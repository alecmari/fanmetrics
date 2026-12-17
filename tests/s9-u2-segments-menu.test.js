'use strict';

// tests/s9-u2-segments-menu.test.js — S9 · U2 (segments & family menu),
// docs/v5-redesign/S9-EXPLORE-REDESIGN.md §2.1/§2.7.
//
// Four pins, each driving the REAL production code (families.js,
// question-bar.js, handlers.js, view.js, index.js's stateInit, state/
// index.js's restoreState) rather than a copy of its logic:
//
//   1. DEFAULT-SEGMENT — a fresh explore state resolves 'investigations',
//      and both the plain boot path (index.js's stateInit, via the real
//      screens/index.js barrel) and the persisted-route restore/rehome path
//      (state/index.js's restoreState(), via app.js's real rehome hook)
//      honor it.
//   2. MENU-DERIVES-FROM-REGISTRY — a temporary registry entry (with a
//      `group` field already in GROUP_ORDER) surfaces under its group
//      header from the real renderFamilyMenu(), with zero menu-code edits.
//      question-bar.js's renderFamilyMenu() gained an optional `registry`
//      param (default INV, so every production call site is unaffected)
//      exactly so this can be proven against the live function rather than
//      a reimplementation of its grouping.
//   3. DISABLED-SEAT HONESTY — Compare/Report render aria-disabled + their
//      typed reason + NO data-action (dead-click-proof by construction);
//      isSegmentEnabled() is false for both; the a-seg handler cannot
//      activate them; a disabled segment can never become the active
//      render target (ensureChassisState / renderExploreView both fall back
//      when forced onto 'compare').
//   4. GLASS MATERIAL — the segment row and the family menu both carry the
//      `.lg`/`data-glass` material classes in rendered output.
//
// OWNER RULING 10.6a (2026-08-27) — the segment ROW became a vertical icon
// RAIL (20-explore.css, question-bar.js's `renderSegments`). The markup this
// file pins (`.xseg-wrap`/`.xseg`/`.xseg-tab`/`.xseg-pill`, `role="group"`,
// `aria-pressed`, `data-action="a-seg"`, the disabled-seat contract) is
// UNCHANGED by that ruling — only the geometry (a different file) and the
// liquid engine's axis moved. The one honest update below is
// `extractButtonMarkup()`: every seat now also carries an icon glyph and a
// label, so the helper is keyed on the button's own `aria-label` rather than
// its bare inner text.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

function rendererUrl(rel) {
  return 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel);
}

async function loadFamilies() { return import(rendererUrl('screens/explore/families.js')); }
async function loadQuestionBar() { return import(rendererUrl('screens/explore/question-bar.js')); }
async function loadHandlers() { return import(rendererUrl('screens/explore/handlers.js')); }
async function loadView() { return import(rendererUrl('screens/explore/view.js')); }

// ═══════════════════════════════════════════════════════════════════════════
// 1 · DEFAULT SEGMENT
// ═══════════════════════════════════════════════════════════════════════════

test('DEFAULT_SEGMENT is investigations, superseding the incumbent Audience default', async () => {
  const { DEFAULT_SEGMENT } = await loadFamilies();
  assert.strictEqual(DEFAULT_SEGMENT, 'investigations');
});

test('ensureChassisState(): a fresh/empty state resolves exploreSeg to investigations', async () => {
  const { ensureChassisState } = await loadHandlers();
  const state = {};
  ensureChassisState(state);
  assert.strictEqual(state.exploreSeg, 'investigations');
});

test('boot path: screens/explore/index.js\'s real stateInit seeds exploreSeg=investigations (drives the real registerScreen() call, not a copy of it)', async () => {
  const { getScreenMeta } = await import(rendererUrl('core/screens.js'));
  // Import the real boot barrel — the same side-effect registerScreen() call
  // app.js's own boot performs (mirrors screen-ctx-contract.test.js's own
  // pattern for driving the production registry rather than a hand-built one).
  await import(rendererUrl('screens/index.js'));
  const { stateInit } = getScreenMeta('explore');
  assert.strictEqual(stateInit.exploreSeg, 'investigations');
});

// The persisted-route RESTORE path: state/index.js's restoreState() is what
// app.js actually calls at boot with its real rehome hook
// (app._resolveRehomeForRestore) — mirrors tests/retired-route-rejection.
// test.js's own house pattern for driving this exact function live rather
// than re-deriving its rehome logic in the test.
function installLocalStorageStub(seed = {}) {
  const store = { ...seed };
  const prev = globalThis.localStorage;
  globalThis.localStorage = {
    getItem(k) { return Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null; },
    setItem(k, v) { store[k] = String(v); },
    removeItem(k) { delete store[k]; },
  };
  return () => { globalThis.localStorage = prev; };
}

test('restore path: a persisted sa_route="compare" rehomes onto Explore and lands on the COMPARE SEGMENT (S9 · U5 retarget; the real restoreState() + app.js\'s real rehome hook)', async () => {
  const { state, restoreState } = await import(rendererUrl('state/index.js'));
  const app = await import(rendererUrl('app.js'));
  assert.strictEqual(typeof app._resolveRehomeForRestore, 'function', 'app.js exports its real boot rehome hook');
  const restore = installLocalStorageStub({ sa_route: 'compare' });
  try {
    restoreState({ rehome: app._resolveRehomeForRestore });
    assert.strictEqual(state.route, 'explore', 'the old compare deep link still lands on Explore');
    // S9 · U5 RETARGET. U1 seeded the crossplat FAMILY here and said in its own
    // comment that this was "the honest interim, not a permanent home" —
    // Compare did not render, so a family was the nearest true answer. It
    // renders now, so the link lands on the capability it was always asking
    // for. This assertion is flipped deliberately, not relaxed: it pins the
    // new contract exactly as strictly as it pinned the old one.
    assert.strictEqual(state.exploreSeg, 'compare', 'the old compare deep link now lands on the built Compare SEGMENT (§2.6)');
    assert.notStrictEqual(state.exploreFamily, 'crossplat', 'and no longer hijacks the family selection — a segment landing leaves Investigations as the reader left it');
  } finally {
    restore();
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// 2 · MENU DERIVES FROM THE REGISTRY, NOT FROM MENU CODE
// ═══════════════════════════════════════════════════════════════════════════

test('renderFamilyMenu(): a family injected into an augmented registry (group already in GROUP_ORDER) surfaces under its group header — zero menu-code edits', async () => {
  const { renderFamilyMenu } = await loadQuestionBar();
  const { INV, GROUP_LABELS, defaultParams } = await loadFamilies();

  // INV itself is deliberately frozen/import-time-pure (families.js's own
  // header) — it is not mutated. `registry` is question-bar.js's own
  // documented test seam for exactly this proof: pass an AUGMENTED array
  // (the live INV plus one temporary entry) into the REAL renderFamilyMenu,
  // and assert its output — never a hand-rolled grouping reimplementation.
  const injected = Object.freeze({
    id: 'zzz-s9-u2-injected-family',
    k: 'injected test family · pitching',
    group: 'pitching',
    tpl: Object.freeze(['Is this a registry-injected test question?']),
    s: 'A temporary registry entry, never wired into production INV.',
  });
  const augmented = INV.concat([injected]);

  const html = renderFamilyMenu('growth', defaultParams(), { registry: augmented });

  // It renders under a NEW "Pitching" group header (GROUP_LABELS.pitching —
  // not a group any of the five shipped families carry today), proving the
  // header itself is derived from the registry, not hand-listed.
  assert.ok(GROUP_LABELS.pitching, 'sanity: GROUP_LABELS declares a pitching label');
  const idAttr = 'data-id="' + injected.id + '"';
  const idIdx = html.indexOf(idAttr);
  assert.ok(idIdx >= 0, 'the injected family renders as a menu row');

  // The nearest preceding group header (by string position — the DOM order
  // this HTML string will paint in) must be its own group's label.
  const headerRe = /<div class="xq-mgrp" role="presentation">([^<]*)<\/div>/g;
  let lastHeaderBeforeInjected = null;
  let m;
  while ((m = headerRe.exec(html))) {
    if (m.index > idIdx) break;
    lastHeaderBeforeInjected = m[1];
  }
  assert.strictEqual(lastHeaderBeforeInjected, GROUP_LABELS.pitching, 'the injected family sits directly under its own group header');

  // Every pre-existing shipped family is still present and ungrouped code
  // was not touched to make room for it — the un-injected call (the default
  // `registry = INV`) renders byte-identical grouping to before this param
  // existed: same five families, same three headers (Streaming / Social /
  // Social ↔ Streaming), nothing extra.
  const plainHtml = renderFamilyMenu('growth', defaultParams());
  assert.ok(!plainHtml.includes(injected.id), 'the default (registry-less) call never sees the temporary entry — INV itself is untouched');
  for (const label of ['Streaming', 'Social', 'Social ↔ Streaming']) {
    assert.ok(plainHtml.includes('<div class="xq-mgrp" role="presentation">' + label + '</div>'), `plain menu still groups under "${label}"`);
  }
  // S9 · U4 grew the live roster to 10 (surges/trajectories/milestones/
  // pitching landed in INV for real) — the plain menu now DOES carry a
  // Pitching group, which is the roster-growth unit's own acceptance check
  // ("askable count moves") rather than a regression of this test's premise.
  assert.ok(plainHtml.includes('Pitching'), 'the plain menu now carries the live Pitching group (U4 roster growth)');
});

// ═══════════════════════════════════════════════════════════════════════════
// 3 · DISABLED-SEAT HONESTY
// ═══════════════════════════════════════════════════════════════════════════

// OWNER RULING 10.6a (2026-08-27) — the segment row became a vertical icon
// rail: every `<button>` now carries an icon glyph and a `.xseg-label` span
// ahead of/around the bare label text (both the enabled and the disabled
// branch), so the button's inner content is no longer bare text for either
// case. It also now carries an UNCONDITIONAL `aria-label` set to the seat's
// own label (question-bar.js's `renderSegments`, both branches) — a far more
// robust anchor than inner-text matching, since it does not care what markup
// (icon svg, label span) sits inside the button. The extractor is keyed on
// that attribute instead.
function extractButtonMarkup(html, label) {
  const re = /<button[^>]*aria-label="([^"]*)"[^>]*>[\s\S]*?<\/button>/g;
  let m;
  while ((m = re.exec(html))) {
    if (m[1] === label) return m[0];
  }
  return null;
}

// S9 · U10 UPDATED THESE FIVE, AND WHY THEY ARE NOT WEAKENED.
//
// Report was the last present-and-disabled seat; screens/explore/report/**
// builds it, so `SEGMENTS` now carries zero disabled entries and the five
// assertions below could no longer be about a real one. Deleting them would
// have retired the disabled-seat CONTRACT along with its last instance — and
// that contract (a disabled seat is present, announceable, and carries NO
// `data-action`, so a dead click is structurally impossible) is exactly what a
// future unbuilt seat must inherit.
//
// So the coverage is kept and re-aimed: the SEAT-COUNT assertions become "all
// four are live", and the MECHANISM is tested directly, against a synthetic
// disabled seat handed to `renderSegments` — which proves the same guard on
// the same code path without requiring the product to keep an unbuilt surface
// around for the test's benefit.

test('isSegmentEnabled(): true for all four segments now that the last seat is built', async () => {
  const { isSegmentEnabled, SEGMENTS } = await loadFamilies();
  assert.strictEqual(isSegmentEnabled('investigations'), true);
  assert.strictEqual(isSegmentEnabled('audience'), true);
  // S9 · U5 — Compare is BUILT (screens/explore/compare/**).
  assert.strictEqual(isSegmentEnabled('compare'), true);
  // S9 · U10 — Report is BUILT (screens/explore/report/**). This was the LAST
  // disabled seat in the row.
  assert.strictEqual(isSegmentEnabled('report'), true);
  assert.strictEqual(isSegmentEnabled('not-a-real-segment'), false);
  assert.strictEqual(SEGMENTS.filter((s) => s.disabled).length, 0,
    'no seat is disabled any more — all four segments render');
  assert.ok(!SEGMENTS.some((s) => s.reason),
    'no seat carries a "not built yet" reason: a stale reason on a built surface '
    + 'is the same class of untruth as a fabricated figure');
});

test('renderSegments(): every seat is now a real control, and none is marked disabled', async () => {
  const { renderSegments } = await loadQuestionBar();
  const html = renderSegments('investigations');
  // 2026-09-24 optimize-16 (U17): the Investigations seat is labelled "Ask"
  // now (its id stays 'investigations' for saved questions and deep links).
  for (const label of ['Ask', 'Compare', 'Audience', 'Report']) {
    const btn = extractButtonMarkup(html, label);
    assert.ok(btn, `a "${label}" seat renders`);
    assert.ok(btn.includes('data-action="a-seg"'), `"${label}" is a real control`);
    assert.ok(!btn.includes('aria-disabled'), `"${label}" is not marked disabled`);
    assert.ok(!btn.includes('class="xseg-tab off"'), `"${label}" does not take the inert treatment`);
  }
  assert.ok(!html.includes('xseg-tab off'), 'the row carries no inert seat at all');
});

test('renderSegments(): the DISABLED-SEAT CONTRACT still holds — a disabled seat is present, announceable, and carries NO data-action', async () => {
  const { renderSegments } = await loadQuestionBar();
  // The product has no disabled seat left, so the guard is exercised against a
  // synthetic one on the real code path. This keeps the contract under test for
  // whatever seat is added unbuilt next, without the product having to keep an
  // unbuilt surface around for the test's benefit.
  const synthetic = [
    { id: 'investigations', label: 'Investigations' },
    { id: 'not-yet', label: 'Not yet', disabled: true, reason: 'Arrives with a later unit — not built yet.' },
  ];
  const html = renderSegments('investigations', synthetic);
  const btn = extractButtonMarkup(html, 'Not yet');
  assert.ok(btn, 'a disabled seat renders — present, never hidden');
  assert.match(btn, /aria-disabled="true"/, 'it carries aria-disabled');
  assert.ok(btn.includes('title="Arrives with a later unit — not built yet."'),
    'it carries its exact typed reason in title');
  assert.ok(!btn.includes('data-action'),
    'it carries NO data-action — a click resolves to no handler at all');
  assert.match(btn, /class="xseg-tab off"/, 'it takes the .off inert treatment');
  assert.match(btn, /aria-describedby="/, 'its reason is announceable, not title-only');
});

test('a-seg handler: activates the newly built Report seat, and still refuses an unknown segment id', async () => {
  const { routeActions, ensureChassisState } = await loadHandlers();
  // The guard is now proven against an id that is not a segment at all — the
  // only case left that `isSegment`/`isSegmentEnabled` must reject.
  const bogus = {};
  ensureChassisState(bogus);
  assert.strictEqual(bogus.exploreSeg, 'investigations', 'sanity: seeded on the default');
  routeActions['a-seg']({ dataset: { v: 'not-a-real-segment' } }, bogus, 'click');
  assert.strictEqual(bogus.exploreSeg, 'investigations',
    'a click naming an unknown segment leaves exploreSeg unchanged');

  for (const seg of ['audience', 'compare', 'report']) {
    const ctx = {};
    ensureChassisState(ctx);
    routeActions['a-seg']({ dataset: { v: seg } }, ctx, 'click');
    assert.strictEqual(ctx.exploreSeg, seg, `a-seg activates the built "${seg}" seat`);
  }
});

test('ensureChassisState(): the built "report" seat is KEPT, while an unknown id still falls back', async () => {
  const { ensureChassisState } = await loadHandlers();
  const { isSegment } = await loadFamilies();
  assert.strictEqual(isSegment('report'), true, 'sanity: "report" is a known segment id');
  const kept = { exploreSeg: 'report' };
  ensureChassisState(kept);
  assert.strictEqual(kept.exploreSeg, 'report',
    'a built segment id survives ensureChassisState untouched');
  // The fallback is driven by live enablement, not by a hard-coded id list, so
  // an id that names no seat at all still falls back.
  const bogus = { exploreSeg: 'not-a-real-segment' };
  ensureChassisState(bogus);
  assert.strictEqual(bogus.exploreSeg, 'investigations', 'an unknown segment id falls back');
});

test('renderExploreView(): ctx.exploreSeg = "report" now renders the Report segment as the active target', async () => {
  const { renderExploreView } = await loadView();
  const ctx = {
    activeArtistId: 'artist-1', artistName: 'Elias Thorne III', routeLoading: false,
    exploreSeg: 'report', exploreFamily: 'growth', exploreParams: null,
    exploreMenuOpen: false, exploreChipParam: null, exploreScope: null,
    exploreSongs: [], exploreDotPin: null, exploreEvSel: 0,
    exploreAudPersona: 'all', exploreAudGeoPlat: null, exploreSavedInv: null,
    exploreRpt: null, exploreReport: null,
  };
  const html = renderExploreView({}, ctx);
  assert.match(html, /data-explore-seg="report"/, 'report is the active segment');
  assert.ok(!html.includes('data-explore-seg="investigations"'), 'it does not fall back');
});

// ═══════════════════════════════════════════════════════════════════════════
// 4 · GLASS MATERIAL
// ═══════════════════════════════════════════════════════════════════════════

test('renderSegments(): the segment row carries the liquid-glass chrome material', async () => {
  const { renderSegments } = await loadQuestionBar();
  const html = renderSegments('investigations');
  assert.match(html, /class="xcap lg lg--chrome" data-glass/, 'the segment capsule carries .lg.lg--chrome + data-glass');
});

test('renderFamilyMenu(): the family menu popover carries the liquid-glass overlay material', async () => {
  const { renderFamilyMenu } = await loadQuestionBar();
  const { defaultParams } = await loadFamilies();
  const html = renderFamilyMenu('growth', defaultParams());
  assert.match(html, /class="xq-menu[^"]* lg lg--overlay" data-glass/, 'the menu carries .lg.lg--overlay + data-glass');
  assert.match(html, /<div class="lg__content">/, 'its real content is wrapped for mountGlass()\'s layer-insertion contract');
});
