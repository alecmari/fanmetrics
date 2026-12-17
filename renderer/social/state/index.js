import { loadTheme } from '../theme.js';
import { loadProfile } from '../profile.js';
import { loadCampaignLens } from '../adapters/campaign-lens.js';
// S9 · U5 — the ONE authority on which Explore segment ids actually render,
// so the boot rehome branch below can tell a SEGMENT id from a FAMILY id
// without a second literal list that could drift from families.js's own.
// That module is a pure frozen registry — it imports nothing, so this cannot
// cycle back into state.
import { isSegmentEnabled } from '../screens/explore/families.js';
import { getPerArtistDeclarations } from '../core/screens.js';

const ROUTE_KEY = 'sa_route';
const ARTIST_KEY = 'sa_artist';
const SETTINGS_SECTION_KEY = 'sa_settings_section';
const PERSONA_KEY = 'sa_persona';
// Rail Q (2026-09-24 optimize-16): the sidebar's second-level rows live on two
// routes (Music › Catalog/Pitching/Playlists; Explore's Audience/Ask/Reports).
// `sa_route` alone could not say WHICH row the user was on, so a reload on
// Music › Pitching opened Music › Release and a reload on Audience opened Ask.
// These two keys carry the row; restoreState() puts it back and the sidebar
// lights the same row the body shows.
const MUSIC_SECTION_KEY = 'sa_music_section';
const EXPLORE_SEG_KEY = 'sa_explore_seg';
// Release is not restorable: the release id is never persisted, so a reload
// there takes Music's own default entry (FR-P6) rather than a guessed release.
const RESTORABLE_MUSIC_SECTIONS = new Set(['catalog', 'pitching', 'playlists']);
// S2-X4: the standalone Trends route (and screens/trends/**) retired —
// Explore (screens/explore/**) replaced it, with its OWN independent
// persisted preferences (exploreConfig persists inside a saved-view shape).
// state.trends, TRENDS_RANGE_KEY/TRENDS_RANGES/TRENDS_COMPARE_KEY/
// TRENDS_COMPARE_PERIODS, the restore-on-boot logic that read them, and the
// two ctx/build-ctx.js threads that carried state.trends into ctx for no live
// consumer were all confirmed to have zero remaining renderer/social readers
// (grep-verified — the only "consumer" was screens/data/export/handlers.js's
// own dead defensive reset, itself removed in the same pass) and deleted at
// P6-Z. This was flagged as a known follow-up cleanup by the S2-X4 nav swap
// itself (the comment this replaces said "a future cleanup pass can remove
// state.trends entirely once nothing references it").
// S4-U2 (THE HOME SWAP): the Dashboard reach-window persisted keys
// (DASH_RANGE_KEY/'sa_dash_range', DASH_RANGE_LABELS) and the §9 Surge-
// expander persisted key (DASH_SURGE_OPEN_KEY/'sa_dash_surge_open') are
// removed along with screens/dashboard/** — Today has no range selector and
// no surge-expander toggle, so their restore-on-boot logic (below) is gone
// too, not just kept as harmless dead code (unlike the Trends-era keys just
// above, which a prior swap judged out of scope to excise — this swap's own
// brief explicitly calls for removing these).
// S1-U4: 'health' retired from Settings — it's now a Data screen section
// (state.dataSection === 'health'), not a settingsSection. A persisted
// sa_settings_section === 'health' from before this swap is simply not in
// this Set anymore, so restoreState()'s `if (section && SETTINGS_SECTIONS.has(section))`
// guard below leaves state.settingsSection at its default rather than
// resurrecting the retired section — the REHOMED_SECTIONS-driven rehome hook
// (below) is what actually carries an old 'health' ROUTE forward correctly.
// S8-B2 added 'organization' (S8-ADMIN-DECISIONS.md D2).
// OE-U1: 'integrations' retired — merged into 'connections' (same route,
// different section, unlike health's cross-route move above). A persisted
// sa_settings_section === 'integrations' is explicitly seeded to 'connections'
// just below (not left to silently default to the boot section like the
// SETTINGS_SECTIONS.has() guard alone would do) since 'connections' is a
// real, valid landing section, not a retired concept.
// OVERNIGHT-SHELL-REDESIGN unit 8 REDO (KICKOFF §5 item 8): 'scraping' /
// 'export-sync' retired from Settings entirely — their real controls moved
// to the Data screen (Data → Collect / Data → Export). Same posture as
// 'health' above (a cross-route move, not a same-route rename): a persisted
// sa_settings_section of either value is simply not in this Set anymore, so
// the guard below leaves state.settingsSection at its default rather than
// resurrecting a retired section. Must stay in sync with screens/settings/
// handlers.js's own SETTINGS_SECTIONS Set (tests/settings-rehome.test.js
// enforces this).
// U1 (R8): 'account' — the in-app CLOUD identity section (screens/settings/
// account.js). It is listed here for two live reasons, not for symmetry: a
// persisted `sa_settings_section` of 'account' must restore rather than
// silently degrade to the boot section, and tests/screen-ctx-contract.test.js
// sweeps THIS Set to render every settings sub-section under its enforcing
// ctx-key Proxy — a section missing from here would ship unswept.
const SETTINGS_SECTIONS = new Set(['personas', 'connections', 'appearance', 'workspace', 'organization', 'account']);
// Mirrors SETTINGS_SECTIONS immediately above — the same "which section ids
// were valid for a data-route + data-section deep-link pre-select" allowlist,
// for the (now-retired) Data screen.
//
// U1.1 (audit F-00) removed the last reader, app.js's afterClear consumer;
// U1.1b (this unit) deletes screens/data/handlers.js — the last IMPORTER —
// along with the rest of the non-sync Data screen tree, so this Set itself
// is deleted here rather than kept exported for no reader.
// UNIT 9 (bucket O, wired here by J): the DEV-ONLY routes ('kit', the 1.9 kit
// page, joined them in Plan B Task 6). Each is a real
// registered screen (screens/onboarding/index.js, screens/kit/index.js) so
// deep links behave normally once a developer is on one, but none may ever be RESTORED from
// or WRITTEN to the persisted `sa_route` key: a developer who once opened
// `?screen=login` would otherwise boot into it forever, with no visible
// affordance anywhere in the product to get back out.
//
// The one sanctioned way onto them is core/dev-switch.js's devScreen()
// (query param or the `sa_dev_screen` key), consulted once at boot by
// app.js's initSocialApp. Kept in sync with that module's own DEV_SCREENS
// list — not imported from it, mirroring the same deliberate
// "state/index.js does not import from core/**/screens/**" posture
// SETTINGS_SECTIONS already takes toward its own authority.
const DEV_ONLY_ROUTES = new Set(['login', 'onboarding', 'kit']);
// A296 — the Music screen's own section ids, mirroring SETTINGS_SECTIONS
// above (same "state/index.js does not import from screens/**"
// posture; screens/music/handlers.js's own switch is the authority). Needed
// because a shell control now targets a Music SECTION as well as the route:
// the notification bell lands on Music → Pitching, the surface that replaced
// the retired 'playlisting' route. Without an allowlist the 'route' action's
// afterClear hook had no legal way to seed `state.musicSection`, which is why
// the bell was still pointing at the dead route id in the first place.
const MUSIC_SECTIONS = new Set(['catalog', 'pitching', 'release', 'playlists']);
// L17 (musicSectionSeed): the canonical home for the explicit "this
// musicSection value is a deliberate ask" marker. `state.musicSectionSeed` is
// a one-shot boolean, undefined/false by default (screens/music/handlers.js's
// load() reads it with `!!`, so a session that never writes it behaves
// exactly as before this field existed). The THREE legal writers are this
// module's rehome step below (a persisted pre-swap route rehomed onto
// music+section at boot), app.js's 'route' action afterClear hook (a
// live deep link, e.g. the notification bell's Music → Pitching target), and
// — F-27 (audit) — router/index.js's `_travelHistory` afterClear restore, the
// Back/Forward step that puts a historical visit's section back. All three
// set it to `true` in the SAME statement that sets `state.musicSection`,
// never on its own. The one legal reader is screens/music/handlers.js's
// load(), which consumes it — reads it, decides the entry with it, then
// clears it back to `false` — on every pass, so it can never survive past the
// one load() cycle it was written for. Layered on top of (not replacing) that
// screen's own prior-value snapshot check, which alone could not distinguish
// a seed asking for the section the visit last switched to in-visit from that
// same switch's own leftover value (OSB1-FIX2's documented known limit) —
// this field is the one signal that closes that gap. F-27 closed the last
// writer that was still relying on that blind heuristic alone: a Back onto a
// Music visit that had been left on Pitching restored 'pitching' over a
// 'pitching' already sitting in state, the diff read "nothing new", and
// FR-P6's default opened the Release surface instead of the restored section.

export const state = {
  // S4-U2 (THE HOME SWAP): 'today' is the boot default now — Dashboard
  // retired as a route (and its state.dashboard VM field). Today
  // (screens/today/**) is the live equivalent; its own state (today) is
  // seeded by its route loader (screens/today/handlers.js's load()), same
  // posture Dashboard's state.dashboard had.
  route: 'today',
  activeArtistId: null,
  workspace: null,
  today: null,
  // S3-T4: the Calendar screen's own state family (calendar/calendarSelectedDay/
  // calendarCursor/calendarCursorManual/calendarAutoFocused/calendarFilter/
  // calendarPlatformFilter/calendarColorBy/calendarType) is retired along with
  // screens/calendar/**. Timeline (screens/timeline/**) is the live equivalent —
  // its own state (timelineRaw/timelineOverlay/timelineView/timelineMonthCursor/
  // timelineMonthSelectedDay/etc) is seeded via its registerScreen() stateInit
  // (seedScreenStateInit(), app.js) rather than declared in this base literal.
  // W-INT-1 (docs/v5-redesign/INTERACTION-SPEC.md — the DRILL verb backbone).
  // Breadcrumb stack of drill frames: [{ level, label, route, section, seed,
  // anchorId }]. Transient per-session UI state —
  // cleared on every route-leave in applyRouteAndClearState (router/index.js)
  // so a stale drill path never survives an unrelated navigation, and
  // one-shot-seeded from a `#/route?drill=<encoded>` hash param at boot
  // (_applyHashParams, app.js) for deep-linkable descents (core/drill-stack.js
  // owns the push/pop/serialize logic; this is just the shared storage slot).
  drillStack: [],
  // W-INT-2 (INTERACTION-SPEC.md — the INSPECT verb's universal Lens).
  // Pinned-datum state: { seriesName, date, value, color, prov, capturedAt,
  // delta, vsTypical, stepIndex, entryCount, _entries } | null. Transient
  // per-visit UI state (same posture as drillStack above) —
  // cleared on route-leave in applyRouteAndClearState (router/index.js) so a
  // Lens pinned on one screen's chart never survives to float over an
  // unrelated screen after navigation.
  lens: null,
  // W-INT-3 (INTERACTION-SPEC.md — the SCOPE verb, Tier 2). The optional
  // GLOBAL time-scope: { startMs, endMs, preset } | null. null (the default)
  // means "off" — every screen falls back to its own local window/range
  // control, exactly as today. When set (via the shared zoom control, jump-to-
  // date, or a chart brush-drag), it propagates as a DEFAULT to every screen
  // that adopts it (currently Timeline + Explore); a screen's own LOCAL
  // override still wins locally (INTERACTION-SPEC §2 VERB 4: "off by default;
  // a screen's local override wins locally"). Deliberately NOT cleared by
  // applyRouteAndClearState (router/index.js) — same persistent-across-routes
  // posture as selectedPersonaId, since a global scope is a cross-screen
  // preference, not per-visit UI state like drillStack/lens above. Not
  // persisted to localStorage (not in the sanctioned sa_* key list) — a fresh
  // app launch always starts with the scope off.
  globalScope: null,
  // 1.9 Plan D Task 8b: each time chart's own window, by chart id
  // ({ [chartId]: { from, to } }, days 'YYYY-MM-DD'), set when a person keeps
  // a brush or zoom on purpose (core/scope-state.js setChartWindow). Same
  // posture as globalScope: cross-route, never persisted.
  chartWindows: {},
  // W-INT-4 (INTERACTION-SPEC.md §2 VERB 3 COMPARE, §7 W-INT-4). The pinned
  // Compare Tray set: `[{ kind, entityRef, base, label, sublabel, color,
  // snapshot }]`, capped at core/compare-set.js's MAX_PINS (4). Cross-screen/
  // persistent-across-routes, same posture as globalScope above — NOT
  // cleared by applyRouteAndClearState (router/index.js): "a pin made on
  // Music must still be there on Timeline" (spec §2 V3). Not persisted to
  // localStorage (not in the sanctioned sa_* key list) — a fresh app launch
  // always starts with an empty tray.
  comparePins: [],
  // Whether the tray's expanded parallel-small-multiples panel is open.
  // Same cross-screen/persistent posture as comparePins.
  compareOpen: false,
  // W-INT-5 (INTERACTION-SPEC.md §2 VERB 5 NAVIGATE, §7 W-INT-5). The command
  // palette's own open/query/highlighted-row state: { open, query,
  // activeIndex } | null. Transient per-visit UI state (same posture as
  // drillStack/lens above) — cleared on route-leave in
  // applyRouteAndClearState (router/index.js) AND whenever an entry executes
  // (components/command-palette.js's closePalette()) so the palette never
  // survives past the navigation it just performed.
  palette: null,
  // Whether the `?` keyboard cheat-sheet overlay is open. Same transient
  // per-visit posture as palette above (opening one always closes the other —
  // components/command-palette.js's toggleShortcutSheet/openPalette enforce
  // the single-open invariant, spec §3).
  shortcutSheetOpen: false,
  // ── TOPBAR UNIT (overnight-shell unit 1, TASK 1C) ─────────────────────────
  // Browser-style back/forward history: a bounded { stack, index } — see
  // router/index.js's own header comment above navigateTo for the full
  // contract (push site, cap, section-restore). Not persisted to
  // localStorage (a fresh launch starts with no history, same posture as
  // globalScope/comparePins above) — seeded once at boot with the current
  // route as its sole entry (router/index.js's seedHistory(), called from
  // app.js's init sequence) rather than starting truly empty, so the very
  // FIRST real navigation already has something to go Back to.
  routeHistory: { stack: [], index: -1 },
  // The account menu (top-right avatar) and "More" overflow menu — the two
  // topbar popovers. Same transient per-visit overlay posture as palette/
  // shortcutSheetOpen just above: opening one closes the other (enforced by
  // their registered toggle actions, app.js), Esc closes whichever is open,
  // an outside click closes it, and — same as palette/shortcutSheetOpen —
  // router/index.js's applyRouteAndClearState nulls both on every navigation
  // (a menu item click IS a navigation; the popover must not float open over
  // the destination screen).
  accountMenuOpen: false,
  // UNIT S4 (10.6b fix): the notification bell's own popover — a THIRD
  // topbar toggle, same route-scoped-chrome posture as accountMenuOpen just
  // above (Esc closes it, an outside click closes it, and
  // applyRouteAndClearState below nulls it on every navigation). It used to
  // carry no state at all: the bell just routed straight to Music ›
  // Pitching (`data-action="route" data-route="music" data-section=
  // "pitching"`), which is the bug this flag replaces — the bell now OPENS a
  // real (if honestly empty, until the notifications read model lands)
  // surface instead of navigating away from wherever the user was.
  notifMenuOpen: false,
  // ── w1d (2026-09-25 optimize-16) — the 1.1a spine ─────────────────────────
  // Who runs collection on this Mac: 'writer' | 'reader' (state/collect-role.js).
  // Writer until the first read decides, so a solo install never flashes as a
  // reader; offline keeps the last confirmed role (decision 4).
  collectRole: 'writer',
  collectRoleSource: 'default',
  // PLAN-SYNC-1.7 U9: the edition service's status (adapters/edition-sync-adapter.js
  // EditionStatus, null = sync off / bridge absent) and the role it names
  // ('writer' | 'reader' | 'off'). A reader Mac shows the freshness strip and
  // loses owner-data writes (collect-role.js canWriteOwnerData).
  editionSync: null,
  editionRole: 'off',
  // PLAN-TEAM-SYNC U8: the team-capture flag (main, default off), this Mac's
  // captureScope (adapters/team-capture-adapter.js) and the lane's two reads.
  teamCaptureEnabled: false,
  captureScope: 'full',
  teamCaptureStatus: null,
  teamCapturePartitions: null,
  // U7's last word on a streaming capture ({ service, tone, text }) or null.
  teamCaptureNotice: null,
  // { signedIn, email } from identity:describe for the avatar menu's sync row
  // — null until read (the row is omitted rather than guessed).
  identity: null,
  // The typed route read: { status: 'ok'|'refused'|'unavailable'|'superseded',
  // route, artistId } — EVERY read result is stamped with the artist it was
  // read for. A failed read prints one section-level line with Retry.
  routeRead: null,
  /* ══ THE TWO DORMANT CHROME TOGGLES · F-30b · READ THIS ONE, NOT FOUR ══════
   *
   * `moreMenuOpen` and `collectionHubOpen` (further down) are both INERT, for
   * the same reason and on the same terms. This is the ONE place that record
   * lives. It used to be told four times over — here, at app.js's
   * `more-menu-toggle` handler, at app.js's `collection-hub-toggle` handler,
   * at app.js's outside-click listener and at shell.js's prop — in four
   * self-describing "this is inert" blocks that a reader had to collate before
   * they could tell whether the feature was broken or withdrawn. Those sites
   * now point here.
   *
   * WHY INERT. The W4-close island shell swap removed both controls from the
   * chrome:
   *   · MORE MENU — layout/shell.js emits no More button and no
   *     `data-action="more-menu-toggle"` anywhere in the tree. At ≤560px the
   *     rail goes TWO ROWS and keeps every pill (ELEVATED-APP.html:1173-1179),
   *     so nothing is ever folded out of reach and there is nothing for an
   *     overflow menu to hold.
   *   · COLLECTION HUB — the button is gone (U-03). It flipped a flag NOTHING
   *     reads, beside a `collectionDue` count hardcoded to 0 behind a
   *     TODO(read-model). A control that toggles a state with no consumer and
   *     shows a count with no read model is a dead control wearing a badge.
   *
   * WHY KEPT RATHER THAN EXCISED, which is the question the four old blocks
   * kept deferring to each other. For `moreMenuOpen` the answer is concrete:
   * tests/u10-focus-return-a11y.test.js:116 PINS the Escape branch's exact
   * source shape, transcribed deliberately at W4 (U03-PIN-TABLE pin 5) against
   * the day a narrower viewport brings the control back. Deleting the handler
   * would fail that pin, and the pin is the ruling. The rest of the wiring —
   * the toggle handler, the outside-click branch, shell.js's prop, this field
   * — is kept WITH it so a restoration is one commit rather than five.
   *
   * WHAT IS TRUE AT RUNTIME: neither flag can become true, and both are
   * cleared on every navigation anyway (router/index.js).
   * ═════════════════════════════════════════════════════════════════════════ */
  moreMenuOpen: false,
  // The Journal docked-panel toggle (topbar button). UNIT 9 landed the panel
  // body (screens/journal/**) — this flag now drives a real, visible right-
  // docked column (layout/shell.js's `journal` prop, U9-R1).
  //
  // POSTURE (U9-R2, deliberately unchanged by unit 9): in-memory ONLY —
  // never added to the sa_* localStorage allowlist, so a fresh launch always
  // opens closed. And, unlike accountMenuOpen/moreMenuOpen just above, it is
  // NOT cleared by router/index.js's applyRouteAndClearState: the Journal is
  // a SHELL zone, not a route-scoped popover, so it stays open across
  // navigation (see that function's own comment).
  journalOpen: false,
  // Which note the Journal panel has selected. Same in-memory posture as
  // journalOpen (never persisted); the adapter falls back to the first note
  // when this is null or names a note that is no longer present.
  journalSelectedNoteId: null,
  // Session-only anchors captured by the panel's "Attach current view"
  // affordance (U9-R5), keyed by note id. There is no Journal write model,
  // so these deliberately live and die with the session rather than
  // pretending to persist — screens/journal/adapter.js merges them into the
  // VM with `provenance: 'local'` so the chips are visibly not real capture.
  // TODO(read-model): becomes a real create-anchor write when one exists.
  journalAnchorDrafts: {},
  // UNIT 9 (bucket M): Meeting Mode — the chrome-free presentation of the
  // already-shipped report composition. In-memory only (never persisted): a
  // presentation is a thing you are doing right now, not a mode an app
  // should relaunch into. Escape exits (app.js's keydown block).
  meetingMode: false,
  // The presentation cursor (1-based, cover = 1). Same in-memory posture as
  // the flag above — never persisted, always reset to the cover on entry
  // (screens/meeting/handlers.js's enterMeetingMode). It is deliberately NOT
  // part of the Meeting VM: stepping a slide must not recompose the report,
  // so app.js passes it to renderMeetingMode as the separate `ui` argument.
  meetingSlide: 1,
  // Session-once coach-mark dismissal set (spec §4.2), loaded once at boot
  // from the sa_grammar_seen localStorage key (components/command-palette.js's
  // loadSeenCoachMarks) and kept in sync by the 'coach-dismiss' registered
  // action. NOT itself persisted here — the localStorage key is the source of
  // truth; this is just an in-memory Set mirror so views can read it via ctx
  // without a synchronous localStorage read on every render.
  coachMarksSeen: null,
  // Map<postId, { status, stage?, finalValidationOk?, updatedAt }> — lightweight
  // snapshot of creative-analysis state per post, so timeline/dashboard rows
  // can render chips without hitting the DB for every render pass. Updated by
  // the CREATIVE.PROGRESS subscription.
  creativeByPostId: {},
  // Snapshot of the embedded Gemma 4 model install state. Populated on boot
  // via window.api.creative.model.status() and kept fresh by the
  // creative:model:progress subscription.
  creativeModel: null,
  settingsBusy: {
    apifyToken: false,
    youtubeApiKey: false,
    facebookAccessToken: false,
    sheetsSave: false,
    sheetsTest: false,
    sheetsSync: false,
  },
  // Google Sheets sync state — kept separate from `settings` so we can render
  // last-test/last-sync feedback alongside the form without round-tripping
  // through the redacted settings shape.
  sheets: { config: null, connection: null, lastSync: null },
  settings: null,
  appVersion: null,
  // F-01 (runtime identity): { version, shortSha|null, generation, packaged }
  // from window.api.app.buildIdentity(), or null when the build did not
  // answer. Settings → Diagnostics renders its typed-absent stamp rather than
  // printing a constant when this is null.
  buildIdentity: null,
  // "What's new" changelog popup (1.5.2). null = nothing to show, which is the
  // state on every launch except the first one after an update. Shape when set:
  // { version, entries: [{ version, date|null, notes: string[] }] } — decided by
  // adapters/whats-new-adapter.js at boot, rendered by overlays/whats-new.js.
  whatsNew: null,
  // 1.6 B5: the built-in Help (⌘?). null = closed; else { query, sectionId, articleId, openerSel, saving } (overlays/help.js).
  help: null,
  // 1.6 B4: the Customizer sheet. null = closed; else { snap, dirty, zoom, openerSel } (overlays/customizer.js).
  customizer: null,
  updaterStatus: null,
  sessions: null,
  corruptWarnings: [],
  theme: loadTheme(),
  // Phase 5 — Skin × Mode × Motion profile (global scope, single sa_profile
  // localStorage key, orthogonal to sa_theme). Loaded once at state init;
  // restoreState() intentionally does NOT re-read it (see restoreState below).
  profile: loadProfile(),
  notice: null,
  // The retired-route refusal explanation. Its OWN field rather than `notice`
  // because `notice` is drained into a toast on every render (app.js's
  // drainNoticeToToast) — a redirect the user did not ask for needs the shell's
  // dismissible banner, not four seconds. Single-shot the same way: the
  // router's clear block nulls it on every navigation and it is re-raised only
  // for a route that was actually refused. { kind, text } | null.
  retiredNotice: null,
  // Non-blocking storage-health warning. Set by the storage:health push subscriber
  // (ENOSPC / EMFILE / ENOMEM) and cleared when a healthy report arrives. Rendered
  // via the shell notice banner (kind:'error') so the user sees disk-full / store-
  // fault warnings without disrupting other notices.
  storageHealthWarning: null,
  // Most-recent comments:progress payload { accountId, platform, message }.
  // Updated by the comments:progress push subscriber; threaded into ctx so the
  // scrapers view can display a lightweight "Scraping comments..." status line
  // alongside the scrape:progress per-row counters.
  commentsProgress: null,
  loading: true,
  // artistDrawer: null | {
  //   mode: 'add' | 'edit',
  //   accountId: string | null,
  //   existing: rawAccount | null,   // source of truth for the edit merge
  //   draft: { name, platforms: { [key]: { enabled, username, url } } },
  //   busy: boolean,
  //   error: string | null,
  //   confirmRemove: boolean,
  //   sessionState: { [platformKey]: { busy?, checked?, valid?, error? } },
  // }
  artistDrawer: null,
  activity: {
    open: false,
    data: null,
    loading: false,
  },
  // runId → { phase, current, total, at } from scrape:progress 'step' payloads.
  // Populated in real-time so the dashboard in-flight tiles can show "7/20"
  // instead of a plain "Running" pill while a per-post enrichment is running.
  scrapeSteps: {},
  // platformKey → { startedAt: epoch-ms, lastSeen: epoch-ms, lastMs: number|null }.
  // PERSISTENT per-platform scrape clock. A scrape is TWO sequential runs per
  // platform (posts run, then a separate comments run with its own
  // runId/startedAt). Deriving the row's elapsed from the matched run's
  // startedAt resets the timer when the row hands off posts→comments. This map
  // anchors startedAt to the platform's FIRST in-flight run and only clears it
  // once the platform has been idle past a short grace window — so the live
  // counter ticks continuously across the whole scrape, and `lastMs` records
  // the final duration as a "last scrape took…" figure. Maintained by
  // updateScrapeTiming().
  scrapeTiming: {},
  // Per-artist refresh guard, keyed by accountId. Previously a global boolean
  // which meant a scrape on artist A would silently block the Refresh button
  // after switching to artist B — see scrape-ownership bug report.
  dashboardRefreshing: {},
  dashboardCancelling: false,
  // D-16: calendarBackfillRunning retired (calendar-history handler removed).
  // Per-platform refresh busy flags, keyed `${artistId}:${platform}`. The
  // backend already debounces identical keys (see ipc-handlers SCRAPE.REFRESH);
  // this mirror exists so the card's refresh button can show a spinner and
  // disable itself while a single-platform scrape is in flight.
  platformRefreshing: {},
  // P6-Z: state.trends (the retired standalone Trends screen's own VM
  // sub-object — data/loading/rangeDays/hiddenPlatforms/comparePeriod/
  // focusPlatform) deleted — zero live readers (Explore's own
  // explore/exploreConfig/exploreHiddenPlatforms/exploreFocusPlatform fields
  // are the live equivalent; see router/index.js's loadRouteData and
  // app.js's select-artist reset for where those are actually consumed).

  // ── 3.5 new screens ────────────────────────────────────────────────────
  // Cross-view, social-only persona filter. null = "All personas" = artist
  // total. Threaded into explore/posts adapters only — NEVER discography
  // (streams are artist-level) and NEVER timeline or today (both are
  // cross-domain surfaces spanning social + streaming lanes together, so
  // unlike the retired Dashboard/Calendar before them, they're intentionally
  // excluded from router/index.js's SOCIAL_ROUTES).
  selectedPersonaId: null,
  personaOptions: [], // [{ value, label }] for the selector
  // S4-U2: the Dashboard reach-window control (dashRange/dashRangeDays) is
  // removed along with screens/dashboard/** — Today has no range selector.
  // Campaign mode (LEAN variant — BUILD-PLAN-FABLE.md §1/§2 reconciliation).
  // The release-focused localStorage lens: { releaseId, artistId, startDate,
  // lengthDays, marker } | null. NOT a `campaigns` table — no migration.
  // Derived fields (dayN, isActive) are NEVER stored here; they're recomputed
  // every render by adapters/campaign-lens.js (the ctx-rebuilt-each-render
  // rule — a frozen dayN would show "Day 4" forever). Rehydrated in
  // restoreState() from the five sa_campaign_* keys.
  campaign: null,
  // The user's profile.modeId immediately before a campaign auto-applied the
  // 'campaign' MODE_CONFIGS entry (terminology + nav emphasis) — restored
  // verbatim when the campaign ends, so starting/ending a campaign never
  // clobbers a Manager-mode user's actual mode preference. null = no
  // campaign-driven mode override is currently applied.
  campaignPriorModeId: null,
  // Discography (artist-level). Sort is local UI state.
  discography: null,
  discographySort: 'streams',
  // Manual album/EP grouping UI state. expandedGroups: { [groupId]: true } —
  // which group rows show their member rows inline. discographySelect is the
  // select-mode state machine for "Group N songs as Album/EP":
  // { active, picked: {releaseId:true}, type:'album'|'ep', name, error, busy }.
  discographyExpandedGroups: {},
  discographySelect: { active: false, picked: {}, type: 'album', name: '', error: null, busy: false },
  // Release detail drawer/route.
  currentReleaseId: null,
  releaseDetail: null,
  releaseDetailPage: null,
  // Post detail — full-screen page (D3). currentPostId set by open-post-detail.
  currentPostId: null,
  postDetailPage: null,
  postDetailSort: 'top',
  // #4: where the post-detail drill-in was opened from { route, label } so the
  // back link returns there (dashboard/calendar/posts). null = default to Posts.
  postDetailOrigin: null,
  // Item 7: vs-typical multiplier string (e.g. "×2.1") carried from the posts
  // list row when opening post-detail. null when opened from dashboard/calendar.
  postDetailVsTypical: null,
  // Posts list + filters.
  posts: null,
  postsFilter: { platform: [], type: null, sort: 'recent', range: 0 },
  // FIX-12: declare explicitly so initial state is well-defined (no runtime assignment surprise).
  postsLoadedOffset: 0,
  postsAccumulated: null,
  // S6-C2 (D2): Library's cohorts view-mode VM (loadCohortsVM) — fetched
  // separately from `posts` only when postsFilter.viewMode === 'cohorts'.
  postsCohorts: null,
  // Post cover thumbnails: coverUrl → data URL (fetched + cached via the
  // main-process media:cover proxy, since TikTok/IG CDN images block hotlinking
  // from the renderer). Values: a data URL string, 'pending', or 'error'.
  mediaCache: {},
  // Scrapers screen reuses the dashboard VM; fbManual is the inline override form.
  scrapers: null,
  fbManual: null, // { pageId, label } when the manual-entry form is open
  // Settings sections (the 3.5 settings router) + per-section UI state.
  //
  // TASK 8-SHELL-REDO ruling: boot seed 'personas' → 'appearance'. Bare
  // Settings used to land on Personas & Accounts — an UNRULED tail segment —
  // while KICKOFF §5 item 8's ratified trio (Appearance · Connections ·
  // Organization) leads the topbar subbar. Landing on the first ratified
  // segment is the least-invention reading of that item and keeps the active
  // subbar pill leftmost on a fresh boot. MUST stay equal to
  // screens/settings/index.js's DEFAULT_SECTION (its resolveSection fallback
  // for a stale/unknown persisted section) — a stale value has to degrade to
  // exactly what a fresh boot resolves to, not a second, different default.
  settingsSection: 'appearance',
  personas: null,
  personaCreating: false,
  personaEditing: null, // { id, name }
  // Per-account gear menu on the personas view — accountId of the open menu,
  // or null when no menu is open. Threaded into ctx so the view can toggle it.
  personaAccountMenu: null,
  // Per-platform collapse flags on the scrapers view, keyed by platform/base.
  // `true` = that platform's group is collapsed. Threaded into ctx so the
  // scrapers view actually reads the toggle state (B5).
  scrapersCollapsed: {},
  // Export report/spreadsheet — composed VM (dashboard+discography+trends) lives in state.export.
  export: null,
  // Export screen state.
  // W4: weekOffset added — 0 = current week, negative = prior weeks.
  exportState: { mode: 'report', include: ['Reach', 'Platforms', 'Top posts', 'Releases', 'Playlisting', 'Audience', 'Milestones'], format: 0, ssFormat: 0, activeSheet: null, weekOffset: 0 },
  // CSV import modal — multi-file staging (D4). files[] = staged uploads.
  importState: { open: false, service: 'spotify', files: [] },
  // S6 surfaces (artist-level). VMs nulled on route-leave in loadRouteData.
  sync: null,
  playlisting: null,
  // Connections screen VM. Workspace-level (not artist-scoped). Nulled on
  // route-leave in loadRouteData; populated by screens/connections/handlers.js load().
  connections: null,
  // Playlisting filter is local UI state — must be threaded into ctx (the
  // dead-control gotcha) so the view's status/platform/song selects read live
  // state. '' = "All". Validated leniently (the view filters against the loaded set).
  playlistingFilter: { status: '', platform: '', track: '', window: 'all', search: '' },
  // D-01: playlisting sort — { key, dir }. Threaded into ctx so sort-header
  // clicks actually reorder rows (classic ctx-rebuild gotcha fix).
  playlistingSort: { key: 'date', dir: 'desc' },
  // Playlisting "By song" section expander — false = top-8 cap, true = all
  // songs. Threaded into ctx (dead-control gotcha) like the sort state above.
  playlistingSongsExpanded: false,
  // Playlisting paginated table state — threaded into ctx (dead-control gotcha).
  //   playlistingPage:        0-based current page index; reset to 0 on filter change.
  //   playlistingRowsPerPage: dynamic rows-per-page computed from viewport height
  //                           after first render; initialized to 15 (safe default).
  playlistingPage: 0,
  playlistingRowsPerPage: 15,
  // Independent platform filters for the funnel + "By song" sections (the
  // bottom table has its own separate platform filter via playlistingFilter.platform).
  // '' = All. Threaded into ctx (dead-control gotcha).
  playlistingFunnelPlatform: '',
  playlistingBySongPlatform: '',
  // Item 6: view mode ('rows' | 'curators'). Threaded into ctx (dead-control rule).
  playlistingViewMode: 'rows',
  // Item 2c: log-pitch modal state.
  playlistingLogPitchOpen: false,
  playlistingLogPitchDraft: {},
  playlistingLogPitchBusy: false,
  playlistingLogPitchError: '',
  // §2 flagship — new-goal inline form state (Dashboard Goals section). Threaded
  // into ctx (dead-control rule) so the form's open/draft/busy/error survive the
  // full re-render between field edits and submit.
  goalFormOpen: false,
  goalFormType: 'content_cadence',
  goalFormDraft: {},
  goalFormBusy: false,
  goalFormError: '',
  // Pitch status callouts (migration 017): unacknowledged events surfaced as
  // a dismissible strip on the Playlisting screen. Loaded alongside playlisting
  // VM; null until first load; [] when loaded but no unacknowledged events.
  // Threaded into ctx (dead-control gotcha) so dismiss actions see live state.
  pitchCallouts: null,
  // D-04: integrations expand state + creative model (already in state as
  // creativeModel above, but declared here for the ctx-threading audit trail).
  integrationsExpanded: null,
  // D-05: session inventory grid state — populated by settings/scraping.js load().
  sessionsInventory: null,
  sessionActions: null,
  roundedItems: null,
  // D-06: workspace rename form state.
  workspaceRenaming: false,
  workspaceRenameError: null,
  // S8-B2 (S8-ADMIN-DECISIONS.md D2): Settings → Organization state. null =
  // not loaded yet — the section loader (screens/settings/handlers.js's
  // load()) fetches window.api.v2.org.identityGet() on entry, distinguishing
  // "not loaded" (this initial null) from the read model's own honest
  // "{ok:true, org:null}" pre-mesh case (organization.js's view treats an
  // explicit null the SAME as unloaded — the empty state is correct either
  // way: there's nothing to show yet).
  organization: null,
  // optimize-16 item 6: boot-loaded org identity (app.js refreshWorkspace →
  // loadOrganizationVM). { id, name, avatarPath, accent } | null. Read by the
  // Roster org strip (screens/roster/index.js) and the account-menu header.
  org: null,
  orgEditing: false, // false | { name } — inline edit-form buffer (D-39-style)
  orgEditError: null,
  orgBusy: false,
  orgNotice: null, // { kind: 'success'|'error', text } — single-shot, cleared on section switch
  // P6-Z: milestonePopoverOpen (D-23's milestone add-popover flag) and
  // trendsFiltersOpen — both belonged to the retired standalone Trends
  // screen's view and were confirmed fully dead (declared here, threaded
  // into ctx by build-ctx.js, but never set by any action nor read by any
  // live view — the ctx threads are removed in the same pass) — deleted.
  // D-33: export loading flag — set by export/handlers.js during PDF/file save.
  exportLoading: false,
  // Route-loading flag — true during the IPC round-trip after a route CHANGE.
  // Views check ctx.routeLoading to render a skeleton instead of a terminal
  // empty/unavailable card during the brief pre-load render.
  routeLoading: false,
  // Health screen state (release 3.6).
  //   health:             VM returned by loadHealthVM (null when unloaded)
  //   healthFilter:       active timeline filter key ('all'|'failures'|'imports'|'system')
  //   healthLimit:        timeline page size (default 100, bumped by health-more)
  //   healthCheck:        last diagnostics run result (null = never run)
  //   healthCheckRunning: true while loadHealthCheck() is in flight (disables button)
  //   healthTechOpen:     Set<entryKey> of expanded tech blocks (dead-control: threaded as Set)
  health: null,
  healthFilter: 'all',
  healthLimit: 100,
  healthCheck: null,
  healthCheckRunning: false,
  healthTechOpen: new Set(),
  // Pitch status notifications — the inline callout panel on Music → Pitching
  // is the notification surface (state.pitchCallouts); the shell bell only
  // shows a badge and routes there.
  //   notificationsUnseen: count of unacknowledged callouts (drives the badge)
  notificationsUnseen: 0,
  // Capture queue (release 3.6): sequential collect-all state machine.
  //   null = no queue active
  //   { active, platforms, currentIndex, outcomes } when running
  // Managed by screens/data/sync/handlers.js; persists in state so the Data
  // screen's Sync section can render queue progress across re-renders.
  captureStatus: null,
  captureQueue: null,
  // Receipt from the last completed capture queue or single import.
  // Displayed on the Sync screen until the next collect run starts.
  captureReceipt: null,
  // Team & Devices (Phase 8). All route-scoped (nulled on leave in loadRouteData).
  //   team:           the Team & Devices VM (loadTeamVM); null when unloaded.
  //   teamPair:       pairing-modal state incl. bearer-secret invite; null when closed.
  //   teamBoardScope: freshness-board artist filter: 'all' | 'artist'.
  team: null,
  teamPair: null,
  teamBoardScope: 'all',
  // Cloud team (FU-SY-8). Section-scoped exactly like the three above — nulled
  // on leaving Data › Devices (screens/data/handlers.js).
  //   cloudTeam:      the cloud team VM (loadCloudTeamVM); null when unloaded.
  //   cloudTeamModal: the invite/accept modal. While an invitation has just
  //                   been issued this object holds the ONE-TIME TOKEN, which
  //                   is why it is nulled on every close and on section leave
  //                   and is never persisted anywhere.
  //   cloudTeamBusy:  an in-flight cloud team call, so controls can disable.
  cloudTeam: null,
  cloudTeamModal: null,
  cloudTeamBusy: false,
};

// A293 (owner defect D3) — THE UNPERSISTED REDIRECT ROUTE.
//
// `sa_route` is supposed to mean "the screen the user was on when they quit".
// app.js's fresh-boot landing guard also WRITES state.route (mode → landing
// route: campaign → Music), and the boot persistState() then recorded that
// machine-made choice as if the user had made it — so a single campaign-mode
// boot pinned the app to Music permanently, surviving a revert of
// `sa_profile.modeId` because `sa_route` now said 'music' on its own account.
//
// The rule: while the app is still sitting on a route the GUARD chose, the
// user's own last explicit route stays on disk untouched. The first time
// state.route is anything else — any real navigation, by click, palette, or
// keyboard — the guard is released and persistence resumes normally, so an
// explicit choice (including explicitly returning to the redirect target
// later) still wins. Nothing else about persistState changes.
let _redirectRoute = null;

/** app.js's landing guard calls this with the route it just imposed. */
export function markRouteRedirect(route) {
  _redirectRoute = route || null;
}

/* THE LATCH HAS TO BE RELEASED BY AN EVENT, NOT INFERRED FROM A VALUE (B2b).
 *
 * persistState() below can only see `state.route`, so the only release it could
 * implement on its own was "the route is now something ELSE". That covers the
 * campaign→Music case the comment above was written from, and misses the one
 * where the guard's landing route is the route the user then picks:
 *
 *   manager profile boots → guard imposes 'roster', markRouteRedirect('roster')
 *   user clicks Roster    → state.route is ALREADY 'roster', so the equality
 *                           still holds and persistState refuses, forever.
 *
 * The user's explicit navigation is a real, observable event — router/index.js's
 * navigateTo() is the single seam every click, palette entry, keyboard shortcut
 * and history step passes through — so it releases the latch directly. The boot
 * guard does NOT go through navigateTo (it assigns state.route itself), which is
 * exactly why this is the right seam: the by-design case stays unpersisted and
 * the explicit case persists, including the explicit return the comment above
 * always claimed and never delivered.
 */
export function clearRouteRedirect() {
  _redirectRoute = null;
}

/* Fix P (2026-09-24 optimize-16) — WAS THE BOOT ROUTE THE USER'S OWN?
 * restoreState() falls back to 'today' when nothing is on disk, so the boot
 * landing guard (app.js) could not tell "no saved route" from "the user was on
 * Today" — and a manager profile reloaded from Today landed on Roster every
 * time, with Roster lit in the sidebar. This flag records whether `sa_route`
 * actually supplied the route; the guard only redirects when it did not. */
let _routeRestored = false;

/** True when restoreState() took state.route from a saved `sa_route`. */
export function routeWasRestored() {
  return _routeRestored;
}

/* Rail Q — the sidebar row within a route, written from render() because the
 * in-screen switches (music-subnav-select, a-seg) repaint without a route load.
 * Only the route that owns the field writes it, and only when it changed. */
let _navSectionsWritten = { music: undefined, explore: undefined };
// The Music row restoreState() put back (null when none) — app.js re-applies it
// over a stale Release drill carried in a reloaded window's hash.
let _restoredMusicSection = null;

/** The sidebar Music row restoreState() restored, or null. */
export function restoredMusicSection() {
  return _restoredMusicSection;
}

export function persistNavSections() {
  try {
    if (state.route === 'music') {
      const v = RESTORABLE_MUSIC_SECTIONS.has(state.musicSection) ? state.musicSection : null;
      if (v !== _navSectionsWritten.music) {
        if (v) localStorage.setItem(MUSIC_SECTION_KEY, v); else localStorage.removeItem(MUSIC_SECTION_KEY);
        _navSectionsWritten = { ..._navSectionsWritten, music: v };
      }
    } else if (state.route === 'explore') {
      const v = typeof state.exploreSeg === 'string' && isSegmentEnabled(state.exploreSeg) ? state.exploreSeg : null;
      if (v !== _navSectionsWritten.explore) {
        if (v) localStorage.setItem(EXPLORE_SEG_KEY, v); else localStorage.removeItem(EXPLORE_SEG_KEY);
        _navSectionsWritten = { ..._navSectionsWritten, explore: v };
      }
    }
  } catch (_error) {
    // Storage unavailable: the in-memory section still drives this session.
  }
}

/** Test/introspection seam — the currently unpersisted guard route, or null. */
export function pendingRouteRedirect() {
  return _redirectRoute;
}

export function persistState() {
  try {
    // UNIT 9: a dev-only route is never written to sa_route (see
    // DEV_ONLY_ROUTES above) — the persisted route keeps whatever real route
    // the developer was on before they flipped the dev switch.
    if (_redirectRoute != null && state.route === _redirectRoute) {
      // Guard route, not a user route — leave sa_route exactly as it is.
    } else if (!DEV_ONLY_ROUTES.has(state.route)) {
      _redirectRoute = null;
      localStorage.setItem(ROUTE_KEY, state.route);
    } else {
      _redirectRoute = null;
    }
    if (state.activeArtistId) localStorage.setItem(ARTIST_KEY, state.activeArtistId);
  } catch (_error) {
    // Ignore local storage access issues and fall back to in-memory state.
  }
}

// `hooks.rehome(route)` — supplied by the caller (app.js) to resolve a
// re-homed route (old route → { route: targetRoute, section: sectionId })
// without this module importing REHOMED_ROUTES/REHOMED_SECTIONS from
// router/index.js (which imports `state` FROM this module — a direct import
// back would create a cycle). Seam E4 moved REHOMED_ROUTES from app.js to
// router/index.js as the ONE source; app.js still supplies this hook the same
// way, now sourcing both constants from its own
// `import { REHOMED_ROUTES, REHOMED_SECTIONS } from './router/index.js'`
// instead of a module-level const. Returns a falsy value when `route` is not
// re-homed. S1-U4: the hook's return shape widened from a bare section-id
// string to { route, section } so a rehomed route can land on EITHER
// settings OR data (previously every re-homed route only ever meant
// settings) — logic is otherwise identical to the inline
// REHOMED_ROUTES[state.route]/REHOMED_SECTIONS[state.route] pair this replaces.
export function restoreState(hooks) {
  _restoredMusicSection = null;
  try {
    const savedRoute = localStorage.getItem(ROUTE_KEY);
    state.route = savedRoute || 'today';
    _routeRestored = !!savedRoute;
    // UNIT 9: refuse to restore a dev-only route. persistState() already
    // declines to write one, so this only ever fires for a value written by
    // an older build or by hand — either way, boot lands on the real home
    // surface instead of a dev screen with no way out.
    if (DEV_ONLY_ROUTES.has(state.route)) { state.route = 'today'; _routeRestored = false; }
    state.activeArtistId = localStorage.getItem(ARTIST_KEY) || null;
    // P6-Z: the TRENDS_RANGE_KEY/TRENDS_COMPARE_KEY restore-on-boot block
    // (state.trends.rangeDays/comparePeriod) removed along with state.trends
    // itself — zero live readers.
    const section = localStorage.getItem(SETTINGS_SECTION_KEY);
    // OE-U1: a persisted 'integrations' section seeds 'connections' — the
    // section it merged into — rather than falling through to the
    // SETTINGS_SECTIONS.has() guard below (which would silently default to
    // 'personas' instead, same as an unrecognized id).
    if (section === 'integrations') state.settingsSection = 'connections';
    else if (section && SETTINGS_SECTIONS.has(section)) state.settingsSection = section;
    const persona = localStorage.getItem(PERSONA_KEY);
    if (persona) state.selectedPersonaId = persona;
    // Rail Q: put the sidebar row back. The Music seed is an explicit ask
    // (musicSectionSeed, same statement), so the loader honours it over its
    // default entry; Explore's segment is validated by the same authority the
    // chassis uses.
    if (state.route === 'music') {
      const section = localStorage.getItem(MUSIC_SECTION_KEY);
      if (RESTORABLE_MUSIC_SECTIONS.has(section)) {
        state.musicSection = section; state.musicSectionSeed = true;
        _restoredMusicSection = section;
      }
    } else if (state.route === 'explore') {
      const seg = localStorage.getItem(EXPLORE_SEG_KEY);
      if (seg && isSegmentEnabled(seg)) state.exploreSeg = seg;
    }
    // Campaign mode (LEAN): rehydrate the localStorage lens. loadCampaignLens
    // already defends against a partial/corrupt write (treats it as none), so
    // no extra validation is needed here.
    state.campaign = loadCampaignLens();
  } catch (_) {
    state.route = 'today';
    _routeRestored = false;
    state.activeArtistId = null;
  }
  // Drill-in routes carry an id that isn't persisted; don't deep-restore them.
  // S6-C5: 'post-detail' can only appear here from a PRE-swap persisted
  // session (nothing sets state.route to it anymore — Content's own
  // openPostInContent() sets 'content' + contentSection='post' instead), same
  // fate 'release-detail' got at S5-M4 (see that branch just below) —
  // currentPostId is never persisted (not in the sa_* localStorage allowlist),
  // so this is always true for such a stale value.
  if (state.route === 'post-detail' && !state.currentPostId) state.route = 'today';
  // S5-M4: 'release-detail' can only appear here from a PRE-swap persisted
  // session (nothing sets state.route to it anymore — Music's own
  // openRelease() sets 'music' + musicSection='release' instead). currentReleaseId
  // is never persisted (not in the sa_* localStorage allowlist), so this is
  // always true for such a stale value — falls back to 'today' rather than
  // reaching the rehome step below, since there's no release id to restore
  // into Music's conditional Release pill anyway.
  if (state.route === 'release-detail' && !state.currentReleaseId) state.route = 'today';
  // Re-homed routes: redirect old persisted routes to their new home + section
  // (S1-U4: settings for connections, data for health/scrapers/sync/export;
  // S2-X4 adds explore for trends/compare. S9 · U5: 'compare' now names the
  // built Compare SEGMENT (retargeted from U1's interim crossplat family),
  // mirroring the live-navigation path in router/index.js's
  // applyRouteAndClearState exactly; 'trends' has no section so this branch is
  // a no-op for it and Explore's own default stands.) S5-M4 adds music for
  // discography/playlisting ('release-detail' is handled above already, so it
  // never reaches this branch with the 'music' target). S6-C5 adds content for
  // posts ('post-detail' is handled above already, so it never reaches this
  // branch with the 'content' target).
  const rehomed = hooks && hooks.rehome ? hooks.rehome(state.route) : null;
  if (rehomed && rehomed.route) {
    state.route = rehomed.route;
    if (rehomed.route === 'settings') state.settingsSection = rehomed.section;
    else if (rehomed.route === 'data') state.dataSection = rehomed.section;
    else if (rehomed.route === 'explore' && rehomed.section) {
      // S9 · U5: the section may name a SEGMENT (today: 'compare') or a
      // FAMILY. `isSegmentEnabled` is the one authority on which — the same
      // check router/index.js's live-navigation branch makes, so the boot
      // path and the click path cannot drift.
      if (isSegmentEnabled(rehomed.section)) {
        state.exploreSeg = rehomed.section;
      } else {
        state.exploreFamily = rehomed.section;
        state.exploreSeg = 'investigations';
      }
    }
    else if (rehomed.route === 'music' && rehomed.section) { state.musicSection = rehomed.section; state.musicSectionSeed = true; }
    else if (rehomed.route === 'content' && rehomed.section) state.contentSection = rehomed.section;
  }
}

// ── w1d (2026-09-25 optimize-16) — PER-ARTIST STATE, DECLARED ONCE ─────────
// Every field that holds ONE artist's data or an in-progress choice made for
// one artist, with the value it returns to on an artist switch. The spine's
// `select-artist` calls resetPerArtistState(state) — one generic reset —
// instead of a hand-kept list of nulls, and every registered screen adds its
// own keys through registerScreen({ perArtist: [...] }) (core/screens.js).
// Artist-INDEPENDENT view prefs (sorts the user chose as habits, theme,
// sidebar) are deliberately not here; resetScopedViewState in app.js still
// owns the per-scope filters shared with persona switches.
export const PER_ARTIST_STATE = Object.freeze({
  notice: () => null,
  artistDrawer: () => null,
  selectedPersonaId: () => null,
  personaOptions: () => [],
  personas: () => null,
  discography: () => null,
  releaseDetail: () => null,
  currentReleaseId: () => null,
  currentPostId: () => null,
  postDetailPage: () => null,
  posts: () => null,
  postsCohorts: () => null,
  contentPostId: () => null,
  contentPostDetailPage: () => null,
  contentPostDetailSort: () => 'top',
  contentPostDetailOrigin: () => null,
  contentPostDetailVsTypical: () => null,
  contentEvidenceOpen: () => false,
  contentCommentsSeen: () => false,
  contentCommentsIntel: () => null,
  contentReactionLadder: () => null,
  contentCohortComparison: () => null,
  exploreHiddenPlatforms: () => [],
  explore: () => null,
  mediaCache: () => ({}),
  routeRead: () => null,
});

/**
 * resetPerArtistState(state) — THE generic reset on an artist switch.
 * Returns the list of keys it reset (tests pin the declarations).
 */
export function resetPerArtistState(target) {
  const s = target || state;
  const done = [];
  for (const [key, make] of Object.entries(PER_ARTIST_STATE)) {
    s[key] = make();
    done.push(key);
  }
  // A section that only exists for a dossier of the PREVIOUS artist falls back
  // to its list (the release / post it named is gone with the artist).
  if (s.musicSection === 'release') s.musicSection = 'catalog';
  if (s.contentSection === 'post') s.contentSection = 'library';
  for (const { key, init } of getPerArtistDeclarations()) {
    if (Object.prototype.hasOwnProperty.call(PER_ARTIST_STATE, key)) continue;
    s[key] = init && typeof init === 'object' ? (Array.isArray(init) ? init.slice() : { ...init }) : init;
    done.push(key);
  }
  return done;
}

// §6 width policy: reading screens are centred at --measure-reading; every
// other screen is a workbench that fills the width and gains content.
const READING_ROUTES = new Set(['settings']);
export function widthKindFor(route) {
  return READING_ROUTES.has(route) ? 'reading' : 'workbench';
}

export {
  ROUTE_KEY,
  ARTIST_KEY,
  SETTINGS_SECTION_KEY,
  PERSONA_KEY,
  MUSIC_SECTION_KEY,
  EXPLORE_SEG_KEY,
  SETTINGS_SECTIONS,
  MUSIC_SECTIONS,
  DEV_ONLY_ROUTES,
};
