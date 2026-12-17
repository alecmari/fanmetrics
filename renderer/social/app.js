import { loadActivityVM } from './adapters/activity-adapter.js';
import { activityRefreshBoundaries } from './activity-refresh-boundaries.js';
// loadTrendsVM was here; removed with D-10 legacy trends-set-range branch.
// S2-X4: the standalone Trends screen (screens/trends/handlers.js) that later
// owned this import is itself retired — screens/explore/chart-metrics.js
// (relocated from screens/trends/adapter.js) is the current home of the
// shared chart-geometry helpers that module used.
import { loadWorkspaceVM } from './adapters/workspace-adapter.js';
import { loadOrganizationVM } from './adapters/organization-adapter.js';
// PHANTOM-99 FIX (cold audit D2): the shell bell's badge+popover pair reads
// this same adapter the Today board's notify-findings widget already reads
// (screens/today/widgets/notify-findings.js) — `loadFindingsVM` shares one
// single-flight cache per accountId, so a shell-level refresh here and a
// board-level refresh there never race each other into two different rosters.
import { loadFindingsVM, notifyTierRows, findingsState, onRecordRows } from './adapters/findings-adapter.js';
// w1d (2026-09-25 optimize-16): the bell's ONE model and count (both artists),
// the collect role (writer / reader) and the local identity read for the
// avatar menu's sync row. All read-only; nothing here collects anything.
import {
  buildBellModel, capturesLeft, urgentCaptures, workArtistId, markAllSeen, loadBellSeen, saveBellSeen,
  readCaptureQueue, tooSmallExample, readWeeklyBrief, briefUnusualRows,
} from './layout/bell-model.js';
import {
  deriveCollectRole, loadLastConfirmedRole, saveConfirmedRole, isRefusedForReader, isRefusedForOwnerData, applyCollectRoleAttr,
  refreshesRole, canWriteOwnerData, isRefusedForCaptureScope, applyCaptureScopeAttr,
} from './state/collect-role.js';
// PLAN-TEAM-SYNC U8: the streaming capturer (captureScope) and its read-only
// lease status. Flag off (main's default), the scope follows collectRole and
// nothing changes.
import {
  deriveCaptureScope, loadLastCaptureScope, saveCaptureScope, loadTeamCaptureStatus,
  loadTeamCapturePartitions, setTeamCaptureWatch, onTeamCaptureChanged,
} from './adapters/team-capture-adapter.js';
// w1d integration (G-AMB, DESIGN-1.6 §2.3): the ambient's subject follows the
// ROUTE — the release page's cover wells, an artist screen's stable identity
// pair, org wells elsewhere. Read-only (cover:wells reads a cached local file).
import {
  ambientSubjectFor, coverWellsBridge, setAmbientSubject, getAmbientSubject,
  identityCandidates, captureSpan, loadIdentityPair, saveIdentityPair,
} from './components/ambient.js';
import { resolveLatestMeasurableRelease } from './adapters/_shared/release-resolver.js';
import { loadIdentityVM, loadMemberships } from './adapters/identity-adapter.js';
import { resetPerArtistState, widthKindFor } from './state/index.js';
import { installArtistWindowActions, performSessionLogout } from './overlays/artist-window-actions.js';
import { ensureBodyHosts } from './layout/body-hosts.js';
// 2026-09-25 optimize-16 w0i (r2): the dataset clock's unkeyed reads follow
// the LIVE active artist (bound once at boot below), so no page can print
// another artist's capture date, whatever a loader observed or finished late.
import { bindDatasetClockScope } from './adapters/_shared/dataset-clock.js';
// 1.9 Plan B, Task 20: the freshness pill's date (keyed reads, never the scope).
import { datasetDateForArtist, workspaceDatasetDate } from './adapters/_shared/dataset-clock.js';
import { primeDatasetClock } from './adapters/today-adapter.js';
// Persona CRUD adapters (createPersona/updatePersona/deletePersona/assignPlatformToPersona
// loadPersonasVM) were here; removed with D-12 legacy persona CRUD branches.
// screens/settings/personas.js owns those imports now.
// loadPersonaOptions (persona-follows-artist lazy load) and the per-screen
// live-subscription teardown hooks (cleanup as cleanupTeamScreen/cleanupSyncScreen,
// DEEP-027) were here; moved to router/index.js with loadRouteData (seam E4) —
// that module owns the route-load preamble now.
import {
  renderImportModal, renderWhatsNewModal, renderHelpSheet, openHelp, closeHelp,
  renderCustomizerSheet, openCustomizer, closeCustomizer,
} from './overlays/index.js';
import { decideWhatsNew, loadWhatsNewInputs, markVersionSeen } from './adapters/whats-new-adapter.js';
// The "What's new" popup's focus-on-open half (its Tab trap is installed by the
// overlay module itself, at import time).
import { focusFirstIn, focusablesIn } from './components/dialog-focus.js';
import { renderActivityPanel } from './layout/activity-panel.js';
import { automatedScrapingEnabledFrom } from './components/collection-moved.js';
import { buildScrapeRailVM, updateScrapeStatusRail } from './layout/status-rail.js';
import { renderArtistModal } from './overlays/artist-modal.js';
import { renderShell, SIDEBAR_SHORTCUTS, syncTitleTip } from './layout/shell.js';
// Rail Q (2026-09-24 optimize-16): the collapse travel + the rail flyout's Escape.
import { toggleSidebarRail, initSidebarRail, syncSidebarMode, initSidebarWidth } from './layout/sidebar-rail.js';
// UNIT 9 (bucket J): the docked Journal column. `screens/journal/index.js`
// self-registers its delegated actions at import time (via the screens
// barrel, same module-level side-effect pattern as lens.js/compare-tray.js
// below); the VM + panel render functions are called directly from the
// renderShell({...}) call site because the dock mounts at SHELL level, inside
// `.shell-body`, as a sibling of <main> (U9-R1).
import { loadJournalVM } from './screens/journal/adapter.js';
import { renderJournalPanel } from './screens/journal/view.js';
// Present (screens/present/**, route 'present', DESIGN-1.6 §1.4/§5.7)
// registers through the screens barrel and owns its own keys (a capture-phase
// listener), so nothing here draws or routes it.
// UNIT 9 (§3.2): the ONE dev switch. `devScreen()` is consulted exactly once,
// at boot, and can only ever name one of the two dev-only screen ids — see
// its use in initSocialApp below and DEV_ONLY_ROUTES in state/index.js.
import { devScreen } from './core/dev-switch.js';
import { loadWelcomeGate, newWelcomeFlow } from './adapters/welcome-adapter.js';
import { loadStatusRaw, statusIsRed } from './adapters/status-adapter.js';
import { syncDotFrom, loadSyncSafety } from './adapters/sync-safety-adapter.js';
import { statusSyncFrom, loadEditionStatus, editionRoleOf, editionGateRoleOf, deriveFreshness, writerLabelOf, onEditionChanged } from './adapters/edition-sync-adapter.js';
import { freshnessRouteWants } from './components/freshness-strip.js';
import { initChartTooltip, hideTooltip, hideTooltipForRender, restoreTooltipAfterRender, lastHoveredHit } from './components/chart-tooltip.js';
import { initChartAnim } from './components/chart-anim.js';
import { initChartHover } from './components/chart-hover.js';
// L02 / B154: keeps chart TYPE at its declared ladder step regardless of how far
// the plot itself is scaled (see components/chart-fit.js). Idempotent boot.
import { initChartFit } from './components/chart-fit.js';
import { initGeoMaps } from './components/geo-map-interactions.js';
import { onAppCommit, hasChildListChange } from './core/commit-hook.js';
// W-INT-3: the SCOPE brush's one sanctioned new document-capture listener set
// (drag-to-set-scope on any [data-scope-brush] chart). Idempotent, mirrors
// initChartTooltip's boot posture exactly.
import { initScopeBrush } from './components/scope-brush.js';
// W-INT-6: the roving-tabindex helper's own delegated ArrowLeft/Right
// listener (core/roving-tabindex.js). Idempotent, same boot posture as
// initChartTooltip()/initScopeBrush() above — NOT a second document-capture
// listener (it's a normal bubble-phase keydown, composing with the rest of
// app.js's own keyboard floor rather than adding to the ⌘K palette's single
// sanctioned capture listener).
import { initRovingTabindex } from './core/roving-tabindex.js';
// 1.9 Plan B, Task 8a: the tablist keys engine (.xtabs and the K2 kit
// segmented control) and the K2 pill's slide across a rebuild, both started
// once at boot below.
import { initXtabsKeys } from './components/xtabs-keys.js';
import { initListKeys, forgetListStops } from './core/list-keys.js';
import { initFilterFieldKeys } from './components/filter-field-keys.js';
import { initKitSegCarry, armSegCarry } from './components/kit-seg-carry.js';
import { setScopeFromZoom, setScopeFromBrush, setScopeFromPreset, clearScope, clearChartWindow, scopeToday } from './core/scope-state.js';
// 1.9 Plan B, Task 20 (F5): the top bar's scope bar and freshness pill.
import { renderScopeCustomPanel, renderScopeCustomFields, checkCustomRange, customUnchanged, focusScopeTab, SCOPE_SELECTED_TAB, scopeRevealLeft, bindScopeTabReveal, SCOPE_CUSTOM_POP, SCOPE_FROM_ID, SCOPE_TO_ID, SCOPE_BAR_ID } from './layout/scope-bar.js';
import { freshnessPillModel, renderFreshnessPanel, FRESHNESS_POP } from './layout/freshness-pill.js';
import { registerPopKeys, hasPopKey } from './components/popover-content.js';
import { nodesFromMarkup } from './core/markup-nodes.js';
import { bindDropdownEngine } from './components/dropdown.js';
import { applyTheme, toggleTheme, themeFromChoice, themeChoiceOf, saveTheme, THEME_CHOICE_IDS } from './theme.js';
import { applyProfile, MODE_CONFIGS } from './profile.js';
// Q13's Calm/Lively/Instant preference (and Compact density) are inline-CSS
// overrides that must be re-asserted after EVERY applyTheme() — theme.js
// writes --dur-*/--space-* as inline styles, which beat 00-skins.css's
// html[data-motion|data-density] blocks. Before this import existed the
// helper was only ever called from Settings → Appearance's own handlers, so
// a persisted non-Calm motion profile was DORMANT on every fresh boot and
// was silently reverted by the theme toggle. See appearance-vars.js's header.
import { applyAppearanceVars } from './screens/settings/appearance-vars.js';
// U3.5: the ONE predicate for "is this a Settings section", shared with the
// rail, the section registry and the chassis — see the deep-link pre-select in
// the 'route' action branch below.
import { isSettingsSection, resolveSettingsSection } from './screens/settings/rail.js';
// 2026-10-01: a deep link can also name one block inside the section (data-anchor).
import { requestSettingsAnchor, isSettingsAnchor } from './core/settings-anchor.js';
// release-18 (shell unit): regional number format + the one live relative-time clock.
import { initFormatLocale, initRelativeTimeTicker } from './core/relative-time.js';
// 2026-10-01: the Status screen's sheets and confirms close on Escape (its rung below).
import { statusEscape } from './screens/status/handlers.js';
import { releaseEscape } from './screens/music/release/handlers.js';
// ── U-90 (W4, FR-4) — THE FOUR CHROME/FINISH INSTALLERS ────────────────────
// Every one of these engines is written with NO import-time side effect, on
// purpose (FR-4: "no import-time self-install"), and every one of them was
// booted from NOWHERE until this unit. Without these call sites the chrome
// capsules render as unfilled `.lg` boxes, no substrate mounts behind the app,
// the scroll-edge dim never runs and the two chrome popovers never close on an
// outside click. The call sites themselves are in initSocialApp() below —
// grouped, commented, and ordered for a reason (see them).
//
//   initAppearance()   — components/appearance-panel.js §4 BOOT. This is the
//                        documented ONE call that seeds all three finish
//                        engines from the ONE persisted appearance store:
//                        it calls initGlass({level,tier}) and initBackdrop({…})
//                        itself, and initBackdrop() calls mountField(). Calling
//                        the three separately would boot them from defaults
//                        instead of from the user's saved Material/Backdrop
//                        choices — the same values Settings › Appearance and
//                        the #appearance sheet write.
//   initChromeShell()  — layout/chrome-actions.js. Outside-click-closes and
//                        Escape-closes for #wsmenu/#appearance/#searchcap.
//   initScrollEngine() — layout/scroll-engine.js. The single passive,
//                        rAF-coalesced scroll pass (scrim ramp + data-scrolled
//                        + the substrate parallax it delegates to backdrop.js).
import { initAppearance, initDisplayMemory, onAppearanceChange } from './components/appearance-panel.js';
import { installProfileSync } from './state/profile-sync.js';
import { initChromeShell, closeChromePops } from './layout/chrome-actions.js';
import { initScrollEngine, applyScrollFrame, currentScrollTop } from './layout/scroll-engine.js';
import { initLightOrigin } from './components/light-origin.js';
// W6-GATE-2 (the freeze MOVED): isIndicatorTraveling + travelDeferredTick are
// the engine's travel-in-flight query and the defer-and-re-arm wrapper for
// timer-driven full renders — every setTimeout-scheduled render() in this file
// goes through the wrapper (cover debounce, activity refresh, step rerender,
// creative-chip rerender), and the 1s elapsed interval consults the query
// directly. See the wrapper's own doc block for the cadence and the cap.
import {
  syncLiquidIndicator,
  isIndicatorTraveling,
  hasPrePresentedChromeActivation,
  travelDeferredTick,
} from './components/liquid-indicator.js';
import { initPressResponse, materializeIn, materializeOut, DAMPING } from './components/materialize.js';
// U5.9 — the transient family's material is mounted per element, and all three
// surfaces are destroyed and re-created by every `#app.innerHTML` swap, so an
// opening surface needs one scan before its travel's first frame (the same
// mount→scan→settle→materialize order components/popover.js:260-291 uses).
import { glassScan, glassSettle } from './components/glass.js';
// 2026-10-08 PILOT: the sidebar plate drawn by vendor/liquid-glass (off by
// default; components/glass-pilot.js). Re-synced after every route scan because
// a render can replace the plate element.
import { syncGlassPilot } from './components/glass-pilot.js';
// w1d (2026-09-25 optimize-16, DESIGN-1.6 decision 19 "Release window
// replaces Campaign mode"): the campaign LENS wiring is removed from the shell
// spine — no context strip, no mode override at boot, no global
// "campaign-end". The lens adapter and ctx.campaign stay for the screens that
// still read them until their own units retire them.
import { buildCtx } from './ctx/build-ctx.js';
// U1.1 (audit F-00, D9): the `EXPORT_WINDOWS` import from
// screens/data/export/adapter.js is REMOVED — its only reader in this file was
// the deleted recap pre-fill. That also drops app.js's last direct dependency
// on screens/data/**, which is what makes the U1.1b deletion of that tree a
// smaller job than it would otherwise have been.
import { escapeHtml } from './lib.js';
// 2026-09-27 optimize-16 figure-kit: booted when the bell opens (its rows carry ⓘ).
import { initPopover, initTips, closePopover, togglePopover, popoverAnchor, isPopoverOpen } from './components/popover.js';
// 1.9 Plan D, Task 3a: the one morph runner for kit.morphButton (its state
// survives a repaint mid-run).
import { installMorph } from './core/morph.js';
// 1.9 Plan D, Task 4a: the number menu registers its actions (num-menu rides
// the contextmenu delegation below; no listener is added for it).
import './components/number-menu.js';
// 1.9 Plan D, Task 5: pin a number to Reports (the pin-to-report action and
// the capture-phase pin drag, installed once in initSocialApp).
import { installPinDrag } from './core/pin-report.js';
// 1.9 Plan D, Task 4b: Peek registers peek-open / peek-close (Space on a list
// row; components/sheet-host.js mounts the one sheet).
import './components/peek.js';
import { isSheetHostOpen } from './components/sheet-host.js';
// 1.9 Plan D, Task 7b: "What else happened" registers what-else-open /
// -close / -pin; initWhatElseKey binds W on a focused move (initSocialApp).
import { initWhatElseKey } from './overlays/what-else/keys.js';
// 154-6 A1 (covers-as-resources): a resolving cover repaints ITS OWN fragment
// instead of arming a debounce that rebuilt the entire app. See cover-slots.js.
import { resetCoverSlots, pruneDetachedCoverSlots, patchCoverSlots } from './cover-slots.js';
// 154-4/154-6 B1 (region-split render architecture): the dirty-flag registry,
// the rAF commit coalescer and the per-host string diff. See that module's
// header for the measured defect (3–7 full-document rebuilds per nav click,
// 10.5 MB of innerHTML on Content, 100% click loss under a 1 Hz tick).
import {
  REGION_CHROME,
  REGION_ROUTE,
  REGION_OVERLAYS,
  ALL_REGIONS,
  markRegions,
  markAllRegions,
  dirtyRegions,
  hasDirtyRegions,
  clearRegions,
  scheduleCommit,
  cancelScheduledCommit,
  commitHost,
  noteHost,
  wouldCommit,
  resetCommitCache,
  CHROME_ROUTE_SLOT,
  fillChromeSlot,
  planChromePatch,
} from './core/render-regions.js';
import { getRegisteredAction, registerActions } from './core/events.js';
// 2026-09-27 optimize-16 W2 integration (u2a1 item 4): the Number Passport's
// About card, installed once at boot (components/about-card.js).
import { installAboutCard } from './components/about-card.js';
import { initSubscriptions } from './boot/subscriptions.js';
import { getScreen, getAllScreenRoutes, getScreenMeta } from './core/screens.js';
import { needsWiring, showToast } from './core/toast.js';
import { handleUndoKey, menuUndo, undoLast, isTextField } from './core/undo-stack.js';
// w2a1i (2026-09-25): the reader toast's words live with Connections.
import { CX_READER_LINE } from './screens/connections/cx-view.js';
import { AUD_SECTION_IDS, audienceDetailFor } from './screens/explore/audience-tabs.js';
import {
  captureBeforeRender,
  applyAfterRender,
  commitRoute,
  snapshotFocus,
  restoreFocus,
  moveFocusOnRouteChange,
} from './core/scroll-keeper.js';
// W3 LIVE-QA: the palette borrows the overlay engine's focus-restore IDENTITY
// contract (selector-string capture + re-query at close). See the capture /
// restore pair inside render() for why the palette cannot simply be registered
// as a covering overlay like the Journal, Activity panel and `?` sheet are.
import { openerSelectorFor, restoreOpener } from './core/overlay-modality.js';
// The modality controller normally reaches new surfaces through its
// MutationObserver.  A render replaces the whole app tree synchronously,
// though, so high-zoom keyboard checks can inspect the freshly-painted dialog
// before that observer turn runs.  The explicit seam below keeps the ARIA,
// focus-entry and trap contract synchronous without adding a second engine.
import { __syncOverlayModality } from './core/overlay-modality.js';
import { harvestIslands, adoptIslands } from './core/islands.js';
// 1.9 Plan B Task 16 — the live capsules (K21). Imported for its side
// effects only: the `capsule-toggle` action and the 'capsules' island kind
// that keeps the top bar's #capslot alive across a re-render. Nothing calls
// setCapsule yet (capture is Plan C's, sync Plan A's).
import './core/capsules.js';
// optimize-16 U23 — card→detail morphs, route crossfades, instant switching.
import {
  withTransition, transitionsEnabled, transitionUpdatePending, planTransition,
  snapshotIdentity, noteUserIntent, peekUserIntent, takeUserIntent, MORPH_HOLD_MS,
} from './core/view-transitions.js';
import { routeCache, routeCacheKey, isPlaceholderHtml, navTimer } from './core/route-cache.js';
import { deserializeStack } from './core/drill-stack.js';
// Importing the screens barrel runs each migrated per-screen index module's
// registerScreen()/registerActions() side effects, populating the central
// screen + action registries before the first render. Every product screen
// (today/explore/timeline/posts/post-detail/data/music/settings/team/roster)
// is now registry-owned; the shell resolves its render + route loader from
// the registry (see renderBody/loadRouteData), not a hard-coded branch. New
// screens are pure additions to that barrel.
import './screens/index.js';
import {
  state,
  persistState,
  persistNavSections,
  restoredMusicSection,
  markRouteRedirect,
  routeWasRestored,
  restoreState,
  PERSONA_KEY,
  // U3.5 (audit F-14 deep-link lane): SETTINGS_SECTIONS dropped — the
  // settings deep-link pre-select it guarded wrote `state.settingsSection`,
  // the LEGACY body's key, which the live rail chassis does not read. The
  // pre-select now writes `state.settingsSectionId` guarded by the rail's own
  // `isSettingsSection`. The Set itself stays exported from state/index.js,
  // which still uses it in restoreState().
  // U1.1 (audit F-00): DATA_SECTIONS dropped — the `state.route === 'data'`
  // data-section pre-select it validated is unreachable now and is removed.
  // The Set itself stays exported from state/index.js for screens/data/**,
  // which U1.1b deletes.
  MUSIC_SECTIONS,
} from './state/index.js';
// Seam E4: router/index.js is the ONE source for REHOMED_ROUTES (+
// REHOMED_SECTIONS, S1-U4) and loadRouteData (formerly module-level here)
// plus navigateTo(), the shared redirect+clear+load+render flow the 'route'
// and 'navigate' action branches below both delegate into. SOCIAL_ROUTES (the
// social-only persona filter route set) moved there too since loadRouteData
// is its only other consumer.
import {
  // U1.1 (audit F-00): REHOMED_ROUTES/REHOMED_SECTIONS are no longer imported
  // here — their ONE consumer in this file (restoreState's rehome hook) now
  // delegates to resolveRoute(), the ONE resolver, so app.js never re-derives
  // a routing decision the router already owns.
  // U2.3's `noticeFor()` import is GONE with the two boot-bypass toasts it
  // fed: `_raiseRetiredNotice` reads the map itself, so the sentence has one
  // author again.
  resolveRoute, RETIRED_ROUTES, RETIRED_FALLBACK_ROUTE,
  // THE retired-route refusal (the shell's dismissible banner) — the whole
  // notice now, not the persistent half of a pair. Imported rather than
  // re-written at each bypass so all three rejection paths — live navigation,
  // hash deep-link, persisted boot route — raise ONE sentence from ONE place,
  // on ONE surface. See router/index.js for why a toast was not enough.
  _raiseRetiredNotice,
  SOCIAL_ROUTES, loadRouteData, navigateTo,
  // TOPBAR UNIT (overnight-shell unit 1, TASK 1C): browser-style back/forward
  // — see router/index.js's own header comment (above navigateTo) for the
  // full stack contract. seedHistory is called once at boot below;
  // canGoBack/canGoForward feed the renderShell({...}) call site's disabled
  // state; historyBack/historyForward back the registered actions AND the
  // ⌘[ / ⌘] keyboard floor, both further down in this file.
  seedHistory, canGoBack, canGoForward, historyBack, historyForward,
} from './router/index.js';
import { jumpToFrame, applySectionForRoute } from './adapters/drill.js';
// W-INT-2: components/lens.js self-registers its 'lens-close'/'lens-step'
// actions at import time (mirrors counter-island.js's module-level side
// effect pattern — see w-motion-m2-islands-core memory); closeLens/stepLens
// are also called directly from the keyboard floor below (Esc/arrow keys
// have no [data-action] element to dispatch through).
import { closeLens, stepLens, openLensFromHit, commitLensRender } from './components/lens.js';
// W-INT-4: components/compare-tray.js self-registers its 'compare-unpin'/
// 'compare-toggle'/'compare-clear' actions at import time (same module-level
// side-effect pattern as lens.js above). The tray/panel render functions
// (compareTrayHtml/compareExpandedHtml) are called directly from the
// renderShell({...}) call site below since the tray mounts at shell level.
import { compareTrayHtml, compareExpandedHtml } from './components/compare-tray.js';
// W-INT-5: components/command-palette.js self-registers its 'palette-search'/
// 'palette-execute'/'palette-close'/'shortcut-sheet-close'/'coach-dismiss'
// actions at import time (same module-level side-effect pattern as lens.js/
// compare-tray.js above). openPalette/closePalette/toggleShortcutSheet/
// paletteResults are also called directly from the keyboard floor below
// (⌘K/?/Esc/arrow-nav have no [data-action] element to dispatch through, the
// same rationale Esc/arrow-step needed a direct call for the Lens).
// PALETTE_INPUT_ID (W-INTERACT-FIX-1): the search input's stable id, so the
// ⌘K open path can .focus() it post-render the same way focusArtistDrawer()
// already does for '#artist-drawer-name' — never a hardcoded id string.
// U-LC1 (Liquid Command): escapePalette is the two-phase Escape state machine
// (evaporate → retract → close); paletteScopedResults is paletteResults()
// narrowed to the active satellite scope. Both live in command-palette.js
// (presentation/motion state, not the nav-index engine) and are called from
// this same keyboard floor for the same reason paletteResults already is.
import {
  openPalette, closePalette, toggleShortcutSheet, paletteResults, paletteScopedResults,
  escapePalette, paletteScopeShortcut, commandPaletteHtml, shortcutSheetHtml, loadSeenCoachMarks, PALETTE_INPUT_ID,
} from './components/command-palette.js';
// U-LC1 RESCUE (live-QA send-back 2026-08-24, blocking 1/2/5): the palette is
// the one surface in this app that repaints on every keystroke, so it is the
// one surface that cannot be rebuilt by the `#app.innerHTML` swap. It mounts
// into its own `#palette-root` and is patched in place (the keep-mounted
// bracket the removed post drawer used, for the same reason). See components/palette-mount.js's header for the measured defect.
import { mountPaletteSurface } from './components/palette-mount.js';
// RENDER-ARCH-DECISION T-ISL-4 (PHASE5-FIXLIST SEQUENCED TAIL): components/
// focus-island.js self-registers the 'focus' island kind at import time (same
// module-level side-effect pattern as lens.js/compare-tray.js/command-palette.js
// above). Unlike those, it exports nothing a view calls — the focus island is
// IMPLICIT (core/islands.js's harvestIslands/adoptIslands detect
// document.activeElement themselves), so there is no natural view-level call
// site to trigger the import from; app.js's boot-time import list is the
// import trigger instead. No new bracket call at the swap site — the two
// harvestIslands/adoptIslands calls already sanctioned by T-ISL-1 (LAWS-AUDIT
// B22) are unchanged and are all this kind needs.
import './components/focus-island.js';

async function refreshWorkspace() {
  // 2026-09-24 optimize-16 (item 6): the ORG identity (the tenant — never the
  // product brand) loads beside the workspace over the existing read-only
  // window.api.v2.org.identityGet(). Before this, state.org was never
  // assigned, so Roster's org strip never rendered and the account menu fell
  // back to a literal "Workspace". null = no org row / no bridge (honest).
  const [workspace, org] = await Promise.all([
    loadWorkspaceVM(),
    loadOrganizationVM().catch(() => null),
  ]);
  state.workspace = workspace;
  state.org = org;
  if (!state.activeArtistId || !state.workspace.artists.find((artist) => artist.id === state.activeArtistId)) {
    state.activeArtistId = state.workspace.activeArtistId;
  }
  // w1d integration: a workspace refresh can change who this Mac is (a new
  // membership, a changed workspace role). Boot runs its own bounded read, so
  // only a refresh after the first paint re-reads the role (not awaited).
  if (_booted) refreshRoleAndApply();
}

async function refreshActivity({ silent = false } = {}) {
  if (!silent) state.activity.loading = true;
  try {
    // SCOPE-1: scope the failed-24h rollup to the active artist so the sidebar
    // pill shows only that artist's failures, not the whole workspace.
    state.activity.data = await loadActivityVM({ limit: 25, accountId: state.activeArtistId || undefined });
  } catch (_error) {
    // Leave prior data intact on transient load failures — the pill will
    // stay on whatever in-flight count it had, which is less confusing than
    // snapping to "Idle" mid-scrape.
  } finally {
    state.activity.loading = false;
  }
}

// PHANTOM-99 FIX (cold audit D2). `_notifyBellRows` is the shell bell's ONE
// source of truth — the badge prints `_notifyBellRows.length` and the popover
// lists `_notifyBellRows` itself (layout/shell.js's renderNotificationBell /
// renderNotificationMenu, wired at this file's renderShell({...}) call site
// below). It replaces `state.notificationsUnseen`, which used to feed only the
// badge from `v2.notifications.loadCallouts` (the old migration-015
// pitch-callout surface, still real and still live for the Pitching screen's
// own inline panel — screens/music/pitching/handlers.js — but disconnected
// from what this popover has ever shown): the popover always rendered
// `quietNote('No notifications yet.')` regardless of that count, so a bell
// could sit at a permanent "99" over a panel that swore nothing was pending.
// A module-level `let`, not `state`, because nothing outside this file's own
// bell-wiring needs it — same posture as `_artistNameCache` below.
let _notifyBellRows = [];

// ── w1d (2026-09-25 optimize-16) — THE BELL COVERS BOTH ARTISTS ─────────────
// DESIGN-1.6 §5.1 "Bell". `_bellLanes` holds each artist's notify lane (the
// same `notifyTierRows` the Mac notifications compose from) plus the count the
// lane kept off the bell as too small; `_bellQueue` is the capture queue when
// the collection channel exists (feature-detected — unit 1.9 wires it), else
// null and the Needs-you group is omitted rather than guessed. The model and
// its ONE count are built per render by layout/bell-model.js.
// `_notifyBellRows` is kept as the ACTIVE artist's rows for older readers.
let _bellLanes = {};
let _bellQueue = null;
let _bellSeen = loadBellSeen();
// accountId → { rows: briefUnusualRows(brief), role, at } (w1d integration).
const _bellBriefCache = new Map();
const BRIEF_BELL_TTL_MS = 10 * 60 * 1000;

// The queue read lives in layout/bell-model.js (readCaptureQueue) so its
// argument shape — `queue(null)` = every live artist — is pinned by a test
// against the real preload/handler contract (2026-09-25 optimize-16 w1d).
async function _readCaptureQueue() {
  return readCaptureQueue(typeof window !== 'undefined' ? window.api : null);
}

async function refreshNotifyBell() {
  const artists = (state.workspace && Array.isArray(state.workspace.artists)) ? state.workspace.artists : [];
  const lanes = {};
  await Promise.all(artists.map(async (a) => {
    try {
      // `loadFindingsVM` single-flights and caches per accountId, so this
      // shares its read with Today's own findings widgets.
      const vm = await loadFindingsVM(a.id);
      const rows = notifyTierRows(vm);
      const st = findingsState(vm, 'digest');
      const off = st && st.off ? st.off : null;
      const tooSmall = off ? ((off.small || 0) + (off.rounding || 0)) : null;
      lanes[a.id] = {
        rows: Array.isArray(rows) ? rows : null,
        tooSmall,
        // A real example of what that count counts (the newest one), for the
        // bell footer's "e.g." — never typed, never re-derived.
        smallExample: tooSmall > 0 ? tooSmallExample(onRecordRows(vm, 'digest')) : null,
      };
    } catch (_) {
      // Keep the last-known lane for this artist; never invent one.
      if (_bellLanes[a.id]) lanes[a.id] = _bellLanes[a.id];
    }
  }));
  // §5.1 "Worth knowing: notify-lane findings AND unusual jumps": each
  // artist's weekly-brief cards (the brief's own unusual moves). The brief is a
  // heavy read (~300ms per artist on the clone), so it is re-read at most
  // every BRIEF_BELL_TTL_MS, never on every navigation; a failed read keeps
  // the last-known rows (absent is never "none").
  const role = state.collectRole === 'reader' ? 'reader' : 'writer';
  await Promise.all(artists.map(async (a) => {
    const hit = _bellBriefCache.get(a.id);
    let unusual = hit ? hit.rows : null;
    if (!hit || hit.role !== role || Date.now() - hit.at > BRIEF_BELL_TTL_MS) {
      const brief = await readWeeklyBrief(typeof window !== 'undefined' ? window.api : null, a.id, role);
      const rows = briefUnusualRows(brief);
      if (rows) { unusual = rows; _bellBriefCache.set(a.id, { rows, role, at: Date.now() }); }
    }
    if (lanes[a.id]) lanes[a.id] = { ...lanes[a.id], unusual };
    else if (unusual) lanes[a.id] = { rows: null, tooSmall: null, smallExample: null, unusual };
  }));
  _bellLanes = lanes;
  _bellQueue = await _readCaptureQueue();
  const active = lanes[state.activeArtistId];
  _notifyBellRows = active && Array.isArray(active.rows) ? active.rows : [];
}

// 1.6 B5 — the sidebar's Status dot. A LIGHT read of `status:load` (no app-data
// size walk) on boot and every five minutes; the Status screen's own load keeps
// `state.statusRed` current while it is open. A failed read keeps the last answer:
// an unread status never paints a dot, and never clears one.
const STATUS_DOT_MS = 5 * 60 * 1000;
let _statusDotInFlight = null;
function refreshStatusDot() {
  if (_statusDotInFlight) return _statusDotInFlight;
  const role = state.collectRole === 'reader' ? 'reader' : 'writer';
  _statusDotInFlight = loadStatusRaw(role, { light: true })
    .then((res) => {
      if (!res.ok) return false;
      const red = statusIsRed(res.raw, role);
      const changed = red !== (state.statusRed === true);
      state.statusRed = red;
      return changed;
    })
    .catch(() => false)
    .finally(() => { _statusDotInFlight = null; });
  return _statusDotInFlight;
}

// PLAN-SYNC-1.7 U9 — published-editions sync, reader side. A LOCAL read of the
// edition service's status (no network: the service polls the relay itself)
// on boot, every five minutes beside the Status dot, and on every
// 'sync:edition-changed'. It feeds the freshness strip and the owner-data gate
// (collect-role.js canWriteOwnerData). An absent bridge = sync off.
let _editionInFlight = null;
// 1.8.3: the topbar sync dot. null = no badge (not in a team, or unreadable).
function _syncDotNow() {
  try {
    const sync = statusSyncFrom(state.editionSync, { now: Date.now() });
    const d = syncDotFrom({ sync, edition: state.editionSync, flags: state.syncSafety ? state.syncSafety.flags : null, crosscheck: state.syncSafety ? state.syncSafety.crosscheck : null });
    return d.state === 'off' ? null : d;
  } catch (_) { return null; }
}

// The last role the edition service itself reported this session (never the membership role).
let _editionLastSeenRole = null;
function refreshEditionSync() {
  if (_editionInFlight) return _editionInFlight;
  _editionInFlight = loadEditionStatus()
    .then(async (status) => {
      const beforeRole = state.editionRole;
      state.editionSync = status;
      // 1.8.3: the team's flags + the cached count check, for the topbar sync dot.
      try { state.syncSafety = await loadSyncSafety(); } catch (_) { /* the dot keeps its last answer */ }
      // The last-seen role is the edition service's own live answer only.
      state.editionRole = editionRoleOf(status);
      if (state.editionRole === 'writer' || state.editionRole === 'reader') _editionLastSeenRole = state.editionRole;
      // FU-BOOT: the gate role — the live role, else a reader main remembers
      // (a booting or offline reader Mac keeps owner data read-only).
      state.editionRole = editionGateRoleOf(status);
      _applyOwnerDataAttr();
      const scopeChanged = _applyCaptureScope();
      // 'status' repaints (_onEdition), so a changed sync dot is painted too.
      return beforeRole !== state.editionRole || scopeChanged ? 'role' : 'status';
    })
    .catch(() => null)
    .finally(() => { _editionInFlight = null; });
  return _editionInFlight;
}

// PLAN-TEAM-SYNC U8 — this Mac's captureScope, from the inputs the role read
// last saw (refreshRole) plus the live edition role. → true when it changed.
let _roleInputs = null;
function _applyCaptureScope() {
  const before = state.captureScope;
  const i = _roleInputs || { signedIn: true, unknown: true };
  const result = deriveCaptureScope({
    enabled: state.teamCaptureEnabled === true,
    collectRole: state.collectRole,
    editionRole: state.editionRole,
    signedIn: !!i.signedIn,
    orgId: i.orgId || null,
    memberships: Array.isArray(i.memberships) ? i.memberships : null,
    lastConfirmed: loadLastCaptureScope(),
    account: i.account || null,
  });
  if (state.teamCaptureEnabled === true && !i.unknown) saveCaptureScope(result, { orgId: i.orgId || null, account: i.account || null });
  state.captureScope = result.scope;
  applyCaptureScopeAttr(result.scope);
  return before !== result.scope;
}

function _applyOwnerDataAttr() {
  if (typeof document === 'undefined' || !document.documentElement) return;
  const read = state.collectRole === 'reader' || state.editionRole === 'reader';
  if (read) document.documentElement.dataset.ownerData = 'read';
  else delete document.documentElement.dataset.ownerData;
}

function _freshnessNow() {
  if (!freshnessRouteWants(state.route)) return null; // deriveFreshness hides itself on a writer / not-set-up Mac
  // The open artist's own captures lead the strip. Only edition evidence says which side this Mac
  // is on: a membership role (owner/admin/manager) also reads data on a receiving Mac.
  const artists = (state.workspace && Array.isArray(state.workspace.artists)) ? state.workspace.artists : [];
  const artistNames = {};
  for (const a of artists) if (a && a.id != null && a.name) artistNames[String(a.id)] = String(a.name);
  return deriveFreshness(state.editionSync, { now: Date.now(), artistId: state.activeArtistId || null, lastConfirmedRole: _editionLastSeenRole, artistNames });
}

// 1.9 Plan B, Task 20 (ruling R93): the top bar's freshness pill, on every
// route. The date is the dataset clock's (the active artist's, else the
// workspace's); the list is the urgent capture queue on a Mac that captures,
// or the per-source times deriveFreshness gives on a reader Mac.
function _freshnessPillNow() {
  const id = state.activeArtistId || null;
  const artists = (state.workspace && Array.isArray(state.workspace.artists)) ? state.workspace.artists : [];
  const artist = id ? artists.find((a) => a && String(a.id) === String(id)) : null;
  const isReader = state.collectRole === 'reader' || state.editionRole === 'reader';
  let reader = null;
  if (isReader) {
    try {
      const f = deriveFreshness(state.editionSync, { now: Date.now(), artistId: id, lastConfirmedRole: _editionLastSeenRole });
      reader = f && f.show ? f : null;
    } catch (_) { reader = null; }
  }
  return freshnessPillModel({
    datasetDate: id ? datasetDateForArtist(id) : workspaceDatasetDate(),
    // The Central today: the pill's age counts Central days (SHARED-F).
    today: scopeToday(Date.now()),
    staleItems: !isReader && state.captureScope === 'full' ? urgentCaptures(_bellQueue, { artistId: workArtistId(state) }) : null,
    reader,
    scopeName: artist && artist.name ? String(artist.name) : (id ? 'this artist' : 'all artists'),
    // The list keeps only the selected artist's captures (the workspace: every
    // row names its artists); the queue read above stays the workspace's.
    artistId: id,
  });
}

// The narrow top bar scrolls the scope bar's range tabs sideways inside their
// own box (ruling R140, 13-shell-scope.css). Bring `tab` (default: the
// selected one) into view there, after a render, on focus and after a
// resize. Moves only that box's scrollLeft, never the
// page; does nothing when the box does not scroll (wide widths, where it is
// display: contents and has no width of its own).
function _revealScopeTab(tab) {
  const box = document.querySelector(`#${SCOPE_BAR_ID} .scope-bar__tabs`);
  if (!box || box.scrollWidth <= box.clientWidth) return;
  const el = tab || box.querySelector('[role="tab"][aria-selected="true"]');
  if (!el || !box.contains(el)) return;
  const b = box.getBoundingClientRect();
  const r = el.getBoundingClientRect();
  const start = r.left - b.left + box.scrollLeft;
  const next = scopeRevealLeft({ scrollLeft: box.scrollLeft, clientWidth: box.clientWidth, start, end: start + r.width });
  if (next !== box.scrollLeft) box.scrollLeft = next;
}

let _scopeRevealInited = false;
function _initScopeReveal() {
  if (_scopeRevealInited || typeof document === 'undefined') return;
  _scopeRevealInited = true;
  // A tab focused from the keyboard comes into view; one focused by a held
  // pointer press is left where it is, so the press acts (SHARED-F4).
  bindScopeTabReveal(document, _revealScopeTab);
  // A window or text-size change resizes the box without a render: show the
  // selected tab again once per frame (layout only, nothing is written).
  let queued = false;
  window.addEventListener('resize', () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; try { _revealScopeTab(null); syncTitleTip(document); } catch (_) { /* layout only */ } });
  }, { passive: true });
}

// The Custom tab of the scope bar (layout/scope-bar.js).
function _scopeCustomTab() {
  return document.querySelector(`#${SCOPE_BAR_ID} [data-preset="custom"]`);
}

// scope-custom (and scope-set with data-preset="custom"): open the Custom
// range popover. A press on the Custom tab itself is a press-only popover
// trigger, so the popover engine (components/popover.js) opens it after this
// handler; from anywhere else it is opened on the Custom tab once the
// press's own dispatch is over (the engine's click actor runs last and would
// otherwise read that press as a press outside). Changes no scope.
function _openScopeCustom(target) {
  if (target && typeof target.hasAttribute === 'function' && target.hasAttribute('data-pop')) return;
  setTimeout(() => {
    const tab = _scopeCustomTab();
    if (tab && popoverAnchor() !== tab) togglePopover(tab);
  }, 0);
}

// Focus a tab in the scope bar after the render settles: render's own focus
// restore runs on a double rAF (applyRestore), so layout/scope-bar.js
// focusScopeTab waits one frame more. Only while focus is still home (on
// <body>, on a node the re-render removed, in the bar, or in the Custom
// popover only once it has closed; focusStaysHome): a reader who moved on,
// or reopened it, keeps their place. Fix wave S7-F (review I3, I5): one
// helper for Apply, Clear and a chart's reset.
function _focusScopeTab(selector) {
  const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : (fn) => setTimeout(fn, 16);
  return focusScopeTab(document, selector, { popOpen: () => isPopoverOpen(), raf });
}

// Focus the Custom tab after the render settles (Apply in its popover).
function _focusScopeCustomTab() {
  return _focusScopeTab('[data-preset="custom"]');
}

// Enter in the Custom range's From or To field applies, as Apply does (a
// branch of the one global keydown ladder; no listener of its own).
function _scopeFieldEnter(event) {
  if (!event || event.key !== 'Enter' || event.isComposing || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return false;
  const t = event.target;
  if (!t || (t.id !== SCOPE_FROM_ID && t.id !== SCOPE_TO_ID)) return false;
  event.preventDefault();
  _dispatchSynthetic('scope-custom-apply');
  return true;
}

// The two top-bar popovers' contents, through the engine's key registry.
function _registerTopbarPops() {
  if (!hasPopKey(SCOPE_CUSTOM_POP)) {
    registerPopKeys({ [SCOPE_CUSTOM_POP]: () => renderScopeCustomPanel({ scope: state.globalScope }) });
  }
  if (!hasPopKey(FRESHNESS_POP)) {
    registerPopKeys({ [FRESHNESS_POP]: () => renderFreshnessPanel(_freshnessPillNow(), state) });
  }
}

function _bellModelNow() {
  const artists = (state.workspace && Array.isArray(state.workspace.artists)) ? state.workspace.artists : [];
  return buildBellModel({
    artists,
    lanes: _bellLanes,
    queue: _bellQueue,
    collectRole: state.collectRole,
    seen: _bellSeen,
    // 2026-09-27 optimize-16 figure-kit: the bell's rows print relative days
    // ("6 d ago"); the model reads no clock, so today is handed in here.
    today: new Date().toISOString(),
  });
}

// ── w1d — WHO RUNS COLLECTION ON THIS MAC ──────────────────────────────────
// Read once at boot and after a workspace refresh; offline keeps the last
// confirmed role (decision 4). Also the identity the avatar menu's sync row
// states. Read-only (identity:describe, identity:memberships when signed in).
async function refreshRole() {
  let identity = null;
  let memberships = null;
  // fix16 w-ui (roles-welcome-r1-5): the org this Mac is established in and
  // the signed-in account bind the derivation and the remembered answer, so a
  // membership in another org, or an answer saved for another account, never
  // decides this Mac's role.
  let orgId = null;
  let account = null;
  // FU-BOOT: a describe that failed is not "signed out" — that would forget
  // the remembered answer and fall to the solo writer default. Unknown
  // identity derives as signed in with no account (fail safe) and is not saved.
  let identityUnknown = false;
  try {
    const vm = await loadIdentityVM();
    if (vm && vm.available && vm.loadError) identityUnknown = true;
    else if (vm && vm.available) {
      identity = { signedIn: vm.signedIn === true, email: vm.email || null };
      orgId = vm.orgId || null;
      account = vm.uid || vm.email || null;
    }
  } catch (_) { identity = null; identityUnknown = true; }
  if (identity && identity.signedIn) {
    try {
      const res = await loadMemberships();
      memberships = res && res.ok && Array.isArray(res.memberships) ? res.memberships : null;
    } catch (_) { memberships = null; }
  }
  const result = deriveCollectRole({
    signedIn: identityUnknown || !!(identity && identity.signedIn),
    memberships,
    workspaceRole: state.workspace && state.workspace.role ? state.workspace.role : null,
    lastConfirmed: loadLastConfirmedRole(),
    orgId,
    account,
  });
  if (!identityUnknown) saveConfirmedRole(result, { orgId, account });
  state.collectRole = result.role;
  state.collectRoleSource = result.source;
  state.identity = identity;
  applyCollectRoleAttr(result.role);
  _applyOwnerDataAttr();
  // PLAN-TEAM-SYNC U8: the flag (a local read; off by default) and the scope.
  try {
    const tc = await loadTeamCaptureStatus();
    state.teamCaptureEnabled = !!(tc && tc.enabled === true);
  } catch (_) { state.teamCaptureEnabled = false; }
  _roleInputs = {
    signedIn: identityUnknown || !!(identity && identity.signedIn),
    unknown: identityUnknown,
    orgId, account, memberships,
  };
  _applyCaptureScope();
}

// Boot's bound on the role read (see boot): first paint never waits longer.
const ROLE_BOOT_BUDGET_MS = 500;

// w1d integration: the role is re-read after a workspace refresh, a sign-in /
// sign-out, joining a team or choosing an org (state/collect-role.js
// ROLE_REFRESH_ACTIONS), not only at boot. Single-flight; a changed role goes
// through the router (navigateTo / rerenderWithLoad), never a bare render, so
// the screen it lands on has its data loaded.
let _roleRefreshInFlight = null;
let _roleApplyPending = false;
function refreshRoleAndApply() {
  if (_roleRefreshInFlight) return _roleRefreshInFlight;
  const before = state.collectRole;
  const beforeScope = state.captureScope;
  _roleRefreshInFlight = refreshRole()
    .then(() => (state.collectRole !== before ? _applyRoleChange() : undefined))
    // PLAN-TEAM-SYNC U8: a captureScope change alone re-routes too.
    .then(() => (state.collectRole === before && state.captureScope !== beforeScope ? _applyRoleChange() : undefined))
    .catch(() => {})
    .finally(() => { _roleRefreshInFlight = null; });
  return _roleRefreshInFlight;
}

/** A role that changed after the first paint: route through the router. */
async function _applyRoleChange() {
  if (!_booted) { _roleApplyPending = true; return; }
  // The bell's Needs-you / Getting-old split and the brief's reader wording
  // follow the role: drop the cached brief rows so they are re-read.
  _bellBriefCache.clear();
  if (state.collectRole === 'reader' && state.route === 'connections') {
    await navigateTo(state, 'today', { rerenderWithLoad });
  } else {
    await rerenderWithLoad();
  }
  refreshNotifyBell().then(() => render()).catch(() => {});
}

/** The role from what this Mac already knows — no IPC. Never persisted. */
function seedRoleForBoot() {
  // signedIn: true + memberships: null asks the derivation for its offline
  // answer: the last confirmed role, else the local workspace role, else a
  // writer (a signed-out solo install is the owner's own).
  const seed = deriveCollectRole({
    signedIn: true,
    memberships: null,
    workspaceRole: state.workspace && state.workspace.role ? state.workspace.role : null,
    lastConfirmed: loadLastConfirmedRole(),
    boot: true,
  });
  state.collectRole = seed.role;
  state.collectRoleSource = seed.source;
  applyCollectRoleAttr(seed.role);
}

/** true when `promise` settles within `ms`; false (and it keeps running) otherwise. */
function settlesWithin(promise, ms) {
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(false), ms);
    Promise.resolve(promise).then(
      () => { clearTimeout(t); resolve(true); },
      () => { clearTimeout(t); resolve(true); },
    );
  });
}

// ── w1d — THE ONE THEME EVENT ──────────────────────────────────────────────
// Every theme change (the avatar menu's four-way control, the quick toggle,
// ⌘-shortcuts) goes through here: store, apply, re-assert the motion/density
// vars. theme.js applyTheme() emits the ONE `sa:theme-changed` event
// ({ mode, tone, choice }) so the ambient, glass and any open surface re-read once.
function applyThemeChoice(choice) {
  if (!THEME_CHOICE_IDS.includes(choice)) return false;
  state.theme = themeFromChoice(state.theme, choice);
  saveTheme(state.theme);
  applyTheme(state.theme);
  applyAppearanceVars(state.profile, state.theme);
  // The ONE `sa:theme-changed` event is emitted by theme.js applyTheme()
  // itself (after the tokens and the glass resolve), so every path that
  // applies a theme — this one, Settings › Appearance, boot — announces it
  // exactly once. Dispatching a second one here would double every listener.
  return true;
}

// w1d (decision 4): Connections is writer-only. A reader's stray link (an old
// deep link, a cached card, a notification) lands on Today, never on controls.
// w2a1i (2026-09-25, DESIGN-1.6 §5.8 States): the redirect says why, once,
// in Connections' own words ("Connections lives on the Mac that captures.").
function _readerToast() {
  try { showToast('info', CX_READER_LINE); } catch (_) { /* toast is best-effort */ }
}
function _routeForRole(route) {
  if (route === 'connections' && state.collectRole === 'reader') {
    _readerToast();
    return 'today';
  }
  return route;
}

// w2a1i (2026-09-25): Audience writes `#/explore?seg=audience&section=…`
// while it is read (history.replaceState). Once the reader leaves Explore the
// hash is stale, and _applyHashParams() would send the next launch back to
// Explore over the persisted route — so it is dropped (no history entry).
function _clearStaleExploreHash() {
  try {
    if (typeof window === 'undefined' || !window.location || !window.history || typeof window.history.replaceState !== 'function') return;
    if (String(state.route) === 'explore') return;
    const h = String(window.location.hash || '');
    if (!/^#\/?(?:explore(?:[?/]|$)|audience(?:\/|$))/i.test(h)) return;
    window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
  } catch (_) { /* best-effort: never blocks navigation */ }
}

// ── w1d — OPEN ARTIST AT TARGET ────────────────────────────────────────────
// The one route notifications, the bell and the menu bar use: switch the
// artist (the same generic per-artist reset `select-artist` runs), THEN
// navigate. A reader is never sent to a writer-only screen. Exposed as the
// `open-artist-at` action and as a `sa:open-artist-at` window event.
async function openArtistAtTarget({ artistId = null, route = null, section = null, seg = null, releaseId = null, postId = null, anchor = null } = {}) {
  state.notifMenuOpen = false;
  state.accountMenuOpen = false;
  const artists = (state.workspace && Array.isArray(state.workspace.artists)) ? state.workspace.artists : [];
  const known = artistId && artists.some((a) => String(a.id) === String(artistId));
  let switched = false;
  if (known && String(artistId) !== String(state.activeArtistId)) {
    state.activeArtistId = artistId;
    resetPerArtistState(state);
    try { localStorage.removeItem(PERSONA_KEY); } catch (_) { /* ignore */ }
    resetScopedViewState(state);
    switched = true;
  }
  const dest = _routeForRole(route || state.route || 'today');
  // A weekly-brief door names one object: the release page or one post. Both
  // open through their own global actions (open-release / open-post), which
  // drill from ANY route — the same path a click on that object takes.
  if (dest === 'music' && releaseId) {
    if (switched) await rerenderWithLoad();
    return _dispatchSynthetic('open-release', { releaseId });
  }
  if (dest === 'content' && postId) {
    if (switched) await rerenderWithLoad();
    return _dispatchSynthetic('open-post', { postId });
  }
  if (dest === state.route && !section && !seg) {
    if (switched) await rerenderWithLoad(); else render();
    return;
  }
  await navigateTo(state, dest, {
    afterClear: () => {
      // The route navigateTo actually landed on (a retired or rehomed target
      // resolves elsewhere), so a seed only ever lands on its own screen.
      const landed = state.route;
      if (section && landed === 'settings' && isSettingsSection(section)) {
        state.settingsSectionId = resolveSettingsSection(section);
        // core/settings-anchor.js lands on the block once Settings draws it.
        if (isSettingsAnchor(anchor)) requestSettingsAnchor(anchor);
      }
      else if (section && landed === 'music' && MUSIC_SECTIONS.has(section)) { state.musicSection = section; state.musicSectionSeed = true; }
      if (seg && landed === 'explore') state.exploreSeg = seg;
    },
    rerenderWithLoad,
  });
}

// release-18 (shell unit): ⌘\ / ⌃⌘S and View › Toggle Sidebar share this one
// path — a click on the title bar's own toggle. Skipped when the toggle is not
// drawn (a narrow window's automatic rail). True when it toggled.
function _toggleSidebarFromShortcut() {
  if (typeof document === 'undefined') return false;
  if (state.palette && state.palette.open) return false;
  const toggle = document.getElementById('sbtoggle');
  if (!toggle || toggle.offsetParent === null) return false;
  _lastDispatchAt = Date.now();
  toggle.click();
  return true;
}

// release-18 (shell unit): File › Export… opens the Reports screen's own
// export menu (PDF · Excel · Share…), navigating to Reports first when needed.
// (Reads the route through _onReportsScreen() so the source-grep tests that
// anchor on the cover-warming branch's own route test keep finding that one.)
function _onReportsScreen() {
  return state.exploreSeg === 'report' && String(state.route) === 'explore';
}
function _openReportExport() {
  const openMenu = () => {
    if (!(state.exploreRpt && state.exploreRpt.shareOpen)) _dispatchSynthetic('x-rpt-share-toggle');
  };
  if (_onReportsScreen()) { openMenu(); return; }
  openArtistAtTarget({ artistId: null, route: 'explore', seg: 'report' })
    .then(() => { if (_onReportsScreen()) openMenu(); })
    .catch(() => {});
}

// release-18 (shell unit, fix round 1): the File and View menu commands.
// On macOS a menu key equivalent fires whenever the renderer did NOT
// preventDefault the key, and a menu click skips the keyboard floor
// entirely — so the same modal rules the keydown path follows are applied
// here too: nothing opens over a live confirm dialog, and nothing but the
// palette's own no-op runs while the palette owns the keyboard.
// Returns true when the command was one of these four (handled or refused).
function _shellMenuCommand(cmd) {
  if (cmd !== 'palette' && cmd !== 'sidebar' && cmd !== 'import-csv' && cmd !== 'export') return false;
  if (_liveConfirmDialog()) return true;
  // SHARED-F I-1: nothing but the sidebar opens under an open sheet.
  if (isSheetHostOpen() && cmd !== 'sidebar') return true;
  if (state.palette && state.palette.open) return true;
  if (cmd === 'palette') { _dispatchSynthetic('palette-open'); return true; }
  if (cmd === 'sidebar') { _toggleSidebarFromShortcut(); return true; }
  if (cmd === 'import-csv') { _dispatchSynthetic('open-import'); return true; }
  if (cmd === 'export') { _openReportExport(); return true; }
  return true;
}

/** Test seam — the REAL menu-command router for the four shell commands. */
export function _shellMenuCommandForTest(cmd) { return _shellMenuCommand(cmd); }

// 1.9 F6: Edit › Undo Last Change (a separate item beside the stock Undo,
// no key; the electron half waits for the owner, ruling R8) sends the menu
// command 'undo', which runs the undo stack (core/undo-stack.js menuUndo).
// Typed text is the stock Undo's, native in every window, never this path.
// Guarded like its neighbours: never over a live confirm or the palette.
function _menuUndo() {
  if (_liveConfirmDialog()) return Promise.resolve(null);
  if (state.palette && state.palette.open) return Promise.resolve(null);
  return menuUndo().catch((err) => { console.error('[social-app] menu undo failed', err); return null; });
}

/** Test seam — the REAL menu Undo command. */
export function _menuUndoForTest() { return _menuUndo(); }

// The menu-shown keys the renderer owns (⌘K, ⇧⌘K, ⌘I, ⌘\). While a confirm
// dialog holds the keyboard the floor declines them — and must also
// preventDefault, or macOS hands the unhandled key to the menu bar.
function _isShellMenuKey(event) {
  if (!event || !(event.metaKey || event.ctrlKey) || event.altKey) return false;
  const k = event.key;
  if (k === 'k' || k === 'K') return true;
  if (event.shiftKey) return false;
  return k === 'i' || k === 'I' || k === '\\';
}

// SHARED-F I2: the shell keys a sheet host declines while it is open.
function _sheetHostKey(event) {
  if (!event || !isSheetHostOpen()) return false;
  const k = event.key;
  const meta = event.metaKey || event.ctrlKey;
  let taken = false;
  if (meta && !event.altKey && (k === 'k' || k === 'K')) taken = true;
  else if (meta && !event.altKey && (k === '?' || (k === '/' && event.shiftKey))) taken = true;
  else if (meta && !event.altKey && !event.shiftKey && (k === 'i' || k === 'I')) taken = true;
  else if (k === '?' && !meta) {
    const el = (typeof document !== 'undefined' && document.activeElement) || event.target;
    if (isTextField(el)) return false;
    taken = true;
  }
  if (taken && typeof event.preventDefault === 'function') event.preventDefault();
  return taken;
}

// A delegated action run from code (the palette's action entries): a real,
// detached element carrying the same data-* a click would, through the same
// dispatcher, so there is no second action path.
function _dispatchSynthetic(action, data = {}) {
  if (typeof document === 'undefined') return undefined;
  const el = document.createElement('button');
  el.dataset.action = action;
  for (const [k, v] of Object.entries(data || {})) el.dataset[k] = String(v);
  return dispatch(el, 'click', null);
}

// render-efficiency-12: memoization caches for renderBody()'s repeated
// computations. Both are keyed on the exact reactive inputs that feed the
// computation, so a cache hit is only possible when those inputs are
// reference-identical to the prior render — any real change (artist switch,
// rename, a platform starting/stopping refresh, an activity-data reload)
// invalidates the cache and forces a recompute. This is correctness-first:
// no render-skipping, no dirty flags — just avoiding redundant recomputation
// of the SAME inputs across re-renders that don't touch them (e.g. an
// unrelated input field's keystroke re-render).
let _artistNameCache = { artists: undefined, activeArtistId: undefined, value: null };
let _platformRefreshingCache = {
  activeArtistId: undefined,
  platformRefreshing: undefined,
  activityData: undefined,
  value: {},
};


// 154-4/154-6 B1 · `{ screen: false }` — BUILD THE CTX, SKIP THE SCREEN.
//
// The commit pass needs `ctx` for EVERY region: the shell derives most of its
// props from it, and so do the shell-level overlays (the compare tray reads
// ctx.compare, the `?` sheet reads GLOBAL_CTX_KEYS — both of
// which buildCtx() produces on its own, with no screen involvement).
//
// It needs `screen.render(state, ctx)` for exactly two consumers: the ROUTE
// BODY and that screen's own `overlays(state, ctx)` layer — which is why those
// two live in the SAME region. A commit that dirties only 'overlays' (the 1 Hz
// activity tick, an IPC push that moves nothing but a panel) therefore never
// calls the routed screen at all. That is design point 4's real saving: not
// "we built the Content body and threw it away", but "we never built it".
function renderBody({ screen: withScreen = true } = {}) {
  const inFlight = (state.activity.data && state.activity.data.inFlight) || [];
  const commentsInFlight = (state.activity.data && state.activity.data.commentsInFlight) || [];
  const platformsInFlight = (state.activity.data && state.activity.data.platformsInFlight) || [];
  const activeArtistInFlight = state.activeArtistId
    ? inFlight.filter((run) => run.accountId === state.activeArtistId || run.accountId == null)
    : [];
  const activeArtistCommentsInFlight = state.activeArtistId
    ? commentsInFlight.filter((run) => run.accountId === state.activeArtistId || run.accountId == null)
    : [];
  const activeArtistPlatformsInFlight = state.activeArtistId
    ? platformsInFlight.filter((run) => run.accountId === state.activeArtistId || run.accountId == null)
    : [];
  // Filter recent runs to the active artist so the in-flight card can tell
  // "this platform already finished under the current bulk run" from "this
  // platform completed hours ago on a prior run".
  const recentRuns = state.activeArtistId && state.activity.data && Array.isArray(state.activity.data.runs)
    ? state.activity.data.runs.filter((run) => run.accountId === state.activeArtistId)
    : [];
  // Collapse the flat `${artistId}:${platform}` map into a platform-keyed
  // subset for the currently-viewed artist. The dashboard view only cares
  // about the active artist's cards, and keying by platform alone keeps the
  // busy lookup identical to how per-card spinners read it.
  //
  // render-efficiency-12: memoized. The full computation below (both the
  // prefix-collapse loop AND the in-flight-run fold loop) depends ONLY on
  // three reactive inputs — state.activeArtistId, the state.platformRefreshing
  // reference, and the state.activity.data reference (which is replaced
  // wholesale by loadActivityVM() on every activity refresh, so one reference
  // check covers inFlight/commentsInFlight/platformsInFlight together). When
  // all three are unchanged since the last render, the previously-built object
  // is reused as-is; any change to any one of them invalidates the cache.
  const _activityDataRef = state.activity.data;
  let platformRefreshingForArtist;
  if (
    _platformRefreshingCache.activeArtistId === state.activeArtistId
    && _platformRefreshingCache.platformRefreshing === state.platformRefreshing
    && _platformRefreshingCache.activityData === _activityDataRef
  ) {
    platformRefreshingForArtist = _platformRefreshingCache.value;
  } else {
    platformRefreshingForArtist = {};
    if (state.activeArtistId) {
      const prefix = `${state.activeArtistId}:`;
      for (const key of Object.keys(state.platformRefreshing)) {
        if (key.startsWith(prefix) && state.platformRefreshing[key]) {
          platformRefreshingForArtist[key.slice(prefix.length)] = true;
        }
      }
    }
    // C1 — scope single-platform refreshes to their own row. A `scrape:refresh`
    // run is a top-level run_type='dashboard' run WITH a platform_key, so it shows
    // up in both `inFlight` and `platformsInFlight` carrying a real `platform`.
    // Fold every in-flight run that names a platform into the per-platform busy
    // map so ONLY that platform's row spins — instead of letting it flip the
    // global dashboardRefreshing flag (which made every row appear to refresh).
    // The bulk runAll umbrella run carries a NULL platform (platform === null),
    // so it is intentionally NOT folded here and still drives the global flag.
    // Fold comments-in-flight too: a single-platform refresh spawns a child
    // comments run that carries the SAME platform. Without folding it, the
    // comments tail of a single refresh would flip the global flag and spin every
    // row again (the C1 bug, re-leaked through the comments phase).
    for (const run of [...activeArtistInFlight, ...activeArtistPlatformsInFlight, ...activeArtistCommentsInFlight]) {
      if (run && run.platform) platformRefreshingForArtist[run.platform] = true;
    }
    _platformRefreshingCache = {
      activeArtistId: state.activeArtistId,
      platformRefreshing: state.platformRefreshing,
      activityData: _activityDataRef,
      value: platformRefreshingForArtist,
    };
  }
  // The global "everything is refreshing" signal is true only for a genuine
  // artist-wide sweep: the local runAll guard (state.dashboardRefreshing) or a
  // platform-less umbrella run (post OR comments). A platform-scoped comments
  // run folds into its own row above and must NOT trip the global flag.
  const hasUmbrellaInFlight = activeArtistInFlight.some((run) => !run || !run.platform);
  const hasUmbrellaComments = activeArtistCommentsInFlight.some((run) => !run || !run.platform);
  const activeArtistRefreshing = !!(state.activeArtistId && state.dashboardRefreshing[state.activeArtistId]);
  // render-efficiency-12: memoized. Keyed on BOTH state.activeArtistId and the
  // state.workspace.artists array reference — a rename replaces the artists
  // array (refreshWorkspace() re-fetches a fresh array from the workspace
  // adapter), so the reference check alone catches renames too, not just
  // artist switches.
  const _artistsRef = state.workspace?.artists;
  let artistName;
  if (_artistNameCache.activeArtistId === state.activeArtistId && _artistNameCache.artists === _artistsRef) {
    artistName = _artistNameCache.value;
  } else {
    artistName = (_artistsRef?.find((a) => a.id === state.activeArtistId)?.name) || null;
    _artistNameCache = { artists: _artistsRef, activeArtistId: state.activeArtistId, value: artistName };
  }
  // Seam E2 — single ctx assembly (renderer/social/ctx/build-ctx.js). The
  // object-literal build moved there verbatim; the handful of locals computed
  // above (memoized per render-efficiency-12) are threaded through as the
  // second argument since buildCtx() must stay a pure function of state.
  const ctx = buildCtx(state, {
    activeArtistInFlight,
    activeArtistCommentsInFlight,
    activeArtistPlatformsInFlight,
    recentRuns,
    platformRefreshingForArtist,
    artistName,
    activeArtistRefreshing,
    hasUmbrellaInFlight,
    hasUmbrellaComments,
  });
  // SCREEN REGISTRY (single source — every product route is registry-owned).
  // The screen registered for the live route owns the render, building INTO
  // this one render path with the centrally-built ctx (no second render).
  // The Today fallback (S4-U2: home route, formerly Dashboard) handles any
  // unexpected/unvalidated route the router let through (it resolves above
  // for the 'today' route itself).
  // ctx-only pass (see the header note): no screen render, and therefore no
  // route body and no route-overlay layer. Both are `null` rather than '' so a
  // caller that wrongly commits them cannot silently blank the route.
  if (!withScreen) return { html: null, overlaysHtml: null, ctx };
  const screen = getScreen(state.route);
  const html = screen && screen.render
    ? screen.render(state, ctx)
    : (getScreen('today')?.render?.(state, ctx) || '');
  // S9 final-QA P1-1/P1-2 — THE ROUTE-OVERLAY SLOT. Called with the SAME state
  // and the SAME ctx the render above just consumed, immediately after it, so a
  // screen's overlay reads exactly the mirrors its own render left in place.
  // The string is returned separately rather than concatenated into `html`
  // BECAUSE THAT IS THE ENTIRE POINT: `html` goes inside
  // `.route-workbench__content` (`position:relative; z-index:1`, a stacking
  // context that caps every descendant below chrome), and this string does not
  // — see the contract block in core/screens.js and the mount at the
  // region-commit block below (its own `[data-overlay-host="route"]` host, in
  // the ROUTE region). A screen with no overlays leaves this ''.
  //
  // The Today fallback is honoured here EXACTLY as it is for `render` above: an
  // unregistered route draws Today's body, so it must also draw Today's
  // overlays, or a future overlay on the home screen would be silently dropped
  // on precisely the routes that fell back to it.
  const overlaysScreen = (screen && screen.render) ? screen : getScreen('today');
  const overlaysHtml = overlaysScreen && overlaysScreen.overlays
    ? (overlaysScreen.overlays(state, ctx) || '')
    : '';
  // Seam E2 — return the shared ctx alongside the rendered HTML so the
  // renderShell({...}) call site (this function's only caller) can derive its
  // shell-only props from THE SAME object instead of rebuilding a second,
  // independently-maintained ctx literal.
  return { html, overlaysHtml, ctx };
}

// w1d (2026-09-25 optimize-16, DESIGN-1.6 §1.2 Q3 / §2.1): the route
// WORKBENCH wrapper is removed. Content sits opaque on the window; glass is
// chrome only. The routed body is committed into `#sa-route` as-is — no
// `.route-workbench` plate and no `.route-workbench__content` stacking
// context (unit 1.6 hides any leftover markup; unit 3.2 deletes the CSS).

// Scroll-preservation helpers used by every action that keeps the user on the
// same route — switching platform tabs, refreshing data, closing the post
// drawer, picking a different artist. Without these, `render()` wipes
// `#app.innerHTML` and the page snaps to scrollY=0, throwing away the user's
// reading position mid-review.
//
// `_snapshotScroll()` captures the real page scroller (`.content`), window
// scroll, and every element tagged `data-scroll-preserve="<stable-id>"`. The
// shell uses `.content { overflow-y:auto }`, so reload renders that briefly
// replace the shell with the boot screen must restore `.content.scrollTop`,
// not only `window.scrollY`.
//
// `_applyScrollRestore()` waits two animation frames so the new DOM has been
// laid out (and any sub-renders triggered by the work callback have settled)
// before scrolling. The window scroll is clamped to the new max scroll
// height so a shorter post-render layout doesn't leave the page below the
// fold.
function _snapshotScroll() {
  const containers = {};
  try {
    for (const el of document.querySelectorAll('[data-scroll-preserve]')) {
      const id = el.dataset?.scrollPreserve;
      if (id) containers[id] = {
        top: el.scrollTop || 0,
        left: el.scrollLeft || 0,
      };
    }
  } catch (_) { /* DOM unavailable in tests */ }
  return {
    windowY: (typeof window !== 'undefined' && (window.scrollY ?? window.pageYOffset)) || 0,
    contentY: _contentScrollTop(),
    containers,
  };
}

function _applyScrollRestore(snap) {
  if (!snap || typeof window === 'undefined') return;
  const apply = () => {
    try {
      if (snap.windowY != null) {
        const root = document.documentElement;
        const maxY = Math.max(0, (root?.scrollHeight || 0) - (window.innerHeight || 0));
        window.scrollTo(0, Math.min(snap.windowY, maxY));
      }
      if (snap.contentY != null) {
        const content = document.querySelector('.content');
        if (content) {
          const maxY = Math.max(0, content.scrollHeight - content.clientHeight);
          content.scrollTop = Math.min(snap.contentY, maxY);
        }
      }
      for (const el of document.querySelectorAll('[data-scroll-preserve]')) {
        const id = el.dataset?.scrollPreserve;
        const saved = id ? snap.containers[id] : null;
        if (saved == null) continue;
        if (typeof saved === 'number') {
          el.scrollTop = saved;
        } else {
          el.scrollTop = saved.top || 0;
          el.scrollLeft = saved.left || 0;
        }
      }
    } catch (_) { /* DOM unavailable */ }
  };
  // Two rAFs: the first lets layout/paint settle from the synchronous
  // innerHTML replacement; the second catches any sub-render the work
  // callback may have queued via a resolved-immediately promise.
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => requestAnimationFrame(apply));
  } else {
    apply();
  }
}

function preserveScrollAround(work) {
  const snap = _snapshotScroll();
  let result;
  try {
    result = work();
  } catch (err) {
    _applyScrollRestore(snap);
    throw err;
  }
  if (result && typeof result.then === 'function') {
    return result.finally(() => _applyScrollRestore(snap));
  }
  _applyScrollRestore(snap);
  return result;
}

// Per-route scroll memory. Each route remembers where the user last was
// so navigating away and back lands on the same spot instead of snapping
// to the top. Same-route renders (which is ~99% of render() calls — every
// state mutation that doesn't change routes) restore the live scrollY
// captured a moment before the innerHTML swap.
//
// 3.2.1 (post-3.2.0 hotfix): the prior preserveScrollAround wrapper
// covered five hand-picked action handlers but render() is called from
// 118+ sites (calendar day select, every coalesced
// scrape progress tick, etc.). Centralizing scroll preservation inside
// render() itself fixes every case at once.
// _scrollByRoute and _lastRoute were moved to renderer/social/core/scroll-keeper.js
// (captureBeforeRender / commitRoute) so the route-keyed memory is unit-testable
// without running the full renderer process.

// The shell renders body content inside `<div class="content">` which has
// `overflow-y: auto` (see styles.css line 334). That element is the real
// scroll container — `window.scrollY` is always 0 because the body itself
// doesn't scroll. Read scroll from `.content` directly.
function _contentScrollTop() {
  if (typeof document === 'undefined') return 0;
  const el = document.querySelector('.content');
  return el ? el.scrollTop : 0;
}

function _restoreContentScrollTo(y) {
  if (typeof document === 'undefined') return;
  const apply = () => {
    try {
      const el = document.querySelector('.content');
      if (!el) return;
      const maxY = Math.max(0, el.scrollHeight - el.clientHeight);
      el.scrollTop = Math.min(y, maxY);
    } catch (_) { /* DOM unavailable */ }
  };
  apply();
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => requestAnimationFrame(apply));
  }
}

// D-43: _focusWithoutContentScroll, _windowScrollY, _requestScrollResetOnNextRender,
// and _resetScrollOnNextRender removed — all were dead code with no production
// callers that ever set them to a non-false/non-zero value.

// Transient notices present through the unified status rail (core/toast.js —
// the LF-1 "one notification tray"), NOT the old top-of-page reset-banner
// strip. state.notice stays the WRITE channel (207 handler call sites across
// the screens set { kind, text } on it), but render() drains it into a toast,
// so the reset-banner is reserved for persistent structural warnings
// (storage-health, corrupt-store files, the keychain banner) that must not
// auto-dismiss. Errors linger longer than the default toast so a failure
// isn't missed.
const NOTICE_ERROR_TOAST_MS = 9000;
function drainNoticeToToast() {
  const n = state.notice;
  if (!n || !n.text) { state.notice = null; return; }
  state.notice = null;
  const kind = n.kind === 'warn' ? 'warn' : (n.kind || 'info');
  showToast(kind, n.text, (kind === 'error' || kind === 'warn') ? { duration: NOTICE_ERROR_TOAST_MS } : {});
}

// Fetch + cache post cover thumbnails through the main-process media:cover
// proxy (TikTok/IG CDN images block direct hotlinking from the renderer). Only
// fetches URLs not already cached/pending, so it's safe to call every render.
// When a fetch resolves it re-renders so the <img> swaps from placeholder to
// the real cover.
// 154-6 A1 — THE COVER DEBOUNCE IS GONE, NOT GUARDED.
//
// What used to be here: a resolving cover armed an 80 ms debounce
// (`_coverRerenderTimer`) whose tick ran a FULL render(). W6-GATE-2 wrapped
// that tick in `travelDeferredTick` so its ~141 ms render could not land inside
// a liquid-indicator travel — a real fix for the jump-cut, but it left the
// render itself in place: 30 full app rebuilds and 13.6 s of main-thread work
// in 30 s of IDLE time on Content, all to swap in thumbnails.
//
// A resolving cover now repaints exactly the fragment that was waiting on it
// (cover-slots.js), so there is no timer-driven render left to defer. That
// satisfies W6-GATE-2's intent the way the step and creative-chip debounces
// did — by removing the timer rather than guarding it — and removes the idle
// work as well. The tests that pinned the guarded tick now pin its absence.
//
// DEEP-014: hard cap on the cover cache so a long browsing session (many
// artists × many posts/releases) can't grow state.mediaCache without bound.
// Artist switch already clears the cache wholesale; this cap guards the
// remaining case — staying on ONE artist but scrolling through enough
// distinct cover URLs (posts list "Load more", etc.) to accumulate entries.
// perf U3: 200 was smaller than ONE screen (Content shows ~235 covers), so
// every revisit evicted and re-requested what it had just drawn — 34–82
// media:cover round-trips per warm Audience/Content/Reports visit, measured.
// Entries are ~55-byte `sa-cover://` references, so the ceiling is generous.
const MEDIA_CACHE_CAP = 1500;
// perf U3 · SESSION COVER CACHE. Survives artist switches and evictions, keyed
// by source URL (an image reference, never a number). A terminal 'error' is
// remembered for COVER_ERROR_RETRY_MS so a failed proxy fetch is retried later
// rather than on every paint. Bounded by entry count and bytes (a data: URL
// fallback can be large).
const COVER_SESSION_MAX = 3000;
const COVER_SESSION_MAX_BYTES = 16_000_000;
const COVER_ERROR_RETRY_MS = 10 * 60 * 1000;
const _coverSession = new Map(); // url → { value, at }
let _coverSessionBytes = 0;
function _coverSessionGet(url) {
  const hit = _coverSession.get(url);
  if (!hit) return null;
  if (hit.value === 'error' && Date.now() - hit.at > COVER_ERROR_RETRY_MS) {
    _coverSession.delete(url);
    _coverSessionBytes -= url.length + 5;
    return null;
  }
  return hit.value;
}
function _coverSessionSet(url, value) {
  if (!url || !value || value === 'pending') return;
  const prev = _coverSession.get(url);
  if (prev) { _coverSessionBytes -= url.length + String(prev.value).length; _coverSession.delete(url); }
  _coverSession.set(url, { value, at: Date.now() });
  _coverSessionBytes += url.length + String(value).length;
  while (_coverSession.size > COVER_SESSION_MAX || _coverSessionBytes > COVER_SESSION_MAX_BYTES) {
    const [k, v] = _coverSession.entries().next().value;
    _coverSession.delete(k);
    _coverSessionBytes -= k.length + String(v.value).length;
  }
}
function _evictMediaCacheOverflow() {
  const keys = Object.keys(state.mediaCache);
  if (keys.length <= MEDIA_CACHE_CAP) return;
  // Insertion order on a plain object's string keys is FIFO — evict the
  // oldest entries first, but NEVER an entry still 'pending' (an in-flight
  // fetch must be allowed to land; evicting it would leak the promise's
  // .then/.catch into a key that's already gone, and the cover would never
  // show even though the fetch succeeded).
  let overflow = keys.length - MEDIA_CACHE_CAP;
  for (const key of keys) {
    if (overflow <= 0) break;
    if (state.mediaCache[key] === 'pending') continue;
    delete state.mediaCache[key];
    overflow -= 1;
  }
}
function ensureCovers(urls) {
  if (!window.api?.media?.cover) return;
  let started = false;
  for (const url of urls) {
    if (!url || typeof url !== 'string') continue;
    if (Object.prototype.hasOwnProperty.call(state.mediaCache, url)) continue;
    const remembered = _coverSessionGet(url);
    if (remembered) { state.mediaCache[url] = remembered; continue; }
    state.mediaCache[url] = 'pending';
    started = true;
    window.api.media.cover(url)
      // 154-6 A1: `coverUrl` is the `sa-cover://<sha1>` RESOURCE reference —
      // ~55 bytes of HTML that the image loader fetches lazily and decodes at
      // paint size. `dataUrl` remains the fallback for a cover main could not
      // downscale (and is what the export surfaces still ask for).
      .then((res) => {
        const resolved = (res && (res.coverUrl || res.dataUrl)) || null;
        state.mediaCache[url] = resolved || 'error';
        _coverSessionSet(url, resolved || 'error');
      })
      .catch(() => { state.mediaCache[url] = 'error'; _coverSessionSet(url, 'error'); })
      .finally(() => { patchCoverSlots(url); });
  }
  if (started) _evictMediaCacheOverflow();
  return started;
}

// Collect the cover URLs the CURRENT route needs so render() can warm them.
function _currentRouteCoverUrls() {
  const urls = [];
  // S4-U2: the Dashboard route's "Top releases"/"Top posts this week" cover-art
  // warming branch retired along with screens/dashboard/** — those widgets are
  // superseded-not-ported (no capability loss: Discography/Content still warm
  // their own release/post covers via the branches below); Today carries no
  // per-item cover art of its own to warm.
  // S6-C5: state.route is 'content' now (Library/Post are pills on the ONE
  // route, not their own route values) — state.posts is still the live
  // Library-pill field (content/library/handlers.js's load() populates it,
  // same as the former standalone Posts route did); the Post pill's live
  // field is state.contentPostDetailPage (state.postDetailPage is DORMANT —
  // see router/index.js's own preamble comment on that field).
  //
  // LATENT-SHADOW FIX (A145 investigation, NOT the A145 fix — see below).
  // These three `content` sources are not alternatives, but they were written
  // as an `if / else if / else if` chain, so the FIRST one that matched
  // suppressed the others. Today `state.posts` happens to be null on this
  // route (content/handlers.js populates `state.contentUniverse` only — the
  // legacy Library-pill VM is not repopulated here), so the chassis branch is
  // in fact reached and nothing is currently mis-warmed. That is luck, not
  // design: the moment anything repopulates `state.posts` on the content
  // route, every chassis cover silently stops being warmed. Unioned instead —
  // ensureCovers is idempotent per URL, so an overlap costs nothing.
  //
  // WHAT A145 ACTUALLY IS (measured live, seeded profile, 197 distinct covers
  // on the record): every one of the 197 IS handed to the media:cover proxy
  // and every one reaches a TERMINAL state — 167 resolve to a data: URL, 30
  // come back 'error', 0 are left 'pending', and the 200-entry MEDIA_CACHE_CAP
  // is never reached. So no cover is "never requested" and nothing is stuck in
  // flight. The 11 permanently-"loading" cards are a RENDERING defect in
  // screens/content/posts.js (`_card`, ~:413-417): it branches on "is the
  // cached value a data: URL?" and draws COVER_UNRESOLVED_REASON ("…is
  // loading… If this does not resolve, the proxy could not fetch it") for
  // everything else — collapsing the terminal 'error' state into the
  // non-terminal loading wording, so a fetch that already failed advertises
  // itself forever as in progress. Fixing that is screens/content/**'s to
  // make (parked; see the unit report).
  if (state.route === 'content' && state.posts && Array.isArray(state.posts.posts)) {
    for (const p of state.posts.posts) if (p.coverUrl) urls.push(p.coverUrl);
  }
  if (state.route === 'content' && state.contentPostDetailPage && state.contentPostDetailPage.coverUrl) {
    urls.push(state.contentPostDetailPage.coverUrl);
  }
  if (state.route === 'content' && state.contentUniverse && Array.isArray(state.contentUniverse.posts)) {
    // W5-FIX-1: the U-30/U-31/U-32/U-33 ported chassis (Posts/Table/Calendar
    // pills + their shared three-level rail) is a DIFFERENT universe from the
    // legacy Library pill's state.posts above — loadContentChassis() (content/
    // handlers.js) populates THIS instead, whenever contentSection is
    // 'library' (the chassis's own default, and this route's default body —
    // see screens/content/view.js's renderContentView, "U-30 THE SWAP"). Every
    // visible placement's cover lives on `post.cover` here (content-adapter.js's
    // _toPost — NOT `.coverUrl`, that naming is the legacy Library shape) and
    // needs the SAME media:cover warm as any other remote cover on this
    // screen, or the chassis's cover-drawing sites (posts.js's card + hero,
    // table.js's row, post-detail.js's shared rail level-3) stay permanently
    // unresolved and the CSP blocks their raw CDN <img src> outright — this
    // was shipping with every cover broken on real data (W5 finding 1).
    for (const p of state.contentUniverse.posts) if (p.cover) urls.push(p.cover);
  } else if (state.route === 'data' && state.dataSection === 'collect' && state.scrapers && Array.isArray(state.scrapers.groups)) {
    // S1-U4: Collect is now a Data screen section (was its own 'scrapers'
    // route) — warm each account's profile avatar through the same
    // media:cover proxy, gated on the section actually being active.
    for (const g of state.scrapers.groups) {
      for (const r of (g.rows || [])) if (r.avatarUrl) urls.push(r.avatarUrl);
    }
  } else if (state.route === 'music' && state.discography && Array.isArray(state.discography.releases)) {
    // S5-M4: Discography's own cover-warming is now Music's Catalog pill.
    // Warm remote release cover art through the media:cover proxy. data: URLs
    // (manual uploads) render inline and must NOT be sent to the http proxy.
    // Group rows nest their member releases — warm those covers too so an
    // expanded album shows real art, not initials tiles.
    //
    // OSB1-FIX (2026-08-18): the `state.musicSection === 'catalog'` gate that
    // used to sit in this condition is REMOVED. It dated from when the pre-port
    // Discography page was the only Music surface drawing covers; the ported
    // catalog RAIL (screens/music/rail.js) draws the same release art in EVERY
    // section, and FR-P6 makes 'release' the section every entry lands on — so
    // the gate meant the rail's covers were never warmed on entry and every row
    // drew a "no art" placeholder over art that exists. screens/music/
    // handlers.js had worked around it with a declared verbatim copy of
    // ensureCovers (its own `_warmRailCovers`, with a second 80ms repaint
    // timer); that copy is deleted and this branch is the one owner again —
    // one cache protocol, one debounce, one eviction pass.
    for (const r of state.discography.releases) {
      if (r.artworkUrl && !r.artworkUrl.startsWith('data:')) urls.push(r.artworkUrl);
      for (const m of (Array.isArray(r.members) ? r.members : [])) {
        if (m.artworkUrl && !m.artworkUrl.startsWith('data:')) urls.push(m.artworkUrl);
      }
    }
  }
  // OSB1-FIX: the open release's own cover, UNIONED rather than chained. It was
  // an `else if` on `musicSection === 'release'`, which the un-gated catalog
  // branch above would now always shadow — the exact latent-shadow shape the
  // A145 note above this function describes for the three `content` sources.
  // ensureCovers is idempotent per URL, so the overlap with the catalog list
  // costs nothing, and a release whose detail VM carries art the catalog VM
  // does not still gets warmed.
  if (state.route === 'music' && state.releaseDetailPage && state.releaseDetailPage.artworkUrl
      && !state.releaseDetailPage.artworkUrl.startsWith('data:')) {
    urls.push(state.releaseDetailPage.artworkUrl);
  }
  if (state.route === 'explore' && state.explore && state.explore.families) {
    // F-3: the Explore growth family's rows (screens/explore/families/
    // growth.js) carry the read model's own `artworkUrl` per release
    // (discography-read-model.js's toPublic) — warm it through the SAME
    // media:cover proxy the Music catalog rail uses, or the release-growth
    // rows would either never resolve a cover (an http(s) URL the renderer
    // can never fetch directly under this app's CSP) or render nothing at
    // all. data: URLs (manual uploads) render inline and are never sent to
    // the http proxy. Only `families.growth` carries per-release artwork
    // today — the other four investigation families (outliers/crossplat/
    // timing/geo) draw dots/bars/matchups with no release-art plate of their
    // own, so there is nothing else to warm here yet.
    const growth = state.explore.families.growth;
    if (growth && growth.byWindow) {
      for (const win of Object.keys(growth.byWindow)) {
        const releases = growth.byWindow[win];
        if (!Array.isArray(releases)) continue;
        for (const r of releases) {
          if (r && r.artworkUrl && !r.artworkUrl.startsWith('data:')) urls.push(r.artworkUrl);
        }
      }
    }
  }
  if (state.route === 'explore' && state.explore && state.explore.audience
      && state.explore.audience.readings && Array.isArray(state.explore.audience.readings.posts)) {
    // Audience's "Growing?" jump cards (screens/explore/audience/growing.js)
    // show the posts inside an unusual-jump window via the same audience
    // readings the adapter already carries (`readings.posts[].cover`) — the
    // same remote CDN cover every other post surface warms through the
    // media:cover proxy (Content grid's sa-cover scheme). Without this the
    // jump cards' post tiles never resolve a real cover even when one is on
    // record, and sit on the fallback tile forever instead of just until the
    // proxy answers.
    for (const p of state.explore.audience.readings.posts) {
      if (p && p.cover && !p.cover.startsWith('data:')) urls.push(p.cover);
    }
  }
  // E-9 (recorded gap): the Compare picker (screens/explore/compare/**) reads
  // release art through `universe.releases[].artworkUrl` (compareReleaseRows,
  // derive.js) and post covers through `universe.posts[].cover`
  // (comparePickerRows) — both remote http(s) URLs that must cross the SAME
  // media:cover proxy the growth family branch above already uses, or the
  // picker rows stay permanently on typed placeholders even when the read
  // model has real art. This was previously unwarmed.
  if (state.route === 'explore' && state.exploreCompare) {
    const postU = state.exploreCompare.postUniverse;
    if (postU && Array.isArray(postU.posts)) {
      for (const p of postU.posts) {
        if (p && p.cover && !p.cover.startsWith('data:')) urls.push(p.cover);
      }
    }
    const releaseU = state.exploreCompare.releaseUniverse;
    if (releaseU && Array.isArray(releaseU.releases)) {
      for (const r of releaseU.releases) {
        if (r && r.artworkUrl && !r.artworkUrl.startsWith('data:')) urls.push(r.artworkUrl);
      }
    }
  }
  return urls;
}

// True once the first real (non-boot) screen has painted. Module-level on
// purpose: never persisted, resets every app start, so the boot screen always
// shows exactly once per launch and never again (see rerenderWithLoad).
let _booted = false;

// A top-nav activation pre-writes its first liquid frame on the currently
// mounted chrome. Let that frame cross one real presentation boundary before a
// route replaces #app. The epoch keeps a rapid reversal direct: only the final
// tab action is allowed to commit after the fence.
let _chromeRouteActionEpoch = 0;

// select-artist's focus hand-back (cleanup E). Scoped to #chrome like
// chrome-actions.js's byId — the Today board duplicates #wsbtn/#wsmenu.
function _wsMenuHasFocus() {
  try {
    const el = typeof document !== 'undefined' ? document.activeElement : null;
    return !!(el && el.closest && el.closest('#chrome #wsmenu'));
  } catch (_) { return false; }
}
function _focusWsButton() {
  try {
    const btn = document.querySelector('#chrome #wsbtn');
    if (btn) btn.focus();
  } catch (_) { /* not focusable in this env */ }
}

function beginChromeRouteAction() {
  _chromeRouteActionEpoch += 1;
  return _chromeRouteActionEpoch;
}

function isCurrentChromeRouteAction(epoch) {
  return epoch === _chromeRouteActionEpoch;
}

function isChromeRouteAction(target) {
  try { return !!(target && typeof target.closest === 'function' && target.closest('#tabs')); } catch (_) { return false; }
}

function nextPresentationFrame() {
  if (typeof requestAnimationFrame !== 'function') return Promise.resolve();
  return new Promise((resolve) => requestAnimationFrame(resolve));
}

async function awaitChromeLiquidPresentation() {
  // The first rAF is the outgoing indicator's visible frame. Continuing a
  // route in that callback would still replace it before paint, so commit only
  // in the second rAF. This fence is licensed only by the indicator's explicit
  // primary-nav pre-presentation signal; Instant/reduced/deep-link paths stay
  // synchronous.
  await nextPresentationFrame();
  await nextPresentationFrame();
}

// ── Typing guard (TYPE-01) ───────────────────────────────────────────────────
// render() swaps #app.innerHTML wholesale, so ANY background-initiated repaint
// (activity poll, scrape elapsed tick, capture/team push) silently wipes a
// half-typed value + focus out of every uncontrolled <input>. This bit the
// owner live: pasted OAuth app credentials vanished before "Save" because a
// background comments-scrape tick repainted the Settings screen. The old
// state.fbManual special-case guarded ONE form; this guards the class.
// Mechanism: renders are DEFERRED while (a) focus sits in a text-entry field
// inside #app and (b) no user action dispatched within the last 800 ms (so
// user-initiated renders — clicks, Enter-driven handlers — always paint).
// A deferred render flushes on focusout or the next dispatch-driven render.
let _lastDispatchAt = 0;
// The About card controller (installAboutCard, boot). Null until boot.
let _aboutCard = null;
let _renderDeferredWhileTyping = false;

// W3 LIVE-QA (palette focus restore). `_paletteWasOpen` is the open/close EDGE
// detector render() uses; `_paletteOpenerSelector` is the selector string
// captured on the open edge and re-queried on the close edge.
// `PALETTE_OPENER_FALLBACK` is the search capsule — the control that means
// "the palette lives here" — used only when the recorded opener is gone or was
// never recordable.
let _paletteWasOpen = false;
let _paletteOpenerSelector = null;
const PALETTE_OPENER_FALLBACK = '#searchbtn';

/**
 * The palette's OPEN edge. Called once per render() with the live open flag;
 * returns true on the render that CLOSES the palette so the caller can hand
 * focus back after the DOM has been rebuilt.
 *
 * Exported (underscore-prefixed, the `_resolveRehomeForRestore` posture) so a
 * suite drives the REAL edge detector rather than a second copy of it.
 */
export function _paletteFocusEdge(paletteOpen) {
  const opening = paletteOpen && !_paletteWasOpen;
  const closing = !paletteOpen && _paletteWasOpen;
  if (opening) {
    try {
      _paletteOpenerSelector = openerSelectorFor(document.activeElement);
    } catch (_) { _paletteOpenerSelector = null; }
  }
  _paletteWasOpen = paletteOpen;
  return closing;
}

/**
 * The palette's CLOSE edge. Re-QUERIES the recorded opener (never a stored
 * node — an open palette re-renders on every keystroke, so any node captured
 * at open time is long detached) and falls back to the search capsule, which
 * is the control that means "the palette lives here". Returns false only when
 * neither the opener nor the capsule is in the document, which is honest: there
 * is nothing left to focus.
 *
 * The selector is deliberately NOT cleared here — render()'s applyRestore runs
 * once synchronously and twice more across rAFs, and all three passes must land
 * on the same opener (the same reason A292 re-asserts the palette's own focus).
 * The next open edge overwrites it.
 */
export function _restorePaletteOpener() {
  if (typeof document === 'undefined') return false;
  if (restoreOpener(_paletteOpenerSelector, document)) return true;
  return restoreOpener(PALETTE_OPENER_FALLBACK, document);
}

function _isTypingContext() {
  const el = document.activeElement;
  if (!el || el.tagName === 'SELECT') return false;
  const isText = el.tagName === 'TEXTAREA'
    || (el.tagName === 'INPUT'
      && !['checkbox', 'radio', 'button', 'submit', 'range', 'file', 'color'].includes(el.type));
  if (!isText) return false;
  const app = document.getElementById('app');
  return !!(app && app.contains(el));
}

// Open-dropdown guard (D-41 follow-up, same philosophy as the typing guard):
// render() fires sa:dd:close-all before every innerHTML swap, so ANY
// background repaint (scrape elapsed tick, async thumbnail/data arrival)
// used to snap an open menu shut ~1x/sec while a scrape ran. Background
// renders now DEFER while a custom dropdown is open; user-initiated renders
// (recent dispatch) still paint — and still close the menu, which is the
// expected click-elsewhere behavior. The deferred render flushes on
// sa:dd:closed (dropdown.js) or the next dispatch-driven render.
function _isDropdownOpenContext() {
  try {
    return !!document.querySelector('.sa-dd-wrap.sa-dd-open');
  } catch (_) { return false; }
}

function _shouldDeferForInteraction() {
  return _booted
    && !state.loading
    && (_isTypingContext() || _isDropdownOpenContext())
    && (Date.now() - _lastDispatchAt > 800);
}

function _flushDeferredRender() {
  if (!_renderDeferredWhileTyping) return;
  // Still typing or still holding a menu open — keep holding.
  if (_isTypingContext() || _isDropdownOpenContext()) return;
  _renderDeferredWhileTyping = false;
  render();
}

/* ═══════════════════════════════════════════════════════════════════════════
   U5.9 — THE TRANSIENT SURFACE FAMILY (audit F-42 / F-43)

   Three surfaces — the Activity panel, the ⌘K palette and the `?` keyboard
   sheet — are now one material (`lg lg--overlay lg--sheet`) and one behaviour.
   Their MARKUP lives in their own modules; what has to live HERE is everything
   that is a property of the render loop rather than of a surface:

     1 · THE SINGLE-OPEN FAMILY. Palette ⇄ sheet were already exclusive
         (components/command-palette.js:72/:80). Activity was not: nothing
         closed it when ⌘K opened the palette, so both could stand at once —
         about 0.53 of a 1440×900 viewport in live glass, which is what put the
         area budget over. Director ruling 2026-08-22 widens the family, and it
         is enforced ONCE, here, as an invariant over the state rather than
         three times over the openers: `toggle-activity` (below), the
         registered `palette-open` action, the ⌘K keyboard floor and
         layout/chrome-actions.js's search button are four call sites, and a
         rule written at each of them is a rule that is one new opener away
         from being wrong. Whichever surface OPENED on this tick wins; the rest
         of the family closes.

     2 · MATERIALIZATION, BOTH DIRECTIONS. `#app.innerHTML` is replaced
         wholesale on every render, so these surfaces are created and destroyed
         rather than shown and hidden — which is why the arrival needs a scan
         (a fresh `.lg` with no mounted layers is a transparent box) and why
         the dismissal has nowhere to run unless this loop gives it one.

     3 · THE DISMISSAL CLASSIFICATION, STATED ONCE (director ruling
         2026-08-22). A close is INSTANT — materialize.js's single-application
         path, the one U5.7 built for a dismissal whose anchor has moved — if
         and only if the next paint is NOT the same screen behind the same
         surface:
           · SUPERSESSION — another member of the family opened on this tick,
             so this surface is being replaced, not dismissed; or
           · NAVIGATION — the route changed on this tick (a palette result that
             goes somewhere). Navigation must never wait on a travel.
         Everything else — Escape, an outside click on the scrim, the ✕, the
         toggle pill, a re-click on the opener — is a PLAIN close: the user is
         watching that surface leave, so the repaint WAITS for the reverse
         travel and re-enters render() from its onDone. That wait is bounded by
         --dur-overlay-close and by the fact that a synchronous settle (reduced
         motion, no rAF) never defers at all.

     4 · THE FOCUS LIFECYCLE (U5.7's contract, consumed — core/
         overlay-modality.js and components/dialog-focus.js are untouched):
         focus ENTRY fires at the arrival's travel start, opener RESTORE at the
         dismissal's travel start. The modality engine still does its own
         restore when the node finally leaves the DOM; both resolve the same
         re-queried selector, so the pair is idempotent.
   ═══════════════════════════════════════════════════════════════════════════ */

const _q = (sel) => {
  if (typeof document === 'undefined' || typeof document.querySelector !== 'function') return null;
  try { return document.querySelector(sel); } catch (_) { return null; }
};

const TRANSIENT_SURFACES = [
  {
    key: 'activity',
    isOpen: () => !!(state.activity && state.activity.open),
    close: () => { if (state.activity) state.activity.open = false; },
    // The panel and the sheet share `.pal-dialog`-style ambiguity nowhere: one
    // class, one node.
    node: () => _q('.activity-panel'),
    // Source-anchored from the topbar pill that summons it.
    source: () => _q('[data-action="toggle-activity"]'),
    openerFallback: '[data-action="toggle-activity"]',
    // The heading carries tabindex="-1" precisely so it can take programmatic
    // focus without becoming a tab stop (Wave 3).
    focusIn: () => _q('.activity-panel .activity-head-title'),
  },
  {
    key: 'palette',
    isOpen: () => !!(state.palette && state.palette.open),
    close: () => { state.palette = null; },
    node: () => {
      const el = _q('.pal-dialog');
      return el && el.classList && !el.classList.contains('sheet-dialog') ? el : null;
    },
    // The topbar search capsule — the control that means "the palette lives
    // here", and the same node PALETTE_OPENER_FALLBACK names for focus.
    source: () => _q('#searchcap') || _q('#searchbtn'),
    openerFallback: PALETTE_OPENER_FALLBACK,
    focusIn: () => (typeof document !== 'undefined' ? document.getElementById(PALETTE_INPUT_ID) : null),
    // DESIGN-1.6 §3.2 (w1ai-b 2026-09-25): the palette closes on the family's
    // 150ms opacity-led fade (materialize.js's --dur-overlay-close default),
    // not the old ~100ms --dur-pal-close bar, so no per-surface override.
  },
  {
    key: 'sheet',
    isOpen: () => !!state.shortcutSheetOpen,
    close: () => { state.shortcutSheetOpen = false; },
    node: () => _q('.sheet-dialog'),
    // The sheet has no opener of its own: `?` is a keystroke. When it arrives
    // FROM an open palette (Wave 3 routes it that way) it materializes out of
    // the palette's own box, captured below on the same tick, while that node
    // is still in the outgoing DOM. Otherwise it has no source at all and
    // materialize.js's honest degradation applies — the surface's own centre.
    source: () => null,
    openerFallback: PALETTE_OPENER_FALLBACK,
    focusIn: () => _q('#sheet-title'),
  },
];

let _transientPrev = { activity: false, palette: false, sheet: false };
let _transientExitRunning = false;
let _transientOpener = { activity: null, palette: null, sheet: null };
let _transientOpenedThisFrame = [];
let _sheetSourceRect = null;
// The route the last COMPLETED paint put on screen. Read-only here; it is what
// makes the navigation half of the dismissal classification decidable before
// captureBeforeRender() (which has side effects) has run.
let _lastPaintedRoute = null;

const _rectOf = (el) => (el && typeof el.getBoundingClientRect === 'function' ? el.getBoundingClientRect() : null);

/** Enforce the single-open family. Returns the keys closed by SUPERSESSION. */
function _transientReconcile() {
  const superseded = new Set();
  const opened = TRANSIENT_SURFACES.filter((s) => s.isOpen() && !_transientPrev[s.key]);
  if (!opened.length) return superseded;
  // Whoever opened last on this tick wins; in practice exactly one does.
  const winner = opened[opened.length - 1];
  for (const s of TRANSIENT_SURFACES) {
    if (s.key === winner.key) continue;
    if (!s.isOpen()) continue;
    s.close();
    superseded.add(s.key);
  }
  return superseded;
}

/**
 * Restore the opener for a dismissing surface — at travel START.
 *
 * B-5 ROUND 2 · THE SECOND STEAL SITE. This runs from _transientAfterRender(),
 * which app.js:1727 calls AFTER applyRestore() — so it is strictly the last
 * word on focus in the pass, and a dismissal triggered by a SUPERSESSION was
 * undoing the incoming surface's focus entry from behind. `?` over an open
 * palette is the live case: the palette is dismissed *because* the sheet
 * opened, and restoring the palette's opener there sends focus to the topbar
 * search capsule instead of leaving it on `#sheet-title`.
 *
 * The gate is the same predicate as the applyRestore-side gate (:1711): while
 * the sheet is open, no other transient's dismissal may move focus. An opener
 * restore that would collide with the open sheet is skipped entirely rather
 * than reordered — reordering would only move the race, and dialog-focus.js /
 * overlay-modality.js stay untouched, which is the constraint this whole
 * mechanism lives under.
 */
function _transientRestoreOpener(s) {
  if (state.shortcutSheetOpen && s.key !== 'sheet') return;
  if (s.key === 'palette') { _restorePaletteOpener(); return; }
  if (restoreOpener(_transientOpener[s.key], typeof document !== 'undefined' ? document : null)) return;
  restoreOpener(s.openerFallback, typeof document !== 'undefined' ? document : null);
}

/* ── U-LC1 (re-film, BLOCKING-3) · THE PALETTE'S CLOSE IS NOT A FULL RENDER ──
 *
 * THE DEFECT. Every dismissal was followed by a 100–175ms main-thread block
 * with zero rAF frames (filmed: Escape 173ms, click-off 155ms), and the dialog
 * node lingered on screen until t≈218–228ms. Typing had NO longtasks at all,
 * which localises it precisely: the close path re-entered the whole-app
 * `render()` from the exit travel's `onDone`, and that render — shell, body,
 * every screen VM — is what blocked. The palette had already finished
 * animating; the user was watching a frozen frame of a surface that was
 * logically gone.
 *
 * THE FIX, and the coupling it must not break. Two things genuinely have to
 * happen on THIS tick, and neither of them is the shell repaint:
 *   1 · the palette's nodes leave the DOM (it is closed; it must stop being on
 *       screen), and
 *   2 · core/overlay-modality.js observes that close edge, so the focus trap is
 *       removed and the opener restore resolves. Its MutationObserver watches
 *       `#app` and the palette lives outside it, so the synchronous
 *       `__syncOverlayModality()` call render() makes is the ONLY thing that
 *       delivers this edge — which is exactly the load-bearing coupling the
 *       security audit documented. It is preserved verbatim here, just moved
 *       ahead of the repaint instead of behind it.
 * The shell repaint is then deferred to idle: nothing behind the palette
 * changed while it was open, so a frame or two later is invisible — and if the
 * close DID change the route, that path never reaches here (a navigation is
 * classified INSTANT and repaints through its own loader).
 */
function _paletteTeardown() {
  try { mountPaletteSurface(''); } catch (_) { /* the close must not depend on the mount */ }
  try { __syncOverlayModality(); } catch (_) { /* focus is an enhancement */ }
  _deferFullRender();
}

/** The shell repaint, off the dismissal's critical path. */
function _deferFullRender() {
  const run = () => { try { render(); } catch (_) { /* a deferred paint must not throw into idle */ } };
  if (typeof requestIdleCallback === 'function') { requestIdleCallback(run, { timeout: 150 }); return; }
  if (typeof requestAnimationFrame === 'function') { requestAnimationFrame(() => setTimeout(run, 0)); return; }
  setTimeout(run, 0);
}

/**
 * Run one surface's dismissal. Returns true only when an ANIMATED travel is
 * still running afterwards — i.e. when this frame's repaint must wait for it.
 * A synchronous settle (instant, reduced motion, no rAF, no node) returns
 * false and the paint proceeds normally in the same pass.
 */
function _transientDismiss(s, instant) {
  const node = s.node();
  if (!node) { _transientRestoreOpener(s); return false; }
  const src = s.source();
  const rect = _rectOf(src) || (s.key === 'sheet' ? _sheetSourceRect : null);
  let sync = true;
  let handle = null;
  try {
    handle = materializeOut(node, rect, {
      damping: DAMPING.CRITICAL,
      trigger: src || null,
      // U-LC1 RESCUE (send-back 10) · APPLE-MOTION-SPEC §1.4/§4.2: the
      // palette's exit is specced at ~100ms ("the empty pill dismisses fast";
      // "exits are always faster than entrances"), and it was consuming the
      // family-wide --dur-overlay-close (180ms Lively) like everything else —
      // measured 150ms on Escape, 156ms on click-off. A palette-only token
      // brings just this surface to the bar; Activity and the `?` sheet keep
      // --dur-overlay-close untouched, which is why this is a per-surface
      // property rather than a change to the shared default.
      durVar: s.closeDurVar || undefined,
      instant,
      onStart: () => { _transientRestoreOpener(s); },
      onDone: () => {
        // A settle that happens INSIDE the call above is not a deferral —
        // there is nothing to resume, and re-entering render() from it would
        // paint twice for one frame.
        if (sync) return;
        _transientExitRunning = false;
        if (s.key === 'palette') { _paletteTeardown(); return; }
        render();
      },
    });
  } catch (_) {
    // Motion is a decoration; the dismissal is not.
    _transientRestoreOpener(s);
    return false;
  }
  sync = false;
  return !!(handle && handle.running);
}

/**
 * The pre-swap half: reconcile the family, then run any dismissals.
 * Returns true when an animated dismissal owns this frame and the caller must
 * NOT repaint yet.
 */
function _transientBeforeRender() {
  if (typeof document === 'undefined') return false;
  // A travel already owns the screen: skip this repaint entirely rather than
  // destroying the node mid-flight. Bounded by --dur-overlay-close, and the
  // onDone re-render paints whatever changed in the meantime.
  if (_transientExitRunning) return true;

  const superseded = _transientReconcile();
  const navigating = _lastPaintedRoute !== null && state.route !== _lastPaintedRoute;
  const opened = [];
  let deferred = false;

  for (const s of TRANSIENT_SURFACES) {
    const isOpen = s.isOpen();
    const was = _transientPrev[s.key];
    if (isOpen && !was) {
      opened.push(s);
      // The opener, captured as a SELECTOR while it is still the active
      // element and still in the outgoing DOM (the F-38 identity contract).
      try { _transientOpener[s.key] = openerSelectorFor(document.activeElement); }
      catch (_) { _transientOpener[s.key] = null; }
      if (s.key === 'sheet') {
        // `?` from an open palette: the palette's box IS the sheet's source.
        const pal = _transientPrev.palette ? TRANSIENT_SURFACES[1].node() : null;
        _sheetSourceRect = _rectOf(pal);
      }
    }
    if (was && !isOpen) {
      // At most ONE animated dismissal per frame: a second surface leaving on
      // the same tick is by definition being superseded or navigated away
      // from, and two travels racing one repaint has no coherent end state.
      const instant = superseded.has(s.key) || navigating || deferred;
      if (_transientDismiss(s, instant)) deferred = true;
      else if (s.key === 'palette') {
        // U-LC1 (re-film): an INSTANT palette dismissal — a commit that
        // navigates, or a supersession — has no travel to wait for, so the
        // surface leaves NOW rather than surviving until this render's own
        // mount call at the far side of the (route-loading) work. The animated
        // path never reaches this line: it returned true above and unmounts
        // from its own onDone.
        try { mountPaletteSurface(''); } catch (_) { /* the dismissal is not the mount's */ }
      }
    }
  }

  _transientPrev = {
    activity: TRANSIENT_SURFACES[0].isOpen(),
    palette: TRANSIENT_SURFACES[1].isOpen(),
    sheet: TRANSIENT_SURFACES[2].isOpen(),
  };
  _transientOpenedThisFrame = opened;

  if (deferred) {
    // A DEFERRED FRAME MUST NOT SWALLOW AN OPEN EDGE. The post-swap half never
    // runs on this pass, so a surface that opened here would be painted by the
    // resumed render with no material mounted (a `.lg` declares a transparent
    // background) and no arrival travel. Today that state is unreachable — any
    // open on the same tick makes every other close a SUPERSESSION, which is
    // instant and never defers — but "unreachable" is a property of the
    // classification above, and this is what keeps a change to it from turning
    // into an invisible dialog rather than a failed assertion.
    for (const s of opened) _transientPrev[s.key] = false;
    _transientOpenedThisFrame = [];
    _transientExitRunning = true;
    return true;
  }
  return false;
}

/**
 * The post-swap half: mount the material on the freshly-built nodes, then
 * start the arrival travel for anything that opened on this tick.
 *
 * The scan is NOT optional and NOT deferrable: `.lg` declares a transparent
 * background, so a re-rendered surface whose layers have not been mounted yet
 * is a see-through box. It runs synchronously for every render in which any
 * member of the family is on screen (an open palette re-renders on every
 * keystroke), and glassScan() skips anything already mounted.
 */
function _transientAfterRender() {
  if (typeof document === 'undefined') return;
  const anyOpen = TRANSIENT_SURFACES.some((s) => s.isOpen());
  if (!anyOpen) { _transientOpenedThisFrame = []; return; }
  try { glassScan(); } catch (_) { /* the surface must render without material */ }
  // The box is final by now, so the displacement map is generated against the
  // geometry the eye will actually see (glassSettle short-circuits on an
  // unchanged key — components/popover.js:269 makes the same call for the same
  // reason).
  try { glassSettle(); } catch (_) { /* ditto */ }

  const opened = _transientOpenedThisFrame;
  _transientOpenedThisFrame = [];
  for (const s of opened) {
    const node = s.node();
    if (!node) continue;
    const src = s.source();
    const rect = _rectOf(src) || (s.key === 'sheet' ? _sheetSourceRect : null);
    try {
      // U-LC1 (Liquid Command) · director ruling — the palette's OPEN travel
      // (and ONLY its open travel; its own close and both directions of the
      // other two family members stay CRITICAL, asserted explicitly by
      // tests/u59-transient-family.test.js U5.9-12) rides SETTLE: one
      // restrained ~2.3% overshoot matching APPLE-MOTION-SPEC.md §1.1's
      // measured pill oscillation. Everything else in this family keeps the
      // §8.8 "menus stay critically damped" default.
      materializeIn(node, rect, {
        damping: s.key === 'palette' ? DAMPING.SETTLE : DAMPING.CRITICAL,
        // §3.2 "Open on smooth (palette) or sheet (sheets)": the activity
        // panel and the ? sheet ride the sheet spring (w1ai-b 2026-09-25).
        spring: s.key === 'palette' ? 'smooth' : 'sheet',
        trigger: src || null,
        // FOCUS ENTRY AT TRAVEL START (U5.7's contract). Idempotent with
        // core/overlay-modality.js's own entry, which lands on the same node.
        onStart: () => {
          const target = s.focusIn();
          if (target && typeof target.focus === 'function') {
            try { target.focus({ preventScroll: true }); } catch (_) { /* not focusable here */ }
          }
        },
      });
    } catch (_) {
      // The surface must be readable even if it cannot travel.
      node.style.removeProperty('transform');
      node.style.removeProperty('opacity');
    }
  }
}

// ── THE THREE HOSTS (154-4 / 154-6 B1) ──────────────────────────────────────
//
// `#app` used to be the ONE commit point, and everything that could be on
// screen was concatenated into it. It is now a stable skeleton written exactly
// once per boot:
//
//   <div id="app">
//     <div id="sa-chrome">          ← the shell (topbar/nav/subbar/banners),
//       …renderShell(…)…               which carries `#sa-route` as its body
//         <div id="sa-route">…</div>    slot (region 'route' lives INSIDE
//     </div>                            region 'chrome' in the DOM, and that
//     <div id="sa-overlays">          is deliberate — see below)
//       <div data-overlay-host="artist">…
//       … eight hosts, in the EXACT order the old concatenation used …
//     </div>
//   </div>
//
// WHY `#sa-route` IS THE `.view-wrap` ITSELF and not a new wrapper around it.
// The view-wrap was already documented as the one stable element the body
// always renders inside ("so the #app innerHTML structure is identical between
// renders"). Giving it the id introduces NO new node, so no `>`-child
// selector, no flex/grid chain and no `:has()` rule in the stylesheet can
// notice the split. The two genuinely new elements — `#sa-chrome` and
// `#sa-overlays` — are declared `display: contents` (00-base.css), so they
// generate no boxes at all and the layout tree is byte-identical to what it
// was: `.app.app--topbar` still resolves its `height: 100%` against `#app`,
// and every fixed-position overlay still positions against the viewport.
//
// WHY THE OVERLAYS STAY INSIDE `#app`. Three surfaces already mount OUTSIDE it
// for this same reason (post drawer, command palette, status rail), so moving
// the rest out was the obvious symmetry — and it is wrong here. The route
// overlay layer's contract is that it is mounted "at `#app` ROOT, as a sibling
// of the shell" (s9 final-QA P1-1/P1-2, and two stylesheets say so in prose),
// and `core/islands.js`'s implicit focus island is harvested from a root that
// must still contain them. Per-overlay hosts inside a `display: contents`
// wrapper keep both of those true while giving each overlay its own commit.
//
// WHY ONE HOST PER OVERLAY. `modalin`/`ovfade` are ENTRANCE keyframes: they
// play whenever their element is parsed. Under the single commit point, six
// of them replayed on every unrelated swap. A host whose markup is '' while
// its surface is closed, and whose markup is written exactly once when it
// opens, plays its entrance exactly once per open — mount-on-open, unmount-on-
// close, with no lifecycle code, because the string diff IS the lifecycle.
const OVERLAY_HOSTS = Object.freeze([
  'artist',
  'activity',
  'import',
  'whatsnew',
  'route',
  'compare-expanded',
  'compare-tray',
  'shortcut',
]);

const REGION_HOSTS_HTML = `<div id="sa-chrome"></div><div id="sa-overlays">${
  OVERLAY_HOSTS.map((k) => `<div data-overlay-host="${k}"></div>`).join('')
}</div>`;

let _hostsMounted = false;

// perf U3: the chrome template each live `#sa-chrome` host last committed
// (core/render-regions.js planChromePatch).
const _chromeTplByHost = new WeakMap();

// perf U3 · the DOM half of the chrome navigation patch. The planner is pure
// (core/render-regions.js planChromePatch); these resolve each slot to exactly
// one live node and write the destination template's value into it.
function _chromeHeader(host) {
  return host ? host.querySelector('header#chrome') : null;
}

function _midBounds(header) {
  const tabs = header.querySelector('#tabs');
  const foot = header.querySelector('nav.sb-foot');
  return tabs && foot && tabs.parentNode === foot.parentNode ? { tabs, foot } : null;
}

function _islandTarget(host, id) {
  const hits = host.querySelectorAll(`[data-island-id="${CSS.escape(id)}"]`);
  const outside = Array.from(hits).filter((el) => !el.closest('#sa-route'));
  return outside.length === 1 ? outside[0] : null;
}

function _slotButton(header, op) {
  const sel = op.kind === 'hist'
    ? `button[data-action="${CSS.escape(op.id)}"]`
    : `button[data-nav-id="${CSS.escape(op.id)}"]`;
  const hits = header.querySelectorAll(sel);
  return hits.length === 1 ? hits[0] : null;
}

/** Every slot a plan writes must resolve to exactly one live node. */
function canApplyChromePatch(host, plan) {
  try {
    const header = _chromeHeader(host);
    if (!header || !plan) return false;
    for (const op of plan.ops) {
      if ((op.kind === 'row' || op.kind === 'hist') && !_slotButton(header, op)) return false;
      if (op.kind === 'title' && header.querySelectorAll('[data-nav-title]').length !== 1) return false;
      if (op.kind === 'island' && !_islandTarget(host, op.id)) return false;
      if (op.kind === 'mid' && !_midBounds(header)) return false;
      if (op.kind === 'width' && host.querySelectorAll('main#main-content').length !== 1) return false;
      if (op.kind === 'body' && header.querySelectorAll('#sidebar > .sb-body').length !== 1) return false;
      if (op.kind === 'outer' && header.querySelectorAll(`#${CSS.escape(op.id)}`).length !== 1) return false;
    }
    return true;
  } catch (_) { return false; }
}

// Attribute-exact copy of `src`'s attributes onto `el`, in src's order (so the
// serialized markup equals a fresh parse, not just the attribute set).
function _syncAttributes(el, src) {
  const want = Array.from(src.attributes);
  const have = Array.from(el.attributes);
  const sameOrder = want.length === have.length && want.every((a, i) => have[i].name === a.name);
  if (sameOrder) {
    for (const a of want) if (el.getAttribute(a.name) !== a.value) el.setAttribute(a.name, a.value);
    return;
  }
  for (const a of have) el.removeAttribute(a.name);
  for (const a of want) el.setAttribute(a.name, a.value);
}

function _applyChromePatch(host, plan) {
  const header = _chromeHeader(host);
  if (!header || !plan || !plan.ops.length) return false;
  const tpl = document.createElement('template');
  for (const op of plan.ops) {
    if (op.kind === 'nav') {
      header.setAttribute('data-nav', op.value);
    } else if (op.kind === 'width') {
      const el = host.querySelector('main#main-content');
      if (el) el.setAttribute('data-width', op.value);
    } else if (op.kind === 'body') {
      const el = header.querySelector('#sidebar > .sb-body');
      if (el) el.outerHTML = op.raw;
    } else if (op.kind === 'mid') {
      const b = _midBounds(header);
      if (b) {
        while (b.tabs.nextSibling && b.tabs.nextSibling !== b.foot) b.tabs.parentNode.removeChild(b.tabs.nextSibling);
        if (op.value) b.tabs.insertAdjacentHTML('afterend', op.value);
      }
    } else if (op.kind === 'outer') {
      const el = header.querySelector(`#${CSS.escape(op.id)}`);
      if (el) el.outerHTML = op.raw;
    } else if (op.kind === 'island') {
      // Entities are decoded by a parse, never by hand.
      tpl.innerHTML = `<i data-v="${op.value}"></i>`;
      const el = _islandTarget(host, op.id);
      const v = tpl.content.firstElementChild ? tpl.content.firstElementChild.getAttribute('data-v') : null;
      if (el && v != null) el.setAttribute('data-island-hash', v);
    } else if (op.kind === 'row' || op.kind === 'hist') {
      const el = _slotButton(header, op);
      tpl.innerHTML = `${op.raw}</button>`;
      const src = tpl.content.firstElementChild;
      if (el && src) _syncAttributes(el, src);
    } else if (op.kind === 'title') {
      const el = header.querySelector('[data-nav-title]');
      tpl.innerHTML = op.raw;
      const src = tpl.content.firstElementChild;
      if (el && src && el.innerHTML !== src.innerHTML) el.innerHTML = src.innerHTML;
    }
  }
  return true;
}


/**
 * The chrome decision for one commit. Returns the slot plan (possibly with no
 * ops) after recording the full shell string as on screen, or null for the
 * full write (first paint, a rebuilt host, or a change outside the slots).
 */
function _planChromeCommit(shellTpl, shellHtml) {
  const host = document.getElementById('sa-chrome');
  const routeHost = document.getElementById('sa-route');
  if (!host || !routeHost || !host.contains(routeHost) || shellTpl == null) return null;
  const lastTpl = _chromeTplByHost.get(host);
  if (lastTpl === undefined) return null;
  const plan = lastTpl === shellTpl ? { ops: [] } : planChromePatch(lastTpl, shellTpl);
  if (!plan || !canApplyChromePatch(host, plan)) return null;
  noteHost(host, shellHtml);
  return plan;
}

// ── THE NAVIGATION PAINT WINDOW (154-6 B2) ─────────────────────────────────
//
// THE DEFECT THIS EXISTS TO KILL, measured on the packaged build (the same
// probe as B1's, reading every real `commitHost` write): ONE nav click to a
// WARM route — a route whose data is already resident, so `loadRouteData()`
// resolves without changing a single byte of the body — produced TWO full-size
// `#sa-chrome` assignments, not the one B1's design point 3 promises. On the
// Content route that is 2 × 24.5 KB in the empty-data profile and 2 × 175 KB
// against a real-shape DB.
//
// The per-host string diff did not catch it because the two strings genuinely
// differed — by THIRTEEN BYTES, all of them the freshness token:
//
//   commit 1 (rAF activation paint) … <header class="tb" id="chrome" data-nav="fresh">
//                                     <div id="sa-route" class="view-wrap view-enter" data-nav="fresh">
//   commit 2 (post-load render)     … <header class="tb" id="chrome" data-nav="same">
//                                     <div id="sa-route" class="view-wrap"            data-nav="same">
//
// …because `sameRoute` is answered by scroll-keeper against `_lastRoute`, and
// commit 1 ends with `commitRoute(incomingRoute)`. So the SECOND paint of one
// navigation always disagrees with the first about whether that navigation
// happened. The body was byte-identical; the entrance flag alone forced a
// 24 KB rewrite, which destroys every node the first paint had just built,
// restarts its own entrance keyframe's host, and re-opens the click-loss
// window B1 closed.
//
// THE FIX, stated as the invariant it restores: the freshness token describes
// a NAVIGATION, not a commit. Every paint that belongs to one navigation
// reports the same freshness, so a warm route's second paint can diff clean.
// `rerenderWithLoad()` brackets its paints between openNavPaintWindow() and
// closeNavPaintWindow(); inside that bracket a route change latches the route
// it entered, and every subsequent commit for that same route stays 'fresh'.
//
// WHAT THIS DOES NOT CHANGE. `sameRoute` itself is untouched — scroll
// restoration, focus restoration and `moveFocusOnRouteChange()` all still read
// the real per-commit answer, so the settle paint does not re-steal focus or
// re-clamp scroll. And a reload that is NOT a navigation (a filter, a sort, a
// "load more" — every one of which also runs through `rerenderWithLoad`) never
// latches, because it never sees `sameRoute === false`: it reports 'same' on
// both paints exactly as it does today.
//
// THE ONE RESIDUAL, named rather than hidden: the token now settles to 'same'
// on the next FULL render after the navigation instead of on the navigation's
// own second paint, so that render pays one chrome write. It is never a write
// this file did not already pay — today's commit 2 pays it unconditionally, on
// every single nav — and it is not a motion regression: `#sa-route` is stamped
// with the live token on every route commit (see the commit block), and the
// topbar's own `[data-nav="fresh"]` rule can only animate on a pass that
// rebuilt the topbar, which is a pass that just wrote the settled token.
let _navPaintDepth = 0;
let _navFreshRoute = null;

/** Open the bracket around one `rerenderWithLoad` burst. Re-entrant. */
function openNavPaintWindow() {
  if (_navPaintDepth === 0) _navFreshRoute = null;
  _navPaintDepth += 1;
}

/** Close it. The latch is dropped only when the OUTERMOST burst ends. */
function closeNavPaintWindow() {
  _navPaintDepth = Math.max(0, _navPaintDepth - 1);
  if (_navPaintDepth === 0) _navFreshRoute = null;
}

/**
 * navFreshnessFor(route, sameRoute) — 'fresh' | 'same' for THIS commit.
 *
 * `!sameRoute` is still the only thing that can start an entrance: a route
 * change is fresh whether or not it happens inside a window. What the window
 * adds is memory — inside it, the route that was entered keeps reporting fresh
 * until the burst that entered it ends.
 */
function navFreshnessFor(route, sameRoute) {
  if (!sameRoute) {
    _navFreshRoute = _navPaintDepth > 0 ? route : null;
    return 'fresh';
  }
  return _navPaintDepth > 0 && _navFreshRoute === route ? 'fresh' : 'same';
}

// ── optimize-16 U23 · VIEW TRANSITIONS + INSTANT SWITCHING ─────────────────
//
// `_lastCommitIdentity` is what the screen LAST COMMITTED showed (artist,
// route+section, which card-backed detail). planTransition() compares it with
// the state about to commit; a user gesture (noteUserIntent in dispatch /
// router navigateTo) is required for anything to animate.
//
// `_navVtRoute` — the route a view transition is carrying in. While it is
// latched, that route's `.view-enter` class is NOT emitted: the transition IS
// the entrance, and a `viewin` keyframe replaying underneath it would animate
// the page twice. Released on the first 'same' commit, exactly like the
// navigation paint window's own freshness latch.
//
// `_vtInCommit` — true while a transition's update callback is committing, so
// the wrapper does not plan a second transition from inside the first.
let _lastCommitIdentity = null;
let _lastCommitNavKey = null;
let _navVtRoute = null;
let _vtInCommit = false;
let _morphHoldUntil = 0;
let _morphHoldTimer = null;
// The route key whose load last COMPLETED for the artist it started under. Only
// that screen's settled body may enter the instant-switching cache: a render
// that merely happens while state still holds another artist's view-model (an
// artist switch's first synchronous paint) can never be remembered under the
// new artist's key.
let _settledNavKey = null;
function _lastCommittedNavKey() { return _lastCommitNavKey; }

/** Test seam — the window is module state, exactly like the dirty set. */
function _navPaintWindowState() {
  return { depth: _navPaintDepth, freshRoute: _navFreshRoute };
}

function _overlayHost(key) {
  if (typeof document === 'undefined') return null;
  return document.querySelector(`#sa-overlays > [data-overlay-host="${key}"]`);
}

// Writes the skeleton when it is missing (first paint, and the return trip from
// the boot/loading screen, which owns `#app` wholesale). Returns true when it
// actually (re)built — the caller then dirties every region, because nothing
// that was on screen a moment ago still is.
function ensureRegionHosts(app) {
  const chrome = document.getElementById('sa-chrome');
  if (_hostsMounted && chrome && chrome.parentNode === app && document.getElementById('sa-overlays')) {
    return false;
  }
  app.innerHTML = REGION_HOSTS_HTML;
  _hostsMounted = true;
  resetCommitCache();
  return true;
}

/**
 * requestRender(regions) — the COALESCED entry point (design point 3).
 *
 * Marks the named regions dirty and folds this request into one rAF-timed
 * commit. Two or more requests inside a frame produce ONE commit, before the
 * browser paints, so a navigation's immediate activation paint, its
 * liquid-travel data commit and any cover tick that lands between them settle
 * into a single pass instead of three full-document rebuilds.
 *
 * Callers should name the NARROWEST honest set. Over-marking costs string
 * building only — the per-host diff still refuses to write markup that did not
 * change — so when in doubt, mark more.
 */
function requestRender(regions = ALL_REGIONS) {
  markRegions(regions);
  scheduleCommit(_commitRender);
}

/**
 * render() — the SYNCHRONOUS, ALL-REGIONS entry point.
 *
 * Deliberately unchanged in name and in semantics: all 83 existing call sites
 * keep their exact contract (state is mutated, render() is called, the DOM is
 * correct on the next line). What changed underneath is that "correct" no
 * longer means "rebuilt": each of the three regions is rebuilt, diffed against
 * the markup it already holds, and written only if it differs.
 *
 * It absorbs any frame armed by requestRender() first, so a coalesced request
 * followed by a synchronous render commits once, not twice.
 */
function render() {
  markAllRegions();
  cancelScheduledCommit();
  _commitRender();
}

/**
 * _commitRender() — optimize-16 U23 wrapper around the one commit.
 *
 * Decides whether THIS commit is a view transition (a card→detail morph or a
 * screen change the user just asked for) and, if so, runs the real commit
 * inside `document.startViewTransition`. Everything else commits exactly as it
 * always did, synchronously. While a transition's update is still pending (the
 * platform captures the old frame first), further commits are folded into it:
 * the regions stay dirty and the pending update commits the current state.
 */
function _commitRender() {
  // PLAN-TEAM-SYNC U8: main refreshes the lease status only while Connections is open.
  setTeamCaptureWatch(state.teamCaptureEnabled === true && state.route === 'connections');
  if (transitionUpdatePending() && !_vtInCommit) return;
  if (!_vtInCommit && _booted && !state.loading && transitionsEnabled()) {
    const plan = planTransition(_lastCommitIdentity, snapshotIdentity(state), { userIntent: peekUserIntent() });
    // MORPH HOLD (opened by rerenderWithLoad): while the detail is still
    // loading, keep the old frame up — regions stay dirty — and retry at the
    // deadline. The load's own settle paint (routeLoading=false) ends it early.
    if (plan && plan.kind === 'morph' && state.routeLoading && _morphHoldUntil > Date.now()) {
      if (!_morphHoldTimer) {
        _morphHoldTimer = setTimeout(() => { _morphHoldTimer = null; requestRender(ALL_REGIONS); },
          Math.max(0, _morphHoldUntil - Date.now()));
      }
      return;
    }
    _morphHoldUntil = 0;
    if (plan) {
      const intent = takeUserIntent();
      if (plan.routeChanged && _navPaintDepth > 0) _navVtRoute = state.route;
      // perf U3: build the next frame NOW, outside the transition's frozen
      // frame; the update callback only swaps hosts. A request that arrives
      // while the transition is capturing (a warm load settling) keeps its
      // dirty flags and commits on the next frame, after the swap — through
      // the same per-host diff, so an unchanged screen is not rewritten.
      const apply = _prepareCommit();
      if (!apply) return;
      withTransition(() => {
        _vtInCommit = true;
        try { apply(); } finally { _vtInCommit = false; }
        if (hasDirtyRegions()) scheduleCommit(_commitRender);
      }, plan, { origin: intent && intent.target });
      return;
    }
  }
  _commitRenderNow();
}

function _commitRenderNow() {
  const apply = _prepareCommit();
  if (apply) apply();
}

/**
 * _prepareCommit() — perf U3 · BUILD FIRST, WRITE LATER.
 *
 * Everything that only READS (state, scroll, focus) and BUILDS strings runs
 * here; the returned closure performs the DOM writes and the post-commit
 * restore. A plain render runs the two back to back (`_commitRenderNow`), so
 * nothing changes for it. A view transition builds BEFORE
 * `startViewTransition` and hands only the closure to the update callback, so
 * the frozen frame lasts for the swap, not for the screen render. Returns null
 * when the pass bailed out (no app, typing guard, transient surface travelling
 * home, boot card, nothing dirty).
 */
function _prepareCommit() {
  const app = document.getElementById('app');
  if (!app) return;
  if (_shouldDeferForInteraction()) {
    _renderDeferredWhileTyping = true;
    return;
  }
  _renderDeferredWhileTyping = false;
  // U5.9 · the single-open family, and the physical dismissal. Runs before any
  // DOM work: a surface that is leaving is still on screen at this point, and
  // that is the only moment it can travel back to its source.
  if (_transientBeforeRender()) return;
  // Hide any lingering chart tooltip before the innerHTML swap. Without this
  // a tooltip shown on chart A floats over screen B after a route change because
  // the innerHTML wipe destroys the hovered .chart-hit element without firing
  // pointerout (B-tooltip-orphan fix).
  //
  // EX-11: `hideTooltipForRender` instead of the blanket `hideTooltip`. Identical
  // hide, plus it remembers WHICH reading was on screen so the pass below can put
  // it back if — and only if — the cursor is still parked on the same point of
  // the same series in the newly-painted DOM. Before this, any render the user
  // did not cause (a poll landing, a background load resolving) erased a tooltip
  // out from under a motionless cursor, and nothing ever brought it back.
  hideTooltipForRender();
  // Surface any pending transient notice through the status-rail toast tray
  // (idempotent — drains state.notice so it can't double-fire).
  drainNoticeToToast();
  // Warm post-cover thumbnails for the current route (idempotent; no-op once cached).
  //
  // 154-6 A1 registered every in-flight cover fragment here and dropped the
  // whole registry up-front, because the DOM it described was about to be
  // replaced in its entirety. 154-4/154-6 B1 makes that false: a route-only
  // commit leaves the chrome's campaign-strip cover standing, and clearing its
  // slot would orphan a placeholder that is still on screen waiting. The drop
  // therefore moved to AFTER the commits and became exact —
  // `pruneDetachedCoverSlots()` keeps every slot whose node survived and drops
  // every slot whose node did not, asking the DOM instead of guessing from
  // which region committed.
  ensureCovers(_currentRouteCoverUrls());
  if (state.loading) {
    // The boot card owns `#app` wholesale, so the host skeleton is gone and
    // every recorded region string describes a DOM that no longer exists.
    _hostsMounted = false;
    resetCommitCache();
    resetCoverSlots();
    clearRegions();
    app.innerHTML = `
      <div class="boot-screen" role="status" aria-live="polite" aria-label="Loading Fanmetrics">
        <div class="boot-card">
          <div class="boot-mark">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path d="M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z" fill="currentColor" />
            </svg>
          </div>
          <div class="boot-title">Fanmetrics</div>
          <div class="boot-sub">Loading workspace…</div>
          <div class="boot-progress" aria-hidden="true"><span></span></div>
        </div>
      </div>
    `;
    return;
  }

  // ── WHICH REGIONS ARE IN THIS COMMIT ────────────────────────────────────
  // Taken AFTER every early return above, so a pass that bailed out (typing
  // guard, a transient surface travelling home) leaves its flags standing for
  // the next one instead of silently swallowing the work it was asked to do.
  if (ensureRegionHosts(app)) markAllRegions();
  const _dirty = dirtyRegions();
  clearRegions();
  // 'chrome' carries the route body inside its own template, so a chrome
  // commit implies a route build. A missing `#sa-route` (nothing has painted
  // into the fresh skeleton yet) forces chrome, since only the shell can
  // create that host.
  const wantChrome = _dirty.has(REGION_CHROME) || !document.getElementById('sa-route');
  const wantRoute = wantChrome || _dirty.has(REGION_ROUTE);
  const wantOverlays = _dirty.has(REGION_OVERLAYS);
  if (!wantChrome && !wantRoute && !wantOverlays) return;

  // ── Snapshot scroll + focus BEFORE the innerHTML wipe ───────────────────
  // captureBeforeRender() (scroll-keeper.js) reads .content.scrollTop, persists
  // the outgoing route's position, and decides whether this is a same-route
  // re-render (targetY = live position) or a route change (targetY = saved or 0).
  //
  // 3.2.1 hotfix context: the shell renders body content inside
  // `<div class="content">` with `overflow-y: auto` — window.scrollY is always
  // 0 because the body itself doesn't scroll. All scroll reads go through
  // contentScrollTop() which queries `.content.scrollTop` directly.
  const incomingRoute = state.route;
  // 2026-09-25 optimize-16 Scroll K: a fresh navigation (new route, section,
  // release, segment or artist) starts at the top; only Back/Forward to an
  // entry already seen restores its saved position.
  // router/index.js navigateTo pushes the NEW entry only AFTER this render, so
  // during a fresh navigation the cursor still sits on the OUTGOING entry;
  // Back/Forward move the cursor onto the target first. The entry is a travel
  // target only when it already names the incoming route.
  const _hist = state.routeHistory;
  const _cur = _hist && Array.isArray(_hist.stack) ? _hist.stack[_hist.index] : null;
  const { targetY, sameRoute } = captureBeforeRender(incomingRoute, undefined, {
    scrollKey: routeCacheKey(state),
    historyEntry: _cur && _cur.route === incomingRoute ? _cur : null,
    scope: state.activeArtistId,
  });

  // Also snapshot inner [data-scroll-preserve] containers so a future
  // tall inner pane (e.g. a recent-posts table with its own overflow)
  // can keep its position independently. Reuses the helper introduced
  // by Bug 6.4.
  const innerSnap = _snapshotScroll();

  // ── Best-effort focus preservation ───────────────────────────────────────
  // Capture a stable selector for the currently-focused element BEFORE the
  // innerHTML swap destroys it. We only restore focus on same-route re-renders
  // (filter/toggle/tab changes) — route navigation should move focus to the
  // new screen's natural start, not preserve a stale element from the old one.
  const focusSel = sameRoute ? snapshotFocus() : null;
  if (!sameRoute) forgetListStops(); // Task 21: a list on the next screen inherits no stop

  // ── W3 LIVE-QA: THE PALETTE HANDS FOCUS BACK ────────────────────────────
  // Journal / Activity / the `?` sheet / the confirm dialog all restore focus
  // to their opener because core/overlay-modality.js's controller captures
  // `document.activeElement` on the OPEN edge and re-queries it as a STRING at
  // close. The palette could not simply join that roster: ⌘K has no click
  // opener (it is summoned from wherever the user was standing), and A292
  // below pulls focus into the palette's own query input inside THIS render —
  // synchronously, i.e. BEFORE the controller's MutationObserver callback
  // runs. What that controller would capture is therefore the palette input
  // itself, and closing would restore to a node that no longer exists, which
  // is exactly the measured defect: focus fell to <body>.
  //
  // So the capture happens HERE, at the last moment the pre-palette focus
  // still exists, through the SAME openerSelectorFor/restoreOpener identity
  // contract (a re-queried selector string, so it survives the innerHTML
  // wipes an open palette causes on every keystroke). Nothing about the
  // engine's own contract changes — this is the palette wiring INTO it.
  const _paletteClosing = _paletteFocusEdge(!!(state.palette && state.palette.open));

  // ── Build + commit DOM ────────────────────────────────────────────────
  // §10 (DESIGN-V2) route-enter motion. The body always renders inside a stable
  // `.view-wrap` element so the #app innerHTML structure is identical between
  // renders (scroll-preserve queries `.content`/`[data-scroll-preserve]` by
  // descendant, so the wrapper is transparent to it). The `view-enter` class —
  // which drives the `viewin` keyframe (opacity 0→1 + translateY(6px)→0; CSS
  // ships in 00-base motion block, U1) — is added ONLY when the route actually
  // changed (`!sameRoute`). Data-only re-renders (activity ticks, scrape
  // progress, drawer open/close, filter changes) keep `sameRoute === true`, so
  // they render the plain `.view-wrap` with no animation class — that gate is
  // what prevents the keyframe from replaying on every tick. No JS post-pass:
  // the class is computed string-side here, before the innerHTML swap. First
  // paint (`_lastRoute === null`) counts as a route change, so the initial view
  // animates in once. Reduced-motion is covered by the universal block, which
  // already lists `.view-enter`.
  //
  // MOTION-SPEC D1-A / RENDER-ARCH-DECISION T-ISL-0 (LAWS-AUDIT B22 sanction,
  // scoped to this line): the SAME `sameRoute` boolean also stamps a generic
  // `data-nav="fresh|same"` attribute on this one stable ancestor. `.view-enter`
  // is kept as-is (existing consumer, zero churn); `data-nav` is the new,
  // app-wide CSS freshness contract every future entrance rule keys off
  // (`[data-nav="fresh"] .selector { animation: … }`) instead of hand-rolling
  // its own class. Both are derived from the same value on the same line so
  // they can never diverge (wave risk #1).
  //
  // 154-6 B2: derived through the NAVIGATION PAINT WINDOW rather than from
  // `sameRoute` directly, so every paint of one navigation agrees. `sameRoute`
  // is still what decides it OUTSIDE a window (and still the only thing that
  // can START an entrance inside one) — the window only stops the settle paint
  // of a navigation from contradicting that navigation's own first paint and
  // forcing a full-shell rewrite for thirteen bytes. See the window's own
  // header comment for the measurement.
  const navFlag = navFreshnessFor(state.route, sameRoute);
  // U23: a navigation carried by a view transition must not ALSO replay
  // `viewin` — the transition is its entrance (see `_navVtRoute`). The class
  // string stays exactly as derived here (it is part of the diffed markup and
  // of the freshness contract); the suppression is a live-host attribute set
  // in the post-commit block, in the same task as the write, so the first
  // style pass already sees it.
  if (navFlag === 'same' || (_navVtRoute && _navVtRoute !== state.route)) _navVtRoute = null;
  const viewWrapClass = navFlag === 'same' ? 'view-wrap' : 'view-wrap view-enter';
  // Seam E2 — ONE ctx assembly. renderBody() returns both the rendered HTML
  // and the shared ctx object (renderer/social/ctx/build-ctx.js); the
  // renderShell({...}) call below derives every prop that mirrors state FROM
  // this same object instead of maintaining its own second, hand-written
  // literal. Only genuinely shell-only props — ones the shell computes
  // differently than the body ctx (campaignStrip's VM shape; personaOptions'
  // route gating; profileModeId as a narrower view of ctx.profile) — stay
  // locally derived here.
  const { html: _freshBodyHtml, overlaysHtml: routeOverlaysHtml, ctx: sharedCtx } = renderBody({ screen: wantRoute });
  // U23 · INSTANT SCREEN SWITCHING. A navigation whose first paint would be the
  // route skeleton paints the screen's last settled body instead (same artist
  // only — core/route-cache.js holds one artist at a time), marked stale and
  // non-interactive until the real load patches it. Settled paints refresh the
  // cache. A screen that already renders retained data is never substituted.
  // The body (not the workbench-wrapped route html) is what is remembered: the
  // wrapper is a pure function of the route and is re-applied below.
  const _routeKey = wantRoute ? routeCacheKey(state) : null;
  let _staleRoutePaint = false;
  let bodyHtml = _freshBodyHtml;
  if (wantRoute && _routeKey) {
    if (state.routeLoading && navFlag === 'fresh' && isPlaceholderHtml(_freshBodyHtml)) {
      const remembered = routeCache.get(_routeKey, state.activeArtistId);
      if (remembered) { bodyHtml = remembered; _staleRoutePaint = true; }
    } else if (!state.routeLoading && _routeKey === _settledNavKey) {
      routeCache.set(_routeKey, state.activeArtistId, _freshBodyHtml);
    }
  }
  // The ROUTE region's two products, built from the one screen render above.
  // `#sa-route` IS the view-wrap (see the host block): the id is added to the
  // element that was already there, so nothing is nested any deeper than it
  // was before the split.
  const routeHostClass = viewWrapClass;
  const routeInnerHtml = wantRoute ? bodyHtml : null;
  const routeHostHtml = wantRoute
    ? `<div id="sa-route" class="${routeHostClass}" data-nav="${navFlag}">${routeInnerHtml}</div>`
    : '';
  // UNIT 9 (bucket J) — the docked Journal column. loadJournalVM is
  // SYNCHRONOUS and performs no fetch (it shapes what the dock's own loader
  // already read), so it is safe to derive here on every render alongside
  // every other shell prop. DESIGN-1.6 §5.11: the Journal has no unread
  // concept and the toolbar button carries no badge (w1ai-b 2026-09-25).
  const journalVm = loadJournalVM(state);
  // Rail Q (2026-09-24 optimize-16): remember the sidebar row within Music /
  // Explore (sa_music_section / sa_explore_seg) — the in-screen switches
  // repaint without a route load, so persistState() alone never sees them.
  persistNavSections();
  // CHROME REGION. `null` — not '' — when the region is clean, so a commit
  // that was never asked for cannot blank the shell.
  const shellTpl = !wantChrome ? null : renderShell({
    workspace: state.workspace,
    // optimize-16 item 6: the tenant identity for the account menu header.
    // Settings → Organization's freshly-saved copy wins over the boot read.
    org: state.organization || state.org || null,
    route: state.route,
    activeArtistId: state.activeArtistId,
    bodyHtml: CHROME_ROUTE_SLOT,
    // MOTION-SPEC D1-A: same freshness flag stamped on the sidebar root so the
    // sidebar's .nav-item.active::before slide only animates on a real
    // navigation ('fresh'), not on a data-only re-render ('same' — e.g. the
    // per-second scrape elapsed tick, which full-renders once a second and would
    // otherwise replay the nav-bar animation every tick). Derived from the SAME
    // `navFlag` value the view-wrap above uses, so the two can never diverge.
    navFreshness: navFlag,
    themeMode: document.documentElement.dataset.mode || 'light',
    theme: sharedCtx.theme,
    // Phase 5 — dead-control rule: renderShell's own nav emphasis / Tools-band /
    // skin-cycle button all read profile data. Shell only needs modeId for nav
    // composition, so pass profileModeId (not the whole profile object) to
    // keep renderShell's contract narrow. Both derive from the ONE shared
    // ctx.profile (see build-ctx.js) rather than a second state.profile read.
    profileModeId: sharedCtx.profile.modeId,
    profile: sharedCtx.profile,
    // S8-I1 (D1): gates the Admin nav item exactly like managerOnly gates
    // Roster — consulted by renderNav's mode filter below. Same fallback
    // posture as screens/admin/index.js's own ctx.workspaceRole derivation
    // (state.workspace.role, defaulting to 'admin' only for the pristine
    // pre-boot instant before loadWorkspaceVM() resolves — NOT a security
    // relaxation, since nav-hiding is UX-only; the server-side
    // _requireAdminOrForbidden gate + the Admin screen's own D1 dual guard
    // are the real boundary).
    workspaceRole: (state.workspace && state.workspace.role) || 'admin',
    // w1d: the campaign context strip is retired with the lens wiring.
    campaignStrip: null,
    // 154-6 A1: the live cover cache, so the strip's cover registers as a
    // repaintable slot instead of waiting for the next full render.
    mediaCache: state.mediaCache || {},
    // The shell's dismissible reset-banner slot. TWO persistent feeds, in
    // priority order — transient `state.notice` is NOT one of them: render()
    // drains it into the status-rail toast tray (drainNoticeToToast) before
    // this runs.
    //
    //   1. `state.retiredNotice` — a retired-route refusal. Wins while it is
    //      set, and it is set for exactly one landing: the next navigation's
    //      clear block nulls it. This is the ONLY account the user gets of a
    //      navigation they did not ask for, so it may not be outranked; the
    //      storage warning is persistent and returns on the very next paint
    //      after the reader moves on.
    //   2. `state.storageHealthWarning` — disk-full / store-fault, persistent
    //      until a healthy report arrives.
    notice: state.retiredNotice
      || (state.storageHealthWarning
        ? { kind: 'error', text: state.storageHealthWarning }
        : null),
    activity: sharedCtx.activity,
    // Persona selectors are screen-owned; shell receives the data only for
    // backward-compatible renderShell callers/tests. Route-gated view of the
    // same sharedCtx.personaOptions (the body ctx's copy is unconditional).
    personaOptions: SOCIAL_ROUTES.has(state.route) ? sharedCtx.personaOptions : [],
    selectedPersonaId: sharedCtx.selectedPersonaId,
    // Notification bell badge + popover — PHANTOM-99 FIX (cold audit D2).
    // `_notifyBellRows` (this file, above) is the ONE array both the badge
    // count and the popover's listing are drawn from (layout/shell.js's
    // renderNotificationBell/renderNotificationMenu each just read `rows`),
    // sourced from the findings notify lane via `refreshNotifyBell()`. UNIT
    // S4's fix (the bell no longer routes anywhere on click; it opens its own
    // popover — state.notifMenuOpen, above) still stands; what changed is
    // that the popover now actually lists what the badge is counting instead
    // of always claiming to have nothing, no matter the count.
    notifyBellRows: _notifyBellRows,
    // DEEP-035 / P4-34: on-disk store-corruption warnings (ship-blocker — the
    // only customer-visible signal that a settings/accounts file was
    // quarantined and skipped).
    corruptWarnings: state.corruptWarnings,
    // Route-loading flag — shares ctx.routeLoading (single site now).
    routeLoading: sharedCtx.routeLoading,
    // W-INT-1: the DRILL breadcrumb rail — shares ctx.drillStack (single site,
    // same posture as every other sharedCtx.* derivation on this call).
    drillStack: sharedCtx.drillStack,
    // W-INTERACT-FIX-2 (send-back Bug 4): the SCOPE verb's active-scope
    // indicator — shares ctx.globalScope (single site, same posture as
    // drillStack above; already a GLOBAL_CTX_KEYS entry, build-ctx.js).
    globalScope: sharedCtx.globalScope,
    // 1.9 Plan B, Task 20: the scope bar's Compare button and the pill.
    compareOpen: sharedCtx.compareOpen,
    compareCount: sharedCtx.comparePins.length,
    freshnessPill: _freshnessPillNow(),
    // ── TOPBAR UNIT (overnight-shell unit 1, TASK 1C) — new shell props ────
    // Browser-style history buttons' disabled state — derived fresh every
    // render from router/index.js's stack (single source, never mirrored
    // into a second state field).
    canGoBack: canGoBack(state),
    canGoForward: canGoForward(state),
    // The two topbar popovers — read directly off state (shell-only UI flags,
    // no screen ever needs them via sharedCtx, so no build-ctx.js thread).
    accountMenuOpen: state.accountMenuOpen,
    // UNIT S4 (10.6b fix): the notification bell's own popover — same
    // shell-only, state-backed posture as accountMenuOpen just above.
    notifMenuOpen: state.notifMenuOpen,
    moreMenuOpen: state.moreMenuOpen,
    // TODO(read-model): collectionDue has no backing read model yet
    // (shell.js's own prop comment carries the same TODO) — every call site
    // passes 0 until one exists, matching its documented default.
    collectionDue: 0,
    // The dock itself. Closed → `html` is never even built. `.shell-body`
    // renders either way (U9-R1), so the frame geometry does not change
    // between the two states.
    // 2026-09-27 optimize-16: the Questions library is on screen (Explore's
    // Ask seat on its home view) — the toolbar's Questions button reads pressed.
    questionsOpen: state.route === 'explore' && state.exploreSeg === 'investigations'
      && !(state.exploreAsk && state.exploreAsk.view === 'answer'),
    journal: {
      open: !!state.journalOpen,
      html: state.journalOpen ? renderJournalPanel(journalVm) : '',
    },
    // TASK 1C wired the plumbing (this prop + the registered 'subbar-select'
    // no-op action) with every route hardcoded to `subbar: null`. TASK 2B
    // (overnight-shell unit 2) is the first screen to adopt the Zone 2 slot:
    // the active screen's OWN `subbar(ctx)` selector (core/screens.js) is
    // consulted here, called with the SAME sharedCtx its render(state, ctx)
    // just mutated above (renderBody()) — a screen with no subbar() (every
    // route but Timeline, still) yields undefined and falls back to null, so
    // this is a zero-churn addition for every other screen.
    subbar: getScreen(state.route)?.subbar?.(sharedCtx) ?? null,
    // Rail Q (2026-09-24 optimize-16): one sidebar, never two — a route with
    // its own navigation list (Settings) hands it to the sidebar.
    sidebarNav: getScreen(state.route)?.sidebar?.(state, sharedCtx) ?? null,
    // U16 (2026-09-24 optimize-16): the sidebar marks ONE row as "here", and
    // Music's modes / Explore's Audience·Ask·Reports are rows of their own, so
    // it reads the two in-screen section fields those rows name. Read straight
    // off state (shell-only, never a ctx thread), like accountMenuOpen above.
    // Live-look fix: a release page's crumb names the release ("Releases › Home").
    navSections: { musicSection: state.musicSection, exploreSeg: state.exploreSeg, releaseTitle: state.musicSection === 'release' && state.releaseDetailPage && typeof state.releaseDetailPage.title === 'string' ? state.releaseDetailPage.title : null },
    // U16: the persisted collapse preference — only the toggle's label and
    // aria-expanded read it; the geometry reads html[data-rail] (applyProfile).
    sidebarCollapsed: !!(state.profile && state.profile.ui && state.profile.ui.navCollapsed),
    // ── w1d (2026-09-25 optimize-16) — DESIGN-1.6 §5.1 / §6 ─────────────────
    // The bell's ONE model (both artists) and the sidebar's captures to do
    // (1.9 Task 21: capturesLeft, the one count Today and Connections print
    // too; null when unreadable). Plan D Task 8a: for the chosen artist
    // (workArtistId), or the whole workspace with All artists.
    bell: _bellModelNow(),
    // PLAN-TEAM-SYNC U8: the to-do count is social + streaming captures; a
    // streaming capturer's Connections is the streaming lane, so no count.
    connectionsCount: state.captureScope === 'full' ? capturesLeft(_bellQueue, { artistId: workArtistId(state) }) : null,
    statusRed: state.statusRed === true,
    syncDot: _syncDotNow(),
    collectRole: state.collectRole,
    identity: state.identity,
    widthKind: widthKindFor(state.route),
    // Only the CURRENT route's read, for the CURRENT artist, may speak.
    freshness: _freshnessNow(),
    routeRead: (state.routeRead && state.routeRead.route === state.route
      && state.routeRead.artistId === state.activeArtistId) ? state.routeRead : null,
  });
  // perf U3: the shell is built around a slot, so the chrome can be compared
  // with what it last committed WITHOUT the route body (see planChromePatch).
  const shellHtml = shellTpl == null ? null : fillChromeSlot(shellTpl, routeHostHtml);
  // ── OVERLAYS REGION ───────────────────────────────────────────────────────
  // Every string below is '' while its region is clean; the commit block is
  // what is gated on `wantOverlays`, NOT these values — an unrequested '' must
  // never be allowed to reach `commitHost` and close an open surface.
  const artistDrawerHtml = wantOverlays && state.artistDrawer ? renderArtistModal(state.artistDrawer) : '';
  const activityHtml = wantOverlays && state.activity.open ? renderActivityPanel(state.activity.data, { scrapeSteps: state.scrapeSteps, sweepsHere: automatedScrapingEnabledFrom(state) }) : '';
  const importModalHtml = wantOverlays && state.importState.open ? renderImportModal(state) : '';
  // "What's new" — null on every launch but the first one after an update, so
  // this is the same "quiet unless open" posture as artistDrawerHtml above.
  // 1.6 B5: Help (⌘?) shares this host — the two are never open together (each
  // opener clears the other), and Help would otherwise need a tenth host.
  const whatsNewHtml = wantOverlays && state.whatsNew
    ? renderWhatsNewModal(state.whatsNew)
    : (wantOverlays && state.help ? renderHelpSheet(state.help)
      : (wantOverlays && state.customizer ? renderCustomizerSheet(state.customizer) : ''));
  // W-INT-4: the Compare Tray — shell-level, docked at viewport bottom via
  // CSS position:fixed (10-compare-tray.css), so it renders as a sibling of
  // .app rather than inside <main> (avoids the content scroll container
  // clipping a fixed-position child). Both no-op to '' when nothing is
  // pinned/expanded — same "quiet unless pinned" posture as artistDrawerHtml.
  const compareTrayHtmlStr = wantOverlays ? compareTrayHtml(sharedCtx) : '';
  const compareExpandedHtmlStr = wantOverlays ? compareExpandedHtml(sharedCtx) : '';
  // W-INT-5: the command palette + `?` cheat-sheet — shell-level, full-screen
  // overlays (same `.pal-overlay` fixed-position posture as `.modal-overlay`),
  // so they render as siblings of `.app` rather than inside <main>. Both
  // no-op to '' when closed — same "quiet unless open" posture as
  // artistDrawerHtml/compareTrayHtmlStr.
  const commandPaletteHtmlStr = wantOverlays ? commandPaletteHtml(sharedCtx) : '';
  const shortcutSheetHtmlStr = wantOverlays ? shortcutSheetHtml(sharedCtx) : '';

  return () => {
  // D-41: close any open custom dropdown BEFORE replacing innerHTML — the
  // dropdown engine's _openWrap pointer would dangle after the wipe, silently
  // preventing the same dropdown from opening again. Dispatch the close event
  // the engine listens for (sa:dd:close-all), which also fires the ARIA cleanup
  // and focus-return path before the node is destroyed.
  try {
    if (typeof document !== 'undefined' && document.querySelector('.sa-dd-wrap.sa-dd-open')) {
      document.dispatchEvent(new CustomEvent('sa:dd:close-all'));
    }
  } catch (_) { /* DOM unavailable in tests */ }

  // S9 final-QA P1-1/P1-2 — THE ROUTE-OVERLAY LAYER.
  //
  // One fixed layer, always present, mounted here as a SIBLING of the shell —
  // the same posture the artist drawer, the Activity panel, the import modal,
  // the compare tray and the cheat-sheet already have. It exists
  // because the former route-workbench wrapper seals every routed body inside
  // `.route-workbench__content` (`position:relative; z-index:1`), a stacking
  // context no descendant z-index can escape: an overlay emitted from a
  // screen's `render()` is structurally incapable of painting above
  // `header.tb` (z 60), whatever number it writes. Both the Report
  // Edit-sections catalog and the Compare picker were trapped exactly that
  // way — one tied at 60, one claiming 240 and still losing.
  //
  // The LAYER owns the rung (00-base.css's `.route-overlays`, z 230), so a surface
  // that returns from `screens.overlays()` needs no z-index of its own and the
  // next one is correct without touching a stylesheet.
  //
  // 154-4/154-6 B1: the layer keeps that identity and that DOM position — it
  // is still a `.route-overlays` div at `#app` root, after the shell — but it
  // now lives in its own host (`[data-overlay-host="route"]`, inside the
  // `display: contents` `#sa-overlays`) and belongs to the ROUTE region, not
  // the overlays one. It must: `screens.overlays(state, ctx)` is documented to
  // read "exactly the mirrors its own render left in place", so it can only be
  // rebuilt on a pass that also ran that screen's render().
  //
  // 154-6 FIX-154 — WHY THIS STRING IS BUILT *HERE*, ABOVE THE HARVEST. This
  // layer is the FOURTH host the commit writes, and for one release it was the
  // only one whose write was invisible to the harvest decision below: it was
  // built after the gates and committed unconditionally at the bottom of the
  // block. Its gate now sits with the other three, so the string has to exist
  // before them. Nothing else about it moved.
  const routeOverlayLayer = wantRoute
    ? `<div class="route-overlays" data-route-overlays="${escapeHtml(state.route || '')}">${routeOverlaysHtml || ''}</div>`
    : '';

  // RENDER-ARCH-DECISION T-ISL-1 (LAWS-AUDIT B22 sanction, scoped to these two
  // lines): harvest any `[data-island]` roots from the OUTGOING #app DOM right
  // before the wholesale innerHTML wipe. Runs AFTER the sa:dd:close-all
  // dispatch above so an open custom dropdown (already portaled to
  // document.body) is never harvested. Zero `data-island` present in any view
  // today, so this call is a verified no-op — it finds nothing and returns.
  //
  // 154-4/154-6 B1 · HARVEST ONLY WHAT IS ACTUALLY ABOUT TO GO, AND ONLY FROM
  // THERE. The harvest DETACHES the nodes it parks, on the promise that
  // the imminent innerHTML write will produce fresh placeholders for the
  // adopt pass to reunite them with. Under the region split that promise
  // is conditional twice over: a region may not be in this commit at all, and
  // a region that IS may still diff clean and never be written. Harvesting
  // `#app` regardless would rip the implicit focus island (T-ISL-4) out of an
  // overlay that nothing was going to touch, and the adopt pass would then
  // find no placeholder and discard it (R2) — a focused field destroyed by a
  // render that changed nothing about it.
  //
  // So the harvest roots are decided from the diff, BEFORE any write: one per
  // host that is genuinely being replaced, and no others. `wouldCommit` is the
  // same comparison `commitHost` makes a few lines below, asked one step early.
  // perf U3 · A NAVIGATION COMMITS ONLY THE ROUTE REGION. The chrome is still
  // built on every chrome pass (so it can never go stale), but it is compared
  // with the TEMPLATE it last committed (no route body inside) rather than
  // with a string that carries the route. Identical, or different only in the
  // navigation slots (sidebar row attributes, header freshness, title, width,
  // switcher, middle zone) → the full string is recorded as already on screen
  // (noteHost), so the gate below sees no chrome write; the slots are patched
  // in place after the commits and the route host commits on its own.
  // Anything else → no plan → the full shell write, exactly as before.
  const _chromePatch = wantChrome ? _planChromeCommit(shellTpl, shellHtml) : null;
  const _chromeHostEl = document.getElementById('sa-chrome');
  const _routeHostEl = document.getElementById('sa-route');
  const _routeOverlayHostEl = _overlayHost('route');
  const _overlayCommits = wantOverlays
    ? [
      ['artist', artistDrawerHtml],
      ['activity', activityHtml],
      ['import', importModalHtml],
      ['whatsnew', whatsNewHtml],
      ['compare-expanded', compareExpandedHtmlStr],
      ['compare-tray', compareTrayHtmlStr],
      ['shortcut', shortcutSheetHtmlStr],
    ].map(([key, html]) => [_overlayHost(key), html])
    : [];
  const _chromeWrites = wantChrome && wouldCommit(_chromeHostEl, shellHtml);
  const _routeWrites = !_chromeWrites && wantRoute && wouldCommit(_routeHostEl, routeInnerHtml);
  const _overlayWriteHosts = _overlayCommits.filter(([el, html]) => wouldCommit(el, html)).map(([el]) => el);
  const _overlayWrites = _overlayWriteHosts.length > 0;
  // 154-6 FIX-154 — THE FOURTH WRITE. `_overlayCommits` deliberately enumerates
  // SEVEN of OVERLAY_HOSTS' eight keys: 'route' is missing from it because the
  // route-overlay layer belongs to the ROUTE region, not the overlays one, and
  // is committed on its own line below. But `_routeWrites` asks about
  // `#sa-route` — a subtree inside `#sa-chrome`, disjoint from
  // `#sa-overlays > [data-overlay-host="route"]` — so for one release NO gate
  // covered that host. A pass in which ONLY the route-overlay markup changed
  // (typing in the Explore→Compare picker's search field is the reproduced
  // case) decided `_harvestRoot = null`, skipped the harvest entirely, and then
  // destroyed that subtree anyway: any island living there had no parked node
  // and no placeholder to be reunited with — the R2 orphan failure the block
  // above exists to prevent, arrived at by never harvesting at all.
  const _routeOverlayWrites = wantRoute && wouldCommit(_routeOverlayHostEl, routeOverlayLayer);
  // 154-7 · PER-REGION HARVEST TOKENS (replaces the common-ancestor rule that
  // stood here, refuted by adversarial findings A/B/C).
  //
  // THE DEFECT THAT RULE HAD. The old code picked ONE root for the whole pass
  // and widened it to a common ancestor whenever two disjoint subtrees both
  // wrote — `#app` for `chrome`, and `#app` again for `route + route-overlay`,
  // because `#sa-route` lives under `#sa-chrome` while the route-overlay host
  // lives under `#sa-overlays`. But `#app` CONTAINS `#sa-overlays`, so
  // harvesting it detached every island in every overlay host — including the
  // IMPLICIT FOCUS ISLAND (core/islands.js T-ISL-4: any focused text field) —
  // out of drawers and panels this pass was never going to write. Those hosts
  // are not rewritten, so the adopt pass finds no fresh placeholder for the
  // parked node and discards it as an orphan (R2). Reproduced three ways: an
  // island in an open-but-untouched Activity panel, and a half-typed field in
  // the Activity panel and in the open artist drawer, all destroyed by a
  // render that changed nothing about them.
  //
  // THE MECHANISM NOW. There is no common root, and so nothing to widen. Every
  // host that is ACTUALLY about to be written opens its OWN harvest, scoped to
  // exactly that subtree, and closes it with its own adopt below. The union of
  // the roots is therefore exactly the union of the writes — never a byte of
  // DOM more — which is the invariant the block has always been trying to
  // state and can now state directly:
  //   chrome writes         → `#sa-chrome` (the shell write carries `#sa-route`
  //                           inside it, so the route body is covered; and
  //                           `_routeWrites` is false whenever chrome writes)
  //   route writes          → `#sa-route`
  //   route-overlay writes  → that host, independently of either of the above
  //   each shell overlay    → THAT host, and only the ones that diff dirty —
  //                           an open, byte-identical panel is left alone
  // The no-write fast path is unchanged and still literal: no host diffs dirty
  // → the region list is empty → no harvest, no adopt, no write.
  const _harvestRegions = [];
  if (_chromeWrites) _harvestRegions.push(_chromeHostEl);
  else if (_routeWrites) _harvestRegions.push(_routeHostEl);
  if (_routeOverlayWrites) _harvestRegions.push(_routeOverlayHostEl);
  for (const hostEl of _overlayWriteHosts) _harvestRegions.push(hostEl);
  const _islandTokens = _harvestRegions.map((regionEl) => [regionEl, harvestIslands(regionEl)]);

  // ── THE COMMIT (154-4/154-6 B1) ─────────────────────────────────────────
  //
  // This replaced the one line every render() call site used to funnel into:
  //
  //   #app innerHTML := shellHtml + artistDrawerHtml + … + shortcutSheetHtmlStr
  //
  // Region order below is chrome → route → overlays, and the overlay hosts are
  // written in the SAME order that concatenation used, so DOM order (and with
  // it every z-order argument the stylesheets make in prose) is unchanged.
  //
  // Each write goes through `commitHost`, which assigns innerHTML ONLY when the
  // markup differs from what the host already holds. That is what turns "we
  // re-rendered" into "we changed something": an activity tick that leaves the
  // Content body byte-identical destroys no node, so no click in flight is
  // lost, no scroll position is clamped, no entrance keyframe restarts, and no
  // cover slot is orphaned.
  let _wroteAnything = false;
  if (wantChrome && commitHost(_chromeHostEl, shellHtml)) {
    _wroteAnything = true;
    // The shell template carried the route body inside it, so `#sa-route` is
    // already correct and is a BRAND NEW element. Record its markup against
    // that new node so the next route-only pass diffs against reality.
    noteHost(document.getElementById('sa-route'), routeInnerHtml);
  }
  if (_chromePatch && _applyChromePatch(_chromeHostEl, _chromePatch)) _wroteAnything = true;
  if (wantChrome) {
    const liveChrome = document.getElementById('sa-chrome');
    if (liveChrome) _chromeTplByHost.set(liveChrome, shellTpl);
  }
  if (wantRoute && !_chromeWrites) {
    const routeEl = document.getElementById('sa-route');
    if (routeEl) {
      // The freshness contract (`view-enter` / `data-nav`) is stamped on the
      // host element itself rather than rebuilt with it — writing the same
      // value is a no-op, so a data-only re-render still cannot replay the
      // route-enter keyframe.
      if (routeEl.className !== routeHostClass) routeEl.className = routeHostClass;
      if (routeEl.dataset && routeEl.dataset.nav !== navFlag) routeEl.dataset.nav = navFlag;
      if (commitHost(routeEl, routeInnerHtml)) _wroteAnything = true;
    }
  }
  if (wantRoute && commitHost(_routeOverlayHostEl, routeOverlayLayer)) _wroteAnything = true;
  for (const [hostEl, html] of _overlayCommits) {
    if (commitHost(hostEl, html)) _wroteAnything = true;
  }
  // U-LC1 RESCUE · the palette is mounted OUTSIDE `#app`, immediately after the
  // swap and BEFORE __syncOverlayModality() below, so the modality/focus
  // stamping still sees the dialog on the same synchronous pass it always did.
  // Everything that reaches this surface — the delegated click/input/change
  // dispatchers, `isBackdropEcho`, overlay-modality's `document.querySelector`
  // controllers, the transient family's `_q('.pal-dialog')` — is document-wide,
  // so nothing about its behaviour changes; only its lifetime does.
  // Two surfaces already mount outside `#app` and own their own patching
  // (the palette here and the status rail below). They belong
  // to the OVERLAYS region on the same reasoning as their in-`#app` siblings,
  // and are skipped by a commit that did not ask for it.
  if (wantOverlays) mountPaletteSurface(commandPaletteHtmlStr);
  // Stamp covering overlays before any restore pass can move focus back to the
  // opener.  This is synchronous by design: at 200–400% zoom the first paint
  // is also the first keyboard observation point, and waiting for the
  // MutationObserver leaves a dialog with no focus entry/trap for that turn.
  try { __syncOverlayModality(); } catch (_) { /* focus is an enhancement */ }
  // Reunite any harvested islands with their fresh placeholders. Must run
  // BEFORE applyRestore() so scroll/focus restoration below operates on the
  // final composed DOM (an adopted island node stays a stable target for
  // restoreFocus's selector match). See core/islands.js for the full
  // freshness-hash reconciliation contract (R1) and orphan-discard (R2).
  for (const [regionEl, token] of _islandTokens) adoptIslands(regionEl, token);
  // A narrow top bar shows the selected range tab (ruling R140).
  if (wantChrome) { try { _revealScopeTab(null); } catch (_) { /* layout only */ } }
  // A cut toolbar title carries a tip with the whole title (SHARED-F4).
  if (wantChrome) { try { syncTitleTip(document); } catch (_) { /* layout only */ } }
  // LF-1: the scrape-progress card mounts in the same shared status-rail root
  // as the toast stack (core/toast.js), outside #app, so it survives this
  // innerHTML swap and its width-transition has a real FROM value to animate
  // between coalesced ticks (scheduleStepRerender / scheduleActivityRefresh).
  if (wantOverlays) updateScrapeStatusRail(buildScrapeRailVM(state.activity.data, state.scrapeSteps, state.scrapeTiming));
  // Commit the new route to scroll-keeper so subsequent same-route renders
  // see the correct _lastRoute value.
  commitRoute(incomingRoute);

  // U23 · post-commit bookkeeping. The stale flag lives on the LIVE host only
  // (never in the markup), so the settle paint's string diff is unaffected and
  // an unchanged screen is still not rewritten.
  if (wantRoute) {
    const routeHost = document.getElementById('sa-route');
    if (routeHost) {
      if (_staleRoutePaint) {
        routeHost.setAttribute('data-stale', '');
        routeHost.setAttribute('aria-busy', 'true');
      } else if (routeHost.hasAttribute('data-stale')) {
        routeHost.removeAttribute('data-stale');
        routeHost.removeAttribute('aria-busy');
      }
      if (_navVtRoute === state.route) routeHost.setAttribute('data-vt-entrance', '');
      else if (routeHost.hasAttribute('data-vt-entrance')) routeHost.removeAttribute('data-vt-entrance');
    }
    if (navTimer.active) navTimer.paint({ meaningful: !isPlaceholderHtml(routeInnerHtml), cached: _staleRoutePaint });
    _lastCommitIdentity = snapshotIdentity(state);
    _lastCommitNavKey = _routeKey;
  }

  // ── Restore scroll + focus after layout settles ───────────────────────
  // We restore TWICE: synchronously right after the innerHTML swap (so the
  // user never sees a flash of scrollTop=0), then again in two rAFs to
  // survive any async sub-renders queued by promises that resolved during
  // the work that triggered this render.
  const applyRestore = () => {
    // Primary .content scroll (via scroll-keeper.js).
    applyAfterRender(targetY);
    // Inner-container scrollTops (any element tagged with
    // data-scroll-preserve) — survives route changes because the key is
    // the data attribute, not the route.
    try {
      for (const el of document.querySelectorAll('[data-scroll-preserve]')) {
        const id = el.dataset?.scrollPreserve;
        const saved = id ? innerSnap.containers[id] : null;
        if (saved == null) continue;
        if (typeof saved === 'number') {
          el.scrollTop = saved;
        } else {
          el.scrollTop = saved.top || 0;
          el.scrollLeft = saved.left || 0;
        }
      }
    } catch (_) { /* DOM unavailable */ }
    // Best-effort focus restoration — only on same-route re-renders.
    // preventScroll: true keeps the newly-restored scrollTop intact.
    restoreFocus(focusSel);
    // A11y (ACCESSIBILITY-AUDIT.md §2.2 BLOCKER): on a REAL route change (not
    // a same-route data re-render), move focus to the new screen's heading or
    // the <main> landmark so screen-reader/keyboard users land somewhere
    // meaningful instead of <body>. No-op when sameRoute is true — restoreFocus
    // above already owns same-route focus preservation, and this must not
    // fight it or steal focus during a mid-interaction re-render.
    moveFocusOnRouteChange(sameRoute);
    // A covering Activity sheet or narrow Journal sheet owns focus as soon as
    // it opens.  The generic same-route restore above quite correctly restores
    // the opener for ordinary re-renders, but that is the wrong destination
    // while a modal is present.  Keep the assertion idempotent so Tab can move
    // through the live ring and background renders cannot steal it back.
    try {
      const active = document.activeElement;
      const inActivity = active && typeof active.closest === 'function' && active.closest('.activity-panel');
      const inJournal = active && typeof active.closest === 'function' && active.closest('.jr-panel[aria-modal="true"]');
      if (state.activity.open && !inActivity) {
        const title = document.querySelector('.activity-panel .activity-head-title');
        if (title && typeof title.focus === 'function') title.focus({ preventScroll: true });
      } else if (state.journalOpen && !inJournal) {
        const title = document.querySelector('.jr-panel[aria-modal="true"] #jr-title');
        if (title && typeof title.focus === 'function') title.focus({ preventScroll: true });
      } else {
        // Status's Backups / Storage / Diagnostics sheet (2026-10-01, esc-link
        // rev1 M2): the same-route restore above puts focus back on the row
        // button that opened it, so the sheet's own one-frame focusFirstIn
        // loses; assert it here, on every replay, while focus is outside.
        const sheet = state.route === 'status' ? document.querySelector('.sta-sheet[role="dialog"]') : null;
        if (sheet && !(active && typeof active.closest === 'function' && active.closest('.sta-sheet'))) {
          const first = focusablesIn(sheet)[0];
          if (first && typeof first.focus === 'function') first.focus({ preventScroll: true });
        }
      }
    } catch (_) { /* overlay focus is best-effort; rendering must continue */ }
    // EX-11: re-show the pre-render reading when the cursor never left it. A
    // no-op on a route change, on a chart that changed shape, and whenever the
    // pointer has moved off a linechart — it restores the SAME series at the SAME
    // point or nothing at all.
    restoreTooltipAfterRender();
    // ── A292 — THE PALETTE OWNS FOCUS WHILE IT IS OPEN ────────────────────
    // ⌘K used to focus `#sa-palette-search` from a SINGLE rAF scheduled by the
    // keydown handler, which lost the race against THIS function's own
    // double-rAF replay: `restoreFocus(focusSel)` above re-focuses whatever was
    // focused BEFORE the render (at boot that is `#main-content`, which
    // moveFocusOnRouteChange put there), and it runs after the hotkey's rAF.
    // Focus is therefore asserted HERE — inside the same pass that would
    // otherwise take it away, so it lands on the synchronous restore AND on
    // every rAF replay. Not a steal: it is skipped whenever focus is already
    // somewhere inside the dialog (a Tab onto a result row, the input itself).
    if (state.palette && state.palette.open) {
      try {
        const active = document.activeElement;
        const inDialog = active && typeof active.closest === 'function' && active.closest('.pal-dialog');
        if (!inDialog) {
          const input = document.getElementById(PALETTE_INPUT_ID);
          if (input) {
            input.focus({ preventScroll: true });
            const n = input.value ? input.value.length : 0;
            if (typeof input.setSelectionRange === 'function') input.setSelectionRange(n, n);
          }
        }
        // ── NEW-2 ROUND 2 · aria-activedescendant IS WRITTEN IMPERATIVELY ──
        // THE TRAP, named so the next author does not re-trust the string.
        // command-palette.js:315 emits the CORRECT `aria-activedescendant` in
        // the rendered HTML, and a test that asserts the returned string is
        // green — but the attribute never changes in the LIVE DOM. The focus
        // island (core/islands.js:664-668) re-adopts the PARKED live input in
        // place of the freshly-parsed one, precisely so the value, caret and
        // selection survive the render. Everything else about that node
        // survives too, including the attributes it was rendered with when
        // focus first landed on it. The MutationObserver proof: zero mutations
        // on the input across an arrow step, while a JS property tagged onto
        // the node survives the render — same node, stale attributes.
        //
        // So the string is not the authority for this attribute; the live node
        // is, and something has to write it. THIS is the place: applyRestore
        // runs on the synchronous restore AND on every double-rAF replay, and
        // it is where the live input is already in hand. Deliberately OUTSIDE
        // the `!inDialog` branch above — while a user is arrowing, focus IS in
        // the dialog, which is exactly when the attribute must keep moving.
        //
        // NOT fixed in core/islands.js. A generic attribute-sync there would
        // have to decide, for every island kind, which attributes are "live
        // state" and which are the very state the re-adoption exists to
        // preserve — unknown blast radius across every focused field in the
        // app. The narrow writer is the honest fix; the generic gap is logged.
        const liveInput = document.getElementById(PALETTE_INPUT_ID);
        if (liveInput && typeof liveInput.setAttribute === 'function') {
          // The row the paint actually marked. command-palette.js clamps
          // `activeIndex` into range at render time (:277) before deriving
          // `activeId` (:289), so a state index that has run past the end of a
          // filtered list would name a row that does not exist. Reading the id
          // from state and CONFIRMING it against the live listbox keeps the
          // attribute and the highlight from ever disagreeing.
          const wanted = `pal-opt-${Math.max(0, state.palette.activeIndex || 0)}`;
          let row = document.getElementById(wanted);
          if (!row) row = document.querySelector('.pal-listbox .pal-item[aria-selected="true"]');
          if (row && row.id) liveInput.setAttribute('aria-activedescendant', row.id);
          else if (typeof liveInput.removeAttribute === 'function') {
            // No active row at all (an empty result set). An
            // aria-activedescendant pointing at nothing is worse than none.
            liveInput.removeAttribute('aria-activedescendant');
          }
        }
      } catch (_) { /* not focusable in this environment */ }
    }
    // ── B-5 — THE `?` SHEET OWNS FOCUS WHILE IT IS OPEN ───────────────────
    // The sheet's twin of A292 above, and it is needed for exactly the same
    // reason. U5.9 wires focus ENTRY at the arrival's travel start
    // (_transientAfterRender's materializeIn onStart → TRANSIENT_SURFACES[2]
    // .focusIn → `#sheet-title`), which fires ONCE. `applyRestore` then runs
    // again on the double-rAF replay below and `restoreFocus(focusSel)` puts
    // focus back on whatever was focused BEFORE the render — for the sheet
    // that is whatever the previous surface's opener restore last left behind,
    // which is why the observed landing spot varied. The dialog opened with
    // its title never announced.
    //
    // Asserted HERE rather than by hardening the entry, so it lands on the
    // synchronous restore AND on every replay — the same shape and the same
    // ordering the palette's input already relies on.
    //
    // NOT a steal, on the same terms as A292: skipped whenever focus is
    // already inside the sheet, so Tab off the heading onto the ✕ survives
    // every subsequent repaint. core/overlay-modality.js and
    // components/dialog-focus.js are untouched — this is the wiring's job,
    // not the trap's.
    if (state.shortcutSheetOpen) {
      try {
        const active = document.activeElement;
        const inSheet = active && typeof active.closest === 'function' && active.closest('.sheet-dialog');
        if (!inSheet) {
          const title = document.getElementById('sheet-title');
          if (title) title.focus({ preventScroll: true });
        }
      } catch (_) { /* not focusable in this environment */ }
    }
    // CLOSE EDGE of the same mechanism (W3 LIVE-QA). The palette's three close
    // paths — Escape, a result activation that stays put, and an outside click
    // on `.pal-overlay` — all funnel through closePalette() + a repaint, so
    // this ONE place covers all three rather than three hand-kept call sites.
    //
    // Gated on `sameRoute`: when the activated result NAVIGATES,
    // moveFocusOnRouteChange() above has already put focus on the new screen's
    // heading, which is where a keyboard user belongs — yanking it back to the
    // topbar would be the worse behaviour, not the better one.
    //
    // restoreOpener() is honestly no-op when the recorded opener is gone (or
    // was never recordable — an anonymous node, or <body> at boot), so the
    // search capsule is the named fallback rather than <body>.
    //
    // ── B-5 ROUND 2 · …UNLESS THE SHEET IS WHAT SUPERSEDED IT ─────────────
    // `?` while the palette is open is a HANDOFF, not a dismissal: the sheet
    // opens, toggleShortcutSheet() closes the palette to keep the single-open
    // invariant, and this branch then fired on the same pass — restoring the
    // palette's opener (the topbar search capsule) and yanking focus straight
    // back off the `#sheet-title` the block above had just asserted. The live
    // trace measured the whole round trip inside 1ms: title focused, title
    // lost. Gated on `!state.shortcutSheetOpen`, the opener restore is what it
    // was designed to be — the CLOSE edge of a palette that closed with
    // nothing taking its place. The clean-route path (palette closes, no
    // sheet) is untouched and still restores the capsule.
    if (_paletteClosing && sameRoute && !state.shortcutSheetOpen) _restorePaletteOpener();
    // ── A298 — RE-SETTLE THE CHROME'S SCROLL STATE AFTER EVERY RENDER ─────
    // `#scrimtop` is part of the shell template, so every `#app.innerHTML`
    // swap recreates it WITHOUT the inline opacity the scroll engine wrote,
    // while `html[data-scrolled]` lives on <html> and survives the swap
    // unchanged. A route change scrolls the new `.content` back to 0 but fires
    // no scroll event, so the two halves of one effect disagreed: tinted
    // capsules (data-scrolled="1") over an absent dim. One idempotent pass
    // over the CURRENT scroller settles both. It is the same function the
    // scroll listener calls — no second scroll mechanism.
    try { applyScrollFrame(currentScrollTop()); } catch (_) { /* chrome must never fail a render */ }
  };
  // ── THE POST-COMMIT PASSES, RE-HOMED PER REGION (154-4/154-6 B1) ────────
  // Scroll restore, the transient family's material, the glass scan and the
  // liquid indicator all exist to repair state that an innerHTML write threw
  // away, and all four force style/layout. When NOTHING was written they have
  // nothing to repair, and running them anyway is precisely the idle cost this
  // unit exists to remove — a 1 Hz tick that changes no markup must not run a
  // scroll restore that can fight the reader, nor a getBoundingClientRect
  // sweep over every registered tablist.
  //
  // `wantOverlays` is included because three overlay surfaces patch themselves
  // outside `#app` (palette, post drawer, status rail) and cannot report a
  // write back here; a pass that touched them still owes the repair.
  const _didCommit = _wroteAnything || wantOverlays;
  // 154-6 A1, re-homed: drop registry entries whose node this commit destroyed
  // and KEEP every entry whose node a clean region left standing.
  pruneDetachedCoverSlots();
  if (_didCommit) {
    // Immediate restore — DOM has the new .content element; scrollHeight is
    // already available because layout is synchronous when read.
    applyRestore();
    // U5.9 · mount the transient family's material on the nodes this swap just
    // built, and start the arrival travel for anything that opened. AFTER
    // applyRestore so the arrival's focus entry is the last word on focus, the
    // same ordering A292 already relies on for the palette's input.
    _transientAfterRender();
    // ── U6.6 · THE ROUTE-BODY GLASS SCAN ────────────────────────────────────
    // Until this line, glassScan() ran from exactly two places — the shell's
    // adopt burst (layout/chrome-actions.js:88) and _transientAfterRender()
    // above, which returns early unless a palette/sheet/panel is open. Both are
    // CHROME hooks, so a `.lg[data-glass]` element rendered by the ROUTER was
    // never mounted at all: `.lg` declares `background: transparent`, so it
    // shipped as a see-through box. U6.6's three subnav capsules are the first
    // route-body consumers of the material and would have hit that trap head-on.
    //
    // SYNCHRONOUS, NOT DEFERRED, for the reason _transientAfterRender() states
    // in its own header: a scan one frame late is a frame of unpainted surface.
    // Idempotent — glassScan() skips anything already mounted (`dataset.lgId`)
    // and this is the same call the two existing hooks make, not a second
    // mechanism. It also finally GARBAGE-COLLECTS on navigation: the scan's own
    // sweep drops records whose element left the DOM, and a route swap is
    // precisely when that happens.
    //
    // BUDGET. Each capsule is roughly 300x44 = 1.0% of a 1440x900 viewport
    // against CAP_AREA's 25% chrome-plane cap, and only ONE route is mounted at a
    // time, so the three never co-exist. Content is the only screen that can show
    // two (the section switch renders only while a post is open), and 2% is still
    // an order of magnitude inside the cap. Nothing here is `.lg--sheet`, so the
    // transient plane's separate cap is untouched.
    try { glassScan(); } catch (_) { /* the route must render without the material */ }
    try { syncGlassPilot(); } catch (_) { /* the pilot falls back to the glass.js plate */ }
    // U6.1 · the liquid tab indicator. Synchronous and BEFORE this frame paints,
    // so the fresh `.tab-liquid` node the swap just built is already carrying the
    // right transform — a travel started by the click that caused this render
    // simply continues onto the new node. Self-installing (its one delegated
    // click listener and the resize hook mount on first call), idempotent, and a
    // no-op without a document.
    //
    // The indicator's activation is a visual transaction, not a route-data
    // transaction. It re-binds its last presented edge pair to this fresh node
    // synchronously, then starts or re-targets before the frame can paint.
    syncLiquidIndicator();
    // Rail Q: the sidebar swapping between the app nav and Settings' list slides.
    syncSidebarMode();
    // Belt-and-suspenders for layout that takes more than one frame to
    // settle (e.g. async-loaded thumbnails extending the content height).
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => requestAnimationFrame(applyRestore));
    }
  }
  // U5.9 · the route this paint actually put on screen. The dismissal
  // classification reads it to tell "the palette closed" from "the palette
  // closed BECAUSE we are navigating", and it must only move on a completed
  // paint — a frame skipped for a travel has not changed what is on screen.
  _lastPaintedRoute = incomingRoute;
  // G-AMB (§2.3): the ambient follows the route's subject. Cheap when nothing
  // changed (same key → no-op); the wells read is async and never blocks paint.
  _syncAmbientForRoute();
  _booted = true;
  };
}

// ── w1d integration — THE AMBIENT'S SUBJECT, BY ROUTE (DESIGN-1.6 §2.3) ──────
// (1) the release page → that release's cover wells (cover:wells, keyed by
// RELEASE id); (2) an artist-scoped screen → the artist's stable identity pair;
// (3) org screens → org wells. A subject whose wells cannot be read (no cached
// cover, no measurable release, the channel absent) is the org subject — never
// a guessed colour. Stale answers (the route moved on) are dropped.
const _coverWellsCache = new Map(); // releaseId → wells[] | null
let _ambientWanted = null;

async function _coverWells(releaseId) {
  if (_coverWellsCache.has(releaseId)) return _coverWellsCache.get(releaseId);
  const bridge = coverWellsBridge();
  if (!bridge) return null;
  let wells = null;
  try { wells = await bridge(releaseId); } catch (_) { wells = null; }
  // A miss is not cached: the cover may be cached by the next paint of it.
  if (wells) _coverWellsCache.set(releaseId, wells);
  return wells;
}

// The artist's identity pair: chosen once from the "latest released and
// measurable" release (release-resolver), then stored and reused (never
// re-derived on its own). At most IDENTITY_CANDIDATE_CAP detail reads, once
// per artist per Mac.
const _identityInFlight = new Map();
async function _identityWells(artistId) {
  const stored = loadIdentityPair(artistId);
  if (stored !== undefined) {
    if (stored.wells) return stored.wells;
    if (stored.releaseId == null) return null;
  }
  if (_identityInFlight.has(artistId)) return _identityInFlight.get(artistId);
  const job = (async () => {
    const api = typeof window !== 'undefined' ? window.api : null;
    const disco = api && api.v2 && api.v2.discography;
    if (!disco || typeof disco.load !== 'function' || typeof disco.releaseDetail !== 'function' || !coverWellsBridge()) return null;
    let releaseId = stored && stored.releaseId ? stored.releaseId : null;
    if (!releaseId) {
      let raw = null;
      try { raw = await disco.load(artistId); } catch (_) { raw = null; }
      const asOf = new Date().toISOString().slice(0, 10);
      const cands = identityCandidates(raw && raw.releases, asOf);
      const rows = [];
      for (const r of cands) {
        let d = null;
        try { d = await disco.releaseDetail(artistId, r.id); } catch (_) { d = null; }
        rows.push({ id: r.id, title: r.title, releaseDate: r.releaseDate, ...captureSpan(d && d.history) });
      }
      const pick = resolveLatestMeasurableRelease(rows, { asOf });
      if (!raw) return null; // unreadable: decide nothing, store nothing
      releaseId = pick ? String(pick.id) : null;
      if (!releaseId) { saveIdentityPair(artistId, { releaseId: null, wells: null, at: asOf }); return null; }
    }
    const wells = await _coverWells(releaseId);
    // Store the choice even before its cover is cached, so it never drifts.
    saveIdentityPair(artistId, { releaseId, wells, at: new Date().toISOString().slice(0, 10) });
    return wells;
  })().finally(() => _identityInFlight.delete(artistId));
  _identityInFlight.set(artistId, job);
  return job;
}

function _syncAmbientForRoute() {
  const want = ambientSubjectFor({
    route: state.route,
    musicSection: state.musicSection,
    currentReleaseId: state.currentReleaseId,
    activeArtistId: state.activeArtistId,
  });
  if (_ambientWanted && _ambientWanted.key === want.key) return;
  _ambientWanted = want;
  if (want.kind === 'org') { setAmbientSubject(null); return; }
  const read = want.kind === 'release' ? _coverWells(want.releaseId) : _identityWells(want.artistId);
  Promise.resolve(read).then((wells) => {
    if (!_ambientWanted || _ambientWanted.key !== want.key) return; // the route moved on
    if (wells && wells.length) setAmbientSubject({ kind: want.kind, key: want.key, wells });
    else if (getAmbientSubject().kind !== 'org') setAmbientSubject(null);
  }).catch(() => {});
}

async function loadPostComments(post) {
  if (!post || !post.platform) return [];
  const accountId = state.activeArtistId;
  if (!accountId) return [];
  try {
    const snapshot = await window.api.comments.loadPlatform(accountId, post.platform);
    const posts = snapshot?.posts || [];
    const ext = post.externalPostId ? String(post.externalPostId) : null;
    const match = posts.find((p) => {
      if (ext && (String(p.shortcode || '') === ext || String(p.id || '') === ext)) return true;
      if (post.url && p.url && String(p.url) === String(post.url)) return true;
      return false;
    });
    const list = Array.isArray(match?.comments) ? match.comments : [];
    return list.slice(0, 20).map((c) => ({
      user: c.user || '',
      text: c.text || '',
      likes: Number(c.likes || 0),
      date: c.date || null,
      replies: Number(c.replies || 0),
    }));
  } catch (_) {
    return [];
  }
}

// D-18: findPostById() removed — only called from the legacy open-post-detail
// drawer block which was also removed per D-18. The registry handler in
// screens/content/post/handlers.js (relocated at S6-C5 from the former
// screens/post-detail/handlers.js) loads the post by id directly via the VM.

function getCreativeConfigSnapshot() {
  const s = state.settings || {};
  return {
    enabled: s.creativeAnalysisEnabled === true,
    autoQueue: s.creativeAnalysisAutoQueue === true,
    mode: 'fast-creative-tab',
    model: 'gemma4:e4b',
  };
}

async function loadCreativeStateForPost(post) {
  const id = Number(post && post.id);
  if (!Number.isInteger(id) || id <= 0) return null;
  if (!window.api?.creative?.getForPost) return null;
  try {
    const res = await window.api.creative.getForPost(id);
    return res || null;
  } catch (_) {
    return null;
  }
}

// Pulls the first-frame data URL out of a creative-state payload, if present.
// The read model returns `{ analysis, activeJob, lastJob, visualAsset }` —
// only `visualAsset.dataUrl` is interesting to the renderer.
function _creativeThumbnailDataUrl(creative) {
  const url = creative && creative.visualAsset && creative.visualAsset.dataUrl;
  return typeof url === 'string' && url ? url : null;
}

// Drops a thumbnail data URL onto the lightweight per-post map used for
// dashboard chip rendering. Idempotent — does nothing if the slot already has
// the same URL.
function _mergeCreativeThumbIntoMap(postId, dataUrl) {
  const id = Number(postId);
  if (!Number.isInteger(id) || id <= 0 || !dataUrl) return;
  const prev = state.creativeByPostId[id] || {};
  if (prev.thumbnailDataUrl === dataUrl) return;
  state.creativeByPostId = {
    ...state.creativeByPostId,
    [id]: { ...prev, thumbnailDataUrl: dataUrl },
  };
}

// perf-17 (owner 2026-10-12: the Audience scope menu stayed open, floating
// over the next page). A <details> pop-up menu is DOM state the string render
// never carries, so nothing closed it when the page under it changed. Every
// load-carrying change — a route, an artist or name switch, a filter — closes
// every open pop-up menu first. Disclosures that are not menus (an ⓘ, a
// "show more") are left as they are.
function closeTransientMenus() {
  if (typeof document === 'undefined' || typeof document.querySelectorAll !== 'function') return;
  const open = document.querySelectorAll('details[open]');
  for (let i = 0; i < open.length; i += 1) {
    const d = open[i];
    if (d.querySelector(':scope > [role="menu"], :scope > summary[aria-haspopup]')) d.open = false;
  }
}

async function rerenderWithLoad() {
  closeTransientMenus();
  // w2a1i: a route that left Explore drops Audience's stale section hash.
  _clearStaleExploreHash();
  // The boot screen is reserved for FIRST paint only. Once a real screen is
  // mounted, in-place reloads (every sort/filter/toggle handler calls this)
  // keep the current screen rendered — stale-while-revalidate — instead of
  // flashing the global "Loading workspace…" card for the IPC round-trip.
  // The immediate render() below still reflects whatever UI state the
  // handler just mutated (active pill, sort arrow, popover), so controls
  // respond instantly; the data swaps in on the finally-render. Screens with
  // a per-route loading flag (trendsLoading/exportLoading) paint their own
  // skeletons on any mid-load render (e.g. an activity tick).
  if (!_booted) {
    state.loading = true;
  }
  state.routeLoading = true;
  // 154-4/154-6 B1 · THE ACTIVATION PAINT JOINS THE FRAME.
  //
  // This was a synchronous full render, and it is half of the "3–7 rebuilds
  // per nav click" measurement: the click painted the whole document once for
  // the active pill, and `renderAfterLiquidTravel()` below painted it again
  // for the data. Requesting instead of committing lets both settle into ONE
  // rAF commit whenever the route load resolves inside the same frame (a warm
  // cache, an already-loaded VM), and still gives the user their instant
  // activation feedback — a rAF commit lands BEFORE the browser paints, so
  // nothing is deferred by so much as a visible frame.
  //
  // FIRST PAINT STAYS SYNCHRONOUS. `!_booted` means the boot card is what is
  // on screen; that one commits now, because deferring the very first frame is
  // a visible delay rather than a coalesced one.
  //
  // 154-6 B2 · AND IT IS ONE NAVIGATION, SO IT IS ONE FRESHNESS. Opened before
  // the activation paint and closed after the settle paint, so both report the
  // same `data-nav`/`.view-enter` and a warm route's settle paint diffs clean
  // instead of rewriting the whole shell for thirteen bytes. Non-navigation
  // reloads (filters, sorts, "load more" — all of which land here too) never
  // latch: they never see `sameRoute === false`.
  // U23 · navigation timing. A burst that lands on a different screen (or a
  // different detail) is a navigation; `sa:nav:ttfp` / `sa:nav:ttc` measure it.
  const _navKey = routeCacheKey(state);
  if (_booted && _navKey && _lastCommitIdentity
    && _navKey !== _lastCommittedNavKey()) navTimer.start(_navKey);
  // U23 · MORPH HOLD. A card→detail morph should land on the real header, not
  // on a skeleton, so its activation paint may wait for the load — never more
  // than MORPH_HOLD_MS (the press state has already acknowledged the tap). The
  // hold itself is enforced in _commitRender(); this only opens it.
  if (_booted && transitionsEnabled()) {
    const plan = planTransition(_lastCommitIdentity, snapshotIdentity(state), { userIntent: peekUserIntent() });
    if (plan && plan.kind === 'morph') _morphHoldUntil = Date.now() + MORPH_HOLD_MS;
  }
  _settledNavKey = null;
  const _loadArtist = state.activeArtistId;
  openNavPaintWindow();
  if (!_booted) render();
  else requestRender(ALL_REGIONS);
  const _readRoute = state.route;
  try {
    await loadRouteData();
    if (state.activeArtistId === _loadArtist) _settledNavKey = routeCacheKey(state);
    // w1d (1.1a spine) — THE TYPED ROUTE READ, stamped with its artist. A
    // read that finished after the artist changed is 'superseded' (the newer
    // switch runs its own load), never shown as the new artist's.
    state.routeRead = state.activeArtistId === _loadArtist
      ? { status: 'ok', route: _readRoute, artistId: _loadArtist }
      : { status: 'superseded', route: _readRoute, artistId: _loadArtist };
    // Refresh the notify-bell rows on each navigation so the badge+popover
    // stay current after a capture/findings pass. Non-blocking: failure
    // leaves them at their last-known rows, never throws. A re-render (any
    // subsequent navigation, activity tick, etc.) is what actually paints the
    // fresh count — same lazy-refresh posture the pre-existing
    // notifications-count refresh this replaces already had.
    refreshNotifyBell().catch(() => {});
  } catch (error) {
    // A rejected route load must never leave the boot/loading screen frozen.
    // Surface the failure as an error toast and fall through to the finally
    // so loading is always cleared and the UI becomes interactive again.
    console.error('Route load failed', error);
    // w1d: a failed read is typed — 'refused' when the main process said no,
    // else 'unavailable' — and the SECTION says so with a Retry
    // (layout/shell.js .route-read) instead of a toast that disappears.
    const code = error && (error.code || error.name) ? String(error.code || error.name) : '';
    const refused = /refus|forbid|denied|E_ROLE|E_PERM/i.test(code) || (error && error.refused === true);
    state.routeRead = { status: refused ? 'refused' : 'unavailable', route: _readRoute, artistId: _loadArtist };
  } finally {
    state.loading = false;
    state.routeLoading = false;
    persistState();
    // The window must survive the settle paint below and close after it —
    // closing first would make that paint disagree with the activation paint
    // it is settling, which IS the defect. `try/finally` so a throwing render
    // can never strand the latch open (a stranded latch would keep reporting
    // 'fresh' for that route on every later commit).
    try {
      // The activation-time paint above has already happened. If that paint
      // started an indicator travel, defer only this final data commit until
      // its bounded presentation window ends; rendering here would replace the
      // live node and can force a visible frame gap. Non-navigation reloads
      // and an inactive indicator still commit synchronously.
      await renderAfterLiquidTravel();
    } finally {
      closeNavPaintWindow();
    }
  }
}

// perf U3: the settle paint commits as soon as the load lands. It used to wait
// (travelDeferredTick, up to 5 × 90 ms) for the sidebar marker to finish
// travelling, because that paint rewrote `#sa-chrome` and with it the marker
// node. A navigation no longer rewrites the chrome (planChromePatch), and a
// chrome write that does happen re-binds a running travel to the fresh node
// (liquid-indicator.js syncOne), so the wait only delayed the real screen —
// measured ~330 ms on every Releases visit.
function renderAfterLiquidTravel() {
  render();
  return Promise.resolve();
}

// S3-T4: shiftCalendarMonth (dead code even before this swap — fully
// superseded by screens/calendar/handlers.js's own shiftMonth(), never
// called from anywhere in this file) removed along with the retired
// Calendar screen. Timeline's month-mode paging equivalent is
// screens/timeline/handlers.js's 'timeline-month-page' action (pageMonth()).

// HARD-021/HARD-022: reset every per-scope VIEW-UI field (filters, sorts,
// pagination, expand/collapse, in-progress forms/modals) to its declared
// default. Called on both artist switch ('select-artist') and persona switch
// ('persona-set') — either one changes the data SCOPE, and stale UI state left
// over from the old scope (a filter picked for artist A, a modal mid-draft
// under persona X) must never silently carry into the new scope.
// Does NOT touch artist-identity fields (selectedPersonaId, personaOptions,
// personas, the VM fields nulled by loadRouteData) — those are owned by the
// caller (select-artist resets identity; persona-set only changes
// selectedPersonaId itself and leaves the rest of identity alone).
function resetScopedViewState(state) {
  // Posts list filters + "Load more" pagination.
  state.postsFilter = { platform: [], type: null, sort: 'recent', range: 0 };
  state.postsLoadedOffset = 0;
  state.postsAccumulated = null;
  // Scrapers: Facebook manual-override inline form.
  state.fbManual = null;
  // Export screen state + composed VM.
  state.export = null;
  state.exportState = { mode: 'report', include: ['Reach', 'Platforms', 'Top posts', 'Releases', 'Playlisting', 'Audience', 'Milestones'], format: 0, ssFormat: 0, activeSheet: null, weekOffset: 0 };
  // Scrapers VM + per-platform collapse flags.
  state.scrapers = null;
  state.scrapersCollapsed = {};
  // Discography sort + manual album/EP grouping expand state.
  state.discographySort = 'streams';
  state.discographyExpandedGroups = {};
  // Health screen state. Workspace-level VM, but the filter/limit/check UI is
  // still per-visit state that must not leak scope to scope.
  state.healthFilter = 'all';
  state.healthLimit = 100;
  state.healthCheck = null;
  state.healthCheckRunning = false;
  state.healthTechOpen = new Set();
  // HARD-021: Playlisting — filters/sort/pagination/view-mode.
  state.playlistingFilter = { status: '', platform: '', track: '', window: 'all', search: '' };
  state.playlistingSort = { key: 'date', dir: 'desc' };
  state.playlistingPage = 0;
  state.playlistingRowsPerPage = 15;
  state.playlistingViewMode = 'rows';
  state.playlistingFunnelPlatform = '';
  state.playlistingBySongPlatform = '';
  state.playlistingSongsExpanded = false;
  // HARD-021: Log-Pitch modal MUST close + its draft MUST clear on switch — a
  // pitch can never be logged under the wrong artist/persona scope.
  state.playlistingLogPitchOpen = false;
  state.playlistingLogPitchDraft = {};
  state.playlistingLogPitchBusy = false;
  state.playlistingLogPitchError = '';
  // W-INT-1: a drill path is scoped to whatever artist's data it was built
  // from (a release id, a per-platform breakdown) — same posture as every
  // other per-visit UI state above, it must not leak scope to scope.
  state.drillStack = [];
}

// U16 (2026-09-24 optimize-16): the sidebar's Audience · Ask · Reports rows
// are `data-action="route" data-route="explore" data-seg="…"` links. Run from
// the 'route' branch's afterClear hook (after navigateTo's clear block, before
// the load) — the same seed the palette's `seg` entries write
// (components/command-palette.js). Explore's own load() still validates the
// segment (isSegmentEnabled) and falls back to its default seat, so an
// unknown value cannot strand the reader.
function _seedExploreSegment(target) {
  if (state.route === 'explore' && target && target.dataset && target.dataset.seg) {
    state.exploreSeg = target.dataset.seg;
  }
}

async function handleAction(target, eventType = 'click') {
  const action = target.dataset.action;
  if (!action) return;

  // U4.2 LEDGER · SKIP LINK. Moves focus to the <main> landmark the shell
  // already renders with tabindex="-1" (layout/shell.js). preventScroll is
  // deliberate: the user asked to move FOCUS past the chrome, not to jump the
  // scroller, and several routes own their own scroll position.
  if (action === 'skip-to-main') {
    const main = document.getElementById('main-content');
    if (main) main.focus({ preventScroll: true });
    return;
  }

  if (action === 'toggle-theme') {
    // w1d: through the ONE theme path (store, apply, re-assert the motion /
    // density vars, one `sa:theme-changed` event).
    applyThemeChoice(themeChoiceOf(toggleTheme(state.theme)));
    render();
    return;
  }

  // TOPBAR UNIT (overnight-shell unit 1, TASK 1C): the 'toggle-rail' action
  // (the old sidebar footer chevron) is REMOVED here — layout/shell.js no
  // longer emits any `data-action="toggle-rail"` element (the topbar markup
  // rewrite deleted the sidebar footer + its nav-label clip machinery
  // wholesale; grep-verified zero remaining emitters anywhere under
  // renderer/social/**, only stale references in tests/nav-rail-collapse.test.js
  // and a settings/appearance.js comment). Per this unit's brief: remove the
  // dead ACTION only, leave the STATE alone — `state.profile.ui.navCollapsed`
  // and `applyProfile()`'s `html[data-rail]` write are untouched, because
  // Settings → Appearance's OWN independent `appearance-toggle-nav-collapsed`
  // action (screens/settings/appearance.js) still reads/writes the exact same
  // field and is out of this unit's file ownership. tests/nav-rail-collapse.test.js
  // asserts against this now-deleted block by source-scraping app.js
  // (`APP_JS.match(/if \(action === 'toggle-rail'\).../)`) — those specific
  // assertions go red as a direct, expected consequence (same "unit 1 retires
  // the sidebar" category as the 16 other new failures the markup agent's own
  // report already logged), not a regression to fix here; the whole file
  // covers a mechanic this redesign retires and is a later sweep's job.

  // NOTE: the theme-panel drawer was retired (D4). Settings → Appearance owns
  // every theme control now (mode/preset/card-style/custom hue+chroma) via the
  // registered appearance-set-* / theme-set-preset handlers — the dispatcher
  // consults the registry first, so those win. The sidebar footer 'toggle-theme'
  // quick toggle above stays.

  // U16 (2026-09-24 optimize-16): the sidebar collapse toggle (and ⌘\ —
  // the keydown branch clicks this same button). The preference is the one
  // S8-NAV-COLLAPSE-SPEC already persisted — profile.ui.navCollapsed →
  // html[data-rail], written by applyProfile() (which also saves it) — so the
  // choice survives a relaunch and paints on the first frame. Nothing new is
  // stored anywhere.
  if (action === 'sidebar-toggle') {
    const profile = state.profile || {};
    const ui = (profile.ui && typeof profile.ui === 'object') ? profile.ui : {};
    // Rail Q: the travel (plate clip + content FLIP) wraps the same commit.
    toggleSidebarRail(() => {
      state.profile = { ...profile, ui: { ...ui, navCollapsed: !ui.navCollapsed } };
      applyProfile(state.profile);
      render();
    });
    return;
  }

  if (action === 'route') {
    const targetRoute = _routeForRole(target.dataset.route || 'today');
    state.accountMenuOpen = false;
    state.notifMenuOpen = false;
    const routeActionEpoch = beginChromeRouteAction();
    const needsLiquidPresentationFence = isChromeRouteAction(target)
      && hasPrePresentedChromeActivation();
    if (needsLiquidPresentationFence) {
      await awaitChromeLiquidPresentation();
      // A second click may have redirected the live marker while this action
      // was waiting for its visible first frame. Never briefly commit the
      // abandoned destination underneath that reversal.
      if (!isCurrentChromeRouteAction(routeActionEpoch)) return;
    }
    // Seam E4: delegates into router/index.js's navigateTo(), the ONE
    // redirect(REHOMED_ROUTES+REHOMED_SECTIONS)+clear+load+render flow shared
    // with the 'navigate' deep-link branch below. The settings-section deep-
    // link pre-select (data-section on a route='settings' action) runs as an
    // afterClear hook: it reads state.route AFTER navigateTo has resolved the
    // REHOMED_ROUTES redirect. S1-U4: health/scrapers/sync/export now redirect
    // to 'data' (not 'settings'), so gating this pre-select on the
    // post-redirect state.route === 'settings' check still only ever matches
    // a genuine settings visit or the surviving connections rehome.
    // U1.1 (audit F-00): the retired `state.route === 'data'` pre-select is
    // gone (resolveRoute rejects 'data' before this hook runs).
    await navigateTo(state, targetRoute, {
      afterClear: () => {
        // ── U3.5 · THE SETTINGS DEEP-LINK WROTE A KEY NOTHING READS ────────
        // This branch used to write `state.settingsSection`, guarded by
        // state/index.js's legacy SETTINGS_SECTIONS set. Both halves belong to
        // the LEGACY Settings body, which has been unreachable since
        // `stateInit.settingsView` was flipped to 'rail': the live chassis
        // resolves its open section from `state.settingsSectionId`
        // (screens/settings/index.js) against the rail's own eleven-item
        // table. So every `data-route="settings" data-section="…"` link in the
        // product set a field no renderer consults and landed on the default
        // section — silently, and for every section, not just the two whose
        // ids had also gone stale.
        //
        // The write is retargeted to the live key and the guard to the live
        // predicate. `isSettingsSection` is the SAME function the rail, the
        // section registry and the chassis use, so a deep link can address
        // exactly the sections that exist — including 'personas', the ruled
        // eleventh item, which the legacy set never learned about.
        //
        // THE LEGACY KEY IS LEFT ALONE, not written in parallel. Its only
        // reader is the legacy body's `resolveSection()`, which no code path
        // reaches; keeping a second, differently-guarded writer alive would
        // preserve exactly the ambiguity this fixes, and the two guards accept
        // different id sets, so they would disagree the moment a link named
        // 'personas' or 'connections'. state/index.js's boot seed and
        // restoreState() are untouched.
        if (state.route === 'settings' && target.dataset.section && isSettingsSection(target.dataset.section)) {
          // w1d: alias-resolved (screens/settings/alias.js) — never a retired id.
          state.settingsSectionId = resolveSettingsSection(target.dataset.section);
        } else if (state.route === 'music' && target.dataset.section && MUSIC_SECTIONS.has(target.dataset.section)) {
          // A296: any `data-action="route" data-route="music" data-section="…"`
          // deep link (e.g. a menu row or a Settings-style cross-link) lands on
          // that Music section rather than the default Catalog pill — without
          // this branch the section would be one more click away, unexplained.
          // UNIT S4 (10.6b fix): the notification bell used to be exactly such
          // a link, hardcoded to `data-section="pitching"` — it no longer is
          // (layout/shell.js's bell now opens its own popover instead of
          // navigating), so this branch is generic deep-link plumbing again,
          // not bell-specific.
          state.musicSection = target.dataset.section;
          // musicSectionSeed (L17): an explicit, one-shot "this is a deliberate
          // ask" marker — see state/index.js for the field's full contract.
          // Without it, screens/music/handlers.js's load() could only tell a
          // genuine seed from a stale leftover by diffing musicSection against
          // musicSectionLast, which silently drops a seed that asks for the
          // SAME section the visit last switched to in-visit — the known limit
          // OSB1-FIX2 documented and left for this unit to close.
          state.musicSectionSeed = true;
        }
        _seedExploreSegment(target);
      },
      rerenderWithLoad,
    });
    return;
  }

  // ── Deep-link navigate: route + optional filter pre-seed ─────────────────
  // data-action="navigate" data-route="posts"
  //   data-platform="tiktok"  → postsFilter.platform = ['tiktok']
  //   data-sort="mostViews"   → postsFilter.sort
  //   data-range="28"         → postsFilter.range
  //   data-q="..."            → postsFilter.q
  // Used by Today's mover/signal cards, posts filters, and Timeline's day
  // drill "View in Posts" so that clicking lands on the filtered posts view
  // directly.
  if (action === 'navigate') {
    const dest = target.dataset.route || 'today';
    if (dest === 'posts') {
      const cur = state.postsFilter || {};
      const platform = target.dataset.platform;
      const sort = target.dataset.sort;
      const range = target.dataset.range;
      const q = target.dataset.q;
      const startDate = target.dataset.startDate;
      const asOfDate = target.dataset.asOfDate;
      state.postsFilter = {
        ...cur,
        ...(platform != null ? { platform: platform ? [platform] : [] } : {}),
        ...(sort != null ? { sort } : {}),
        ...(range != null ? { range: Number(range) || 0 } : {}),
        ...(q != null ? { q } : {}),
        ...(startDate != null ? { startDate } : {}),
        ...(asOfDate != null ? { asOfDate } : {}),
      };
      // Reset pagination so the new filter loads from the top.
      state.postsLoadedOffset = 0;
      state.postsAccumulated = null;
    }
    // U1.1 (audit F-00, director ruling D9): the campaign recap→Export
    // pre-fill branch is REMOVED. It was the last live consumer of the
    // retired 'export' route — it seeded state.exportState and then let
    // navigateTo carry the user onto the Export surface, which the beta does
    // not ship. Seeding state for a screen nobody can reach would be a silent
    // no-op wearing a button, so the button (screens/music/release/view.js's
    // "Export campaign report") goes with it. Accepted capability loss for
    // beta, not a bug: recorded so the day Export returns, both halves are
    // restored together.
    // ── Calendar deep-link: open Content's calendar pane on the post's month ──
    // 'calendar' (and, since U-90, 'timeline') is the OLD dest a caller's
    // data-route may still say — post-detail's "View day on Calendar" link.
    // `dest` here is the caller's LITERAL pre-redirect value, checked instead
    // of state.route (already rewritten to 'content' by the time afterClear
    // runs) — the same posture as the trends→explore seed below.
    // U-90 (RUL-07) REWRITE: Timeline is deleted, so 'calendar' now redirects
    // to CONTENT (router/index.js's REHOMED_ROUTES + the contentView='calendar'
    // seed in applyRouteAndClearState). Content's calendar pane reads its month
    // off ONE cursor, `state.contentCalMonth` — a 'YYYY-MM' string
    // (screens/content/calendar.js's `_monthOf`, screens/content/index.js's own
    // ctx thread) — so the deep-link seed is that string instead of the retired
    // {year, month} pair. Captured before the clear block and applied after,
    // exactly as before.
    //
    // WHAT THIS LOSES, STATED: the old Timeline month-grid also selected the
    // DAY (`timelineMonthSelectedDay`). Content's calendar pane has no
    // day-selection state at all — inventing one here would be a redesign, not
    // a port — so a "view this day" link now lands on the right MONTH with the
    // day unselected. Recorded as SD-U90-2; the day-select affordance belongs
    // to whoever owns screens/content/calendar.js next.
    let _calNavMonth = null;
    if ((dest === 'calendar' || dest === 'timeline') && target.dataset.date) {
      const parts = String(target.dataset.date).split('-');
      if (parts.length === 3) {
        const cy = parseInt(parts[0], 10);
        const cm = parseInt(parts[1], 10);
        if (!isNaN(cy) && !isNaN(cm) && cm >= 1 && cm <= 12) {
          _calNavMonth = `${String(cy).padStart(4, '0')}-${String(cm).padStart(2, '0')}`;
        }
      }
    }
    // ── Explore deep-link: seed focusPlatform before clear ──────────────────
    // S2-X4: 'trends' is the OLD dest a caller's data-route may still say
    // (post-detail/view.js's per-platform "View trends" link) — it redirects
    // to 'explore' via REHOMED_ROUTES, but `dest` here is the caller's literal
    // pre-redirect value, so this checks `dest === 'trends'` (not
    // state.route, which is already 'explore' by the time afterClear runs).
    // exploreHiddenPlatforms is cleared here; exploreFocusPlatform is consumed
    // post-load in loadRouteData once railPlatforms is known (two-pass
    // approach, ported verbatim from the former trends.focusPlatform).
    let _trendsNavPlatform = null;
    if (dest === 'trends' && target.dataset.platform) {
      _trendsNavPlatform = target.dataset.platform;
    }
    // S9 · U1 (excision): the Compare-split deep-link seed is DELETED. It
    // captured an optional data-split ('hashtag' | 'same-post') and parked it
    // on state.compareNavSplit for compare-handlers.js's load() to consume
    // one-shot — and compare-handlers.js is gone, so the only reader went with
    // it. 'compare' still redirects (REHOMED_ROUTES), but now to
    // Investigations/crossplat rather than a canvas mode; see router/index.js's
    // REHOMED_SECTIONS note.
    // ── Music (Release pill) deep-link: seed currentReleaseId before clear ──
    // S5-M4: 'release-detail' is the OLD dest a caller's data-route may still
    // say — it redirects to 'music' via REHOMED_ROUTES, but `dest` here is the
    // caller's literal pre-redirect value, so this checks `dest ===
    // 'release-detail'` (not state.route, which is already 'music' by the
    // time afterClear runs), same posture as the calendar/trends seeds above.
    // Captured before the clear block (applyRouteAndClearState unconditionally
    // nulls currentReleaseId now — see that function's comment) and re-applied
    // after, alongside the musicSection seed so the Release pill is the one
    // that actually shows on arrival (Music's own default section is
    // 'catalog', which would otherwise win).
    let _releaseNavId = null;
    if (dest === 'release-detail' && target.dataset.releaseId) {
      _releaseNavId = target.dataset.releaseId;
    }
    // Seam E4: delegates into router/index.js's navigateTo() — the SAME
    // redirect(REHOMED_ROUTES)+clear+load+render flow the 'route' branch
    // above uses. The deep-link seeds that must survive the shared clear
    // block (contentCalMonth, exploreHiddenPlatforms/exploreFocusPlatform,
    // currentReleaseId/musicSection) run as an afterClear hook, exactly where
    // they ran inline before this seam.
    await navigateTo(state, dest, {
      afterClear: () => {
        // Post-clear: point Content's calendar pane at the linked month.
        if (_calNavMonth != null) state.contentCalMonth = _calNavMonth;
        // Post-clear: seed explore focus (hiddenPlatforms reset; consumed post-load).
        if (_trendsNavPlatform != null) {
          state.exploreHiddenPlatforms = [];
          state.exploreFocusPlatform = _trendsNavPlatform;
        }
        // Post-clear: reopen the specific release a release-detail deep-link
        // carried (survives the currentReleaseId null above).
        if (_releaseNavId != null) {
          state.currentReleaseId = _releaseNavId;
          state.musicSection = 'release';
        }
      },
      rerenderWithLoad,
    });
    return;
  }

  // ── W-INT-1: breadcrumb rail chip click (layout/breadcrumb-rail.js) ──────
  // Jump back to (and truncate the stack to) an earlier drill frame.
  if (action === 'drill-jump') {
    if (eventType && eventType !== 'click') return;
    const index = Number(target.dataset.index);
    if (!Number.isInteger(index)) return;
    await jumpToFrame(state, index);
    return;
  }

  // ── Persona filter (social-only) ─────────────────────────────────────────
  if (action === 'persona-set') {
    if (eventType !== 'change') return;
    const raw = target.value;
    const next = raw === '' ? null : raw;
    if (state.selectedPersonaId === next) return;
    state.selectedPersonaId = next;
    try {
      if (next) localStorage.setItem(PERSONA_KEY, next);
      else localStorage.removeItem(PERSONA_KEY);
    } catch (_) { /* ignore */ }
    // HARD-022/HARD-021: switching persona changes the data scope just like
    // switching artist does (social views re-filter to the new persona's
    // platform set) — reset the same per-scope view-UI fields so stale
    // filters/sorts/the Log-Pitch modal don't carry across the switch. Artist
    // identity (personaOptions/personas list) is untouched here — only
    // select-artist owns that reset.
    resetScopedViewState(state);
    await preserveScrollAround(() => rerenderWithLoad());
    return;
  }

  // S5-M4: legacy 'discography-set-sort' + 'open-release' branches removed —
  // both were already long-dead here (the registry dispatcher always wins;
  // discography-set-sort is registered by screens/music/catalog/handlers.js,
  // open-release by screens/music/release/handlers.js's openRelease(), which
  // now sets state.route = 'music' + state.musicSection = 'release' instead
  // of the retired standalone 'release-detail' route). Discography and
  // Release detail are no longer top-level routes at all — Music
  // (screens/music/**) is their only home now.

  // ── Posts filters (S6-C5: relocated to screens/content/library/handlers.js) ─
  // (posts-set-platform/-type/-sort/-range live in screens/content/library/
  // handlers.js and are owned by the per-screen registry, which the dispatcher
  // consults BEFORE this switch. The legacy single-string branches were
  // removed — they would have silently clobbered the new multi-select
  // platform ARRAY back to a scalar if ever reached.)

  // ── Scrapers: Facebook manual override ──────────────────────────────────
  if (action === 'scrapers-fb-manual-open') {
    state.fbManual = { pageId: target.dataset.platformKey || '', label: target.dataset.label || '' };
    render();
    return;
  }
  if (action === 'scrapers-fb-manual-cancel') {
    state.fbManual = null;
    render();
    return;
  }
  // D-14: legacy scrapers-fb-manual-save removed — registered in
  // screens/data/scrapers/handlers.js (S1-U4: was screens/scrapers/handlers.js);
  // the registry dispatcher wins.

  // D-12: legacy persona CRUD branches removed (persona-create-open/cancel/save,
  // persona-rename-open/cancel/save, persona-delete, persona-assign-platform).
  // All registered in screens/settings/personas.js; registry dispatcher wins.
  //
  // D-14: legacy settings-set-section + appearance-set-mode removed.
  // settings-set-section registered in screens/settings/handlers.js.
  // appearance-set-mode registered in screens/settings/appearance.js.

  // D-11: legacy export-* branches removed (export-set-mode, export-toggle-include,
  // export-set-format, export-set-ss-format, export-set-sheet, export-download,
  // export-download-ss, export-copy-link, export-send). All are registered in
  // screens/data/export/handlers.js (S1-U4: was screens/export/handlers.js);
  // the registry dispatcher wins.

  // ── CSV Import modal state machine ──────────────────────────────────────
  if (action === 'open-import') {
    // A per-row "Import CSV" button may carry data-platform to preselect the
    // correct service in the modal (e.g. clicking "Import CSV" on the Amazon row
    // opens the modal with Amazon preselected rather than the Spotify default).
    const preselect = target && target.dataset && target.dataset.platform
      ? target.dataset.platform
      : 'spotify';
    state.importState = { open: true, service: preselect, files: [] };
    render();
    return;
  }
  // S5-M4: legacy 'import-close' / 'import-select-service' / 'import-pick' /
  // 'import-commit' branches removed — a single-file-import design fully
  // superseded by the multi-file Import CSV modal (overlays/import-csv.js's
  // registered 'import-close' / 'import-select-service' / 'import-pick' /
  // 'import-commit-file' / 'import-commit-all'; the registry dispatcher always
  // wins, so these were already dead). 'open-import' above remains live — the
  // overlay never registers it, so this branch is the real opener.

  if (action === 'select-artist') {
    const nextId = target.dataset.artistId || target.value || state.activeArtistId;
    // Ignore the disabled separator pseudo-option.
    if (!nextId || nextId === '__empty_sep__') return;
    // 2026-09-24 optimize-16 cleanup E: a row pick always closes the chrome's
    // #wsmenu. The document outside-click closer skips clicks INSIDE #wsmenu,
    // and the re-issued artist's no-op return below never re-rendered the
    // chrome, so picking the ALREADY-active artist left the menu open over the
    // sidebar. Close it on both paths; the same-artist pick stays a no-op (no
    // reload/refetch) and hands focus back to the capsule it came from.
    const menuHadFocus = _wsMenuHasFocus();
    closeChromePops();
    // 1.7 U0 rev1 (critic U0-C1-M1): the events Calendar is cross-artist, so
    // the switcher there reads "All artists" with no artist checked. Picking an
    // artist means "work on this artist": it leaves for that artist's Today
    // (re-picking the active artist too), never a silent no-op on Calendar.
    const leavingOrgPage = state.route === 'event-calendar';
    if (leavingOrgPage && nextId === state.activeArtistId) {
      await navigateTo(state, 'today', { rerenderWithLoad });
      return;
    }
    if (nextId === state.activeArtistId) {
      if (menuHadFocus) _focusWsButton();
      return;
    }
    const currentRoute = state.route;
    state.activeArtistId = nextId;

    // Determine which route to land on after the artist switch: every route
    // (today, content, explore, timeline, music, settings, etc.) is preserved
    // so switching artists doesn't lose context.
    // S5-M4: release-detail's OWN drill-in fallback entry ('release-detail' →
    // 'discography') is retired along with both route names — Release is now
    // a CONDITIONAL pill on the 'music' route (never its own route value), so
    // state.route is never literally 'release-detail' to begin with. Landing
    // on Music's Catalog pill for the new artist instead of a stale Release
    // pill is handled below (musicSection reset alongside currentReleaseId).
    // S6-C5: same fate for post-detail's OWN former drill-in fallback entry
    // ('post-detail' → 'posts') — Post is now a CONDITIONAL pill on the
    // 'content' route, so state.route is never literally 'post-detail'
    // either; landing on Content's Library pill for the new artist instead of
    // a stale Post pill is handled below (contentSection reset alongside
    // contentPostId).
    const nextRoute = leavingOrgPage ? 'today' : currentRoute;
    state.route = nextRoute;
    const sameRoute = nextRoute === currentRoute;
    // w1d (2026-09-25 optimize-16, 1.1a spine): ONE generic reset of every
    // declared per-artist field (state/index.js PER_ARTIST_STATE + each
    // screen's registerScreen({ perArtist })) replaces the hand-kept list of
    // nulls that used to live here — same fields, same values, plus every
    // screen's own declarations. Covers are artist-scoped (DEEP-014) and
    // personas are per-artist, so both are in it.
    resetPerArtistState(state);
    try { localStorage.removeItem(PERSONA_KEY); } catch (_) { /* ignore */ }
    // HARD-022/HARD-021: reset every other per-scope view-UI field (filters,
    // sorts, pagination, collapse state, the Log-Pitch modal) to its default
    // — see resetScopedViewState for the full field list.
    resetScopedViewState(state);
    // Preserve scroll across the artist switch when we stay on the same
    // route. Otherwise let the route change land at the natural top of the
    // destination view.
    if (sameRoute) {
      await preserveScrollAround(() => rerenderWithLoad());
    } else {
      await rerenderWithLoad();
    }
    return;
  }

  if (action === 'dashboard-refresh' && state.activeArtistId) {
    const artistId = state.activeArtistId;
    // B3 — clear any stale completion/info banner before this run so the
    // upcoming "Refreshing…" message isn't stacked on a leftover notice.
    state.notice = null;
    // Artist-scoped guard: only block if THIS artist is already refreshing,
    // or if an activity run for this artist is in flight (started via another
    // surface such as the scheduler). Both cases get explicit feedback so
    // Refresh never silently no-ops.
    const alreadyRefreshing = !!state.dashboardRefreshing[artistId];
    const activityInFlightForArtist = (state.activity.data?.inFlight || [])
      .some((run) => run.accountId === artistId);
    if (alreadyRefreshing || activityInFlightForArtist) {
      const artistName = state.workspace?.artists?.find((a) => a.id === artistId)?.name || 'this artist';
      showToast('info', `A sweep is already running for ${artistName}. Wait for it to finish or cancel it first.`);
      render();
      return;
    }
    // Snapshot scroll outside the inner renders so the in-flight spinner +
    // final completion render both end up restored to where the user clicked.
    // LF-1: no more "Refreshing scrape data…" state.notice — that was the old,
    // non-animated .reset-banner strip standing in for live progress. The
    // shared status rail's scrape-progress card (layout/status-rail.js) now
    // covers "in progress" honestly (queued → running, with a real
    // determinate/indeterminate bar); the terminal outcome below fires a
    // toast instead of a second competing banner.
    await preserveScrollAround(async () => {
      state.dashboardRefreshing = { ...state.dashboardRefreshing, [artistId]: true };
      state.dashboardCancelling = false;
      render();
      let runResult = null;
      let runError = null;
      try {
        runResult = await window.api.scrape.runAll(artistId);
        await refreshWorkspace();
        if (state.activeArtistId === artistId) await loadRouteData();
      } catch (error) {
        runError = error;
      } finally {
        const next = { ...state.dashboardRefreshing };
        delete next[artistId];
        state.dashboardRefreshing = next;
      }
      const userCancelled = state.dashboardCancelling || (runResult && runResult.cancelled);
      state.dashboardCancelling = false;
      if (userCancelled) {
        showToast('info', 'Sweep cancelled.');
      } else if (runError) {
        showToast('error', 'The sweep didn’t finish. Open Activity to see which account failed, then try again.');
      } else {
        showToast('success', 'Data collection complete — your dashboard now shows fresh numbers.');
      }
      await refreshActivity({ silent: true });
      render();
    });
    return;
  }

  if (action === 'dashboard-cancel' && state.activeArtistId) {
    if (state.dashboardCancelling) return;
    state.dashboardCancelling = true;
    render();
    try {
      await window.api.scrape.cancelAccount(state.activeArtistId);
    } catch (error) {
      showToast('error', 'Couldn’t cancel data collection. Try again; if it keeps running, quit and reopen the app.');
      state.dashboardCancelling = false;
      render();
    }
    return;
  }

  if (action === 'refresh-platform') {
    const artistId = target.dataset.artistId || state.activeArtistId;
    const platform = target.dataset.platform;
    if (!artistId || !platform) return;
    const key = `${artistId}:${platform}`;
    if (state.platformRefreshing[key]) {
      showToast('info', `Already refreshing ${platform}.`);
      render();
      return;
    }
    // Don't fire a single-platform refresh into an in-flight bulk/history run
    // for the same artist — the backend de-dupes at the runner but the user
    // clicks twice with no visible feedback. Explicitly decline so the user
    // knows why nothing changed.
    if (state.dashboardRefreshing[artistId]
      || (state.activity.data?.inFlight || []).some((run) => run.accountId === artistId)
    ) {
      const artistName = state.workspace?.artists?.find((a) => a.id === artistId)?.name || 'this artist';
      showToast('info', `A sweep is already running for ${artistName}. Wait for it to finish before refreshing ${platform}.`);
      render();
      return;
    }
    await preserveScrollAround(async () => {
      state.platformRefreshing = { ...state.platformRefreshing, [key]: true };
      showToast('info', `Refreshing ${platform} (20 posts)…`);
      render();
      try {
        const result = await window.api.scrape.refresh(artistId, platform, { maxPosts: 20 });
        if (result && result.success === false) {
          throw new Error(result.error || `Refresh failed for ${platform}`);
        }
        // Reload the active-artist Today briefing so counts/movers reflect the
        // new data. Only re-fetch if we're still on this artist's Today —
        // otherwise the user navigated away mid-flight and the data will load
        // fresh on their next visit.
        if (state.route === 'today' && state.activeArtistId === artistId) {
          await loadRouteData();
        }
        showToast('success', `Refreshed ${platform}.`);
      } catch (error) {
        showToast('error', `Couldn’t refresh ${platform}. Check this Mac is online, then try again.`);
      } finally {
        const next = { ...state.platformRefreshing };
        delete next[key];
        state.platformRefreshing = next;
      }
      await refreshActivity({ silent: true });
      render();
    });
    return;
  }

  if (action === 'toggle-activity') {
    state.activity.open = !state.activity.open;
    if (state.activity.open) {
      await refreshActivity();
    }
    render();
    return;
  }

  if (action === 'close-activity') {
    if (!state.activity.open) return;
    state.activity.open = false;
    render();
    return;
  }

  // ── Migration 012: dismiss failed runs from the activity surface ──────────
  // Both branches re-pull activity so the sidebar pill calms down immediately,
  // and reload the Data screen's Collect section data when it's the live
  // section so its "Failed runs (24h)" health card + feed agree with the pill.
  // (S1-U4: Collect was its own 'scrapers' route; now Data's dataSection.)
  if (action === 'activity-ack') {
    const runId = target.dataset.runId;
    if (!runId) return;
    try {
      const result = await window.api?.activity?.ack?.([runId]);
      if (result && result.error) throw new Error(result.error);
    } catch (error) {
      showToast('error', 'Couldn’t dismiss that notification. Try again; if it keeps failing, quit and reopen the app.');
      render();
      return;
    }
    await refreshActivity({ silent: true });
    if (state.route === 'data' && state.dataSection === 'collect') await loadRouteData();
    render();
    return;
  }

  if (action === 'activity-ack-all-failed') {
    // data-before pins the ack to the snapshot the user saw — a failure that
    // lands mid-click stays visible instead of being silently swallowed.
    const before = target.dataset.before || null;
    try {
      const result = await window.api?.activity?.ackAllFailed?.(before ? { before } : undefined);
      if (result && result.error) throw new Error(result.error);
    } catch (error) {
      showToast('error', 'Couldn’t dismiss those notifications. Try again; if it keeps failing, quit and reopen the app.');
      render();
      return;
    }
    await refreshActivity({ silent: true });
    if (state.route === 'data' && state.dataSection === 'collect') await loadRouteData();
    render();
    return;
  }

  // D-10: legacy trends-set-range and trends-toggle-platform branches removed.
  // Both actions used to be registered in screens/trends/handlers.js (retired
  // at S2-X4 — Explore's own equivalent actions live in screens/explore/
  // handlers.js now); the registry dispatcher wins regardless and these
  // branches were always unreachable dead code.

  // D-13/D-16/D-17: legacy calendar branches (calendar-prev-month, calendar-
  // next-month, calendar-today, calendar-select-day, calendar-clear-day,
  // calendar-set-perf, calendar-history, calendar-toggle-platform, calendar-
  // reset-platforms) were long dead here — always superseded by screens/
  // calendar/handlers.js's own registry actions. S3-T4: screens/calendar/**
  // (and its entire calendarType/calendarFilter/calendarCursor/
  // calendarSelectedDay/calendarPlatformFilter state family) is now retired
  // outright — Timeline (screens/timeline/**) replaces it, with its own
  // 'timeline-month-page'/'timeline-month-select-day'/etc. registry actions
  // and timelineView/timelineMonthCursor/timelineMonthSelectedDay state.

  // w1d (2026-09-25 optimize-16): the artist window's actions ('open-add-artist',
  // 'open-edit-artist', every 'artist-drawer-*' and 'artist-session-*') moved
  // to overlays/artist-window-actions.js, registered below, so unit 1.5 owns
  // the window without editing this switch.

  if (action === 'open-link' && target.dataset.url) {
    window.api.shell.openExternal(target.dataset.url).catch(() => {});
    return;
  }

  // D-18: legacy open-post-detail drawer block removed. The action is now
  // registered as a Content-route-scoped override (S6-C5: screens/content/
  // handlers.js's openPostInContent, registered via registerRouteActions) —
  // content/post/handlers.js's own global 'open-post-detail' alias is dormant
  // (see that file's own header comment). findPostById() is also orphaned and
  // removed below. The registry dispatcher wins before handleAction is reached.

  // Seam E5: the settings-patch handlers (patchSetting + every settings-*/
  // sheets-* IPC round-trip branch) were folded into
  // screens/settings/handlers.js's settingsActions map — the registry
  // dispatcher (core/events.js) resolves them from there now. app.js keeps
  // only the generic dispatch.

}

// w1d (2026-09-25 optimize-16): openArtistDrawer, submitArtistDrawer,
// confirmRemoveArtist, toggleAutoScrape, runSessionAction and the IG-3
// shared-login logout moved to overlays/artist-window-actions.js. The spine
// hands them its render / reload functions once, here.
installArtistWindowActions({
  state,
  render: () => render(),
  refreshWorkspace: () => refreshWorkspace(),
  loadRouteData: () => loadRouteData(),
  persistState: () => persistState(),
});

// Test seam (tests/ig3-renderer-shared-session-guard.test.js) — the same
// shared-session confirm flow the 'artist-session-logout' action runs.
export async function _performSessionLogoutForTest(platformKey, drawer) {
  return performSessionLogout(platformKey, drawer);
}

// Central dispatch. Consults the action registry FIRST (core/events.js): if a
// migrated screen has registered a handler for this action, it runs with the
// shared `(target, ctx, eventType, event)` signature and the in-app switch is
// skipped. Otherwise we fall through to the existing handleAction switch
// unchanged. The shared `state` object is passed as `ctx` so registered
// handlers mutate the same single reference (refactor-safety rule 1).
function dispatch(target, eventType, event) {
  _lastDispatchAt = Date.now(); // TYPE-01: user-initiated renders bypass the typing guard
  // U23: a real gesture may animate the commit it causes (never typing).
  if (eventType !== 'input') noteUserIntent(target);
  const action = target.dataset.action;
  // w1d (decision 4): a writer-only control never runs for a reader, even
  // from a stale node or a synthetic click (state/collect-role.js).
  if (isRefusedForReader(state.collectRole, target)) return Promise.resolve();
  // fix16 w-ui: an owner-data write never runs where owner data is read-only
  // (a manager who is an edition reader keeps collectRole 'writer').
  if (isRefusedForOwnerData(state, target)) return Promise.resolve();
  // PLAN-TEAM-SYNC U8: a streaming capturer never runs a social sweep,
  // refresh, scheduler or API-connections action (collect-role.js).
  if (isRefusedForCaptureScope(state.captureScope, target)) return Promise.resolve();
  // W-INTERACT-FIX-2 (send-back Bug 2): pass state.route as the route hint so
  // a route-scoped registration (registerRouteActions — currently only
  // 'compare-pin', collided across Music/Explore/Timeline) is consulted
  // ahead of the flat global map. Every action with no route-scoped entry
  // resolves exactly as before (core/events.js's getRegisteredAction falls
  // back to the global map when no scoped match exists).
  const registered = getRegisteredAction(action, state.route);
  const run = registered
    ? Promise.resolve(registered(target, state, eventType, event))
    : handleAction(target, eventType);
  // w1d integration: sign-in / sign-out / joining a team / choosing an org
  // re-read who this Mac is once the action has settled.
  if (refreshesRole(action)) run.then(() => refreshRoleAndApply(), () => refreshRoleAndApply());
  return run.catch((error) => {
    console.error('[social-app] action failed', error);
    // Clear any in-progress loading flag so a rejected handler (e.g. one that
    // set state.loading=true before awaiting) can't freeze the UI on the
    // loading/boot screen — mirror the rerenderWithLoad finally guarantee.
    state.loading = false;
    showToast('error', 'That didn’t finish. Try again; if it keeps failing, quit and reopen the app.');
    render();
  });
}

// TYPE-01 keyboard-close bypass (send-back Bug 2): every Escape-close branch
// in the global keydown handler below mutates state then calls render()
// DIRECTLY — none of them go through dispatch(), so none of them stamp
// _lastDispatchAt. That's a real contract break: _shouldDeferForInteraction()
// treats any render more than 800ms after the last stamped dispatch as a
// "background" repaint and silently DEFERS it whenever focus still sits in a
// text field (exactly the state right after closing a modal that itself
// contained an input, or a background tab regaining focus while another
// field elsewhere is focused). A deferred Escape-close render leaves the
// overlay looking open, so the raw keypress appears to do nothing until some
// LATER dispatch flushes it — which can land the flush and its side effects
// on top of whatever the user typed in the interim (the "double-close/steal"
// failure the typing guard exists to prevent, not cause). Escape is
// unambiguously user-initiated (a real, single, physical keypress) so it must
// count as a dispatch for TYPE-01 purposes, exactly like a click. Call this
// in place of a bare render() for every Escape-close (and any other
// keyboard-initiated close/step) branch in the keydown handler.
function _keyboardRender() {
  _lastDispatchAt = Date.now(); // TYPE-01: user-initiated renders bypass the typing guard
  render();
}

/**
 * U-LC1 RESCUE · the keyboard floor's PALETTE-SCOPED repaint.
 *
 * Same TYPE-01 stamp `_keyboardRender()` makes (an arrow step, a ⌘N scope
 * accelerator and an Escape phase are all unambiguously user-initiated), but
 * it repaints only the mounted palette rather than the whole app. Used ONLY on
 * paths where the palette is still open afterwards; every path that CLOSES it
 * still goes through `_keyboardRender()`, because a close needs the transient
 * family's exit travel, its focus restore and the shell repaint underneath.
 */
function _palettePaint() {
  _lastDispatchAt = Date.now();
  mountPaletteSurface(commandPaletteHtml(state));
  // 154-5: the fast path patches the mounted surface in place and never went
  // through render()'s indicator-sync call (see :2198), so the `.pal-liquid`
  // pill kept whatever height/position it had from the last FULL render —
  // stale on every keystroke/arrow step after that. registerTablist('palette-rows')
  // (components/command-palette.js) is already in this engine's registry, so
  // calling it here re-measures the freshly mounted `.pal-item` row (title +
  // meta) and re-sizes the pill to match, exactly like every other tablist.
  // Idempotent and a no-op when the palette is closed (mount clears its root;
  // the tablist's element lookup then finds nothing).
  syncLiquidIndicator();
}

// U10-A11Y (2026-07-24): after an Escape-close that DESTROYS the focused node,
// hand focus back to the control that opened the thing (WCAG 2.4.3 Focus
// Order). A topbar menu's items live inside the menu markup, so closing it
// deletes whatever the keyboard user had focused; render()'s generic
// restoreFocus() then finds no match and focus falls to <body>, which sends
// the next Tab back to the top of the document. Measured live before this
// existed: Escape from the account menu left focus on the artist-switch
// Roster button (see stableSelectorFor's 'route' note — that was the second
// half of the same defect). Best-effort by design: a missing toggle (the
// More button is not rendered at every width) silently no-ops rather than
// throwing inside a keydown handler.
//
// PRECEDENCE, and it is deliberate: render()'s belt-and-braces restore runs two
// rAFs LATER and can overwrite this call. That is the correct order, not a race
// to fix. When the pre-Escape focus snapshot still resolves — i.e. the user was
// standing on something OUTSIDE the closing surface, e.g. the activity pill
// with the Journal merely open beside it — the restore wins and focus stays
// where the user actually was. This helper only ends up owning focus in the
// case it is written for: the focused node is gone, the snapshot matches
// nothing, and the alternative is <body>. Verified both ways live
// (U10-menu-kbd-after.log: menu items → toggle; journal-with-outside-focus →
// unchanged).
function _refocusAfterEscape(selector) {
  try {
    const el = document.querySelector(selector);
    if (el && typeof el.focus === 'function') el.focus({ preventScroll: true });
  } catch (_) { /* selector unmatched or DOM unavailable — leave focus alone */ }
}

// Global registry actions that are not screen-specific. `needs-wiring` (D1)
// surfaces the "⚠ Still needs wiring" toast for mockup controls whose backend
// does not exist yet — reading the feature id + human detail off the element.
registerActions({
  'needs-wiring': (target) => {
    needsWiring(target.dataset.feature, target.dataset.detail);
  },
  // W-INT-3 (INTERACTION-SPEC.md §2 VERB 4 SCOPE, Tier 2): commit the global
  // time-scope. Fired either by a shared zoom/jump control (data-zoom/
  // data-jump-date, mirrors the local vocabulary's own data-* shape) or by
  // components/scope-brush.js's synthesized commit button (data-start/
  // data-end — see that module's header comment for why a real click is the
  // sanctioned way a component reaches the normal dispatcher). Global, not
  // screen-specific — global actions live here alongside dismiss-notice/etc.
  // Screens that adopt the global scope (Timeline, Explore) re-derive their
  // own local window/range FROM state.globalScope inside their own load(),
  // so a single _rerenderWithLoad() here is the ONE re-trigger every adopting
  // screen's existing load() already responds to (G7 — no new channel, no
  // per-screen scope-change listener).
  'scope-set': (target) => {
    const zoom = target?.dataset?.zoom;
    const startIso = target?.dataset?.start;
    const endIso = target?.dataset?.end;
    // 1.9 Plan B, Task 20 (ruling R89): the top bar's presets. Custom opens
    // its popover and changes nothing until Apply.
    const preset = target?.dataset?.preset;
    if (preset === 'custom') return _openScopeCustom(target);
    let next = null;
    if (preset) {
      next = setScopeFromPreset(preset);
    } else if (zoom) {
      next = setScopeFromZoom(zoom);
    } else if (startIso && endIso) {
      next = setScopeFromBrush(startIso, endIso);
    }
    if (!next) return;
    state.globalScope = next;
    // Rule 6: a data reload that rewrites #app.innerHTML on the SAME route
    // must preserve scroll — this mirrors state._rerenderWithLoad's own
    // wrapping exactly (that hook is for screens/*/handlers.js callers; this
    // action is registered here in app.js, where rerenderWithLoad/
    // preserveScrollAround are already in scope).
    return preserveScrollAround(() => rerenderWithLoad());
  },
  // Turn the global scope off — every adopting screen falls back to its own
  // local default on the next load.
  'scope-clear': () => {
    state.globalScope = clearScope();
    // Fix wave S7-F (review I3): the Clear is gone from the rebuilt bar, so
    // focus goes to the bar's roving tab, never to <body>.
    return Promise.resolve(preserveScrollAround(() => rerenderWithLoad())).then(() => _focusScopeTab());
  },
  // 1.9 Plan D Task 8b: a chart on another window goes back to the scope in
  // one press (components/window-chip.js), with the same re-render.
  'chart-window-reset': (target) => {
    clearChartWindow(state, target.dataset.chartId);
    // Fix wave S7-F (review I5): the chip is gone after the reset, so focus
    // goes to the scope tab the chart now follows.
    return Promise.resolve(preserveScrollAround(() => rerenderWithLoad())).then(() => _focusScopeTab(SCOPE_SELECTED_TAB));
  },
  // 1.9 Plan B, Task 20: the brief's name for scope-clear (the chip in a
  // screen, components/passport.js scopeChip). Both stay registered.
  'scope-reset': () => {
    state.globalScope = clearScope();
    return preserveScrollAround(() => rerenderWithLoad());
  },
  'scope-custom': (target) => _openScopeCustom(target),
  // Apply in the Custom range popover: through the brush's start/end path.
  // A bad date or an end before the start redraws the fields with the kit's
  // error words and applies nothing.
  'scope-custom-apply': () => {
    const fromEl = document.getElementById(SCOPE_FROM_ID);
    const toEl = document.getElementById(SCOPE_TO_ID);
    const from = fromEl ? fromEl.value : '';
    const to = toEl ? toEl.value : '';
    // Fields as they were drawn: nothing to change (a preset stays a preset).
    // With no scope and blank fields this is false and the errors show.
    if (customUnchanged(state.globalScope, from, to)) {
      closePopover();
      _focusScopeCustomTab();
      return;
    }
    const check = checkCustomRange(from, to);
    if (!check.ok) {
      const fields = fromEl && fromEl.closest('[data-scope-fields]');
      if (fields) {
        const nodes = nodesFromMarkup(renderScopeCustomFields({ from, to, fromError: check.fromError, toError: check.toError }), document);
        if (nodes.length) fields.replaceWith(...nodes);
        const bad = document.getElementById(check.fromError ? SCOPE_FROM_ID : SCOPE_TO_ID);
        if (bad) bad.focus();
      }
      return;
    }
    const next = setScopeFromBrush(check.startIso, check.endIso);
    if (!next) return;
    closePopover();
    // SHARED-F4: Apply is not a press on a tab, so the kit's carry is armed
    // here: the selection slides from the preset into the dated tab.
    armSegCarry(document.querySelector(`#${SCOPE_BAR_ID} .kit-seg[role="tablist"]`));
    state.globalScope = next;
    // The rebuild replaces the bar: focus goes to the Custom tab (now the
    // current one) once the render and its focus restore have settled.
    return Promise.resolve(preserveScrollAround(() => rerenderWithLoad())).then(() => _focusScopeCustomTab());
  },
  // The freshness pill is a press-only popover trigger: the engine opens its
  // popover (data-pop="fresh:pill"); this action only names the press.
  'freshness-open': () => {},
  // B3 — manual dismiss for the reset banner. Nulls the notice and re-renders.
  'dismiss-notice': () => {
    state.notice = null;
    // The banner slot's other feed. Dismissing the retired-route explanation
    // must actually dismiss it — leaving it set would re-paint it on the next
    // render and make the × a dead control.
    state.retiredNotice = null;
    render();
  },
  // DEEP-035 / P4-34 — dismiss the corrupt-store-file banner. The button
  // carries data-file-path for the specific warning being dismissed; ack with
  // the backend (so it stays dismissed across boots) and drop it from state
  // either way — a failed ack must not trap the banner on screen. Guarded so
  // a missing window.api/store channel (shared-tree preload in flux) never
  // throws.
  'dismiss-corrupt': async (target) => {
    const filePath = target?.dataset?.filePath || null;
    try {
      if (filePath) await window.api?.store?.acknowledgeCorrupt?.(filePath);
    } catch (_) { /* non-fatal — still clear it from the local banner below */ }
    state.corruptWarnings = filePath
      ? (state.corruptWarnings || []).filter((w) => w && w.filePath !== filePath)
      : [];
    render();
  },
  // ── TOPBAR UNIT (overnight-shell unit 1, TASK 1C) — new global actions ──

  // Browser-style history buttons (layout/shell.js's tb-hist-btn pair). The
  // buttons already carry `disabled` from canGoBack/canGoForward (renderShell
  // call site below), so a real click only ever reaches here when travel is
  // possible — historyBack/historyForward re-check anyway (cheap, and this
  // same pair is also invoked from the ⌘[ / ⌘] keyboard floor below, which
  // has no `disabled` attribute to lean on). dispatch()'s own .catch() covers
  // a rejected promise (matches every other async action here — no extra
  // try/catch needed).
  'history-back': (target, ctx) => historyBack(ctx, { rerenderWithLoad }),
  // Rail Q (2026-09-24 optimize-16): the "‹ Settings" row at the head of the
  // sidebar's Settings list. Back to where the user came from when that was
  // another screen (the history step, so Forward still returns here); Today
  // when Settings is where this session started.
  'sidebar-settings-back': (target, ctx) => {
    const h = ctx.routeHistory;
    const prev = h && h.index > 0 ? h.stack[h.index - 1] : null;
    if (prev && prev.route && prev.route !== 'settings') return historyBack(ctx, { rerenderWithLoad });
    return navigateTo(ctx, 'today', { rerenderWithLoad });
  },
  'history-forward': (target, ctx) => historyForward(ctx, { rerenderWithLoad }),

  // Search/⌘K button (layout/shell.js's tb-search-btn). OPEN-QUESTION (logged
  // by the markup agent, TASK 1A report §"Search/⌘K action name"): no
  // pre-existing registered action opens the palette from closed — only the
  // raw ⌘K keydown listener below does, calling openPalette()+render()
  // directly. This mirrors that exact sequence so the button and the
  // shortcut behave identically.
  'palette-open': (target, ctx) => {
    if (ctx.palette && ctx.palette.open) return;
    openPalette(ctx);
    render();
    requestAnimationFrame(() => {
      const input = document.getElementById(PALETTE_INPUT_ID);
      if (input) input.focus();
    });
  },

  // Account menu / More menu (layout/shell.js's tb-account-btn / tb-more-btn).
  // "opening one closes the other" (brief, item 2) — each toggle explicitly
  // closes its sibling. Esc-closes and outside-click-closes live in the
  // keydown handler and a dedicated document click listener respectively
  // (both further down in this file); navigating away closes both (router/
  // index.js's applyRouteAndClearState, TASK 1C).
  'account-menu-toggle': (target, ctx) => {
    const opening = !ctx.accountMenuOpen;
    ctx.accountMenuOpen = opening;
    // UNIT S4 (10.6b fix): the notif popover is a third topbar toggle now —
    // opening the account menu must close it too, same as it already closes
    // moreMenuOpen, or two popovers could be open over one another.
    if (opening) {
      ctx.moreMenuOpen = false;
      ctx.notifMenuOpen = false;
    }
    render();
  },
  // UNIT S4 (10.6b bug fix): the notification bell (layout/shell.js's
  // `#notifbtn`). It used to carry `data-action="route"` and navigate straight
  // to Music › Pitching — a misroute the owner reported, since nothing about
  // a bell icon says "go to Pitching" and it fired the same way from every
  // screen. Same toggle shape as account-menu-toggle just above (opening one
  // closes the others; outside-click/Esc close it too — see the outside-click
  // listener and the Escape branch further down, and router/index.js's
  // applyRouteAndClearState, which nulls it on every navigation).
  // ── w1d (2026-09-25 optimize-16) — the avatar menu, the bell, the spine ──
  // The avatar menu's four-way Theme control (Daylight / Dusk / Midnight /
  // System): applies instantly through the ONE theme event.
  'theme-set': (target) => {
    const choice = target && target.dataset ? target.dataset.choice : null;
    if (!applyThemeChoice(choice)) return;
    render();
  },
  // Avatar menu › Keyboard shortcuts (?): the existing `?` sheet.
  'open-shortcuts': (target, ctx) => {
    ctx.accountMenuOpen = false;
    ctx.shortcutSheetOpen = true;
    render();
  },
  // Bell › Mark all seen: moves this Mac's per-artist marks to the newest
  // window each lane holds. Local only; the Needs-you items stay until done.
  'bell-mark-seen': () => {
    _bellSeen = markAllSeen(_bellLanes, new Date().toISOString());
    saveBellSeen(_bellSeen);
    render();
  },
  // Bell rows, notifications and the menu bar: switch artist, then navigate.
  'open-artist-at': (target) => openArtistAtTarget({
    artistId: target.dataset.artistId || null,
    route: target.dataset.route || null,
    section: target.dataset.section || null,
    seg: target.dataset.seg || null,
    releaseId: target.dataset.releaseId || null,
    postId: target.dataset.postId || null,
    anchor: target.dataset.anchor || null,
  }),
  // 1.9 Plan D Task 17: a visible Undo button (Status, a pending row). Click
  // only. With data-undo-id it names its entry and runs only while that entry
  // is the newest live one (the toast's rule); without, the newest entry. A
  // visible press, so it is not gated by an open sheet. Refusal words come
  // from the stack alone (core/undo-stack.js undoLast).
  'undo-last': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return undefined;
    const raw = target && target.dataset ? target.dataset.undoId : undefined;
    const run = raw != null && raw !== '' ? undoLast({ id: Number(raw) }) : undoLast();
    return run.catch((err) => { console.error('[social-app] undo failed', err); return null; });
  },
  // The typed route read's section-level Retry (layout/shell.js .route-read).
  'route-read-retry': () => rerenderWithLoad(),
  'notif-menu-toggle': (target, ctx) => {
    const opening = !ctx.notifMenuOpen;
    ctx.notifMenuOpen = opening;
    if (opening) {
      ctx.accountMenuOpen = false;
      ctx.moreMenuOpen = false;
      // 2026-09-27 optimize-16 figure-kit: the bell rows carry ⓘ tips; the
      // shared popover engine is idempotent, so boot it on open (a screen
      // with no ⓘ of its own may not have).
      try { initPopover(); } catch (_) { /* non-fatal: the ⓘ stays closed */ }
    }
    render();
  },
  // DORMANT · F-30b — see the one record at state/index.js's `moreMenuOpen`.
  // No element in the tree carries this action; the handler is kept because a
  // frozen pin (tests/u10-focus-return-a11y.test.js) holds the pair.
  'more-menu-toggle': (target, ctx) => {
    const opening = !ctx.moreMenuOpen;
    ctx.moreMenuOpen = opening;
    if (opening) ctx.accountMenuOpen = false;
    render();
  },

  // Journal button (layout/shell.js's tb-journal-btn). TODO(unit9): the
  // docked panel body is unit 9's job (KICKOFF.md — "Journal panel (docked
  // slide-over only)... a disabled 'Pop out' affordance behind a
  // TODO(detach) comment") — this is a real, working toggle with an honestly
  // invisible effect until that panel exists; do NOT build panel markup here.
  'journal-toggle': (target, ctx) => {
    ctx.journalOpen = !ctx.journalOpen;
    render();
  },

  // DORMANT · F-30b — see the one record at state/index.js's `moreMenuOpen`,
  // which covers this toggle too. The Collection Hub button left the chrome at
  // U-03; nothing in the tree carries this action.
  'collection-hub-toggle': (target, ctx) => {
    render();
  },

  // Subbar segment click (layout/shell.js's renderSubbar, Zone 2). GLOBAL
  // fallback only — kept as a no-op so the action NAME always resolves to
  // something instead of silently falling through handleAction's empty tail
  // on a route with no subbar. TASK 2B (overnight-shell unit 2) is the first
  // screen to register its OWN handler here: Timeline's
  // registerRouteActions('timeline', { 'subbar-select': … }) (screens/
  // timeline/handlers.js). dispatch()'s `getRegisteredAction(action,
  // state.route)` call already consults the route-scoped map ahead of this
  // global one (same precedence 'compare-pin' uses, core/events.js's header
  // comment) — no change needed here or in dispatch() itself for a screen to
  // adopt the slot; this entry stays the byte-identical empty fallback for
  // every route that hasn't.
  'subbar-select': () => {},
});

function bindEvents() {
  // TYPE-01: flush a render deferred by the typing guard once focus leaves the
  // text field (focusout bubbles; relatedTarget may be another field — the
  // flush re-checks the typing context before painting).
  document.addEventListener('focusout', () => {
    // Let focus settle on the next element before re-checking (activeElement
    // is body mid-transition during focusout).
    setTimeout(_flushDeferredRender, 0);
  });
  // D-41 follow-up: flush a render deferred by the open-dropdown guard once
  // the menu actually closes (dropdown.js fires this on a genuine
  // open→closed transition; the flush re-checks both guard contexts).
  document.addEventListener('sa:dd:closed', () => {
    setTimeout(_flushDeferredRender, 0);
  });
  // ── THE BACKDROP-DISMISS GUARD ────────────────────────────────────────────
  //
  // Extracted from the click listener so `input` and `change` share it (GUI
  // WALKTHROUGH 2026-08-10, defect GW-1). It used to live inline in the click
  // listener only, and the two other delegated listeners below resolved their
  // target with the same `closest('[data-action]')` walk with no guard at all.
  //
  // That is not a theoretical gap. The cloud team dialogs are built overlay
  // (`.modal-overlay`, `data-action="cloudteam-*-close|done"`) → dialog
  // (`[data-modal-stop]`) → fields, and `input`/`change` BUBBLE. So typing one
  // character into the invitation email field, or picking a role from the role
  // `<select>`, or pasting the token into the accept field, resolved its
  // delegated target to the OVERLAY and ran the close action — the dialog
  // vanished on the first keystroke. Reproduced in the live app on both
  // instances: the owner could not issue an invitation and the teammate could
  // not redeem one, which is the entire in-app team ceremony.
  //
  // The reasoning behind the guard was never click-specific: an event that
  // ORIGINATED inside `[data-modal-stop]` is not a backdrop dismiss, whatever
  // kind of event it is. So the rule belongs here, applied to every delegated
  // event type, rather than being re-remembered at each listener.
  function isBackdropEcho(target, event) {
    // S9 final-QA P1-1 — THE RULE, STATED ONCE, INSTEAD OF A FOURTH CLAUSE.
    //
    // This function used to be three hand-written special cases, each added
    // when one more overlay was found leaking: `.modal-overlay` with a
    // `*-close`/`*-done` verb, then the Compare Tray's `.cpt-scrim` +
    // `compare-toggle`, then the palette's `.pal-overlay` + `palette-close`.
    // Each was correct and each was blind to the next surface, because all
    // three keyed on a CLASS NAME and a VERB NAME. The Report's Edit-sections
    // scrim (`.xrpt-cat-scrim`, `x-rpt-edit-close`) matched none of them, so a
    // click on inert padding inside the open catalog would have closed it —
    // and so, already, would a click on inert padding inside the Compare
    // picker, whose `.xc-scrim` was never in the allowlist either.
    //
    // The comment above this function has always stated the general rule:
    // "an event that ORIGINATED inside `[data-modal-stop]` is not a backdrop
    // dismiss, whatever kind of event it is." That rule is now the code.
    //
    // THE TEST IS STRUCTURAL, NOT NOMINAL. `target` is the nearest
    // `[data-action]` ancestor of whatever was clicked. If the event started
    // inside a `[data-modal-stop]` and `target` is an ANCESTOR of that stop
    // node, then the verb was reached by bubbling OUT of a modal — which is
    // the definition of a backdrop echo, whatever the backdrop is called.
    //
    // A control INSIDE the modal is unaffected and cannot be: it resolves to
    // ITSELF (or to a nearer ancestor still inside the stop node), so `target`
    // is a DESCENDANT of the stop rather than an ancestor, and the check is
    // false. That asymmetry is what makes this safe to state generally.
    const stop = event.target && typeof event.target.closest === 'function'
      ? event.target.closest('[data-modal-stop]')
      : null;
    if (!stop || !target || target === stop) return false;
    return typeof target.contains === 'function' && target.contains(stop);
  }

  document.addEventListener('click', (event) => {
    const target = event.target.closest('[data-action]');
    if (!target) return;
    // perf-17: choosing an item in a <details> pop-up menu closes that menu.
    if (typeof target.closest === 'function' && target.closest('[role="menu"]')) {
      const menu = target.closest('details[open]');
      if (menu) menu.open = false;
    }
    // Backdrop-dismiss guard: an overlay carries a *-close data-action on
    // itself but the inner dialog is marked [data-modal-stop]. A click that
    // originated inside the dialog must not bubble out to close it — only a
    // click on the bare backdrop should. (No inline onclick; handled here.)
    //
    // FU-SY-8 VERIFICATION ROUND — THE GUARD NOW MATCHES ITS OWN COMMENT.
    //
    // It used to be a two-name equality allowlist ('import-close' ||
    // 'team-pair-close') while the comment claimed the *-close SUFFIX SHAPE was
    // future-proof. It was not: any NEW modal whose overlay carried a different
    // close verb got no guard at all, so every click inside its dialog — an
    // input, a label, a block of text — bubbled to the overlay and dismissed it.
    // On the cloud team's invitation dialog that was destructive rather than
    // merely annoying: clicking the token to select it CLOSED the modal, and the
    // token is one-shot (the database keeps only its sha256 hash), so the
    // invitation was gone.
    //
    // The suffix set is `-close` and `-done` because a terminal "Done" on a
    // one-shot ceremony is a close verb by another name. Both still require the
    // element to BE the `.modal-overlay` and the click to have originated inside
    // a `[data-modal-stop]` region, so this cannot swallow an ordinary button
    // that happens to end in "-close".
    //
    // The predicate itself now lives in `isBackdropEcho` above, because the
    // `input` and `change` listeners below need exactly the same rule.
    if (isBackdropEcho(target, event)) return;
    dispatch(target, 'click', event);
  });

  // TOPBAR UNIT (overnight-shell unit 1, TASK 1C): outside-click closes the
  // account-menu/More-menu popovers — mirrors components/dropdown.js's own
  // document-level click-outside-closes convention (that engine's
  // `.sa-dd-wrap` bookkeeping doesn't apply here; these two are flat state
  // flags instead). A SEPARATE listener from the dispatcher above (rather
  // than a branch inside it) because most clicks that should close a menu
  // carry NO `[data-action]` at all (a chart, a paragraph, empty topbar
  // space) — the dispatcher above returns immediately for exactly those.
  // Registered after the dispatcher (same bubble phase, same `document`
  // target: listeners fire in registration order), so a click ON the
  // toggle button itself must be read here as "inside the account cluster"
  // and correctly left alone — this listener only ever CLOSES, never
  // re-opens or fights the toggle actions above.
  //
  // W4-close (2026-08-18): re-anchored off the RETIRED `.tb-account-wrap`.
  // The old edge-to-edge topbar wrapped the toggle and its popover in one
  // `.tb-account-wrap` div; U-03's island shell (layout/shell.js) does not.
  // There, the toggle is `#acctbtn` inside its own `.cpill.cpill--circ`
  // capsule and the popover `#acctmenu` is a SIBLING of that capsule inside
  // the plain `.cx.cx-r` group — no shared wrapper exists any more. With the
  // stale selector, `closest('.tb-account-wrap')` returned null for EVERY
  // click including the one on `#acctbtn` itself, so the same click that the
  // dispatcher had just used to set `accountMenuOpen = true` immediately
  // closed it again: the account menu could not be opened at all, and a
  // click inside the open menu (before the dispatcher's own row action
  // rendered) closed it out from under the pointer. Anchoring on the two
  // real island ids restores the intent against shell.js's actual markup.
  //
  // The More-menu half of the listener below is DORMANT · F-30b — see the one
  // record at state/index.js's `moreMenuOpen`. The account-menu half is live.
  document.addEventListener('click', (event) => {
    if (!state.accountMenuOpen && !state.moreMenuOpen && !state.notifMenuOpen) return;
    if (state.accountMenuOpen && !event.target.closest('#acctbtn, #acctmenu')) {
      state.accountMenuOpen = false;
      render();
    }
    if (state.moreMenuOpen && !event.target.closest('.tb-more-wrap')) {
      state.moreMenuOpen = false;
      render();
    }
    // UNIT S4 (10.6b fix): the notification popover's outside-click close.
    // `.notif-wrap` wraps both `#notifbtn` and `#notifmenu` (layout/shell.js),
    // the same "one ancestor covers trigger + popover" shape `.tb-more-wrap`
    // uses above, rather than an id pair like #acctbtn/#acctmenu — the bell
    // isn't at its group's edge, so its popover isn't a `.cx-r` sibling.
    if (state.notifMenuOpen && !event.target.closest('.notif-wrap, #notifmenu')) {
      state.notifMenuOpen = false;
      render();
    }
  });

  // `input` and `change` carry the SAME backdrop guard as `click`. A field
  // inside a dialog whose overlay owns the close verb would otherwise dismiss
  // that dialog on its first keystroke — see `isBackdropEcho`'s header.
  document.addEventListener('input', (event) => {
    const target = event.target.closest('[data-action]');
    if (!target) return;
    if (isBackdropEcho(target, event)) return;
    dispatch(target, 'input', event);
  });

  document.addEventListener('change', (event) => {
    const target = event.target.closest('[data-action]');
    if (!target) return;
    if (isBackdropEcho(target, event)) return;
    dispatch(target, 'change', event);
  });

  // 2026-09-27 optimize-16 W2 integration (u25 F): a row's context menu.
  // Right-click, the Menu key and ⇧F10 all arrive as `contextmenu`; a host
  // opts in with data-context-action="<registered action>". The same
  // reader-refusal gate as dispatch() applies, and the native menu is only
  // suppressed when a registered action actually takes the event.
  document.addEventListener('contextmenu', (event) => {
    const host = event.target && event.target.closest ? event.target.closest('[data-context-action]') : null;
    if (!host) return;
    if (isRefusedForReader(state.collectRole, host)) return;
    if (isRefusedForOwnerData(state, host)) return;
    if (isRefusedForCaptureScope(state.captureScope, host)) return;
    const fn = getRegisteredAction(host.dataset.contextAction, state.route);
    if (!fn) return;
    event.preventDefault();
    _lastDispatchAt = Date.now();
    Promise.resolve(fn(host, state, 'contextmenu', event))
      .catch((e) => console.error('[social-app] context action failed', e));
  });

  document.addEventListener('keydown', _globalKeydown);
}

// THE GLOBAL KEYBOARD FLOOR. Registered by bindEvents() above as the single
// document-level keydown listener; hoisted OUT of that function (verbatim —
// the body below is unchanged) for one reason: it is the only way a suite can
// drive the REAL handler instead of a second, agreeable copy of its branch
// logic. Exported at the foot of this file as `_globalKeydownForTest`, the
// same posture `_resolveRehomeForRestore` already carries.
/* B7 · Is there a confirm dialog on screen and still claiming input?
 *
 * Read through plain DOM calls rather than one compound selector on purpose:
 * `#sa-confirm-root > .sa-confirm-backdrop:not(.is-out)` says the same thing in
 * one line and is the harder line to be sure of, both for a reader and for the
 * test shims in this repo. getElementById + a classList test over the root's
 * own children has no selector semantics to get wrong.
 */
function _liveConfirmDialog() {
  if (typeof document === 'undefined' || typeof document.getElementById !== 'function') return false;
  const root = document.getElementById('sa-confirm-root');
  if (!root || !root.children) return false;
  return Array.prototype.some.call(root.children, (n) => (
    n && n.classList
    && n.classList.contains('sa-confirm-backdrop')
    // `is-out` is stamped on close and the node lingers for up to 350ms while
    // its exit transition runs. A dialog on its way out has given up the key.
    && !n.classList.contains('is-out')
  ));
}

/** Test seam — the REAL predicate the Escape ladder consults, not a copy. */
export function _liveConfirmDialogForTest() { return _liveConfirmDialog(); }

function _globalKeydown(event) {
    /* B7 · ESCAPE IS CONSUMED ONCE, AND THE CONFIRM DIALOG OWNS IT.
     *
     * core/toast.js's confirm dialog mounts OUTSIDE #app, on document.body at
     * `#sa-confirm-root`, and is a layer on the one focus stack
     * (core/focus-layers.js, at the top rank, LAYER_RANK.confirm) for the
     * lifetime of the dialog. The stack's single capture-phase document
     * listener closes it on Escape and stops the key there, so this ladder
     * never sees that Escape. It is not a branch of the ladder below. (Before
     * 1.9 Task 10 the dialog registered its own document-level keydown
     * listener, a second, independent listener on the same event.)
     *
     * Back then, both handlers ran for one keypress. A confirm opened from inside a
     * drawer or an overlay closed ITSELF from its own listener, and the ladder
     * below then found the drawer still open and closed that too: one Escape,
     * two surfaces, and the user watching the thing they were being asked about
     * disappear along with the question.
     *
     * The dialog is at z-index 4500 (95-toast.css) — above the command palette,
     * above everything the ladder knows about — so "whatever is on top
     * consumes Escape first", the rule the Journal branch below already
     * states, puts it first unconditionally. This returns
     * BEFORE the ⌘K branch as well: a confirm is a modal question, and opening
     * the command palette over it would be the same defect wearing a different
     * key.
     *
     * The DOM is the test, not a state flag: the dialog is the only thing that
     * mounts that id, and a flag would be a second source of truth for a fact
     * the document already carries.
     *
     * `:not(.is-out)` matters. The root element is created once and KEPT; what
     * comes and goes is the backdrop, and on close it is stamped `is-out` and
     * left in the DOM for up to 350ms while its exit transition runs. Testing
     * for the backdrop alone would go on swallowing Escape through that window,
     * so a second Escape — the one meant for the drawer underneath, pressed
     * immediately after dismissing the question — would land on nothing. A
     * dialog that is on its way out has already given up its claim on the key.
     */
    if (_liveConfirmDialog()) {
      // release-18: decline the menu-shown keys without letting macOS pass
      // them on to File › Import CSV… / View › Command Palette… behind it.
      if (_isShellMenuKey(event)) event.preventDefault();
      return;
    }
    // 1.9 Task 20: Enter in the Custom range's date fields applies the range.
    if (_scopeFieldEnter(event)) return;
    // SHARED-F I2: while a sheet host is open (Peek, What else, a screen's
    // sheet: a modal at 4400) the shell's own surfaces must not open beneath
    // it. Cmd-K, Shift-Cmd-K, Cmd-?, Cmd-I and `?` are taken and do nothing
    // (preventDefault, so the menu bar does not get them either); `?` typed
    // in a field inside the sheet stays a character. Cmd-Z, Escape and W are
    // not taken here.
    if (_sheetHostKey(event)) return;
    // W-INT-5 (INTERACTION-SPEC.md §2 VERB 5 NAVIGATE): ⌘K/Ctrl+K opens the
    // command palette — the ONE sanctioned new document-capture listener the
    // spec adds for this unit (§2 V5: "a global hotkey has no element to
    // delegate through"). Checked FIRST, unconditionally (even while typing
    // in another field, unlike every other single-letter shortcut below) —
    // this matches the universal cross-app convention (Slack/VSCode/Linear)
    // that ⌘K works from anywhere, including inside a form field. A second
    // ⌘K while already open is a no-op (re-opening would reset the query the
    // user is mid-typing); Esc (below) is the close path.
    // 1.6 B5: ⌘? opens the built-in Help (a second press closes it). On a US
    // layout ⌘⇧/ reports key '?'; some layouts report '/' with shift held.
    if ((event.key === '?' || (event.key === '/' && event.shiftKey)) && (event.metaKey || event.ctrlKey) && !event.altKey) {
      event.preventDefault();
      if (state.help) closeHelp(state); else openHelp(state);
      return;
    }
    // 2026-09-27 optimize-16: ⇧⌘K opens the Questions library (the toolbar's
    // Questions button, Go › All questions). Checked before plain ⌘K.
    if ((event.key === 'k' || event.key === 'K') && (event.metaKey || event.ctrlKey) && event.shiftKey) {
      event.preventDefault();
      if (state.palette && state.palette.open) closePalette(state);
      _dispatchSynthetic('questions-open');
      return;
    }
    if ((event.key === 'k' || event.key === 'K') && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      if (state.palette && state.palette.open) return;
      openPalette(state);
      // A292 FIX — the focus assertion moved INTO render()'s own
      // applyRestore pass (see the "THE PALETTE OWNS FOCUS" block there).
      // The old code focused the input from a single rAF scheduled here,
      // which ran BEFORE applyRestore's double-rAF replay of
      // `restoreFocus(focusSel)` and was therefore silently undone —
      // `document.activeElement` stayed `#main-content` and every keystroke
      // after ⌘K was dropped. render() now owns it, so it holds across the
      // synchronous restore, both rAF replays, and every subsequent
      // per-keystroke re-render.
      render();
      return;
    }
    // The About card is an anchored popover above every route surface: while
    // it is open its own listener (components/about-card.js) consumes Escape,
    // so nothing underneath is closed by the same keypress.
    if (event.key === 'Escape' && _aboutCard && _aboutCard.isOpen()) return;
    // TOPBAR UNIT (overnight-shell unit 1, TASK 1C): ⌘[ / Ctrl+[ back, ⌘] /
    // Ctrl+] forward — KICKOFF §4.1's browser-style history shortcuts.
    // Modifier-gated like ⌘K just above, but — UNLIKE ⌘K, which is
    // deliberately global even while a text field is focused (the universal
    // cross-app "search works from anywhere" convention its own comment
    // documents) — this DOES respect the typing guard: a bracket is a
    // literal character someone editing a caption/URL/code field could
    // genuinely be typing, so hijacking it there would eat real input.
    // Mirrors the `?` binding's own INPUT/TEXTAREA/SELECT activeElement
    // check just below (not `_isTypingContext()` — that helper gates the
    // separate render-DEFER mechanism, TYPE-01, and no keydown branch in
    // this handler consults it directly). `_lastDispatchAt` is stamped
    // explicitly here (mirrors `_keyboardRender()`'s own stamp) since
    // historyBack/historyForward funnel into rerenderWithLoad()'s render()
    // calls directly, not through dispatch() (which stamps it for every
    // click/input/change) — without this a Back/Forward keypress arriving
    // >800ms after the last dispatch, while focus happens to sit in some
    // OTHER text field, could be silently deferred by the typing guard.
    if ((event.key === '[' || event.key === ']') && (event.metaKey || event.ctrlKey)) {
      const el = document.activeElement;
      const tag = el && el.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      event.preventDefault();
      _lastDispatchAt = Date.now();
      const travel = event.key === '[' ? historyBack : historyForward;
      travel(state, { rerenderWithLoad }).catch((error) => {
        console.error('[social-app] history travel failed', error);
        state.loading = false;
        render();
      });
      return;
    }
    // optimize-16 item 7 → U16 (2026-09-24): ⌘1–⌘6 / Ctrl+1–6 follow the
    // (1.7 U0: ⌘6 is the events Calendar, the sixth row)
    // SIDEBAR's own top-level order (layout/shell.js SIDEBAR_SHORTCUTS —
    // Today · Audience · Releases · Content · Reports, 2026-09-27 optimize-16
    // sidebar second pass: Pitching folds back into Releases and loses its
    // shortcut). NOT while the palette is open — there ⌘1–⌘4 already pick a
    // scope satellite (the palette branch below owns them). The key clicks
    // the row's own button, so it runs the exact dispatcher path a pointer
    // click does (liquid indicator fence, history push, load, or the
    // screen's in-page switch when already on that screen) — no second
    // navigation path. A digit with ⌘ is never typed text, so this works
    // from inside a field, like ⌘K.
    if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey
        && /^[1-6]$/.test(event.key)
        && !(state.palette && state.palette.open)) {
      const navId = SIDEBAR_SHORTCUTS[Number(event.key) - 1];
      const tabBtn = navId
        ? document.querySelector(`#sidebar button.tab[data-nav-id="${navId}"]`)
        : null;
      if (tabBtn) {
        event.preventDefault();
        _lastDispatchAt = Date.now();
        tabBtn.click();
      }
      return;
    }
    // U16: ⌘\ / Ctrl+\ collapses or restores the sidebar (the Finder/Xcode
    // convention), by clicking the title bar's own toggle — one path. Skipped
    // while the palette is open (it owns the keyboard) and when the window is
    // narrow enough that the rail is automatic (the toggle is not drawn).
    // w1d (DESIGN-1.6 §5.1 keyboard map): ⌃⌘S is the app sidebar's own
    // shortcut (⌥⌘S belongs to the Music/Content list pane); ⌘\ stays.
    const _ctrlCmdS = event.ctrlKey && event.metaKey && !event.altKey && !event.shiftKey
      && (event.key === 's' || event.key === 'S' || event.code === 'KeyS');
    if ((_ctrlCmdS || (event.key === '\\' && (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey))
        && !(state.palette && state.palette.open)) {
      if (_toggleSidebarFromShortcut()) event.preventDefault();
      return;
    }
    // release-18 (shell unit): ⌘I is File › Import CSV… (the menu shows the
    // key; this is its one keyboard path). A focused figure keeps ⌘I for its
    // provenance card (components/about-card.js), and a reader's open-import
    // is refused by the dispatcher.
    if ((event.key === 'i' || event.key === 'I') && (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey
        && !(state.palette && state.palette.open)) {
      const el = document.activeElement;
      if (el && typeof el.matches === 'function' && el.matches('.pp-num[data-pp]')) return;
      event.preventDefault();
      _dispatchSynthetic('open-import');
      return;
    }
    // `?` opens the keyboard cheat-sheet (spec §4.3 — "always one key away").
    // Never hijacks the key while typing in a field (a caption/search box
    // containing a literal "?" must not pop the sheet).
    if (event.key === '?' && !event.metaKey && !event.ctrlKey) {
      const el = document.activeElement;
      const tag = el && el.tagName;
      // U3.4 (audit F-43): the ONE text field this guard must not protect is
      // the palette's own query box. The palette takes focus into that input
      // the moment it opens, so with a bare tag check `?` was unreachable for
      // as long as the palette was up — it typed a literal "?" into the search
      // instead. An open palette is a navigation surface, not composition, so
      // `?` there is a request for the cheat-sheet. toggleShortcutSheet()
      // already enforces the single-open invariant (it clears ctx.palette), so
      // this hands the palette off to the sheet rather than stacking them.
      const paletteOpen = !!(state.palette && state.palette.open);
      if (!paletteOpen && (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT')) return;
      event.preventDefault();
      toggleShortcutSheet(state);
      // W3 LIVE-QA (F-43 send-back): `_keyboardRender()`, never a bare
      // `render()`. The ⌘K palette parks focus in its own <input>, so the
      // TYPE-01 typing guard (`_shouldDeferForInteraction`) sees a text-entry
      // context; with no `_lastDispatchAt` stamp, a `?` arriving >800 ms after
      // the last dispatch flipped `state.shortcutSheetOpen` and then had its
      // repaint DEFERRED — state moved, nothing painted, and the palette the
      // sheet just superseded stayed on screen. The ⌘[ / ⌘] branch above
      // stamps the clock for this exact hazard; this is the same stamp, via
      // the shared helper.
      _keyboardRender();
      return;
    }
    // Palette-open keyboard floor: Esc closes, ArrowUp/Down move the active
    // row, Enter executes the active row. Checked BEFORE every other branch
    // below (including the D-38 Enter/Space activation and the E-10
    // calendar-grid arrow-nav) so an open palette never leaks its own
    // navigation keys to some other handler — mirrors the Lens's identical
    // "checked before D-38/E-10" posture (W-INT-2).
    if (state.palette && state.palette.open) {
      if (event.key === 'Escape') {
        // U-LC1 (Liquid Command) · APPLE-MOTION-SPEC.md §1.4 two-phase
        // Escape. escapePalette() (command-palette.js) decides whether this
        // keypress starts the evaporate→retract clear (query non-empty,
        // palette stays open) or hands off to closePalette()'s existing
        // full-close path (query already empty, or this Escape interrupts an
        // already-running clear) — never a second dismissal mechanism, only
        // a state-machine layered in front of the one that already exists.
        // _keyboardRender() (not a bare render()) stamps the typing-guard
        // clock exactly like every other branch in this ladder; the state
        // machine's own async follow-up phases re-render themselves via
        // ctx._render() once their timers fire (well inside that window).
        //
        // U-LC1 RESCUE (send-back 5): phase 1 leaves the palette OPEN, so it
        // repaints the palette alone — the full app render this used to take
        // cost ~186ms and froze the 60ms evaporate it was supposed to start.
        // The CLOSE outcome still takes `_keyboardRender()`: a close needs the
        // transient family's exit travel, its opener restore, and the shell
        // underneath repainted.
        escapePalette(state);
        if (state.palette && state.palette.open) _palettePaint();
        else _keyboardRender();
        return;
      }
      // U-LC1 · ⌘1..⌘4 pick a scope satellite (director addendum item 1:
      // PALETTE-OPEN-ONLY, wired here inside the existing open gate rather
      // than as a global document-capture branch). Live-QA send-back 3: these
      // were advertised in every satellite's aria-label and in the hint chips
      // and did nothing at all — an accelerator the surface promises and does
      // not honour. The digit→scope mapping itself lives with PALETTE_SCOPES
      // in components/command-palette.js; this branch only routes the key.
      if ((event.metaKey || event.ctrlKey) && !event.altKey
          && paletteScopeShortcut(state, event.key)) {
        event.preventDefault();
        _palettePaint();
        return;
      }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        const results = paletteScopedResults(state);
        const dir = event.key === 'ArrowDown' ? 1 : -1;
        const cur = state.palette.activeIndex || 0;
        const next = Math.max(0, Math.min(cur + dir, Math.max(results.length - 1, 0)));
        state.palette = { ...state.palette, activeIndex: next };
        // W5 GATE NEW-1 — `_keyboardRender()`, never a bare `render()`. Same
        // class as F-43 one branch above, and the palette is the WORST place
        // for it: the palette parks focus in its own <input>, so
        // `_isTypingContext()` (:964) is true for the entire life of the
        // surface and `_shouldDeferForInteraction()` (:989-993) swallowed
        // every arrow keypress that arrived more than 800 ms after the last
        // dispatch. `state.palette.activeIndex` moved and NOTHING repainted:
        // the highlight stayed put, and because command-palette.js recomputes
        // `activeId` at render time (:277, :289) the input's
        // `aria-activedescendant` and the rows' `aria-selected` stayed on the
        // old row too — a screen reader was told the selection had not moved.
        // Arrow navigation is unambiguously user-initiated, so it stamps the
        // clock exactly like a click, via the shared helper.
        //
        // The other keys in this block are already covered: Escape and Enter
        // above go through `_keyboardRender()` / a real row `.click()`
        // dispatch, and the palette registers no Home/End/PageUp/PageDown
        // branch — every other key falls through to `palette-search`, which is
        // a registered action and therefore dispatch-stamped by construction.
        //
        // U-LC1 RESCUE: `_palettePaint()` rather than `_keyboardRender()`. It
        // makes the SAME `_lastDispatchAt` stamp — that half of the fix above
        // is untouched and still load-bearing — and repaints only the open
        // palette. An arrow step moves one row's highlight and one ARIA
        // attribute; it never needed the whole app rebuilt. The live input's
        // `aria-activedescendant` is written by the mount's own search-row
        // patch (components/palette-mount.js), so the screen-reader guarantee
        // this comment documents holds on the palette-only path too.
        _palettePaint();
        return;
      }
      if (event.key === 'Enter') {
        event.preventDefault();
        const results = paletteScopedResults(state);
        const entry = results[state.palette.activeIndex || 0];
        // 2026-09-27 optimize-16 cmdk: ⌘Return opens the full page.
        state.palette = { ...state.palette, full: !!(event.metaKey || event.ctrlKey) };
        if (entry) {
          // Synthesizes the identical dispatch a row click fires — same
          // "reuse the existing dispatcher, no second action path" posture
          // scope-brush.js's brush-commit and W-INT-4's `c` keybinding both
          // already use (find the real row button, call its own .click()).
          const row = document.getElementById(`pal-opt-${state.palette.activeIndex || 0}`);
          if (row) row.click();
          void entry; // referenced for clarity only; the click drives execution
        }
        return;
      }
      // Every other key (typing) falls through to the normal input/dispatch
      // flow — 'palette-search' (registered action) handles the live filter.
      return;
    }
    // 1.9 F6: ⌘Z undoes the last change, on any screen (core/undo-stack.js,
    // ruling R7: one rule). The confirm dialog and the palette come first
    // (both return above). In a text field it takes nothing and the browser
    // undoes the text; ⌘⇧Z is never taken.
    if (handleUndoKey(event)) return;
    // `?` sheet's own Esc close (no other overlay open at the same time —
    // opening the palette already supersedes the sheet, see toggleShortcutSheet).
    if (event.key === 'Escape' && state.shortcutSheetOpen) {
      state.shortcutSheetOpen = false;
      _keyboardRender();
      return;
    }
    // TOPBAR UNIT (overnight-shell unit 1, TASK 1C): Esc closes whichever
    // topbar popover is open (brief item 2). At most one is ever open at a
    // time (their own toggle actions enforce "opening one closes the
    // other"), so these two branches never both fire for the same keypress.
    if (event.key === 'Escape' && state.accountMenuOpen) {
      state.accountMenuOpen = false;
      _keyboardRender();
      _refocusAfterEscape('[data-action="account-menu-toggle"]');
      return;
    }
    if (event.key === 'Escape' && state.moreMenuOpen) {
      state.moreMenuOpen = false;
      _keyboardRender();
      _refocusAfterEscape('[data-action="more-menu-toggle"]');
      return;
    }
    // UNIT S4 (10.6b fix): Esc closes the notification popover, same shape as
    // the two branches just above.
    if (event.key === 'Escape' && state.notifMenuOpen) {
      state.notifMenuOpen = false;
      _keyboardRender();
      _refocusAfterEscape('[data-action="notif-menu-toggle"]');
      return;
    }
    // Customizer (1.6 B4): Escape = Revert + close (Done keeps; Esc is the undo).
    if (event.key === 'Escape' && state.customizer) {
      event.preventDefault();
      closeCustomizer(state, { revert: true });
      return;
    }
    // Help (⌘?): Escape closes it and returns focus to whatever opened it.
    if (event.key === 'Escape' && state.help) {
      event.preventDefault();
      closeHelp(state);
      return;
    }
    // "What's new": Escape dismisses exactly as the ✕ / backdrop / "Got it" do,
    // including recording the version as seen — a keyboard dismissal must not
    // leave the popup queued up for the next launch. Placed with the other
    // overlay branches; there is no in-flight state to guard against.
    if (event.key === 'Escape' && state.whatsNew) {
      const _wnVersion = state.whatsNew.version;
      state.whatsNew = null;
      if (_wnVersion) markVersionSeen(_wnVersion);
      _keyboardRender();
      _refocusAfterEscape('[data-action="whats-new-open"]');
      return;
    }
    // Status (2026-10-01, owner: "fix the esc"): Restore, Storage and
    // Diagnostics sheets and every confirm step back one layer, as their
    // Cancel / Done do, and focus returns to the control that opened them.
    if (event.key === 'Escape' && state.route === 'status') {
      const _st = statusEscape(state);
      if (_st) {
        event.preventDefault();
        _keyboardRender();
        if (_st.focus) _refocusAfterEscape(_st.focus);
        return;
      }
    }
    if (event.key === 'Escape' && state.importState.open) {
      if (state.importState.phase === 'detecting' || state.importState.phase === 'committing') return;
      state.importState = { ...state.importState, open: false, phase: 'idle' };
      _keyboardRender();
      return;
    }
    // PD-23: Esc closes the Pitch Desk's Log-pitch modal. It declared
    // `role="dialog" aria-modal="true"` and was absent from this entire cascade —
    // twelve other overlays close on Escape and this one had no keyboard exit at
    // all. Mirrors the importState branch above: refuse while the save is
    // in-flight (closing mid-write would strand a pitch the user believes was
    // logged), and clear the draft on the way out exactly as the ✕ does.
    // The Tab trap and focus-on-open live with the dialog, in
    // screens/music/pitching/handlers.js via components/dialog-focus.js.
    if (event.key === 'Escape' && state.playlistingLogPitchOpen) {
      if (state.playlistingLogPitchBusy) return;
      state.playlistingLogPitchOpen = false;
      state.playlistingLogPitchDraft = {};
      state.playlistingLogPitchError = '';
      _keyboardRender();
      _refocusAfterEscape('[data-action="playlisting-log-pitch"]');
      return;
    }
    // PD-23: same gap on the approval-digest drawer, which is read-only, so
    // there is no in-flight state to guard.
    if (event.key === 'Escape' && state.pitchdeskDigestOpen) {
      state.pitchdeskDigestOpen = false;
      _keyboardRender();
      _refocusAfterEscape('[data-action="pitchdesk-digest-open"]');
      return;
    }
    // Phase 8: Esc closes the Team & Devices pairing modal (bearer secrets are
    // nulled). Not while a confirm is mid-flight.
    if (event.key === 'Escape' && state.teamPair && state.teamPair.open) {
      if (state.teamPair.phase === 'confirming') return;
      state.teamPair = null;
      _keyboardRender();
      return;
    }
    // FU-SY-8: the same treatment for the CLOUD team's invite/accept dialog.
    // Nulling the modal is what drops the one-shot invitation token, so Escape
    // has to reach the same clearing path the close buttons use — a dialog a
    // keyboard user cannot dismiss would otherwise leave the token on screen.
    // Not while a call is in flight, matching the pairing branch above.
    if (event.key === 'Escape' && state.cloudTeamModal && state.cloudTeamModal.open) {
      if (state.cloudTeamModal.submitting) return;
      state.cloudTeamModal = null;
      _keyboardRender();
      return;
    }
    if (event.key === 'Escape' && state.artistDrawer) {
      if (state.artistDrawer.busy) return;
      state.artistDrawer = null;
      _keyboardRender();
      return;
    }
    if (event.key === 'Escape' && state.activity.open) {
      state.activity.open = false;
      _keyboardRender();
      return;
    }
    // S7-AXE-CLOSE-2: Esc closes the Audience capability matrix's per-cell
    // honest-explanation popover (screens/audience/handlers.js's
    // 'audience-cell-toggle', mirrored into ctx.audienceCellOpen at render
    // time by screens/audience/index.js). Enter/click already open+close it;
    // this was the missing keyboard-floor close path (axe re-verify FAIL —
    // every other overlay in this cascade closes on Esc, this one didn't).
    // No preserveScrollAround: the popover is an absolutely-positioned
    // overlay within its own matrix cell (.aud-cap-cell-wrap.is-open,
    // z-index only) — closing it never reflows surrounding page content.
    if (event.key === 'Escape' && state.audienceCellOpen) {
      state.audienceCellOpen = null;
      _keyboardRender();
      return;
    }
    // W-INT-2: Esc closes a pinned Lens (INTERACTION-SPEC §2 VERB 1's
    // keyboard floor — "Esc closes"). Checked before the D-38/arrow-key
    // branches below so a Lens open on top of a focused chart never leaks
    // Escape through to some other handler.
    if (event.key === 'Escape' && state.lens) {
      closeLens(state);
      _keyboardRender();
      return;
    }
    // UNIT 9 (U9-R1/U9-R2): Esc closes the docked Journal — the third of its
    // three exits (the topbar toggle and the panel's own close X are the
    // other two; all three land on the same `journalOpen` flag). Checked
    // LAST in this cascade on purpose: unlike every branch above it, the
    // Journal is not a transient overlay — it is a persistent shell zone
    // that survives navigation. Any transient overlay open on top of it must
    // therefore consume Escape first, or a single keypress would close the
    // panel out from under an open Lens/drawer/menu.
    if (event.key === 'Escape' && state.journalOpen) {
      state.journalOpen = false;
      _keyboardRender();
      // U10-A11Y: same focus-return law as the topbar menus above. The panel
      // is a shell zone rather than a modal, so it never TRAPPED focus — but
      // closing it still deletes the column the keyboard user was standing in.
      _refocusAfterEscape('[data-action="journal-toggle"]');
      return;
    }
    // 1.9 Plan D Releases, Task 8 (design review S11): on the release page,
    // with no layer open, Esc goes back to Releases with focus on the card or
    // row that opened the page (an open ••• menu closes first, alone). Asked
    // after every shell layer above; it declines under a sheet, a modal, a
    // focus-stack layer or while typing.
    if (event.key === 'Escape' && !event.defaultPrevented && !event.metaKey && !event.ctrlKey && !event.altKey && releaseEscape(state)) {
      event.preventDefault();
      return;
    }
    // W-INT-2 / W-INTERACT-FIX-1: resolve which `.chart-hit` datum `i`/Enter
    // should pin a Lens on. Checks the shared chart-tooltip's last-HOVERED
    // hit first (mouse path, unchanged byte-for-byte), then falls back to
    // whichever `.chart-hit[data-inspect]` currently holds KEYBOARD FOCUS
    // (`document.activeElement`) — the gap live-QA caught: a Tab-focused
    // roving-tabindex member (core/roving-tabindex.js, W-INT-6) was a real
    // focus stop but neither `i` nor Enter could open it, because
    // lastHoveredHit() is driven purely by pointerover/pointermove
    // (chart-tooltip.js) and never consults document.activeElement. No-op
    // (returns null) when neither source has a hit — never opens a Lens with
    // fabricated content.
    function _resolveInspectHit() {
      const hovered = lastHoveredHit();
      if (hovered) return hovered;
      const active = document.activeElement;
      if (active && active.hasAttribute && active.classList
          && active.classList.contains('chart-hit') && active.hasAttribute('data-inspect')) {
        return active;
      }
      return null;
    }
    // W-INT-2: `i` pins the Lens on the datum the shared chart-tooltip is
    // CURRENTLY hovering, OR (W-INTERACT-FIX-1) on the `.chart-hit` that
    // currently holds keyboard focus — the spec's own keyboard floor ("the
    // datum is a focus stop... `i` (or Enter) opens the Lens", §2 VERB 1).
    if (event.key === 'i' && !state.lens) {
      const el = document.activeElement;
      const tag = el && el.tagName;
      // Never hijack `i` while the user is typing in a field.
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      const hit = _resolveInspectHit();
      if (!hit) return;
      // The wrapper is the nearest ancestor carrying data-prov-map (the G1
      // stamp) — falling back to the nearest [data-action] ancestor (the
      // convention every chart wrapper already uses, prov-map or not) so a
      // chart with no per-point provenance yet still opens an honest Lens
      // (value/date/series/color only, per the contract's omission rule).
      const wrapper = hit.closest('[data-prov-map]') || hit.closest('[data-action]') || null;
      openLensFromHit(state, hit, wrapper);
      // commitLensRender (not a bare render()) so the Q29 odometer latch is
      // consumed after this one paint — see components/lens.js.
      if (state.lens) commitLensRender(state, render);
      return;
    }
    // W-INTERACT-FIX-1: Enter (or Space) on a FOCUSED `.chart-hit[data-inspect]`
    // also opens the Lens. This is checked before D-38 below because D-38's
    // branch requires `el.dataset.action` truthy on the focused element
    // itself — but the real `lens-open` action lives on the chart's WRAPPER,
    // never on the individual hit-circle (chart-core.js's hitTarget() never
    // stamps data-action), so D-38 was a structural dead end for this
    // element and could never have opened the Lens no matter how it was
    // extended. Mirrors the `i` binding's own resolve/wrapper/open sequence
    // exactly, so keyboard Enter and keyboard `i` behave identically on a
    // focused datum (the spec's own keyboard-map lists them as synonyms:
    // "`i` / Enter — pin the Lens on the focused datum").
    if ((event.key === 'Enter' || event.key === ' ') && !state.lens) {
      const el = document.activeElement;
      if (el && el.classList && el.classList.contains('chart-hit') && el.hasAttribute && el.hasAttribute('data-inspect')) {
        event.preventDefault();
        const wrapper = el.closest('[data-prov-map]') || el.closest('[data-action]') || null;
        openLensFromHit(state, el, wrapper);
        if (state.lens) commitLensRender(state, render);
        return;
      }
    }
    // W-INT-2: arrow-step to the sibling datum while a Lens is pinned (§2 V1
    // keyboard floor). Only engages when a Lens is actually open — otherwise
    // ArrowLeft/Right fall through to the E-10 calendar-grid branch below
    // unchanged.
    if (state.lens && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
      event.preventDefault();
      stepLens(state, event.key === 'ArrowRight' ? 1 : -1);
      commitLensRender(state, render);
      return;
    }
    // W-INT-4 (INTERACTION-SPEC.md §2 VERB 3 COMPARE): `c` pins the FOCUSED
    // pinnable entity (any element stamped [data-pin] by a screen — Music
    // catalog cards, the Explore legend row, Timeline's impact rail — see
    // those screens' own 'compare-pin' data-action button, which this key
    // simply activates via the native button, same as D-38's Enter/Space
    // path below). `Shift+C` opens/closes the tray regardless of focus.
    // Never hijacks the key while typing in a field.
    if ((event.key === 'c' || event.key === 'C') && !event.metaKey && !event.ctrlKey) {
      const el = document.activeElement;
      const tag = el && el.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (event.shiftKey) {
        if (!state.comparePins.length) return;
        state.compareOpen = !state.compareOpen;
        render();
        return;
      }
      const pinTarget = el && typeof el.closest === 'function' ? el.closest('[data-pin]') : null;
      if (!pinTarget) return;
      pinTarget.click();
      return;
    }
    // D-38: keyboard activation for non-button [data-action][role="button"]
    // elements (e.g. calendar day-post items, VOD cards). Enter or Space on a
    // focused element that has a data-action but is not a native <button> or
    // <a> tag gets dispatched as a click-equivalent action — enabling full
    // keyboard navigation without converting every element to a <button>.
    if (event.key === 'Enter' || event.key === ' ') {
      const el = document.activeElement;
      if (!el || !el.dataset || !el.dataset.action) return;
      const tag = el.tagName;
      if (tag === 'BUTTON' || tag === 'A' || tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
      if (el.getAttribute('role') !== 'button') return;
      event.preventDefault();
      dispatch(el, 'click', event);
      return;
    }
    // E-10: arrow-key navigation inside the calendar grid (ARIA grid pattern).
    // Focus moves between gridcell buttons: ±1 column, ±7 rows (the grid is a
    // fixed 7-wide month), Home/End jump to the first/last cell. Cells are all
    // native <button>s so activation comes free; this only moves focus.
    if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) {
      const el = document.activeElement;
      if (!el || el.getAttribute('role') !== 'gridcell') return;
      const grid = el.closest('[role="grid"]');
      if (!grid) return;
      const cells = Array.from(grid.querySelectorAll('[role="gridcell"]'));
      const i = cells.indexOf(el);
      if (i === -1) return;
      let next = i;
      if (event.key === 'ArrowLeft') next = i - 1;
      else if (event.key === 'ArrowRight') next = i + 1;
      else if (event.key === 'ArrowUp') next = i - 7;
      else if (event.key === 'ArrowDown') next = i + 7;
      else if (event.key === 'Home') next = 0;
      else if (event.key === 'End') next = cells.length - 1;
      if (next < 0 || next >= cells.length || next === i) return;
      event.preventDefault();
      cells[next].focus();
    }
}

// Test seams only (same posture as `_resolveRehomeForRestore`): the REAL
// keyboard floor, and the REAL clock the TYPE-01 defer guard consults. A
// keyboard branch that renders without stamping this clock is a branch whose
// repaint `_shouldDeferForInteraction()` can silently swallow — the F-43
// send-back defect.
export function _globalKeydownForTest(event) { return _globalKeydown(event); }
export function _lastDispatchAtForTest() { return _lastDispatchAt; }

// Coalesce activity:update pings. The backend sends one per start and per
// finish across every run; without coalescing, a bulk scrape fans out into
// 7+ rapid re-renders in a row which costs input responsiveness.
//
// When a run transitions from in-flight to finished we also refresh workspace
// + the current route data — otherwise surfaces downstream of scrape output
// (Roster card postCount, Calendar artist-pill count, workspace reach) stay
// frozen on pre-scrape values while the dashboard body updates, which showed
// up as "547 vs 548" cross-card drift during manual QA.
let _activityRefreshTimer = null;
function scheduleActivityRefresh() {
  if (_activityRefreshTimer) return;
  const priorActivity = state.activity.data || {};
  const priorInFlight = new Set((state.activity.data?.inFlight || []).map((run) => run.id));
  const priorPlatforms = new Set((state.activity.data?.platformsInFlight || []).map((run) => run.id));
  // W6-GATE-2: wrapped per schedule (the closure captures prior state at
  // schedule time, so the deferral must re-run THIS callback, not a fresh
  // capture). Same hazard as the cover debounce — a scrape-event tick can
  // fire its full render inside a travel window on any route.
  _activityRefreshTimer = setTimeout(travelDeferredTick(async () => {
    _activityRefreshTimer = null;
    await refreshActivity({ silent: true });
    const nextActivity = state.activity.data || {};
    const nextInFlight = new Set((state.activity.data?.inFlight || []).map((run) => run.id));
    const nextPlatforms = new Set((state.activity.data?.platformsInFlight || []).map((run) => run.id));
    const boundaries = activityRefreshBoundaries({
      priorActivity,
      nextActivity,
      activeArtistId: state.activeArtistId,
    });

    // Prune step state for finished runs so a prior scrape's "7/20" can't bleed
    // into the next one (scrapeSteps was previously never cleared).
    for (const id of priorPlatforms) if (!nextPlatforms.has(id)) delete state.scrapeSteps[id];
    for (const id of priorInFlight) if (!nextInFlight.has(id)) delete state.scrapeSteps[id];

    // B2 — keep the PERSISTENT per-platform scrape clock anchored/finalized
    // against the freshly-loaded activity, then start/stop the per-second
    // elapsed ticker based on live in-flight work.
    updateScrapeTiming();
    syncElapsedTicker();

    // The dashboard DATA reloads only at the two boundaries the user asked for —
    // when the platforms finish (update #1) and when the comments finish
    // (update #2) — plus when the whole scrape ends. The in-flight banner was
    // removed (live scrape feedback = the top-bar activity pill + per-row state
    // on Scrapers), so every tick just full-renders; the boundary ticks also
    // reload the route data so the dashboard surfaces fresh numbers.
    const {
      platformsDoneBoundary,
      commentsDoneBoundary,
      activeScrapeEnded,
      scrapeEnded,
    } = boundaries;
    if (scrapeEnded) state.scrapeSteps = {};

    if (platformsDoneBoundary || commentsDoneBoundary || activeScrapeEnded || scrapeEnded) {
      try {
        await refreshWorkspace();
        // Data screen's Collect section included (B1, S1-U4: was its own
        // 'scrapers' route) so its rows reflect real backend
        // running/error/complete state at every in-flight boundary.
        //
        // Health section included too (bug fix: a finished scrape's auto-calm
        // acknowledges the resolved failure in the DB, but the Health VM the
        // screen already rendered was a stale snapshot — without this the
        // "Needs attention" row stayed on screen until the user manually
        // triggered a Health action). Scoped to the Health screen being
        // active, and already debounced by this function's own coalescing
        // timer above (_activityRefreshTimer) plus the 200ms tick timer here.
        const dataSectionNeedsReload = state.dataSection === 'collect' || state.dataSection === 'health';
        if (state.route === 'today' || state.route === 'calendar' || (state.route === 'data' && dataSectionNeedsReload)) await loadRouteData();
      } catch (_error) {
        // Keep prior VMs rather than tearing down the UI if a downstream read
        // model transiently fails — the next tick or user action will retry.
      }
      render();
      return;
    }

    // Mid-phase tick (a run started/finished but no data boundary). Full-render
    // so the top-bar activity pill reflects the live count.
    render();
  }, (id) => { _activityRefreshTimer = id; }), 200);
}

// ONB-12 — invoked once per Stage 2A JSON→SQLite backfill 'finish' push
// (boot/subscriptions.js's importBootstrap.onUpdate). Deliberately the SAME
// refetch shape scheduleActivityRefresh's own data-boundary branch uses just
// above (refreshWorkspace + loadRouteData + render) rather than a new
// invalidation mechanism — the backfill fires one 'start' and one 'finish'
// per process lifetime (no fan-out to coalesce), so this skips that
// function's debounce timer and calls straight through.
async function handleBackfillFinished() {
  try {
    await refreshWorkspace();
    await loadRouteData();
  } catch (_error) {
    // Same posture as scheduleActivityRefresh's boundary reload: keep
    // whatever VMs are already on screen rather than tearing down the UI on
    // a transient read failure. The next user action or route change retries.
  }
  render();
}

/* DEAD, AND NOW EXPLICITLY SO — the timer is gone, the seam is not.
 *
 * This coalesced a full render on the routes that showed live per-post step
 * state ("Instagram 7/20"): Data › Collect, and Calendar. BOTH of those routes
 * are gone. 'data' is in RETIRED_ROUTES (core/retired-routes.js) and 'calendar'
 * is rehomed onto Content (REHOMED_ROUTES, router/index.js), so
 * applyRouteAndClearState can never leave `state.route` at either value and the
 * guard below could only ever return.
 *
 * What that cost was not nothing: a 20-post enrichment emits ~20 progress
 * events in 60s, and each one armed a 250ms deferred timer that woke up, read
 * two pieces of state, and returned. The timer, the guard and the render call
 * are removed; step progress is surfaced by the activity panel and the status
 * rail, neither of which comes through here.
 *
 * The FUNCTION stays because boot/subscriptions.js takes it as an injected
 * hook and calls it from two scrape handlers. Removing it would be a change to
 * that module's contract for no behavioural gain — and if a future surface
 * genuinely wants per-step repaints, this is where it goes.
 */
function scheduleStepRerender() { /* no reachable consumer — see above */ }

// B2 — live elapsed-time ticker. While any scrape run is in flight, fire a
// once-per-second render so the scrapers view's elapsed-time counter (derived
// from inFlight[].startedAt, threaded via ctx) advances visibly. The interval
// is self-cancelling: each tick re-checks for in-flight work and stops itself
// the moment nothing is running, so there's no idle 1s wakeup loop.
let _elapsedTickTimer = null;
function _anyScrapeInFlight() {
  const a = state.activity.data || {};
  return ((a.inFlight && a.inFlight.length) || 0) > 0
    || ((a.platformsInFlight && a.platformsInFlight.length) || 0) > 0
    || ((a.commentsInFlight && a.commentsInFlight.length) || 0) > 0;
}

// Grace window bridging the posts-run → comments-run gap (a platform briefly has
// NO in-flight run between its two phases). We only finalize a platform's timer
// once it's been idle longer than this, so the live counter survives the hand-off.
const SCRAPE_TIMING_GRACE_MS = 4000;

// PERSISTENT per-platform scrape clock (B2 fix). A scrape is two sequential runs
// per platform (posts, then comments — different runId/startedAt), so anchoring
// the row's elapsed to the matched run resets it mid-scrape. This walks every
// in-flight pool, anchors each running platform's startedAt to its EARLIEST
// in-flight run, and finalizes (records lastMs + clears startedAt) only after a
// platform has been idle past the grace window. Idempotent; safe to call every
// tick + every activity refresh. Date.now() is the renderer's clock.
function updateScrapeTiming() {
  const a = state.activity.data || {};
  const now = Date.now();
  const pools = [a.inFlight, a.platformsInFlight, a.commentsInFlight];

  // platformKey → earliest in-flight run startedAt (epoch-ms) across all pools.
  const earliestByPlatform = {};
  for (const pool of pools) {
    if (!Array.isArray(pool)) continue;
    for (const run of pool) {
      if (!run || !run.platform) continue;
      let started = run.startedAt ? new Date(run.startedAt).getTime() : NaN;
      if (!Number.isFinite(started)) started = now; // missing/unparseable → clock now
      const prev = earliestByPlatform[run.platform];
      if (prev == null || started < prev) earliestByPlatform[run.platform] = started;
    }
  }

  const timing = { ...state.scrapeTiming };

  // Running platforms: anchor startedAt once (preserve any prior lastMs), bump lastSeen.
  for (const platform of Object.keys(earliestByPlatform)) {
    const entry = timing[platform] || {};
    timing[platform] = {
      startedAt: entry.startedAt != null ? entry.startedAt : earliestByPlatform[platform],
      lastSeen: now,
      lastMs: entry.lastMs != null ? entry.lastMs : null,
    };
  }

  // Tracked-but-not-running platforms: finalize once idle past the grace window.
  for (const platform of Object.keys(timing)) {
    if (Object.prototype.hasOwnProperty.call(earliestByPlatform, platform)) continue;
    const entry = timing[platform];
    if (!entry || entry.startedAt == null) continue;
    if (now - (entry.lastSeen || entry.startedAt) > SCRAPE_TIMING_GRACE_MS) {
      const ms = Math.max(0, (entry.lastSeen || now) - entry.startedAt);
      timing[platform] = { startedAt: null, lastSeen: entry.lastSeen || null, lastMs: ms };
    }
  }

  state.scrapeTiming = timing;
}
// True while any platform still carries an un-finalized startedAt in the
// persistent clock. Keeps the ticker alive past the last in-flight run so the
// grace-window finalize (which records lastMs) actually fires + renders, instead
// of freezing the moment the comments run drops out of flight.
function _anyTimingPending() {
  const t = state.scrapeTiming || {};
  return Object.keys(t).some((k) => t[k] && t[k].startedAt != null);
}
function syncElapsedTicker() {
  const running = _anyScrapeInFlight();
  if ((running || _anyTimingPending()) && !_elapsedTickTimer) {
    _elapsedTickTimer = setInterval(() => {
      // Advance the persistent clock + run the grace-window finalize each tick so
      // a platform that just dropped out of flight (posts→comments gap, or the
      // final comments run finishing) is timed/finalized on time.
      updateScrapeTiming();
      // W6-GATE-2: an INTERVAL cannot defer-and-re-arm (it re-fires on its
      // own), so it skips the render tick while a travel is on screen — the
      // clock above still advanced, and the next second lands long after any
      // 210ms travel, so nothing is lost (including the stop-branch's final
      // "took …" render below, which just waits one tick) and nothing can
      // starve.
      if (isIndicatorTraveling()) return;
      // Stop only once nothing is in flight AND every platform's timer has been
      // finalized (so the "took …" duration has landed and rendered once).
      if (!_anyScrapeInFlight() && !_anyTimingPending()) {
        clearInterval(_elapsedTickTimer);
        _elapsedTickTimer = null;
        render();
        return;
      }
      // A full render rebuilds innerHTML and would wipe a half-typed value (and
      // focus) out of the inline FB manual-entry form, whose <input> reads from
      // live DOM. Hold the tick while that form is open.
      if (state.fbManual) return;
      // Only re-render on surfaces that show a live elapsed counter so we don't
      // churn unrelated views once per second (the activity panel can be open on
      // any route). S1-U4: the Collect surface is now Data's own section (was
      // its own 'scrapers' route). S4-U2: the retired Dashboard's live elapsed
      // counter had no equivalent on Today (its Quick Actions "Collect now"
      // button carries no per-second counter), so 'today' is intentionally NOT
      // added here — a real functional drop covered by the brief's superseded-
      // not-ported KPI-grid/reach-hero note, not an oversight.
      // 154-4/154-6 B1 · THE TICKER REPAINTS ITS OWN REGION, NOT THE DOCUMENT.
      //
      // This line used to call render(), which rebuilt the topbar, the routed
      // body and all nine overlays once a second for the sake of an elapsed
      // counter. That is the amplifier behind two of the measured defects:
      // 100% of clicks that straddled a tick were annihilated (mousedown
      // landed on a node the swap deleted before mouseup), and 30 s of idle
      // time cost 13.6 s of main-thread work.
      //
      // The counter has exactly two homes, and each names its own region:
      //   · the Collect surface's inline counter → REGION_ROUTE
      //   · the Activity panel                   → REGION_OVERLAYS
      // The chrome is never one of them, so the topbar is now untouched by the
      // clock. Nothing is dropped: the same two surfaces repaint on the same
      // schedule they always did, and the per-host string diff means a second
      // in which neither counter's text actually changed writes no DOM at all.
      // The GATE is byte-for-byte the one that was here before — this tick
      // fires on exactly the same seconds it always did. Only its BLAST RADIUS
      // narrowed. 'overlays' is carried by both arms because the scrape status
      // rail (mounted outside `#app`, patched from this same commit) is the
      // third live elapsed readout, and it updated on every second the old
      // gate passed; dropping it would freeze a counter this unit did not set
      // out to touch.
      const _onCollect = state.route === 'data' && state.dataSection === 'collect';
      if (_onCollect || state.activity.open) {
        requestRender(_onCollect ? [REGION_ROUTE, REGION_OVERLAYS] : [REGION_OVERLAYS]);
      }
    }, 1000);
  } else if (!running && !_anyTimingPending() && _elapsedTickTimer) {
    clearInterval(_elapsedTickTimer);
    _elapsedTickTimer = null;
  }
}

/* DEAD, for the same reason and on the same terms as scheduleStepRerender.
 *
 * Its one repaint condition was `state.route === 'calendar'`, and Calendar is
 * rehomed onto Content (REHOMED_ROUTES) — so the 300ms timer this armed on
 * every creative-model event woke up only to find a route that cannot occur.
 * The other surface that once consumed these chips, the Dashboard's "Top
 * posts", was superseded by Today, which never reads state.creativeByPostId
 * (screens/index.js's barrel comment).
 *
 * Timer removed; the injected hook stays for boot/subscriptions.js.
 */
function scheduleCreativeChipRerender() { /* no reachable consumer — see above */ }

// Parse #/route?key=val&key=val from window.location.hash (or a provided string
// for testing). Returns { route, params } where route is the path segment
// (e.g. 'posts') and params is a plain object of decoded query-string pairs.
// Only called once at boot — one-shot pre-seed of state from the URL.
export function _parseHashParams(hash) {
  try {
    const h = String(hash || '').replace(/^#?\/?/, '');
    const qIdx = h.indexOf('?');
    const route = qIdx >= 0 ? h.slice(0, qIdx) : h;
    const query = qIdx >= 0 ? h.slice(qIdx + 1) : '';
    const params = {};
    if (query) {
      for (const part of query.split('&')) {
        const eqIdx = part.indexOf('=');
        if (eqIdx < 0) continue;
        const k = decodeURIComponent(part.slice(0, eqIdx));
        const v = decodeURIComponent(part.slice(eqIdx + 1));
        if (k) params[k] = v;
      }
    }
    return { route: route || null, params };
  } catch (_) {
    return { route: null, params: {} };
  }
}

// Apply hash-based deep-link params to state (one-shot at boot). Supported:
//   #/posts?platform=tiktok&range=28
//   #/posts?sort=mostViews
//   #/trends
//   #/discography
//   #/music?drill=<encoded>   (W-INT-1: a drilled-into breadcrumb path — see
//                              core/drill-stack.js's serializeStack/
//                              deserializeStack)
// Params pre-seed postsFilter so the first route load picks them up.
// U1.1 (audit F-00): EXPORTED (was module-private) so the retired-route
// rejection matrix can drive the real hash path rather than re-implementing
// it — a second copy of a boot bypass in a test is exactly the drift this unit
// exists to prevent. Purely additive; the boot sequence's own call is
// unchanged, and `_parseHashParams` right above was already exported for the
// same reason.
export function _applyHashParams() {
  const hash = (typeof window !== 'undefined' && window.location && window.location.hash) || '';
  if (!hash || hash === '#' || hash === '#/') return;
  let { route, params } = _parseHashParams(hash);
  // w2a1i (2026-09-25, DESIGN-1.6 §5.5): the short deep-link form
  // `#audience/{section}` is Explore's Audience segment at that section.
  // (`#/audience` — no section form, leading slash — is the RETIRED route
  // and stays rejected below, tests/retired-route-rejection.test.js PATH 3.)
  const audShort = /^#audience(?:\/([a-z]+))?\/?$/i.exec(hash);
  if (audShort) {
    route = 'explore';
    params = { seg: 'audience' };
    if (audShort[1]) params.section = audShort[1].toLowerCase();
  }
  if (!route) return;
  // U1.1 (audit F-00) — BOOT BYPASS #2: this runs AFTER restoreState(), so a
  // `#/data` / `#/admin` / `#/team` hash could re-introduce a retired route
  // that restoreState had already rejected. Delegates to the SAME resolver as
  // the live-navigation choke point; a rejected hash lands on the fallback and
  // seeds no params (they would belong to a screen that no longer exists).
  if (resolveRoute(route).rejected) {
    state.route = RETIRED_FALLBACK_ROUTE;
    // ONE surface, not two. The `showToast('info', noticeFor(route))` that
    // stood here fired the same sentence the banner already carries — live QA
    // saw it land twice and vanish in four seconds. `_raiseRetiredNotice` is
    // now the whole notice, and it persists until the next navigation.
    _raiseRetiredNotice(state, route);
    return;
  }
  // Override the persisted route.
  state.route = route;
  // w2a1i (2026-09-25): an Audience link (`#/explore?seg=audience&section=who`
  // or `#audience/who`) lands on the Audience segment at that section — since
  // release-18, on that section's detail page.
  if (route === 'explore' && params.seg === 'audience') {
    state.exploreSeg = 'audience';
    if (params.section && AUD_SECTION_IDS.includes(params.section)) state.exploreAudTab = params.section;
    // release-18 (Summary → detail): the section names its DETAIL page — a
    // detail id (`section=followers`) or an anchor from the single-page era
    // (`#audience/overtime` → Followers). No section → the overview.
    state.audienceSection = params.section ? audienceDetailFor(params.section) : null;
  }
  // w1d: `#/route?artist=<id>` opens that artist at the route (menu bar and
  // notification deep links). refreshWorkspace() drops an id that is not in
  // the roster, so a stale link can never select a ghost.
  if (params.artist) state.activeArtistId = params.artist;
  // Pre-seed filter state from params.
  if (route === 'posts') {
    const f = state.postsFilter || {};
    if (params.platform) f.platform = [params.platform];
    if (params.sort) f.sort = params.sort;
    if (params.range != null) f.range = Number(params.range) || 0;
    if (params.q) f.q = params.q;
    // Calendar day link: startDate+asOfDate → posts range
    if (params.startDate) f.startDate = params.startDate;
    if (params.asOfDate) f.asOfDate = params.asOfDate;
    state.postsFilter = { ...state.postsFilter, ...f };
  }
  // W-INT-1: restore the drill breadcrumb stack from a shared deep link.
  // params.drill is already decoded once by the query-string loop above
  // (same as every other param) — deserializeStack accepts that plain-JSON
  // shape directly (see its own doc-comment). Malformed/foreign input
  // degrades to an empty stack, never a throw (honest-omission).
  if (params.drill) {
    // U1.1 (audit F-00, verifier send-back) — BOOT BYPASS #3. deserializeStack
    // builds through core/drill-stack.js's pushFrame, which now refuses to
    // admit a frame naming a retired route, so the filter below is already
    // satisfied in practice. It is written explicitly anyway, and at THIS
    // layer, because of what happens on the next few lines: the deepest frame's
    // `sectionKey`/`seed` are applied to `state` by ARBITRARY CALLER-NAMED KEY,
    // straight from the hash — the one place in boot where an attacker-shaped
    // string picks which state field gets written. A retired frame reaching
    // here would have seeded state.dataSection='health' before any screen
    // rendered. Belt-and-braces on a write primitive this permissive is not
    // redundancy, it is the correct posture.
    state.drillStack = deserializeStack(params.drill)
      .filter((frame) => frame && !RETIRED_ROUTES.has(frame.route));
    // The deepest restored frame's own seed (exploreConfig, currentReleaseId,
    // etc.) must actually land on state for the destination screen's load()
    // to see it — mirrors drillTo()'s own seed-application step, just run
    // once here at boot instead of via an afterClear hook (there is no
    // navigateTo/clear-block in play yet at this point in boot).
    const last = state.drillStack.length ? state.drillStack[state.drillStack.length - 1] : null;
    if (last) {
      if (last.bypassNavigate && last.sectionKey && last.section != null) {
        state[last.sectionKey] = last.section;
      } else {
        applySectionForRoute(state, last.route, last.section);
      }
      if (last.seed && typeof last.seed === 'object') {
        for (const [key, value] of Object.entries(last.seed)) {
          state[key] = value;
        }
      }
    }
    // Rail Q (2026-09-24 optimize-16): a reload keeps the window's hash, and
    // Music's hash still carries the Release drill after an in-visit switch to
    // Catalog/Pitching/Playlists (the switch repaints without touching the
    // hash). sa_music_section is written on every paint and cleared on
    // Release, so when it survived it is the newer fact — the sidebar row the
    // user was actually on.
    const savedMusic = restoredMusicSection();
    if (state.route === 'music' && savedMusic) {
      state.musicSection = savedMusic;
      state.musicSectionSeed = true;
    }
  }
}

// Seam E3 (PHASE2-PLAN D-2.1-3) — boot-time stateInit seeding.
//
// Every registered screen may declare def.stateInit (registerScreen, see
// core/screens.js) — an object of { stateKey: initialValue } it used to create
// lazily on first interaction (e.g. dashboard's dashSurgeOpen, Music's
// catalogViewMode). Called once, after screens/index.js's side-effect
// imports have run (all registerScreen() calls are complete) and after
// restoreState() (so a persisted/rehydrated value is never clobbered — this
// only fills in keys that are still `undefined`). This formalizes the two
// known lazy-init ghosts into declared, always-present state, and is the
// single seeding site every future screen's stateInit feeds into — no per-
// screen boot wiring needed.
function seedScreenStateInit() {
  for (const route of getAllScreenRoutes()) {
    const { stateInit } = getScreenMeta(route);
    for (const key of Object.keys(stateInit)) {
      if (state[key] === undefined) state[key] = stateInit[key];
    }
  }
  // 1.7 U0: the two app-level sheets (overlays/drop, overlays/friday-digest)
  // are not routes, so they have no registerScreen() stateInit of their own.
  // Closed (null) until their units open them.
  if (state.dropSheet === undefined) state.dropSheet = null;
  if (state.digestSheet === undefined) state.digestSheet = null;
}

// U1.1 (audit F-00) — BOOT BYPASS #1: a persisted `sa_route` never reaches
// navigateTo(), so restoreState() is one of exactly three paths that would
// otherwise walk straight past the router choke point. This hook DELEGATES to
// resolveRoute() rather than re-deriving the decision (state/index.js cannot
// import router/index.js — router imports `state` FROM it — which is the whole
// reason the hook indirection exists at all). A rejected persisted route lands
// on RETIRED_FALLBACK_ROUTE and toasts once, exactly as a live click would.
//
// A named module-level function rather than an inline literal at the call site
// on purpose: tests/palette-app-wiring.test.js reads a fixed-length window from
// the head of initSocialApp() to pin boot-step ORDERING, and an inline hook body
// pushes later steps out of that window without changing the ordering it checks.
// EXPORTED (U1.1, verifier send-back) so tests/retired-route-rejection.test.js
// can drive the REAL hook rather than re-implementing it — a test that
// re-implements a boot bypass proves only that the test author agrees with
// themselves. Same reason `_parseHashParams`/`_applyHashParams` are exported.
export function _resolveRehomeForRestore(route) {
  const resolved = resolveRoute(route);
  if (resolved.rejected) {
    // BOOT is where a toast is least likely to be seen (it fires before the
    // first paint and expires in four seconds) and where this redirect is most
    // likely to happen — a persisted `sa_route` naming a retired surface is the
    // single commonest trigger. So the toast that stood here is gone and the
    // banner is the whole explanation. state.route is still the REQUESTED id
    // here; restoreState()
    // assigns the returned fallback immediately after this hook returns.
    _raiseRetiredNotice(state, route);
    return { route: resolved.route, section: null };
  }
  return resolved.route === route ? null : { route: resolved.route, section: resolved.section };
}

// ── w1d (2026-09-25 optimize-16) — THE TWO BODY HOSTS (#ambient first in
// <body>, #scroll-edge) for the GLASS unit: layout/body-hosts.js.
export { ensureBodyHosts };

// ── 2026-09-27 optimize-16 nav (owner-approved): ALWAYS OPEN ON TODAY ──────
// `sa_route` still means "the screen the user was on when they quit" (Fix
// P/routeWasRestored() above are UNCHANGED — a saved route is still ON DISK
// and still reported as restored), but it is only put ON SCREEN at boot
// after a CRASH or a RELAUNCH WITHIN TWO MINUTES; an ordinary quit-and-reopen
// later always lands on Today, matching every other launch of the app.
// Two localStorage facts are all this needs — no crash reporter, no IPC:
//   sa_last_open   a heartbeat, refreshed every 20s the app is open.
//   sa_clean_quit  written on the window's own 'unload' — a real quit.
// "Crashed" = the heartbeat is newer than the last clean quit (the 'unload'
// that would have moved sa_clean_quit past it never ran).
const BOOT_ROUTE_RESTORE_WINDOW_MS = 2 * 60 * 1000;
const BOOT_HEARTBEAT_KEY = 'sa_last_open';
const BOOT_CLEAN_QUIT_KEY = 'sa_clean_quit';

function _bootRouteRestoreAllowed() {
  try {
    const heartbeat = Number(localStorage.getItem(BOOT_HEARTBEAT_KEY) || 0);
    const cleanQuit = Number(localStorage.getItem(BOOT_CLEAN_QUIT_KEY) || 0);
    const crashed = heartbeat > 0 && heartbeat > cleanQuit;
    const quickRelaunch = cleanQuit > 0 && (Date.now() - cleanQuit) <= BOOT_ROUTE_RESTORE_WINDOW_MS;
    return crashed || quickRelaunch;
  } catch (_) {
    return false;
  }
}

// The route is still restored (sa_route → state.route, routeWasRestored()) —
// this only decides whether that restored screen is what actually opens —
// and then arms the heartbeat for the NEXT boot's own check. One call so
// initSocialApp's own body stays the short, flat list of boot steps every
// anchor test below already greps by adjacency.
function _settleBootRoute() {
  if (routeWasRestored() && !_bootRouteRestoreAllowed()) state.route = 'today';
  _armBootHeartbeat();
}

// Arms the heartbeat + the clean-quit mark. Called once, after boot has
// decided this launch's route, so a mid-boot throw can never leave a
// heartbeat with no matching listener.
function _armBootHeartbeat() {
  try {
    localStorage.setItem(BOOT_HEARTBEAT_KEY, String(Date.now()));
    window.addEventListener('unload', () => {
      try { localStorage.setItem(BOOT_CLEAN_QUIT_KEY, String(Date.now())); } catch (_) { /* ignore */ }
    });
    const timer = setInterval(() => {
      try { localStorage.setItem(BOOT_HEARTBEAT_KEY, String(Date.now())); } catch (_) { /* ignore */ }
    }, 20000);
    // Node's test runner (tests/*.test.js import initSocialApp against a
    // fake DOM) would otherwise wait on this handle forever; a browser
    // timer has no .unref, so this only ever fires under Node.
    if (timer && typeof timer.unref === 'function') timer.unref();
  } catch (_) { /* no window/localStorage (test env, etc.) — nothing to arm */ }
}

export async function initSocialApp() {
  ensureBodyHosts();
  initSidebarWidth();
  restoreState({ rehome: _resolveRehomeForRestore });
  _settleBootRoute();
  seedScreenStateInit();
  _applyHashParams();
  // W-INT-5: seed the session-once coach-mark dismissal set from localStorage
  // (spec §4.2). Done here (not inside state/index.js's restoreState) to avoid
  // an import cycle — components/command-palette.js imports router/index.js,
  // which imports state/index.js, so state/index.js importing
  // command-palette.js back would cycle. app.js already imports
  // loadSeenCoachMarks for the 'coach-dismiss' action's own re-seed, so this
  // boot-time call is a one-line addition, not a new import.
  state.coachMarksSeen = loadSeenCoachMarks();
  // release-18: numbers follow the user's region from the first render on.
  initFormatLocale();
  if (!window.api) {
    state.route = 'today';
    state.activeArtistId = null;
  }
  applyTheme(state.theme);
  // 1.6 (U16): `ui.navCollapsed` used to belong to the retired icon rail, so
  // an old 'collapsed' choice would hide the new sidebar's labels on first
  // launch. Open it expanded ONCE (marker sa_sidebar16), then honour the
  // owner's own ⌘\ choice from then on.
  try {
    if (!localStorage.getItem('sa_sidebar16')) {
      const ui = (state.profile && state.profile.ui) || {};
      if (ui.navCollapsed) state.profile = { ...state.profile, ui: { ...ui, navCollapsed: false } };
      localStorage.setItem('sa_sidebar16', '1');
    }
  } catch (_) { /* storage unavailable: keep the stored preference */ }
  applyProfile(state.profile);
  // applyProfile only writes html[data-motion]/[data-density]; the tokens those
  // attributes are supposed to swap are ALSO written inline by applyTheme above
  // and inline always wins, so the persisted choice needs this third call to be
  // live from first paint rather than from the first visit to Settings.
  applyAppearanceVars(state.profile, state.theme);
  // U-90 (FR-4) — FINISH ENGINES, BOOTED BEFORE THE FIRST PAINT.
  // Placed immediately after applyTheme/applyProfile/applyAppearanceVars and
  // BEFORE render(): initAppearance() reads the persisted appearance store and
  // seeds the glass level/tier and the backdrop (mounting #field as the first
  // child of <body>, behind everything), so the very first frame already has
  // its substrate and its material parameters rather than acquiring them a
  // paint later. Idempotent and DOM-guarded — every engine no-ops without a
  // document, which is what keeps this safe in the node test environment.
  // The Appearance SHEET is not mounted here: openAppearance() mounts its own
  // content on first open (components/appearance-panel.js), and #appearance is
  // a `chrome-pop` island with a stable freshness hash, so the mounted sheet
  // survives every subsequent #app.innerHTML swap.
  initAppearance();
  // 1.9 Task 9: every committed appearance write (Liveliness, Density, Chart
  // colours, presets, Revert, display memory) copies its fields into
  // state.profile, so the sidebar toggle never re-applies a stale copy
  // (state/profile-sync.js). Installed before the display memory can write.
  installProfileSync(state, onAppearanceChange);
  // 1.6 B4: per-display look memory ("Presenting on a TV" follows the window onto
  // the TV and back); main dispatches sa:display-changed, this listens.
  initDisplayMemory();
  // Landing-route guard (Phase 5): only redirect to the mode's landingRoute on
  // a genuinely fresh boot (route restored to its default 'today' by
  // restoreState() — S4-U2: the home swap, formerly 'dashboard' — never
  // touched by the user yet this session) — a persisted explicit route (e.g.
  // the user was on Trends when they quit) always wins.
  // _booted is still false here (render() hasn't run yet), matching the "fresh
  // boot only" contract; this block runs exactly once per app launch. Runs
  // BEFORE the campaign mode override below so a mid-campaign restart never
  // gets redirected to MODE_CONFIGS.campaign.landingRoute ('music', S5-M4:
  // was 'playlisting') — the campaign lens is a reframe overlay, not a real
  // navigational mode choice, so it must never affect first-boot routing.
  //
  // A293 FIX (owner defect D3) — a guard-generated redirect is NOT a user
  // route choice, so it must never be laundered into `sa_route`. Before this,
  // the boot `persistState()` a few lines below wrote the redirect target to
  // disk, and from the next launch on the app opened there FOREVER — reverting
  // `sa_profile.modeId` back to 'artist' did not undo it, because by then
  // `sa_route` said 'music' on its own account and no UI explained or reset
  // it. `markRouteRedirect()` tells persistState() to leave the user's own
  // last EXPLICIT route on disk for exactly as long as the app is still
  // sitting on the redirect target; the moment the user navigates anywhere
  // else, persistence resumes normally (state/index.js owns that rule).
  if (!_booted && state.profile.modeId !== 'artist' && state.route === 'today') {
    const cfg = MODE_CONFIGS[state.profile.modeId];
    // Fix P (2026-09-24 optimize-16): a SAVED 'today' is the user's own route,
    // not the default — never clobber it (reloading Today used to land on,
    // and light up, Roster).
    if (cfg && cfg.landingRoute && !routeWasRestored()) {
      state.route = cfg.landingRoute;
      markRouteRedirect(cfg.landingRoute);
      // S5-M4: Campaign mode's landing route is Music's Pitching pill (the
      // campaign-relevant section — was the standalone 'playlisting' route).
      // Manager mode's landingRoute ('roster') has no section to seed.
      if (state.profile.modeId === 'campaign' && cfg.landingRoute === 'music') {
        state.musicSection = 'pitching';
      }
    }
  }
  // ── UNIT 9 (bucket O, wired here by J): the dev-only boot screen ─────────
  // Consulted ONCE per launch, and LAST of every route-deciding step above,
  // so an explicit dev switch beats the persisted route, a hash deep link and
  // the mode landing-route guard alike. It cannot go wrong in the other
  // direction: core/dev-switch.js's devScreen() validates against its own
  // DEV_SCREENS list, so it can only ever name 'login', 'onboarding' or
  // 'kit' (the 1.9 kit page) — a typo, a stale value or a hostile string all
  // return null.
  //
  // Onboarding therefore NEVER intercepts a real boot: it appears only when a
  // developer (or the smoke harness) explicitly set `?screen=` or the
  // `sa_dev_screen` key. All three ids sit in state/index.js's DEV_ONLY_ROUTES,
  // which restoreState() refuses to restore from `sa_route` and persistState()
  // refuses to write there — otherwise a developer who once opened
  // `?screen=login` would boot into it forever, with no affordance anywhere in
  // the product to get back out.
  //
  // The getScreen() guard is not padding: an unregistered route would render a
  // blank body with nothing to click, so the override only fires when the
  // screen it names actually exists.
  const bootDevScreen = devScreen();
  if (bootDevScreen && getScreen(bootDevScreen)) state.route = bootDevScreen;
  // Keep "System" theme mode live (Q48). When state.theme.mode === 'system',
  // applyTheme resolves light/dark by reading prefers-color-scheme at apply
  // time — but nothing re-applies if the OS flips appearance while the app is
  // open. Subscribe to the media query so a system-mode user follows the OS in
  // real time. Light/dark modes are explicit and ignore the OS, so we gate on
  // mode === 'system'.
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    const darkMql = window.matchMedia('(prefers-color-scheme: dark)');
    const onSchemeChange = () => {
      if (state.theme && state.theme.mode === 'system') {
        applyTheme(state.theme);
        applyAppearanceVars(state.profile, state.theme);
      }
    };
    if (typeof darkMql.addEventListener === 'function') darkMql.addEventListener('change', onSchemeChange);
    else if (typeof darkMql.addListener === 'function') darkMql.addListener(onSchemeChange);
  }
  // Expose the shared scroll-preserving reload-render to migrated screen
  // handlers (screens/<name>/handlers.js receive `state` as ctx). This keeps
  // the single render path + scroll preservation centralized (rule 2) while
  // letting a registered handler trigger a reload-render without importing app
  // internals.
  state._rerenderWithLoad = () => preserveScrollAround(() => rerenderWithLoad());
  // Render-only, scroll-preserving sibling of the above. Use for purely
  // client-side UI changes (e.g. collapsing a section) that need no backend
  // reload — it re-renders from current state WITHOUT the loading-screen flash
  // that rerenderWithLoad() incurs.
  state._render = () => preserveScrollAround(() => render());
  // U-LC1 RESCUE · the PALETTE-SCOPED repaint. A keystroke, an arrow step, a
  // scope change and each Escape phase change nothing outside the open
  // palette, and paying for a whole-app render (plus a rebuilt glass stack) on
  // every one of them is what live-QA measured as an 85–120ms stall per
  // keystroke and a 60ms evaporate that took 245ms. This patches the mounted
  // surface in place instead. It is NOT a second render path for anything else
  // — components/command-palette.js is its only consumer, it is a no-op when
  // the palette is closed (the mount clears its root and returns), and every
  // state change that touches ANYTHING beyond the palette still goes through
  // `state._render` / `render()` exactly as before.
  // 154-5: was its own `() => mountPaletteSurface(commandPaletteHtml(state))`
  // arrow, a second mount-only path that never re-synced the indicator
  // either — same stale-pill defect as `_palettePaint()` above, just reached
  // via every keystroke (components/command-palette.js:213's `_paint(ctx)`)
  // instead of the arrow-key/Escape/scope-shortcut branches. Now the single
  // fast-path painter, so both call sites share one synced implementation.
  state._renderPalette = _palettePaint;
  // w1d: the palette's action entries run through the same dispatcher a
  // click does (components/command-palette.js, kind 'action').
  state._dispatchAction = (action, data = {}) => _dispatchSynthetic(action, data);
  bindEvents();
  // u2a1 item 4 (2026-09-27 W2 integration): every passport number
  // (`.pp-num[data-action="passport:open"]`) opens the About card. There is no
  // capture-derived dataset clock in state, so `now` stays null and the card
  // omits ages rather than measuring them against the wall clock.
  if (!_aboutCard) _aboutCard = installAboutCard({
    now: null, writer: () => state.collectRole !== 'reader',
    // PLAN-SYNC U9 relabel: a reader's "collected on this Mac" names the writer.
    collectorLabel: () => (state.editionRole === 'reader' || state.collectRole === 'reader' ? writerLabelOf(state.editionSync) : null),
    // 1.6 B5: correct a number from the About card (writer Mac only; the
    // ledger + backup + undo live behind window.api.v2.tools).
    correct: {
      artistId: () => state.activeArtistId || null,
      artistName: () => {
        const list = state.workspace && Array.isArray(state.workspace.artists) ? state.workspace.artists : [];
        const a = list.find((x) => x && x.id === state.activeArtistId);
        return a ? a.name : null;
      },
      canWrite: () => canWriteOwnerData(state),
      api: () => (window.api && window.api.v2 && window.api.v2.tools) || null,
      onChanged: () => { if (typeof state._rerenderWithLoad === 'function') state._rerenderWithLoad(); },
      toast: (kind, text, opts) => showToast(kind, text, opts),
    },
  });
  // Custom dropdown engine — attaches document-level delegated listeners for
  // the .sa-dd-wrap widgets produced by controls.js select(). Idempotent:
  // safe to call multiple times; subsequent calls are no-ops.
  bindDropdownEngine();
  // One shared, cursor-following tooltip for every chart (sparklines + line
  // charts). Idempotent; survives re-renders (listeners on document, element on
  // body).
  initChartTooltip();
  initSidebarRail();
  initChartAnim();
  initChartHover();
  initChartFit();
  // W-INT-3: brush-to-scope drag on any [data-scope-brush]-wrapped chart.
  // Idempotent; commits through the normal data-action pipeline (see the
  // module header comment in components/scope-brush.js).
  initScopeBrush();
  // W-INT-6: roving-tabindex ArrowLeft/Right stepping on any
  // [data-roving-group]'s [data-inspect] members (dense-chart overload
  // mitigation, INTERACTION-SPEC §5.2/§9 item 6). Idempotent; moves focus
  // only — activation stays on the existing D-38 Enter/Space branch.
  initRovingTabindex();
  // 1.9 Plan B, Task 8a (rulings R45, R47): arrows / Home / End inside every
  // `.xtabs` and `.kit-seg` tablist, on every screen (the screens that called
  // initXtabsKeys() before still do; it is idempotent); and the K2 pill's
  // slide carried across a string rebuild. Both idempotent; the carrier runs
  // nothing until a kit tab is pressed.
  initXtabsKeys();
  initListKeys(); // Task 21 (F10, R98): J, K, Enter, Space in [data-list-keys]
  initWhatElseKey(); // Plan D 7b: W opens What else happened
  initKitSegCarry();
  // 1.9 Plan B, Task 19 (K4, ruling R86): the filter field's keys (Backspace,
  // the arrows, Home, End, Enter; an open suggestion list is one watched
  // non-modal focus layer, so Escape closes it first). Idempotent.
  initFilterFieldKeys();
  _initScopeReveal(); // R140: a focused range tab in the narrow top bar scrolls into view
  // 1.9 Plan B, Task 11 (K7): the kit tooltip for every [data-tip] (the
  // Questions button's first). Idempotent, passive, never a focus layer.
  initTips();
  // 1.9 Plan B, Task 20: the top bar's two popovers (the Custom range, the
  // freshness list) open through the K6 engine on every route, so it is
  // booted here rather than by a screen. Idempotent.
  initPopover();
  installMorph(); // 1.9 Plan D, Task 3a: idempotent, one commit subscriber
  installPinDrag(); // 1.9 Plan D, Task 5: once per document; a pin drag never reaches the file drop
  _registerTopbarPops();
  // Geo-map interactivity (zoom/pan/pins). Uses a MutationObserver on #app —
  // same pattern as initChartAnim — so it fires after every render without
  // per-render coupling. Idempotent: elements already bound are skipped via the
  // data-geo-bound guard. No window listener growth: the module installs its
  // window mousemove/mouseup listeners at most once, module-level.
  (function initGeoMapsOnRender() {
    const app = document.getElementById('app');
    if (!app) return;
    // 2026-09-27 perf: rides the one shared commit observer (core/commit-hook.js).
    onAppCommit((records) => { if (hasChildListChange(records)) initGeoMaps(app); });
    initGeoMaps(app); // initial pass
  })();
  // Seam E6: every window.api.*.on*/onProgress boot subscription (activity,
  // creative model + progress, scrape wildcard, updater, storage health,
  // comments progress) is wired from the one boot/subscriptions.js module now.
  // The render/scheduling helpers those handlers need are injected as hooks —
  // they still live here since they have other call sites throughout this
  // file's dispatch/render internals.
  await initSubscriptions({
    render,
    requestRender,
    scheduleActivityRefresh,
    loadCreativeStateForPost,
    creativeThumbnailDataUrl: _creativeThumbnailDataUrl,
    mergeCreativeThumbIntoMap: _mergeCreativeThumbIntoMap,
    scheduleCreativeChipRerender,
    syncElapsedTicker,
    scheduleStepRerender,
    handleBackfillFinished,
  });
  // Kick off app.version in parallel with workspace load. Settings and other
  // "About" surfaces render v${state.appVersion} immediately on first open and
  // used to read "v—" until Usage & Debug was visited first.
  const versionPromise = window.api?.app?.version
    ? window.api.app.version().catch(() => null)
    : Promise.resolve(null);
  // F-01 (runtime identity): version + short git SHA + design generation for
  // the About panel. Same posture as versionPromise — optional-chained and
  // caught, so a preload without the channel simply leaves state.buildIdentity
  // null and the row renders its typed-absent state.
  const buildIdentityPromise = window.api?.app?.buildIdentity
    ? window.api.app.buildIdentity().catch(() => null)
    : Promise.resolve(null);
  // "What's new" (1.5.2): the bundled changelog + the persisted lastSeenVersion,
  // both fired here so they overlap the workspace load rather than adding a
  // serial hop to boot. The adapter never rejects, so there is no .catch here —
  // and the DECISION waits until state.appVersion has resolved below.
  const whatsNewInputsPromise = loadWhatsNewInputs();
  const activityPromise = refreshActivity({ silent: true });
  // DEEP-035 / P4-34: surface any on-disk store corruption the backend
  // detected (and quarantined) while loading settings/accounts. Optional
  // chaining throughout — the shared-tree preload surface is in flux, so a
  // missing store namespace/channel must never crash boot.
  const corruptWarningsPromise = (window.api?.store?.getCorruptWarnings?.() || Promise.resolve([]))
    .catch(() => []);
  await refreshWorkspace();
  // w0i (r2): bind the clock to the active artist, then seed every artist's
  // own capture date once from the existing local coverage read (not awaited;
  // no collection, no new channel).
  bindDatasetClockScope(() => state.activeArtistId || null);
  primeDatasetClock(state.activeArtistId).catch(() => {});
  // w1d: the collect role before the first paint, so a reader's shell never
  // flashes writer controls; a reader restored onto Connections lands on Today.
  // Fix round (2026-09-25): the wait is BOUNDED. The role is seeded at once
  // from what this Mac already knows (the last confirmed role, else the local
  // workspace role — decision 4), then the live read (identity:describe, and
  // identity:memberships — a cloud call — when signed in) gets at most
  // ROLE_BOOT_BUDGET_MS before first paint. A slow or offline network never
  // holds the window blank; a late answer re-renders once if it changed.
  seedRoleForBoot();
  const rolePromise = refreshRole().catch(() => {});
  const roleInTime = await settlesWithin(rolePromise, ROLE_BOOT_BUDGET_MS);
  if (!roleInTime) {
    const seeded = state.collectRole;
    // A late answer that differs from the seed goes through the router
    // (navigateTo / rerenderWithLoad — _applyRoleChange), never a bare
    // render(); before the first paint it waits for that paint.
    rolePromise.then(() => {
      if (state.collectRole === seeded) return;
      _applyRoleChange();
    });
  }
  if (state.collectRole === 'reader' && state.route === 'connections') {
    state.route = 'today';
    // w2a1i: the restored or deep-linked Connections route says why it moved.
    _readerToast();
  }
  // 1.7 M4 — FIRST-RUN WELCOME. Shown ONLY on a virgin profile (no artists, no
  // accounts, not enrolled in a team, never finished or skipped) — the rule and
  // its fail-closed reads live in adapters/welcome-adapter.js. It borrows the
  // dev-only 'onboarding' route (never persisted, never restored), and an
  // explicit dev switch (`?screen=` / sa_dev_screen) still wins. Bounded: a slow
  // read means no Welcome, never a held window.
  if (!bootDevScreen && getScreen('onboarding')) {
    const _showWelcome = await Promise.race([
      loadWelcomeGate(state.workspace),
      new Promise((resolve) => setTimeout(() => resolve(false), 2500)),
    ]);
    if (_showWelcome) {
      state.welcomeFlow = newWelcomeFlow();
      state.route = 'onboarding';
    }
  }
  state.appVersion = await versionPromise;
  state.buildIdentity = await buildIdentityPromise;
  /* "What's new" — the first launch after an update says what changed, in
   * plain English, once. Three outcomes (all decided purely in the adapter):
   * show the modal, silently record this version as seen (fresh install, a
   * downgrade, or a release with no notes), or do nothing at all. The silent
   * seed is deliberately NOT awaited: it is a single settings patch whose
   * failure mode is "show the notes once more", which must not delay first
   * paint. */
  /* THE ONE-TIME BRIDGE (owner ruling 2026-08-29): `lastSeenVersion` ships for
   * the FIRST time in 1.5.2, so every machine already on 1.5.0 has no key — and
   * without a second signal that reads identically to a fresh install, which
   * would silence the notes on exactly the update they were written for.
   *
   * `state.workspace.artists` is that signal, and it is honest: the workspace
   * load has ALREADY completed above (refreshWorkspace(), a few lines up), so
   * this costs no extra read and invents no new channel. A profile with at
   * least one artist is a profile someone has set up and used; a genuinely
   * fresh install has an empty roster until the first artist is added. Only
   * consulted when the key is absent — see the adapter's own header. */
  const _hasExistingData = !!(state.workspace
    && Array.isArray(state.workspace.artists)
    && state.workspace.artists.length > 0);
  const _whatsNew = decideWhatsNew({
    currentVersion: state.appVersion,
    hasExistingData: _hasExistingData,
    ...(await whatsNewInputsPromise),
  });
  state.whatsNew = _whatsNew.vm;
  if (_whatsNew.seed) markVersionSeen(state.appVersion);
  /* F-01 · SAY IT IN THE APP, NOT ONLY IN THE LOG.
   *
   * The first launch after a dev build moves onto its own profile comes up
   * completely empty, and an empty app is indistinguishable from data loss.
   * main.js has always written the explanation — where the old shared profile
   * still is, and how to relaunch against it — to main.log, which is the one
   * place a person staring at an empty window is not looking.
   *
   * It rides `buildIdentity`, a payload the renderer already fetches here, so
   * there is no new IPC channel for this (flagged: the field is additive on
   * app:buildIdentity; the handler and preload mirror are otherwise unchanged).
   *
   * ONE-TIME BY CONSTRUCTION, not by a dismissal flag: main computes the notice
   * once at boot and legacyProfileNotice returns null the moment the derived
   * profile directory exists on disk — which it does from the second launch
   * onward. It is also null in every packaged build. So there is nothing to
   * remember and nothing to suppress. `state.notice` is the existing channel
   * and render() drains it into a dismissible warn toast. */
  const _profileNotice = state.buildIdentity && state.buildIdentity.legacyProfileNotice;
  if (typeof _profileNotice === 'string' && _profileNotice.trim()) {
    state.notice = { kind: 'warn', text: _profileNotice.replace(/^\[main\]\s*/, '') };
  }
  await activityPromise;
  state.corruptWarnings = (await corruptWarningsPromise) || [];
  state.loading = false;
  await loadRouteData();
  // TOPBAR UNIT (overnight-shell unit 1, TASK 1C): seed the back/forward
  // stack with this boot route as its sole entry — AFTER loadRouteData() so
  // a boot route with a sub-selection (e.g. a persisted 'music' route)
  // snapshots its actual landing section. Boot never goes through
  // navigateTo() (this whole function loads directly), so without this seed
  // the very first REAL navigation would have nothing to go Back to.
  seedHistory(state);
  persistState();
  render();
  // "What's new" — the ENTRY half of the aria-modal promise (renderer-security
  // audit send-back, 1.5.2). components/dialog-focus.js's trap only KEEPS focus
  // inside; something has to put it there, and both sibling overlays do that
  // themselves (import-csv via its own observer, the artist modal from here).
  // Called once, right after the boot render that mounts it, because
  // focusFirstIn() defers a single frame and the node does not exist until this
  // paint. '.wn-ok' names the affordance a reader actually wants — "Got it" —
  // rather than the close ✕ that happens to come first in DOM order.
  if (state.whatsNew) focusFirstIn('.wn-modal', '.wn-ok');
  // w1d: the bell covers both artists; read once after first paint (never on
  // the critical path), then repaint the chrome with the real count.
  refreshNotifyBell().then(() => render()).catch(() => {});
  // 1.6 B5: the Status dot, read once after first paint, then every five minutes.
  refreshStatusDot().then((changed) => { if (changed) render(); }).catch(() => {});
  setInterval(() => { refreshStatusDot().then((changed) => { if (changed) render(); }).catch(() => {}); }, STATUS_DOT_MS);
  // PLAN-SYNC U9: edition status on boot, beside the Status dot, and on change.
  // A changed edition role re-routes (the gated controls change); a changed
  // status only repaints the strip.
  // release-18 insights (fix round 2): when a team edition was APPLIED here
  // (the applied mark moved — never on a heartbeat) and Today is open, its
  // cards re-read now, last numbers kept under the stale marker.
  let _appliedMark = null;
  const _onEdition = (kind) => {
    const mark = state.editionSync && typeof state.editionSync.appliedMark === 'string' ? state.editionSync.appliedMark : null;
    const arrived = mark != null && _appliedMark != null && mark !== _appliedMark;
    if (mark != null) _appliedMark = mark;
    if (arrived && state.route === 'today' && kind !== 'role') {
      import('./screens/today/handlers.js').then((b) => {
        if (typeof b.revalidateBoardNow === 'function') b.revalidateBoardNow();
      }).catch(() => {});
    }
    if (kind === 'role') rerenderWithLoad(); else if (kind) render();
  };
  refreshEditionSync().then(_onEdition).catch(() => {});
  setInterval(() => { refreshEditionSync().then(_onEdition).catch(() => {}); }, STATUS_DOT_MS);
  onEditionChanged(() => { refreshEditionSync().then(_onEdition).catch(() => {}); });
  // PLAN-TEAM-SYNC U8: a lease changed hands — re-read the lane if it is open.
  onTeamCaptureChanged(() => {
    // Release 18 sync-wire fix round 1: Settings › Team's Streaming captures row
    // (the capture gate opened, the switch changed) is re-read where it is drawn.
    if (state.route === 'settings' && state.settingsChassis && state.settingsChassis.team) {
      import('./screens/settings/sections/team.js')
        .then((m) => m.refreshTeamCaptureState(state))
        .then((changed) => { if (changed && state.route === 'settings') render(); })
        .catch(() => {});
    }
    if (state.teamCaptureEnabled !== true || state.route !== 'connections') return;
    Promise.all([loadTeamCaptureStatus(), loadTeamCapturePartitions()])
      .then(([status, partitions]) => { state.teamCaptureStatus = status; state.teamCapturePartitions = partitions; render(); })
      .catch(() => {});
  });
  // w1d integration: a role answer that arrived before this first paint, but
  // after boot had already chosen the route, is applied now, through the router.
  if (_roleApplyPending) { _roleApplyPending = false; _applyRoleChange().catch(() => {}); }
  // w1d: the one "open artist at target" door for code outside the renderer's
  // click path (menu bar, notifications): a window event carrying
  // { artistId, route, section, seg }.
  window.addEventListener('sa:open-artist-at', (ev) => {
    const d = ev && ev.detail && typeof ev.detail === 'object' ? ev.detail : {};
    openArtistAtTarget(d).catch(() => {});
  });
  // w2b2 u211: a Mac notification or menu-bar row click arrives over the
  // nav push and is forwarded to that same window event (one door). The
  // <html data-sa-nav-ready> stamp tells main this listener exists; main holds
  // a click until it sees it (electron/menubar/index.js NAV HANDSHAKE).
  try {
    const nav = window.api && window.api.nav;
    if (nav && typeof nav.onOpenArtistAt === 'function') {
      nav.onOpenArtistAt((d) => {
        const detail = d && typeof d === 'object'
          ? {
            artistId: typeof d.artistId === 'string' ? d.artistId : null,
            route: typeof d.route === 'string' ? d.route : null,
            // w2c (2026-09-27): the app menu's Go items name a tab.
            seg: typeof d.seg === 'string' ? d.seg : null,
            section: typeof d.section === 'string' ? d.section : null,
          }
          : {};
        window.dispatchEvent(new CustomEvent('sa:open-artist-at', { detail }));
      });
      document.documentElement.dataset.saNavReady = '1';
      // w2c (2026-09-27): app-menu commands with no navigation shape.
      if (typeof nav.onMenuCommand === 'function') {
        nav.onMenuCommand((m) => {
          const cmd = m && typeof m.command === 'string' ? m.command : '';
          // SHARED-F I2: a menu click follows the same rule as the keys: nothing opens under an open sheet.
          if (isSheetHostOpen() && cmd !== 'undo' && cmd !== 'room-view' && cmd !== 'sidebar') return;
          if (cmd === 'shortcuts') { _dispatchSynthetic('open-shortcuts'); return; }
          if (cmd === 'undo') { _menuUndo(); return; }
          if (cmd === 'room-view') window.dispatchEvent(new CustomEvent('sa:room-view'));
          if (cmd === 'questions') _dispatchSynthetic('questions-open');
          if (cmd === 'help') _dispatchSynthetic('help-open');
          if (cmd === 'customize') _dispatchSynthetic('customizer-open');
          // release-18 (shell unit): File and View menu items — the SAME paths
          // the in-app keys and buttons take (⌘K's registered palette-open,
          // ⌘\'s title-bar toggle, the Import CSV button's open-import, which
          // the dispatcher refuses on a reader Mac).
          // Guarded by _shellMenuCommand: never over a live confirm, never
          // while the palette owns the keyboard.
          if (_shellMenuCommand(cmd)) return;
        });
      }
    }
  } catch (_) { /* no bridge (tests, browser preview) */ }
  // U-90 (FR-4) — CHROME LISTENERS, INSTALLED AFTER THE FIRST PAINT.
  // Both of these read DOM the shell renders, so they run AFTER render() and
  // not beside initAppearance() above: initChromeShell() binds the two
  // document-level capture listeners that close the chrome popovers, and
  // initScrollEngine() installs the one passive scroll pass AND immediately
  // settles it (its own `controls.apply()`), which needs `#scrimtop` and the
  // route's `.content` scroller to already exist or the chrome would boot at
  // scroll-0 values on a restored, already-scrolled route. Both are idempotent;
  // both return null without a document.
  initChromeShell();
  initScrollEngine();
  // release-18: ONE 60 s clock re-words every [data-relative-time] age.
  initRelativeTimeTicker();
  // U5.4 (audit §8.4) — the ONE delegated pointer/focus writer for the light
  // origin. Document-scoped, so it survives every `#app` innerHTML swap; also
  // idempotent and a no-op without a document.
  initLightOrigin();
  // U5.8 (audit §8.8) — press feedback must BEGIN on pointer-down / key-down,
  // not when activation completes. One delegated pointerdown (capture, passive)
  // and one delegated keydown, both on `document`, so they survive the `#app`
  // innerHTML swap below and reach controls no screen had to opt in. Idempotent
  // and a no-op without a document, exactly like the two calls above it.
  initPressResponse();
  // If a scrape was already running when the app opened, anchor the persistent
  // clock and kick the elapsed-time ticker now — otherwise the live counter
  // stays frozen until the next backend activity event arrives.
  updateScrapeTiming();
  syncElapsedTicker();
}
