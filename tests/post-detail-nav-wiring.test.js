'use strict';

// Post-detail navigate-action wiring — app.js source inspection.
//
// The two nav links in post-detail use data-action="navigate" rather than the
// generic "route" action so they can preset state before navigating:
//   - Calendar → Content (S3-T4 then U-90/RUL-07 — TIMELINE IS KILLED): the
//     link itself still says data-route="calendar" (post-detail/view.js,
//     unedited — old deep links transparently redirect via
//     REHOMED_ROUTES/router/index.js, the established pattern from the
//     S1/S2/S3 swaps). app.js's navigate handler checks
//     `dest === 'calendar' || dest === 'timeline'` (both OLD callers' literal
//     pre-redirect values) and now seeds Content's OWN calendar-pane cursor —
//     state.contentCalMonth, a single 'YYYY-MM' string
//     (screens/content/calendar.js's `_monthOf`) — REPLACING the intermediate
//     Timeline month-mode fields (state.timelineMonthCursor/
//     timelineMonthSelectedDay) that themselves replaced the original retired
//     Calendar screen's state.calendarCursor/calendarSelectedDay. Content's
//     calendar pane has no DAY-selection state at all (SD-U90-2, recorded in
//     app.js's own comment at the seed site) — a "view this day" deep-link
//     now lands on the right MONTH with no day pre-selected; inventing a
//     day-select affordance here would be a redesign, not a port, so the two
//     day-ordering tests this file used to pin for Timeline are retired
//     rather than repointed — there is no day state left to order a clear
//     against.
//   - Trends → Explore (S2-X4): the link itself still says data-route="trends"
//     (post-detail/view.js, unedited — old deep links transparently redirect via
//     REHOMED_ROUTES/router/index.js, the established pattern from the S1 swap).
//     app.js's navigate handler still checks `dest === 'trends'` (the caller's
//     literal pre-redirect value) but now seeds Explore's OWN one-shot fields —
//     state.exploreFocusPlatform / state.exploreHiddenPlatforms — so
//     loadRouteData can derive hiddenPlatforms from the loaded railPlatforms and
//     show only the post's platform on load, exactly as it did for the retired
//     standalone Trends screen's state.trends.focusPlatform/hiddenPlatforms.
//
// Because app.js is a DOM-dependent monolith with no exported internals, these
// tests use the source-inspection idiom established by campaign-app-wiring.test.js
// and profile-app-wiring.test.js: grep the source text for the code patterns that
// must be present to satisfy the wiring contract.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');

const ROOT = path.resolve(__dirname, '..');
const APP_JS = fs.readFileSync(path.join(ROOT, 'renderer', 'social', 'app.js'), 'utf8');
// seam E4: loadRouteData() (the focusPlatform post-load consumption) and the
// shared redirect+clear block navigateTo() wraps both moved verbatim to
// router/index.js — pins on that content read this file instead of APP_JS.
const ROUTER_JS = fs.readFileSync(path.join(ROOT, 'renderer', 'social', 'router', 'index.js'), 'utf8');
// S2-X4: the focusPlatform state field is now Explore's OWN
// state.exploreFocusPlatform, declared in its registerScreen()'s stateInit
// (screens/explore/index.js) rather than the shared state/index.js literal —
// see that file's stateInit comment for why (Explore, not a shared module,
// is the sole consumer now that screens/trends/** is deleted).
const EXPLORE_INDEX_JS = fs.readFileSync(path.join(ROOT, 'renderer', 'social', 'screens', 'explore', 'index.js'), 'utf8');

// ── state init ────────────────────────────────────────────────────────────────

test('screens/explore/index.js: state.exploreFocusPlatform initialized to null', () => {
  assert.match(EXPLORE_INDEX_JS, /exploreFocusPlatform:\s*null/, 'exploreFocusPlatform: null in Explore\'s stateInit');
});

// ── navigate → calendar|timeline (U-90/RUL-07: both redirect to Content) ────

test('app.js navigate→calendar: parses data-date into a \'YYYY-MM\' cursor and assigns it to contentCalMonth', () => {
  // Must parse YYYY-MM-DD, zero-pad into 'YYYY-MM', and set
  // state.contentCalMonth to it — the single-string cursor
  // screens/content/calendar.js's `_monthOf` reads, replacing the retired
  // {year, month} pair.
  assert.match(
    APP_JS,
    /_calNavMonth\s*=\s*`\$\{String\(cy\)\.padStart\(4,\s*'0'\)\}-\$\{String\(cm\)\.padStart\(2,\s*'0'\)\}`/,
    'the parsed date is formatted into the zero-padded YYYY-MM cursor string',
  );
  assert.match(APP_JS, /if\s*\(_calNavMonth\s*!=\s*null\)\s*state\.contentCalMonth\s*=\s*_calNavMonth/, 'contentCalMonth assigned post-clear from the parsed cursor');
});

// SD-U90-2 (recorded in app.js's own comment at the seed site): Content's
// calendar pane carries no DAY-selection state at all — Timeline's own
// timelineMonthSelectedDay (itself the direct replacement for the originally
// retired Calendar screen's calendarSelectedDay) has no surviving equivalent.
// A "view this day" deep-link now lands on the right MONTH with no day
// pre-selected. This file used to pin two tests proving the day field's
// state-clear-then-reassign ORDER; there is no day field left to order a
// clear against, so both are retired rather than repointed to a state field
// that does not exist.

test('app.js navigate→calendar|timeline: fires on EITHER the old Calendar or the old Timeline caller value, gated on data-date', () => {
  // Both 'calendar' (the S1-era caller literal) and 'timeline' (the S3-T4-era
  // caller literal, itself never updated when RUL-07 killed the screen it
  // named) still redirect to the same live Content pane — the gate accepts
  // either dest so neither generation of deep-link caller breaks.
  assert.match(APP_JS, /\(dest\s*===\s*'calendar'\s*\|\|\s*dest\s*===\s*'timeline'\)\s*&&\s*target\.dataset\.date/, 'calendar branch gated on (dest===calendar || dest===timeline) + data-date');
});

// ── navigate → trends (S2-X4: redirects to Explore) ──────────────────────────
// The link itself still says data-route="trends" (post-detail/view.js is
// unedited — REHOMED_ROUTES redirects it transparently). `dest` in app.js's
// navigate handler is the caller's LITERAL pre-redirect value, so the gate
// stays `dest === 'trends'`; only the SEEDED fields changed, from
// state.trends.focusPlatform/hiddenPlatforms to Explore's own
// state.exploreFocusPlatform/exploreHiddenPlatforms.

test('app.js navigate→trends: sets exploreFocusPlatform from data-platform', () => {
  assert.match(APP_JS, /state\.exploreFocusPlatform\s*=\s*_trendsNavPlatform/, 'exploreFocusPlatform seeded from _trendsNavPlatform');
});

test('app.js navigate→trends: resets exploreHiddenPlatforms to an empty array alongside exploreFocusPlatform', () => {
  assert.match(APP_JS, /state\.exploreHiddenPlatforms\s*=\s*\[\]/, 'exploreHiddenPlatforms cleared when exploreFocusPlatform is set');
});

test('app.js navigate→trends: only fires when dest === "trends" and data-platform is present', () => {
  assert.match(APP_JS, /dest\s*===\s*'trends'\s*&&\s*target\.dataset\.platform/, 'trends branch gated on dest + data-platform');
});

// ── exploreFocusPlatform consumption in loadRouteData ────────────────────────
// Seam E4: loadRouteData() moved verbatim from app.js to router/index.js —
// these pins read ROUTER_JS instead of APP_JS. S2-X4: the route check is now
// 'explore' (the standalone 'trends' route is deleted; REHOMED_ROUTES has
// already redirected state.route to 'explore' by the time loadRouteData runs).

test('router/index.js loadRouteData: consumes exploreFocusPlatform after screen.load, derives exploreHiddenPlatforms from railPlatforms', () => {
  assert.match(ROUTER_JS, /state\.route\s*===\s*'explore'\s*&&\s*state\.exploreFocusPlatform/, 'exploreFocusPlatform consumption gated on route=explore');
});

test('router/index.js loadRouteData: clears exploreFocusPlatform (one-shot) before deriving hidden set', () => {
  assert.match(ROUTER_JS, /state\.exploreFocusPlatform\s*=\s*null/, 'exploreFocusPlatform cleared after consumption');
});

test('router/index.js loadRouteData: derives newHidden from railPlatforms filtering out the focus platform', () => {
  assert.match(ROUTER_JS, /allKeys\.filter\s*\(\s*\([^)]*\)\s*=>\s*[^!]*!==\s*focus\s*\)/, 'newHidden derived by filtering allKeys to exclude focus');
});

test('router/index.js loadRouteData: reloads explore screen after applying newHidden when there are platforms to hide', () => {
  // S2-X4: newHidden is now a plain array (Array.prototype.filter's return),
  // not a Set — matching state.exploreHiddenPlatforms's own array shape
  // (handlers.js's ensureExploreState uses Array.isArray, not `instanceof Set`
  // like the retired state.trends.hiddenPlatforms did) — so the gate is
  // `.length > 0`, not `.size > 0`.
  assert.match(ROUTER_JS, /newHidden\.length\s*>\s*0/, 'second load gated on non-empty newHidden');
  assert.match(ROUTER_JS, /state\.exploreHiddenPlatforms\s*=\s*newHidden/, 'exploreHiddenPlatforms updated to newHidden before second load');
});
