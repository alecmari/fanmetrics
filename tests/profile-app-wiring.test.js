'use strict';

// Phase 5 — Skin × Mode × Motion profile system: app.js + ctx/build-ctx.js wiring.
//
// app.js is a large, DOM-dependent monolith with no exported render/ctx
// internals (by design — see capture-queue-receipt.test.js's precedent for
// this exact source-grep idiom), so its state-threading contract is verified
// by source inspection rather than execution.
//
// Coverage — seam E2 retired the "BOTH-CTX" dead-control gotcha this file
// used to guard against. Historically profile had to be hand-duplicated into
// TWO independently-maintained ctx-build sites (renderBody()'s literal AND
// the renderShell({...}) call's own copy); a key added to only one rendered
// "dead". Now there is exactly ONE ctx assembly
// (renderer/social/ctx/build-ctx.js's buildCtx()) — screens read ctx.profile
// straight from it, and the renderShell call site derives profileModeId/
// profile from that SAME shared ctx (sharedCtx.profile) instead of reading
// state.profile a second time. These tests now verify the single-site
// reality: profile is threaded exactly once, in build-ctx.js, and app.js's
// renderShell call consumes the shared object.
//
// Also covers: state.profile init, the boot sequence (applyProfile call +
// landing-route guard behind !_booted), and the WORKSPACE_ROUTES addition
// that lets Roster load without an active artist.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');

const ROOT = path.resolve(__dirname, '..');
const APP_JS = fs.readFileSync(path.join(ROOT, 'renderer', 'social', 'app.js'), 'utf8');
// seam E1: the state object literal (incl. `profile: loadProfile()`) moved
// verbatim to state/index.js — pins on that initializer read this file.
const STATE_JS = fs.readFileSync(path.join(ROOT, 'renderer', 'social', 'state', 'index.js'), 'utf8');
// seam E2: the renderBody ctx literal (incl. the profile key) moved verbatim
// to renderer/social/ctx/build-ctx.js — pins on its contents read this file
// instead of APP_JS.
const BUILD_CTX_JS = fs.readFileSync(path.join(ROOT, 'renderer', 'social', 'ctx', 'build-ctx.js'), 'utf8');
// seam E4: loadRouteData() (incl. its local WORKSPACE_ROUTES set) moved
// verbatim from app.js to router/index.js — the WORKSPACE_ROUTES pin below
// reads this file instead of APP_JS.
const ROUTER_JS = fs.readFileSync(path.join(ROOT, 'renderer', 'social', 'router', 'index.js'), 'utf8');

// ── state init ────────────────────────────────────────────────────────────────

test('app.js: state.profile is initialized from loadProfile()', () => {
  assert.match(STATE_JS, /profile:\s*loadProfile\(\)/, 'state.profile = loadProfile()');
});

test('app.js: imports applyProfile/MODE_CONFIGS from profile.js', () => {
  assert.match(APP_JS, /import\s*\{\s*applyProfile,\s*MODE_CONFIGS\s*\}\s*from\s*'\.\/profile\.js'/);
  assert.match(STATE_JS, /import\s*\{\s*loadProfile\s*\}\s*from\s*'\.\.\/profile\.js'/);
});

// ── SINGLE-SITE CTX ASSEMBLY (seam E2 — the retired "BOTH-CTX" gotcha) ───────

test('build-ctx.js: profile is threaded into the shared ctx exactly once', () => {
  assert.match(BUILD_CTX_JS, /profile:\s*state\.profile,/, 'ctx carries profile (shared ctx literal)');
  // Retired-dead-control-class regression guard: this key must NOT also be
  // hand-duplicated back in app.js (that would resurrect the dual-site class
  // seam E2 collapsed).
  assert.doesNotMatch(APP_JS, /profile:\s*state\.profile,/,
    'app.js must not re-duplicate the profile ctx key — it consumes the shared ctx instead');
});

test('app.js: the renderShell({...}) call derives profileModeId + profile from the SHARED ctx (sharedCtx.profile), not a second state.profile read', () => {
  assert.match(APP_JS, /profileModeId:\s*sharedCtx\.profile\.modeId,/, 'renderShell call carries profileModeId from sharedCtx');
  assert.match(APP_JS, /profile:\s*sharedCtx\.profile,/, 'renderShell call carries profile from sharedCtx');
});

test('app.js: renderBody() returns the shared ctx object alongside its HTML (the ONE ctx assembly seam)', () => {
  // S9 final-QA P1-1/P1-2: renderBody() now returns a THIRD member,
  // `overlaysHtml` — the screen registry's `overlays(state, ctx)` output. It is
  // returned SEPARATELY from `html` on purpose and that separation is the whole
  // fix: `html` is wrapped in `.route-workbench__content` (`position:relative;
  // z-index:1`, a stacking context that caps every descendant below chrome),
  // and `overlaysHtml` is mounted at `#app` root instead. The ONE-ctx seam this
  // test guards is unchanged: still one ctx, still built once, still handed to
  // the renderShell call site from the same return.
  assert.match(APP_JS, /return\s*\{\s*html,\s*overlaysHtml,\s*ctx\s*\};/, 'renderBody returns { html, overlaysHtml, ctx }');
  // 154-4/154-6 B1: renderBody takes `{ screen }`. The ONE-ctx seam is
  // unchanged and is in fact what the option depends on — buildCtx() runs on
  // EVERY pass (chrome and the shell-level overlays both read it), and only the
  // screen's own render/overlays are skipped when the ROUTE region is clean.
  // Still one ctx, still built once, still handed to the renderShell call site
  // from the same return.
  // 2026-09-24 optimize-16 U23: the fresh body is named `_freshBodyHtml` so the
  // instant-switching cache can substitute a remembered body into `bodyHtml`
  // for a skeleton paint; the seam (one renderBody, one ctx) is unchanged.
  assert.match(APP_JS, /const\s*\{\s*html:\s*_freshBodyHtml,\s*overlaysHtml:\s*routeOverlaysHtml,\s*ctx:\s*sharedCtx\s*\}\s*=\s*renderBody\(\{ screen: wantRoute \}\);/,
    'renderShell call site destructures the shared ctx (and the overlay string) from renderBody()');
  assert.match(APP_JS, /function renderBody\(\{ screen: withScreen = true \} = \{\}\) \{/,
    'the ctx-only mode is opt-OUT: the default still builds everything');
  assert.match(APP_JS, /if \(!withScreen\) return \{ html: null, overlaysHtml: null, ctx \};/,
    'and a ctx-only pass returns null bodies, never an empty string that could blank the route');
});

// ── boot sequence ─────────────────────────────────────────────────────────────

test('app.js: boot calls applyProfile(state.profile) after applyTheme(state.theme)', () => {
  const themeIdx = APP_JS.indexOf('applyTheme(state.theme);');
  const profileIdx = APP_JS.indexOf('applyProfile(state.profile);');
  assert.ok(themeIdx >= 0, 'applyTheme(state.theme) call present');
  assert.ok(profileIdx >= 0, 'applyProfile(state.profile) call present');
  assert.ok(profileIdx > themeIdx, 'applyProfile runs after applyTheme in boot order');
});

test('app.js: landing-route guard is gated behind !_booted (fresh boot only, never clobbers a persisted route)', () => {
  // S4-U2 (THE HOME SWAP): the guard's default-route check moved from
  // 'dashboard' to 'today' — Today is now the boot default / home route.
  assert.match(
    APP_JS,
    /if\s*\(!_booted\s*&&\s*state\.profile\.modeId\s*!==\s*'artist'\s*&&\s*state\.route\s*===\s*'today'\)/,
    'landing-route guard checks !_booted, non-artist mode, and today route before redirecting',
  );
  assert.match(APP_JS, /MODE_CONFIGS\[state\.profile\.modeId\]/, 'guard consults MODE_CONFIGS for the landingRoute');
});

// ── WORKSPACE_ROUTES ──────────────────────────────────────────────────────────

test('router/index.js: WORKSPACE_ROUTES includes roster (loads without an active artist, like data/connections)', () => {
  const match = ROUTER_JS.match(/const WORKSPACE_ROUTES = new Set\(\[([^\]]*)\]\)/);
  assert.ok(match, 'WORKSPACE_ROUTES set literal found');
  const routes = match[1].split(',').map((s) => s.trim().replace(/^'|'$/g, ''));
  assert.ok(routes.includes('roster'), 'roster is a workspace-level route');
  // S8-I1 (D4): 'team' retired as its own route — 'data' replaces it here
  // (Data's own load() is now what needs to run without an active artist, so
  // its new Devices & Sync section — the old Team screen's workspace-level
  // content — still loads with no artist selected).
  assert.ok(routes.includes('data'), 'data replaces team as a workspace-level route (hosts Devices & Sync)');
  assert.ok(!routes.includes('team'), 'team is no longer its own route');
  assert.ok(routes.includes('settings'));
  assert.ok(routes.includes('sync'));
});
