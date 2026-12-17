'use strict';

// Campaign mode (LEAN) — renderer/social/app.js + ctx/build-ctx.js wiring,
// mirrors the source-inspection idiom of tests/profile-app-wiring.test.js
// (app.js is a large, DOM-dependent monolith with no exported render/ctx
// internals).
//
// Coverage — seam E2 retired the "BOTH-CTX" dead-control gotcha this file
// used to guard against. Historically the campaign reframe had to be
// threaded into TWO independently hand-written ctx-build sites (renderBody()'s
// literal AND the renderShell({...}) call's own copy); a key added to only
// one rendered "dead". Now there is exactly ONE ctx assembly
// (renderer/social/ctx/build-ctx.js's buildCtx()) — screens read ctx.campaign
// straight from it, and the renderShell call site derives campaignStrip from
// THAT SAME shared ctx.campaign (via buildCampaignStripVM) instead of
// recomputing buildCampaignReframe a second time. These tests now verify the
// single-site reality: the reframe is threaded exactly once, in build-ctx.js,
// and app.js's renderShell call consumes the shared object.
//
// Also covers: state.campaign init, restoreState() rehydration, the
// artist-scoped reframe computation (buildCampaignReframe fed
// state.activeArtistId — the whole "suspend for free on artist-switch"
// mechanism), and that select-artist does NOT clear the campaign keys
// (they must persist so the campaign is re-derived, not destroyed, on
// switch-back).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');

const ROOT = path.resolve(__dirname, '..');
const APP_JS = fs.readFileSync(path.join(ROOT, 'renderer', 'social', 'app.js'), 'utf8');
const SHELL_JS = fs.readFileSync(path.join(ROOT, 'renderer', 'social', 'layout', 'shell.js'), 'utf8');
// seam E1: state object literal + restoreState()/persistState() moved verbatim
// to renderer/social/state/index.js — pins on those internals read this file.
const STATE_JS = fs.readFileSync(path.join(ROOT, 'renderer', 'social', 'state', 'index.js'), 'utf8');
// seam E2: the renderBody ctx literal (incl. the campaign reframe key) moved
// verbatim to renderer/social/ctx/build-ctx.js — pins on its contents read
// this file instead of APP_JS.
const BUILD_CTX_JS = fs.readFileSync(path.join(ROOT, 'renderer', 'social', 'ctx', 'build-ctx.js'), 'utf8');

// initSocialAppBody() — the boot function's WHOLE source, sliced by its own
// closing brace rather than by a hardcoded character count.
//
// History: the two boot-order tests below used `APP_JS.slice(idx, idx + N)`,
// and N had to be hand-widened every time initSocialApp() grew (2600 → 3200 for
// S5-M4's musicSection seed and W-INT-5's coachMarksSeen seed; the visual-QA
// fix wave's `applyAppearanceVars(state.profile, state.theme)` boot call —
// which makes a persisted Lively/Instant/Compact preference live from first
// paint instead of dormant until Settings is visited — pushed the campaign
// marker to offset 3208 and broke both again). The window was never the thing
// under test: what these tests actually pin is (a) that the boot function
// re-applies the override at all, and (b) that it does so AFTER the
// landing-route guard. Slicing the real function body pins exactly that and
// stops the churn. Each marker below is unique within the function, so the
// ordering comparison is unambiguous.
function initSocialAppBody() {
  const idx = APP_JS.indexOf('export async function initSocialApp');
  assert.ok(idx >= 0, 'initSocialApp must exist in app.js');
  const end = APP_JS.indexOf('\n}\n', idx);
  assert.ok(end > idx, 'initSocialApp must have a column-0 closing brace');
  return APP_JS.slice(idx, end);
}

// ── state init + imports ─────────────────────────────────────────────────────

test('app.js: state.campaign is initialized to null', () => {
  assert.match(STATE_JS, /campaign:\s*null,/);
});

test('build-ctx.js: imports the campaign-lens adapter (buildCampaignReframe)', () => {
  assert.match(BUILD_CTX_JS, /from\s*'\.\.\/adapters\/campaign-lens\.js'/);
  assert.match(BUILD_CTX_JS, /buildCampaignReframe/);
});

// 2026-09-25 optimize-16 w1d (DESIGN-1.6 §8 1.1a, decision 19 "Release window
// replaces Campaign mode"): the campaign LENS wiring left the app spine. app.js
// no longer imports the lens adapter, derives a context strip, overrides the
// mode at boot or registers "campaign-end". The state rehydration and the
// shared ctx.campaign reframe stay (screens still read them until their own
// units retire them), so those pins below are unchanged.
test('app.js: no longer imports the campaign-lens adapter; state/index.js still rehydrates the lens (w1d)', () => {
  assert.doesNotMatch(APP_JS, /from\s*'\.\/adapters\/campaign-lens\.js'/);
  assert.doesNotMatch(APP_JS, /CAMPAIGN_DATA_ROUTES/);
  assert.match(STATE_JS, /from\s*'\.\.\/adapters\/campaign-lens\.js'/);
  assert.match(STATE_JS, /loadCampaignLens/);
});

// ── restoreState rehydration ──────────────────────────────────────────────────

test('app.js: restoreState() rehydrates state.campaign via loadCampaignLens()', () => {
  assert.match(STATE_JS, /state\.campaign\s*=\s*loadCampaignLens\(\)/);
});

// ── SINGLE-SITE CTX ASSEMBLY (seam E2 — the retired "BOTH-CTX" gotcha) ───────

test('build-ctx.js: campaign reframe is threaded into the shared ctx exactly once, via buildCampaignReframe', () => {
  assert.match(BUILD_CTX_JS, /campaign:\s*buildCampaignReframe\(state\.campaign,\s*state\.activeArtistId\)/);
  // Retired-dead-control-class regression guard: this key must NOT also be
  // hand-duplicated back in app.js (that would resurrect the dual-site class
  // seam E2 collapsed).
  assert.doesNotMatch(APP_JS, /campaign:\s*buildCampaignReframe\(/,
    'app.js must not re-duplicate the campaign reframe assembly — it consumes the shared ctx instead');
});

// 2026-09-25 optimize-16 w1d: the context strip is retired with the lens
// wiring — the renderShell call passes a literal null and no strip VM exists.
test('app.js: the renderShell({...}) call passes campaignStrip: null (w1d: the strip is retired)', () => {
  assert.match(APP_JS, /campaignStrip:\s*null,/);
  assert.doesNotMatch(APP_JS, /buildCampaignStripVM/);
});

test('shell.js: renderShell destructures a campaignStrip param defaulting to null', () => {
  assert.match(SHELL_JS, /campaignStrip\s*=\s*null/);
});

// 2026-09-25 optimize-16 w1d (u11-shell fix round): was "renders
// campaignStripHtml inside .content, before scopeBannerHtml". The strip is
// retired from the shell (DESIGN-1.6 decision 19); pin that it is never drawn
// and that no dead "campaign-end" control remains in the chrome source.
test('shell.js: the campaign strip is never drawn (no campaignStripHtml, no campaign-end control)', () => {
  assert.ok(!SHELL_JS.includes('${campaignStripHtml}'), 'no strip slot in the shell template');
  assert.doesNotMatch(SHELL_JS, /data-action="campaign-end"/, 'no dead End-campaign button');
  assert.ok(SHELL_JS.indexOf('${scopeBannerHtml}') > SHELL_JS.indexOf('class="content"'), 'the scope banner still renders inside .content');
});

// ── D14 — data-routes-only gating ────────────────────────────────────────────

// 2026-09-25 optimize-16 w1d: with no strip there is nothing to gate; the
// D14 route gate went with it (absence pinned in the imports test above).

// ── select-artist does NOT clear campaign keys (persist for re-derivation) ───

test('app.js: the select-artist handler does not clear state.campaign (persists across artist switch; re-derived via artist-id comparison)', () => {
  const idx = APP_JS.indexOf("if (action === 'select-artist')");
  assert.ok(idx >= 0, 'select-artist handler found');
  // Grab the handler body up to its closing `return;` (matches the existing
  // handler's own block-end convention used throughout app.js's dispatch).
  const body = APP_JS.slice(idx, idx + 2500);
  assert.doesNotMatch(body, /state\.campaign\s*=\s*null/, 'select-artist must not clear state.campaign directly');
});

// ── mode-config override hooks (task: also apply MODE_CONFIGS.campaign while active) ──

// 2026-09-25 optimize-16 w1d: the session-scoped 'campaign' MODE override is
// gone from the spine — no hooks on state, no boot re-application, no global
// "campaign-end". screens/music/release/handlers.js already feature-detects
// the hooks (`typeof ctx._applyCampaignModeOverride === 'function'`), so its
// own start/end actions keep working without them.
test('app.js: no campaign mode override hooks, boot re-application or global campaign-end action (w1d)', () => {
  assert.doesNotMatch(APP_JS, /_applyCampaignModeOverride|_revertCampaignModeOverride/);
  assert.doesNotMatch(initSocialAppBody(), /isCampaignActiveForArtist/);
  assert.equal(APP_JS.indexOf("'campaign-end':"), -1, 'no global campaign-end action');
  assert.doesNotMatch(APP_JS, /endCampaign\(\)/);
});

// ── recap→Export pre-fill (CAMPAIGN-SPEC §6) ─────────────────────────────────

// U1.1 (audit F-00, director ruling D9) INVERTS this pin. The recap→Export
// pre-fill is REMOVED for beta: its destination, the 'export' route, is
// retired, so the branch could only have seeded state for a screen nobody can
// reach — a silent no-op behind a visible button. The button
// (screens/music/release/view.js) went with it; the paired inversion lives in
// tests/campaign-release-detail.test.js.
//
// Kept as an ABSENCE pin rather than deleted, so restoring one half without
// the other fails loudly. Accepted capability loss, recorded in the campaign
// ledger — restore both halves together the day Export ships again.
test('app.js: the navigate action does NOT seed exportState from the campaign lens (U1.1 / D9: recap→Export removed for beta)', () => {
  const idx = APP_JS.indexOf("if (action === 'navigate')");
  assert.ok(idx >= 0);
  const body = APP_JS.slice(idx, idx + 2500);
  assert.doesNotMatch(body, /dataset\.campaignRecap/, 'no campaign-recap dataset read survives');
  assert.doesNotMatch(body, /nearestExportWindow\(/, 'no export-window derivation survives');
  // And the whole file no longer reaches into the retired Data screen's
  // export adapter for EXPORT_WINDOWS.
  assert.doesNotMatch(APP_JS, /from '\.\/screens\/data\/export\/adapter\.js'/, 'app.js no longer imports the retired export adapter');
});

// ── buildCampaignStripVM honesty rules ──────────────────────────────────────
// 2026-09-25 optimize-16 w1d: buildCampaignStripVM is deleted with the strip
// (absence pinned above). Its honesty rules (no fabricated promo count, covers
// through resolveArtworkUrl) have no surface left to govern.
