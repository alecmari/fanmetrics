// screens/music/index.js — Music screen registration + re-exports (S5-M0;
// S5-M4 THE SWAP promotes it to nav and retires the three source routes).
//
// Per D1 (docs/v5-redesign/S5-MUSIC-DECISIONS.md): Music is a three-pill merge
// shell (Catalog · Pitching · conditional Release) — mirrors the Data
// screen's own recomposition pattern (screens/data/index.js) exactly.
// S5-M0 built it as an ADDITIVE merge over three separately-registered
// Discography/Release-detail/Playlisting routes; S5-M4 THE SWAP retires all
// three as their own routes (relocating their reusable code under
// screens/music/{catalog,release,pitching}/**) and promotes Music itself to
// layout/shell.js's NAV_ITEMS, in Discography's former nav slot. This file is
// now the ONE registerActions()/registerScreen() call site for all of it.
//
// ── Disjointness pre-check (S5-DECISIONS ruling 2, done BEFORE the S5-M0
// merge was written; still valid post-relocation — the three merged action
// maps are unmodified, only their file locations moved) ────────────────────
// Grepped the three merged sections' own action maps
// (screens/music/{catalog,release,pitching}/handlers.js's exported `actions`
// objects) for key collisions:
//   - catalog/handlers.js:  discography-set-sort, discography-toggle-group,
//     discography-select-toggle, discography-toggle-pick, discography-group-type,
//     discography-group-name, discography-group-create, discography-ungroup,
//     geo-country, geo-zoom-reset, geo-search, geo-countries-toggle,
//     geo-zoom-in, geo-zoom-out, demo-platform-tab, seg-platform-tab,
//     geo-platform-tab, geo-song-select.
//   - release/handlers.js: open-release, upload-release-cover,
//     release-delete, release-detail-set-range, release-history-set-range,
//     release-detail-toggle-platform, trend-mode, toggle-overlay,
//     release-history-expand, attribution-marker-input, attribution-scan,
//     attribution-rescan, attribution-undo-link, campaign-start,
//     campaign-end-release-detail.
//   - pitching/handlers.js: playlisting-set-status, playlisting-set-platform,
//     playlisting-set-track, playlisting-sort, playlisting-goto-page,
//     playlisting-page-nav, playlisting-search, playlisting-set-view,
//     pitch-status-update, playlisting-log-pitch, playlisting-log-pitch-close,
//     lp-field, playlisting-log-pitch-submit, pitch-row-delete,
//     pitch-row-reassign. (The never-emitted funnel/by-song/window/preset/
//     scope/dismiss handlers were deleted in the 1.6 W3 dead-code sweep.)
// RESULT: ZERO collisions across the three maps. 'open-release' — the one
// the brief flagged as "known to exist in ≥2" — is registered ONLY by
// release/handlers.js; catalog's own file just documents (in its header
// comment) that it REUSES that global action for its clickable rows/summary
// cards, but never re-registers the key itself. Since S5-M4, this file
// (screens/music/index.js) is the ONLY registerActions() call site for all
// three sections' action maps — merging them under one screen at S5-M0
// already proved zero collision risk; retiring the three source routes at
// S5-M4 changes nothing about that (same action strings, same handlers, only
// the file paths and the registration call site moved). Per the ruling:
// since there is no collision, nothing is registered twice and no
// namespacing is needed — this file registers ONLY Music's own actions
// ('music-section-set' + the lazy pitching-load trigger folded into it, plus
// S5-M1's 'catalog-view-mode-set' + 'catalog-audience-toggle',
// and S5-M3's 'pitch-roi-curators-toggle' — none of which collides with any
// of the three merged sections' own key sets re-checked above).
import { registerActions, registerRouteActions } from '../../core/events.js';
import { registerScreen } from '../../core/screens.js';
import { actions, routeActions, load } from './handlers.js';
import { renderMusicView } from './view.js';
// S5-M4 (THE SWAP): Catalog/Release/Pitching are no longer their own routes —
// each formerly had its OWN index.js calling registerActions() for its own
// action map (screens/{discography,release-detail,playlisting}/index.js,
// now deleted). This file is the ONE registration call site for all of it
// now, mirroring screens/data/index.js's own multi-section registerActions()
// pattern exactly (that file registers scrapersActions/syncActions/
// exportActions/healthActions the same way, one registerActions() call per
// merged section, alongside its own).
import { actions as catalogActions } from './catalog/handlers.js';
import { actions as releaseActions } from './release/handlers.js';
import { actions as pitchingActions } from './pitching/handlers.js';
// U-40: Music's ⓘ content keys. Imported for its ONE import-time
// registerPopKeys() side effect (U-10's contract: exactly one call site per
// screen; a duplicate registration throws rather than silently taking over
// another screen's key). The module exports nothing.
import './pop-keys.js';
// 1.9 Plan D Releases Task 7: Space on a release row opens its Peek.
import { registerReleasePeek } from './peek.js';
// U-42: the pitching mode's VM builder. PURE — no IPC of its own; it reshapes
// the playlisting rows this screen's load() already holds, scoped to the
// release the mode is about. Called from the render lambda below (not from
// load()) because the VM depends on render-only UI state — lane, page,
// selection — that changes without any fetch.
import { buildMusicPitchVM, pickPitchRelease } from '../../adapters/music-pitch-adapter.js';

registerActions(actions);
registerActions(catalogActions);
registerActions(releaseActions);
registerActions(pitchingActions);
registerReleasePeek();
// W-INTERACT-FIX-2 (send-back Bug 2): 'compare-pin' is route-scoped, not
// global — Explore and Timeline each register their OWN 'compare-pin' with a
// different dataset contract; a flat registerActions() call here would
// silently shadow both (Music's index.js imports last in screens/index.js's
// static import order). See handlers.js's routeActions header comment for
// the full root-cause writeup.
registerRouteActions('music', routeActions);

// ── PORT UNIT FR-13/FR-12 (owner ruling, 2026-08-18 ~12:50) ─────────────────
// "In-body section switches WIN. The shell subbar retires on every screen
// that has an in-body equivalent — Music's Streaming|Pitching xtabs is the
// CANONICAL case, the owner ruled it explicitly." Music's `.mus-subnav`
// xtabs (screens/music/view.js's _subnav()) already switches Streaming/
// Pitching in-body; the topbar subbar below used to render the SAME choice a
// second time as an old-style Catalog|Pitching text-link row directly above
// it — the exact "old design reused in the new design" class of defect the
// same ruling names. Retired: this screen no longer contributes a subbar.
//
// _truncateReleaseLabel (the conditional Release pill's label truncation)
// and _subbarMeta (the freshness/"Synced …" meta string that rode in the
// subbar's right slot) are DELETED, not merely disconnected — both had
// exactly one call site (inside the old subbar() below) and neither datum
// is lost: the Catalog pill's own masthead already renders the identical
// freshness fact in-body (catalog/view.js's renderDiscographyFreshnessChip,
// reading the SAME ctx.discography.streamingFreshness.aggregate this helper
// read), and the Release pill's own dossier header already renders the
// identical "Synced {lastSyncedAgo}" chip (release/view.js, the SAME
// ctx.releaseDetailPage.lastSyncedAgo field). That in-body placement — a
// calm mono note beside the title, not a floating shell-corner label — is
// the artifact's own provenance grammar (`#detail .dhead .meta`,
// MUSIC-CATALOG-REFINED.html:166), so removing the subbar's duplicate copy
// is a de-duplication, not a data loss.
//
// RECORDED DEVIATION (attributed, not fixed here — tests/ is frozen at
// `d73fe941`): tests/music-screen.test.js pins the PRE-RULING contract —
// "registers a subbar(ctx) selector returning the Catalog/Pitching/
// conditional-Release segments" (≈L221-254) and the release-label-truncation
// case (≈L260-268), plus the page-body assertion at ≈L591-599 that already
// expects the pill rail to live in the subbar. Those assertions now
// contradict the owner's own FR-12 ruling and are expected to fail; per this
// wave's rule ("a red you cannot fix in-lane = report PARKED; a test you
// think is wrong = report it, never edit it") they are reported to W4/U-91
// as an attributed, ruling-caused red, not edited.

registerScreen('music', {
  render: (state, ctx) => {
    // Self-contained ctx threading (mirrors screens/data/index.js's own
    // render lambda: ctx.scrapers = state.scrapers, etc., and screens/
    // release-detail/index.js's ctx.releaseDetail = state.releaseDetail).
    // Mutates ctx IN PLACE rather than spreading into a new object — a
    // `{ ...ctx, … }` merge reads every key on the source object, which trips
    // the screen-ctx-contract test's enforcing Proxy for keys this screen
    // never declared/needs (see release-detail/index.js's render comment for
    // the fuller rationale).
    ctx.musicSection = state.musicSection || 'catalog';
    ctx.discography = state.discography || null;
    ctx.releaseDetailPage = state.releaseDetailPage || null;
    ctx.currentReleaseId = state.currentReleaseId || null;
    // FR-P6 (owner ruling, 2026-08-18): the entry-decision-in-flight flag the
    // route loader raises synchronously and lowers in its own `finally`. The
    // view renders the ported skeleton for as long as it is up, so no repaint
    // landing mid-decision can lay out the pre-port Discography body. Threaded
    // here exactly like musicSection above (this screen's own state).
    ctx.musicEntryPending = !!state.musicEntryPending;
    // F-04 (audit): the typed release-detail READ FAILURE, set by the route
    // loader's _readReleaseDetail and consumed by view.js's error branch.
    // Distinct from `releaseDetailPage === null`, which means the release is
    // genuinely absent from this catalog — collapsing the two is the defect.
    ctx.releaseDetailError = state.releaseDetailError || null;
    // Live-QA bug 8: the typed CATALOG read failure — distinct from a resolved
    // null catalog, which means this artist genuinely has no releases.
    ctx.discographyError = state.discographyError || null;
    // S5-M1 (D4): Catalog pill's own view-mode toggle — self-threaded here
    // exactly like musicSection above (this screen's own UI state, not
    // shared with any of the three merged source screens). S7-A3 retired the
    // sibling Audience-card collapse state (ctx.catalogAudienceOpen) along
    // with the card itself.
    ctx.catalogViewMode = state.catalogViewMode || 'compact';
    // THE TRACE (DIGEST §2.12 "on-demand on cards"): the Overview cadence
    // inspect door's open flag — self-threaded exactly like catalogViewMode.
    ctx.catalogCadenceOpen = !!state.catalogCadenceOpen;
    // S5-M3 (ledger A2 + curator CRM board A6): the Pitch-ROI ledger's
    // already-formatted VM (pitch-roi.js's formatPitchRoiVM, populated by
    // _loadPitchingSection in handlers.js) + the curator-scorecards
    // 10-vs-25 expander toggle — self-threaded exactly like catalogViewMode
    // above (this screen's own UI state).
    ctx.pitchRoi = state.pitchRoi || null;
    ctx.pitchRoiCuratorsExpanded = !!state.pitchRoiCuratorsExpanded;
    // Pitch Desk rebuild: capture-chip expander set + digest drawer open flag —
    // this screen's own render-only UI state (mirrors catalogViewMode above).
    ctx.pitchdeskCaptureOpen = Array.isArray(state.pitchdeskCaptureOpen) ? state.pitchdeskCaptureOpen : [];
    ctx.pitchdeskDigestOpen = !!state.pitchdeskDigestOpen;
    // release-detail/view.js reads ctx.releaseDetail.* (trendMode/overlayOn/
    // geoCountry/hiddenPlatforms) directly — self-thread it here exactly as
    // screens/release-detail/index.js's own render lambda does for its own
    // route, since this screen's render path reaches that view via the
    // verbatim renderReleaseDetailView call in view.js.
    ctx.releaseDetail = state.releaseDetail || null;
    // U-40 (MUSIC-CATALOG-REFINED.html:284-288): the catalog rail's VM plus
    // its three pieces of render-only UI state — self-threaded exactly like
    // musicSection/catalogViewMode above. The rail is a sibling of whatever
    // section body is active, so these are threaded on every render, not
    // per-section.
    ctx.musicRail = state.musicRail || null;
    ctx.musicRailExpanded = !!state.musicRailExpanded;
    ctx.musicRailEmptyOpen = !!state.musicRailEmptyOpen;
    ctx.musicRailOpenGroupId = state.musicRailOpenGroupId || null;
    // U-42 (MUSIC-CATALOG-REFINED.html:502-582): the pitching mode's own
    // render-only UI state + the VM derived from it. Built HERE rather than in
    // load() because nothing about a lane switch, a row selection or a page
    // step needs data the screen does not already hold — see the adapter's
    // header for the release-scoping join and its stated limit. The builder
    // returns null when either half is missing (no playlisting rows yet, no
    // catalog to scope to), and both views render '' for a null VM, so the
    // Pitch Desk below is never stacked under an empty panel.
    ctx.musicPitchUi = state.musicPitchUi || { lane: 'all', page: 0, sel: 0 };
    ctx.musicPitch = buildMusicPitchVM(state.playlisting, pickPitchRelease(ctx), ctx.musicPitchUi);
    // U2.4 (owner gate G4): which of the TWO pitching scopes is rendered —
    // 'release' (the release-scoped surface) or 'catalog' (the whole-catalog
    // Pitch Desk). RENDER-ONLY and deliberately NOT persisted (state/index.js's
    // persistState writes sa_route + sa_artist only), and STRICTLY ORTHOGONAL
    // to musicSection / musicSectionLast — the section says WHICH MODE the
    // workbench is in, this says which denominator the Pitching mode is
    // counting; overloading either onto the other is exactly the drift the
    // entry contract's four fields were split apart to avoid. `null` means "no
    // explicit choice yet", which the view resolves to the honest default
    // (release when there is a release-scoped VM, catalog otherwise).
    ctx.musicPitchScope = state.musicPitchScope || null;
    // ctx.playlisting is already threaded by ctx/build-ctx.js's buildCtx()
    // (state.playlisting) — not re-threaded here to avoid a redundant
    // assignment; ctx.discographySort / ctx.discographySelect /
    // ctx.discographyExpandedGroups / ctx.releaseDetail /
    // ctx.playlistingFilter / ctx.pitchCallouts / etc. are ALSO already
    // threaded globally (build-ctx.js) or by the corresponding source
    // screen's OWN render lambda side effects — see this file's ctxKeys
    // union below for the full accounting. S7-A3 retired
    // ctx.discographyAudience along with the Audience card.
    return renderMusicView(null, ctx);
  },
  // FR-12 (owner ruling): retired. The Catalog · Pitching · conditional
  // Release pill rail used to live here (TASK 3-SHELL's topbar subbar,
  // mirroring timeline/index.js's subbar(ctx)) — it now duplicates the
  // in-body `.mus-subnav` Streaming|Pitching xtabs (screens/music/view.js's
  // _subnav()), which the owner named as the canonical case for "in-body
  // section switches WIN." Kept as a function returning null (never removed
  // outright) so layout/shell.js's `renderSubbar()` — `if (!subbar) return
  // '';` — renders nothing for Music, while the narrower "is a function" /
  // "no artist → null" / "never throws on a missing ctx" assertions in the
  // frozen tests/music-screen.test.js keep passing; only the assertions that
  // pin the pre-ruling `{segments, meta}` shape go red (see this file's
  // header comment above for the attributed list).
  subbar(ctx) {
    if (!ctx || !ctx.activeArtistId) return null;
    return null;
  },
  load,
  // Seam E3 — stateInit union: musicSection (this screen's own pill state)
  // plus every stateInit key the three merged screens themselves declare.
  // S7-A3 retired discography's own discographyAudience stateInit (the only
  // one the three merged screens used to declare) along with the Audience
  // card it fed — release-detail and playlisting declare none of their own.
  stateInit: {
    musicSection: 'catalog',
    // ── FR-P6 (owner ruling, 2026-08-18): the entry contract's four fields ──
    // NONE of these is persisted: state/index.js's persistState writes only
    // sa_route + sa_artist, so a relaunch starts every one of them from the
    // values below. See screens/music/handlers.js's FR-P6 preamble for how each
    // is set and cleared.
    //   musicEntryPending  — the decision-in-flight flag the view gates on.
    //   musicLastReleaseId — the release this session last looked at, the entry
    //                        decision's first fallback after an explicit seed.
    //   musicVisitArtistId — which artist the last load() ran for, so an artist
    //                        switch is detectable inside this screen's lane.
    //   musicSectionLast   — the section value this screen ITSELF put on
    //                        state.musicSection, stamped by BOTH writers (the
    //                        loader's finally and _setMusicSection's in-visit
    //                        switch), so an outside section seed (a rehome deep
    //                        link, the notification bell, a history restore) is
    //                        distinguishable from a stale leftover.
    //
    // OSB1-FIX2: `musicSectionChoice` is GONE from this list. It was written on
    // every section switch and cleared on every entry, and read nowhere — the
    // back-link/catalog stickiness it was credited with comes from the
    // unconditional entry decision in handlers.js's load(), which re-decides on
    // an entry and never on an in-place reload. Dead state removed rather than
    // kept as a comment-only contract.
    musicEntryPending: false,
    // F-04 (audit): the two fields the read-failure lane owns. Neither is
    // persisted (persistState writes sa_route + sa_artist only), and both are
    // one-pass: the error is re-decided by every load's own reads, and the
    // retry marker is consumed in the same pass it is read.
    //   releaseDetailError  — { releaseId, kind: 'read-rejected', message }
    //                         when the detail read REJECTED; null when the
    //                         release is merely absent, which is a different
    //                         fact with a different surface.
    //   musicReleaseRetry   — one-shot "the user pressed Retry", the only way
    //                         a visit already underway re-runs the entry
    //                         decision and therefore the failed read.
    releaseDetailError: null,
    //   discographyError    — { kind: 'read-rejected', message } when the
    //                         CATALOG read rejected (live-QA bug 8). Same
    //                         one-pass lifetime as releaseDetailError; no
    //                         retry marker, because every load re-reads the
    //                         catalog anyway.
    discographyError: null,
    musicReleaseRetry: false,
    musicLastReleaseId: null,
    musicVisitArtistId: null,
    musicSectionLast: null,
    // 2026-09-30 (owner decision #13): the Releases cover grid ('compact')
    // is the DEFAULT; 'cards' is the "Streams this week" report.
    catalogViewMode: 'compact',
    // THE TRACE (DIGEST §2.12 "on-demand on cards"): the Overview cadence
    // inspect door starts CLOSED — evidence is one click away, never noise.
    catalogCadenceOpen: false,
    // S5-M3: the ROI ledger's formatted VM (populated by the SAME lazy D3
    // pitching load as state.playlisting — see handlers.js's
    // _loadPitchingSection); the curator-scorecards expander defaults closed
    // (10 shown, matching the brief's "max 10 + 'show all' expanding to 25").
    pitchRoi: null,
    pitchRoiCuratorsExpanded: false,
    // Pitch Desk rebuild UI state: capture-chip expanders start collapsed; the
    // digest drawer starts closed.
    pitchdeskCaptureOpen: [],
    pitchdeskDigestOpen: false,
    // U-40: the catalog rail. The VM is null until load() builds it; the rail
    // opens collapsed to its top 8 by momentum, with the no-data group folded
    // and no album expanded.
    musicRail: null,
    musicRailExpanded: false,
    musicRailEmptyOpen: false,
    musicRailOpenGroupId: null,
    // U-42: the pitching mode opens on ALL lanes, page 1, first row selected —
    // the artifact's own defaults (`pitchLane='all', pitchSel=0, pitchPage=0`).
    musicPitchUi: { lane: 'all', page: 0, sel: 0 },
    // U2.4 (owner gate G4): the pitching scope switch. `null` = no explicit
    // choice yet; the view resolves that to 'release' when a release-scoped
    // pitch VM exists and 'catalog' otherwise. Not persisted.
    musicPitchScope: null,
  },
  // Seam E3 — ctxKeys is the UNION of this screen's own declared keys
  // (musicSection, discography, releaseDetailPage, currentReleaseId — the
  // four keys this screen's own render lambda self-threads above) PLUS every
  // ctx key each of the three merged screens' own registerScreen() ctxKeys
  // arrays declares (copied verbatim from screens/discography/index.js,
  // screens/release-detail/index.js and screens/playlisting/index.js — this
  // screen's render path reaches all three source views' ctx reads via the
  // verbatim renderDiscographyView/renderReleaseDetailView/
  // renderPlaylistingView calls in view.js, and the 2-W3 verifier's rule is
  // that a HOST screen whose render path reaches another view's ctx reads
  // must declare that view's keys itself — the registry enforces per ROUTE,
  // not per underlying view module; same rule the Data screen's own ctxKeys
  // comment documents for its four recomposed sections).
  ctxKeys: [
    // This screen's own:
    'musicSection', 'discography', 'releaseDetailPage', 'currentReleaseId',
    // FR-P6: the entry-decision-in-flight flag read by view.js's first guard.
    'musicEntryPending',
    // F-04: the typed release-detail read failure read by view.js's error
    // branch. (musicReleaseRetry is deliberately NOT here — it is written by a
    // handler and read by the loader; no view ever reads it.)
    'releaseDetailError',
    // Live-QA bug 8: the typed catalog read failure read by view.js's catalog
    // branch.
    'discographyError',
    // S5-M1 (D4): Catalog view-mode toggle. S7-A3 retired the sibling
    // Audience-card collapse state (catalogAudienceOpen).
    'catalogViewMode',
    // THE TRACE: the Overview cadence inspect door's open/closed flag, read by
    // screens/music/catalog/view.js's renderSummarySection.
    'catalogCadenceOpen',
    // S5-M3 (ledger A2 + curator CRM board A6): Pitch-ROI ledger VM + the
    // curator-scorecards 10-vs-25 expander toggle.
    'pitchRoi', 'pitchRoiCuratorsExpanded',
    // Pitch Desk rebuild: capture-chip expander set + digest drawer flag.
    'pitchdeskCaptureOpen', 'pitchdeskDigestOpen',
    // U-40: the catalog rail's VM + its three render-only UI flags.
    'musicRail', 'musicRailExpanded', 'musicRailEmptyOpen', 'musicRailOpenGroupId',
    // U-42: the pitching mode's UI container + the VM derived from it.
    'musicPitchUi', 'musicPitch',
    // U2.4 (G4): the release⇄catalog pitching scope, read by view.js's
    // _resolvePitchScope.
    'musicPitchScope',
    // ctx.playlisting: buildCtx() DOES thread it (state.playlisting)
    // unconditionally, regardless of route — a holdover from when the
    // now-retired standalone Playlisting route was the only consumer; that
    // route's own (now-deleted) render lambda passed state.playlisting as the
    // `vm` arg rather than reading ctx.playlisting, so it never declared the
    // key itself (same 'sync' precedent documented in screens/data/index.js's
    // ctxKeys comment). This screen's view.js genuinely reads ctx.playlisting
    // directly (to pick the Pitching section's vm), so it must declare the
    // key itself.
    'playlisting',
    // From the former screens/discography/index.js (S5-M4: relocated under
    // screens/music/catalog/**, no index.js of its own — declared here instead).
    // S7-A3 retired discographyAudience (the Discovery/Demographics/Geo
    // UI-selector state) along with the Audience card.
    'discographyExpandedGroups', 'discographySelect', 'discographySort',
    // From the former screens/release-detail/index.js (S5-M4: relocated under
    // screens/music/release/**):
    'releaseDetail',
    // From the former screens/playlisting/index.js (S5-M4: relocated under
    // screens/music/pitching/**):
    'pitchCallouts', 'playlistingBySongPlatform', 'playlistingFilter',
    'playlistingFunnelPlatform', 'playlistingLogPitchBusy', 'playlistingLogPitchDraft',
    'playlistingLogPitchError', 'playlistingLogPitchOpen', 'playlistingPage',
    'playlistingRowsPerPage', 'playlistingSongsExpanded', 'playlistingSort', 'playlistingViewMode',
  ],
});

export { renderMusicView, load };
