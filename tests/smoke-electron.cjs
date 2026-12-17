// Live Electron smoke + per-route screenshotter (NOT in the npm-test glob).
// Usage: node tests/smoke-electron.cjs [route1 route2 ...]
// Launches the real app, navigates each hash route, screenshots to tests/__shots__/,
// asserts design markers in the live DOM, exercises drill-ins, and prints any
// console/page errors. This is the "real eyes" gate for the 3.5 rewire.
//
// CRITICAL: requires a single-instance Electron lock to be free — quit the
// dev instance before running. See REWIRE-AND-TEST.md.
'use strict';

const { _electron: electron } = require('playwright-core');
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');

// ── How long this sweep takes, stated as evidence rather than folklore ───────
//
// Four separate gate runs (unit 8R, unit 9, the fix wave, unit 10) have now
// been reported RED with "the Electron app exited mid-run" when what actually
// happened is that the CALLER's timeout killed the run. Every one of them cost
// a retry budget and a phantom hunt for a route defect that does not exist —
// unit 10's three attempts died at 46% / 87% / 87% of the sweep under 3-minute
// and 5.5-minute caller timeouts. An uninterrupted empty-data sweep on the
// same tree then took 6m29s — so those three deaths imply a total run of
// 6.5 / 6.3 / 6.3 min. They were kills, to the second; the `meeting` route
// they were blamed on captures cleanly on every unkilled run.
//
// The harness could not help, because it printed no wall clock at all: a
// reader had no way to tell "died 20 seconds in" (a real crash) from "died
// 5m29s into a 6m sweep" (a kill), and the four-minute budget it did print was
// measured before units 8R/9/10 added 30-odd captures, so it was wrong in the
// dangerous direction. So: time every run, print the elapsed on BOTH the
// finished and the aborted path, and name the external-kill hypothesis FIRST
// in the abort message, since it is the demonstrated cause 4 times out of 4.
const RUN_STARTED_AT = Date.now();
// Measured 2026-07-25: 6m29s for the empty-data sweep (86 captures) and 7m11s
// for the populated-clone sweep (94 captures, and every drill-in real rather
// than skipped). Rounded UP past the slower of the two, because rounding down
// is what caused the four false REDs above. Update it when the route list
// grows again — SMOKE_ELAPSED on every run is what makes that next update a
// measurement rather than another guess. Callers should allocate roughly
// double: a populated clone renders more, and a loaded machine renders slower.
//
// U-90 (W4, ruling C-1 + RUL-07 + U20-SWAP-RECIPE.md) considered a bump and
// found none warranted: 'timeline' (1 walked entry) is deleted and
// 'connections' (1 walked entry) is added — net zero captures — while
// 'today-signals'/'today-goals' (2 walked entries) are deleted with nothing
// added in their place (the board has no sub-tabs) and
// drillInTimelineMonthEvent (1 drill-in) is deleted with no replacement. The
// net change is fewer captures and fewer drill-in waits, not more — left at 8
// rather than guessed downward, since a live re-measurement (SMOKE_ELAPSED)
// is the only honest way to lower it.
const EXPECTED_SWEEP_MINUTES = 8;

function formatElapsed(ms) {
  const total = Math.round(ms / 1000);
  return `${Math.floor(total / 60)}m${String(total % 60).padStart(2, '0')}s`;
}

// ── Route list ────────────────────────────────────────────────────────────────
// Keys are the exact ROUTE_KEY values read from app.js's state.route /
// localStorage (ROUTE_KEY = 'sa_route'). Refreshed at S8-I1 to match the
// CURRENT layout/shell.js NAV_ITEMS (10 routes, DESIGN-SPEC.md §1's final
// order): roster, today, timeline, explore, music, content, audience, data,
// settings, admin. This list was stale from before S1 (still had
// scrapers/sync/export/trends/compare and a
// settings-health pseudo-route that no longer exists) — flagged by live-qa;
// S1-U4 retired scrapers/sync/export into the Data screen's own section pills
// (added 'data' as its own route) and S1 also retired settings' Health
// mini-route into Data's 'health' section (no longer a settings sub-section
// at all, so 'settings-health' is dropped rather than repointed — Data's
// 'health' section has no standalone pseudo-route entry here since it isn't
// reachable via a settings sub-nav click the way connections still is).
// S2-X4 retired trends/compare into Explore (added 'explore', dropped both).
// S3-T4 retired calendar into Timeline (added 'timeline', dropped 'calendar').
// S4-U2 (THE HOME SWAP) retired dashboard into Today (added 'today', dropped
// 'dashboard' — Today sits in the SAME first-Social-section slot AND is now
// the boot default/home route). S5-M4 (THE MUSIC SWAP) retired discography
// and playlisting into Music (added 'music', dropped both — a 2-for-1
// collapse: Music sits in Discography's former slot, and Playlisting's own
// slot right after it is simply gone). S6-C5 (THE CONTENT SWAP) retired posts
// and post-detail into Content (added 'content', dropped 'posts' —
// post-detail was never its own top-level route — a 2-for-1 collapse: Content
// sits in Posts' former slot, mirroring Music's own 2-for-1 shape).
// S7-FIX-1 (live-qa send-back, docs/v5-redesign/S7-AUDIENCE-DECISIONS.md):
// Audience was registered at S7-A1 but never added to NAV_ITEMS — this
// ALL_ROUTES list is exactly why the gap went unnoticed by a routine full
// walk (`navigateTo(audience)` failed with "no nav button found" when run
// explicitly; the default sweep below never even tried it). Added 'audience'
// after 'music', matching its real nav position.
// S8-I1 (docs/v5-redesign/S8-ADMIN-DECISIONS.md D4, THE TEAM RETIREMENT):
// 'team' dropped — it is no longer a NAV_ITEMS route (no nav button exists to
// click, so navigateTo(page, 'team') would now fail exactly as it should).
// Its pairing/sync half recomposed into the Data screen's new "Devices &
// Sync" section pill (covered by the 'data-devices' pseudo-route below, same
// settings-<section> pattern the Settings pseudo-routes use); its
// fleet-health half is superseded by the new 'admin' route, added here in
// its final NAV_ITEMS position (last, per DESIGN-SPEC.md's final nav order).
// TOPBAR UNIT (overnight-shell unit 1, TASK 1D): the shell swapped from a
// sidebar (every route a standalone nav button) to a topbar where 'data',
// 'settings', and 'admin' are `placement: 'menu'` — peripheral routes that
// only exist in the DOM once the account menu is opened (layout/shell.js
// NAV_ITEMS). The list itself is UNCHANGED (still the same 11 entries) —
// only navigateTo()'s click strategy below had to learn the new menu-homed
// path. See navigateTo()/clickRouteButton()'s own header comment for the
// generic fix.
//
// U-90 (W4, THE ISLAND): the topbar itself was re-skinned again into the
// floating "island" chrome (layout/shell.js's `#chrome`/`#island`) — the five
// `placement: 'primary'` routes now render as `.tab` pills inside
// `#island #tabs` instead of a standalone `.tb-routes` rail, and the old
// "More" overflow menu (`more-menu-toggle`) is GONE (U03-PIN-TABLE.md pin 5:
// "island has no More menu"). Settings additionally grew a THIRD reachability
// path — a standing gear-circle button in the right group (`.cpill--circ`)
// that is a real `[data-action="route"][data-route="settings"]` outside any
// popover — so it is found by clickRouteButton()'s tier 1 (direct) exactly
// like a primary tab. Roster moved OFF the account menu and onto the
// WORKSPACE popover (`#wsmenu`, opened via `chrome-wsmenu`, not
// `account-menu-toggle`) — see clickRouteButton()'s own header comment below
// for the updated 3-tier strategy this forced.
//
// U-90 (W4, ruling C-1): 'connections' is PROMOTED out of Settings into a
// first-class route and the island's fifth tab pill (layout/shell.js
// NAV_ITEMS) — added to this list. It carries NO subbar/section state of its
// own (screens/connections/index.js registers no `subbar()`; its `connLane`
// filter is an in-body pill, not a topbar segment, and is never persisted to
// localStorage), so the bare-route law (UNIT-8 REDO, this file's own header
// above) does not require a `connections-<section>` pseudo-route the way
// Settings/Data do — one bare 'connections' entry is honest and sufficient.
//
// U-90 (W4, RUL-07 — TIMELINE IS KILLED): 'timeline' is REMOVED from this
// list. Removed = killed from the IA, not hidden — screens/timeline/** and
// styles/20-timeline.css are deleted, and there is no longer any nav button
// or registered screen for the walk to reach. Its calendar surface was
// already legitimately rehomed into Content by CONTENT-CALENDAR.html before
// tonight (S3-T4) — that capture is Content's own, not a Timeline stand-in —
// so no replacement entry is added for it here. `drillInTimelineMonthEvent`
// below is repointed to Content's own day→post rail for the identical reason
// (see that function's own header comment).
//
// U-90 (W4, THE TODAY SWAP — U20-SWAP-RECIPE.md): the briefing Today (three
// topbar sub-tabs: Briefing/Signals/Goals) is DELETED along with its
// `subbar()` hook — screens/today/index.js's `registerScreen('today', …)` now
// registers ONLY the customizable widget board, which has no subbar and
// therefore no persistent "section" state at all (core/screens.js's
// `subbar()` contract: a screen with none leaves it `undefined`, and
// `renderSubbar()` no-ops on that). The two pseudo-routes this used to need —
// 'today-signals' and 'today-goals' — are REMOVED from this list (their
// `[data-action="subbar-select"]` segments no longer exist to click), and
// TODAY_SECTION_ROUTES below is now empty. The bare 'today' entry alone
// captures the board — still first, still the pixel-gate positive reference —
// and needs no section re-assertion since there is only ever one surface to
// photograph.
//
// U-90 (W4, ruling C-1 + RUL-07 — THE ISLAND SWAP, supersedes the topbar-unit
// paragraph above wherever the two disagree): the flow topbar (`.tb-routes`,
// the "More" overflow menu) is RETIRED — replaced by the floating chrome
// islands (layout/shell.js). Three route-list consequences:
//   (a) 'timeline' is DELETED. RUL-07: Timeline is KILLED — removed from the
//       IA, not hidden, and does not come back without a new ruling. Its
//       calendar surface was already legitimately rehomed into Content by
//       CONTENT-CALENDAR.html (a brand-new CSS-grid view, not a port of
//       timeline/month-view.js) — there is no pseudo-route to redirect to,
//       because Content's own 'content' entry already walks that surface.
//   (b) 'connections' is ADDED, in 'timeline''s former list position —
//       promoted out of Settings into a first-class route and the island's
//       fifth tab pill (screens/connections/**, CONNECTIONS-REFINED.html).
//       The Settings sub-section it was promoted FROM kept its own
//       'settings-connections' pseudo-route at the time — two distinct
//       surfaces, two distinct captures. U-91-T (W4) retired that second
//       capture: U-73's rail chassis has no 'connections' section at all, so
//       the promotion is now a true move rather than a fork, and this route
//       is the only Connections surface left to photograph.
//   (c) the island's five PRIMARY tab pills are exactly
//       today/content/music/explore/connections (layout/shell.js NAV_ITEMS,
//       `placement: 'primary'`) — 'audience' lost its tab-pill placement in
//       the same ruling (U-90 demoted it back out; register contract
//       question G4 is still open) and is reachable ONLY via the ⌘K command
//       palette now, not via any chrome button at all. clickRouteButton()'s
//       own header comment carries the mechanics of that third path.
// The bare 'today' entry ALSO changed shape, independently, at the same
// integration gate: U20-SWAP-RECIPE.md's board-over-briefing swap deleted
// the sectioned briefing Today (SECTIONS/DEFAULT_SECTION/subbar()) in favour
// of THE CUSTOMIZABLE WIDGET BOARD (screens/today/view.js's
// renderTodayBoardPage) — a single unified surface with no sub-tabs at all.
// 'today-signals'/'today-goals' are consequently DELETED (there is no rail
// left to click; see TODAY_SECTION_ROUTES's own former header comment, now
// removed along with the constant) — 'today' is the ONLY Today capture.
//
// UNIT-8 REDO (post-542ce01 send-back, GROUND-TRUTH-DIGEST.md + KICKOFF.md
// §5 item 8): THE BARE-ROUTE LAW — never list a bare route that owns
// persistent SECTION state; list one self-asserting `<route>-<section>`
// pseudo-route per section instead.
//
// Root cause of the byte-identical `route-settings-light.png` /
// `route-settings-connections-light.png` pair (both themes): it was never a
// screenshot-writer bug — the two captures really were the same screen.
// `state.settingsSection` is continuous in-session state, persisted to
// localStorage (`sa_settings_section`) and re-hydrated at BOOT ONLY; an
// in-session route revisit deliberately does NOT reset it (returning to
// Settings resumes where you were). `navigateTo()` for a BARE route only
// clicks that route's nav button and asserts nothing about which section
// should show. Because `'settings-connections'` sat immediately before the
// bare `'settings'` entry, it left `settingsSection = 'connections'` behind,
// and the very next entry re-rendered Connections under the name "settings"
// → identical DOM → identical PNG bytes. The "Settings screenshot" the owner
// reviewed at unit 8 was therefore never Settings' own landing surface at
// all — which is exactly how a screen with a boxed legacy local-nav card
// cleared a gate that included screenshots.
//
// The fix is structural, in three parts:
//   (a) the bare `'settings'` entry is GONE and stays gone;
//   (b) EVERY Settings section has its own self-asserting pseudo-route below.
//       A pixel gate cannot reject a surface it never renders, so every LIVE
//       section must be captured. U-91-T (W4) re-derived "live" against the
//       current tree rather than the retired subbar: the set is now
//       screens/settings/rail.js's ten SETTINGS_SECTION_IDS, not
//       screens/settings/index.js's five SECTION_SEGMENTS. See
//       SETTINGS_SECTION_ROUTES's own header for what happened to the two ids
//       that did not survive the flip;
//   (c) the bare `'data'` entry is ALSO gone, for the same reason: Data owns
//       `state.dataSection` and the old list only survived by the accident of
//       listing `'data'` BEFORE `'data-devices'`. It is now `'data-collect'`
//       (+ `'data-export'`, which is where Scraping's and Export & Sync's
//       retired Settings controls were merged, so both merges are witnessed).
// A cross-capture byte-identity assertion (see assertNoDuplicateShots below)
// is the durable fence that catches this whole class on day one, without
// having to predict which screen grows section state next.
// UNIT 9: the CLI override is read only when this file IS the entry point.
// Once the module is requirable (see the exports at the bottom), a bare
// `process.argv.slice(2)` would resolve to the TEST RUNNER's argv — under
// `node --test tests/*.test.js` that is ~200 test filenames, and the contract
// test would end up asserting against a route list made of paths. `argv` is a
// property of being run, not of being loaded.
const CLI_ROUTES = require.main === module ? process.argv.slice(2) : [];
const ALL_ROUTES = CLI_ROUTES.length
  ? CLI_ROUTES
  : [
    // The BARE 'today' entry MUST stay FIRST: it lands on the default sub-tab
    // and is what keeps `route-today-{light,dark}.png` alive as the pixel-gate
    // POSITIVE REFERENCE named in HANDOFF-OPUS5-RESUME.md §5.1. Renaming it
    // (the way 'data' became 'data-collect') would destroy that reference.
    //
    // U-90 (W4, U20-SWAP-RECIPE.md): the board-over-briefing swap deleted the
    // sectioned briefing Today (BRIEFING/SIGNALS/GOALS sub-tabs, ruled
    // 2026-07-25 Q-FW-1) in favour of a single unified customizable widget
    // board with NO sub-navigation at all — screens/today/index.js's
    // registerScreen('today', …) registers no `subbar` hook, so there is no
    // `[data-action="subbar-select"]` rail to click. 'today-signals' and
    // 'today-goals' are DELETED for the same reason 'today-briefing' was
    // dropped before them (byte-identical to the bare capture, tripping
    // assertNoDuplicateShots for a reason that is not a defect) — except this
    // time there is no replacement pair, because there is no second state
    // left to distinguish. `route-today-{signals,goals}-*.png` from earlier
    // runs are now orphaned artifacts, same fate as `-briefing-` before them.
    'today',
    'explore', 'connections', 'content',
    // WAVE-4 LIVE-QA (bug 8) — 'data-collect' / 'data-export' / 'data-devices'
    // and 'audience' are GONE from the walk, with 'admin' below them. All five
    // name RETIRED routes (core/retired-routes.js's RETIRED_ROUTES holds
    // 'data', 'admin' and 'audience'), so navigating to any of them now
    // resolves to Today and raises the retirement toast — CORRECT product
    // behaviour that this harness was still scoring as failure: 20 design-
    // marker failures (every capture found Today's markup under a Data /
    // Audience / Admin name), 4 duplicate-shot pairs (all five routes
    // photographing the same Today screen), and 25 section asserts (the
    // pseudo-routes could not assert a section on a screen they never
    // reached). The rejection itself is covered, by import rather than by
    // literal, in tests/retired-route-rejection.test.js; a pixel gate cannot
    // photograph a surface the build does not ship, and pretending otherwise
    // was costing 49 false failures per sweep.
    'music',
    // ROUTES-FIX: Status (1.8.3 safety-net screen) is reached by its real
    // sidebar row; the walk had never included it.
    'status',
    // U-91-T (W4 tests-reconcile): the five 'settings-<section>' entries here
    // named the LEGACY subbar body's segment ids. U-73 flipped
    // screens/settings/index.js's `stateInit.settingsView` to 'rail' with
    // nothing left to set it back, so the legacy body is unreachable and the
    // ten-section RAIL chassis (screens/settings/rail.js's
    // SETTINGS_SECTION_IDS, SETTINGS-REFINED.html:406-421) is the only Settings
    // surface a user can reach. The table is repointed at that ground truth,
    // in rail order:
    //   • 'connections' and 'personas' are GONE from this list. Connections
    //     was promoted to the first-class 'connections' route (U-90 ruling
    //     C-1) and is already walked above — keeping a settings-connections
    //     pseudo-route would have photographed a surface no navigation
    //     reaches. Personas & Accounts has NO rail home at all: that is a
    //     SETTINGS DEFECT (screens/settings/personas.js is orphaned), reported
    //     to the morning list rather than papered over by pointing its
    //     pseudo-route at some other section — a capture that silently shows a
    //     different screen under the name "personas" is the exact unit-8
    //     failure this whole pseudo-route shape exists to kill.
    //   • the five NEW ids (capture/team/sync/data/engine/diagnostics/danger,
    //     seven in total) are sections that exist and are user-reachable, and
    //     a pixel gate cannot reject a surface it never renders (UNIT-8 REDO
    //     part (b), applied to the current section set instead of the retired
    //     one). Five walked entries become ten.
    // 2026-09-25 optimize-16 w1a (DESIGN-1.6 §5.9): Settings is SEVEN job
    // pages; every retired id resolves to one of them through
    // screens/settings/alias.js, so the walk photographs the seven.
    'settings-general', 'settings-connections-keys', 'settings-calendars', 'settings-artists',
    'settings-team', 'settings-alerts', 'settings-data', 'settings-advanced',
    // (Wave-4 bug 8: 'admin' removed here — see the note above 'music'.)
    // UNIT 9 — appended LAST, deliberately (UNIT-9-BUILD-BRIEF.md §7.1).
    // Four of these five are NON-ROUTE SURFACES: a docked shell column
    // (journal), a full-window layer (meeting) and two dev-switched boot
    // screens (onboarding/login). They open ON TOP OF or INSTEAD OF a host
    // route, so a recipe that leaked its open state into the next capture
    // would contaminate whatever route ran after it. Appending them last
    // means the established pixel-gate positive reference (route-today-*) is
    // already on disk before any of them opens, so a leak can never rewrite
    // the reference it is judged against. U-90: `route-timeline-*` is no
    // longer a second reference — the route is deleted (RUL-07) — see
    // smoke-harness-contract.test.js's own matching update. Each recipe still
    // CLOSES and re-asserts closed (NON_ROUTE_SURFACES below) — the ordering
    // is a second fence, not the only one.
    // 'roster' is a real registered route, but its nav button is
    // manager-only (layout/shell.js's renderArtistSwitch roster-button
    // gate), so it needs its own sa_profile recipe and runs last of all.
    // B2a — 'meeting' RETIRED from the walk. Meeting Mode's only two
    // entries were the palette command (removed by F-41: it presented a
    // report and this build has no report source) and the "Present"
    // button in Data → Export, whose own route is retired. The recipe
    // below therefore could not open the surface from anywhere, and a
    // recipe that can never open reports a defect against the harness
    // rather than against the product. The LAYER is dormant, not deleted
    // (see screens/meeting/index.js); it returns to this walk with the
    // report source F-41 named as the condition of its return.
    'journal', 'onboarding', 'login', 'roster',
  ];

// UNIT 9 §7.1 — the fixture pass's own capture names.
//
// NOT ALL_ROUTES entries, on purpose. ALL_ROUTES drives walkRoutes(), which
// runs four times (light/dark × 1280/1024); listing these there would make
// the walk try to photograph them inline, when the whole point is that they
// are the SAME two surfaces re-captured after `sa_dev_fixtures` is flipped on
// (a one-shot leg that owns a reload on either side of itself). The two
// things the brief wants "own ALL_ROUTES entries" FOR are both preserved:
//   • assertNoDuplicateShots covers them, because that fence reads
//     `capturedShots` (recordShot) and not this list — so a fixtures capture
//     that came back byte-identical to its honest-empty twin still FAILS,
//     which is exactly the proof that the populated state really rendered;
//   • the prune step's `expected` set unions them (see main()), so they are
//     never reported as orphaned/unwalked evidence.
const FIXTURE_SURFACES = ['journal-fixtures', 'roster-fixtures'];

// Settings sections re-homed behind the topbar SUBBAR (UNIT-8 REDO: Settings
// no longer has an in-body local-nav rail — the page-grammar law reserves a
// local rail for Explore only; every other screen's view segments are a
// topbar subbar, exactly like Data's own 'data-devices' below). Each pseudo-
// route below navigates to 'settings' THEN clicks its own
// `[data-action="subbar-select"][data-segment="<id>"]` segment — the SAME
// mechanism DATA_SECTION_ROUTES already uses, not the retired
// `settings-set-section` local sub-nav click. This is what makes every
// capture self-asserting: it doesn't matter what section was active before,
// because the click always re-asserts the section this pseudo-route wants.
//
// GROUND TRUTH (U-91-T, W4): every id here must name a section in
// `screens/settings/rail.js`'s SETTINGS_SECTION_IDS — the ten-section rail
// chassis, which is the ONLY reachable Settings body since U-73 flipped
// `stateInit.settingsView` to 'rail' (screens/settings/index.js:360) and
// `subbar(ctx)` began permanently returning null for this screen (FR-12: the
// in-body switch wins, the subbar retires). The pre-flip table named
// screens/settings/index.js's SECTION_SEGMENTS, which no longer draws
// anything; three of its five ids still exist on the rail, and two do not.
//
// The two that do not are handled honestly, not repointed:
//   'connections' → promoted to the first-class 'connections' ROUTE (U-90
//                   ruling C-1), already walked in ALL_ROUTES above.
//   'personas'    → had NO home on the rail; screens/settings/personas.js was
//                   orphaned. Reported as a Settings defect (morning list) and
//                   deliberately NOT aliased onto another section, because a
//                   capture that shows Workspace under the filename "personas"
//                   is the unit-8 wrong-screen failure again. U3.1 (audit F-02)
//                   fixed the defect at its source — `personas` is now a rail
//                   section of its own, so it gets its own pseudo-route below.
//
// An unrendered surface cannot be rejected by a pixel gate, so all eleven
// reachable sections get a self-asserting pseudo-route.
const SETTINGS_SECTION_ROUTES = {
  // 2026-09-25 optimize-16 w1a: the seven job pages (DESIGN-1.6 §5.9).
  'settings-general': 'general',
  'settings-connections-keys': 'connections-keys',
  'settings-calendars': 'calendars', // 1.7 U0
  'settings-artists': 'artists',
  'settings-team': 'team',
  'settings-alerts': 'alerts',
  'settings-data': 'data',
  'settings-advanced': 'advanced',
};

// S8-I1 (D4): the Data screen's own section pills, same pseudo-route pattern
// as SETTINGS_SECTION_ROUTES above — 'data-devices' exercises the new
// "Devices & Sync" section (the old Team & Devices screen's pairing/sync
// half, recomposed). TASK 7-SHELL (overnight-shell unit 7): the pill rail
// itself moved from the page body into the topbar subbar — navigateTo()'s
// click target updated accordingly (see its own header comment).
//
// UNIT-8 REDO: the LATENT twin of the Settings bug is fixed here rather than
// left as a comment. Data owns `state.dataSection` exactly the way Settings
// owns `state.settingsSection`, and the old ALL_ROUTES only escaped the
// byte-identical-capture bug because it happened to list the bare 'data'
// entry BEFORE the section-mutating 'data-devices' pseudo-route — accidental
// ordering, not structure. The bare entry is now converted to 'data-collect'
// (symmetry with the settings-<section> shape, per the redo brief's
// preferred option), and 'data-export' is added: Scraping's and Export &
// Sync's retired Settings controls were merged into Data → Collect and
// Data → Export respectively, so both merges now have a capture that proves
// they rendered. Every id must match a SECTION_SEGMENTS entry in
// screens/data/index.js.
// WAVE-4 LIVE-QA (bug 8): EMPTY, and kept as an empty map for the same reason
// TODAY_SECTION_ROUTES was — the branch in navigateTo() that reads it is the
// documented shape for a sectioned route, and deleting the map would delete
// that shape along with the three retired entries. 'data' is a RETIRED route
// (core/retired-routes.js), so every one of its section pseudo-routes resolved
// to Today and then failed its own section assert. Restore an entry here only
// when the Data screen is un-retired.
const DATA_SECTION_ROUTES = {
};

// RETIRED (U-90, U20-SWAP-RECIPE.md): TODAY_SECTION_ROUTES used to map the
// sectioned briefing Today's three topbar sub-tabs (Briefing/Signals/Goals,
// OWNER RULING 2026-07-24 + 2026-07-25 Q-FW-1) to their own
// `[data-action="subbar-select"]` pseudo-routes, the same mechanism
// SETTINGS_SECTION_ROUTES/DATA_SECTION_ROUTES above still use. The board-
// over-briefing swap deleted the sectioned screen entirely — Today
// (screens/today/index.js's registerScreen('today', …)) registers no
// `subbar` hook at all now, so there is no rail left for a pseudo-route to
// click. The bare 'today' entry in ALL_ROUTES is the ONLY Today capture;
// see its own comment there for the full history.

// ── UNIT 9 — non-route surfaces (UNIT-9-BUILD-BRIEF.md §7.1) ─────────────────
//
// The three maps above all describe ROUTES (or sections of one). Unit 9 adds
// four surfaces that are not routes at all and that `clickRouteButton` can
// therefore never reach:
//   journal    — a right-docked shell column (U9-R1), opened by a topbar
//                toggle, that stays open across route changes;
//   (meeting)  — RETIRED from this harness (B2a): the full-window presentation
//                layer's two entry points are both gone (F-41 removed the
//                palette command; Data → Export is a retired route), so the
//                surface is unreachable and its recipe was removed with it.
//   onboarding — a dev-switched boot screen with NO nav entry anywhere
//   login        (U9-R13/R14: the only way in is core/dev-switch.js's
//                `devScreen()`, read once by app.js's boot hook).
//
// Each recipe is four parts, in the SAME discipline selectSubbarSegment
// established and for the same reason: **a click is a REQUEST, a post-render
// DOM read is the CONFIRMATION.**
//   open(page)        — navigate to the host route, then perform the entry.
//   assertOpen(page)  — read the live DOM. Returns { ok, detail }.
//   close(page)       — perform the exit (MANDATORY: an unclosed surface
//                       would leak into whatever capture ran next).
//   assertClosed(page)— read the live DOM again and prove it is gone.
// Failures accumulate into `sectionAssertFailures` rather than throwing, so
// one broken recipe cannot abort the sweep — main() turns a non-empty list
// into a hard fail. A recipe that cannot even OPEN reports "would photograph
// whatever was already on screen", which is the same sentence, and the same
// defect class, as a subbar segment that never landed.
//
// `open`/`close` never assert; `assertOpen`/`assertClosed` never click. The
// split is what keeps a recipe from "confirming" its own request.
const NON_ROUTE_SURFACES = {
  journal: {
    // Host = Today. Reached through navigateTo (not clickRouteAndSettle) so
    // the bare-Today entry's own 'signals' re-assertion still happens — the
    // Journal compresses the route body, it does not replace it, so WHICH
    // body it is compressing is part of the capture.
    async open(page) {
      await navigateTo(page, 'today');
      await tryClickBySelector(page, '[data-action="journal-toggle"]');
      await page.waitForTimeout(900);
    },
    async assertOpen(page) {
      const s = await page.evaluate(() => {
        const btn = document.querySelector('.tb-journal-btn');
        const panel = document.querySelector('.jr-panel');
        const main = document.querySelector('.shell-body > main');
        return {
          panel: !!panel,
          expanded: btn ? btn.getAttribute('aria-expanded') : null,
          // U9-R1's structural claim, read from the live DOM rather than
          // trusted from CSS: the panel is a SIBLING of the routed body
          // inside `.shell-body`, never a descendant of <main>.
          insideMain: !!document.querySelector('main .jr-panel'),
          ariaModal: panel ? panel.getAttribute('aria-modal') : null,
          role: panel ? panel.getAttribute('role') : null,
          // B2d (2026-08-25): the scrim is rendered at BOTH widths and gated
          // by CSS, so its mere presence in the DOM says nothing. What is
          // read is whether it PAINTS — `display` — which is the thing the
          // dock's "no scrim" contract was ever actually about.
          backdrop: (() => {
            const b = document.querySelector('.jr-backdrop, .drawer-backdrop');
            return b ? getComputedStyle(b).display !== 'none' : false;
          })(),
          // …and the stacking answer, sampled rather than assumed: at sheet
          // width a click at a topbar tab's position must NOT reach the tab.
          // This is the live-QA send-back that B2d closes — the topbar sits
          // outside `.shell-body`, so the pointer-events guard below could
          // never reach it and a tab click navigated under the open dialog.
          tabReachable: (() => {
            const tab = document.querySelector('.tab[data-action="route"]');
            if (!tab) return null;
            const r = tab.getBoundingClientRect();
            const hit = document.elementFromPoint(
              Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2),
            );
            return !!(hit && (hit === tab || tab.contains(hit)));
          })(),
          // B2c: the guard, sampled rather than assumed. `pointer-events` is
          // what decides whether the covered route body is genuinely inert.
          mainPointerEvents: main ? getComputedStyle(main).pointerEvents : null,
          width: window.innerWidth,
        };
      });
      // B2c · THE PANEL IS TWO SURFACES AND THIS RECIPE NOW KNOWS WHICH ONE.
      // Above 900px the Journal is a docked shell column: it compresses the
      // route body and never covers it, so it must NOT be a modal. At or
      // below 900px the CSS turns it into a sheet that covers the body, and
      // core/overlay-modality.js correctly makes it role="dialog"
      // aria-modal="true" with a focus trap — which this recipe used to read
      // as a failure, because it asserted "never a modal" at every width.
      //
      // The rule is now the honest one, and it is STRICTER at both widths:
      // docked must be non-modal AND leave the body interactive; covering
      // must be modal AND actually block the body it covers. A sheet that
      // declares aria-modal while the content underneath still takes clicks
      // is a modal for keyboard users and not for mouse users, and that is
      // the defect the guard closes.
      //
      // B2d (2026-08-25, live-QA send-back) — STRICTER AGAIN, on both halves.
      // The covering branch used to demand `!backdrop`, inherited from the
      // dock's contract, and it accepted a sheet with NO occlusion and a
      // fully live topbar stacked above it. A covering surface owes the whole
      // modal contract (core/overlay-modality.js:10-16), so covering now
      // REQUIRES a painting scrim and an unreachable topbar tab; docked still
      // forbids both, which is the claim "no scrim, the main window stays
      // fully interactive" always meant.
      const covering = s.width <= 900;
      const ok = s.panel && s.expanded === 'true' && !s.insideMain
        && (covering
          ? (s.ariaModal === 'true' && s.role === 'dialog' && s.mainPointerEvents === 'none'
             && s.backdrop === true && s.tabReachable === false)
          : (!s.ariaModal && s.mainPointerEvents !== 'none'
             && s.backdrop === false && s.tabReachable !== false));
      return {
        ok,
        detail: `.jr-panel=${s.panel}, tb-journal-btn[aria-expanded]=${s.expanded}, `
          + `inside<main>=${s.insideMain}, aria-modal=${s.ariaModal}, role=${s.role}, `
          + `scrim painting=${s.backdrop}, topbar tab reachable=${s.tabReachable}, `
          + `main pointer-events=${s.mainPointerEvents}, `
          + `width=${s.width} (${covering ? 'covering sheet — must block the body it covers' : 'docked column — must not be modal'})`,
      };
    },
    async close(page) {
      await tryClickBySelector(page, '[data-action="journal-toggle"]');
      await page.waitForTimeout(600);
    },
    async assertClosed(page) {
      const gone = await page.evaluate(() => !document.querySelector('.jr-panel'));
      return { ok: gone, detail: gone ? '.jr-panel gone' : '.jr-panel STILL PRESENT after toggle' };
    },
  },

  // B2a · the `meeting` recipe is REMOVED, not skipped. It walked
  // navigateTo('data-export') → [data-action="meeting-mode-enter"], and
  // both halves of that path are gone: F-41 removed the palette command and
  // the Data → Export route it entered from is retired. Leaving the recipe
  // in place with the surface unreachable produced four SECTION_ASSERT
  // failures a run, all of them saying the harness could not find a door
  // that no longer exists. `screens/meeting/**` still registers its actions
  // and Escape still leaves the layer — the code is dormant, and the
  // dormancy is stated at screens/meeting/index.js. When a real report
  // source lands, the entry point comes back and so does this recipe.

  onboarding: devScreenRecipe('onboarding', '.onb-page[data-onb="flow"]'),
  login: devScreenRecipe('login', '.onb-page[data-onb="login"]'),
};

// The two dev-switched boot screens share one recipe shape: write
// core/dev-switch.js's `sa_dev_screen` key, reload, let initSocialApp boot,
// then clear and reload back. The key name is NOT hardcoded twice — it is the
// single string that module documents as its ambient leg (DEV_SCREEN_KEY),
// and the reason the leg exists at all is that electron/main.js loads the
// renderer with `loadFile()` and no query string, so a query-only dev switch
// is structurally unreachable from this harness (Q-U9-3).
//
// The reload is the risk this recipe has to be honest about: if
// `page.reload()` does not work against the Electron renderer, these two
// surfaces cannot be photographed at all, and the correct response is to say
// so — never to capture the previous screen under an onboarding filename.
// See main()'s RELOAD_PROBE, which proves the mechanism ONCE, on the first
// attempt of the run, before any capture depends on it.
function devScreenRecipe(screenId, marker) {
  return {
    async open(page) {
      await page.evaluate((id) => {
        try { localStorage.setItem('sa_dev_screen', id); } catch (_) {}
      }, screenId);
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(2500);
    },
    async assertOpen(page) {
      const s = await page.evaluate((sel) => {
        const onbEl = document.querySelector('.onb-page');
        return {
          found: !!document.querySelector(sel),
          // Which dev screen the app actually booted into, read from the DOM
          // rather than assumed from the key we wrote — the two can disagree
          // (an unregistered screen id leaves app.js's getScreen() guard to
          // fall back to the persisted route), and that disagreement is
          // exactly the failure worth naming.
          onb: onbEl ? onbEl.getAttribute('data-onb') : null,
        };
      }, marker);
      return {
        ok: s.found,
        detail: s.found
          ? `${marker} found`
          : `${marker} MISSING (rendered .onb-page[data-onb]=${s.onb}) — the dev switch did not boot this screen`,
      };
    },
    async close(page) {
      await page.evaluate(() => {
        try { localStorage.removeItem('sa_dev_screen'); } catch (_) {}
      });
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(2500);
    },
    async assertClosed(page) {
      const gone = await page.evaluate(() => !document.querySelector('.onb-page'));
      return { ok: gone, detail: gone ? '.onb-page gone' : '.onb-page STILL PRESENT after clearing sa_dev_screen' };
    },
  };
}

// ── UNIT 9 — the Roster profile recipe (U9-R8 / carried Q-8R-1) ─────────────
//
// Roster IS a registered route, but its only entry point is the artist
// switcher's manager-only button (layout/shell.js's renderArtistSwitch
// roster-button gate), so in the default artist-mode profile there is no
// button for clickRouteButton to find and the screen goes unphotographed —
// which is the second independent reason Q-8R-1 ("mode control has no UI
// home") needs an owner answer: today the ONLY way a human or a harness
// reaches Roster is by hand-editing the `sa_profile` localStorage key.
//
// The recipe MERGES `modeId: 'manager'` into whatever profile is stored (it
// never replaces it) and restores the exact previous value afterwards,
// including the "there was no key at all" case — leaving manager mode set
// would put a Roster button in the topbar of every subsequent capture and
// silently invalidate the pixel-gate references.
const PROFILE_KEY = 'sa_profile';
// Harness-owned crash-recovery key (U9 REMEDIATION 2026-07-24). `open()`
// stashes the pre-mutation profile here BEFORE it writes manager mode, so a
// run that dies between open() and close() — a killed harness, a bash
// timeout, an app crash — still leaves a recorded way back in the userData
// dir. main()'s boot hygiene restores from it and clears it.
//
// Without it, an aborted run pins `modeId: 'manager'` into a re-used
// SMOKE_USER_DATA_DIR permanently, and every later capture inherits a Roster
// button nobody asked for. Observed exactly that: the timed-out 2026-07-24
// populated run left manager mode behind, and the next run's close() then
// faithfully "restored" the contamination.
const PROFILE_BACKUP_KEY = 'sa_smoke_profile_backup';
// Sentinel for "there was no sa_profile key at all" — localStorage cannot
// store null, and an empty string is a legitimate (if broken) stored value.
const PROFILE_ABSENT = ' absent';
let _rosterPrevProfile = null;
// Did open() actually run? close() must never "restore" a profile it never
// captured — that would DELETE a real stored profile on the skip path.
let _rosterOpened = false;
// What close() restored, for assertClosed to verify byte-for-byte.
let _rosterRestoredTo = null;

const ROSTER_SURFACE = {
  async open(page) {
    _rosterPrevProfile = await page.evaluate(({ key, backupKey, absent }) => {
      let prev = null;
      try { prev = localStorage.getItem(key); } catch (_) { prev = null; }
      // Stash BEFORE mutating — the whole value of the backup is that it is
      // written on the far side of nothing.
      try { localStorage.setItem(backupKey, prev === null ? absent : prev); } catch (_) {}
      let parsed = {};
      try { parsed = prev ? (JSON.parse(prev) || {}) : {}; } catch (_) { parsed = {}; }
      if (typeof parsed !== 'object' || Array.isArray(parsed)) parsed = {};
      try { localStorage.setItem(key, JSON.stringify({ ...parsed, modeId: 'manager' })); } catch (_) {}
      return prev;
    }, { key: PROFILE_KEY, backupKey: PROFILE_BACKUP_KEY, absent: PROFILE_ABSENT });
    _rosterOpened = true;
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(2500);
    await clickRouteButton(page, 'roster');
    await page.waitForTimeout(2000);
  },
  async assertOpen(page) {
    const s = await page.evaluate(() => ({
      page: !!document.querySelector('.roster-page'),
      route: localStorage.getItem('sa_route'),
    }));
    return {
      ok: s.page && s.route === 'roster',
      detail: `.roster-page=${s.page}, sa_route=${s.route}`,
    };
  },
  async close(page) {
    // Never touch the profile if open() never ran — see _rosterOpened.
    if (!_rosterOpened) {
      _rosterRestoredTo = undefined;
      return;
    }
    const prev = _rosterPrevProfile === undefined ? null : _rosterPrevProfile;
    _rosterRestoredTo = prev;
    await page.evaluate(({ key, backupKey, value }) => {
      try {
        if (value === null) localStorage.removeItem(key);
        else localStorage.setItem(key, value);
      } catch (_) {}
      // The backup exists to survive a CRASH between open and close. A clean
      // close has just done the restore itself, so the key must go — a stale
      // backup would make the next run's boot hygiene "recover" a profile
      // that was never lost.
      try { localStorage.removeItem(backupKey); } catch (_) {}
    }, { key: PROFILE_KEY, backupKey: PROFILE_BACKUP_KEY, value: prev });
    _rosterPrevProfile = null;
    _rosterOpened = false;
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(2500);
  },
  async assertClosed(page) {
    // "Closed" for Roster means the stored profile is EXACTLY what it was
    // before open() touched it — the screen itself is a real route and does
    // not have to disappear.
    //
    // U9 REMEDIATION 2026-07-24 — this used to assert `modeId !== 'manager'`,
    // which is only the same sentence as "restored" in the DEFAULT
    // artist-mode smoke profile. A populated workspace whose own stored
    // profile is manager (a manager's workspace is the normal case for
    // Roster to exist at all) made a correct restore report six failures per
    // run, for a state the harness neither created nor may silently "fix".
    // Assert RESTORATION, which is the invariant the harness actually owes,
    // and report the resulting mode + affordance as context rather than as
    // the verdict.
    const target = _rosterRestoredTo === undefined ? null : _rosterRestoredTo;
    const skipped = _rosterRestoredTo === undefined;
    const s = await page.evaluate(({ key, backupKey }) => {
      let raw = null;
      let backup = null;
      try { raw = localStorage.getItem(key); } catch (_) { raw = null; }
      try { backup = localStorage.getItem(backupKey); } catch (_) { backup = null; }
      let mode = null;
      try { mode = raw ? (JSON.parse(raw) || {}).modeId : null; } catch (_) { mode = null; }
      return { raw, backup, mode, btn: !!document.querySelector('[data-action="route"][data-route="roster"]') };
    }, { key: PROFILE_KEY, backupKey: PROFILE_BACKUP_KEY });
    if (skipped) {
      return { ok: true, detail: 'open() never ran — sa_profile untouched, nothing to restore' };
    }
    const restored = s.raw === target;
    const backupCleared = s.backup === null;
    const ok = restored && backupCleared;
    if (!restored) {
      return {
        ok,
        detail: `sa_profile NOT restored — stored modeId=${s.mode}, expected the byte-for-byte pre-open value `
          + `${target === null ? '(no sa_profile key at all)' : `${target.length} chars`}; `
          + `roster nav button present=${s.btn}`,
      };
    }
    return {
      ok,
      detail: `sa_profile restored byte-for-byte (modeId=${s.mode}${s.mode === 'manager' ? ' — this workspace already stored manager mode' : ''}), `
        + `roster nav button present=${s.btn}, crash-recovery key cleared=${backupCleared}`,
    };
  },
};
NON_ROUTE_SURFACES.roster = ROSTER_SURFACE;

// ── Design markers ────────────────────────────────────────────────────────────
// One distinctive wireframe marker per screen, sourced from each view file.
// Tolerant: log WARN and accumulate failedMarkers — do not crash early.
//
// today:       .board-page  (today/view.js's renderTodayBoardPage — U-90's
//              board-over-briefing swap, U20-SWAP-RECIPE.md. The ONE wrapper
//              both branches render (the no-artist "no board to draw" empty
//              state and the populated board), so it needs no fallback list;
//              replaces the retired briefing screen's `.tdy-page`.)
// explore:     .expl-screen  (explore/view.js — replaces trends/compare, S2-X4)
// connections: .cnxb  (screens/connections/view.js's renderConnectionsBoardView
//              — U-90 ruling C-1, promoted out of Settings into a first-class
//              route. The ONE wrapper every branch renders (`vm` absent, `vm.ok
//              === false`, and populated all open `<div class="page cnxb"`),
//              so it needs no fallback list. U-91-T: the LEGACY Settings
//              sub-section this used to be distinguished from is GONE — the
//              rail chassis has no 'connections' section, so there is no
//              'settings-connections' pseudo-route left to conflate it with,
//              and this is now the only Connections capture.)
// content:     .ctnt-chassis  (screens/content/view.js's _renderChassis — the
//              ported Content chassis, and the body the bare 'content' route
//              actually lands on. W4-CLOSE2 replaced `.posts-masthead`
//              (screens/content/library/view.js's _renderEyebrow), which is
//              the SAME stale-marker class as the five Settings markers
//              U-91-T retired one wave earlier — the fourth recurrence in
//              this file's history:
//                U-30 (THE CONTENT SWAP) made the Library SECTION *be* the
//                chassis. screens/content/index.js's render lambda derives
//                `ctx.contentView = 'posts'` whenever `contentSection` is
//                'library' (its default), and screens/content/view.js's
//                renderContentView returns `_renderChassis(ctx)` on exactly
//                that condition — the retired library body is now reachable
//                ONLY from the two retained sections (Comments, and the
//                conditional Post pill a cross-screen drill seeds), neither
//                of which the smoke walk visits. `.posts-masthead` therefore
//                names markup the walked route cannot emit: the check could
//                only ever fail, and (having no OR-list to hide behind) it
//                did so silently until the marker was re-derived.
//              `.ctnt-chassis` is _renderChassis's own outermost wrapper
//              (`<div class="page ctnt-chassis" data-panes="1">`), rendered
//              by the ONE populated branch in every filter/view state
//              (posts · table · calendar) and on the empty workspace alike —
//              the pane bodies are what go absent there, not the chassis. It
//              is content-owned (not shell chrome) and needs no OR-list.
//              Its only non-emitting branch is the transient route skeleton
//              (`ctx.routeLoading && !vm`), which clickRouteAndSettle's 2s
//              settle is there to outlast.
// data-collect: #scr-schedule-h, #scr-accuracy-h, #scr-sessions-h
//              (screens/data/sections/collect.js — the section-grammar
//              heading ids for Schedule / Accuracy / Platform sessions, i.e.
//              the three sections Settings' retired "Scraping" mini-route
//              merged into. Content-owned ids, not `.dh-body` page chrome:
//              a chrome marker would still pass if the merged bodies never
//              rendered, which is precisely the failure this capture exists
//              to catch. `#scr-run-history-h` deliberately NOT required —
//              Collect's run-history section is data-dependent and the
//              default smoke profile is an empty workspace.)
// data-export: .export-layout, .export-rail  (screens/data/sections/
//              export.js → screens/data/export/view.js's own top-level
//              wrapper + rail; renders in BOTH report and spreadsheet modes,
//              so one selector covers every state. This is the capture that
//              witnesses Settings' retired "Export & Sync" merge.)
// data-devices: .tm-layout, .empty-state, .sig-empty  (screens/data/team/
//              view.js's renderTeamView, reused verbatim by screens/data/
//              sections/devices.js — the page wrapper renders in every state,
//              incl. not-available, same marker Team & Devices used pre-S8-I1)
// music:       .page  (screens/music/view.js — Catalog/Pitching/conditional
//              Release pills, now hosted in the topbar SUBBAR (TASK 3-SHELL,
//              overnight-shell unit 3) rather than an in-body pill rail; the
//              Catalog pill's compact-mode table carries a
//              [data-recompose="catalog-releases"] marker when data exists,
//              the cards-mode default carries .mc-grid)
// audience:    .aud-page  (screens/audience/view.js — capability matrix +
//              demographics/geo/discovery/followers detail sections; S7-FIX-1
//              added to the smoke walk alongside its NAV_ITEMS promotion)
// settings-<section> (ten of them): .sn-inner[data-section="<id>"] .sn-title
//              U-91-T (W4) replaced FIVE stale markers here in one pass. They
//              named screens/settings/{appearance,organization,personas,
//              workspace}.js and screens/connections/view.js's legacy
//              `.conn-page` — i.e. the LEGACY Settings body, which U-73's
//              `settingsView: 'rail'` flip made unreachable. Every one of them
//              was the unit-8 `.set-subnav` defect again: a selector naming
//              markup no live branch emits. This is the third recurrence of
//              that class in this file's history, and the reason the marker is
//              now DERIVED from the section id rather than hand-written per
//              section — a stale marker cannot be introduced one section at a
//              time when all ten share one construction.
//              The two halves: `.sn-inner[data-section="<id>"]` is the chassis
//              pane inner (screens/settings/view.js's renderSettingsChassis),
//              which pins WHICH section is open — the self-asserting half that
//              makes each capture independent of whatever section was active
//              before. `.sn-title` is `head()`'s own `<h1>` (screens/settings/
//              row.js:174), emitted by a SECTION'S render and by nothing else:
//              `_missingSection()` and the render-threw fallback both draw the
//              `.abs` absence family instead, so the chassis rendering with a
//              dead body cannot satisfy this marker. Not an OR-list, and no
//              data-dependence — head() has no empty branch — so it holds on
//              the isolated empty smoke profile as well as on a data clone.
// admin:       .adm-layout  (screens/admin/view.js — page wrapper renders in
//              every state, incl. the D1 dual-guard denial panel; S8-I1
//              supersedes team's fleet-health half)
// Each route accepts EITHER its data-full layout marker OR the honest empty
// state — the default smoke profile is an ISOLATED EMPTY userData dir (no
// artist), where data-dependent layouts legitimately don't render. Point
// SMOKE_USER_DATA_DIR at a data clone to exercise the full markers.
const DESIGN_MARKERS = {
  // `.board-page` is the ONE wrapper both Today-board branches render (the
  // no-artist "no board to draw" empty state and the populated board — see
  // today/view.js's renderTodayBoardPage), so it needs no fallback list.
  // U-90 (U20-SWAP-RECIPE.md): replaces the retired briefing screen's
  // `.tdy-page`/`.tdy-guided`/`.tdy-fatal` family — the board has no separate
  // fatal/skeleton wrapper of its own, so there is nothing to OR in.
  today:       '.board-page',
  explore:     '.expl-screen, .empty-state, .sig-empty, .card-title',
  // U-90 (ruling C-1): 'connections' is the promoted first-class route —
  // `.cnxb` is renderConnectionsBoardView's own always-rendered wrapper
  // (empty/error/populated all open `<div class="page cnxb"`), a single
  // content-owned selector by construction, so no OR-list fallback is needed
  // or wanted here (no lazy OR-lists per this file's own harness-contract
  // gate). U-91-T: the legacy Settings sub-section that used to share this
  // file (renderConnectionsView → `.conn-page`) has no rail home, so there is
  // no second Connections marker left for this one to be confused with.
  connections: '.cx16, .cnxb',
  // W4-CLOSE2: `.posts-masthead` named the RETIRED library body, which U-30's
  // content swap took off the bare 'content' route (see the header block
  // above). `.ctnt-chassis` is the ported chassis's own always-rendered
  // wrapper — one content-owned selector, no OR-list.
  content:     '.ctnt-chassis',
  // Wave-4 bug 8: the 'data-collect' / 'data-export' / 'data-devices' and
  // 'audience' markers are removed with their walk entries — they named
  // markup that RETIRED screens emit, so every capture matched Today instead
  // and the marker could only ever fail. See ALL_ROUTES' note.
  status:      '.sta-page',
  music:       '.page',          // [data-recompose="catalog-releases"]/.mc-grid present only when data exists
  // ── Settings · the ten rail sections (U-91-T, W4) ─────────────────────────
  // The five markers that used to live here (`.theme-grid`, `.conn-page`,
  // `.org-identity-row`, `.persona-acct`, `.ws-row`) all named the LEGACY
  // Settings body — screens/settings/{appearance,organization,personas,
  // workspace}.js — which U-73's `settingsView: 'rail'` flip made unreachable.
  // Every one of them was a stale marker of exactly the unit-8 `.set-subnav`
  // class: the selector matched nothing, so the check could only ever fail
  // (or, worse under an OR-list, pass on a survivor).
  //
  // The replacement is one selector, parameterised by section id:
  //     .sn-inner[data-section="<id>"] .sn-title
  // `.sn-inner[data-section]` is renderSettingsChassis's pane inner
  // (screens/settings/view.js) and pins WHICH of the ten is open — that is the
  // self-asserting half. `.sn-title` is emitted by `head()`
  // (screens/settings/row.js:174) and ONLY by a section's own render, so the
  // marker still fails when the chassis falls back to `_missingSection()` or
  // to `sectionErrorState()` (both draw the `.abs` absence family, never a
  // `.sn-title`). Chassis-only rendering therefore cannot satisfy it, which is
  // the property the unit-8 lesson asks for. Not an OR-list.
  // 2026-09-25 optimize-16 w1a: the seven job pages, each pinned to its own
  // data-section and its own head() title.
  'settings-general':          '.sn-inner[data-section="general"] .sn-title',
  'settings-connections-keys': '.sn-inner[data-section="connections-keys"] .sn-title',
  'settings-calendars':        '.sn-inner[data-section="calendars"] .sn-title', // 1.7 U0
  'settings-artists':          '.sn-inner[data-section="artists"] .sn-title',
  'settings-team':             '.sn-inner[data-section="team"] .sn-title',
  'settings-alerts':           '.sn-inner[data-section="alerts"] .sn-title',
  'settings-data':             '.sn-inner[data-section="data"] .sn-title',
  'settings-advanced':         '.sn-inner[data-section="advanced"] .sn-title',
  admin:       '.adm-layout',    // renders in every state, incl. the D1 dual-guard denial panel
  // ── UNIT 9 ────────────────────────────────────────────────────────────────
  // One always-rendered, CONTENT-OWNED selector per surface. Never a chrome
  // class and never an OR-list with a chrome fallback: the unit-8 lesson is
  // that a chrome marker passes while the body is missing, and an OR-list
  // quietly passes on its surviving member while implying coverage its dead
  // members no longer give (the retired settings-connections marker, whose
  // note above records the whole class).
  //
  // journal:    screens/journal/view.js's own panel root. Present in all five
  //             mandatory states (populated, quiet, never-configured,
  //             loading, stale) because the states differ INSIDE it.
  // meeting:    RETIRED with its recipe (B2a) — the surface has no reachable
  //             entry point in this build, so a marker for it would describe
  //             a screen the harness can never navigate to.
  // onboarding
  // /login:     the same `.onb-page` root distinguished by its own data-onb
  //             discriminator, so the two captures can never alias onto each
  //             other the way route-settings/route-settings-connections did.
  // roster:     screens/roster/view.js's page root. The V5 re-derivation
  //             retired the `.empty-state` shell, so the stale
  //             `.roster-grid, .empty-state` alternates are DROPPED rather
  //             than left implying coverage — `.roster-page` is emitted by
  //             every branch (see its own header comment).
  journal:     '.jr-panel',
  onboarding:  '.onb-page[data-onb="flow"]',
  login:       '.onb-page[data-onb="login"]',
  roster:      '.roster-page',
  // The fixture re-captures are the SAME surfaces with populated data, so
  // they assert the same markers (the fixtures leg looks these up by the
  // surface name it re-captured, not by the capture name).
  'journal-fixtures': '.jr-panel',
  'roster-fixtures':  '.roster-page',
};

// TOPBAR UNIT (overnight-shell unit 1, TASK 1D): a SHELL-level marker, checked
// on every route in BOTH themes in addition to (never instead of) the
// per-screen DESIGN_MARKERS above. A per-screen marker only proves that ONE
// screen's body rendered — it says nothing about the chrome around it. If the
// topbar itself failed to mount (a bad renderShell prop, a thrown render,
// shell.js returning malformed markup) every per-screen check could still
// pass while the user has no navigation at all. `header.tb` is layout/
// shell.js's own root element (`<header class="tb" data-nav="…">`).
const SHELL_MARKER_SELECTOR = 'header.tb';

// ── Theme persistence mechanics ───────────────────────────────────────────────
// theme.js: applyTheme() sets document.documentElement.dataset.mode
// ('light'|'dark') and writes CSS vars.
// The data-action="appearance-set-mode" buttons live exclusively in the
// Settings → Appearance sub-screen (screens/settings/appearance.js:40), NOT in
// the topbar. setTheme() reaches it via the SAME self-asserting
// `settings-appearance` pseudo-route (SETTINGS_SECTION_ROUTES → topbar
// subbar `subbar-select` click) every ALL_ROUTES capture uses — UNIT-8 REDO
// retired setTheme()'s own separate hardcoded `settings-set-section` click,
// so there is exactly one "go to Settings → Appearance" code path left, not
// two that could silently drift apart. It then clicks the correct theme
// card and navigates back to the previous route so the mode persists across
// all subsequent re-renders (the handler updates state.theme.mode →
// applyTheme(), state persists to localStorage via ROUTE_KEY / sa_theme). The
// stale shell.js:178 + app.js:2815 references have been removed — the
// canonical path is layout/shell.js + screens/settings/appearance.js.

// ── Helpers ───────────────────────────────────────────────────────────────────

// ── Capture widths (KICKOFF §6: "screenshots (light AND dark, 1280px &
// 1024px)") ──────────────────────────────────────────────────────────────────
// PRIMARY_WIDTH keeps its historic, unsuffixed filenames
// (`route-<route>-<theme>.png`) — PROGRESS.md, GROUND-TRUTH-DIGEST.md and the
// pixel gate all reference those names, and renaming them would orphan every
// existing reference. The narrow pass suffixes its width instead.
const PRIMARY_WIDTH = 1280;
const CAPTURE_WIDTHS = [1280, 1024];
const WINDOW_HEIGHT = 900;

// UNIT 9 §7.1 — per-surface EXTRA widths, on top of CAPTURE_WIDTHS.
//
// Both standard widths sit ABOVE the Journal dock's 900px sheet breakpoint
// (styles/30-journal.css:456), so the U9-R1 fallback — the docked column
// becoming a full-width overlay sheet, in which anchored-comment capture is
// honestly unavailable — would never be photographed at all, and a pixel
// gate cannot reject a surface it is never shown. 880px is inside the
// fallback with 20px of margin, so a small future breakpoint nudge does not
// silently move the capture back onto the docked branch.
//
// Deliberately a MAP, not a global third width: re-walking all 17 routes at a
// third width would add minutes to a sweep that already takes
// EXPECTED_SWEEP_MINUTES, to re-photograph 16 surfaces with no breakpoint there.
//
// MEASURED, not guessed (Q-U9-6 asked for exactly this): the brief proposed
// 880px, and the first sweep logged `requested 880px → window.innerWidth=900`.
// `electron/main.js` creates the BrowserWindow with `minWidth: 900`, so 880 is
// structurally unreachable — the window clamps, and the capture would have
// been saved under a filename claiming a width it never had. 900px IS below
// the fallback boundary because `@media (max-width: 900px)` is inclusive, so
// the sheet branch really is photographed; it is simply the NARROWEST width
// this app can ever render at. Consequence worth recording: any renderer
// breakpoint below 900px is dead code in the desktop app.
const APP_MIN_WINDOW_WIDTH = 900; // electron/main.js's BrowserWindow minWidth (protected zone — read, never changed)
const EXTRA_WIDTHS = { journal: [900] };

function shotPath(shotDir, route, theme, width) {
  const suffix = width === PRIMARY_WIDTH ? '' : `-${width}`;
  return path.join(shotDir, `route-${route}-${theme}${suffix}.png`);
}

// Playwright's page.setViewportSize() is a no-op/throw on an Electron page —
// the renderer is sized by its BrowserWindow, so resize the window itself
// through the main process. Never throws: a failed resize degrades to "the
// narrow pass captured at whatever width the window already had", which the
// logged WARN makes visible rather than silently mis-labelling a capture.
async function setWindowWidth(app, page, width) {
  try {
    await app.evaluate(async ({ BrowserWindow }, size) => {
      const win = BrowserWindow.getAllWindows()[0];
      if (win) {
        if (win.isMaximized()) win.unmaximize();
        win.setSize(size.w, size.h);
      }
    }, { w: width, h: WINDOW_HEIGHT });
    await page.waitForTimeout(600);
    const actual = await page.evaluate(() => window.innerWidth);
    console.log(`VIEWPORT: requested ${width}px → window.innerWidth=${actual}`);
    // UNIT 9: a CLAMP is not a resize failure — no exception is thrown, the
    // window simply refuses to go below electron/main.js's minWidth — but the
    // capture that follows would be saved under a filename naming a width it
    // never had. That is the same silently-wrong-evidence class as a
    // mislabelled route capture, so it gets its own loud line rather than
    // hiding inside the ordinary VIEWPORT log.
    if (actual !== width) {
      console.log(
        `VIEWPORT_CLAMPED: requested ${width}px but the window reports ${actual}px `
        + `(electron/main.js minWidth=${APP_MIN_WINDOW_WIDTH}) — any capture named -${width} would be mislabelled`,
      );
    }
    return actual;
  } catch (err) {
    // "Never throws" (see header) holds for resize failures — degrading to the
    // previous width is honest as long as the WARN is visible. An app death is
    // not a resize failure, and must not be laundered into a warning.
    if (isAppGone(err)) throw new AppExitedError(`setWindowWidth(${width})`, err.message);
    console.log(`VIEWPORT_WARN: could not resize to ${width}px: ${err.message}`);
  }
  return null;
}

// ── Cross-capture byte-identity fence (UNIT-8 REDO, part d) ──────────────────
// THE durable assertion. Two DIFFERENTLY-NAMED route captures taken in the
// same theme at the same width must never be byte-identical: if they are,
// either two pseudo-routes resolved to the same screen (the settings/
// connections bug), or a navigation silently no-op'd and the harness
// re-photographed the previous surface under a new name. This catches the
// entire class — including screens that grow section state in future units —
// without anyone having to predict which screen is next.
//
// Scope is deliberately the ROUTE WALK only, not `drill-*.png`: a drill-in
// that legitimately SKIPs (empty smoke profile, no rows to click) ends on the
// same surface as its own route capture, so identical bytes there are honest,
// not a defect.
//
// STRENGTH, honestly stated: this fence has NO false positives (identical
// bytes really do mean identical rendered surfaces) but it CAN miss — verified
// by deliberately aliasing a second pseudo-route onto `connections` and
// re-running: it flagged 2 of the 4 duplicated pairs, the other two differing
// by a pixel of incidental repaint. So it is a backstop, not the guarantee.
// The DETERMINISTIC guarantee is selectSubbarSegment()'s aria-current
// assertion (SECTION_ASSERT_FAILURES), which reads state rather than pixels
// and cannot be fooled by rendering jitter. Keep both: the assertion proves
// each capture is of the section it claims, the hash fence catches the
// same-screen class on screens that never grow a subbar at all.
const capturedShots = [];

function recordShot(route, theme, width, file) {
  capturedShots.push({ route, theme, width, file });
}

// ROUTES-FIX (2026-11-04): the ONE expected byte-identical pair, explicit and
// narrow. `roster` and `roster-fixtures` render the same screen in this
// harness: `sa_dev_fixtures` is read by NO file under renderer/ or electron/
// (grep: only tests/ and docs/ mention it), and Roster has no fixture-gated
// content in an empty profile, so flipping the flag cannot change a pixel.
// Any other pair, or this pair on any other route name, is still a failure.
const EXPECTED_IDENTICAL_PAIRS = [['roster', 'roster-fixtures']];
function isExpectedIdenticalPair(a, b) {
  return EXPECTED_IDENTICAL_PAIRS.some(([x, y]) => (a === x && b === y) || (a === y && b === x));
}

function assertNoDuplicateShots() {
  const byHash = new Map();
  const dupes = [];
  for (const shot of capturedShots) {
    let buf;
    try {
      buf = fs.readFileSync(shot.file);
    } catch (err) {
      dupes.push(`MISSING capture ${path.basename(shot.file)}: ${err.message}`);
      continue;
    }
    const key = `${shot.theme}|${shot.width}|${crypto.createHash('sha256').update(buf).digest('hex')}`;
    const prev = byHash.get(key);
    if (prev && prev.route !== shot.route && !isExpectedIdenticalPair(prev.route, shot.route)) {
      dupes.push(
        `${path.basename(prev.file)} and ${path.basename(shot.file)} are BYTE-IDENTICAL `
        + `(${buf.length} bytes) — routes "${prev.route}" and "${shot.route}" rendered the same screen`,
      );
    } else if (!prev) {
      byHash.set(key, shot);
    }
  }
  return dupes;
}

// Click the first element matching `selector` in the live DOM, if any.
// Shared by clickRouteButton() below and the topbar shell live-QA block
// (account-menu open/Esc-close check) — one click-if-present primitive
// instead of two copies of the same page.evaluate.
function tryClickBySelector(page, selector) {
  return page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (el) { el.click(); return true; }
    return false;
  }, selector);
}

// TOPBAR UNIT (overnight-shell unit 1, TASK 1D) — the click strategy.
// ROUTES-FIX (fanmetrics-183-smoke, 2026-11-04) — rewritten for the
// LEFT SIDEBAR. The centre island is RETIRED (U16, 2026-09-24; layout/shell.js
// :77 and :296): primary navigation is the sidebar's `nav#tabs`
// (SIDEBAR_TREE), and every route link renders as `[data-action="route"]
// [data-route="<r>"]`. Where each route lives today:
//   sidebar   — today/explore/music/content/event-calendar/files/connections/
//               status/settings: live buttons in `#sidebar nav#tabs` (and the
//               `nav.sb-foot` footer) — BUT ONLY WHILE THE SIDEBAR IS IN APP
//               MODE. On Settings, shell.js:1289-1291 REPLACES the app nav
//               with the Settings rail (`data-sb-mode="settings"`, built by
//               screens/settings/rail.js), which carries no app routes. That
//               is the real cause of the old duplicate screenshots: after the
//               first setTheme() visit to Settings, every later route click
//               found nothing and photographed Settings again.
//   leave     — the rail's "‹ Settings" row (`[data-action=
//               "sidebar-settings-back"]`, rail.js:177 → app.js:4910) is the
//               user's real way out; tier 1b below uses it, then retries.
//   menu      — settings (and, with a sync dot, the Status safety row) also
//               live in the account popover (`#acctbtn` → `#acctmenu`).
//   (switcher)— roster: a manager-only row in the workspace popover, present
//               in the DOM even while `hidden`; a plain `.click()` finds it.
//   (palette) — the ⌘K palette indexes core/nav-index.js entries.
// `clickRouteButton` tries the direct button, then (off Settings routes only)
// leaves the Settings rail and retries, then the account popover, then the
// palette. Returns which path worked, or 'NOT-FOUND'. A NOT-FOUND is a FAIL
// for the caller (clickRouteAndSettle), never a silent photograph. Every
// fallback closes what it opened (Escape) and confirms #acctmenu / .pal-dialog
// are gone before returning.
// True when the app is in sidebar app mode AND already on `route`. A sidebar
// row on its own route (music, explore) renders as an in-page switch, not a
// `route` button, so tier 1 cannot find it — it does not need to.
function isRouteOpen(page, route) {
  return page.evaluate((r) => {
    let cur = null;
    try { cur = localStorage.getItem('sa_route'); } catch (_) { cur = null; }
    const body = document.querySelector('.sb-body');
    const settingsRail = !!(body && body.dataset && body.dataset.sbMode === 'settings');
    return cur === r && !settingsRail && !!document.querySelector('#main-content');
  }, route);
}

async function clickRouteButton(page, route) {
  const routeSelector = `[data-action="route"][data-route="${route}"]`;

  // 1. Direct button — the sidebar rows (app mode), the workspace popover's
  // manager-only Roster row (hidden or not), and any row a future IA change
  // puts in the DOM unconditionally.
  if (await tryClickBySelector(page, routeSelector)) return 'direct';
  if (route !== 'settings' && await isRouteOpen(page, route)) return 'already-open';

  // 1b. The sidebar is showing the Settings rail (no app routes in it). Leave
  // Settings the way a user does — the "‹ Settings" row — and retry. Skipped
  // for 'settings' itself (tier 2 reaches it through the account menu).
  // "‹ Settings" is a history step, so it may land on another screen whose
  // sidebar is still the Settings rail; allow up to three steps.
  for (let i = 0; i < 3 && route !== 'settings'; i++) {
    if (!await tryClickBySelector(page, '[data-action="sidebar-settings-back"]')) break;
    await page.waitForTimeout(600);
    if (await tryClickBySelector(page, routeSelector)) return 'sidebar-after-settings-back';
    // The history step may itself have landed on the wanted route (setTheme
    // returns to the route it left). A row on its OWN route dispatches the
    // screen's in-page switch instead of `route` (shell.js sidebarActionAttrs
    // :437-446), so no `route` button exists — the route is simply open.
    if (await isRouteOpen(page, route)) return 'sidebar-after-settings-back (route already open)';
  }

  // 2. Account popover (`#acctbtn` → `#acctmenu`).
  if (await tryClickBySelector(page, '[data-action="account-menu-toggle"]')) {
    await page.waitForTimeout(300);
    if (await tryClickBySelector(page, routeSelector)) return 'account-menu';
    await closeTransientOverlays(page);
  }

  // 3. Command palette (⌘K / Ctrl-K).
  await page.keyboard.press('Control+K');
  await page.waitForTimeout(300);
  const paletteOpen = await page.evaluate(() => !!document.querySelector('.pal-dialog'));
  if (paletteOpen) {
    const typed = await page.evaluate((r) => {
      const input = document.getElementById('sa-palette-search');
      if (!input) return false;
      input.value = r;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    }, route);
    if (typed) {
      await page.waitForTimeout(300);
      const executed = await tryClickBySelector(page, '[data-action="palette-execute"][data-index="0"]');
      if (executed) {
        await page.waitForTimeout(300);
        return 'palette';
      }
    }
    await closeTransientOverlays(page);
  }

  return 'NOT-FOUND';
}

// Escape until neither the account popover nor the palette is in the DOM
// (max 3 presses), then report whether both are really gone. A fallback that
// leaves either open feeds stale overlays into the next capture and axe scan.
async function closeTransientOverlays(page) {
  const probe = () => page.evaluate(() => ({
    palette: !!document.querySelector('.pal-dialog'),
    acct: !!(document.getElementById('acctmenu') && !document.getElementById('acctmenu').hidden),
  }));
  let st = await probe();
  for (let i = 0; i < 3 && (st.palette || st.acct); i++) {
    await page.keyboard.press('Escape');
    await page.waitForTimeout(200);
    st = await probe();
  }
  if (st.palette || st.acct) {
    const msg = `closeTransientOverlays: overlay still open after Escape (palette=${st.palette}, acctmenu=${st.acct})`;
    console.log(`FAIL: ${msg}`);
    sectionAssertFailures.push(msg);
  }
  return !(st.palette || st.acct);
}

// UNIT-8 REDO — the section self-assertion.
//
// Clicking a subbar segment is a REQUEST; `aria-current="true"` on that same
// segment after the re-render is the CONFIRMATION. Asserting the confirmation
// (not just "the button existed and I clicked it") is what makes a
// `<route>-<section>` capture provably a capture OF that section. Without it a
// silently-failing click degrades to "screenshot whatever was already on
// screen", which is the exact shape of the bug this whole redo exists to kill.
//
// Failures accumulate here rather than throwing, so one broken segment can't
// abort the walk — main() turns a non-empty list into a hard fail.
const sectionAssertFailures = [];

async function selectSubbarSegment(page, route, segment) {
  const clicked = await page.evaluate((s) => {
    const btn = document.querySelector(`[data-action="subbar-select"][data-segment="${s}"]`);
    if (btn) { btn.click(); return true; }
    return false;
  }, segment);
  if (!clicked) {
    const msg = `navigateTo(${route}): subbar segment "${segment}" not found — capture would show whatever section was already active`;
    console.log(`FAIL: ${msg}`);
    sectionAssertFailures.push(msg);
    await page.waitForTimeout(1200);
    return;
  }
  await page.waitForTimeout(1200);
  // Confirm the section actually switched. `active` is derived by each
  // screen's own subbar(ctx) from the SAME state the body render resolved
  // (screens/settings/index.js's resolveSection(ctx) / screens/data/
  // index.js's own sectionId), so an aria-current match is a direct read of
  // "the body you are about to screenshot belongs to this segment".
  const activeSegment = await page.evaluate(() => {
    const seg = document.querySelector('[data-action="subbar-select"][aria-current="true"]');
    return seg ? seg.getAttribute('data-segment') : null;
  });
  if (activeSegment !== segment) {
    const msg = `navigateTo(${route}): section did not switch — expected active segment "${segment}", got "${activeSegment}"`;
    console.log(`FAIL: ${msg}`);
    sectionAssertFailures.push(msg);
  }
}

// W4 FIX (verifier finding 8, 2026-08-18) — Settings' own section switch,
// tried against BOTH mechanisms the codebase can currently be in.
//
// screens/settings/index.js's `subbar(ctx)` hook renders the topbar subbar
// only when `ctx.settingsView !== 'rail'`; U-73 flipped the seeded default to
// 'rail' with nothing left in the tree that ever sets it back (that file's own
// "W1c FIX PASS" comment on the SECTIONS map states this plainly), so the
// subbar path is currently always absent and the real, current navigation is
// the ported rail chassis's own item: a real `<button data-action="rail"
// data-id="<section>">` (screens/settings/rail.js), confirmed by
// `aria-current="page"` on that SAME button rather than the subbar's
// `aria-current="true"` on a `[data-segment]` button. This tries the subbar
// first — a future revert of the U-73 flip keeps this working with no smoke
// edit — and falls back to the rail; if a section id exists in neither
// mechanism (e.g. a section the rail's ten-item table never carried), that is
// reported exactly like a missing subbar segment was before: loudly, not
// silently skipped, because a capture over the wrong section is worse than a
// missing one.
async function selectSettingsSection(page, route, segment) {
  const subbarPresent = await page.evaluate(
    (s) => !!document.querySelector(`[data-action="subbar-select"][data-segment="${s}"]`),
    segment,
  );
  if (subbarPresent) {
    await selectSubbarSegment(page, route, segment);
    return;
  }

  const railClicked = await page.evaluate((s) => {
    const btn = document.querySelector(`[data-action="rail"][data-id="${s}"]`);
    if (btn) { btn.click(); return true; }
    return false;
  }, segment);
  if (!railClicked) {
    const msg = `navigateTo(${route}): neither a subbar segment nor a rail item "${segment}" was found — capture would show whatever section was already active`;
    console.log(`FAIL: ${msg}`);
    sectionAssertFailures.push(msg);
    await page.waitForTimeout(1200);
    return;
  }
  await page.waitForTimeout(1200);
  const activeId = await page.evaluate(() => {
    const btn = document.querySelector('[data-action="rail"][aria-current="page"]');
    return btn ? btn.getAttribute('data-id') : null;
  });
  if (activeId !== segment) {
    const msg = `navigateTo(${route}): rail section did not switch — expected active id "${segment}", got "${activeId}"`;
    console.log(`FAIL: ${msg}`);
    sectionAssertFailures.push(msg);
  }
}

// Returns 'ok' when the route was navigated to and is worth capturing, or
// 'skipped' when the pseudo-route is structurally unreachable in THIS smoke
// profile (today's artist-gated sub-tabs on an empty userData dir). walkRoutes
// skips the marker check + screenshot for a 'skipped' route, so an empty
// profile never produces byte-identical duplicate captures or a phantom
// section-assert failure — and never silently pretends the section was seen.
// UNIT 9 — which recipe (if any) owns a given capture name. The two fixture
// capture names are the SAME surfaces re-photographed with `sa_dev_fixtures`
// on, so they resolve to their host surface's recipe rather than duplicating
// it (one recipe, two capture names — never two recipes that could drift).
const FIXTURE_SURFACE_HOST = {
  'journal-fixtures': 'journal',
  'roster-fixtures': 'roster',
};

function surfaceFor(route) {
  return NON_ROUTE_SURFACES[FIXTURE_SURFACE_HOST[route] || route] || null;
}

// Reload-dependent surfaces. If RELOAD_PROBE (main()) proves page.reload()
// does not re-boot the Electron renderer, these cannot be photographed at
// all — and the honest response is to SKIP them loudly, never to capture the
// previous screen under their filename.
const RELOAD_DEPENDENT = new Set(['onboarding', 'login', 'roster', 'journal-fixtures', 'roster-fixtures']);
let reloadWorks = true;
const reloadDowngrades = [];

// Close + re-assert closed for a non-route surface. Runs after the capture
// (and after the width-independent deep checks, which are supposed to read
// the OPEN surface), and again on the failure path so a recipe that could not
// open still restores whatever it changed — `sa_profile` above all.
async function closeNonRouteSurface(page, route) {
  const surface = surfaceFor(route);
  if (!surface) return;
  try {
    await surface.close(page);
    const res = await surface.assertClosed(page);
    if (!res.ok) {
      const msg = `non-route surface "${route}" did not close — ${res.detail}; it would leak into the next capture`;
      console.log(`FAIL: ${msg}`);
      sectionAssertFailures.push(msg);
    }
  } catch (err) {
    if (isAppGone(err)) throw new AppExitedError(`closeNonRouteSurface(${route})`, err.message);
    const msg = `non-route surface "${route}" close threw: ${err.message}`;
    console.log(`FAIL: ${msg}`);
    sectionAssertFailures.push(msg);
  }
}

async function navigateTo(page, route) {
  // UNIT 9 §7.1 — non-route surfaces open through their own recipe, before
  // any of the route/section branches below get a chance to look for a nav
  // button that does not exist for them.
  const surface = surfaceFor(route);
  if (surface) {
    if (RELOAD_DEPENDENT.has(route) && !reloadWorks) {
      const msg = `${route} (page.reload() does not re-boot this renderer — see RELOAD_PROBE; captured NOTHING rather than photographing the previous screen)`;
      console.log(`SKIPPED_ROUTE: ${msg}`);
      if (!reloadDowngrades.includes(msg)) reloadDowngrades.push(msg);
      return 'skipped';
    }
    await surface.open(page);
    const res = await surface.assertOpen(page);
    if (res.ok) {
      console.log(`navigateTo(${route}): non-route surface OPEN (${res.detail})`);
      return 'ok';
    }
    const msg = `navigateTo(${route}): non-route surface did not open — ${res.detail}; a capture here would show whatever was already on screen`;
    console.log(`FAIL: ${msg}`);
    sectionAssertFailures.push(msg);
    // Restore anything the failed open already changed (roster's sa_profile,
    // the dev-screen key) before walking on.
    await closeNonRouteSurface(page, route);
    return 'skipped';
  }

  // The app does NOT use hash routing. It routes via state.route, driven by the
  // delegated `data-action="route"` handler (app.js:1025) on the topbar's
  // route buttons (shell.js's renderRouteButton — see clickRouteButton()'s
  // header comment above for exactly which of the three DOM locations a given
  // route's button lives in). Clicking that button is the real navigation
  // path → sets state.route → re-renders + runs loadRouteData().
  //
  // U-90: Today USED to have a section branch here, mirroring the
  // Settings/Data ones just below (TODAY_SECTION_ROUTES, deleted — see its
  // former home's comment). The board-over-briefing swap removed Today's
  // subbar entirely, so the bare 'today' entry now falls straight through to
  // clickRouteAndSettle() at the bottom of this function, same as any other
  // section-less route.
  const section = SETTINGS_SECTION_ROUTES[route];
  if (section) {
    // UNIT-8 REDO: Settings' section rail moved OUT of the page body (the
    // retired `.set-subnav` local nav + `settings-set-section` action) and
    // INTO the topbar subbar — the exact same rehoming Data's own
    // 'data-devices' pseudo-route below already accounts for. Go to
    // Settings, then click this section's subbar segment EVERY time (never
    // assume a prior capture already left the right section active — that
    // assumption is the root cause this whole pseudo-route shape exists to
    // kill, see ALL_ROUTES's own header comment).
    //
    // W4 FIX (verifier finding 8, 2026-08-18): U-73 flipped Settings'
    // `stateInit.settingsView` to 'rail' with nothing left to ever set it
    // back to the legacy body, so screens/settings/index.js's `subbar(ctx)`
    // hook now permanently returns `null` (FR-12's "in-body switch wins, the
    // subbar retires" ruling, correctly applied to a screen that now has one).
    // The `[data-action="subbar-select"]` segment this pseudo-route clicked
    // for genuinely no longer exists, so every 'settings-<section>' walk
    // failed loudly — exactly the honest failure UNIT-8 REDO's own assertion
    // was built to produce, just now aimed at retired markup. See
    // selectSettingsSection()'s header comment for the real, current path.
    await navigateTo(page, 'settings');
    await selectSettingsSection(page, route, section);
    return 'ok';
  }
  const dataSection = DATA_SECTION_ROUTES[route];
  if (dataSection) {
    // TASK 7-SHELL (overnight-shell unit 7): the Data screen's section-pill
    // rail moved OUT of the page body into the topbar subbar (mirrors Music's
    // own Catalog/Pitching/Release pill-rail migration — see
    // drillInDiscography()'s header comment above for the identical fix).
    // The in-body `[data-action="data-section-set"][data-value="<id>"]` pill
    // this pseudo-route used to click no longer exists on the Overview
    // section body; the real click target is now the topbar subbar's own
    // `[data-action="subbar-select"][data-segment="<id>"]` segment button
    // (screens/data/index.js's registered subbar(ctx) selector). The flat
    // 'data-section-set' action itself still exists and still resolves (kept
    // as an in-screen cross-link, e.g. Collect's "View diagnostics" →
    // Health), so this is purely a click-target fix, not a behavior change.
    await navigateTo(page, 'data');
    await selectSubbarSegment(page, route, dataSection);
    return 'ok';
  }
  return clickRouteAndSettle(page, route);
}

// The plain "click this route's nav button and let it settle" half of
// navigateTo — every section-less route (including the now-unsectioned
// bare 'today' board, U-90) falls straight through to this at the bottom of
// navigateTo()'s own branch chain.
async function clickRouteAndSettle(page, route) {
  const path = await clickRouteButton(page, route);
  if (path === 'NOT-FOUND') {
    // ROUTES-FIX: no path reached this route. Photographing "whatever was
    // left open" is what produced the old duplicate shots, so record a
    // SECTION_ASSERT failure and tell the walk to skip the capture.
    const diag = await page.evaluate(() => ({
      sbMode: (document.querySelector('.sb-body') || {}).dataset ? document.querySelector('.sb-body').dataset.sbMode : null,
      sa_route: (() => { try { return localStorage.getItem('sa_route'); } catch (_) { return null; } })(),
      routes: Array.from(document.querySelectorAll('#sidebar [data-action="route"]')).map((b) => b.dataset.route),
      acct: !!document.getElementById('acctmenu') && !document.getElementById('acctmenu').hidden,
      pal: !!document.querySelector('.pal-dialog'),
    })).catch(() => null);
    console.log(`NAV_DIAG(${route}): ${JSON.stringify(diag)}`);
    const msg = `navigateTo(${route}): no nav button found via direct/settings-back/account-menu/palette (data-action="route" data-route="${route}") — captured NOTHING rather than photographing the previous screen`;
    console.log(`FAIL: ${msg}`);
    sectionAssertFailures.push(msg);
    return 'skipped';
  } else if (path !== 'direct') {
    console.log(`navigateTo(${route}): via ${path}`);
  }
  // Let the route load and any async data fetching (IPC → read models) settle.
  await page.waitForTimeout(2000);
  return 'ok';
}

async function setTheme(page, mode) {
  // The data-action="appearance-set-mode" buttons ONLY exist in the
  // Settings → Appearance sub-screen (screens/settings/appearance.js).
  // We must navigate there first, click the correct theme card, verify the mode
  // actually applied, then navigate back — so the theme persists across all
  // subsequent re-renders (the handler writes state.theme.mode → localStorage).

  // Save current route so we can navigate back after the theme switch.
  const prevRoute = await page.evaluate(() => localStorage.getItem('sa_route') || 'today');

  // UNIT-8 REDO: reuse the SAME self-asserting 'settings-appearance'
  // pseudo-route ALL_ROUTES itself now walks (SETTINGS_SECTION_ROUTES →
  // topbar subbar `[data-action="subbar-select"][data-segment="appearance"]`)
  // instead of this function keeping its own separate, now-stale hardcoded
  // `settings-set-section` sub-nav click — one click mechanism for
  // "go to Settings → Appearance", not two copies that could drift.
  await navigateTo(page, 'settings-appearance');
  await page.waitForTimeout(400);

  // Now click the theme control for the desired mode. THE LIVE ONE IS FIRST
  // (U-91-T, W4): `settingsView` is permanently 'rail', so the rendered
  // control is sections/appearance.js's `seg()` — `data-action="ap-theme"
  // data-value="<mode>"` (components/controls.js), not a card. The legacy
  // `appearance-set-mode` card (screens/settings/appearance.js) is kept ONLY
  // as a trailing fallback in case the seam is ever flipped back; ordering it
  // first meant the harness queried the dead selector on every single call and
  // reached the live one by luck of the `||`. If the legacy branch ever fires
  // again, that is itself news about the seam.
  const clicked = await page.evaluate((m) => {
    const seg = document.querySelector(`[data-action="ap-theme"][data-value="${m}"]`);
    if (seg) { seg.click(); return true; }
    const card = document.querySelector(`[data-action="appearance-set-mode"][data-mode="${m}"]`);
    if (card) { card.click(); return true; }
    return false;
  }, mode);

  if (!clicked) {
    console.log(`setTheme(${mode}): theme card not found on Appearance screen — using localStorage fallback`);
    // Persist the theme to localStorage directly so it survives render() reads.
    await page.evaluate((m) => {
      try { localStorage.setItem('sa_theme', JSON.stringify({ mode: m })); } catch (_) {}
      document.documentElement.dataset.mode = m;
    }, mode);
  }

  // Let applyTheme + re-render + CSS repaint settle.
  await page.waitForTimeout(500);

  // Verify the mode actually applied (document.documentElement.dataset.mode).
  const appliedMode = await page.evaluate(() => document.documentElement.dataset.mode);
  if (appliedMode !== mode) {
    console.log(`setTheme(${mode}): WARN — applied mode is "${appliedMode}", not "${mode}"`);
  } else {
    console.log(`setTheme(${mode}): OK (dataset.mode="${appliedMode}")`);
  }

  // Navigate back to the previous route.
  if (prevRoute && prevRoute !== 'settings') {
    await navigateTo(page, prevRoute);
  }
}

async function checkMarker(page, route) {
  const selector = DESIGN_MARKERS[route];
  if (!selector) return { ok: true, detail: '(no marker registered)' };
  try {
    const found = await page.evaluate((sel) => !!document.querySelector(sel), selector);
    return { ok: found, detail: `selector ${selector} ${found ? 'found' : 'MISSING'}` };
  } catch (err) {
    return { ok: false, detail: `evaluate error: ${err.message}` };
  }
}

// TOPBAR UNIT (overnight-shell unit 1, TASK 1D) — see SHELL_MARKER_SELECTOR's
// own header comment for why this checks EVERY route, not just the routes
// that also have a per-screen DESIGN_MARKERS entry.
async function checkShellMarker(page) {
  try {
    const found = await page.evaluate((sel) => !!document.querySelector(sel), SHELL_MARKER_SELECTOR);
    return { ok: found, detail: `selector ${SHELL_MARKER_SELECTOR} ${found ? 'found' : 'MISSING'}` };
  } catch (err) {
    return { ok: false, detail: `evaluate error: ${err.message}` };
  }
}

// ── axe-core accessibility gate (C1 / C-polish-56 — SHIP-BLOCKER) ────────────
// Injects the vendored axe-core build into the live page and runs it against
// the current DOM. Returns the list of violations with impact 'critical' or
// 'serious' (axe's own taxonomy: minor < moderate < serious < critical).
// Never throws — any injection/run failure degrades to a logged warning so a
// single bad route can't crash the whole smoke walk.
let _axeSource = null;
function loadAxeSource() {
  if (_axeSource == null) {
    _axeSource = fs.readFileSync(path.join(__dirname, 'vendor', 'axe.min.js'), 'utf8');
  }
  return _axeSource;
}

async function runAxeOnRoute(page, route, theme) {
  try {
    // Inject axe via CDP Runtime.evaluate (page.evaluate with the raw source),
    // NOT addScriptTag: the app ships a strict `script-src 'self'` CSP that
    // blocks injected <script> elements — and a blocked addScriptTag also logs
    // a CSP-violation console error, which would trip the CONSOLE_ERRORS gate.
    // Debugger-evaluated source is CSP-exempt; this is how @axe-core/playwright
    // injects on CSP-locked pages. Define once per document (SPA: one document).
    const present = await page.evaluate(() => typeof window.axe !== 'undefined');
    if (!present) {
      await page.evaluate(loadAxeSource());
    }
    const res = await page.evaluate(async () => {
      // Exclude aria-hidden subtrees: they are removed from the accessibility
      // tree, so WCAG contrast (1.4.3) does not apply to them — and the only
      // contrast hits there are decorative platform brand glyphs (logotype-
      // exempt) whose platform name is already exposed in adjacent accessible
      // text. Auditing hidden content for a11y would be a false positive.
      // eslint-disable-next-line no-undef
      return await window.axe.run(
        { exclude: [['[aria-hidden="true"]']] },
        // eslint-disable-next-line no-undef
        { resultTypes: ['violations'] }
      );
    });
    const violations = (res && res.violations) || [];
    const hits = [];
    for (const v of violations) {
      if (v.impact !== 'critical' && v.impact !== 'serious') continue;
      const nodes = v.nodes && v.nodes.length ? v.nodes : [{ target: [], html: '' }];
      for (const n of nodes) {
        const target = (n.target || []).join(' ') || '(no target)';
        const html = (n.html || '').slice(0, 120);
        // FW-REMEDIATION: carry the failing check's own measurement payload
        // (for color-contrast: contrastRatio / fgColor / bgColor / fontSize)
        // into the hit record. Without it the summary names WHICH element
        // failed but never by how much, so every contrast regression costs a
        // separate live probe to diagnose. Purely additive — no assertion
        // changes, and the line stays a one-liner when axe reports no data.
        const checks = [].concat(n.any || [], n.all || [], n.none || []);
        const withData = checks.find((c) => c && c.data && typeof c.data === 'object');
        let detail = '';
        if (withData && withData.data && withData.data.contrastRatio != null) {
          const d = withData.data;
          detail =
            ` [ratio=${d.contrastRatio} fg=${d.fgColor} bg=${d.bgColor}` +
            ` size=${d.fontSize} weight=${d.fontWeight} needs=${d.expectedContrastRatio || '?'}]`;
        }
        hits.push({ route, theme, ruleId: v.id, impact: v.impact, target, html, detail });
      }
    }
    return { ok: true, hits };
  } catch (err) {
    console.log(`AXE_WARN: failed to inject/run axe on ${route} [${theme}]: ${err.message}`);
    return { ok: false, hits: [] };
  }
}

// ── First-run empty-workspace honesty scan (C-polish-57 — SHIP-BLOCKER) ─────
// Scans the rendered text for defect patterns that indicate a fabricated or
// broken value leaked into the UI instead of an honest empty state: NaN,
// "[object Object]"-style stringified objects, "Invalid Date", and a bare
// "undefined"/"null" standing in for a value (as opposed to appearing inside
// legitimate prose, e.g. "Search returned undefined results" never happens in
// this app's copy, but we still guard against matching things like contractual
// words by requiring the bare token to be its own "word" with non-letter
// boundaries, which catches `Followers: undefined` and `id: null` style
// leaks while leaving normal sentences untouched in practice).
const DEFECT_PATTERNS = [
  { name: 'NaN', re: /\bNaN\b/ },
  { name: 'Invalid Date', re: /\bInvalid Date\b/ },
  { name: 'stringified-object', re: /\[object [A-Za-z]+\]/ },
  { name: 'bare-undefined', re: /\bundefined\b/ },
  { name: 'bare-null', re: /\bnull\b/ },
];

async function scanFirstRunDefects(page, route) {
  try {
    const text = await page.evaluate(() => document.body.innerText || '');
    const hits = [];
    for (const { name, re } of DEFECT_PATTERNS) {
      const m = text.match(re);
      if (!m) continue;
      const idx = m.index || 0;
      const start = Math.max(0, idx - 40);
      const end = Math.min(text.length, idx + 40);
      const snippet = text.slice(start, end).replace(/\s+/g, ' ').trim();
      hits.push({ route, name, snippet: snippet.slice(0, 120) });
    }
    return hits;
  } catch (err) {
    console.log(`FIRST_RUN_SCAN_WARN: failed to scan ${route}: ${err.message}`);
    return [];
  }
}

// ── <main> landmark assertion (C-polish-56) ──────────────────────────────────
async function checkMainLandmark(page) {
  try {
    const present = await page.evaluate(() => !!document.querySelector('main'));
    return { ok: present, detail: present ? 'present' : 'MISSING' };
  } catch (err) {
    return { ok: false, detail: `evaluate error: ${err.message}` };
  }
}

// ── Artist-scope readout (PROBE INTEGRITY, 2026-07-25) ─────────────────────
// The artist the app is scoped to, read the same way twice over: the persisted
// key (state/index.js's ARTIST_KEY = 'sa_artist') and the topbar switcher's own
// hidden <select> + visible label (layout/shell.js's renderArtistSwitch →
// selectWidget('select-artist', …), so the wrap carries
// data-dd-action="select-artist").
//
// Why every capture prints it: a probe that mutates the switcher mid-sweep
// re-scopes EVERY screenshot after it. Those frames still look plausible —
// right layout, right chrome, populated charts — they are simply a different
// artist's numbers under the previous artist's filename. Nothing else in this
// harness can see that: markers still match, axe still passes, the shots are
// not byte-identical so the duplicate fence stays quiet. One ARTIST_SCOPE line
// per capture makes the mutation a one-grep fact instead of an invisible one.
async function readArtistScope(page) {
  try {
    return await page.evaluate(() => {
      let id = null;
      try { id = localStorage.getItem('sa_artist'); } catch (_) { /* storage denied */ }
      const wrap = document.querySelector('.sa-dd-wrap[data-dd-action="select-artist"]');
      const sel = wrap ? wrap.querySelector('select') : null;
      const lbl = wrap ? wrap.querySelector('.sa-dd-label') : null;
      return {
        id: id || null,
        selValue: sel ? sel.value : null,
        label: lbl ? (lbl.textContent || '').trim() : null,
      };
    });
  } catch (err) {
    return { id: null, selValue: null, label: null, error: err.message };
  }
}

// ── Dropdown keyboard check (C-polish-33, best-effort, never gates) ─────────
// Finds any custom dropdown trigger (.sa-dd-btn, from components/dropdown.js)
// currently in the DOM, opens it with the keyboard, navigates with ArrowDown,
// commits with Enter, and verifies the selection registered + focus returned
// to the trigger button. This is a live confirmation of the dropdown engine's
// keyboard path (already unit-tested) — never fails the gate, only logs.
//
// PROBE INTEGRITY (2026-07-25). This probe COMMITS a real selection, and the
// first `.sa-dd-btn` in the DOM is the topbar artist switcher — so on a
// populated workspace it does not "check the keyboard path", it SWITCHES THE
// ARTIST for the rest of the run. LAND2's populated log recorded exactly that
// (`DROPDOWN_KBD: ok (value a622d8bb… -> 5e92973e… (changed=true) …
// [route=today]`) and then walked ~90 further captures under an artist nobody
// chose. A probe that mutates global state and walks away is not a check; it
// is a corruption of every observation after it.
//
// So the probe now OWNS the state it touches: whatever it committed, it puts
// back (through the app's own change path, so the re-render and the persisted
// key follow), then re-reads and ASSERTS the restore landed. That verdict is
// reported as DROPDOWN_KBD_RESTORED and it DOES gate — an unrestored mutation
// invalidates the capture set, which is worse than a red run. It cannot fire
// spuriously: with nothing changed there is nothing to restore (`not-needed`).
async function checkDropdownKeyboard(page) {
  const NO_DD = 'skip:no .sa-dd-btn found on this route';
  try {
    const hasDropdown = await page.evaluate(() => !!document.querySelector('.sa-dd-btn'));
    if (!hasDropdown) {
      return { result: NO_DD, restore: null };
    }

    const before = await page.evaluate(() => {
      const btn = document.querySelector('.sa-dd-btn');
      const wrap = btn.closest('.sa-dd-wrap');
      const hiddenSelect = wrap ? wrap.querySelector('select') : null;
      btn.id = btn.id || '__smoke_dd_btn__';
      btn.focus();
      return {
        btnId: btn.id,
        // Which control this is, so the restore can re-find it after the
        // commit re-renders its owning subtree (the button element itself is
        // replaced; the id is deterministic but the action is the real anchor).
        ddAction: wrap ? (wrap.getAttribute('data-dd-action') || null) : null,
        value: hiddenSelect ? hiddenSelect.value : null,
      };
    });

    await page.keyboard.press('Enter'); // open
    await page.waitForTimeout(150);
    await page.keyboard.press('ArrowDown'); // navigate
    await page.waitForTimeout(100);
    await page.keyboard.press('Enter'); // commit
    await page.waitForTimeout(150);

    const after = await page.evaluate((btnId) => {
      const btn = document.getElementById(btnId);
      const wrap = btn ? btn.closest('.sa-dd-wrap') : null;
      const hiddenSelect = wrap ? wrap.querySelector('select') : null;
      return {
        value: hiddenSelect ? hiddenSelect.value : null,
        focusReturned: document.activeElement === btn,
      };
    }, before.btnId);

    const changed = after.value !== before.value;
    const detail = `value ${before.value} -> ${after.value} (changed=${changed}), focusReturned=${after.focusReturned}`;
    const result = (changed || after.focusReturned) ? `ok (${detail})` : `skip:no visible effect (${detail})`;
    const restore = changed
      ? await restoreDropdownValue(page, before)
      : {
        status: 'not-needed',
        detail: `${before.ddAction || 'dropdown'} left on its original value (${before.value}) — the probe committed nothing to put back`,
      };
    return { result, restore };
  } catch (err) {
    return { result: `skip:error ${err.message}`, restore: null };
  }
}

// Put a dropdown back on the value the probe found it on, through the app's
// OWN commit path — set the hidden <select> and dispatch the bubbling `change`
// the delegated handlers listen for (components/dropdown.js's _selectItem does
// exactly this), so state, persistence and the re-render all follow. Setting
// the DOM alone would restore the pixels and leave the app scoped elsewhere,
// which is the same defect wearing a disguise.
async function restoreDropdownValue(page, before) {
  const target = before.value;
  const label = before.ddAction || 'dropdown';
  try {
    const applied = await page.evaluate((b) => {
      const btn = document.getElementById(b.btnId);
      let wrap = btn ? btn.closest('.sa-dd-wrap') : null;
      if (!wrap && b.ddAction && /^[\w-]+$/.test(b.ddAction)) {
        wrap = document.querySelector(`.sa-dd-wrap[data-dd-action="${b.ddAction}"]`);
      }
      if (!wrap) return { ok: false, reason: 'the dropdown wrap is gone from the DOM' };
      const sel = wrap.querySelector('select');
      if (!sel) return { ok: false, reason: 'the wrap has no hidden <select> to carry the value' };
      const idx = Array.from(sel.options).findIndex((o) => o.value === b.value);
      if (idx < 0) return { ok: false, reason: `the original value is no longer one of the ${sel.options.length} options` };
      sel.selectedIndex = idx;
      const lblEl = wrap.querySelector('.sa-dd-label');
      if (lblEl) lblEl.textContent = sel.options[idx].text;
      wrap.querySelectorAll('.sa-dd-item').forEach((i) => {
        i.setAttribute('aria-selected', i.dataset.value === b.value ? 'true' : 'false');
      });
      sel.dispatchEvent(new Event('change', { bubbles: true, cancelable: false }));
      return { ok: true };
    }, before);
    if (!applied.ok) {
      return { status: 'FAIL', detail: `could not re-select ${label}=${target}: ${applied.reason}` };
    }
    // The commit re-renders the owning shell/screen; give it the same settle
    // budget the drill-ins use before reading anything back.
    await page.waitForTimeout(1500);

    const now = await page.evaluate((b) => {
      const wrap = (b.ddAction && /^[\w-]+$/.test(b.ddAction))
        ? document.querySelector(`.sa-dd-wrap[data-dd-action="${b.ddAction}"]`)
        : null;
      const sel = wrap ? wrap.querySelector('select') : null;
      let artistKey = null;
      try { artistKey = localStorage.getItem('sa_artist'); } catch (_) { /* storage denied */ }
      return { value: sel ? sel.value : null, artistKey };
    }, before);

    const valueOk = now.value === target;
    // The artist switcher's restore is only real if the PERSISTED scope came
    // back too — that key is what every read model downstream reads.
    const scopeOk = before.ddAction !== 'select-artist' || now.artistKey === target;
    if (valueOk && scopeOk) {
      return {
        status: 'ok',
        detail: `${label} restored to ${target}`
          + (before.ddAction === 'select-artist' ? ` (persisted sa_artist=${now.artistKey})` : ''),
      };
    }
    return {
      status: 'FAIL',
      detail: `${label} did NOT restore: select=${now.value} (wanted ${target})`
        + (before.ddAction === 'select-artist' ? `, sa_artist=${now.artistKey}` : '')
        + ' — every capture after the probe is scoped to something nobody chose; this capture set is not gradeable',
    };
  } catch (err) {
    return { status: 'FAIL', detail: `${label} restore error: ${err.message}` };
  }
}

// ── Drill-in helpers ──────────────────────────────────────────────────────────

// All drill-ins return { ok, detail } and never throw — harness must complete.

// Content: click a grid card (data-action="pick") → assert the post page opens
// on THAT post.
//
// Plan A fix wave D1: since 1.6 (the one grid→post model, owner 2026-09-27) the
// grid has no detail rail and no auto-selected card: picking a card opens the
// post page (posts.js renderPostsWorkspace, contentPostOpen) — the list rail
// in the grid's order with the picked post's row current, the ‹ Content head
// and its "N of M" position. The old check read #content-side for "Open the
// real post on…", which the app has not drawn since 1.6. The proof keeps the
// same class of fact: the CLICKED card's own post is the one the page shows
// (its rail row is current, by data-i), and the page was not open before the
// click. Selectors checked against the renderer source (the smoke run itself
// was not launched; tests/smoke-harness-contract.test.js pins them):
// screens/content/posts.js    — li.ctnt-card[data-row][data-action="pick"][data-i]  (the grid card, a list row since 1.9 Task 7)
// screens/content/posts.js    — div.ctnt-pm  (the post page, contentPostOpen)
// screens/content/post-nav.js — button.ctnt-pm__row.is-cur[data-i][aria-current="true"]  (the current rail row)
// screens/content/post-nav.js — span.ctnt-pm__pos "N of M"; button[data-action="content-pm-back"] (‹ Content)
async function drillInPosts(page) {
  try {
    await navigateTo(page, 'content');
    // Content remembers two independent axes: section (Library / Comments /
    // conditional Post) and Library view (Posts / Table / Calendar). A prior
    // route sweep may legitimately leave either axis elsewhere. Establish the
    // drill's real UI precondition through the shipped delegated controls,
    // rather than treating a populated Table/Calendar/Comments view as empty.
    await page.evaluate(() => {
      const library = document.querySelector('[data-action="content-section-set"][data-value="library"]');
      if (library) library.click();
    });
    await page.waitForTimeout(800);
    await page.evaluate(() => {
      const posts = document.querySelector('[data-action="view"][data-v="posts"]');
      if (posts) posts.click();
    });
    await page.waitForTimeout(1200);
    // A prior sweep may have left a post page open (contentPostOpen is
    // remembered): ‹ Content returns to the grid first.
    await page.evaluate(() => {
      const back = document.querySelector('[data-action="content-pm-back"]');
      if (back) back.click();
    });
    await page.waitForTimeout(800);
    const pickSel = '.ctnt-card[data-row][data-action="pick"]';
    const cardCount = await page.evaluate((sel) => document.querySelectorAll(sel).length, pickSel);
    if (!cardCount) {
      return { ok: true, detail: 'SKIP: no post cards present (empty data) — drill-in skipped' };
    }
    const openBefore = await page.evaluate(() => !!document.querySelector('.ctnt-pm'));
    // Pick a card other than the first when there is more than one, so the
    // page's position proves which card was clicked.
    const target = await page.evaluate((sel) => {
      const all = Array.from(document.querySelectorAll(sel));
      const el = all[1] || all[0];
      return el ? el.getAttribute('data-i') : null;
    }, pickSel);
    if (target == null) {
      return { ok: false, detail: 'FAIL: post cards present but none carried a readable data-i' };
    }
    await page.evaluate(({ sel, i }) => {
      const all = Array.from(document.querySelectorAll(sel));
      const el = all.find((e) => e.getAttribute('data-i') === i);
      if (el) el.click();
    }, { sel: pickSel, i: target });
    await page.waitForTimeout(1200);
    const after = await page.evaluate(() => {
      const cur = document.querySelector('.ctnt-pm .ctnt-pm__row.is-cur');
      const pos = document.querySelector('.ctnt-pm .ctnt-pm__pos');
      const m = pos ? /^(\d+) of (\d+)$/.exec((pos.textContent || '').trim()) : null;
      return {
        pageOpen: !!document.querySelector('.ctnt-pm'),
        curId: cur ? cur.getAttribute('data-i') : null,
        curAria: cur ? cur.getAttribute('aria-current') : null,
        at: m ? Number(m[1]) : null,
        total: m ? Number(m[2]) : null,
      };
    });
    // Check state.route via localStorage (app.js persistState writes ROUTE_KEY='sa_route')
    const routeKey = await page.evaluate(() => localStorage.getItem('sa_route'));
    const ok = routeKey === 'content' && !openBefore && after.pageOpen && after.curId === target && after.curAria === 'true'
      && after.at != null && after.total != null && after.at >= 1 && after.at <= after.total && after.total >= cardCount;
    return {
      ok,
      detail: ok
        ? `content grid pick→post page OK (route=${routeKey}, picked data-i=${target}, ${after.at} of ${after.total})`
        : `FAIL: route=${routeKey}, openBefore=${openBefore}, pageOpen=${after.pageOpen}, picked data-i=${target}, current row=${after.curId} `
          + `(aria-current=${after.curAria}), position=${after.at} of ${after.total} — expected the post page open on the picked card's post`,
    };
  } catch (err) {
    return { ok: false, detail: `ERROR: ${err.message}` };
  }
}

// (Dashboard: click first "Top posts this week" row → assert post-detail
// opens, W-3) RETIRED S4-U2 (THE HOME SWAP): screens/dashboard/view.js's
// "Top posts" widget (a.rel-mini[data-action="open-post-detail"]) is deleted
// along with the whole screen. Today (its replacement) has no per-post
// open-post-detail row at all — its movers/signals cards deep-link into
// Explore or the shared drill-ins covered by the other drillInFns entries
// below, never post-detail directly — genuinely no equivalent to repoint to.

// RETIRED (U-90, RUL-07): drillInTimelineMonthEvent used to switch Timeline
// to month-grid view mode → click a day cell with events → day-drill panel →
// click an event row → assert the shared Impact Lens rail opened
// (.tl-impact-rail). Timeline is KILLED — removed from the IA, not hidden,
// and does not come back without a new ruling — screens/timeline/** and
// styles/20-timeline.css are deleted from the tree, so 'timeline' is no
// longer a navigable route at all (navigateTo(page, 'timeline') would find no
// nav button via any path and silently re-photograph whatever the previous
// drill-in left on screen, which is exactly the silently-wrong-evidence class
// this harness exists to prevent — hence deletion rather than a stale
// no-op). Content's own calendar surface (CONTENT-CALENDAR.html, a brand-new
// CSS-grid renderer, not a port of timeline/month-view.js) has NO equivalent
// drill-in of its own yet — a genuine gap, not silently absorbed here: it
// belongs to whichever unit builds Content's day-drill interaction, not to
// this table-transcription pass.

// Music: click the first release row (on the Catalog pill) → assert the
// conditional Release pill opens. S5-M4 (THE MUSIC SWAP): this drill-in was
// "discography→release-detail" (two separate routes); Catalog and Release are
// now sibling sections on the ONE 'music' route, so the assertion checks the
// release surface's own markers rather than a route-key change.
// TASK 3-RELEASE/3-SHELL (overnight-shell unit 3, HISTORICAL): the pill rail
// moved out of the page body into the topbar subbar
// (screens/music/index.js's registered subbar(ctx) selector), and the real
// signal that the Release pill opened used to be the subbar's own
// conditional Release segment becoming active
// (`[data-action="subbar-select"][data-segment="release"]`).
// FR-12 (owner ruling, 2026-08-18, docs/v5-redesign/PORT-CAMPAIGN
// BRIEF-PREAMBLE.md): Music's topbar subbar is RETIRED outright in favor of
// the in-body `.mus-subnav` Streaming|Pitching xtabs — `subbar(ctx)` now
// always returns null for Music (tests/music-screen.test.js's own FR-12
// coverage), so the `[data-action="subbar-select"][data-segment="release"]`
// element this smoke check used to click-verify no longer exists anywhere in
// the rendered tree; asserting on it would always read false and permanently
// fail this check. CQ-FR14-1 (FR-14-CODE, SCOPE-DEBT.md): opening a release
// is a THIRD `ctx.musicSection === 'release'` state the `.mus-subnav` xtabs
// has no tab for (both tabs render `aria-selected="false"`, the pill
// visually falls back to Streaming) — so FR-14-CODE added the real,
// currently-reachable wayfinding marker instead: a "← Back to catalog"
// control (`data-action="music-section-set" data-value="catalog"`) at the
// top of every reachable release state (release-detail.js's `_header()` and
// war-room-view.js's `renderWarRoomGrid` header). That control, plus the
// dossier's own `.rel-head` chrome, is what this check now verifies opened.
// screens/music/catalog/view.js:114 — a.disc-row[data-action="open-release"]
async function drillInDiscography(page) {
  try {
    await navigateTo(page, 'music');
    // Accept both the row link and the scard-link (summary cards also drill in).
    const rowSel = '[data-action="open-release"]';
    const hasRow = await page.evaluate((sel) => !!document.querySelector(sel), rowSel);
    if (!hasRow) {
      return { ok: true, detail: 'SKIP: no release rows present (empty data) — drill-in skipped' };
    }
    await page.evaluate((sel) => document.querySelector(sel).click(), rowSel);
    await page.waitForTimeout(1800);
    const routeKey = await page.evaluate(() => localStorage.getItem('sa_route'));
    // WAVE-4 LIVE-QA (bug 8): `.rel-head` is the STANDALONE dossier's header.
    // The release drill-in from the Music workbench lands in PANE MODE, whose
    // branch emits `.rel-actionbar` instead (screens/music/release/view.js's
    // `paneMode` head branch) — so this assertion was checking for markup the
    // path under test does not render, and reported a real, working drill-in
    // as broken.
    const hasReleaseHead = await page.evaluate(() => !!document.querySelector('.rel-actionbar'));
    const hasBackToCatalog = await page.evaluate(() => {
      const btn = document.querySelector('[data-action="music-section-set"][data-value="catalog"]');
      return !!(btn && /Back to catalog/.test(btn.textContent || ''));
    });
    const ok = routeKey === 'music' && hasReleaseHead && hasBackToCatalog;
    return {
      ok,
      detail: ok
        ? `music catalog→release pill OK (route=${routeKey})`
        : `FAIL: route=${routeKey}, .rel-actionbar=${hasReleaseHead}, back-to-catalog wayfinding present=${hasBackToCatalog}`,
    };
  } catch (err) {
    return { ok: false, detail: `ERROR: ${err.message}` };
  }
}

// ── Mid-run app-death detection (UNIT-8R gate remediation) ───────────────────
// The route walk's per-route catch is deliberately TOLERANT: a single route
// that throws should be logged, counted, and walked past so the rest of the
// sweep still produces artifacts. That tolerance is wrong for exactly one
// class of error — the Electron app itself exiting. Once the app is gone every
// remaining route logs its own identical "Target page, context or browser has
// been closed" ERROR, the drill-ins all FAIL for the same reason, and the run
// then reaches a summary whose counters (CONSOLE_ERRORS, AXE_CRITICAL_SERIOUS,
// FIRST_RUN_DEFECTS, SECTION_ASSERT_FAILURES, DUPLICATE_SHOTS) are all ZERO —
// not because the app is clean but because the checks that populate them never
// ran. That summary is printed under the word SMOKE_DONE, which reads as
// "the sweep finished". It did not.
//
// So: an app death aborts the run immediately and exits 2 (distinct from
// 1 = real defects found, 0 = green) WITHOUT ever printing SMOKE_DONE or a
// misleading all-zero summary. Observed causes are external, not app bugs —
// the run being SIGTERM'd by a caller's timeout, or a background job reaped
// when its shell exits — and the correct response to all of them is the same:
// say the capture set is incomplete and re-run, never grade a partial sweep.
let appExited = false;

function isAppGone(err) {
  if (appExited) return true;
  const msg = String((err && err.message) || err || '');
  return /Application exited|Target (page, context or browser|closed)|browser has been closed|Electron app has been closed/i.test(msg);
}

class AppExitedError extends Error {
  constructor(where, cause) {
    super(`Electron app exited mid-run at ${where}: ${cause}`);
    this.name = 'AppExitedError';
  }
}

async function main() {
  // Printed BEFORE anything can go wrong, so a truncated log still says how
  // long the run needed. See RUN_STARTED_AT's header for why.
  console.log(`SMOKE_STARTED: ${new Date(RUN_STARTED_AT).toISOString()} — a full sweep takes about `
    + `${EXPECTED_SWEEP_MINUTES} min; give this process a timeout of at least `
    + `${EXPECTED_SWEEP_MINUTES * 2} min and run it alone (no second sweep, no npm test).`);

  const shotDir = path.join(__dirname, '__shots__');
  fs.mkdirSync(shotDir, { recursive: true });

  // ── Prune orphaned route captures ─────────────────────────────────────────
  // UNIT-8 REDO: when a route is retired or renamed (this pass retired the bare
  // 'settings' and 'data' entries), its LAST capture lingers in __shots__/ and
  // keeps being read as if it were current — `route-settings-light.png` is
  // literally the stale, mislabelled file the owner reviewed at unit 8. A stale
  // artifact is worse than a missing one: a missing capture is obviously
  // missing, a stale one silently answers the wrong question. Only prune on a
  // DEFAULT full walk — an explicit `node tests/smoke-electron.cjs <route…>`
  // run is a targeted re-capture and must not delete the other routes' shots.
  if (!CLI_ROUTES.length) {
    const expected = new Set();
    for (const route of ALL_ROUTES) {
      for (const theme of ['light', 'dark']) {
        for (const width of CAPTURE_WIDTHS) {
          expected.add(path.basename(shotPath(shotDir, route, theme, width)));
        }
      }
    }
    // UNIT 9 §7.1 — the two passes ALL_ROUTES × CAPTURE_WIDTHS does not
    // describe. Without these the prune step reports every one of them as an
    // UNWALKED_SHOT on each run: noise that trains a reader to skim past the
    // one line that means "stale evidence is being read as current".
    for (const [route, widths] of Object.entries(EXTRA_WIDTHS)) {
      for (const theme of ['light', 'dark']) {
        for (const width of widths) {
          expected.add(path.basename(shotPath(shotDir, route, theme, width)));
        }
      }
    }
    for (const route of FIXTURE_SURFACES) {
      for (const theme of ['light', 'dark']) {
        expected.add(path.basename(shotPath(shotDir, route, theme, PRIMARY_WIDTH)));
      }
    }
    for (const name of fs.readdirSync(shotDir)) {
      if (!name.startsWith('route-') || !name.endsWith('.png')) continue;
      if (expected.has(name)) continue;
      const slug = name.replace(/^route-/, '').replace(/-(light|dark)(-\d+)?\.png$/, '');
      // Only delete BARE-ROUTE orphans — a slug that is a strict prefix of a
      // walked pseudo-route ('settings' vs 'settings-appearance', 'data' vs
      // 'data-collect'). Those are precisely the ambiguous captures this redo
      // retired, and leaving them behind re-creates the "which screen is this
      // actually?" trap. Any OTHER unwalked capture (e.g. route-roster-*.png,
      // deliberately reachable only via the artist switcher) is somebody
      // else's evidence — report it, never destroy it.
      const isBareRouteOrphan = ALL_ROUTES.some((r) => r.startsWith(`${slug}-`));
      if (!isBareRouteOrphan) {
        console.log(`UNWALKED_SHOT: ${name} (not in ALL_ROUTES — left in place)`);
        continue;
      }
      try {
        fs.unlinkSync(path.join(shotDir, name));
        console.log(`PRUNED_STALE_SHOT: ${name} (retired bare route — its sections are captured individually now)`);
      } catch (err) {
        console.log(`PRUNE_WARN: could not remove ${name}: ${err.message}`);
      }
    }
  }

  const errors = [];
  const failedMarkers = [];
  const failedShellMarkers = [];
  const drillInResults = [];
  const axeHits = [];
  const firstRunDefects = [];
  let mainLandmarkChecked = false;
  let dropdownKbdResult = null;
  // PROBE INTEGRITY (2026-07-25): the verdict of putting back whatever the
  // dropdown probe committed, and the artist scope every capture ran under.
  let dropdownKbdRestore = null;
  let artistScopeBaseline;
  const artistScopeMutations = [];
  const drillSkips = [];
  const probeIntegrityFailures = [];
  let hardFail = false;

  // ── Launch ────────────────────────────────────────────────────────────────
  // Always run against an ISOLATED userData dir: the default profile collides
  // with a running production instance (single-instance lock → instant quit,
  // "browser has been closed") and would otherwise read/write real data.
  // SMOKE_USER_DATA_DIR overrides for data-full smoke runs against a clone.
  const smokeDataDir = process.env.SMOKE_USER_DATA_DIR
    || fs.mkdtempSync(path.join(os.tmpdir(), 'sa-smoke-'));
  let app;
  try {
    app = await electron.launch({
      args: [path.join(__dirname, '..')],
      env: { ...process.env, SA_USER_DATA_DIR: smokeDataDir },
      timeout: 45000,
    });
  } catch (e) {
    console.log('LAUNCH_FAILED:', e.message);
    process.exit(2);
  }

  // Authoritative signal that the app is gone — Playwright fires this the
  // moment the Electron process exits, whichever route happened to be mid-flight
  // (see AppExitedError's header comment for why a partial sweep is ungradeable).
  app.on('close', () => { appExited = true; });

  const page = await app.firstWindow({ timeout: 30000 });

  // Accumulate console errors and page errors.
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push('console.error: ' + m.text());
  });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));

  await page.waitForLoadState('domcontentloaded').catch(() => {});
  // Let initSocialApp finish boot + first render.
  await page.waitForTimeout(2500);

  // ── Boot-route hermeticity (FW-REMEDIATION 2026-07-24) ────────────────────
  // The TOPBAR_ACTIVE_ROUTE check below asserts the BOOT route's own button
  // carries aria-current="page" — and its comment says that route is the boot
  // default, 'today'. It is not, unless the persisted state happens to say so:
  // `state.route` round-trips through localStorage (ROUTE_KEY = 'sa_route'),
  // and this sweep ALWAYS ends on 'admin', a `placement: 'menu'` route with no
  // button in `#island` at all. So a populated run against a re-used
  // SMOKE_USER_DATA_DIR inherits `sa_route=admin` from the previous run,
  // finds no aria-current in the primary cluster, and hard-fails on carryover
  // rather than on anything in the tree under test. (Observed exactly that:
  // one FW run booted on 'explore' and passed, the next booted on 'admin' and
  // failed, with zero product changes between them in that area.)
  //
  // Fix the PRECONDITION, never the assertion: reset the key to the boot
  // default and reload, so what follows is a genuine first paint of the
  // documented boot route (the reload re-runs initSocialApp, so seedHistory()
  // rebuilds a fresh single-entry stack and the back/forward first-paint check
  // below stays meaningful). No-op when the state is already clean.
  try {
    const bootRoute = await page.evaluate(() => localStorage.getItem('sa_route'));
    if (bootRoute && bootRoute !== 'today') {
      await page.evaluate(() => localStorage.setItem('sa_route', 'today'));
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(2500);
      console.log(`BOOT_ROUTE_RESET: inherited sa_route="${bootRoute}" from a previous run → reset to the boot default 'today' and reloaded`);
    } else {
      console.log(`BOOT_ROUTE_RESET: not needed (sa_route=${bootRoute === null ? 'unset' : `"${bootRoute}"`})`);
    }
  } catch (e) {
    console.log(`BOOT_ROUTE_RESET: WARN — could not normalise sa_route (${e.message})`);
  }

  // ── Dev-switch hermeticity (U9 REMEDIATION 2026-07-24) ────────────────────
  // `sa_route` was never the only key this sweep writes into a persistent
  // userData dir. Unit 9 added three more, and every one of them is a DEV
  // SWITCH whose whole job is to change what the app renders:
  //   sa_dev_fixtures — flips every fixture-gated surface to its populated
  //                     state (walkFixtureSurfaces owns it);
  //   sa_dev_screen   — boots the app into onboarding/login INSTEAD of a
  //                     route (devScreenRecipe owns it);
  //   sa_smoke_profile_backup — the Roster recipe's crash-recovery stash.
  // Each recipe clears its own key in a `finally`, which covers a failed
  // step but NOT a killed process — and this harness is killed routinely
  // (bash timeouts, a lost app, Ctrl-C).
  //
  // The observed failure is the reason this block exists, and it is the
  // quietest kind: the 2026-07-24 populated run inherited sa_dev_fixtures=1
  // from a timed-out predecessor, so its ENTIRE light pass photographed
  // fixture data as if it were the honest state, and the fixtures leg's own
  // re-capture then came back byte-identical to it (route-roster-light.png ==
  // route-roster-fixtures-light.png, 173931 bytes). The duplicate-shot fence
  // caught the symptom; nothing caught the cause, and every other light
  // capture in that run was silently wrong evidence.
  //
  // Same doctrine as BOOT_ROUTE_RESET above: fix the PRECONDITION, never the
  // assertion. Restore the Roster profile from its backup FIRST (a recovery
  // that must happen before anything reads the profile), then clear the two
  // dev switches, then reload once if anything changed.
  try {
    const inherited = await page.evaluate(({ profileKey, backupKey, absent }) => {
      const read = (k) => { try { return localStorage.getItem(k); } catch (_) { return null; } };
      const found = { fixtures: read('sa_dev_fixtures'), devScreen: read('sa_dev_screen'), profileBackup: read(backupKey) };
      let recoveredMode;
      if (found.profileBackup !== null) {
        try {
          if (found.profileBackup === absent) localStorage.removeItem(profileKey);
          else localStorage.setItem(profileKey, found.profileBackup);
          localStorage.removeItem(backupKey);
        } catch (_) {}
        try {
          const raw = read(profileKey);
          recoveredMode = raw ? (JSON.parse(raw) || {}).modeId : null;
        } catch (_) { recoveredMode = null; }
      }
      try { localStorage.removeItem('sa_dev_fixtures'); } catch (_) {}
      try { localStorage.removeItem('sa_dev_screen'); } catch (_) {}
      found.recoveredMode = recoveredMode;
      return found;
    }, { profileKey: PROFILE_KEY, backupKey: PROFILE_BACKUP_KEY, absent: PROFILE_ABSENT });

    const carried = [];
    if (inherited.fixtures !== null) carried.push(`sa_dev_fixtures="${inherited.fixtures}" (every capture would have shown FIXTURE data as if it were real)`);
    if (inherited.devScreen !== null) carried.push(`sa_dev_screen="${inherited.devScreen}" (the app would have booted into a dev screen instead of a route)`);
    if (inherited.profileBackup !== null) carried.push(`sa_smoke_profile_backup present — a previous run died inside the Roster recipe; sa_profile restored from it (modeId now ${inherited.recoveredMode === undefined ? 'unknown' : inherited.recoveredMode})`);

    if (carried.length) {
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(2500);
      console.log(`BOOT_DEV_STATE_RESET: cleared inherited dev state → ${carried.join(' · ')}`);
    } else {
      console.log('BOOT_DEV_STATE_RESET: not needed (sa_dev_fixtures / sa_dev_screen / sa_smoke_profile_backup all unset)');
    }
  } catch (e) {
    console.log(`BOOT_DEV_STATE_RESET: WARN — could not normalise the dev switches (${e.message})`);
  }

  // Report the profile mode the run is actually photographing. NOT normalised:
  // `modeId` is a real user setting, and a populated workspace that stores
  // manager mode legitimately shows a Roster button in every capture. The
  // pixel gate has to be able to tell "this workspace is a manager's" from
  // "a previous run leaked manager mode", so state it once, out loud.
  try {
    const mode = await page.evaluate((key) => {
      try {
        const raw = localStorage.getItem(key);
        return raw ? ((JSON.parse(raw) || {}).modeId || null) : null;
      } catch (_) { return null; }
    }, PROFILE_KEY);
    console.log(`BOOT_PROFILE_MODE: ${mode === null ? 'unset (app default)' : `"${mode}"`}${mode === 'manager' ? ' — the topbar carries a Roster button in EVERY capture of this run; that is this workspace\'s stored setting, not harness leakage' : ''}`);
  } catch (e) {
    console.log(`BOOT_PROFILE_MODE: WARN — could not read sa_profile (${e.message})`);
  }

  // ── RELOAD_PROBE (UNIT 9 §7.1) ────────────────────────────────────────────
  // Five of this sweep's captures exist only because `page.reload()` re-boots
  // the Electron renderer: the two dev-switched boot screens (onboarding,
  // login), the manager-profile Roster leg, and both fixture re-captures. The
  // brief is explicit that the mechanism must be proven "on the very first
  // attempt of the run", BEFORE anything depends on it — because the failure
  // mode of an unproven reload is not a missing file, it is a capture of the
  // PREVIOUS screen saved under an onboarding/roster/fixtures filename, which
  // is the same silently-wrong-evidence class as the byte-identical
  // settings/connections pair.
  //
  // The probe is a sentinel on `window`: if reload really re-created the
  // document, the sentinel is gone AND the shell re-rendered. Either half
  // alone is forgeable (a no-op reload leaves both intact; a crashed reload
  // clears the sentinel and renders nothing).
  try {
    await page.evaluate(() => { window.__smokeReloadProbe = 1; });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(2500);
    const probe = await page.evaluate(() => ({
      sentinelGone: typeof window.__smokeReloadProbe === 'undefined',
      shell: !!document.querySelector('header.tb'),
    }));
    reloadWorks = probe.sentinelGone && probe.shell;
    console.log(
      `RELOAD_PROBE: ${reloadWorks ? 'OK — page.reload() re-boots the renderer (sentinel cleared, shell re-rendered)' : `FAILED — sentinelCleared=${probe.sentinelGone}, shellRerendered=${probe.shell}`}`,
    );
  } catch (e) {
    reloadWorks = false;
    console.log(`RELOAD_PROBE: FAILED — ${e.message}`);
  }
  if (!reloadWorks) {
    console.log(
      'RELOAD_DOWNGRADE: onboarding / login / roster / the fixture re-captures will be SKIPPED, '
      + 'not faked. The honest-empty captures still run. Log this downgrade in PROGRESS.',
    );
  }

  // ── Topbar shell live-QA (TASK 1D — replaces the retired sidebar's
  // S8-NAV-COLLAPSE-SPEC.md RAIL_COLLAPSE block, which tested the
  // `data-action="toggle-rail"` collapse toggle app.js deleted this unit —
  // see app.js's own TASK 1C comment at the old call site for why the
  // ACTION was removed but the underlying `navCollapsed` STATE was not).
  // Runs HERE, before setTheme()'s first navigation, because check (3) below
  // (back/forward disabled state) is only meaningful on the TRUE first paint
  // — app.js's boot sequence calls seedHistory() (a single stack entry,
  // index 0) right before the first render(), so canGoBack()/canGoForward()
  // both read false until a real route navigation happens. setTheme(page,
  // 'light') immediately below is itself a real navigation (Settings →
  // Appearance and back) — running this block after it would permanently
  // lose the "nothing to go back to yet" moment this check exists to catch.
  let topbarCheckOk = true;
  try {
    // (1) The primary route cluster renders a real button for every
    // `placement: 'primary'` NAV_ITEMS entry (layout/shell.js), inside
    // `#island` specifically — U-90's island chrome has no "More" menu to
    // carry an aria-hidden duplicate of (see clickRouteButton()'s header
    // comment: the chrome rail goes two rows at ≤560px instead, keeping
    // every primary pill live).
    // (2) The route the app actually booted into carries aria-current="page"
    // on its OWN button (renderRouteButton only ever stamps aria-current on
    // the non-aria-hidden copy) — a broken active-route computation would
    // leave every button plain, or worse, mark the wrong one.
    //
    // U9 REMEDIATION 2026-07-24 — this used to look for aria-current inside
    // the primary cluster and call anything else a WARN, which silently
    // hardcoded "the boot route is 'today'". That is true in ARTIST mode
    // only. A manager-mode profile has `MODE_CONFIGS.manager.landingRoute =
    // 'roster'` (renderer/social/profile.js), app.js's landing-route guard
    // redirects a fresh boot there, and Roster's button lives in the
    // workspace-switcher popover rather than the primary cluster — so the
    // populated clone hard-failed this check for behaving exactly as
    // designed, on every run, while the product was correct.
    //
    // The replacement is STRONGER, not weaker. Instead of "something in the
    // primary cluster is marked", it asserts "the topbar marks the route the
    // app is actually on, and marks only that one" — read against the route
    // the app itself persisted (`sa_route`), so it holds in every mode and
    // still fails a wrong-button or no-button render. WHERE the marked button
    // lives is reported, never graded.
    // ROUTES-FIX: give first paint a moment to mark the landing row (the
    // sidebar re-renders after the persisted route/state hydrates), so the
    // check grades the settled shell, not the pre-hydration frame.
    await page.waitForFunction(() => !!document.querySelector('#sidebar [aria-current="page"], header.tb [aria-current="page"]'), null, { timeout: 4000 }).catch(() => {});
    const primaryCheck = await page.evaluate(() => {
      // U-90 (W4, ruling C-1 + RUL-07): the island's five primary tab pills —
      // 'timeline' is deleted (RUL-07) and 'audience' lost its tab-pill
      // placement in the same ruling (register contract question G4, still
      // open) in favour of the promoted 'connections' route.
      // ROUTES-FIX: the island is retired (shell.js:77/:296) — the primary
      // routes are the left sidebar's rows (`#sidebar nav#tabs`).
      const routes = ['today', 'content', 'music', 'explore', 'connections'];
      const missing = routes.filter((r) => !document.querySelector(`#sidebar [data-action="route"][data-route="${r}"]`));
      const marked = Array.from(document.querySelectorAll('#sidebar [data-action="route"][aria-current="page"], header.tb [data-action="route"][aria-current="page"]'));
      const markedRoutes = Array.from(new Set(marked.map((b) => b.getAttribute('data-route'))));
      let persisted = null;
      try { persisted = localStorage.getItem('sa_route'); } catch (_) { persisted = null; }
      return {
        missing,
        markedRoutes,
        persisted,
        inPrimaryCluster: !!document.querySelector('#sidebar nav#tabs [aria-current="page"]'),
      };
    });
    const primaryOk = primaryCheck.missing.length === 0;
    console.log(`TOPBAR_PRIMARY_ROUTES: ${primaryOk ? 'OK — all 5 primary routes rendered in the sidebar nav#tabs' : `WARN — missing: ${primaryCheck.missing.join(', ')}`}`);
    if (!primaryOk) topbarCheckOk = false;
    const markedRoute = primaryCheck.markedRoutes.length === 1 ? primaryCheck.markedRoutes[0] : null;
    // `sa_route` is written by state/index.js's persistState() on every
    // render, so by now it names the route the app settled on — including a
    // landing-route redirect the harness did not ask for. If it is somehow
    // unreadable, fall back to asserting only that exactly one route is
    // marked, and say so rather than passing quietly on nothing.
    const expected = primaryCheck.persisted;
    const activeOk = !!markedRoute && (expected === null || markedRoute === expected);
    const where = primaryCheck.inPrimaryCluster ? 'the sidebar nav#tabs' : 'the workspace-switcher / account-menu cluster';
    let welcomeLanding = false;
    let activeDetail;
    if (!primaryCheck.markedRoutes.length) {
      activeDetail = `WARN — NO button carries aria-current="page" anywhere in the sidebar or header.tb (app is on route "${expected === null ? 'unknown' : expected}")`;
    } else if (!markedRoute) {
      activeDetail = `WARN — ${primaryCheck.markedRoutes.length} different routes are marked aria-current="page" at once (${primaryCheck.markedRoutes.join(', ')}) — the topbar cannot say where the user is`;
    } else if (expected !== null && markedRoute !== expected) {
      activeDetail = `WARN — the WRONG button is marked: aria-current="page" on data-route="${markedRoute}" while the app is on route "${expected}"`;
    } else {
      activeDetail = `OK — aria-current="page" on data-route="${markedRoute}", in ${where}`
        + `${expected === null ? ' (sa_route unreadable — marked-route identity not cross-checked)' : ''}`
        + `${primaryCheck.inPrimaryCluster ? '' : ' — this profile\'s landing route is not a primary-cluster route, which is a mode setting, not a defect'}`;
    }
    if (!primaryCheck.markedRoutes.length) {
      const landing = await page.evaluate(() => {
        const m = document.getElementById('main-content');
        const h = m && m.querySelector('h1');
        return { main: m && m.firstElementChild ? m.firstElementChild.className : null, h1: h ? h.textContent.trim() : null, hash: location.hash };
      }).catch(() => null);
      activeDetail += ` | landing=${JSON.stringify(landing)}`;
      // An empty profile boots on the no-artist "Welcome to Fanmetrics"
      // screen with no persisted route; no sidebar row represents it, so
      // "nothing marked" is correct there (found by the 2026-11-04 smoke
      // triage; R18 shows the same). Narrow on purpose: needs sa_route unset
      // AND that exact landing heading.
      if (expected === null && landing && /^Welcome to Fanmetrics/.test(landing.h1 || '')) {
        activeDetail = `OK — landing is the no-artist Welcome screen (no sidebar row represents it); nothing marked is correct | landing=${JSON.stringify(landing)}`;
        welcomeLanding = true;
      }
    }
    console.log(`TOPBAR_ACTIVE_ROUTE: ${activeDetail}`);
    if (!activeOk && !welcomeLanding) topbarCheckOk = false;

    // (3) Back/forward history buttons exist and are BOTH disabled on first
    // paint — there is nothing to go back or forward to yet (see the block
    // comment above for why this must run before any navigation).
    const historyState = await page.evaluate(() => {
      const back = document.querySelector('[data-action="history-back"]');
      const forward = document.querySelector('[data-action="history-forward"]');
      return {
        backExists: !!back,
        forwardExists: !!forward,
        backDisabled: back ? back.disabled : null,
        forwardDisabled: forward ? forward.disabled : null,
      };
    });
    const historyOk = historyState.backExists && historyState.forwardExists
      && historyState.backDisabled === true && historyState.forwardDisabled === true;
    console.log(
      `TOPBAR_HISTORY_FIRST_PAINT: back=${historyState.backExists ? (historyState.backDisabled ? 'disabled' : 'ENABLED') : 'MISSING'}, `
      + `forward=${historyState.forwardExists ? (historyState.forwardDisabled ? 'disabled' : 'ENABLED') : 'MISSING'} `
      + `(${historyOk ? 'OK — nothing to go back/forward to yet' : 'WARN'})`,
    );
    if (!historyOk) topbarCheckOk = false;

    // (4) The account popover opens on click and closes on Esc (app.js's
    // 'account-menu-toggle' action + the dedicated Escape-close branch).
    // U-90: the popover's id is `#acctmenu` (layout/shell.js) — the retired
    // flow topbar's `.tb-account-menu` class no longer exists.
    const opened = await tryClickBySelector(page, '[data-action="account-menu-toggle"]');
    await page.waitForTimeout(300);
    const menuVisibleAfterOpen = await page.evaluate(() => !!document.querySelector('#acctmenu'));
    const openOk = opened && menuVisibleAfterOpen;
    console.log(`TOPBAR_ACCOUNT_MENU_OPEN: ${openOk ? 'OK' : 'WARN — did not open (account-menu-toggle button found=' + opened + ', #acctmenu present=' + menuVisibleAfterOpen + ')'}`);
    if (!openOk) topbarCheckOk = false;

    await page.keyboard.press('Escape');
    await page.waitForTimeout(300);
    const menuVisibleAfterEsc = await page.evaluate(() => !!document.querySelector('#acctmenu'));
    const escOk = !menuVisibleAfterEsc;
    console.log(`TOPBAR_ACCOUNT_MENU_ESC_CLOSE: ${escOk ? 'OK' : 'WARN — #acctmenu still present after Escape'}`);
    if (!escOk) topbarCheckOk = false;
    // Defensive cleanup: if Esc somehow didn't close it, force-close via the
    // toggle so the account menu doesn't stay open into the route walk below.
    if (menuVisibleAfterEsc) await tryClickBySelector(page, '[data-action="account-menu-toggle"]');
  } catch (e) {
    console.log(`TOPBAR_CHECKS: ERROR ${e.message}`);
    topbarCheckOk = false;
  }
  if (!topbarCheckOk) hardFail = true;

  // ── The route walk ────────────────────────────────────────────────────────
  // One walker for both themes and both KICKOFF §6 widths, instead of the two
  // near-identical copy-pasted loops this file used to carry (they had already
  // drifted: only the light copy ran the <main>-landmark and dropdown-keyboard
  // checks, and only by accident of which one was edited last).
  //
  // `deepChecks` runs the width-INDEPENDENT gates — axe contrast/roles and the
  // first-run honesty text scan both read DOM content and computed colors, not
  // layout width, so repeating them at 1024px would triple the runtime to
  // re-derive the same verdicts. They run once per THEME (axe contrast really
  // is theme-sensitive) at PRIMARY_WIDTH. Marker + shell-marker assertions DO
  // run at both widths on purpose: a responsive breakpoint that drops a
  // section's body is exactly the kind of narrow-viewport regression the
  // 1024px pass exists to catch.
  //
  // UNIT 9 split walkRoutes into a per-route captureRoute() so the extra-width
  // pass (EXTRA_WIDTHS) and the fixtures leg can reuse the EXACT same
  // navigate → assert marker → assert shell → screenshot → close sequence
  // instead of growing a second, drifting copy of it. The `finally` is load-
  // bearing: a non-route surface MUST be closed on every exit path, including
  // a thrown one, or it leaks into the next capture.
  async function captureRoute(route, theme, width, { deepChecks }) {
    const isSurface = !!surfaceFor(route);
    try {
      // 'skipped' = structurally unreachable in this smoke profile (see
      // navigateTo's header). Capturing anyway would photograph a surface
      // this route does not own — the exact "screenshot whatever was already
      // on screen" defect the pseudo-route shape exists to kill — so skip the
      // marker check and the screenshot rather than record a false capture.
      // navigateTo already restored anything a failed surface open touched.
      const navResult = await navigateTo(page, route);
      if (navResult === 'skipped') return;

      try {
        // Design-marker assertion (tolerant — log, accumulate, don't exit early).
        const marker = await checkMarker(page, route);
        if (!marker.ok) {
          const msg = `WARN: design marker missing on ${route} [${theme}/${width}px]: ${marker.detail}`;
          console.log(msg);
          failedMarkers.push(msg);
          hardFail = true;
        } else {
          console.log(`route ${route} [${theme}/${width}px]: marker OK (${marker.detail})`);
        }

        // Shell-level marker — the topbar itself must exist on EVERY route
        // (see SHELL_MARKER_SELECTOR's header comment). This used to carry a
        // `route !== 'meeting'` exemption, because U9-R11 makes hiding the app
        // chrome the point of that layer; the exemption went with the recipe
        // (B2a). Every surface this harness still walks has a topbar, so the
        // rule is once again unconditional — which is stricter, not looser.
        {
          const shellMarker = await checkShellMarker(page);
          if (!shellMarker.ok) {
            const msg = `WARN: shell marker missing on ${route} [${theme}/${width}px]: ${shellMarker.detail}`;
            console.log(msg);
            failedShellMarkers.push(msg);
            hardFail = true;
          } else {
            console.log(`route ${route} [${theme}/${width}px]: shell marker OK (${shellMarker.detail})`);
          }
        }

        const file = shotPath(shotDir, route, theme, width);
        await page.screenshot({
          path: file,
          // fullPage so charts/long lists aren't truncated in artifacts. This is
          // a coverage improvement only — true pixel-diff baselines need
          // @playwright/test's toHaveScreenshot, which is not installed here.
          fullPage: true,
        });
        recordShot(route, theme, width, file);
        console.log(`route ${route} [${theme}/${width}px]: screenshot saved → ${path.basename(file)}`);

        // ARTIST_SCOPE — one line per capture, so "which artist is this a
        // photograph of?" is answerable from the log alone (see
        // readArtistScope's header for the failure this exists to expose).
        // Printed AFTER the shot and BEFORE the deep checks: the probes that
        // can mutate scope live in deepChecks, so the drift always shows up on
        // the capture that follows the one that caused it.
        const scope = await readArtistScope(page);
        const scopeId = scope.id || scope.selValue || null;
        if (artistScopeBaseline === undefined) artistScopeBaseline = scopeId;
        const scopeDrifted = scopeId !== artistScopeBaseline;
        console.log(
          `ARTIST_SCOPE ${route} [${theme}/${width}px]: id=${scopeId === null ? 'none' : scopeId}`
          + ` label=${JSON.stringify(scope.label || '')}`
          + (scopeDrifted
            ? ` — MUTATED (this run's first capture was id=${artistScopeBaseline === null ? 'none' : artistScopeBaseline});`
              + ' this frame photographs a DIFFERENT artist under the same filename'
            : ''),
        );
        if (scopeDrifted) {
          artistScopeMutations.push(
            `${route} [${theme}/${width}px]: id=${scopeId === null ? 'none' : scopeId}`
            + ` (run baseline ${artistScopeBaseline === null ? 'none' : artistScopeBaseline})`,
          );
        }

        if (!deepChecks) return;

        // <main> landmark — assert once, on the first route walked.
        if (!mainLandmarkChecked) {
          mainLandmarkChecked = true;
          const main = await checkMainLandmark(page);
          console.log(`MAIN_LANDMARK: ${main.detail}`);
          if (!main.ok) hardFail = true;
        }

        // axe-core a11y gate.
        const axeRes = await runAxeOnRoute(page, route, theme);
        if (axeRes.hits.length) axeHits.push(...axeRes.hits);

        // First-run empty-workspace honesty scan.
        const defects = await scanFirstRunDefects(page, route);
        if (defects.length) firstRunDefects.push(...defects);

        // Dropdown keyboard check — best-effort, run once on whichever route
        // first exposes a custom dropdown.
        if (dropdownKbdResult === null) {
          const kbd = await checkDropdownKeyboard(page);
          if (!kbd.result.startsWith('skip:no .sa-dd-btn found on this route')) {
            dropdownKbdResult = `${kbd.result} [route=${route}]`;
            dropdownKbdRestore = kbd.restore
              ? { ...kbd.restore, detail: `${kbd.restore.detail} [route=${route}]` }
              : null;
          }
        }
      } finally {
        // MANDATORY cleanup (§7.1): every non-route surface closes and
        // re-asserts closed, on every exit path. An unclosed Journal dock or
        // Meeting layer would compress/cover the NEXT route's capture, and a
        // left-behind manager `sa_profile` would put a Roster button in the
        // topbar of every remaining screenshot.
        if (isSurface) await closeNonRouteSurface(page, route);
      }
    } catch (e) {
      console.log(`route ${route} [${theme}/${width}px]: ERROR ${e.message}`);
      hardFail = true;
      // Tolerant per-route recovery applies to route-shaped failures only.
      // If the APP is gone there is nothing left to walk — abort now rather
      // than emit one identical error per remaining route and then grade a
      // summary whose checks never ran.
      if (isAppGone(e)) throw new AppExitedError(`route ${route} [${theme}/${width}px]`, e.message);
    }
  }

  async function walkRoutes(theme, width, { deepChecks }) {
    for (const route of ALL_ROUTES) {
      await captureRoute(route, theme, width, { deepChecks });
    }
  }

  // UNIT 9 §7.1 — the per-surface extra-width pass (EXTRA_WIDTHS). Runs once
  // per theme, after that theme's two standard widths, and restores
  // PRIMARY_WIDTH afterwards so nothing downstream inherits an 880px window.
  async function walkExtraWidths(theme) {
    for (const [route, widths] of Object.entries(EXTRA_WIDTHS)) {
      for (const width of widths) {
        // Name the capture by the width the window ACTUALLY reports, never by
        // the one requested — see setWindowWidth's VIEWPORT_CLAMPED note.
        const actual = await setWindowWidth(app, page, width);
        await captureRoute(route, theme, actual || width, { deepChecks: false });
      }
    }
    await setWindowWidth(app, page, PRIMARY_WIDTH);
  }

  // UNIT 9 §7.1 — the fixtures leg.
  //
  // Every unit-9 surface's POPULATED state is fixture-gated behind
  // core/dev-switch.js's `devFlag('fixtures')`, so with the switch off the
  // honest-empty state is the only thing the walk above can photograph — and
  // a pixel gate cannot judge a populated surface it is never shown. This leg
  // flips `sa_dev_fixtures`, reloads, re-captures the two surfaces that have
  // fixtures (Journal's notes/comments, Roster's coverage dots + momentum
  // trace), then clears and reloads back.
  //
  // The re-captures use their OWN names, which is what lets
  // assertNoDuplicateShots prove the populated frame really differs from the
  // honest-empty one — if the flag never reached the adapter, the fixture
  // capture comes back byte-identical to its twin and the run FAILS rather
  // than quietly shipping two photographs of the same empty screen.
  async function walkFixtureSurfaces(theme) {
    if (!reloadWorks) {
      const msg = 'fixtures leg (journal-fixtures, roster-fixtures) — page.reload() does not re-boot this renderer (see RELOAD_PROBE)';
      console.log(`SKIPPED_ROUTE: ${msg}`);
      if (!reloadDowngrades.includes(msg)) reloadDowngrades.push(msg);
      return;
    }
    try {
      await page.evaluate(() => {
        try { localStorage.setItem('sa_dev_fixtures', '1'); } catch (_) {}
      });
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(2500);
      for (const name of FIXTURE_SURFACES) {
        await captureRoute(name, theme, PRIMARY_WIDTH, { deepChecks: false });
      }
    } finally {
      await page.evaluate(() => {
        try { localStorage.removeItem('sa_dev_fixtures'); } catch (_) {}
      }).catch(() => {});
      await page.reload({ waitUntil: 'domcontentloaded' }).catch(() => {});
      await page.waitForTimeout(2500);
      const stillOn = await page.evaluate(() => {
        try { return localStorage.getItem('sa_dev_fixtures'); } catch (_) { return null; }
      }).catch(() => null);
      if (stillOn === '1') {
        const msg = 'fixtures leg did not clear sa_dev_fixtures — every subsequent capture would show fixture data as if it were real';
        console.log(`FAIL: ${msg}`);
        sectionAssertFailures.push(msg);
      }
    }
  }

  // ── Walk all routes in LIGHT theme, at both KICKOFF §6 widths ─────────────
  await setTheme(page, 'light');

  for (const width of CAPTURE_WIDTHS) {
    await setWindowWidth(app, page, width);
    await walkRoutes('light', width, { deepChecks: width === PRIMARY_WIDTH });
  }
  // UNIT 9: the Journal's <900px sheet fallback, then its populated state.
  await walkExtraWidths('light');
  await walkFixtureSurfaces('light');

  if (dropdownKbdResult === null) dropdownKbdResult = 'skip:no .sa-dd-btn found on any route';
  console.log(`DROPDOWN_KBD: ${dropdownKbdResult}`);
  // Paired with the line above on purpose: DROPDOWN_KBD alone reads as a
  // passing check even when what it reports is a global-state mutation
  // (`changed=true` on the topbar artist switcher). The restore verdict is the
  // half that says whether the sweep is still observing what it thinks it is.
  const ddRestore = dropdownKbdRestore
    || { status: 'not-run', detail: 'the dropdown keyboard probe never committed anything on any route' };
  console.log(`DROPDOWN_KBD_RESTORED: ${ddRestore.status} (${ddRestore.detail})`);
  if (ddRestore.status === 'FAIL') {
    probeIntegrityFailures.push(`DROPDOWN_KBD_RESTORED: ${ddRestore.detail}`);
    hardFail = true;
  }

  // Drill-ins photograph at the primary width, like their historic baselines.
  await setWindowWidth(app, page, PRIMARY_WIDTH);

  // ── Drill-ins (light theme, real data permitting) ─────────────────────────
  // Run both before switching theme so screenshots are in light. (A third,
  // dashboard→post-detail / W-3, retired S4-U2; a fourth, timeline month-
  // grid→impact rail, retired U-90/RUL-07 — see the notes near their former
  // functions above.)
  const drillInFns = [
    { name: 'content grid pick→post page', fn: drillInPosts },
    { name: 'music catalog→release pill', fn: drillInDiscography },
  ];

  for (const { name, fn } of drillInFns) {
    const result = await fn(page);
    // PROBE INTEGRITY (2026-07-25): a drill-in whose precondition vanished
    // returns {ok:true, detail:'SKIP: …'} and used to print under the same
    // "drill-in <name>: …" prefix as a real pass, then appear as `[OK ]` in
    // DRILL_IN_RESULTS. Nothing in the summary counted it, so a run that
    // exercised ONE of three drill-in paths was indistinguishable from a run
    // that exercised all three. SKIP is now its own status and its own
    // counter — degradation has to be declared, not inferred.
    const skipped = !!result.ok && /^SKIP:/.test(String(result.detail || ''));
    drillInResults.push({ name, ...result, skipped });
    if (!result.ok) {
      console.log(`FAIL: drill-in ${name}: ${result.detail}`);
      hardFail = true;
      // Drill-ins swallow their own errors into {ok:false, detail} — so an app
      // death shows up here as three ordinary-looking FAILs. Abort instead.
      if (isAppGone(result.detail)) throw new AppExitedError(`drill-in ${name}`, result.detail);
    } else if (skipped) {
      console.log(`DRILL_SKIPPED: ${name}: ${result.detail}`);
      drillSkips.push(`${name}: ${result.detail}`);
    } else {
      console.log(`drill-in ${name}: ${result.detail}`);
    }
    // Screenshot the drill-in landing page (or wherever we ended up).
    try {
      const slug = name.replace(/[^a-z0-9]+/gi, '-').toLowerCase();
      await page.screenshot({
        path: path.join(shotDir, `drill-${slug}-light.png`),
        // fullPage: see note above the light-theme route-walk screenshot.
        fullPage: true,
      });
    } catch (_) {}
  }

  // ── Walk all routes in DARK theme, at both KICKOFF §6 widths ─────────────
  await setTheme(page, 'dark');
  // Extra pause after theme switch for CSS to repaint.
  await page.waitForTimeout(400);

  for (const width of CAPTURE_WIDTHS) {
    await setWindowWidth(app, page, width);
    await walkRoutes('dark', width, { deepChecks: width === PRIMARY_WIDTH });
  }
  await walkExtraWidths('dark');
  await walkFixtureSurfaces('dark');

  // ── Restore light theme + primary width ───────────────────────────────────
  await setWindowWidth(app, page, PRIMARY_WIDTH);
  await setTheme(page, 'light').catch(() => {});

  // (The retired sidebar's S8-NAV-COLLAPSE-SPEC.md RAIL_COLLAPSE live-QA
  // block — click-flip + boot-collapsed-no-flash checks for the deleted
  // `data-action="toggle-rail"` control and `html[data-rail]` — used to run
  // here. Its topbar-shaped replacement (TOPBAR_CHECKS: primary-route
  // rendering, active-route aria-current, account-menu open/Esc-close,
  // back/forward disabled-on-first-paint) runs much earlier, right after
  // boot and before setTheme()'s first navigation — see that block's own
  // header comment for why first-paint timing matters for check (3).)

  // ── Summary ───────────────────────────────────────────────────────────────
  console.log('');
  console.log('══════════════════════════════════════════════');
  console.log(`CONSOLE_ERRORS: ${errors.length}`);
  for (const e of errors.slice(0, 20)) console.log('  ' + e);

  if (failedMarkers.length) {
    console.log(`\nDESIGN_MARKER_FAILURES: ${failedMarkers.length}`);
    for (const m of failedMarkers) console.log('  ' + m);
  }

  if (failedShellMarkers.length) {
    console.log(`\nSHELL_MARKER_FAILURES: ${failedShellMarkers.length}`);
    for (const m of failedShellMarkers) console.log('  ' + m);
  }

  console.log(`\nDRILL_IN_RESULTS: ${drillInResults.length}`);
  for (const d of drillInResults) {
    const status = d.skipped ? 'SKIP' : (d.ok ? 'OK ' : 'FAIL');
    console.log(`  [${status}] ${d.name}: ${d.detail}`);
  }

  // DRILL_SKIPPED — a drill-in that SKIPped proved NOTHING about its path this
  // run. On an explicitly empty smoke profile that is expected: there are no
  // rows to click. On a POPULATED clone every drill-in has data by
  // construction, so a SKIP there means a real precondition vanished (a moved
  // selector, a renamed segment, a view that stopped rendering rows) and the
  // path silently went unexercised. Counted, named, and stated either way —
  // the gate reads this number and decides; the harness never decides for it
  // by printing a skip as if it were a pass.
  console.log(`\nDRILL_SKIPPED: ${drillSkips.length} of ${drillInResults.length}`);
  for (const s of drillSkips) console.log('  ' + s);
  if (drillSkips.length) {
    console.log(
      process.env.SMOKE_EXPECT_POPULATED === '1'
        ? '  DEFECT: this is a POPULATED run (SMOKE_USER_DATA_DIR set) — its data has the rows these'
          + ' drill-ins need, so a vanished precondition is a real defect, not empty data.'
        : '  (empty or population-unspecified smoke profile — no row precondition is claimed;'
          + ' re-run with SMOKE_USER_DATA_DIR to exercise these paths for real.)',
    );
  }

  // PROBE_INTEGRITY_FAILURES — probes that changed app state and did not put it
  // back, plus any capture that ran under an artist nobody selected. Unlike
  // every other counter here, these do not describe the product: they describe
  // whether this run is evidence at all.
  console.log(`\nPROBE_INTEGRITY_FAILURES: ${probeIntegrityFailures.length}`);
  for (const m of probeIntegrityFailures) console.log('  ' + m);

  console.log(`\nARTIST_SCOPE_MUTATIONS: ${artistScopeMutations.length} (baseline id=${artistScopeBaseline === undefined || artistScopeBaseline === null ? 'none' : artistScopeBaseline})`);
  for (const m of artistScopeMutations) console.log('  ' + m);

  // AXE_CRITICAL_SERIOUS — accessibility ship-blocker (C1 / C-polish-56).
  console.log(`\nAXE_CRITICAL_SERIOUS: ${axeHits.length}`);
  for (const h of axeHits) {
    console.log(`  [${h.impact}] ${h.route}/${h.theme} ${h.ruleId} — ${h.target}${h.detail || ''}`);
  }

  // FIRST_RUN_DEFECTS — empty-workspace honesty ship-blocker (C-polish-57).
  console.log(`\nFIRST_RUN_DEFECTS: ${firstRunDefects.length}`);
  for (const d of firstRunDefects) {
    console.log(`  ${d.route} [${d.name}]: ${d.snippet}`);
  }

  // SECTION_ASSERT_FAILURES — UNIT-8 REDO. A `<route>-<section>` capture whose
  // segment click didn't land (or didn't take) photographed the WRONG screen
  // under the right name; that is a hard fail, not a warning, because every
  // downstream gate — including the owner's own pixel review — then judges a
  // surface it was never shown.
  console.log(`\nSECTION_ASSERT_FAILURES: ${sectionAssertFailures.length}`);
  for (const m of sectionAssertFailures) console.log('  ' + m);

  // RELOAD_DOWNGRADES — UNIT 9 §7.1. NOT a hard fail (the brief: "capture the
  // honest-empty states only and log the downgrade explicitly — never
  // silently skip a populated capture"), but it must be impossible to read
  // this summary as a complete sweep when it is not. A non-empty list means
  // the named surfaces have NO capture from this run at all.
  console.log(`\nRELOAD_DOWNGRADES: ${reloadDowngrades.length}`);
  for (const m of reloadDowngrades) console.log('  ' + m);

  // DUPLICATE_SHOTS — UNIT-8 REDO's durable fence (see assertNoDuplicateShots).
  const duplicateShots = assertNoDuplicateShots();
  console.log(`\nDUPLICATE_SHOTS: ${duplicateShots.length} (compared ${capturedShots.length} route captures)`);
  for (const d of duplicateShots) console.log('  ' + d);

  const hasErrors = errors.length > 0;
  if (hasErrors) {
    console.log('\nFAIL: console/page errors detected — see CONSOLE_ERRORS above');
    hardFail = true;
  }
  if (axeHits.length > 0) {
    console.log('\nFAIL: axe-core critical/serious violations detected — see AXE_CRITICAL_SERIOUS above');
    hardFail = true;
  }
  if (firstRunDefects.length > 0) {
    console.log('\nFAIL: first-run honesty defects detected — see FIRST_RUN_DEFECTS above');
    hardFail = true;
  }
  if (sectionAssertFailures.length > 0) {
    console.log('\nFAIL: a section pseudo-route did not assert its own section — see SECTION_ASSERT_FAILURES above');
    hardFail = true;
  }
  if (duplicateShots.length > 0) {
    console.log('\nFAIL: two differently-named route captures are byte-identical — see DUPLICATE_SHOTS above');
    hardFail = true;
  }

  await app.close().catch(() => {});
  console.log(`\nSMOKE_ELAPSED: ${formatElapsed(Date.now() - RUN_STARTED_AT)}`);
  console.log('SMOKE_DONE');

  // Exit non-zero on launch failure (exit 2 above), console/page errors, or
  // drill-in/marker failures. All screenshots are always taken first.
  process.exit(hardFail ? 1 : 0);
}

// UNIT 9 — the harness's own contract surface.
//
// `npm run smoke` still runs the sweep (`require.main === module`), but the
// tables above are now READABLE by `npm test` without launching Electron, so
// tests/smoke-harness-contract.test.js can prove — in milliseconds, on every
// run — that every walked route has a design marker, that every non-route
// surface has all four recipe halves, and that each unit-9 marker is a
// selector its view actually emits. A marker that goes stale after a class
// rename used to be discoverable only by a multi-minute sweep; now it is a unit
// test failure. Exporting is side-effect-free: nothing below the guard runs
// on require.
module.exports = {
  ALL_ROUTES,
  DESIGN_MARKERS,
  NON_ROUTE_SURFACES,
  FIXTURE_SURFACES,
  FIXTURE_SURFACE_HOST,
  EXTRA_WIDTHS,
  APP_MIN_WINDOW_WIDTH,
  CAPTURE_WIDTHS,
  PRIMARY_WIDTH,
  SHELL_MARKER_SELECTOR,
  SETTINGS_SECTION_ROUTES,
  DATA_SECTION_ROUTES,
  RELOAD_DEPENDENT,
  shotPath,
  // PROBE INTEGRITY (2026-07-25). Exported so the state-mutating probe and its
  // restore can be driven directly against a live app. They are the only
  // checks here that WRITE, and the restore half only fires on a populated
  // workspace whose switcher has a second artist to land on — a condition the
  // default empty profile can never produce, and one the populated sweep only
  // produces by accident of which option ArrowDown lands on. Proving them
  // therefore cannot depend on a 7-minute sweep happening to hit the case.
  checkDropdownKeyboard,
  restoreDropdownValue,
  readArtistScope,
};

if (require.main !== module) return;

// An external kill is the single most common way this sweep "fails", and node
// exits silently on SIGTERM by default — so the log ended at whatever route
// was mid-capture and the next reader diagnosed that route. Say it out loud
// instead. Registered only on the CLI path: a handler installed by `require`
// would change the test runner's own signal behaviour.
for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP']) {
  process.on(sig, () => {
    console.log('\n══════════════════════════════════════════════');
    console.log(`SMOKE_KILLED: received ${sig} after ${formatElapsed(Date.now() - RUN_STARTED_AT)}.`);
    console.log('  This run was terminated from OUTSIDE the harness — a caller');
    console.log('  timeout, a reaped background shell, or a manual kill. It is NOT');
    console.log('  an app crash and NOT a product defect: whatever route the log');
    console.log('  stops on is simply the one that was mid-capture. NO verdict.');
    console.log(`  Re-run alone with a timeout of at least ${EXPECTED_SWEEP_MINUTES * 2} min.`);
    process.exit(2);
  });
}

main().catch((err) => {
  const elapsed = formatElapsed(Date.now() - RUN_STARTED_AT);
  if (err instanceof AppExitedError || isAppGone(err)) {
    console.log('\n══════════════════════════════════════════════');
    console.log(`SMOKE_ABORTED: the Electron app exited mid-run (after ${elapsed}).`);
    console.log(`  cause: ${(err && err.message) || err}`);
    console.log('  The capture set is INCOMPLETE and NO verdict — green or red —');
    console.log('  can be read off this run.');
    console.log('  FIRST hypothesis, and the demonstrated cause of every such abort');
    console.log('  in this campaign so far: the CALLER killed the run. A caller');
    console.log(`  timeout kills the app too, and a sweep takes ~${EXPECTED_SWEEP_MINUTES} min — so an`);
    console.log(`  elapsed of ${elapsed} near that figure means "killed", not "crashed".`);
    console.log(`  Re-run alone (no second sweep, no npm test) with at least`);
    console.log(`  ${EXPECTED_SWEEP_MINUTES * 2} min of budget before blaming the route above.`);
    process.exit(2);
  }
  console.log('\n══════════════════════════════════════════════');
  console.log(`SMOKE_ABORTED: unexpected harness error after ${elapsed} — no verdict.`);
  console.log((err && err.stack) || String(err));
  process.exit(2);
});
