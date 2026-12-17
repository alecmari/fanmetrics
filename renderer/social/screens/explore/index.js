// screens/explore/index.js — Explore screen registration (S2-X1; promoted to
// replace Trends+Compare in nav at S2-X4).
//
// DESIGN-SPEC §4.3: Explore is the analyst workspace that replaces Trends+
// Compare. It is now a PRIMARY nav route (layout/shell.js's NAV_ITEMS, where
// Trends used to sit) — the standalone Trends and Compare routes/screens are
// deleted; old 'trends'/'compare' deep-links redirect here transparently via
// router/index.js's REHOMED_ROUTES. S9 · U1: that 'compare' redirect no longer
// seeds state.exploreMode = 'compare' (a mode with no renderer) — it lands on
// Investigations with the crossplat family selected, the surviving answer to
// the intent the old link carried (§2.4).
import { registerActions, registerRouteActions } from '../../core/events.js';
import { registerScreen } from '../../core/screens.js';
import { actions, routeActions, load } from './handlers.js';
import { renderExploreView, renderExploreOverlays } from './view.js';
import { initMarkerLink } from './marker-link.js';
// U-50 — Explore's ⓘ content keys. Imported for its import-time
// `registerPopKeys()` side effect ONLY (U-10's documented contract: "a
// screen's screens/<screen>/pop-keys.js calls it once at import time"), which
// is why nothing is bound from it.
import './pop-keys.js';
// W1c stack FIX (finding 2) — the U-51/U-52/U-53 bodies. Each module ends in a
// self-registering `registerFamilyBody(...)` / `registerEvidenceBody(...)` /
// `registerSegmentBody(...)` call (view.js's registries), so like pop-keys.js
// above these are imported for their import-time side effect ONLY. Without
// these seven lines view.js's registries stay empty and the Investigations and
// Audience canvases render "…is not available in this build." over the whole
// surface — logged as SD-U51-1 / SD-U53-1, parked there only because those
// units' `R:` sets contained no index.js. At STACK scope this file is
// writable, so the park does not hold and the wiring lands here.
import './families/growth.js';
import './families/outliers.js';
import './families/crossplat.js';
import './families/timing.js';
import './families/geo.js';
import './families/lift.js';
import './families/surges.js';
import './families/trajectories.js';
// 2026-09-24 optimize-16 (U17): './families/milestones.js' is deleted — the
// family was cut (families.js RETIRED_FAMILY_REDIRECTS).
import './families/pitching.js';
import './families/launch.js'; // U15
import './evidence.js';
import './audience.js';
// S9 · U5 — the Compare segment body. Same self-registering side-effect import
// as the families and Audience above: screens/explore/compare/view.js ends in
// `registerSegmentBody('compare', …)`, so without this line the Compare seat
// would render "…is not available in this build." over the whole surface.
import './compare/view.js';
// S9 · U10 — the Report segment body. Same self-registering side-effect import:
// screens/explore/report/view.js ends in `registerSegmentBody('report', …)`, so
// without this line the (now enabled) Report seat would render "…is not
// available in this build." over the whole surface.
import './report/view.js';

// S9 · U1 (excision): `registerActions(compareActions)` is DELETED with
// compare-handlers.js itself. That module's whole `compare-*` action set
// (compare-set-metric/-preset/-sort/-range, compare-toggle-platform/
// -exclusive/-combine, compare-pick-hashtag, compare-split-group/-merge-group,
// compare-save/-load/-delete-saved) drove the blended Compare canvas, which
// §2.3 deletes outright — the capability returns as a fresh §2.6 Compare
// segment designed under the E-principles, not as this code. `actions` itself
// is now empty (see handlers.js); the call site stays so a future global verb
// has a place to land.
registerActions(actions);
// The ten chassis verbs are route-scoped rather than flat: `chip` `pick` `dot`
// `ev` `chipset` `toggle-menu` are generic single words, and core/events.js's
// flat map is keyed by action name alone — whichever screen's index.js
// imported last at boot would win globally. See its header comment.
registerRouteActions('explore', routeActions);
// Placement-row ↔ chart-marker hover link (document-level, idempotent; no-op
// in non-DOM test environments). Relocated from screens/trends/index.js at
// S2-X4 — this is a generic chart-hover utility, not Trends-page-specific.
initMarkerLink();

// The view takes (vm, ctx) where vm === state.explore. The chassis slice is
// mirrored onto ctx ONE KEY AT A TIME (never a `{ ...ctx, … }` spread) — a
// spread reads every key on the source object and trips the
// screen-ctx-contract test's enforcement Proxy for keys this screen never
// declared. S9 · U1 deleted the builder-rail seeds that used to open this
// block (exploreConfig, exploreMode, exploreHiddenPlatforms, the picker/save
// popover flags, exploreSavedViews, explorePinnedIds, exploreShelf,
// exploreRankedMetric, exploreOverlayForced, compare) — view.js reads none of
// them, and nothing writes them any more.
registerScreen('explore', {
  render: (state, ctx) => {
    // U-50 — the ported chassis slice. Mirrored one key at a time (never a
    // `{ ...ctx }` spread) for the same reason the block above is: the
    // screen-ctx-contract test's enforcement Proxy throws on any key this
    // screen has not declared in `ctxKeys` below.
    ctx.exploreSeg = state.exploreSeg || null;
    ctx.exploreFamily = state.exploreFamily || null;
    ctx.exploreParams = state.exploreParams || null;
    ctx.exploreMenuOpen = state.exploreMenuOpen === true;
    ctx.exploreChipParam = state.exploreChipParam || null;
    ctx.exploreScope = state.exploreScope || null;
    ctx.exploreSongs = Array.isArray(state.exploreSongs) ? state.exploreSongs : [];
    // S9 · U3 — the lift family's `release` chip option feed (handlers.js's
    // load(), from the workspace's own release catalog).
    ctx.exploreReleases = Array.isArray(state.exploreReleases) ? state.exploreReleases : [];
    ctx.exploreDotPin = state.exploreDotPin == null ? null : state.exploreDotPin;
    ctx.exploreEvSel = Number.isFinite(Number(state.exploreEvSel)) ? Number(state.exploreEvSel) : 0;
    ctx.exploreAudPersona = state.exploreAudPersona || 'all';
    ctx.exploreAudGeoPlat = state.exploreAudGeoPlat || null;
    // S9 · U6 — the Where instrument's LATEST / MOVEMENT mode. A MODE of one
    // instrument (§3A.4's ruling), so it is one scalar beside the platform
    // selector, not a second family or a second read.
    ctx.exploreAudGeoMode = state.exploreAudGeoMode === 'movement' ? 'movement' : 'latest';
    // optimize-16 (U5 item 34b) — the Audience section tab (one panel at a time).
    ctx.exploreAudTab = state.exploreAudTab || 'growth';
    // release-18 (Summary → detail): the Audience tile detail page open, or
    // null for the overview. Seeded by drillTo / a history travel / a deep link.
    ctx.audienceSection = state.audienceSection == null ? null : state.audienceSection;
    // Saved investigations (migration 047) — the evidence rail's block 5. The
    // whole slice is threaded (not just the list) because the rail must be able
    // to tell "not read yet" from "read and failed" from "read and empty", and
    // because the inline save form's draft lives here rather than in the DOM.
    ctx.exploreSavedInv = state.exploreSavedInv || null;
    // 2026-09-24 optimize-16 (U17) — the Ask slice (landing vs answer, the
    // free-text draft and its read-back, the focus release, the Compare
    // selection). One key; ask-view.js's askSlice() repairs any shape.
    ctx.exploreAsk = state.exploreAsk || null;
    // S9 · U5 — the Compare segment reads three things off ctx: its own UI
    // slice, its loaded payload, and the CONTENT filter store. That third one
    // is not a copy: `state.contentFilters` is the ONE shared store
    // screens/content/filters.js owns, and Compare's post picker re-projects
    // it (§1.5/§2.6a) rather than keeping a private persona/platform/window
    // set of its own. Mirrored one key at a time, like every key above.
    ctx.exploreCmp = state.exploreCmp || null;
    ctx.exploreCompare = state.exploreCompare || null;
    ctx.contentFilters = state.contentFilters || null;
    // S9 · U10 — the Report segment's two keys, mirrored the same way:
    // `exploreRpt` is the composer UI slice (preset, picks, catalog panel, the
    // inline save/rename drafts), `exploreReport` is the composed payload
    // (document | refusal | error, plus the catalog and the saved list).
    ctx.exploreRpt = state.exploreRpt || null;
    ctx.exploreReport = state.exploreReport || null;
    return renderExploreView(state.explore, ctx);
  },
  // S9 final-QA P1-1 / P1-2 — THE ROUTE-OVERLAY SLOT (core/screens.js).
  //
  // Explore owns two viewport-docked surfaces: the Compare picker and the
  // Report Edit-sections catalog. Both used to be concatenated onto their
  // segment's BODY, which put them inside `.route-workbench__content` —
  // `position:relative; z-index:1`, a stacking context whose descendants can
  // never paint above the chrome, whatever z-index they declare. One tied the
  // topbar at 60 and had an unclickable ✕ with no other exit; the other climbed
  // to 230/240 and STILL had `elementFromPoint` return the account-menu button
  // at its ✕. Returning them from HERE instead mounts them at `#app` root
  // inside `.route-overlays`, above chrome, with no z-index of their own.
  //
  // NO ctx MIRRORING HERE, deliberately: this runs immediately after `render`
  // above, with the SAME ctx object that render just populated, so both
  // overlays read exactly the keys their own segment bodies read. Adding a
  // second mirroring block would be a second description of one state to drift.
  overlays: (state, ctx) => renderExploreOverlays(state.explore, ctx),
  load,
  // stateInit — the boot defaults for every state field this screen owns.
  //
  // S9 · U1 (excision, §2.4) DELETED nine seeds from this block: exploreConfig,
  // exploreMode, exploreSavedViews, exploreShelf, exploreRankedMetric,
  // exploreOverlayForced and compare (plus explorePickerOpen /
  // explorePickerMetric / exploreSaveOpen / exploreSaveDraft /
  // explorePinnedIds, which the deleted ensureExploreState seeded lazily rather
  // than here). Every one of them configured the series builder or the compare
  // canvas; neither renders, and neither has a writer left. `exploreMode` in
  // particular was the field the compare deep link seeded — see
  // router/index.js's REHOMED_SECTIONS note for where that link lands now.
  //
  // TWO fields on §2.4's dead-state list are KEPT, both because a live
  // producer/consumer pair outlives the builder:
  //
  //   exploreFocusPlatform — the post-detail "View trends" deep link's one-shot
  //     seed. app.js's navigate branch writes it from `data-platform` and
  //     router/index.js's loadRouteData consumes it after load; that link still
  //     renders, so this is live wiring, not builder residue.
  //   exploreHiddenPlatforms — part of the saved INVESTIGATION record shape
  //     (047): handlers.js's buildInvestigationPayload writes it and
  //     answer.js's investigationSeed reads it back. Seeded here now because
  //     the deleted ensureExploreState used to seed it lazily.
  stateInit: {
    exploreFocusPlatform: null,
    exploreHiddenPlatforms: [],
    // S9 · U2 — `exploreSeg` starts on INVESTIGATIONS
    // (S9-EXPLORE-REDESIGN.md §2.1, the ONE declared IA supersession this
    // redesign makes): the owner directive defines Explore's usage as
    // question-driven analysis, so the first paint is a question already
    // answered, not a reference dashboard. This SUPERSEDES the artifact's own
    // boot (`setSeg('audience')`, EXPLORE-REFINED.html:1886) and the
    // incumbent Audience default this file used to seed — Audience remains
    // fully live, one click away, unchanged in reachability. `exploreScope`
    // starts null so the scope row renders its typed-absent form until the
    // real read lands; `exploreSongs` starts empty and is filled by
    // handlers.js's load() from the workspace's own release catalog
    // (`loadExploreSongsVM`) — every entry disabled, since §4 D-07 has no
    // per-song geography collector.
    exploreSeg: 'investigations',
    exploreFamily: 'growth',
    exploreParams: null,
    exploreMenuOpen: false,
    exploreChipParam: null,
    exploreScope: null,
    exploreSongs: [],
    exploreReleases: [],
    exploreDotPin: null,
    exploreEvSel: 0,
    exploreAudPersona: 'all',
    exploreAudGeoPlat: null,
    exploreAudGeoMode: 'latest',
    exploreAudTab: 'growth',
    audienceSection: null,
    // Saved investigations (migration 047). Starts null — handlers.js's
    // ensureSavedInvState seeds the real three-state slice on first touch.
    exploreSavedInv: null,
    // U17 — Ask opens on its landing. `family` matches `exploreFamily`'s boot
    // default so a boot-time deep link to another family is recognised as a
    // question already asked (handlers.js syncAskWithFamily) and opens its answer.
    exploreAsk: {
      view: 'home', family: 'growth', text: '', interp: null, focus: null,
      sel: { kind: null, ids: [], labels: {} }, redirectedFrom: null,
    },
    // S9 · U5 — the Compare segment. `exploreCmp` is the UI slice (mode,
    // subjects, chips, picker); `exploreCompare` is the loaded payload.
    // Both start null and are seeded by handlers.js's ensureChassisState /
    // ensureComparePayload on first touch, so a stored slice from an older
    // shape self-repairs rather than throwing.
    exploreCmp: null,
    exploreCompare: null,
    // S9 · U10 — the Report segment. `exploreRpt` starts null and is seeded by
    // report/derive.js's `ensureReportState` on first touch, which is what puts
    // the segment on the "Monthly artist report" preset already composed
    // (§2.5b: presets LEAD). `exploreReport` is the payload and is filled by
    // `ensureReportPayload`. Both self-repair from an older persisted shape
    // rather than throwing.
    exploreRpt: null,
    exploreReport: null,
    // optimize-16 fix D — the artist every slice above was built for
    // (handlers.js resetExploreForArtist). State only; the view never reads it.
    exploreLoadedFor: null,
  },
  // Seam E3 — ctx keys read by view.js beyond GLOBAL_CTX_KEYS (activeArtistId/
  // artistName/routeLoading are already global and not re-declared here).
  //
  // S9 · U1: the builder's twelve keys are gone from this list with the render
  // seeds that fed them (exploreConfig, exploreMode, exploreHiddenPlatforms,
  // explorePickerOpen, explorePickerMetric, exploreSaveOpen, exploreSaveDraft,
  // exploreSavedViews, explorePinnedIds, exploreShelf, exploreRankedMetric,
  // exploreOverlayForced, compare). exploreHiddenPlatforms is NOT re-declared
  // here even though it survives in state: it is read by handlers, never by
  // the view, and the screen-ctx-contract test's Proxy is about what the VIEW
  // may read.
  ctxKeys: [
    // U-50 — the ported chassis.
    'exploreSeg', 'exploreFamily', 'exploreParams', 'exploreMenuOpen',
    'exploreChipParam', 'exploreScope', 'exploreSongs', 'exploreReleases', 'exploreDotPin',
    'exploreEvSel', 'exploreAudPersona', 'exploreAudGeoPlat', 'exploreAudGeoMode',
    'exploreAudTab', 'audienceSection',
    // Saved investigations (migration 047).
    'exploreSavedInv',
    // U17 — Ask.
    'exploreAsk',
    // S9 · U5 — the Compare segment (§2.6). `contentFilters` is declared here
    // because Compare's picker READS the shared filter store; it never writes
    // it (the filter bar on Content is its only writer).
    'exploreCmp', 'exploreCompare', 'contentFilters',
    // S9 · U10 — the Report segment (§2.5/§2.5b).
    'exploreRpt', 'exploreReport',
  ],
});

export { renderExploreView, renderExploreOverlays, load };
// U-50 — the body registry U-51 / U-52 / U-53 attach through. Re-exported here
// so a family module imports the SCREEN, not a view file, and so U-90's
// integration import lines have one place to land.
export {
  registerFamilyBody, registerEvidenceBody, registerSegmentBody, registeredBodies,
} from './view.js';
