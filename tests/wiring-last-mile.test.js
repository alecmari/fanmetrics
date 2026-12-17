'use strict';

// wiring-last-mile.test.js — static source assertions for the four last-mile
// wiring items (integration-streaming branch).
//
// Strategy: read source files as text (no DB, no module execution, no jsdom)
// and assert the expected patterns are present. Mirrors s6-surfaces-wiring.test.js.
//
// Covered items:
//   1. storage:health subscriber registered in boot/subscriptions.js (seam E6;
//      storage.onHealth wiring — moved verbatim out of app.js)
//   2. comments:progress subscriber registered in boot/subscriptions.js (seam
//      E6) + state.commentsProgress threaded into ctx
//   3. analyticsRetentionDays select control renders in scraping.js +
//      handler writes via settings-set-retention-days data-action
//   4. (comment-only change — no source assertion needed for comment text cleanup)

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');

function readText(relPath) {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

// ---------------------------------------------------------------------------
// Item 1: storage:health subscription
// ---------------------------------------------------------------------------

test('boot/subscriptions.js: subscribes to window.api.storage.onHealth (seam E6)', () => {
  // Seam E6: every window.api.*.on*/onProgress boot subscription moved from
  // app.js's initSocialApp() into boot/subscriptions.js's initSubscriptions().
  const src = readText('renderer/social/boot/subscriptions.js');
  assert.ok(
    /window\.api\?\.storage\?\.onHealth/.test(src) ||
    /window\.api\.storage\.onHealth/.test(src),
    'boot/subscriptions.js registers storage.onHealth subscriber',
  );
});

test('app.js: state.storageHealthWarning initialised in state object', () => {
  // seam E1: the state object literal moved verbatim to state/index.js.
  const src = readText('renderer/social/state/index.js');
  assert.ok(
    /storageHealthWarning\s*:\s*null/.test(src),
    'state.storageHealthWarning initialised to null',
  );
});

test('app.js: storageHealthWarning surfaced via shell notice', () => {
  const src = readText('renderer/social/app.js');
  // The render() call passes storageHealthWarning to the notice slot
  assert.ok(
    /storageHealthWarning/.test(src),
    'storageHealthWarning is referenced in render / shell notice path',
  );
});

// ---------------------------------------------------------------------------
// Item 2: comments:progress subscription + ctx thread-through
// ---------------------------------------------------------------------------

test('boot/subscriptions.js: subscribes to window.api.comments.onProgress (seam E6)', () => {
  const src = readText('renderer/social/boot/subscriptions.js');
  assert.ok(
    /window\.api\?\.comments\?\.onProgress/.test(src) ||
    /window\.api\.comments\.onProgress/.test(src),
    'boot/subscriptions.js registers comments.onProgress subscriber',
  );
});

test('app.js: state.commentsProgress initialised in state object', () => {
  // seam E1: the state object literal moved verbatim to state/index.js.
  const src = readText('renderer/social/state/index.js');
  assert.ok(
    /commentsProgress\s*:\s*null/.test(src),
    'state.commentsProgress initialised to null',
  );
});

test('build-ctx.js: commentsProgress threaded into the shared ctx (seam E2 — single ctx assembly)', () => {
  // seam E2: the renderBody ctx literal moved verbatim to
  // renderer/social/ctx/build-ctx.js — pins on its contents read that file.
  const src = readText('renderer/social/ctx/build-ctx.js');
  assert.ok(
    /commentsProgress\s*:\s*state\.commentsProgress/.test(src),
    'commentsProgress: state.commentsProgress present in the shared ctx',
  );
});

test('app.js: app.version lookup tolerates direct browser preview without preload', () => {
  const src = readText('renderer/social/app.js');
  assert.match(
    src,
    /window\.api\?\.app\?\.version[\s\S]*Promise\.resolve\(null\)/,
    'startup app.version call is optional when preload is absent',
  );
});

// ---------------------------------------------------------------------------
// Item 3: analyticsRetentionDays control — RETIRED WITH THE TREE (U4.3/U1.1b).
//
// These four tests followed the `settings-set-retention-days` control from
// screens/settings/scraping.js (UNIT-8) to screens/data/sections/collect.js +
// screens/data/scrapers/handlers.js (UNIT-8 REDO). U1.1b deletes the whole
// non-sync Data screen tree, including both of those files, and there is no
// third home to follow the control to under that action name: Settings' own
// Data section (screens/settings/sections/data.js) already carries an
// independent, differently-named retention control (`sn-set-retention`,
// deliberately distinct per that file's own header comment, to avoid a name
// collision with the Data screen's copy). So this is a real retirement, not a
// repoint — the FEATURE (retention horizon selection) still lives and is
// covered by that section's own tests; the `settings-set-retention-days`
// action name and its two dead hosts do not survive this deletion.
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Item 4: stale comment in trends/view.js removed (that file itself retired
// at S2-X4 — see the retirement note below, near the former test bodies).
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// (dashSurgeOpen dead-control fix — surge expander state must be in the
// shared ctx) RETIRED S4-U2 (THE HOME SWAP): the §9 Surge-expander toggle
// (dash-surge-toggle action, state.dashSurgeOpen, and its ctx thread) was
// screens/dashboard/**-only — removed along with the whole screen. Today
// (its replacement) has no surge-expander concept at all: its Signals rail
// lists surge cards directly with no collapse/expand affordance — genuinely
// no equivalent to repoint to.
// ---------------------------------------------------------------------------

// S2-X4: renderer/social/screens/trends/view.js (and the standalone Trends
// route it rendered) is retired — Explore (screens/explore/**) replaces it.
// The two tests these replaced pinned a specific header-comment string
// ("Compare to" documented as REAL, not DEFERRED) inside that now-deleted
// file, guarding the classic Trends chart's period-over-period "Compare to
// previous period" toolbar control. Explore has no equivalent control today
// (grepped screens/explore/{view,handlers}.js — no "Compare to"/comparePeriod
// reference at all), so there is no honest repoint: forcing this assertion
// onto Explore's source would be asserting a control that doesn't exist.
// Retired rather than faked; a future unit that ports period-comparison to
// Explore's series builder should add a fresh, real regression test then.
