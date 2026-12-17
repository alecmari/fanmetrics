// screens/index.js — the screen-registration barrel.
//
// Importing this module (once, at boot from app.js) runs each per-screen
// index module's top-level registerScreen()/registerActions() side effects,
// populating the central screen + action registries before the first render.
//
// New screens are PURE ADDITIONS: build screens/<name>/, then add one import
// line here. No app.js edits.
//
// S1-U4 (strangler swap): scrapers/sync/export retire as their own routes —
// each was its own registerScreen('scrapers'|'sync'|'export', …) barrel entry;
// all three are DELETED (no top-level route registration remains) since
// their reused view/handlers/adapter code moved under screens/data/** and is
// now registered ONLY as Data screen section pills (see screens/data/index.js,
// which imports + registers their actions/render itself). settings/health was
// never in this barrel (it was rendered in-place by screens/settings/index.js
// as a sub-section) — that reuse also moved to screens/data/health/**.
//
// S2-X4 (strangler swap): trends and compare retire as their own routes —
// both registerScreen('trends'|'compare', …) barrel entries are DELETED (no
// top-level route registration remains for either) since Explore
// (screens/explore/**) replaces both; the reusable pieces each one carried
// (screens/trends/hub.js, series-model.js, marker-link.js, adapter.js →
// screens/explore/{hub,series-model,marker-link,chart-metrics}.js;
// screens/compare/{handlers,view}.js → screens/explore/compare-{handlers,
// view}.js) relocated into screens/explore/** and are registered ONLY as
// Explore's own canvas modes (see screens/explore/index.js).
//
// S3-T1/T2/T3: the Timeline Spine + Impact Lens + month-grid view mode —
// RETIRED IN FULL by U-90 (RUL-07); see the deletion note at the import list.
//
// S3-T4 (strangler swap): Calendar retires as its own route — its
// registerScreen('calendar', …) barrel entry is DELETED (no top-level route
// registration remains) since Timeline (screens/timeline/**, now promoted to
// nav — see layout/shell.js's NAV_ITEMS) replaces it. Per D4
// (docs/v5-redesign/S3-TIMELINE-DECISIONS.md): month-view.js is a BRAND NEW
// CSS-grid renderer, not a port of screens/calendar/** — only the grid/a11y
// STRUCTURE was copied as prose from calendar/view.js, never imported.
// screens/calendar/** (view.js/adapter.js/handlers.js/index.js) is fully
// deleted; calendar-read-model.js (electron/v2/read-models/**) stays — it
// still backs post-history's day-bucketing (post-history-read-model.js), a
// consumer entirely unrelated to this renderer swap.
//
// S4-U1: Today (the Briefing home, DESIGN-SPEC §4.1) — registered under route
// 'today'.
//
// S5-M4 (strangler swap, THE MUSIC SWAP): Discography, Release detail and
// Playlisting retire as their own routes — their registerScreen('discography'
// | 'release-detail' | 'playlisting', …) barrel entries are DELETED (no
// top-level route registration remains for any of the three) since Music
// (screens/music/**, already registered at S5-M0) replaces all three with its
// three-pill Catalog · Pitching · conditional Release merge, now ALSO
// promoted to nav (layout/shell.js's NAV_ITEMS). The three screens' reusable
// code (adapter/handlers/view — no index.js of its own in any of the three)
// RELOCATED under screens/music/{catalog,release,pitching}/**; screens/
// {discography,release-detail,playlisting}/** (the old directories, each
// formerly holding its own index.js/handlers.js/view.js/adapter.js, plus
// playlisting's compute.js) are fully deleted. screens/music/index.js is now
// the ONE registerActions()/registerScreen() call site for all of it.
//
// S4-U2 (strangler swap, THE HOME SWAP): Dashboard retires as its own route —
// its registerScreen('dashboard', …) barrel entry is DELETED (no top-level
// route registration remains). Today (screens/today/**, now promoted to nav
// AND the boot default/landing route — see layout/shell.js's NAV_ITEMS and
// profile.js's MODE_CONFIGS.artist.landingRoute) replaces it as the home
// surface. screens/dashboard/** (adapter.js/handlers.js/index.js/view.js) is
// fully deleted; the two pieces Today actually reuses (the Goals card-rail
// section + the goal-* action handlers) RELOCATED verbatim into
// screens/today/goals-section.js and screens/today/handlers.js respectively
// — zero dangling imports. Superseded-not-ported (no capability loss — these
// live on other current routes today, or move to a future S5/S6 surface):
// the KPI grid (→ Today's "What changed" movers), the "Surging now" card
// (→ Today's Signals rail, same buildSurgeItems reuse), the reach hero +
// reach-over-time chart + range selector (dashboard-only; Explore is the
// live chart surface now), and the Top releases/Top posts widgets (still
// live today on Discography/Posts — no equivalent needed on Today itself).
//
// Side-effect imports only — this barrel exports nothing.
import './today/index.js';
import './explore/index.js';
import './settings/index.js';
// S8-I1 (docs/v5-redesign/S8-ADMIN-DECISIONS.md D4, strangler swap): Team &
// Devices retires as its own route — its own registerScreen('team', …)
// barrel entry (formerly './team/index.js') is DELETED (no top-level route
// registration remains) since the pairing/sync half recomposes into the Data
// screen's own "Devices & Sync" section pill (screens/data/sections/
// devices.js) and the fleet-health half is superseded by the new Admin
// screen (registered below). screens/team/{adapter,handlers,view}.js (the
// old directory, which never had its own index.js of its own beyond the now-
// deleted registration file) RELOCATED under screens/data/team/**;
// screens/team/** is fully deleted. screens/data/index.js is now the ONE
// registerActions() call site for its reused action set (alongside its own).
// ── U1.1 (audit F-00) · THE UNREGISTRATION ─────────────────────────────────
// The barrel entries for the ADMIN and DATA screen directories are REMOVED.
// Each of those modules' side effect is a registerScreen() call, so dropping
// the barrel entry is what makes getScreen('data') and getScreen('admin')
// return undefined — the LAST layer of the fail-closed chain, behind the
// router's resolveRoute() rejection and the NAV_ITEMS/palette removals. Even
// if some future path set state.route to a retired id directly, there is no
// screen left for render() to find.
//
// The FILES stay (U1.1b deletes them). They are still reached by:
//   - router/index.js  → the sync/team cleanup hooks under that tree
//   - screens/meeting/adapter.js → the export adapter under that tree
//   - ~30 test files, by direct path
// so this unit is unreachability, not removal. Deliberately worded WITHOUT the
// literal import specifiers, so a source-text census grep for them reports
// zero rather than matching this note.
//
// Actions those two barrels used to register (scrapers/sync/export/health/team
// action sets, plus the route-scoped 'data' set) are no longer registered.
// That is intended: with no reachable Data screen, nothing dispatches them.
import './roster/index.js';
// ── THE RETIREMENT (S9-EXPLORE-REDESIGN.md §2.5b, U10) ───────────────────────
// The EXPORT workbench barrel entry is GONE. S9 §2.5b's ruling was "RETIRE the
// doorway, REUSE the machinery": the Export ROUTE (its ~811-line view.js rail
// UI + handlers.js's route-scoped actions) is deleted. The engine it drove —
// screens/data/export/adapter.js and report-template.js — was NOT adopted by
// Explore › Report (screens/explore/report/** composes its own document via
// adapters/report-adapter.js) nor by Meeting Mode: as of the 1.6 W3
// reachability audit NOTHING under renderer/social imports it, and it survives
// on disk only for its tests, pending deletion. Settings › Data & storage's "Open
// Export" button and the ⌘K "Open export" command both retarget to
// route:'explore', exploreSeg:'report' — see core/retired-routes.js and
// router/index.js's REHOMED_ROUTES/REHOMED_SECTIONS for the 'export' → explore
// 'report' redirect an old deep link now takes.
// U-90 (W4, ruling C-1 + RUL-07): './timeline/index.js' is DELETED from this
// barrel and screens/timeline/** is deleted from the tree, along with
// styles/20-timeline.css. RUL-07's wording is the whole disposition: Timeline
// is KILLED — removed from the IA, not hidden — and does not come back without
// a new ruling. Its calendar views were already legitimately rehomed into
// Content by CONTENT-CALENDAR.html (screens/content/calendar.js is a brand-new
// CSS-grid renderer, not an import of anything under timeline/), so nothing
// ported here; old 'timeline' and 'calendar' deep-links redirect to Content's
// Library › Calendar view via router/index.js's REHOMED_ROUTES/SECTIONS plus
// the contentView seed in applyRouteAndClearState.
//
// U-90 (ruling C-1): Connections is PROMOTED from a Settings sub-section to a
// first-class route — the fifth tab pill in the island chrome. The screen
// itself (screens/connections/**, CONNECTIONS-REFINED.html) was built and
// registered during W1c but was reachable by nothing: this barrel never
// imported it, and router/index.js's REHOMED_ROUTES rewrote 'connections' to
// 'settings' on arrival. Both halves are fixed together — one without the
// other is a no-op.
import './connections/index.js';
// S5-M0/S5-M4: Music — a three-pill (Catalog · Pitching · conditional
// Release) merge over the former standalone Discography/Release-detail/
// Playlisting routes (D1, docs/v5-redesign/S5-MUSIC-DECISIONS.md). S5-M4
// promotes it to layout/shell.js's NAV_ITEMS and retires the three source
// routes' own barrel entries above (their reusable code relocated under
// screens/music/{catalog,release,pitching}/** — see this screen's own
// index.js header comment).
import './music/index.js';
// S6-C0/D1 through S6-C5 (strangler swap, THE CONTENT SWAP,
// docs/v5-redesign/S6-CONTENT-DECISIONS.md): Posts and Post-detail retire as
// their own routes — their registerScreen('posts' | 'post-detail', …) barrel
// entries (formerly './posts/index.js' and './post-detail/index.js' above)
// are DELETED (no top-level route registration remains for either) since
// Content (screens/content/**, already registered at S6-C0) replaces both
// with its three-pill Library · Comments · conditional Post merge, now ALSO
// promoted to nav (layout/shell.js's NAV_ITEMS). The two screens' reusable
// code (adapter/handlers/view — no index.js of its own in either) RELOCATED
// under screens/content/{library,post}/**; screens/{posts,post-detail}/**
// (the old directories) are fully deleted. screens/content/index.js is now
// the ONE registerActions()/registerScreen() call site for all of it.
import './content/index.js';
// ── U2.3 (audit F-32/F-23, owner gate G3) · THE SECOND UNREGISTRATION ──────
// The barrel entry for the standalone AUDIENCE screen directory is REMOVED,
// the same way U1.1 removed Data's and Admin's above and for the same
// mechanical reason: that module's side effect is a registerScreen() call, so
// dropping the entry is what makes getScreen('audience') return undefined —
// the last layer of the fail-closed chain, behind the router's resolveRoute()
// rejection and the NAV_ITEMS/palette removal.
//
// WHY, not just what. S7-A1 built it as the capability-matrix-first pooled
// audience surface and S7-A3 pointed Explore/Music/Today at it; Explore's own
// Audience segment then grew into the fuller answer to the same question, and
// F-32's A/B receipts showed the standalone page was the 1.0.2 screen under
// new glass. G3 ruled: absorb what is unique, retire the route.
//
// The FILES stay. They are still reached by ~a dozen test files by direct
// path, so this is unreachability, not removal — and, exactly as in the U1.1
// note above, this paragraph is worded WITHOUT the literal import specifier so
// a source-text census grep for it reports zero rather than matching prose.
//
// Actions the barrel used to register (the flat 'audience-*' set and the
// route-scoped 'compare-pin' entry) are no longer registered. That is intended:
// with no reachable Audience screen, nothing dispatches them.
// ── UNIT 9 (overnight-shell) — three surfaces that are NOT ordinary routes ──
//
// Journal (bucket J): registerActions ONLY — no registerScreen. It is a SHELL
// ZONE (a right-docked complementary column that compresses the route body,
// U9-R1), not a route: no NAV_ITEMS entry, no aria-current, no deep link, and
// it stays open across navigation. It is imported here purely so its
// delegated actions are registered before the first render, exactly like a
// screen's would be. Its ⌘K entry is a COMMAND entry (core/nav-index.js's
// COMMAND_ENTRIES), not a route entry, for the same reason.
import './journal/index.js';
//
// Status (1.6 B5): "Is everything working?" — route 'status', in the sidebar
// footer for every role (layout/shell.js SIDEBAR_FOOTER).
import './status/index.js';
//
// 1.7 U0 (.sa-work/UI-17-BUILD-PLAN.md §2): the events Calendar (route
// 'event-calendar', the sixth sidebar row) and Files (route 'files', the
// sidebar footer's first row). Stubs until U5 / U8 fill them.
import './event-calendar/index.js';
import './files/index.js';
//
// Present (DESIGN-1.6 §1.4/§5.7; 2026-09-27 optimize-16 W2 integration):
// Meeting Mode is retired into Present. Present IS a route ('present'), so it
// registers a screen and has a nav-index command (cmd-present); its full-screen
// stage mounts through the overlays slot and it owns its own keys.
import './present/index.js';
//
// Onboarding + login (bucket O): registerScreen for BOTH — but deliberately
// not production routes. Neither has a NAV_ITEMS entry (so neither reaches
// ⌘K, which indexes NAV_ITEMS only), neither is ever the boot default, and
// both sit in state/index.js's DEV_ONLY_ROUTES, so restoreState() refuses to
// restore them and persistState() refuses to write them. The one way in is
// core/dev-switch.js's devScreen(), read once by app.js's boot hook.
//
// Registering them is what puts them under tests/screen-ctx-contract.test.js's
// enforcing ctx Proxy — the real reason this line matters. A dev-only screen
// that reads an undeclared ctx key is still a screen that throws the moment
// someone flips the switch, and without this import nothing loads the module:
// the surface is unreachable, unphotographable by the smoke harness, and
// invisible to every contract test.
import './onboarding/index.js';
//
// The kit page (1.9 Plan B, Task 6; K20): every kit item in every state. A
// dev-only route on the same terms as onboarding and login above — no
// NAV_ITEMS entry, listed in DEV_SCREENS and DEV_ONLY_ROUTES, reached only
// through `sa_dev_screen = 'kit'`.
import './kit/index.js';
