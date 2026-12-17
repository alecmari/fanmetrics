'use strict';

// tests/screen-ctx-contract.test.js — Seam E3 (PHASE2-PLAN D-2.1-3) contract test.
//
// For every screen registered via renderer/social/screens/index.js (the real
// boot barrel — exactly what's wired in production; screens whose index.js is
// never imported by that barrel, e.g. connections/health as standalone routes,
// are intentionally NOT covered here since they're unreachable via state.route
// in the live app — they're only reachable as Settings sub-sections, and their
// declared ctxKeys are folded into the 'settings' screen's own declaration):
//
//   (a) every declared ctxKey (registerScreen def.ctxKeys) exists as a property
//       on buildCtx(initial state) output — catches a threading gap at
//       DECLARATION time (a key declared but never actually threaded onto ctx
//       by build-ctx.js would mean the screen's view always reads undefined).
//
//   (b) render enforcement: call getScreen(route).render(state, proxyCtx)
//       where proxyCtx wraps buildCtx(state) in a Proxy that THROWS on get of
//       any property NOT in (screen.ctxKeys ∪ GLOBAL_CTX_KEYS). state is the
//       pristine initial state from renderer/social/state/index.js, seeded
//       with every registered screen's stateInit keys (mirroring app.js's
//       boot-time seedScreenStateInit() — reimplemented here directly rather
//       than importing the full app.js module, to keep this test's only
//       dependencies the pure registry/ctx/state modules under test).
//
// Any throw = the screen's render path (view.js, section renderers, or the
// registerScreen render lambda itself) reads a ctx key it never declared —
// this IS the "dead controls impossible by construction" guarantee: a screen
// that reads an undeclared key fails HERE, at test time, instead of silently
// rendering a dead control in production after some future ctx/state change.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
function rendererUrl(rel) {
  return 'file://' + path.join(ROOT, 'renderer', 'social', rel);
}

let state;
let buildCtx;
let getScreen;
let getAllScreenRoutes;
let getScreenMeta;
let GLOBAL_CTX_KEYS;

// Locals buildCtx() needs threaded in (mirrors app.js renderBody's derivation,
// but every value is the "nothing in flight yet" pristine-boot shape — this
// test never simulates an active scrape).
function buildLocals() {
  return {
    activeArtistInFlight: [],
    activeArtistCommentsInFlight: [],
    activeArtistPlatformsInFlight: [],
    recentRuns: [],
    platformRefreshingForArtist: {},
    artistName: null,
    activeArtistRefreshing: false,
    hasUmbrellaInFlight: false,
    hasUmbrellaComments: false,
  };
}

// Mirrors app.js's seedScreenStateInit(): for every registered screen, seed
// its declared stateInit keys into state if the key is still undefined.
// Reimplemented here (not imported from app.js) so this test's only real
// dependencies are the registry/ctx/state modules it's actually exercising.
function seedScreenStateInit(targetState) {
  for (const route of getAllScreenRoutes()) {
    const { stateInit } = getScreenMeta(route);
    for (const key of Object.keys(stateInit)) {
      if (targetState[key] === undefined) targetState[key] = stateInit[key];
    }
  }
}

// well-known symbols/then/toJSON — allow introspection (Node's util.inspect,
// a stray `await ctx`, JSON.stringify probes in a debugger, etc.) without
// tripping the enforcement trap. None of these are real ctx property reads by
// application code.
const INTROSPECTION_ALLOW = new Set(['then', 'toJSON', 'constructor', 'nodeType']);

function makeEnforcingProxy(target, allowedKeys, screenLabel) {
  const allow = new Set(allowedKeys);
  return new Proxy(target, {
    get(t, prop, receiver) {
      if (typeof prop === 'symbol' || INTROSPECTION_ALLOW.has(prop)) {
        return Reflect.get(t, prop, receiver);
      }
      if (!allow.has(prop)) {
        throw new Error(
          `[screen-ctx-contract] '${screenLabel}' read undeclared ctx key '${String(prop)}' — `
          + `declare it in registerScreen('${screenLabel}', { ctxKeys: [...] }) or thread it `
          + `onto GLOBAL_CTX_KEYS (ctx/build-ctx.js) if it's genuinely shell-owned/cross-screen.`,
        );
      }
      return Reflect.get(t, prop, receiver);
    },
  });
}

test.before(async () => {
  ({ state } = await import(rendererUrl('state/index.js')));
  ({ buildCtx, GLOBAL_CTX_KEYS } = await import(rendererUrl('ctx/build-ctx.js')));
  ({ getScreen, getAllScreenRoutes, getScreenMeta } = await import(rendererUrl('core/screens.js')));
  // Import the real boot barrel — side-effect registerScreen()/registerActions()
  // calls for every production-wired screen (mirrors app.js's own import).
  await import(rendererUrl('screens/index.js'));
  seedScreenStateInit(state);
});

test('GLOBAL_CTX_KEYS is a non-empty array of strings', () => {
  assert.ok(Array.isArray(GLOBAL_CTX_KEYS));
  assert.ok(GLOBAL_CTX_KEYS.length > 0);
  for (const key of GLOBAL_CTX_KEYS) assert.strictEqual(typeof key, 'string');
});

test('the boot barrel registers at least the 9 known production screens', () => {
  // S1-U4 strangler swap: scrapers/sync/export retired into the Data screen.
  // S2-X4 strangler swap: trends/compare retired into Explore (12, not 13 —
  // two routes collapsed into one). S3-T4 strangler swap: calendar retired
  // into Timeline (still 12 — one-for-one route swap, not a collapse).
  // S4-U2 strangler swap (THE HOME SWAP): dashboard retired into Today (still
  // 12 — one-for-one route swap, not a collapse). S5-M4 strangler swap (THE
  // MUSIC SWAP): discography/release-detail/playlisting retired into Music
  // (10, not 12 — three routes collapsed into one, same collapse shape as
  // S2-X4's trends+compare→explore). S6-C0: Content registered ADDITIVELY
  // (11, not 10 — posts/post-detail were not yet retired that unit). S6-C5
  // strangler swap (THE CONTENT SWAP): posts/post-detail retired into
  // Content (9, not 11 — two routes collapsed into one, the SAME collapse
  // shape S5-M4's own Music swap used). S8-I1 (D4, THE TEAM RETIREMENT):
  // 'team' retired — pairing/sync half recomposed into 'data' (already
  // registered), fleet-health half superseded by the NEW 'admin' route
  // (S8-B1) — this list's 'team' entry becomes 'admin'. U-90 (W4, ruling C-1 +
  // RUL-07): 'timeline' is KILLED — removed from the IA rather than hidden, its
  // screen dir and CSS partial deleted, its calendar surface already legitimately
  // rehomed into Content — and 'connections' is PROMOTED out of a Settings
  // sub-section into a first-class registered route (still 9 — a one-for-one
  // swap, not a collapse).
  // U1.1 (audit F-00 / D1 + A1): 'data' and 'admin' are REMOVED from the
  // expected list and pinned ABSENT below instead. screens/index.js no longer
  // imports either barrel, so neither registerScreen() side effect runs — that
  // unregistration is the last layer of the de-routing, behind the router's
  // resolveRoute() rejection. 9 → 7.
  const routes = getAllScreenRoutes();
  const expected = [
    'today', 'explore', 'connections', 'content',
    'music',
    'settings', 'roster',
  ];
  for (const route of expected) {
    assert.ok(routes.includes(route), `expected '${route}' to be registered`);
  }
  assert.ok(!routes.includes('posts'), "'posts' must NOT be registered — Content's Library pill replaces it");
  assert.ok(!routes.includes('post-detail'), "'post-detail' must NOT be registered — Content's conditional Post pill replaces it");
  // RUL-07 is "killed, removed from the IA, not hidden": the retirement is a
  // real gate, not an absence in a list. A future change that re-registers the
  // screen — the exact way a killed route creeps back — fails here.
  assert.ok(!routes.includes('timeline'), "'timeline' must NOT be registered — RUL-07 kills it from the IA (its calendar surface lives on inside Content)");
  // U1.1 (audit F-00): the same real-gate treatment RUL-07 got, applied to the
  // two de-routed screens. A future change that re-adds either barrel import —
  // the exact way a retired route creeps back — fails here rather than in
  // production. (The full RETIRED_ROUTES sweep against the registry lives in
  // tests/retired-route-rejection.test.js, which can import the router; this
  // test body is synchronous.)
  assert.ok(!routes.includes('data'), "'data' must NOT be registered — U1.1 de-routes it (screens/index.js drops the barrel import)");
  assert.ok(!routes.includes('admin'), "'admin' must NOT be registered — U1.1 de-routes it (screens/index.js drops the barrel import)");
  // U2.3 (audit F-32/F-23, gate G3): the same real gate for the standalone
  // Audience route. Explore's Audience SEGMENT is the surviving authority; a
  // future change that re-adds the barrel import would restore a second,
  // unlabeled one, which is the defect the retirement exists to prevent.
  assert.ok(!routes.includes('audience'), "'audience' must NOT be registered — U2.3 retires the standalone screen in favour of Explore's Audience segment");
});

// ---------------------------------------------------------------------------
// UNIT 9 (bucket O, U9-R13/U9-R14) — the two DEV-ONLY screens.
//
// 'onboarding' and 'login' are registered screens but deliberately NOT
// production ones: no NAV_ITEMS entry, no ⌘K entry (nav-index indexes
// NAV_ITEMS only), never the boot default, and both listed in
// state/index.js's DEV_ONLY_ROUTES so restoreState() refuses to restore them
// and persistState() refuses to write them. The only way in is
// core/dev-switch.js's devScreen(), read once by app.js's boot hook.
//
// They get their OWN assertion rather than being appended to the production
// list above, because that list's name is a claim about what ships and these
// two do not. Being registered is what puts them under tests (a) and (b)'s
// enforcing Proxy for free — which is the real reason this matters: a
// dev-only screen that reads an undeclared ctx key is still a screen that
// throws the moment someone flips the switch.
test('the boot barrel registers the 3 dev-only screens (onboarding, login, kit) — dev-switched, never production-reachable', async () => {
  const routes = getAllScreenRoutes();
  for (const route of ['onboarding', 'login', 'kit']) {
    assert.ok(
      routes.includes(route),
      `expected dev-only screen '${route}' to be registered by the boot barrel. `
      + `If this is red, screens/index.js is missing its \`import './onboarding/index.js';\` `
      + `side-effect line — the screen files exist but nothing loads them, so the surface is `
      + `unreachable, unphotographable by the smoke harness, and invisible to tests (a)/(b) below.`,
    );
  }
  // The dev-only posture itself: neither may leak into navigation.
  const { NAV_ITEMS } = await import(rendererUrl('layout/shell.js'));
  const navRoutes = (NAV_ITEMS || []).map((i) => i && i.route).filter(Boolean);
  for (const route of ['onboarding', 'login', 'kit']) {
    assert.ok(
      !navRoutes.includes(route),
      `'${route}' must NOT appear in NAV_ITEMS — it is dev-switched, not a navigable route`,
    );
  }
  // And DEV_ONLY_ROUTES must name exactly these three (1.9 Plan B Task 6 added
  // the kit page), so a persisted route can
  // never strand a real launch on one of them.
  const { DEV_ONLY_ROUTES } = await import(rendererUrl('state/index.js'));
  assert.deepEqual(
    [...DEV_ONLY_ROUTES].sort(),
    ['kit', 'login', 'onboarding'],
    'DEV_ONLY_ROUTES must name exactly the three dev-switched screens',
  );
});

// UNIT 9 (bucket M / bucket J) — the three surfaces that are NOT screens.
//
// Journal and Meeting Mode are registerActions-ONLY by ruling (U9-R1: the
// Journal is a shell zone that survives navigation; Meeting Mode is a layer
// with no chrome and no navigation). Registering either as a screen would
// give it a route id, a history entry and a nav-index presence — all three of
// which contradict the ruling. This is the assertion that keeps a later
// "just make it a route, it's easier" refactor honest.
test('journal and meeting are NOT registered screens — they are shell surfaces, not routes', () => {
  const routes = getAllScreenRoutes();
  assert.ok(!routes.includes('journal'), "'journal' must NOT be a registered screen — U9-R1 makes it a docked shell column that survives route changes");
  assert.ok(!routes.includes('meeting'), "'meeting' must NOT be a registered screen — U9-R11 makes it a chrome-less layer, not a route");
});

test('(a) every declared ctxKey exists on ctx after render — catches threading gaps', () => {
  // Checked AFTER one real (non-enforced) render, not on the raw buildCtx()
  // literal alone: several screens' own registerScreen() render lambdas
  // thread state.<screen>.* keys onto ctx themselves (compare's compareXxx,
  // trends' trendsGroup/trendsContentType/etc — see those index.js files'
  // comments) rather than having build-ctx.js do it. That's a legitimate,
  // self-contained pattern (the SAME function that sets the key is the one
  // whose returned HTML the view reads it from) — not a threading gap. A
  // REAL gap (a key declared but genuinely never assigned anywhere reachable
  // from render) still fails this check, because nothing ever sets it.
  for (const route of getAllScreenRoutes()) {
    const screen = getScreen(route);
    const { ctxKeys } = getScreenMeta(route);
    if (ctxKeys.length === 0) continue;
    const ctx = buildCtx(state, buildLocals());
    screen.render(state, ctx); // unenforced — just to observe the post-render ctx shape
    for (const key of ctxKeys) {
      // '_'-prefixed keys are handler-set TRANSIENT ctx caches (house idiom,
      // e.g. settings/scraping's _roundedItems): declared so enforcement (b/c)
      // permits the read, but never threaded by buildCtx and legitimately
      // absent until their owning handler fires — exempt from presence.
      if (key.startsWith('_')) continue;
      assert.ok(
        Object.prototype.hasOwnProperty.call(ctx, key),
        `screen '${route}' declares ctxKey '${key}', but it never appears on ctx even after `
        + `render() runs — threading gap: thread state.${key} onto ctx in ctx/build-ctx.js's `
        + `buildCtx(), or set it in this screen's own render lambda (registerScreen('${route}', …)).`,
      );
    }
  }
});

test('(b) render enforcement — every registered screen renders through only its declared ctx keys', () => {
  for (const route of getAllScreenRoutes()) {
    const screen = getScreen(route);
    assert.ok(screen && typeof screen.render === 'function', `'${route}' must have a render fn`);
    const { ctxKeys } = getScreenMeta(route);
    const allowedKeys = [...GLOBAL_CTX_KEYS, ...ctxKeys];
    // Fresh ctx object per screen — a screen's render lambda may mutate ctx
    // (adding derived keys, e.g. posts' currentArtist) and those mutations
    // must not leak into another screen's allow-list check.
    const rawCtx = buildCtx(state, buildLocals());
    const proxyCtx = makeEnforcingProxy(rawCtx, allowedKeys, route);
    // Route-specific minimum state some screens' render needs to reach their
    // real (non-crashing) branch without DOM access — pure HTML-string
    // functions only; loading/empty branches must render from the pristine
    // state otherwise. settingsSection defaults to 'personas' already (see
    // state/index.js), so 'settings' needs no extra seeding here.
    let html;
    assert.doesNotThrow(() => {
      html = screen.render(state, proxyCtx);
    }, (err) => {
      throw new Error(`route '${route}' render() threw: ${err && err.message}`);
    });
    assert.strictEqual(typeof html, 'string', `route '${route}' render() must return an HTML string`);
  }
});

test('(c) every settings sub-section renders under enforcement — closes the adversarial-verifier hole', async () => {
  // The 2-W3 adversarial pass proved test (b) only ever rendered the default
  // 'personas' section: flipping settingsSection to 'health' threw on
  // undeclared reads because the rehomed connections/health sections' keys
  // were missing from settings' own declaration. This sweep renders EVERY
  // section through the same allow-list so that hole can never reopen.
  const { SETTINGS_SECTIONS } = await import(rendererUrl('state/index.js'));
  const screen = getScreen('settings');
  const { ctxKeys } = getScreenMeta('settings');
  const allowedKeys = [...GLOBAL_CTX_KEYS, ...ctxKeys];
  const prev = state.settingsSection;
  try {
    for (const section of SETTINGS_SECTIONS) {
      state.settingsSection = section;
      const rawCtx = buildCtx(state, buildLocals());
      const proxyCtx = makeEnforcingProxy(rawCtx, allowedKeys, `settings/${section}`);
      let html;
      assert.doesNotThrow(() => {
        html = screen.render(state, proxyCtx);
      }, (err) => {
        throw new Error(`settings section '${section}' threw: ${err && err.message}`);
      });
      assert.strictEqual(typeof html, 'string', `settings section '${section}' must return HTML`);
    }
  } finally {
    state.settingsSection = prev;
  }
});

test('(c2) Settings › Account renders BOTH master-switch states under enforcement — the enable control is not a dead control', () => {
  // The same hole test (c) closed for sections, reopened one level down. With
  // the pristine boot state `cloudIdentity` is null, so the Account section
  // returns its "reading this Mac's cloud identity…" placeholder and test (c)
  // never reaches a single control on that surface. The 1.0.2 master-switch
  // toggle (owner ruling FU-SY-9 step 6, 2026-08-10) lives in exactly that
  // unreached region, and it is the ONE control a teammate's Mac needs before
  // anything else on the screen can work — so both of its states render here,
  // under the same allow-list, with the same enforcing proxy.
  //
  // ── PORTED TO THE V5 CHASSIS (merge of claude/internal-stage0, 2026-08-22) ──
  // This test arrived written against the LEGACY Settings body: it drove
  // `state.settingsSection = 'account'` and relied on that key resolving a
  // section out of screens/settings/index.js's SECTIONS map. That body has been
  // unreachable since `stateInit.settingsView` was flipped to 'rail' — the live
  // chassis resolves its open section from `state.settingsSectionId` against
  // the rail's own table (screens/settings/rail.js). Driving the legacy key
  // would have rendered the DEFAULT section eleven times and asserted nothing
  // about Account at all, which is the "green test, unrendered surface" failure
  // this file exists to prevent.
  //
  // So the mechanism is the live one, and the assertion is unchanged: the
  // master switch must be in the HTML in both states. That also makes this test
  // the enforcement of the port itself — delete the rail item or the section
  // wrapper and this goes red rather than quietly passing.
  const screen = getScreen('settings');
  const { ctxKeys } = getScreenMeta('settings');
  const allowedKeys = [...GLOBAL_CTX_KEYS, ...ctxKeys];
  const identityVM = (over) => ({
    available: true,
    enabled: true,
    configKnown: true,
    signedIn: false,
    email: null,
    uid: null,
    signedInAt: null,
    established: false,
    orgId: null,
    deviceRowId: null,
    installId: null,
    deviceId: null,
    adminWriterDeviceId: null,
    isWriter: false,
    legacySessionPresent: false,
    encryptionAvailable: true,
    config: { ok: true, reason: 'ok' },
    wiring: { orgId: null, deviceId: null, installId: null, adminWriterDeviceId: null },
    schemaVersion: 1,
    ...over,
  });
  const prevSectionId = state.settingsSectionId;
  const prevIdentity = state.cloudIdentity;
  try {
    state.settingsSectionId = 'account';
    for (const [label, vm] of [
      ['switched ON', identityVM({ enabled: true })],
      ['switched OFF', identityVM({
        enabled: false,
        configKnown: false,
        disabledReason: { code: 'E_INAPP_SYNC_DISABLED', message: 'In-app sync is turned off on this Mac.' },
      })],
    ]) {
      state.cloudIdentity = vm;
      const rawCtx = buildCtx(state, buildLocals());
      const proxyCtx = makeEnforcingProxy(rawCtx, allowedKeys, `settings/account (${label})`);
      let html;
      assert.doesNotThrow(() => {
        html = screen.render(state, proxyCtx);
      }, (err) => {
        throw new Error(`settings/account (${label}) threw: ${err && err.message}`);
      });
      assert.strictEqual(typeof html, 'string');
      // The chassis really opened THIS section — not the default one under a
      // different name (the unit-8 wrong-screen failure, one level down).
      // 2026-09-25 optimize-16 w1a: `account` resolves to the Team page
      // (screens/settings/alias.js); the Account panel is on it.
      assert.ok(
        html.includes('data-section="team"') && html.includes('data-panel="ac-account"'),
        `settings/account (${label}) did not render the Account panel through the rail chassis`,
      );
      assert.ok(
        html.includes('data-action="identity-sync-switch"'),
        `settings/account (${label}) must render the master-switch control`,
      );
    }
  } finally {
    state.settingsSectionId = prevSectionId;
    state.cloudIdentity = prevIdentity;
  }
});

// (d) Data screen populated fixture — REMOVED at U1.1 (audit F-00 / D1),
// recorded here rather than silently dropped, in the same style as the (e)
// Explore removal note below.
//
// The test seeded a realistic loadDataOverview()-shaped VM onto state.data and
// rendered the Data screen through the registry across its five section pills
// (overview/collect/sync/export/health) under the enforcing ctx proxy, pinning
// that the coverage heat-strip, gap chips and History Vault branches all ran
// with no undeclared ctx read.
//
// It cannot run any more, and not because its subject changed: U1.1 removes
// `import './data/index.js'` from screens/index.js, so getScreen('data')
// returns undefined and there is no registered screen to render. That
// unregistration IS the de-routing (audit F-00) — Data is unreachable at every
// layer, fail-closed.
//
// NOT a coverage regression that needs replacing: screens/data/** still has
// its own direct tests (tests/data-screen.test.js and friends import the
// module by path rather than through the registry), so the render branches
// this test exercised are still exercised. What is gone is the REGISTRY-level
// enforcement of a screen that is no longer in the registry.
//
// U1.1b deletes screens/data/** outright; that unit removes the remaining
// direct-import tests with it.

// (e) Explore screen populated fixture — REMOVED, 2026-08-18 (FR-14-TESTS,
// SD-U50-1 equal-strength transcription). This test rendered Explore through
// `ctx.exploreMode` ('overlay'/'multiples'/'ranked'/'compare') and asserted
// the RETAINED series-builder's own markup under enforcement: the saved-view
// row, the chartSeries legend, the muted-metric chip, the open Lens value
// + provenance row, the small-multiples grid, the ranked-delta list, compare
// mode's recomposed root, and the computed correlation shelf. FR-14-CODE
// (2026-08-18) deleted that entire region — `renderBuilderBody` and its ~24
// helpers — from `screens/explore/view.js` (SD-U50-1 CLOSED entry,
// SCOPE-DEBT.md): `renderExploreView` no longer reads `ctx.exploreMode` (or
// any of `exploreConfig`/`exploreSavedViews`/`exploreHiddenPlatforms`/
// `explorePickerOpen`/`exploreSaveOpen`/`explorePinnedIds`/`exploreShelf`/
// `exploreRankedMetric`/`ctx.compare`) at all — it renders only the ported
// chassis (the two segments + the question bar + the family
// canvas/evidence-rail grid, keyed off `ctx.exploreSeg`/`ctx.exploreFamily`).
// Every assertion this test made was about that deleted surface; none had a
// surviving counterpart to transcribe onto (L1 — port, do not redesign: the
// mandatory-populated-fixture REQUIREMENT survives structurally in this
// file's other lettered tests, e.g. (f)/(i)/(j)/(k) below, but authoring a
// NEW enforcement fixture for Explore's current chassis is new coverage, not
// a transcription of this one, and is out of this unit's scope). Reverting
// (deleting) is the only way this test's own assertions could pass again —
// the FR-14-CODE closeout report frames exactly this class of red as
// "expected, not a defect." Explore's populated state still renders and is
// still exercised elsewhere under enforcement: `tests/interaction-contract.js`'s
// `renderPopulatedExplore()` fixture (part of its 10-route sweep) and
// `tests/qa-followup-wave.test.js` / `tests/signal-layer.test.js` /
// `tests/trends-defect-fixes.test.js` each cover a piece of the current
// chassis directly (see this same commit's edits to those files).

test('(f) Today screen populated fixture renders under enforcement — the customizable widget board (U-20/U-90, THE TODAY SWAP)', async () => {
  // U-91 (W4) — TRANSCRIBED FROM THE RETIRED BRIEFING TODAY, AT EQUAL STRENGTH.
  //
  // This test used to be `(h)`, and it swept the briefing Today's three
  // SUB-TABS (Signals · Briefing · Goals) plus its subbar(ctx) selector. The
  // U-20/U-90 swap (U20-SWAP-RECIPE.md §5) DELETES that whole surface —
  // renderTodayView, signals.js, briefing.js, goals.js, SECTIONS, the subbar
  // hook and loadTodayVM — and replaces it with the customizable widget board
  // at the same route. The two Timeline populated fixtures that sat between
  // test (e) and this one, `(f)` and `(g)`, are deleted outright: RUL-07 kills
  // Timeline from the IA, screens/timeline/** no longer exists, and a fixture
  // for a screen that cannot be registered is not a gate. This test takes over
  // the `(f)` letter so the sequence stays contiguous.
  //
  // The BAR IS UNCHANGED, and that is the point of transcribing rather than
  // deleting: Today's data-bearing branches must still render under the SAME
  // enforcing ctx proxy at least once (DESIGN-SPEC §6), not just the
  // pristine/empty state that test (b) already covers. What changed is which
  // branches those are — a populated board (a resolved workspace, the ratified
  // default widget set, the two status pills, the alarm rail) and its EDITING
  // branch (the dock), instead of three sub-tab bodies.
  const screen = getScreen('today');
  assert.ok(screen, "'today' must be registered via screens/index.js for this test to be meaningful");
  const { ctxKeys, stateInit } = getScreenMeta('today');
  // The swap's own declaration, pinned EXACTLY (deepEqual, not "includes"):
  // the board reads NOTHING off ctx. It renders from state.todayBoard plus the
  // board runtime's own snapshot, so an empty ctxKeys list is a real claim —
  // the moment a board body starts reading a ctx key, this fails and the key
  // has to be declared.
  // 2026-09-24 optimize-16: the new-goal sheet (goal-form.js) is the one body
  // that reads ctx — exactly the goal write-flow's five fields, declared.
  assert.deepEqual(ctxKeys, ['goalFormOpen', 'goalFormType', 'goalFormDraft', 'goalFormBusy', 'goalFormError'],
    'the board declares only the goal write-flow keys — everything else renders from state.todayBoard + boardSnapshot()');
  assert.deepEqual(Object.keys(stateInit), ['todayBoard'], 'the board declares exactly its own state field');
  // The retired sub-tab rail: the briefing Today shipped a subbar(ctx) selector
  // that app.js called with the shared ctx right after render. The board is ONE
  // page with no sections, so the hook must be gone — a leftover subbar would
  // paint a section rail over a screen that has no sections.
  assert.strictEqual(screen.subbar, undefined, 'the retired Signals/Briefing/Goals sub-tab rail is gone with the briefing Today');

  const allowedKeys = [...GLOBAL_CTX_KEYS, ...ctxKeys];
  const { initBoard, boardSnapshot, boardActions } = await import(rendererUrl('screens/today/handlers.js'));
  const prevBoard = state.todayBoard;
  const prevRoute = state.route;
  const prevArtistId = state.activeArtistId;
  try {
    state.route = 'today';
    state.activeArtistId = 'artist-1';
    // A loadTodayBoardVM()-shaped VM: one resolved workspace, a real dataset
    // date, and the two device-local facts the status pills read. `integrity`
    // is the `{gate}` shape (SD-U20-4) and `advisory.days` is null (SD-U20-5) —
    // both DELIBERATELY the honest-unknown forms, because those are the states
    // this build actually produces and a fixture that fed them real numbers
    // would gate markup the app cannot reach.
    const vm = {
      artists: [{ id: 'artist-1', name: 'Elias Thorne III' }],
      datasetDate: '2026-07-06',
      workspaceName: 'Elias Thorne III',
      findings: { tierGraded: false, passRan: false },
      integrity: { gate: 'unpaired' },
      advisory: { days: null },
      // 2026-09-27 optimize-16 today: a loadTodayBriefVM()-shaped fixture, so
      // the brief sections (which the route's own load() composes and
      // publishes onto state.todayBoard.brief, adapters/today-brief-adapter.js)
      // render under the SAME enforcing proxy this test already exercises the
      // board under. `roster.state: 'empty'` and `whatChanged.top: null` pick
      // the honest-empty branch of each section deliberately — this fixture
      // is proving the sections render and read no undeclared ctx key, not
      // exercising every data-bearing branch inside them.
      brief: {
        masthead: { line: 'Week ending Thu Sep 24', leadText: '1 unusual move · 2 things missing', sinceLastSeen: null },
        mastheadArtist: null,
        coverage: { summary: { text: 'Coverage summary text.' }, chips: [] },
        missing: [],
        whatChanged: { top: null, more: [], also: [], moreCount: 0 },
        needsYou: {
          captureNext: [], pitchesWaiting: [], goalsOffPace: [], openTasks: [], results: [],
          emptyFooter: 'No goals or open tasks',
        },
        roster: { state: 'empty' },
      },
    };
    // The board runtime is module state by design (handlers.js's own header
    // says so), so a populated render needs the same two calls the route's
    // load() makes: resolve the workspace, then hand the VM to render.
    initBoard(vm);
    // W4-CLOSE2 — THE WORKAROUND THAT USED TO LIVE HERE IS GONE, AND THAT IS
    // THE POINT. U-91 recorded (and worked around, out-of-lane) a real
    // staleness bug: `boardSnapshot()`'s pack cache is keyed ONLY on column
    // count, so test (b) above — which renders 'today' on its pristine
    // `state.todayBoard === null` and therefore calls `boardSnapshot()`
    // unconditionally — cached an EMPTY pack at cols=4 before this test's
    // `initBoard()` placed a single real item. `initBoard()` did not
    // invalidate it, so this fixture rendered 14 items into an empty
    // `packed.placed` and drew NOTHING. That is the same defect as the
    // night's live "empty Today board" finding.
    //
    // It is FIXED at screens/today/handlers.js's `invalidatePack()`, which
    // `initBoard()` now calls on every path. So this test takes the app's own
    // path — `initBoard(vm)` and nothing else — and the two hand-written
    // `_BOARD.packed = null` / `_BOARD.lastCols = null` lines are removed
    // rather than left as a permanent mask over a fixed bug. The regression
    // itself is pinned directly in tests/today-screen.test.js ("initBoard():
    // a populated roster arriving AFTER an empty one packs every item").
    state.todayBoard = vm;

    const renderBoard = (label) => {
      const rawCtx = buildCtx(state, buildLocals());
      const proxyCtx = makeEnforcingProxy(rawCtx, allowedKeys, 'today');
      let html;
      assert.doesNotThrow(() => {
        html = screen.render(state, proxyCtx);
      }, (err) => {
        throw new Error(`route 'today' (populated board fixture, ${label}) threw: ${err && err.message}`);
      });
      assert.strictEqual(typeof html, 'string', "route 'today' render() must return an HTML string");
      return html;
    };

    // ── VIEW MODE ────────────────────────────────────────────────────────────
    const html = renderBoard('view mode');
    assert.ok(html.includes('id="sa-board-page"'), 'renders the board page shell');
    // 2026-09-27 optimize-16 today: THE KICKER PILLS ROW IS CUT (owner-approved
    // Today-brief mock, part A) — `boardKickerText`/`healthPillHTML` are kept
    // exported for tests/popover machinery, but this page no longer renders
    // them as a header row, so the dataset-date/workspace-name/status-pill
    // text this test used to pin here no longer appears at all.
    assert.ok(!html.includes('id="statuspills"'), 'the retired status-pill row is gone with the kicker');
    // 1.9 Plan D Task 13: the brief band is gone. The page opens with ONE
    // head (pageHead: the week's own line verbatim, Edit widgets and Present
    // in its action slot) ahead of the board; the desk tiles carry the rest.
    assert.ok(html.includes('<header class="pa-head">'), 'the page head renders');
    assert.ok(html.includes('Week ending Thu Sep 24'), 'the head prints the read model\'s own week line verbatim');
    assert.ok(!/tb-masthead|tb-brief|class="tb-changed"|class="tb-needs"|class="tb-roster"|tb-coverage/.test(html), 'the retired brief band is not drawn');
    assert.ok(html.includes('id="editbtn" type="button" data-action="edit" aria-pressed="false"'), 'view mode offers Edit Widgets, unpressed');
    assert.ok(html.includes('>Edit widgets</button>'), 'the edit control reads "Edit widgets" in view mode');
    assert.ok(!html.includes('board-page editing'), 'view mode is not the editing branch');
    // THE BOARD IS AN ISLAND (core/islands.js) — its onAdopt hook is the one
    // post-render seam that re-binds the pointer gesture, so losing the island
    // attributes silently kills drag on every re-render.
    assert.ok(html.includes('data-island="today-board" data-island-id="today-board"'), 'the board grid is an island so its onAdopt seam fires every render');
    assert.ok(html.includes('style="--cols:4"'), 'the grid publishes its column count to CSS');
    // SD-U03-7: the artifact's in-body artist switcher is RETIRED — the island
    // chrome's workspace capsule owns those ids now. Two switchers would mean
    // duplicate #wsbtn/#wsmenu ids in one document.
    assert.ok(!html.includes('id="wsbtn"'), 'the board does not render a second artist switcher (the chrome capsule owns #wsbtn)');
    assert.ok(!html.includes('id="wsmenu"'), 'the board does not render a second artist menu (the chrome capsule owns #wsmenu)');

    // Density: every PLACED item draws exactly one card, and the ratified
    // default board is 3 widgets (L3 — the artifact's count is the floor, so
    // it is pinned exactly and a change to it is a conscious edit here).
    // 2026-09-27 optimize-16 widgets: cut from 9 to 3 — the three designed
    // kinds (Streams, Release, Posts) each absorb several of the old nine
    // (board.js DEFAULT_LAYOUT; migration.js KIND_MAP).
    // 1.9 Plan D, Today Task 12 (controller ruling 5): a fresh board is the
    // eight desk tiles; Release, Streams and Posts stay in the dock.
    const snap = boardSnapshot();
    assert.strictEqual(snap.ready, true, 'a resolved workspace makes the board ready');
    assert.strictEqual(snap.items.length, 8, 'the ratified default board places the 8 desk tiles');
    // U-91: counted on `class="wcard" data-wid="` — a PLACED card's own exact
    // markup (board.js:557) — not the bare `class="wcard"` string. The dock's
    // live-gallery tray previews (dock.js's `previewHTML`) deliberately reuse
    // the identical `wcard` class for the identical card chrome (the whole
    // point of the "real widget, not a screenshot" rule) but carry NO
    // `data-wid` — dock.js's own comment: "no `data-wid` (nothing in the dock
    // may answer a board query)". A bare-class count is a false floor: it only
    // stayed 14 in VIEW mode because the dock is unmounted there, and inflates
    // the moment editing mode opens the tray (39 counted live, 25 of them
    // preview rows) — a real assertion, not a softened one; it counts the
    // SAME exact literal, scoped to the one attribute that actually
    // distinguishes a placed board card from a catalogue preview.
    // 2026-09-24 optimize-16: in VIEW mode a card whose body is only an empty
    // statement folds into the one Quiet row, listed by name — so every placed
    // item is EITHER a card OR a quiet line, never both and never neither.
    assert.strictEqual(
      (html.match(/class="wcard" data-wid="/g) || []).length
        + (html.match(/class="quiet-item" data-wid="/g) || []).length, snap.items.length,
      'every placed item draws exactly one card or one quiet line — none dropped, none duplicated',
    );
    // 2026-09-27 optimize-16 widgets: `digest`/`quiet-gainers` are both gone
    // from the stock board — `release` now leads the 3-widget DEFAULT_LAYOUT
    // (board.js), so it is the literal this test pins. The instance-id/
    // template-id PAIRING this assertion checks is unchanged.
    // 1.9 Plan D, Today Task 12: the desk leads the default board, so the
    // first placed item (desk-streams) is the literal pinned here.
    assert.strictEqual(snap.items[0].tpl, 'desk-streams');
    assert.ok(html.includes('data-wid="' + snap.items[0].iid + '" data-tpl="desk-streams"'), 'a placed widget carries its instance id and template id');

    // ── EDITING MODE ─────────────────────────────────────────────────────────
    // The second data-bearing branch: `edit` flips the runtime, and the page
    // grows the dock. Dispatched through the REGISTERED route action, not by
    // poking module state, so the verb itself is under test too.
    boardActions.edit({ dataset: {} }, {}, 'click');
    const editHtml = renderBoard('editing mode');
    assert.strictEqual(boardSnapshot().editing, true, "the route-scoped 'edit' verb flips the board into editing");
    assert.ok(editHtml.includes('board-page editing'), 'editing mode carries the editing page class');
    assert.ok(editHtml.includes('id="editbtn" type="button" data-action="edit" aria-pressed="true"'), 'editing mode reports itself pressed');
    assert.ok(editHtml.includes('>Done</button>'), 'the edit control reads "Done" while editing');
    assert.ok(editHtml.includes('id="dock"'), 'editing mode renders the widget dock');
    // Same discriminator as the view-mode count above — editing mode also
    // mounts the dock's tray, whose preview cards share the `wcard` class but
    // never `data-wid`, so the placed-card count must stay scoped to it here
    // too or the tray's own rows get counted as board cards.
    assert.strictEqual(
      (editHtml.match(/class="wcard" data-wid="/g) || []).length, snap.items.length,
      'entering editing mode neither adds nor drops a card',
    );
    boardActions.edit({ dataset: {} }, {}, 'click');
    assert.strictEqual(boardSnapshot().editing, false, "the 'edit' verb toggles back out of editing");
  } finally {
    state.todayBoard = prevBoard;
    state.route = prevRoute;
    state.activeArtistId = prevArtistId;
  }
});
test('(i) Music screen populated fixture renders under enforcement — cards mode, compact mode, war-room mode, and the Pitch Desk (S5-M1/S5-M2/TASK 3-PITCHDESK, D4/D2-A)', () => {
  // Mandatory populated fixture per DESIGN-SPEC §6, extended for S5-M1: test
  // (b) only ever exercises Music's PRISTINE state (state.discography ===
  // null, catalogViewMode defaulted), which never reaches the momentum-card
  // grid or the verbatim compact table. This seeds a realistic
  // loadDiscographyVM()-shaped VM (one release with latestSources for the
  // provenance glyph) and sweeps BOTH catalogViewMode branches under the
  // SAME enforcing proxy tests/music-screen.test.js's own bespoke version
  // uses — kept here too so this file's generic per-route sweep can never
  // silently regress to only ever covering Music's pristine/default state.
  // S7-A3: the collapsed "Audience — moving to the Audience surface" card
  // (state.catalogAudienceOpen, vm.discovery/demographics/geo) is RETIRED —
  // that data now lives on the real Audience surface (screens/audience/**);
  // this fixture no longer seeds or asserts it.
  // S5-M2 EXTENSION: also sweeps the Release section in war-room mode
  // (state.releaseWarRoom = true) under the SAME enforcing proxy, so the
  // dense 2×3 grid's ctx reads are pinned too — mandatory per this wave's
  // brief ("Extend fixture: war-room mode under enforcement").
  // S5-M3 EXTENSION: also sweeps the Pitching section with a POPULATED
  // ctx.pitchRoi VM (curators/aging/bySong all non-empty) under the SAME
  // enforcing proxy, so the ROI ledger's ctx reads are pinned too —
  // mandatory per this wave's brief ("Extend fixture: pitching section +
  // populated ROI under enforcement").
  const screen = getScreen('music');
  assert.ok(screen, "'music' must be registered via screens/index.js for this test to be meaningful");
  const { ctxKeys } = getScreenMeta('music');
  const allowedKeys = [...GLOBAL_CTX_KEYS, ...ctxKeys];
  const prevDiscography = state.discography;
  const prevRoute = state.route;
  const prevArtistId = state.activeArtistId;
  const prevMusicSection = state.musicSection;
  const prevCatalogViewMode = state.catalogViewMode;
  const prevCurrentReleaseId = state.currentReleaseId;
  const prevReleaseDetailPage = state.releaseDetailPage;
  const prevReleaseWarRoom = state.releaseWarRoom;
  const prevComparablePeriods = state.comparablePeriods;
  // S5-M3 (ledger A2 + curator CRM board A6): Pitching section + populated
  // ROI ledger under the SAME enforcement — mandatory per this wave's brief
  // ("Extend fixture: pitching section + populated ROI under enforcement").
  const prevPlaylisting = state.playlisting;
  const prevPitchRoi = state.pitchRoi;
  const prevPitchRoiCuratorsExpanded = state.pitchRoiCuratorsExpanded;
  const prevMusicPitchScope = state.musicPitchScope;
  try {
    state.route = 'music';
    state.activeArtistId = 'artist-1';
    state.musicSection = 'catalog';
    state.currentReleaseId = null;
    state.discography = {
      summary: [
        { label: 'Catalog streams', value: '275,927', delta: '+5,594 this week (+2.1%)', deltaTone: 'pos', spark: [255, 259, 262, 266, 270, 276], releaseId: null },
      ],
      sourceMix: [{ platformKey: 'spotify', name: 'Spotify', hue: 145, total: 200000, pct: 100 }],
      releases: [
        {
          id: 'rel-1', title: 'Midnight EP', releaseType: 'EP', releaseDate: '2025-09-01',
          meta: 'EP · 2025', total: '106,698', totalNum: 106698, week: '+1.3%', weekTone: 'pos',
          sources: ['spotify'], latestSources: { spotify: 'api' }, spark: [100, 102, 104, 106], artworkUrl: null,
        },
      ],
      coverage: null,
      streamingFreshness: null,
    };
    for (const mode of ['cards', 'compact']) {
      state.catalogViewMode = mode;
      const rawCtx = buildCtx(state, buildLocals());
      const proxyCtx = makeEnforcingProxy(rawCtx, allowedKeys, `music/catalog/${mode}`);
      let html;
      assert.doesNotThrow(() => {
        html = screen.render(state, proxyCtx);
      }, (err) => {
        throw new Error(`music catalogViewMode '${mode}' (populated fixture) threw: ${err && err.message}`);
      });
      assert.strictEqual(typeof html, 'string', `music catalogViewMode '${mode}' render() must return an HTML string`);
      assert.ok(html.includes('Midnight EP'), `catalogViewMode '${mode}' must render the release`);
      if (mode === 'cards') {
        // 2026-09-25 optimize-16 w2a1 (u24): 'cards' is the Catalog REPORT now
        // (DESIGN-1.6 §5.4); the momentum-card grid and its provenance glyphs
        // are retired. This fixture carries no Spotify readings, so the report
        // states that and still lists every release as a link.
        assert.ok(html.includes('class="catr"') && !html.includes('mc-grid'),
          'cards mode must render the Catalog report, never the retired momentum grid');
      } else {
        // AMENDED (U2.4, audit "Compact residue"; director ruling). Retired
        // assertion, verbatim:
        //   // V5 TASK 3-CATALOG (overnight-shell unit 3): the verbatim table now
        //   // lives inside a flat section() carrying a stable
        //   // `data-recompose="catalog-releases"` marker (the _recompose-catalog.js
        //   // slice point) instead of the retired `.disc-releases-card`.
        //   assert.ok(html.includes('data-recompose="catalog-releases"'), 'compact mode must render the verbatim discography table');
        //
        // It pinned exactly the composition the audit calls migration residue:
        // the compact branch re-mounting the pre-merge Discography Releases
        // section verbatim inside the workbench's centre pane. Compact is now
        // the workbench's own dense listing (screens/music/catalog-compact.js).
        // The replacement asserts BOTH halves — the new listing mounted AND the
        // retired marker is gone — so it is strictly stronger than the old pin.
        // 2026-09-27 optimize-16: the release grid (catgr) is now the default
        // browsing view, with the dense listing (mus-clist) as the explicit
        // List option — either is fine here; the retired marker must not be.
        assert.ok((html.includes('catgr') || html.includes('mus-clist')) && !html.includes('data-recompose="catalog-releases"'),
          'compact mode must render the release grid or the workbench dense listing, and never the retired legacy Releases section');
      }
    }

    // S5-M2: Release section, war-room mode ON, under the same enforcement.
    state.musicSection = 'release';
    state.currentReleaseId = 'rel-1';
    state.releaseWarRoom = true;
    state.releaseDetailPage = {
      id: 'rel-1',
      title: 'Midnight EP',
      releaseDate: '2026-07-05',
      daysSinceRelease: 3,
      warRoomEligible: true,
      lastSyncedAgo: '4h ago',
      table: [{ platformKey: 'spotify', name: 'Spotify', total: '12,400', week: '+1,200', weekTone: 'pos' }],
      total: { total: '12,400', week: '+1,200', weekTone: 'pos' },
      chart: {
        hasData: true,
        xLabels: ['Jul 5', 'Jul 6'],
        yMax: 100,
        yTicks: [0, 50, 100],
        series: [{ platformKey: 'spotify', name: 'Spotify', hidden: false, points: [100, 200] }],
      },
      insights: { available: true, playlists: [{ name: 'Fresh Finds', streams: 4200 }], sources: [{ source: 'algorithmic', percentage: 62 }], engagement: null },
      releaseSources: { available: false, categories: [], topSources: [] },
      placements: [],
    };
    const rawCtxWarRoom = buildCtx(state, buildLocals());
    const proxyCtxWarRoom = makeEnforcingProxy(rawCtxWarRoom, allowedKeys, 'music/release/war-room');
    let warRoomHtml;
    assert.doesNotThrow(() => {
      warRoomHtml = screen.render(state, proxyCtxWarRoom);
    }, (err) => {
      throw new Error(`music war-room mode (populated fixture) threw: ${err && err.message}`);
    });
    assert.strictEqual(typeof warRoomHtml, 'string', 'music war-room mode render() must return an HTML string');
    // 2026-09-27 optimize-16 w2c (unit 2.3): the war room is retired from the
    // Release route (DESIGN-1.6 §1.5); with releaseWarRoom still true the
    // route renders the release page, under the same enforcement.
    assert.ok(!warRoomHtml.includes('wr-grid') && warRoomHtml.includes('class="rp"'), 'the release page renders, never the retired war-room grid');
    assert.ok(warRoomHtml.includes('Midnight EP'), 'the release page renders the release title');

    // TASK 3-PITCHDESK: the standalone Pitch-ROI ledger module is RETIRED —
    // the Pitch Desk is now ONE view built from the SCOPE-filtered playlisting
    // submissions (funnel/curators/kanban/bySong all derive from
    // state.playlisting.submissions via pitching/compute.js now, not from a
    // separate ledger VM). state.pitchRoi survives ONLY as the source for the
    // "By song" section's popularity/shared join (a static per-song read
    // model, matched by normalized track title — see pitching/view.js's
    // _bySongPopularityIndex). One real submission row (curator/track
    // matching the pitchRoi bySong entry below) exercises the story/curators/
    // bySong/log sections all under the same enforcing proxy.
    state.musicSection = 'pitching';
    state.playlisting = {
      summary: [
        { label: 'Total pitched', value: '1', sub: null },
        { label: 'Acceptance rate', value: '100.0%', sub: '1/1' },
        { label: 'Placements', value: '1', sub: null },
      ],
      funnel: { submitted: 1, responded: 1, accepted: 1, pending: 0 },
      filters: { statuses: ['accepted'], platforms: ['submithub'] },
      submissions: [{
        id: 'sub-1', curator: 'DJ Nova', playlist: 'Fresh Finds', playlistUrl: '',
        playlistSaves: null, curatorEmail: '', commentLink: '',
        platformKey: 'submithub', platformName: 'SubmitHub',
        statusKey: 'accepted', statusLabel: 'Accepted', statusTone: 'pos',
        pitchType: '', track: 'Midnight Run', trackKey: 'midnight run',
        datePitched: '2026-06-01', dateResolved: '2026-06-05', dateIsResolved: false,
        feedback: '', creditsNum: null, credits: '—', source: 'extension', sourceBadge: null,
      }],
    };
    state.pitchRoi = {
      hasAnyPitches: true,
      funnel: { submitted: 10, pending: 3, accepted: 5, rejected: 2, acceptRatePct: 71.4, perPlatform: [] },
      costs: { creditsSpentLabel: '20 credits', creditsRefundedLabel: null, costPerAcceptanceLabel: '4 credits' },
      curators: [{ name: 'DJ Nova', pitches: 5, accepted: 3, rejected: 1, pending: 1, acceptRatePct: 75, lastOutcomeLabel: '2d ago', platforms: ['submithub'] }],
      aging: [{ trackTitle: 'Midnight Run', curator: 'DJ Nova', platform: 'submithub', datePitchedLabel: '20d ago', ageDays: 20, ageLabel: '20d', warnTone: true }],
      bySong: [{ platformKey: 'submithub', slug: 'midnight-run', trackTitle: 'Midnight Run', artistName: 'Elias Thorne III', popularityScore: 42, popularityThreshold: 50, totalCreditsLabel: '12 credits', refundedCreditsLabel: null, approvedCount: 3, approvalPct: 60, recipients: 5, responses: 5, shared: 2, genres: ['house'] }],
    };
    state.pitchRoiCuratorsExpanded = false;
    // U2.4 / OWNER GATE G4 (director ruling): ONE pitching scope renders at a
    // time, behind an explicit release⇄catalog switch — the release-scoped
    // surface is no longer stacked above the catalog-wide Pitch Desk. This
    // fixture carries BOTH a release detail and a playlisting VM, so the
    // view's default scope resolves to 'release'. Pinning the scope to
    // 'catalog' here keeps every Pitch Desk assertion below on its ORIGINAL
    // subject, unchanged — this is the fixture stating which scope it is
    // exercising, not a weakening of what it checks.
    state.musicPitchScope = 'catalog';
    const rawCtxPitching = buildCtx(state, buildLocals());
    const proxyCtxPitching = makeEnforcingProxy(rawCtxPitching, allowedKeys, 'music/pitching');
    let pitchingHtml;
    assert.doesNotThrow(() => {
      pitchingHtml = screen.render(state, proxyCtxPitching);
    }, (err) => {
      throw new Error(`music pitching section (populated ROI fixture) threw: ${err && err.message}`);
    });
    assert.strictEqual(typeof pitchingHtml, 'string', 'music pitching section render() must return an HTML string');
    // 2026-09-25 optimize-16 w2b1 (u25): Pitching is ONE screen, Follow-ups |
    // Curators | Log (DESIGN-1.6 §5.4). The story / curators kanban / by-song
    // sections are retired; the Follow-ups lanes render under the same
    // enforcing proxy, and the fixture's pitch reaches them.
    assert.ok(pitchingHtml.includes('class="page ptc"'), 'pitching section must render the 1.6 Pitching screen');
    assert.ok(pitchingHtml.includes('ptc-lane--await') && pitchingHtml.includes('ptc-lane--next') && pitchingHtml.includes('ptc-lane--out'), 'the three Follow-ups lanes render');
    assert.ok(pitchingHtml.includes('Fresh Finds'), 'the real submission row reaches Pitch next (an approving playlist)');
  } finally {
    state.discography = prevDiscography;
    state.route = prevRoute;
    state.activeArtistId = prevArtistId;
    state.musicSection = prevMusicSection;
    state.musicPitchScope = prevMusicPitchScope;
    state.catalogViewMode = prevCatalogViewMode;
    state.currentReleaseId = prevCurrentReleaseId;
    state.releaseDetailPage = prevReleaseDetailPage;
    state.releaseWarRoom = prevReleaseWarRoom;
    state.comparablePeriods = prevComparablePeriods;
    state.playlisting = prevPlaylisting;
    state.pitchRoi = prevPitchRoi;
    state.pitchRoiCuratorsExpanded = prevPitchRoiCuratorsExpanded;
  }
});


// (k) — the Audience populated fixture — is DELETED at U2.3 (audit F-32/F-23,
// owner gate G3). It rendered the standalone Audience screen THROUGH THE
// REGISTRY, and screens/index.js no longer registers that route, so the test
// could only ever fail or be rewritten into a tautology that asserts its own
// import. Same disposition U1.1 gave the Data and Admin populated fixtures
// directly above this file's own history.
//
// The coverage it carried did not evaporate: the screen's absence is now a
// REAL GATE in the boot-barrel test at the top of this file, and the render
// paths it exercised belong to a surface no user can reach. Explore's Audience
// segment — the surviving authority — has its own populated coverage in
// tests/explore-screen.test.js.
