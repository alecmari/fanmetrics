// Seam E2 (PHASE2-PLAN D-2.1-2) — the ONE ctx assembly.
//
// Previously app.js built the render context at TWO hand-written call sites:
// renderBody()'s `const ctx = { ... }` object literal (screens read ctx.*),
// and a second, independently-maintained ~14-prop literal at the renderShell(
// {...}) call site. Both were "dead-control" traps — a state key threaded
// into only one of the two left the other's controls reading from undefined.
// buildCtx() is now the single place state → ctx keys are threaded; the
// renderShell call site (still in app.js) derives its shell-only props FROM
// this same shared ctx object instead of re-deriving its own copy.
//
// buildCtx(state, locals) is a pure function of its arguments: it reads only
// `state` and the imported buildCampaignReframe helper, plus the `locals`
// object threading the handful of values renderBody() computes ahead of the
// literal (in-flight/comments/platforms filtered to the active artist, the
// memoized platform-refreshing map, the memoized artist name, and the three
// derived refreshing/umbrella booleans). Those locals depend on renderBody's
// own memoization caches (render-efficiency-12) and so stay owned by
// renderBody — only the object-literal assembly moved here.
import { buildCampaignReframe } from '../adapters/campaign-lens.js';

// Seam E3 (PHASE2-PLAN D-2.1-3) — GLOBAL_CTX_KEYS.
//
// The set of shell-owned ctx keys EVERY screen may read without declaring them
// in its own ctxKeys array (renderer/social/core/screens.js registerScreen
// def.ctxKeys). These are keys the shell itself (layout/shell.js's renderShell)
// consumes from this SAME buildCtx() output (see the sharedCtx.* derivation at
// the renderShell({...}) call site in app.js), plus keys read by 3+ screens'
// view.js (genuinely cross-screen, not screen-specific) — derived by grepping
// `ctx\.` reads across renderer/social/screens/*/view.js (render-time reads
// only; handler-time ctx.foo = … mutations and the ctx._render/
// ctx._rerenderWithLoad dispatch hooks installed onto state at boot are NOT
// render-time ctx property reads and are excluded):
//
//   - route, workspace, activeArtistId, theme, profile: shell chrome (sidebar
//     artist switch, nav mode, theme) + read directly or via renderShell's
//     sharedCtx.* derivation; activeArtistId/workspace also read by 10+/6+
//     screens' view.js (calendar, compare, today, export, health, posts,
//     scrapers(via settings), sync, playlisting, trends, roster).
//   - campaign: renderShell derives campaignStrip from this SAME ctx.campaign
//     (release-detail/view.js also reads it directly).
//   - notice: rendered by renderShell as the dismissible banner AND read
//     directly by 6 screens' view.js (connections, discography, export,
//     scrapers(settings), sync, trends) for screen-local error/notice rows.
//   - loading, routeLoading: routeLoading gates the shared loading-skeleton
//     branch read by 11 screens' view.js; loading is the shell's initial-boot
//     flag.
//   - activity: renderShell's sidebar activity pill AND read by 2 screens'
//     view.js (health, playlisting).
//   - notificationsUnseen: renderShell's notification bell badge
//     (unacknowledged pitch-callout count).
//   - personaOptions, selectedPersonaId: renderShell's route-gated persona
//     selector AND read by 5+ screens' view.js (calendar, compare, posts,
//     trends, settings/personas.js).
//   - mediaCache: post-cover thumbnail cache read by 5 screens' view.js
//     (discography, post-detail, posts, release-detail, scrapers).
//   - artistName: the active artist's display name, read by 6+ screens'
//     view.js/subtitle fns (calendar, discography, playlisting, posts,
//     settings (scraping/personas subtitles), sync, team) — genuinely
//     cross-screen, not screen-specific.
//   - appVersion: shell-owned build/version display (About/Settings chrome;
//     not currently threaded onto ctx by buildCtx, but declared here as a
//     genuinely shell-level key per the brief's explicit GLOBAL_CTX_KEYS list —
//     kept future-proof so a screen reading it never needs its own declaration).
export const GLOBAL_CTX_KEYS = [
  'route',
  'workspace',
  'activeArtistId',
  'theme',
  'profile',
  'campaign',
  'notice',
  'loading',
  'routeLoading',
  'activity',
  'notificationsUnseen',
  'personaOptions',
  'selectedPersonaId',
  'mediaCache',
  'artistName',
  'appVersion',
  // W-INT-1: the DRILL breadcrumb stack. renderShell derives the breadcrumb
  // rail from this SAME ctx.drillStack (layout/breadcrumb-rail.js); genuinely
  // shell-level/cross-screen, not any one screen's own concern.
  'drillStack',
  // W-INT-2 (INTERACTION-SPEC.md §2 VERB 1): the pinned Lens. Genuinely
  // shell-level/cross-screen — any of the 5 shipped screens' chart wrappers
  // may call components/lens.js's lensHtml(ctx) inside their own render, so
  // every screen must be able to read this key without declaring it (same
  // posture as drillStack above).
  'lens',
  // W-INT-3 (INTERACTION-SPEC.md §2 VERB 4 SCOPE, Tier 2): the optional
  // global time-scope ({startMs,endMs,preset} | null). Genuinely cross-screen
  // (Timeline + Explore both adopt it, and a future shared top-bar control
  // would render it at shell level) — same posture as drillStack/lens above.
  'globalScope',
  // 1.9 Plan B, Task 20 (ruling R87): the brief's name for the SAME value as
  // globalScope (one object, two keys; globalScope stays because tests and the
  // shell read it). Screens read ctx.scope from Plan D on; none does yet.
  'scope',
  // 1.9 Plan D Task 8b: each time chart's own window, by chart id
  // (core/scope-state.js chartWindowFor reads it beside ctx.scope).
  'chartWindows',
  // W-INT-4 (INTERACTION-SPEC.md §2 VERB 3 COMPARE, §7 W-INT-4): the pinned
  // Compare Tray set + its expanded/collapsed flag. Genuinely shell-level —
  // components/compare-tray.js renders at the shell (survives route
  // changes), and any screen's pin affordance needs to read comparePins to
  // show its own pinned/pinnable state (e.g. a catalog card's pin button
  // toggling to "pinned"). Same posture as drillStack/lens/globalScope above.
  'comparePins',
  'compareOpen',
  // W-INT-5 (INTERACTION-SPEC.md §2 VERB 5 NAVIGATE, §7 W-INT-5): the command
  // palette's own state, the `?` cheat-sheet flag, and the session-once
  // coach-mark dismissal set. Shell-level (components/command-palette.js
  // renders at the shell, mirrors compare-tray.js's mount posture) AND
  // coachMarksSeen is genuinely cross-screen (any screen's chart/door may
  // call coachMarkHtml(ctx, id, text) beside its own affordance).
  'palette',
  'shortcutSheetOpen',
  'coachMarksSeen',
  // 154-1 corrected: automated scraping is disabled in installed desktop
  // builds, while the owner-driven For-Artists capture window remains
  // available. Both are global capability facts so the distinct controls
  // cannot accidentally share a gate.
  'automatedScrapingEnabled',
  'manualCaptureWindowAvailable',
  // w1d (2026-09-25 optimize-16): who runs collection on this Mac. Every
  // screen may call state/collect-role.js writerOnly(ctx, html) around a
  // capture / import / create control, so every screen reads this key.
  'collectRole',
  // PLAN-SYNC-1.7 U9: 'writer' | 'reader' | 'off' — collect-role.js
  // canWriteOwnerData(ctx) reads it with collectRole.
  'editionRole',
  // PLAN-TEAM-SYNC U8: 'full' | 'streaming' | 'none' — collect-role.js
  // socialCaptureOnly(ctx, html) removes social capture for a streaming capturer.
  'captureScope',
];

// locals: {
//   activeArtistInFlight, activeArtistCommentsInFlight, activeArtistPlatformsInFlight,
//   recentRuns, platformRefreshingForArtist, artistName,
//   activeArtistRefreshing, hasUmbrellaInFlight, hasUmbrellaComments,
// }
export function buildCtx(state, locals) {
  const {
    activeArtistInFlight,
    activeArtistCommentsInFlight,
    activeArtistPlatformsInFlight,
    recentRuns,
    platformRefreshingForArtist,
    artistName,
    activeArtistRefreshing,
    hasUmbrellaInFlight,
    hasUmbrellaComments,
  } = locals;
  const ctx = {
    workspace: state.workspace,
    activeArtistId: state.activeArtistId,
    // w1d (2026-09-25 optimize-16): 'writer' | 'reader' — writerOnly(ctx, html)
    // removes capture / import / create controls for a reader (decision 4).
    collectRole: state.collectRole === 'reader' ? 'reader' : 'writer',
    editionRole: state.editionRole === 'reader' || state.editionRole === 'writer' ? state.editionRole : 'off',
    captureScope: state.captureScope === 'streaming' || state.captureScope === 'none' ? state.captureScope : 'full',
    // W-INT-1: the DRILL breadcrumb stack (core/drill-stack.js frames).
    // Threaded per the dead-control rule — layout/breadcrumb-rail.js reads
    // this from ctx via the renderShell call site in app.js (sharedCtx.drillStack).
    drillStack: Array.isArray(state.drillStack) ? state.drillStack : [],
    // W-INT-2: the pinned Lens (components/lens.js). null when nothing is
    // pinned — every screen's chart wrapper reads this same slot so only one
    // Lens can ever be open app-wide (single-open invariant, §3).
    lens: state.lens || null,
    // W-INT-3: the optional global time-scope (Tier 2). null = off (every
    // screen uses its own local default) — see state/index.js's field comment.
    globalScope: state.globalScope || null,
    // 1.9 Plan B, Task 20 (R87): the same value under the brief's name.
    // Screens adopt it in Plan D. Not persisted (state/index.js).
    scope: state.globalScope || null,
    // 1.9 Plan D Task 8b: the charts' own windows ({} when none is set).
    chartWindows: state.chartWindows && typeof state.chartWindows === 'object' ? state.chartWindows : {},
    // W-INT-4: the pinned Compare Tray set + expanded flag. Empty array/false
    // when nothing is pinned — components/compare-tray.js's own render
    // functions already no-op on an empty set, so this is always safe to pass
    // unconditionally (mirrors drillStack's own default-empty-array posture).
    comparePins: Array.isArray(state.comparePins) ? state.comparePins : [],
    compareOpen: !!state.compareOpen,
    // W-INT-5: the command palette's own state + the `?` cheat-sheet flag +
    // the session-once coach-mark dismissal set. null/false/null-Set-fallback
    // defaults mirror lens's own null-default posture — every screen can read
    // these unconditionally without a screen ever having set them.
    palette: state.palette || null,
    shortcutSheetOpen: !!state.shortcutSheetOpen,
    coachMarksSeen: state.coachMarksSeen instanceof Set ? state.coachMarksSeen : new Set(),
    calendarFilter: state.calendarFilter,
    // Item 4: calendar platform chips + color-by + type (dead-control rule:
    // must be in ctx or the chips/selects render from undefined and go dead).
    calendarPlatformFilter: Array.isArray(state.calendarPlatformFilter) ? state.calendarPlatformFilter : [],
    calendarColorBy: state.calendarColorBy || 'engagement',
    calendarType: state.calendarType || 'all',
    dashboardRefreshing: activeArtistRefreshing || hasUmbrellaInFlight || hasUmbrellaComments,
    dashboardCancelling: state.dashboardCancelling,
    // D-16: calendarBackfillRunning retired; ctx key kept as false for test/view compat.
    calendarBackfillRunning: activeArtistInFlight.some((run) => run.runType === 'history'),
    inFlight: activeArtistInFlight,
    commentsInFlight: activeArtistCommentsInFlight,
    platformsInFlight: activeArtistPlatformsInFlight,
    recentRuns,
    scrapeSteps: state.scrapeSteps,
    // PERSISTENT per-platform scrape clock (platformKey → { startedAt, lastSeen,
    // lastMs }). The scrapers view reads startedAt for the live mm:ss timer (so
    // it survives the posts→comments run hand-off) and lastMs for the finished
    // "took …" figure. Maintained by updateScrapeTiming().
    scrapeTiming: state.scrapeTiming,
    platformRefreshing: platformRefreshingForArtist,
    creativeByPostId: state.creativeByPostId || {},
    // P6-Z: `trends: state.trends` thread removed — state.trends itself was
    // deleted (zero live readers; see state/index.js's P6-Z note).
    // ── 3.5 additions ──
    selectedPersonaId: state.selectedPersonaId,
    personaOptions: state.personaOptions,
    // S4-U2: the Dashboard reach-window ctx keys (dashRange/dashRangeDays —
    // drove the retired header range <select> + composed reach series) are
    // removed along with screens/dashboard/**; Today has no range selector.
    // Campaign mode (LEAN) — the per-screen reframe. ONE composite key so every
    // data-screen adapter/view reads a single ctx.campaign object (dead-control
    // rule: threaded at the ONE shared ctx build site — see the renderShell
    // call site in app.js for the strip's derived copy, which reads this same
    // ctx.campaign rather than recomputing buildCampaignReframe). null when
    // there's no campaign, the campaign belongs to a DIFFERENT artist than the
    // active one (the whole LEAN artist-scoped-suspend mechanism — no event
    // needed on artist-switch), or the lens is corrupt/expired. A screen that
    // never reads ctx.campaign renders exactly as it does today — purely
    // additive.
    campaign: buildCampaignReframe(state.campaign, state.activeArtistId),
    discographySort: state.discographySort,
    // Manual album/EP grouping — expanded group rows + select-mode state.
    // Threaded per the dead-control rule (a state key not in ctx renders nothing).
    discographyExpandedGroups: state.discographyExpandedGroups,
    discographySelect: state.discographySelect,
    // S7-A3: discographyAudience (the account-scoped Discovery/Demographics/
    // Geo UI-selector state formerly threaded here) is RETIRED along with the
    // Discography overview sections it drove — that data now lives on the
    // real Audience surface (screens/audience/**). See adapters/discography-
    // adapter.js's retirement note for the full rationale.
    // S6 surfaces. The registry render passes state.<route> as the VM arg, but we
    // also surface the sync + playlisting VMs (and the playlisting filter) on ctx
    // so the wiring is explicit and the dead-control gotcha is avoided — a new
    // state key not threaded into ctx renders nothing. playlistingFilter
    // (status/platform) is the live UI state the filter <select>s read.
    sync: state.sync,
    // 3.6 Capture Window: live CaptureStatus DTO (null when no window open).
    // Threaded here per the dead-control rule — the sync view reads it from ctx.
    captureStatus: state.captureStatus,
    // 3.6 Capture Queue: sequential collect-all state (null when idle).
    captureQueue: state.captureQueue,
    // 3.6 Capture Receipt: outcomes from the last completed queue or single import.
    captureReceipt: state.captureReceipt,
    // Phase 8 Team & Devices live-overlay keys (dead-control rule — the view
    // reads these from ctx). state.team itself is read directly by the
    // registered render; activeArtistId/artistName are already on ctx below.
    teamPair: state.teamPair,
    teamBoardScope: state.teamBoardScope || 'all',
    playlisting: state.playlisting,
    playlistingFilter: state.playlistingFilter,
    postsFilter: state.postsFilter,
    postDetailOrigin: state.postDetailOrigin || { route: 'posts', label: 'Posts' },
    postDetailVsTypical: state.postDetailVsTypical || null,
    exportState: state.exportState,
    settingsSection: state.settingsSection,
    personaCreating: state.personaCreating,
    personaEditing: state.personaEditing,
    // Per-account gear menu on the personas view (G1). Threaded so the view's
    // gear toggle reads the live open/closed state instead of undefined.
    personaAccountMenu: state.personaAccountMenu,
    // Per-platform collapse flags on the scrapers view (B5). Without this the
    // view always read undefined and the collapse toggles were dead.
    scrapersCollapsed: state.scrapersCollapsed,
    // Post cover thumbnails (coverUrl → data URL) for the posts list + detail.
    mediaCache: state.mediaCache,
    fbManual: state.fbManual,
    facebookManualFollowers: (state.settings && state.settings.facebookManualFollowers) || {},
    settings: state.settings,
    sheets: state.sheets,
    settingsBusy: state.settingsBusy,
    sheetsAutoSync: !!(state.sheets && state.sheets.config && state.sheets.config.autoSync),
    theme: state.theme,
    // Phase 5 — dead-control rule: the profile pickers (Settings → Appearance)
    // and the Roster/nav-emphasis reads all read ctx.profile; without this key
    // here they'd render from undefined and go dead. The renderShell call site
    // in app.js reads this SAME ctx.profile (and derives profileModeId from
    // it) rather than keeping its own copy — see the seam-E2 note above.
    profile: state.profile,
    artistName,
    // Storage-health warning (disk-full / store-fault) surfaced by the
    // storage:health push subscriber. null when healthy.
    storageHealthWarning: state.storageHealthWarning,
    // Most-recent comments scrape progress payload (accountId, platform, message)
    // from the comments:progress push channel.
    commentsProgress: state.commentsProgress,
    // Seam E3 (screen-ctx-contract test) — three genuine pre-existing
    // threading gaps the new contract test caught: each of these is set on
    // `state` by app.js/handlers.js (updaterStatus) or by
    // screens/connections/handlers.js (connectionsMetaOauth/
    // connectionsTiktokOauth — both `ctx.foo = …` writes at dispatch time,
    // where ctx===state), but buildCtx() never threaded the resulting value
    // onto the render-time ctx object, so the reading views
    // (settings/workspace.js's Updates card; connections/view.js's Meta/TikTok
    // OAuth flows) always saw undefined. Fixed here rather than left
    // undeclared, per the dead-control rule every other key on this object
    // already follows.
    updaterStatus: state.updaterStatus,
    // 1.7 M4: Settings › General's open-at-login / stay-awake state.
    keepRunning: state.keepRunning || null,
    // F-01 (runtime identity): the About panel's build rows. appVersion was
    // already declared in GLOBAL_CTX_KEYS but never threaded here — the very
    // dead-control trap this seam exists to close, and the reason Settings →
    // Diagnostics' "Build version" row always read its typed-absent state.
    // buildIdentity is its companion ({ version, shortSha, generation,
    // packaged } | null).
    appVersion: state.appVersion,
    buildIdentity: state.buildIdentity || null,
    // 154-1 corrected: automated scraping fails closed, while the manual
    // For-Artists capture window is available unless a build explicitly says
    // otherwise. The two paths have different owners and gates.
    automatedScrapingEnabled: !!(state.buildIdentity && state.buildIdentity.automatedScrapingEnabled === true),
    manualCaptureWindowAvailable: !(state.buildIdentity && state.buildIdentity.manualCaptureWindowAvailable === false),
    connectionsMetaOauth: state.connectionsMetaOauth || null,
    connectionsTiktokOauth: state.connectionsTiktokOauth || null,
    // ── ctx-threading fixes (D-01, D-04, D-05, D-06, D-07, D-23, D-29, D-33) ──
    // D-01: playlisting sort state so sort-header clicks actually reorder rows.
    playlistingSort: state.playlistingSort,
    // Playlisting "By song" expander (top-8 cap ↔ all songs).
    playlistingSongsExpanded: state.playlistingSongsExpanded,
    // Playlisting paginated table: current page + rows-per-page (dynamic viewport fit).
    playlistingPage: state.playlistingPage,
    playlistingRowsPerPage: state.playlistingRowsPerPage,
    playlistingFunnelPlatform: state.playlistingFunnelPlatform,
    playlistingBySongPlatform: state.playlistingBySongPlatform,
    // Item 6 + Item 2c: new playlisting state keys (dead-control rule).
    playlistingViewMode: state.playlistingViewMode,
    playlistingLogPitchOpen: state.playlistingLogPitchOpen,
    playlistingLogPitchDraft: state.playlistingLogPitchDraft,
    playlistingLogPitchBusy: state.playlistingLogPitchBusy,
    playlistingLogPitchError: state.playlistingLogPitchError,
    // Pitch status callouts (migration 017). Threaded so dismiss actions see
    // live state without a full reload (optimistic UI pattern).
    pitchCallouts: Array.isArray(state.pitchCallouts) ? state.pitchCallouts : [],
    // D-04: App Services card expand state (screens/connections/view.js's
    // merged rows, OE-U1 — formerly the retired integrations.js accordion) +
    // creative model install state.
    integrationsExpanded: state.integrationsExpanded,
    creativeModel: state.creativeModel,
    // D-05: session inventory grid (settings/scraping screen).
    sessionsInventory: state.sessionsInventory,
    sessionActions: state.sessionActions,
    roundedItems: state.roundedItems,
    // D-06: workspace rename form state.
    workspaceRenaming: state.workspaceRenaming,
    workspaceRenameError: state.workspaceRenameError,
    // S8-B2 (S8-ADMIN-DECISIONS.md D2): Settings → Organization state — the
    // org identity VM (null when the organization-adapter's read model
    // hasn't loaded yet, per the honest {org:null} pre-mesh case) + its
    // inline edit-form buffer/error/busy/notice, same shape as the workspace
    // rename fields right above.
    organization: state.organization,
    orgEditing: state.orgEditing,
    orgEditError: state.orgEditError,
    orgBusy: state.orgBusy,
    orgNotice: state.orgNotice,
    // D-07: post-detail comment sort — ensures the comment-sort <select> always
    // reads live state and not a stale VM snapshot.
    postDetailSort: state.postDetailSort || 'top',
    // P6-Z: milestonePopoverOpen, trendsFiltersOpen, trendsModulesOpen, and
    // trendsLoading ctx threads removed — all four belonged to the retired
    // standalone Trends screen (screens/trends/**, gone since S2-X4) and were
    // confirmed to have zero live readers (no view.js references any of the
    // four ctx keys) and, for the first two, zero live writers either
    // (state.milestonePopoverOpen/trendsFiltersOpen were declared but never
    // set by any action — a fully dead read+write loop).
    // D-33: export loading flag — set during PDF/file save operations.
    exportLoading: state.exportLoading,
    // Route-loading flag — true during the IPC round-trip on route change.
    routeLoading: !!state.routeLoading,
    // Health screen state (release 3.6). All keys threaded per dead-control rule:
    // the view reads each of these from ctx; a missing key silently kills controls.
    // healthTechOpen is a Set (view calls .has()) — thread the Set itself, not a copy.
    healthFilter:        state.healthFilter,
    healthLimit:         state.healthLimit,
    healthCheck:         state.healthCheck,
    healthCheckRunning:  state.healthCheckRunning,
    healthTechOpen:      state.healthTechOpen,
    // Notification bell badge (unacknowledged pitch callouts). Threaded per
    // dead-control rule.
    notificationsUnseen: state.notificationsUnseen,
    // S4-U2: ITEM 2's onboarding-checklist dismiss Set and §9's Surge-expander
    // toggle (onboardingDismissed/dashSurgeOpen) were dashboard-view-only
    // controls, removed along with screens/dashboard/**; Today has neither
    // widget.
    // §2 flagship — new-goal form state (dead-control rule: the inline form reads
    // each of these from ctx; a missing key silently kills the form's controls).
    // Handlers mutate state (ctx === state in dispatch); renderBody copies here.
    goalFormOpen: state.goalFormOpen === true,
    goalFormType: state.goalFormType || 'content_cadence',
    goalFormDraft: state.goalFormDraft && typeof state.goalFormDraft === 'object' ? state.goalFormDraft : {},
    goalFormBusy: state.goalFormBusy === true,
    goalFormError: state.goalFormError || '',
    // FIX-1: thread activity into body ctx so screen-local health-inline chips
    // (health, playlisting; formerly also dashboard's, retired S4-U2) can read
    // ctx.activity.runs (previously undefined — activity was only passed to
    // renderShell, not to renderBody).
    activity: state.activity.data,
    // W3 LIVE-QA (F-12 send-back) — THE SHARED REPAINT HOOK, threaded so a
    // render-time consumer can STASH it for a later repaint.
    //
    // `state._render` is installed onto `state` at boot (app.js) and reaches
    // every ACTION handler for free, because dispatch passes `state` itself as
    // ctx. A RENDER, by contrast, is handed this object — and this object did
    // not carry the hook. Settings › Appearance's change subscriber
    // (screens/settings/sections/appearance.js) remembers the ctx it was last
    // rendered with so a commit made on the appearance OVERLAY can repaint the
    // Settings body; with no `_render` on a render-time ctx, that memory was
    // inert until the user happened to click something on the Settings surface
    // itself, which is precisely why the FIRST cross-surface commit never
    // converged and every later one did.
    //
    // Underscore-prefixed and declared in the settings screen's own ctxKeys
    // (not GLOBAL_CTX_KEYS): it is a dispatch hook, not shell data, and only
    // one section has a reason to read it.
    _render: state._render,
  };
  return ctx;
}
