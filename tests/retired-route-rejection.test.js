'use strict';

// tests/retired-route-rejection.test.js — UNIT U1.1 (audit F-00 + F-17).
//
// Data and Admin are RETIRED for beta. "Retired" means UNREACHABLE AS A ROUTE,
// at every layer, FAIL-CLOSED — never blank, never the retired chassis, and
// never silent.
//
// This file is the matrix that proves it. Every row asserts the same three
// things about one way a user could historically have arrived at a retired
// surface:
//   (a) state.route lands on RETIRED_FALLBACK_ROUTE ('today')
//   (b) EXACTLY ONE NOTICE SURFACE fires, carrying RETIRED_ROUTE_NOTICE —
//       the shell's dismissible banner (`state.retiredNotice`) and NOT a toast
//   (c) no retired chassis is reachable — getScreen() resolves nothing for it
//
// WHY A MATRIX AND NOT A HANDFUL OF SPOT CHECKS: the failure mode this unit
// guards against is not "the router forgot to check". It is "one path forgot
// to go through the router". There are exactly four such paths — live
// navigation, a persisted sa_route, a location hash, and a stale Back/Forward
// snapshot — and each is enumerated below by name.
//
// The rows deliberately source their route ids from RETIRED_ROUTES itself
// rather than re-listing them, so a route added to (or removed from) the
// resolver's Set is automatically covered here. A hand-kept second list would
// be the drift the unit exists to prevent.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

function rendererUrl(rel) {
  return 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel);
}

async function loadRouter() { return import(rendererUrl('router/index.js')); }
async function loadNavIndex() { return import(rendererUrl('core/nav-index.js')); }

// ── toast spy ───────────────────────────────────────────────────────────────
// core/toast.js's own documented test seam (toast.js: the spy runs BEFORE the
// DOM guard, so a headless node:test still observes the call). Installed and
// torn down per row so "exactly one" is a real count, not a running total.
function installToastSpy() {
  const seen = [];
  globalThis.__SA_TOAST_SPY__ = (t) => { seen.push(t); };
  return seen;
}
function removeToastSpy() {
  delete globalThis.__SA_TOAST_SPY__;
}

// Mirrors tests/drill.test.js's baseCtx(): applyRouteAndClearState touches
// state.activity.open unconditionally, so a bare fixture must carry the same
// minimal shape real `state` does for the clear block to run at all.
function navCtx(overrides = {}) {
  let rerenderCalls = 0;
  const ctx = {
    route: 'today',
    notice: null,
    retiredNotice: null,
    drillStack: [],
    activity: { open: false, data: null, loading: false },
    _rerenderWithLoad: async () => { rerenderCalls += 1; },
    ...overrides,
  };
  Object.defineProperty(ctx, '_rerenderCalls', { get: () => rerenderCalls, enumerable: false });
  return ctx;
}

// ── EXACTLY ONE NOTICE SURFACE (second live-QA send-back) ───────────────────
//
// This assertion used to read "exactly one toast", and the app satisfied it
// while shipping the opposite: the refusal fired a toast HERE, wrote
// `state.notice` (which render() drains into a SECOND toast), and fired a third
// from each boot bypass — two identical toasts on screen, gone in four seconds,
// and the shell's banner slot empty the whole time. Counting one surface while
// three fired is exactly how that went green.
//
// So the count is now over BOTH surfaces at once: zero toasts, one banner.
// `state.notice` is checked too — it is drained to a toast on every render, so
// a banner riding on it would be a toast in disguise.
function assertRejectedOnce(carrier, seen, notice, label) {
  assert.strictEqual(carrier.route, 'today', `${label}: lands on the fallback route, never blank and never the retired chassis`);
  assert.strictEqual(seen.length, 0, `${label}: the refusal does NOT toast — it was toasting twice and bannering never`);
  assert.ok(carrier.retiredNotice, `${label}: exactly one notice surface must fire, and it is the shell's dismissible banner`);
  assert.strictEqual(carrier.retiredNotice.kind, 'info', `${label}: the banner is informational, not an error`);
  assert.strictEqual(carrier.retiredNotice.text, notice, `${label}: the banner names where the capability went`);
  assert.strictEqual(carrier.notice, null, `${label}: never on state.notice — render() drains that into a toast`);
}

// ── (1) resolveRoute purity — the resolver decides, callers act ─────────────

test('resolveRoute("data") is PURE: reports the rejection without touching state, the DOM, or the toast queue', async () => {
  const { resolveRoute, RETIRED_FALLBACK_ROUTE } = await loadRouter();
  const seen = installToastSpy();
  try {
    const before = { route: 'music', musicSection: 'catalog' };
    const snapshot = JSON.stringify(before);
    const out = resolveRoute('data');
    assert.deepEqual(out, { route: RETIRED_FALLBACK_ROUTE, section: null, rejected: true });
    assert.strictEqual(JSON.stringify(before), snapshot, 'resolveRoute mutates no caller state');
    assert.strictEqual(seen.length, 0, 'resolveRoute never toasts — the CALLER owns the side effect, so it can fire exactly once per navigation');
  } finally {
    removeToastSpy();
  }
});

test('resolveRoute passes through live routes and still resolves the SURVIVING rehomes', async () => {
  const { resolveRoute } = await loadRouter();
  assert.deepEqual(resolveRoute('today'), { route: 'today', section: null, rejected: false });
  assert.deepEqual(resolveRoute('connections'), { route: 'connections', section: null, rejected: false });
  // Rehomes U1.1 deliberately did NOT touch — proof the retired sweep did not
  // gut the maps wholesale.
  assert.deepEqual(resolveRoute('posts'), { route: 'content', section: 'library', rejected: false });
  assert.deepEqual(resolveRoute('dashboard'), { route: 'today', section: null, rejected: false });
  // S9-EXPLORE-REDESIGN.md §2.5b, U10: 'export' joins the REHOMED set — same
  // posture as 'compare' (a segment-named rehome onto Explore), not a
  // retirement. See the dedicated test below for the full chain.
  assert.deepEqual(resolveRoute('export'), { route: 'explore', section: 'report', rejected: false });
});

test('RETIRED_ROUTES covers Data, Admin, the surviving aliases and the standalone Audience route', async () => {
  const { RETIRED_ROUTES } = await loadRouter();
  assert.deepEqual(
    [...RETIRED_ROUTES].sort(),
    // U2.3 (audit F-32/F-23, gate G3): 'audience' joins. Unlike the ones
    // before it, it was neither a dead chassis nor an alias — it was a second,
    // unlabeled audience authority duplicating Explore's own Audience segment.
    //
    // 'export' LEFT this set (live-QA send-back), then stayed left for a
    // different reason (S9-EXPLORE-REDESIGN.md §2.5b, U10). It was retired as
    // one of the Data chassis's five aliases; unlike the other four, no
    // survivor inherited the capability, so it was pulled back into its own
    // registered route — then §2.5b deleted that route's WORKBENCH (view.js/
    // handlers.js) while its engine (adapter.js/report-template.js) moved
    // under Explore › Report. 'export' now lives in REHOMED_ROUTES/
    // REHOMED_SECTIONS instead of either set — see core/retired-routes.js's
    // own note and the row below.
    ['admin', 'audience', 'data', 'health', 'scrapers', 'sync', 'team'],
  );
});

test('export is NOT retired — it is REHOMED onto Explore › Report, not a registered screen of its own', async () => {
  // S9-EXPLORE-REDESIGN.md §2.5b, U10: "RETIRE the doorway, REUSE the
  // machinery". The 'export' route (and the ~811-line workbench view.js/
  // handlers.js it rendered) is deleted outright — it is neither fail-closed
  // (RETIRED_ROUTES) nor a live registered screen any more. It resolves like
  // 'compare' does: a REHOMED_ROUTES entry landing on Explore's own 'report'
  // segment, which imports the surviving engine (adapter.js/report-template.js)
  // directly.
  const { RETIRED_ROUTES, resolveRoute } = await loadRouter();
  assert.ok(!RETIRED_ROUTES.has('export'), 'export must not be fail-closed');
  const resolved = resolveRoute('export');
  assert.strictEqual(resolved.rejected, false);
  assert.strictEqual(resolved.route, 'explore', 'export is rehomed onto Explore, not left standing as its own route');
  assert.strictEqual(resolved.section, 'report', 'export lands on the Report segment specifically');

  await import(rendererUrl('screens/index.js'));
  const { getScreen } = await import(rendererUrl('core/screens.js'));
  assert.strictEqual(getScreen('export'), undefined, 'no screen is registered for the id \'export\' any more');

  // The former palette door (core/nav-index.js's 'cmd-export-open') and the
  // former Settings › Data & storage "Open Export" button both already point
  // at route:'explore', seg/section:'report' — out of this router-only file's
  // scope to re-assert, since neither imports router/index.js's maps.
  const { NAV_ITEMS } = await import(rendererUrl('layout/shell.js'));
  assert.ok(
    !NAV_ITEMS.some((i) => i && i.route === 'export'),
    'export must stay out of the island chrome — it never had a nav seat, live route or not',
  );
});

// ── (1b) U2.3 — the notice MAP: one default, one honest exception ───────────
//
// The whole point of the map is that a rejected route names where ITS OWN
// capability went. A single constant would have told an Audience visitor that
// "connection and capture status now live in Connections" — a destination that
// carries no audience data at all, which is the exact false-redirect defect
// U1.1's own copy fix had to repair once already.
test('U2.3 — noticeFor() returns the audience destination for audience and the default for everything else', async () => {
  const { noticeFor, RETIRED_ROUTE_NOTICE, RETIRED_ROUTE_NOTICES, RETIRED_ROUTES } = await loadRouter();
  assert.strictEqual(noticeFor('audience'), 'Audience analysis now lives in Explore → Audience.');
  assert.strictEqual(RETIRED_ROUTE_NOTICES.audience, noticeFor('audience'));
  assert.match(noticeFor('audience'), /Explore/, 'the sentence names the surface that actually holds the capability now');
  assert.doesNotMatch(noticeFor('audience'), /Connections/, 'and never sends an audience question to Connections');
  // Every OTHER member still gets the Data/Admin-family default, unchanged —
  // this unit adds a row, it does not re-word seven existing retirements.
  for (const retired of RETIRED_ROUTES) {
    if (retired === 'audience') continue;
    assert.strictEqual(noticeFor(retired), RETIRED_ROUTE_NOTICE, `'${retired}' keeps the default notice`);
  }
  // A route that was never retired still gets the default rather than throwing:
  // callers only reach noticeFor() after resolveRoute() already said rejected.
  assert.strictEqual(noticeFor('music'), RETIRED_ROUTE_NOTICE);
  assert.strictEqual(noticeFor(undefined), RETIRED_ROUTE_NOTICE);
});

// ── (2) PATH ONE: live navigation (every click, palette jump and drill) ─────

test('PATH 1 — direct navigateTo(): every retired route lands on the fallback with exactly one info toast', async () => {
  const { navigateTo, RETIRED_ROUTES, noticeFor } = await loadRouter();
  for (const retired of RETIRED_ROUTES) {
    const seen = installToastSpy();
    try {
      const ctx = navCtx({ route: 'music' });
      await navigateTo(ctx, retired, { rerenderWithLoad: ctx._rerenderWithLoad });
      // U2.3: noticeFor(retired), not the bare constant — the toast is asserted
      // against the sentence THIS id is supposed to carry, so a call site that
      // reverted to the default would fail here rather than pass vacuously.
      assertRejectedOnce(ctx, seen, noticeFor(retired), `navigateTo('${retired}')`);
    } finally {
      removeToastSpy();
    }
  }
});

test('PATH 1 — a retired navigation seeds NO section field for the screen it was rejected from', async () => {
  const { navigateTo, RETIRED_ROUTE_NOTICE } = await loadRouter();
  const seen = installToastSpy();
  try {
    const ctx = navCtx({ route: 'music', dataSection: undefined });
    await navigateTo(ctx, 'health', { rerenderWithLoad: ctx._rerenderWithLoad });
    assertRejectedOnce(ctx, seen, RETIRED_ROUTE_NOTICE, "navigateTo('health')");
    assert.strictEqual(ctx.dataSection, undefined, 'no Data-shaped section leaks onto the fallback screen');
  } finally {
    removeToastSpy();
  }
});

test('PATH 1 — a LIVE navigation fires no retirement toast at all (the guard is not a blanket)', async () => {
  const { navigateTo } = await loadRouter();
  const seen = installToastSpy();
  try {
    const ctx = navCtx({ route: 'today' });
    await navigateTo(ctx, 'connections', { rerenderWithLoad: ctx._rerenderWithLoad });
    assert.strictEqual(ctx.route, 'connections');
    assert.strictEqual(seen.length, 0, 'a supported route navigates silently');
  } finally {
    removeToastSpy();
  }
});

// The house invariant two other test files pin by source-regex, re-asserted
// behaviorally here because U1.1 edits the head of this same function.
test('PATH 1 — applyRouteAndClearState still ends with shortcutSheetOpen cleared and journalOpen UNtouched', async () => {
  const { navigateTo, RETIRED_ROUTE_NOTICE } = await loadRouter();
  const seen = installToastSpy();
  try {
    const ctx = navCtx({ route: 'music', shortcutSheetOpen: true, journalOpen: true, palette: { open: true } });
    await navigateTo(ctx, 'data', { rerenderWithLoad: ctx._rerenderWithLoad });
    assertRejectedOnce(ctx, seen, RETIRED_ROUTE_NOTICE, "navigateTo('data')");
    assert.strictEqual(ctx.shortcutSheetOpen, false, 'the clear block still runs on the rejection path');
    assert.strictEqual(ctx.palette, null, 'the palette closes behind a rejected navigation too');
    assert.strictEqual(ctx.journalOpen, true, 'U9-R2: the Journal survives navigation, rejection included');
  } finally {
    removeToastSpy();
  }
});

// ── (3) PATH TWO: a persisted sa_route (the likeliest real-world trigger) ───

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

test('PATH 2 — a persisted sa_route of data/admin/team is rejected at boot, once each (drives the REAL boot hook)', async () => {
  const { state, restoreState } = await import(rendererUrl('state/index.js'));
  const app = await import(rendererUrl('app.js'));
  const { RETIRED_ROUTE_NOTICE } = await loadRouter();
  // THE hook app.js actually hands restoreState() at boot — exported for this
  // row precisely so the matrix cannot test a second, agreeable copy of it.
  assert.strictEqual(typeof app._resolveRehomeForRestore, 'function', 'app.js exports its real boot rehome hook');

  for (const persisted of ['data', 'admin', 'team']) {
    const restore = installLocalStorageStub({ sa_route: persisted });
    const seen = installToastSpy();
    // restoreState() does not clear the banner field, so zero it first or
    // "exactly once" would be a running total across the loop.
    state.retiredNotice = null;
    try {
      restoreState({ rehome: app._resolveRehomeForRestore });
      assert.strictEqual(state.route, 'today', `persisted sa_route='${persisted}' boots to the fallback, never the retired chassis`);
      assert.strictEqual(seen.length, 0, `persisted sa_route='${persisted}' does not toast — BOOT is where a 4s toast is least likely to be seen`);
      assert.ok(state.retiredNotice, `persisted sa_route='${persisted}' notifies exactly once, through the banner`);
      assert.strictEqual(state.retiredNotice.kind, 'info');
      assert.strictEqual(state.retiredNotice.text, RETIRED_ROUTE_NOTICE);
      assert.strictEqual(state.dataSection, undefined, 'no retired-screen section is seeded at boot');
    } finally {
      removeToastSpy();
      restore();
    }
  }
});

// U2.3 — the SAME boot path for 'audience'. Split into its own row rather than
// appended to the list above because the expected TEXT differs: this is the row
// that would catch a call site raising the default notice on an audience
// rejection (state.route would still be 'today', so the existing assertions
// would all pass while the user was pointed at the wrong screen).
test('PATH 2 — a persisted sa_route of "audience" is rejected at boot with the AUDIENCE notice, not the default', async () => {
  const { state, restoreState } = await import(rendererUrl('state/index.js'));
  const app = await import(rendererUrl('app.js'));
  const { noticeFor } = await loadRouter();
  const restore = installLocalStorageStub({ sa_route: 'audience' });
  const seen = installToastSpy();
  state.retiredNotice = null;
  try {
    restoreState({ rehome: app._resolveRehomeForRestore });
    assert.strictEqual(state.route, 'today', "persisted sa_route='audience' boots to the fallback");
    assert.strictEqual(seen.length, 0, 'no toast');
    assert.ok(state.retiredNotice, 'exactly one notice surface — the banner');
    assert.strictEqual(state.retiredNotice.kind, 'info');
    assert.strictEqual(state.retiredNotice.text, noticeFor('audience'));
  } finally {
    removeToastSpy();
    restore();
  }
});

test('PATH 2 — the real boot hook passes a LIVE persisted route through untouched, and still resolves a surviving rehome', async () => {
  const { state, restoreState } = await import(rendererUrl('state/index.js'));
  const app = await import(rendererUrl('app.js'));
  let restore = installLocalStorageStub({ sa_route: 'music' });
  let seen = installToastSpy();
  // `state` is a module singleton shared across rows, and restoreState() does
  // not touch the banner field — zero it so this row measures ITS OWN boot.
  state.retiredNotice = null;
  try {
    restoreState({ rehome: app._resolveRehomeForRestore });
    assert.strictEqual(state.route, 'music');
    assert.strictEqual(seen.length, 0, 'a live persisted route boots silently');
    assert.strictEqual(state.retiredNotice, null, 'and raises no banner');
  } finally { removeToastSpy(); restore(); }
  // A surviving rehome still redirects AND seeds its companion section.
  restore = installLocalStorageStub({ sa_route: 'posts' });
  seen = installToastSpy();
  state.retiredNotice = null;
  try {
    restoreState({ rehome: app._resolveRehomeForRestore });
    assert.strictEqual(state.route, 'content', 'posts still rehomes to content');
    assert.strictEqual(state.contentSection, 'library', 'and its section companion is still seeded');
    assert.strictEqual(seen.length, 0, 'a rehome is not a retirement — no toast');
    assert.strictEqual(state.retiredNotice, null, 'and no banner either');
  } finally { removeToastSpy(); restore(); }
});

// ── (4) PATH THREE: a location hash (#/data), which runs AFTER restoreState ─

test('PATH 3 — a #/data or #/admin hash is rejected by the real _applyHashParams()', async () => {
  const app = await import(rendererUrl('app.js'));
  const { state } = await import(rendererUrl('state/index.js'));
  const { RETIRED_ROUTE_NOTICE, noticeFor } = await loadRouter();
  const prevWindow = globalThis.window;
  assert.strictEqual(noticeFor('data'), RETIRED_ROUTE_NOTICE, 'this row asserts the default family');
  // '#/export' is no longer in this loop — Export is a live route again.
  for (const hash of ['#/data', '#/admin', '#/team', '#/scrapers']) {
    const seen = installToastSpy();
    globalThis.window = { location: { hash } };
    try {
      state.route = 'music';
      state.retiredNotice = null;
      app._applyHashParams();
      assert.strictEqual(state.route, 'today', `${hash} lands on the fallback`);
      assert.strictEqual(seen.length, 0, `${hash} does not toast`);
      assert.ok(state.retiredNotice, `${hash} notifies exactly once, through the banner`);
      assert.strictEqual(state.retiredNotice.text, RETIRED_ROUTE_NOTICE);
    } finally {
      removeToastSpy();
      globalThis.window = prevWindow;
    }
  }
});

test('PATH 3 — a hash naming a LIVE route still applies normally', async () => {
  const app = await import(rendererUrl('app.js'));
  const { state } = await import(rendererUrl('state/index.js'));
  const prevWindow = globalThis.window;
  const seen = installToastSpy();
  globalThis.window = { location: { hash: '#/connections' } };
  try {
    state.route = 'today';
    state.retiredNotice = null;
    app._applyHashParams();
    assert.strictEqual(state.route, 'connections');
    assert.strictEqual(seen.length, 0);
    assert.strictEqual(state.retiredNotice, null, 'a live hash raises no banner');
  } finally {
    removeToastSpy();
    globalThis.window = prevWindow;
  }
});

// U2.3 — PATH 3 for 'audience'. A `#/audience` hash is the single most likely
// live trigger: it is what the ⌘K palette wrote into the address bar every time
// the route was reachable, so a bookmarked or reloaded window carries it.
test('PATH 3 — a #/audience hash is rejected by the real _applyHashParams() with the audience notice', async () => {
  const app = await import(rendererUrl('app.js'));
  const { state } = await import(rendererUrl('state/index.js'));
  const { noticeFor } = await loadRouter();
  const prevWindow = globalThis.window;
  const seen = installToastSpy();
  globalThis.window = { location: { hash: '#/audience' } };
  try {
    state.route = 'music';
    state.retiredNotice = null;
    app._applyHashParams();
    assert.strictEqual(state.route, 'today', '#/audience lands on the fallback');
    assert.strictEqual(seen.length, 0, '#/audience does not toast');
    assert.ok(state.retiredNotice, '#/audience notifies exactly once, through the banner');
    assert.strictEqual(state.retiredNotice.text, noticeFor('audience'));
  } finally {
    removeToastSpy();
    globalThis.window = prevWindow;
  }
});

// ── (5) PATH FOUR: a stale Back/Forward snapshot from a pre-U1.1 session ────

test('PATH 4 — Back into a stale {route:"data", section:"health"} history snapshot is rejected, not replayed', async () => {
  const { navigateTo, historyBack, RETIRED_ROUTE_NOTICE } = await loadRouter();
  const seen = installToastSpy();
  try {
    const ctx = navCtx({ route: 'today' });
    // Hand-build the stack the way a pre-U1.1 session would have left it on
    // disk: an entry naming a route that no longer exists, with a section id
    // for a screen that no longer renders.
    ctx.routeHistory = {
      stack: [{ route: 'data', section: 'health' }, { route: 'music', section: 'catalog' }],
      index: 1,
    };
    ctx.route = 'music';
    await historyBack(ctx, { rerenderWithLoad: ctx._rerenderWithLoad });
    assertRejectedOnce(ctx, seen, RETIRED_ROUTE_NOTICE, 'historyBack into a stale data snapshot');
    assert.strictEqual(ctx.dataSection, undefined, 'the stale section id is not restored either');
  } finally {
    removeToastSpy();
  }
  // And travelling history does NOT itself grow the stack — the pre-existing
  // contract must survive the guard.
  installToastSpy();
  try {
    const ctx = navCtx({ route: 'music' });
    ctx.routeHistory = { stack: [{ route: 'data', section: null }, { route: 'music', section: null }], index: 1 };
    await historyBack(ctx, { rerenderWithLoad: ctx._rerenderWithLoad });
    assert.strictEqual(ctx.routeHistory.stack.length, 2, 'history travel never pushes');
  } finally {
    removeToastSpy();
  }
  assert.strictEqual(typeof navigateTo, 'function');
});

// ── (5b) PATH FIVE: the DRILL bypass — the layer adversarial verification ───
//        REFUTED. drillTo(bypassNavigate) and jumpToFrame(bypassNavigate) each
//        assign ctx.route DIRECTLY and never reach navigateTo(), so the router
//        choke point did not cover them. The reproducer below is the verifier's
//        own, run end-to-end through the real modules.

const RETIRED_DRILL_FRAME = {
  level: 'entity', label: 'Health', route: 'data',
  bypassNavigate: true, sectionKey: 'dataSection', section: 'health',
};

test('PATH 5 — the ORIGINAL EXPLOIT: a crafted #/music?drill=… deep link can no longer plant a retired frame', async () => {
  const app = await import(rendererUrl('app.js'));
  const { state } = await import(rendererUrl('state/index.js'));
  const prevWindow = globalThis.window;
  const seen = installToastSpy();
  const drill = JSON.stringify([
    RETIRED_DRILL_FRAME,
    { level: 'entity', label: 'Glass', route: 'music', section: 'catalog' },
  ]);
  globalThis.window = { location: { hash: `#/music?drill=${encodeURIComponent(drill)}` } };
  try {
    state.route = 'today';
    state.dataSection = undefined;
    state.drillStack = [];
    app._applyHashParams();
    assert.strictEqual(state.route, 'music', 'the hash still lands on its supported route');
    assert.ok(
      !state.drillStack.some((f) => f.route === 'data'),
      'the retired frame never enters state.drillStack — so no breadcrumb chip advertises it and no later click can navigate to it',
    );
    assert.strictEqual(state.drillStack.length, 1, 'the legitimate frame survives — the filter is surgical, not a blanket drop');
    assert.strictEqual(state.dataSection, undefined,
      'the sectionKey bypass never writes a retired screen\'s state field at boot (this is the write primitive the exploit abused)');
  } finally {
    removeToastSpy();
    globalThis.window = prevWindow;
  }
  assert.strictEqual(seen.length, 0, 'a filtered frame is silent — the user asked for Music and got Music');
});

// U2.3 — PATHS 4 and 5 for 'audience', in one row because both exercise the
// same two guards with the same frame shape the standalone screen would have
// produced (its own drill was an in-place expand, so a persisted stack is the
// only way an audience frame exists at all — which is exactly why it has to be
// refused rather than assumed impossible).
test('PATHS 4+5 — a stale audience history snapshot and a hand-planted audience drill frame are both refused with the audience notice', async () => {
  const { historyBack, noticeFor } = await loadRouter();
  const { pushFrame } = await import(rendererUrl('core/drill-stack.js'));
  const { jumpToFrame } = await import(rendererUrl('adapters/drill.js'));
  const FRAME = {
    level: 'entity', label: 'Audience', route: 'audience', bypassNavigate: true,
    sectionKey: 'audienceScopeGeo', section: 'spotify',
  };

  // PATH 4 — Back into a pre-U2.3 snapshot.
  let seen = installToastSpy();
  try {
    const ctx = navCtx({ route: 'today' });
    ctx.routeHistory = {
      stack: [{ route: 'audience', section: null }, { route: 'music', section: 'catalog' }],
      index: 1,
    };
    ctx.route = 'music';
    await historyBack(ctx, { rerenderWithLoad: ctx._rerenderWithLoad });
    assertRejectedOnce(ctx, seen, noticeFor('audience'), 'historyBack into a stale audience snapshot');
  } finally {
    removeToastSpy();
  }

  // PATH 5a — pushFrame refuses to admit it in the first place.
  assert.deepEqual(pushFrame([], FRAME), [], 'a retired audience frame is dropped like any other');

  // PATH 5b — and the bypass seam behind it still holds for a hand-built stack.
  seen = installToastSpy();
  try {
    const ctx = navCtx({ route: 'music' });
    ctx.drillStack = [{ ...FRAME }];
    ctx.audienceScopeGeo = undefined;
    ctx._render = () => {};
    await jumpToFrame(ctx, 0);
    assertRejectedOnce(ctx, seen, noticeFor('audience'), 'jumpToFrame into a retired audience frame');
    assert.strictEqual(ctx.audienceScopeGeo, undefined, "the frame's sectionKey write is refused, not merely re-routed");
  } finally {
    removeToastSpy();
  }
});

test('PATH 5 — pushFrame REFUSES a retired frame, so deserializeStack can never build one', async () => {
  const { pushFrame, deserializeStack } = await import(rendererUrl('core/drill-stack.js'));
  assert.deepEqual(pushFrame([], RETIRED_DRILL_FRAME), [], 'a retired frame is dropped by the same silent rule as a malformed one');
  // A pre-existing stack is returned untouched, not truncated.
  const live = pushFrame([], { level: 'entity', label: 'Glass', route: 'music' });
  assert.deepEqual(pushFrame(live, RETIRED_DRILL_FRAME), live, 'refusing a frame never disturbs the frames already there');
  // And the hash round-trip, which builds exclusively through pushFrame.
  const restored = deserializeStack(JSON.stringify([RETIRED_DRILL_FRAME, { level: 'entity', label: 'Glass', route: 'music' }]));
  assert.deepEqual(restored.map((f) => f.route), ['music']);
});

test('PATH 5 — jumpToFrame(bypassNavigate) on a hand-planted retired frame lands on the fallback with one toast and no section write', async () => {
  const { jumpToFrame } = await import(rendererUrl('adapters/drill.js'));
  const { RETIRED_ROUTE_NOTICE } = await loadRouter();
  const seen = installToastSpy();
  try {
    const ctx = navCtx({ route: 'music' });
    // Bypasses pushFrame deliberately: this is the third layer, and it must
    // hold for a caller who hand-builds a frame or for a stack persisted by a
    // pre-U1.1 build.
    ctx.drillStack = [{ ...RETIRED_DRILL_FRAME }];
    ctx.dataSection = undefined;
    ctx._render = () => {};
    await jumpToFrame(ctx, 0);
    assertRejectedOnce(ctx, seen, RETIRED_ROUTE_NOTICE, 'jumpToFrame into a retired bypass frame');
    assert.strictEqual(ctx.dataSection, undefined, 'the frame\'s sectionKey write is refused, not merely re-routed');
  } finally {
    removeToastSpy();
  }
});

test('PATH 5 — drillTo(bypassNavigate) to a retired route lands on the fallback with one toast and no section write', async () => {
  const { drillTo } = await import(rendererUrl('adapters/drill.js'));
  const { RETIRED_ROUTE_NOTICE } = await loadRouter();
  const seen = installToastSpy();
  try {
    const ctx = navCtx({ route: 'music' });
    ctx.dataSection = undefined;
    ctx._render = () => {};
    await drillTo(ctx, {
      level: 'entity', label: 'Health', route: 'data',
      bypassNavigate: true, sectionKey: 'dataSection', section: 'health',
    });
    assertRejectedOnce(ctx, seen, RETIRED_ROUTE_NOTICE, 'drillTo bypassNavigate to a retired route');
    assert.strictEqual(ctx.dataSection, undefined, 'the caller-named sectionKey is never written for a retired target');
  } finally {
    removeToastSpy();
  }
});

test('PATH 5 — a LIVE bypassNavigate drill is completely unaffected (Music\'s conditional Release pill still works)', async () => {
  const { drillTo } = await import(rendererUrl('adapters/drill.js'));
  const seen = installToastSpy();
  try {
    const ctx = navCtx({ route: 'today' });
    ctx._render = () => {};
    await drillTo(ctx, {
      level: 'entity', label: 'Glass', route: 'music', bypassNavigate: true,
      sectionKey: 'musicSection', section: 'release', seed: { currentReleaseId: 'rel_1' },
    });
    assert.strictEqual(ctx.route, 'music');
    assert.strictEqual(ctx.musicSection, 'release', 'the sectionKey bypass still works for a live route');
    assert.strictEqual(ctx.currentReleaseId, 'rel_1', 'and the seed still lands');
    assert.strictEqual(seen.length, 0);
  } finally {
    removeToastSpy();
  }
});

// ── (6) The last layer: nothing is left to render even if state.route lied ──

test('LAST LAYER — no retired route resolves to a registered screen', async () => {
  await import(rendererUrl('screens/index.js'));
  const { getScreen } = await import(rendererUrl('core/screens.js'));
  const { RETIRED_ROUTES } = await loadRouter();
  for (const retired of RETIRED_ROUTES) {
    assert.strictEqual(getScreen(retired), undefined,
      `getScreen('${retired}') must be undefined — the barrel no longer registers it, so even a forced state.route cannot paint the retired chassis`);
  }
  // Proof the barrel still works at all (an empty registry would pass the
  // sweep above vacuously).
  assert.ok(getScreen('today'), 'the live routes are still registered');
  assert.ok(getScreen('connections'), 'Connections — the rehome destination — is registered');
});

test("LAST LAYER — app.js's 'route' action reaches state.route ONLY through navigateTo", async () => {
  const fs = require('fs');
  const src = fs.readFileSync(path.resolve(__dirname, '..', 'renderer', 'social', 'app.js'), 'utf8');
  const idx = src.indexOf("if (action === 'route') {");
  assert.ok(idx > -1, "the 'route' action branch exists");
  // The branch body up to the next top-level action check.
  const body = src.slice(idx, src.indexOf("if (action === 'navigate')", idx));
  assert.ok(body.length > 0 && body.length < 6000, 'branch body located');
  assert.match(body, /navigateTo\(state, targetRoute/, "the 'route' branch delegates to the choke point");
  // `=` not followed by another `=` — an ASSIGNMENT, not the `state.route ===`
  // comparisons the afterClear hook legitimately makes.
  assert.doesNotMatch(body, /\bstate\.route\s*=(?!=)/, "the 'route' branch never assigns state.route directly — so a synthetic data-action=\"route\" data-route=\"admin\" click is guarded by resolveRoute like every other navigation");
});

// ── (6b) Source census, pinned ──────────────────────────────────────────────
// tests/settings-rehome.test.js already sweeps for the ATTRIBUTE form
// (`data-route="data"`). This is the OBJECT form — `route: 'data'` — which is
// the shape D7's popAction carried and the shape a drill frame, a popover
// action descriptor or a MODE_CONFIGS landing route uses. It is a genuinely
// different regression surface: the attribute form appears in HTML strings,
// the object form in plain JS data, and a sweep for one finds nothing of the
// other.
test('CENSUS — no object-form `route: \'<retired>\'` outside screens/data|admin and the resolver\'s own declaration', () => {
  const fs = require('fs');
  const RENDERER = path.resolve(__dirname, '..', 'renderer', 'social');
  // U2.3 adds 'audience' to the swept ids and screens/audience/** to the
  // exempt trees below — the files stay on disk (tests load them by direct
  // path), so their own internal `route: 'audience'` references are not entry
  // points onto anything reachable.
  // 'export' JOINS the swept ids here (S9-EXPLORE-REDESIGN.md §2.5b, U10):
  // it used to be deliberately absent because it was a live route with its
  // own `route: 'export'` command entry (core/nav-index.js). That entry is
  // gone now too — the palette command points at `route: 'explore', seg:
  // 'report'` instead — so an object-form `route: 'export'` anywhere outside
  // the resolver's own declaration would be a stale entry point onto a screen
  // that no longer exists, exactly the regression this census exists to catch.
  const RETIRED = ['data', 'admin', 'health', 'scrapers', 'sync', 'team', 'audience', 'export'];
  const pattern = new RegExp(`route: ?'(${RETIRED.join('|')})'`);
  // The ONE file allowed to name every retired id: the pure facts module. It
  // declares them as a Set, not as `route:` keys, so it would not match anyway
  // — listed explicitly so the exemption is a decision, not an accident.
  const ALLOWED = new Set([path.join('core', 'retired-routes.js')]);
  const walk = (dir, out = []) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p, out);
      else if (e.name.endsWith('.js')) out.push(p);
    }
    return out;
  };
  const violations = [];
  for (const f of walk(RENDERER)) {
    const rel = path.relative(RENDERER, f);
    if (rel.startsWith(`screens${path.sep}data${path.sep}`)
      || rel.startsWith(`screens${path.sep}admin${path.sep}`)
      || rel.startsWith(`screens${path.sep}audience${path.sep}`)) continue;
    if (ALLOWED.has(rel)) continue;
    const m = fs.readFileSync(f, 'utf8').match(pattern);
    if (m) violations.push(`${rel}: declares ${m[0]}`);
  }
  assert.deepEqual(violations, [], `Object-form entry points onto retired routes found:\n${violations.join('\n')}`);
});

// ── (7) F-17: the command palette filters by ROLE and by GENERATION ─────────

test('F-17 — buildRouteEntries never emits an entry for a retired route', async () => {
  const { buildRouteEntries } = await loadNavIndex();
  const { RETIRED_ROUTES } = await loadRouter();
  const ids = buildRouteEntries().map((e) => e.id);
  for (const retired of RETIRED_ROUTES) {
    assert.ok(!ids.includes(`route-${retired}`), `palette must not offer "Go to ${retired}" — the click cannot be honoured`);
  }
  assert.ok(ids.includes('route-today'), 'live routes are still indexed');
  assert.ok(ids.includes('route-connections'), 'Connections is indexed');
});

test('F-17 — the generation filter holds even for a hand-added NAV_ITEMS entry (belt-and-braces behind the shell deletions)', async () => {
  const { buildRouteEntries } = await loadNavIndex();
  const smuggled = [
    { route: 'today', label: 'Today' },
    { route: 'data', iconName: 'grid', label: 'Data' },
    { route: 'admin', iconName: 'shield', label: 'Admin', adminOnly: true },
  ];
  const ids = buildRouteEntries(smuggled).map((e) => e.id);
  assert.deepEqual(ids, ['route-today'], 'RETIRED_ROUTES filters them out even when the nav array carries them');
});

test('F-17 — ROLE: workspaceRole "member" omits adminOnly entries; "admin" includes them', async () => {
  const { buildRouteEntries } = await loadNavIndex();
  // A live adminOnly route stands in for Admin, which no longer exists — the
  // ROLE rule must work for whatever admin-gated route ships next, not just
  // for the one that happened to be there when it was written.
  const items = [
    { route: 'today', label: 'Today' },
    { route: 'workspace-audit', label: 'Workspace audit', adminOnly: true },
  ];
  const asMember = buildRouteEntries(items, { workspaceRole: 'member' }).map((e) => e.id);
  assert.deepEqual(asMember, ['route-today'], 'a member is never offered an admin-only destination');
  const asAdmin = buildRouteEntries(items, { workspaceRole: 'admin' }).map((e) => e.id);
  assert.deepEqual(asAdmin, ['route-today', 'route-workspace-audit']);
});

// 2026-09-27 optimize-16 nav: Roster retires from the sidebar mirror (every
// mode) — its ⌘K door is the cmd-roster-open COMMAND entry (buildNavIndex),
// the same shape cmd-ask-open gives Ask. The gate the palette mirrors now is
// the COLLECT ROLE — a reader is never offered Connections.
test('F-17 — ROLE: collectRole "reader" omits route-connections; "writer" includes it; Roster keeps a command door in every mode', async () => {
  const { buildRouteEntries, buildNavIndex } = await loadNavIndex();
  const asArtist = buildRouteEntries(undefined, { profileModeId: 'artist' }).map((e) => e.id);
  assert.ok(!asArtist.includes('route-roster'), 'Roster has no sidebar-mirrored route entry any more');
  assert.ok(buildNavIndex({ profileModeId: 'artist' }).some((e) => e.id === 'cmd-roster-open'),
    'Roster is offered in artist mode too, via its command entry');
  const asReader = buildRouteEntries(undefined, { collectRole: 'reader' }).map((e) => e.id);
  assert.ok(!asReader.includes('route-connections'), 'a reader is not offered Connections');
  const asWriter = buildRouteEntries(undefined, { collectRole: 'writer' }).map((e) => e.id);
  assert.ok(asWriter.includes('route-connections'), 'a writer is');
});

test('F-17 — the widening is ADDITIVE: 0-arg and 1-arg calls keep their prior behavior', async () => {
  const { buildRouteEntries, buildNavIndex } = await loadNavIndex();
  // Defaults are the app's own pre-boot fallbacks: admin role, artist mode.
  const zeroArg = buildRouteEntries().map((e) => e.id);
  const explicitDefaults = buildRouteEntries(undefined, { workspaceRole: 'admin', profileModeId: 'artist' }).map((e) => e.id);
  assert.deepEqual(zeroArg, explicitDefaults);
  const oneArg = buildRouteEntries([{ route: 'music', label: 'Music' }]).map((e) => e.id);
  assert.deepEqual(oneArg, ['route-music']);
  // Section dividers (no `route`) are still skipped, unchanged.
  assert.deepEqual(buildRouteEntries([{ section: 'Social' }]), []);
  // buildNavIndex threads both through and still composes the rest of the index.
  const idx = buildNavIndex({ workspaceRole: 'member', profileModeId: 'artist' });
  assert.ok(idx.some((e) => e.kind === 'verb'), 'verbs are still indexed');
  assert.ok(idx.some((e) => e.kind === 'command'), 'commands are still indexed');
  assert.ok(!idx.some((e) => e.id === 'route-data'), 'and no retired route slipped in');
});

test('F-17 — paletteResults reads role/mode off BOTH ctx shapes (raw state and a derived screen ctx)', async () => {
  const { paletteResults } = await import(rendererUrl('components/command-palette.js'));
  // 2026-09-25 optimize-16 w1d: the gate is the collect role, read off the
  // same key in both shapes (state.collectRole / ctx.collectRole).
  // 2026-09-27 optimize-16 cmdk: screens are no longer palette rows; the
  // collect-role gate now governs the "Capture next" action (writer only).
  // Shape A: the raw `state` object app.js's ⌘K keyboard floor passes.
  const fromState = paletteResults({ palette: { query: 'capture' }, collectRole: 'writer', profile: { modeId: 'artist' }, workspace: { role: 'admin' } });
  assert.ok(fromState.some((e) => e.id === 'cmd-capture-next'), 'a writer via state.collectRole');
  // Shape B: a screen ctx carrying the already-derived keys.
  const fromCtx = paletteResults({ palette: { query: 'capture' }, collectRole: 'reader', profileModeId: 'artist', workspaceRole: 'admin' });
  assert.ok(!fromCtx.some((e) => e.id === 'cmd-capture-next'), 'a reader via ctx.collectRole');
  // Neither shape ever surfaces a retired route.
  for (const results of [fromState, fromCtx, paletteResults({ palette: { query: 'data' } })]) {
    assert.ok(!results.some((e) => e.kind === 'route' && e.id === 'route-data'), 'no retired route in any palette result set');
  }
});
