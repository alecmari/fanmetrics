// screens/music/handlers.js — Music screen delegated actions + route loader.
//
// S5-M0 (D1/D3, docs/v5-redesign/S5-MUSIC-DECISIONS.md); S5-M4 THE SWAP:
// Discography, Release detail and Playlisting are RETIRED as their own
// top-level routes — Music is now their ONLY home. Their reusable code
// RELOCATED verbatim under screens/music/{catalog,release,pitching}/**
// (adapter/handlers/view — no index.js of its own in any of the three
// subdirectories; Music's own index.js is the ONE registerScreen() entry
// point for all of it now, mirroring the Data screen's own section-pill
// pattern (screens/data/{index,handlers,view}.js) exactly):
//   - screens/music/{catalog,release,pitching}/{view,handlers,adapter}.js are
//     NOT modified beyond the relocation's mechanical import-path fixups
//     (read-only reuse of their exported render/load/action functions only).
//   - Every data-action string emitted by the three sections' reused markup
//     is UNCHANGED from their pre-swap standalone-route behavior — this
//     screen's own index.js is now the ONLY registerActions() call site for
//     all three sections' action maps (see that file's header comment for the
//     now-historical disjointness pre-check, still valid post-relocation:
//     the three merged maps + this screen's own have zero key collisions).
//     This screen registers NO action re-exports of the merged sections' own
//     keys — only its OWN actions: the pill switch + lazy pitching-load
//     trigger (S5-M0), plus S5-M1's 'catalog-view-mode-set' (cards|compact
//     toggle — S7-A3 retired the sibling 'catalog-audience-toggle' along with
//     the Audience card it opened/closed),
//     plus S5-M3's 'pitch-roi-curators-toggle'
//     (the ROI ledger's 10→25 curator-scorecard expander) — the reused
//     catalog/release/pitching actions keep dispatching exactly as they did
//     on their former standalone routes, now scoped to Music's pill sections.
//   - router/index.js's loadRouteData() preamble no longer nulls
//     state.discography / state.releaseDetailPage / state.playlisting /
//     state.discographyAudience / state.releaseDetail / state.pitchCallouts
//     on a 'discography'/'release-detail'/'playlisting' route check (those
//     route names no longer exist) — it nulls them on `state.route !==
//     'music'` instead. This screen's own load() independently repopulates
//     them, calling the SAME adapters the relocated handlers.js modules call.
//
// D3 — lazy pitching load: Catalog (+ Release detail, when a release is
// open) load on every 'music' route visit; Pitching's own data
// (loadPlaylistingVM + window.api.v2.pitchRoi.load) loads ONLY on the first
// switch to the Pitching pill per visit (stale-guarded against a mid-flight
// artist switch — DEEP-015 posture), not on every load()/artist switch.
// state.pitchRoi / state.playlisting / state.pitchCallouts are nulled on
// music route-leave (in router/index.js's preamble, now keyed off `state.route
// !== 'music'` post-swap — playlisting/pitchCallouts/pitchRoi are all Music's
// own now, no longer split across a since-retired 'playlisting' route check);
// this screen's own load() ALSO nulls pitchRoi at the top of every visit,
// mirroring the section-gated re-fetch-on-load-if-active-pill posture
// screens/data/handlers.js uses.
import { primeJournalMarkers, peekJournalMarkers, primeCalendarMarkers, peekCalendarMarkers } from '../../components/chart-marker-sources.js';
import { setChartWindow, clearChartWindow, scopeDays, scopeToday } from '../../core/scope-state.js';
import { releaseChartSpan } from './release/page-model.js';
import { loadDiscographyVM } from './catalog/adapter.js';
import { loadReleaseDetailVM } from './release/adapter.js';
import { loadPlaylistingVM } from './pitching/adapter.js';
// F-07: Pitching's sortable-header keyboard contract. Installed from load()
// below — see the note there for why the section's own loader is the wrong
// hook and why pitching/handlers.js's orphaned route `load()` never ran.
import { initPitchingKeyboard } from './pitching/handlers.js';
// S5-M3 (ledger A2 + curator CRM board A6): pitch-roi.js shapes the RAW
// window.api.v2.pitchRoi.load() response (already fetched by
// _loadPitchingSection below) into the display-ready VM pitch-roi-view.js
// renders — no new IPC call, this is a pure formatting pass.
import { formatPitchRoiVM } from './pitch-roi.js';
// W-INT-4 (INTERACTION-SPEC.md §2 VERB 3 COMPARE): the pin/unpin state
// machine (core/compare-set.js) + the Music-owned ref normalizer
// (adapters/compare-ref.js's fromRelease) for the Catalog card's pin button.
import { canPin, addPin, removePin } from '../../core/compare-set.js';
import { fromRelease } from '../../adapters/compare-ref.js';

// ── PORT UNIT U-40: the catalog rail ───────────────────────────────────────
// The rail's VM (adapters/music-adapter.js) is a pure transform over the
// discography VM this loader ALREADY fetches, plus one window.api.v2.sync.load
// read for real per-platform capture dates. Its three delegated actions below
// are the whole of the rail's interactivity — the artifact wired 19
// addEventListener calls on class selectors; this port wires zero.
// Row selection deliberately reuses the EXISTING 'open-release' action
// (screens/music/release/handlers.js) rather than adding a fourth: every other
// release row in the product already dispatches it, and a second drill-in
// path would be a second thing to keep in step.
import { loadMusicRailVM } from '../../adapters/music-adapter.js';
// U-42: the pitching mode's page size, shared with the adapter that paginates
// (one constant, two readers — the pager step below must land on the same page
// boundaries the VM slices on).
// F-34: `buildMusicPitchVM`/`pickPitchRelease` are imported here as well as in
// index.js because the pager handler needs the page COUNT, and the only place
// that count is ever computed is the adapter. See _pitchPages() below for the
// defect this closes.
import { PITCH_PAGE, buildMusicPitchVM, pickPitchRelease } from '../../adapters/music-pitch-adapter.js';
// U-10's ⓘ engine. `initPopover()` is IDEMPOTENT by its own contract ("safe to
// call from every screen's boot") — it mounts `#pop` on document.body once and
// binds its delegated listeners once. Nothing in app.js boots it, and the
// per-screen boot rule (preamble, cross-screen installers) makes that THIS
// screen's job for the ⓘ THIS screen emits: without the call, routing straight
// to Music left all three rail ⓘ inert — including the one that carries the
// orientation-total caveat the C-3/CQ-2 disposition requires (RE-VERIFY
// FINDING 1). Called from load() rather than at import time because the module
// graph is imported before the document is ready.
import { initPopover } from '../../components/popover.js';
// A192: this screen's own tablist key handling (see xtabs-keys.js's header for
// why the installer is Music-scoped rather than a shared `.xtabs` listener).
import { initMusicXtabsKeys } from './xtabs-keys.js';
// 2026-09-27 optimize-16 w2c: the release page's window read is primed by the loader.
import { primeReleaseWindow } from './release/page.js';

import { showToast } from '../../core/toast.js';
// U11 (2026-09-24 optimize-16): Music › Playlists.
import { loadPlaylistSnapshots, peekPlaylistSnapshots, markPlaylistsSettled, loadPlaylistsSongDetail } from '../../adapters/playlists-adapter.js';
const SECTIONS = new Set(['catalog', 'pitching', 'release', 'playlists']);
const CATALOG_VIEW_MODES = new Set(['cards', 'compact']);

function rerenderView(ctx) {
  if (typeof ctx._render === 'function') return ctx._render();
  if (typeof ctx._rerenderWithLoad === 'function') return ctx._rerenderWithLoad();
  return undefined;
}

/**
 * primeReleaseJournalMarkers(state, artistId, releaseId) → Promise<boolean>.
 *
 * Fix-loop A (2026-09-24 optimize-16): charts only PEEK the journal cache at
 * render time, so a fire-and-forget prime left notes invisible until some
 * unrelated later re-render. Once the prime resolves with at least one marker
 * the chart has not already drawn, repaint ONCE with the plain render (never
 * the loader, so this cannot loop) — and only if the reader is still on this
 * artist's same release in Music. Resolves true when it repainted.
 */
export function primeReleaseJournalMarkers(state, artistId, releaseId) {
  const before = peekJournalMarkers(artistId);
  const sig = (list) => (Array.isArray(list) ? JSON.stringify(list) : null);
  return primeJournalMarkers(artistId, null, null).then((markers) => {
    if (!Array.isArray(markers) || !markers.length) return false;
    if (sig(markers) === sig(before)) return false; // already drawn from the cache
    if (state.route !== 'music' || state.activeArtistId !== artistId
      || state.currentReleaseId !== releaseId || !state.releaseDetailPage) return false;
    if (typeof state._render !== 'function') return false;
    state._render();
    return true;
  }).catch(() => false);
}

/**
 * primeReleaseCalendarMarkers(state, artistId, from, to) → Promise<boolean>.
 *
 * 1.9 Plan D Releases Task 9: calendar events (shows, press) as diamonds on
 * the release gain chart. Primed ONCE per screen for the widest window the
 * chart can show (an already primed window is not read again); the render
 * only peeks. When the read brings events, repaint once with the plain render
 * (never the loader, so this cannot loop), and only if the reader is still on
 * this artist's same release. Resolves true when it repainted.
 */
export function primeReleaseCalendarMarkers(state, artistId, from, to) {
  if (!state || !artistId || !from || !to) return Promise.resolve(false);
  if (peekCalendarMarkers(artistId, from, to) !== null) return Promise.resolve(false);
  const releaseId = state.currentReleaseId;
  return primeCalendarMarkers(artistId, from, to).then(() => {
    const got = peekCalendarMarkers(artistId, from, to);
    if (!Array.isArray(got) || !got.length) return false;
    if (state.route !== 'music' || state.activeArtistId !== artistId
      || state.currentReleaseId !== releaseId || !state.releaseDetailPage) return false;
    if (typeof state._render !== 'function') return false;
    state._render();
    return true;
  }).catch(() => false);
}

// The last release whose chart window was decided this session (Task 9).
let _seededRelease = null;
/** Test seam: forget the last seeded release. */
export function __resetReleaseChartSeedForTest() { _seededRelease = null; }

/**
 * seedReleaseChartWindow(state, releaseId, releaseDay, today) — Task 9
 * (design review M6, ruling 8): a release opens on its whole life. When a
 * release is opened (its id differs from the last one seeded this session),
 * the chart keeps its own window, release day to today, unless the scope
 * already covers the release's life (no scope, All, or a scope starting on
 * or before the release day): then the chart follows the scope and any older
 * seed is cleared. A re-render of the same release decides nothing again, so
 * the window chip's "Use …" (chart-window-reset) holds until another release
 * opens. Nothing is stored beyond the session's chartWindows.
 */
export function seedReleaseChartWindow(state, releaseId, releaseDay, today) {
  if (!state || releaseId == null) return;
  const id = String(releaseId);
  if (_seededRelease === id) return;
  _seededRelease = id;
  const days = scopeDays(state.globalScope || null);
  const covered = !days || days.from == null || !releaseDay || days.from <= releaseDay;
  if (covered || !today || releaseDay > today) {
    clearChartWindow(state, 'release-momentum');
    return;
  }
  setChartWindow(state, 'release-momentum', { from: releaseDay, to: today });
}

// Fetch Pitching's own data (playlisting VM + pitch callouts + pitch-ROI
// ledger) for the given artist. Mirrors playlisting/handlers.js's own load()
// exactly (same Promise.all shape) plus the pitch-ROI ledger read (D3).
async function _loadPitchingSection(state) {
  const loadArtist = state.activeArtistId;
  const [vm, calloutsResult, pitchRoiResult] = await Promise.all([
    loadPlaylistingVM(loadArtist, { workspaceArtists: state.workspace && state.workspace.artists }),
    (window.api?.v2?.notifications?.loadCallouts
      ? window.api.v2.notifications.loadCallouts(loadArtist).catch(() => null)
      : Promise.resolve(null)
    ),
    (window.api?.v2?.pitchRoi?.load
      ? window.api.v2.pitchRoi.load(loadArtist).catch(() => null)
      : Promise.resolve(null)
    ),
  ]);
  // DEEP-015: a slower load for a PRIOR artist must not clobber a newer one.
  if (state.activeArtistId !== loadArtist) return;
  state.playlisting = vm;
  // A182: stamp the VM with the artist it was loaded for, so load() can tell a
  // FRESH pitching VM from a STALE one on the next visit. Without this stamp
  // the only invalidation signal was `!state.playlisting`, which a previous
  // artist's surviving VM defeats.
  state.playlistingArtistId = loadArtist;
  state.pitchCallouts = (calloutsResult && Array.isArray(calloutsResult.events))
    ? calloutsResult.events
    : [];
  // S5-M3: state.pitchRoi stores the SHAPED (formatPitchRoiVM) view-model, not
  // the raw read-model response — pitch-roi-view.js is a pure renderer with
  // no formatting of its own, matching every other screen's adapter/view split.
  state.pitchRoi = formatPitchRoiVM(pitchRoiResult);
}

// U11 (2026-09-24 optimize-16): Playlists reads the SAME pitch records as
// Pitching (state.playlisting) plus the stored follower snapshots via
// window.api.v2.playlistFollowers.list — a local SELECT. It never calls
// playlistFollowers.refresh — that one fetches from the Spotify Web API.
function _playlistsReady(state) {
  const snap = peekPlaylistSnapshots(state.activeArtistId);
  return !!(snap && snap.settled && state.playlisting && state.playlistingArtistId === state.activeArtistId);
}

async function _loadPlaylistsSection(state) {
  const loadArtist = state.activeArtistId;
  if (!loadArtist) return;
  const needPitches = !state.playlisting || state.playlistingArtistId !== loadArtist;
  await Promise.all([
    needPitches ? _loadPitchingSection(state).catch(() => {}) : Promise.resolve(),
    loadPlaylistSnapshots(loadArtist).catch(() => null),
  ]);
  if (state.activeArtistId !== loadArtist) return;
  // 2026-09-27 optimize-16 W2 integration (u25 G): "Chosen by the platforms"
  // loads by itself — the chosen song's stored release sources and approval
  // events, local SELECTs only. It never throws.
  await loadPlaylistsSongDetail(loadArtist, state.playlisting).catch(() => null);
  if (state.activeArtistId !== loadArtist) return;
  markPlaylistsSettled(loadArtist);
}

// Three/four-pill section switch (Catalog · Pitching · conditional Release) —
// shared by the retained in-body-click action ('music-section-set', below,
// still dispatched directly by release/view.js's own
// back-links and "View pitching →" cross-links) and the TASK 3-SHELL
// subbar-hosted 'subbar-select' route action (routeActions, further down):
// the pill RAIL itself moved out of the page body into the topbar subbar
// this unit, but the section-switch behavior — including the lazy Pitching
// first-load — is unchanged. Mirrors timeline/handlers.js's
// `_applyViewChange` / 'subbar-select' precedent exactly (same two-caller
// shared-helper shape, same reason: two entry points must never drift).
function _setMusicSection(ctx, section) {
  if (!section || !SECTIONS.has(section)) return;
  // The conditional Release pill only ever appears when a release is open;
  // guard defensively anyway in case a stale click reaches this handler
  // after the release closed.
  if (section === 'release' && !ctx.currentReleaseId) return;
  ctx.musicSection = section;
  // ── OSB1-FIX2: THE IN-VISIT SWITCH MUST NOT LEAK INTO THE NEXT ENTRY ──────
  // `state.musicSectionLast` is the section THIS SCREEN last settled on. load()
  // compares it against `state.musicSection` to tell an outside SEED (a
  // 'playlisting'→music rehome deep link, the notification bell's
  // `data-section="pitching"`, a history restore — all written between visits)
  // from a stale leftover (musicSection is one of the fields
  // applyRouteAndClearState deliberately does not clear, so it survives a route
  // leave). Only a seed is honoured on entry.
  //
  // Until this fix the snapshot was taken ONLY in load()'s finally, so an
  // in-visit switch moved `musicSection` while `musicSectionLast` stayed on the
  // section the loader had settled on — and the stale value masqueraded as a
  // seed on the very next entry. Reproduced at both viewports: enter Music
  // (lands Release, snapshot 'release') → click the in-body Pitching xtab
  // (section 'pitching', snapshot still 'release') → route away → re-enter, and
  // the entry read `'pitching' !== 'release'` as an explicit ask and opened the
  // Pitch Desk. The entry AFTER that one landed correctly, because the loader's
  // own finally had by then re-snapshotted 'pitching' — the alternating
  // symptom the verifier measured.
  //
  // The fix is to snapshot on EVERY in-visit change, right where the change
  // happens. All three doors into a section switch (the release dossier's/war
  // room's "← Back to catalog" links via 'music-section-set', the in-body
  // Streaming|Pitching xtabs via 'music-subnav-select', and the retired
  // subbar's 'subbar-select') funnel through this helper, so no in-visit switch
  // can bypass the snapshot. What remains distinguishable is exactly what
  // should be: a value written by something OTHER than this screen.
  //
  // KNOWN LIMIT (documented, not silently absorbed): the signal is a value
  // diff, so a seed that asks for the SAME section the visit last switched to
  // in-visit (leave Music while on Pitching, then use a pitching deep link) is
  // indistinguishable from the leak and is not honoured — the entry opens the
  // release surface instead. Closing that last gap needs the seed to be marked
  // where it is WRITTEN (app.js's route/afterClear hooks + state/index.js's
  // rehome), which is outside this unit's lane; raised as an owner question.
  ctx.musicSectionLast = section;
  // Remember which release the visit was last looking at, so the NEXT entry
  // reopens it rather than falling back to top-momentum. (The loader records
  // the same fact for a release opened by a rail click / 'open-release' drill,
  // which reaches load() via the rerender pump rather than this helper.)
  if (section === 'release' && ctx.currentReleaseId) ctx.musicLastReleaseId = ctx.currentReleaseId;
  if (section === 'playlists' && ctx.activeArtistId && !_playlistsReady(ctx)) {
    rerenderView(ctx); // paint the tab switch + skeleton immediately
    Promise.resolve().then(async () => {
      await _loadPlaylistsSection(ctx).catch(() => {});
      rerenderView(ctx);
    });
    return;
  }
  if (section === 'pitching' && !ctx.playlisting && ctx.activeArtistId) {
    rerenderView(ctx); // paint the pill switch + skeleton immediately
    Promise.resolve().then(async () => {
      await _loadPitchingSection(ctx).catch(() => {});
      rerenderView(ctx);
    });
    return;
  }
  rerenderView(ctx);
}

export const actions = {
  // Three/four-pill section switch. Kept registered (and fully working)
  // even though the pill RAIL itself moved to the topbar subbar this unit —
  // release/view.js's "Back to catalog"/back-link buttons dispatch this
  // directly (data-value, not data-segment), independent of the subbar. See
  // _setMusicSection above for the shared logic.
  'music-section-set': (target, ctx) => {
    const section = target && target.getAttribute ? target.getAttribute('data-value') : null;
    _setMusicSection(ctx, section);
  },

  // ── U-40: the contract's `.xtabs` subnav (MUSIC-CATALOG-REFINED.html:275-281) ──
  // Streaming | Pitching, in the page body, above the three-pane chassis —
  // the artifact's own mode switch. It shares _setMusicSection with
  // 'music-section-set' and 'subbar-select' so the three entry points cannot
  // drift (same helper, same lazy-Pitching first-load).
  //
  // WHY ITS OWN KEY rather than reusing 'music-section-set' directly:
  // tests/music-screen.test.js pins that the RETIRED three-pill rail
  // ('music-section-set' markup) never returns to the page body — a
  // TASK 3-SHELL decision that predates this port and lives in a tree this
  // unit cannot write. Reusing the key would break that pin; a distinct key
  // lands the contract's subnav without touching it. The overlap between the
  // topbar subbar and the artifact's in-body subnav is a real contract
  // question, logged as SD-U40-3 / CQ-U40-1 for the morning rather than
  // resolved here (L1: port as drawn, log the question).
  'music-subnav-select': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const section = target && target.getAttribute ? target.getAttribute('data-value') : null;
    _setMusicSection(ctx, section);
  },



  // S5-M1 (D4): Catalog form toggle — 'cards' (ranked momentum cards, the
  // default) vs 'compact' (the existing discography table, verbatim). Both
  // modes read the SAME state.discography VM + discographySort; this is a
  // render-only switch, no reload.
  'catalog-view-mode-set': (target, ctx) => {
    const mode = target && target.getAttribute ? target.getAttribute('data-value') : null;
    if (!mode || !CATALOG_VIEW_MODES.has(mode)) return;
    if (ctx.catalogViewMode === mode) return;
    ctx.catalogViewMode = mode;
    rerenderView(ctx);
  },

  // S7-A3: 'catalog-audience-toggle' (the "Audience — moving to the Audience
  // surface" card's expand/collapse) is retired along with the card itself —
  // see catalog/view.js's retirement note for the full rationale.

  // ── S5-M3 (ledger A2 + curator CRM board A6): curator scorecards expander ──
  // Toggles the ROI ledger's curator-card display cap between 10 (default)
  // and 25 (the read model's own MAX_CURATORS cap — pitch-roi-view.js never
  // re-slices past what pitch-roi-read-model.js already returned). Render-only,
  // no reload — the full (<=25) curator list is already on ctx.pitchRoi.
  'pitch-roi-curators-toggle': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    ctx.pitchRoiCuratorsExpanded = !ctx.pitchRoiCuratorsExpanded;
    rerenderView(ctx);
  },




  // ── F-04: the release-detail read error's ONE action ──────────────────────
  // The typed section error this repaints is only ever rendered when the
  // release-detail read REJECTED (see _readReleaseDetail below), so — exactly
  // like Audience's own 'audience-retry' (screens/audience/handlers.js) — a
  // plain re-render from current state would just redraw the same error. This
  // one genuinely re-runs the read.
  //
  // `musicReleaseRetry` is a ONE-SHOT flag consumed by the loader's FR-P6
  // preamble, not a second entry heuristic: after a failed read the screen is
  // holding a catalog VM, so `isFreshEntry` is false and the entry decision
  // (the thing that re-reads the wanted release) would not run again on its
  // own. The flag says "re-decide once, because the user asked" and is cleared
  // in the same pass it is read, so it can never leak into a later visit.
  'music-release-retry': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    ctx.musicReleaseRetry = true;
    if (typeof ctx._rerenderWithLoad === 'function') ctx._rerenderWithLoad();
  },

  // ── Live-QA bug 8: the CATALOG read error's one action ────────────────────
  // No one-shot flag is needed here (unlike 'music-release-retry' above): the
  // loader reads the catalog on EVERY pass unconditionally, so a plain reload
  // genuinely re-runs the refused read rather than redrawing the same error.
  'music-catalog-retry': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    if (typeof ctx._rerenderWithLoad === 'function') ctx._rerenderWithLoad();
  },

  // ── U-41: the release-detail panels' four controls ────────────────────────
  // All four are RENDER-ONLY. screens/music/release-detail.js does its own
  // windowing over the FULL, already-loaded capture matrix (vm.sparkChart), so
  // none of these needs a reload — which is also what makes acceptance (c)
  // structurally true rather than merely observed: the chart range and the
  // by-service range are two different keys read by two different builders and
  // neither ever writes the other.
  //
  // The four flags live INSIDE ctx.releaseDetail — the per-screen UI container
  // release/handlers.js already seeds and screens/music/index.js already
  // declares in ctxKeys — rather than as four new top-level ctx keys. Same
  // reason the release-detail UI flags live there: one UI-state object per
  // screen, and no new-state-key-into-render gotcha.
  'music-release-metric-set': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    _setReleasePortUi(ctx, 'portChartMetric', target && target.dataset ? target.dataset.value : null);
  },
  // The two ranges arrive as a native `change` on the dropdown engine's hidden
  // backing <select> (FR-5: that control is compliant and is the event source),
  // so the value is read off target.value — the same read
  // 'discography-set-sort' does — not off a dataset attribute.
  'music-release-range-set': (target, ctx, eventType) => {
    if (eventType !== 'change') return;
    _setReleasePortUi(ctx, 'portChartRange', target ? target.value : null);
  },
  'music-release-svc-view-set': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    _setReleasePortUi(ctx, 'portSvcView', target && target.dataset ? target.dataset.value : null);
  },
  'music-release-svc-range-set': (target, ctx, eventType) => {
    if (eventType !== 'change') return;
    _setReleasePortUi(ctx, 'portSvcRange', target ? target.value : null);
  },


  // ── U2.4 (owner gate G4): the release⇄catalog PITCHING SCOPE switch ───────
  // RENDER-ONLY. Both halves are already in hand — _loadPitchingSection above
  // loads the playlisting VM once and the release-scoped VM is derived from it
  // by screens/music/index.js's render lambda — so flipping the scope fires no
  // fetch and touches no data. It is deliberately NOT routed through
  // _setMusicSection: the section (Streaming | Pitching) and the scope (this
  // release | whole catalog) are orthogonal axes, and folding one into the
  // other is what made SD-U42-1's stack impossible to unwind cleanly.
  'music-pitch-scope': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const scope = target && target.getAttribute ? target.getAttribute('data-value') : null;
    if (scope !== 'release' && scope !== 'catalog') return;
    if (ctx.musicPitchScope === scope) return;
    ctx.musicPitchScope = scope;
    rerenderView(ctx);
  },

  // U2.4: the malformed-pitch-record typed state's ONE action. The Pitch Desk
  // VM arrived in a shape the desk cannot lay out (no `filters`), so the only
  // honest next step is to read it again — the same one-shot re-read posture
  // 'music-release-retry' takes for the release detail.
  'music-pitch-reload': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    ctx.playlisting = null;
    ctx.playlistingArtistId = null;
    if (typeof ctx._rerenderWithLoad === 'function') ctx._rerenderWithLoad();
    else rerenderView(ctx);
  },

  'music-pitch-page': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const step = Number(target && target.dataset ? target.dataset.pg : NaN);
    if (!Number.isFinite(step) || step === 0) return;
    const ui = _pitchUi(ctx);
    const pages = _pitchPages(ctx, ui);
    const page = Math.max(0, Math.min(pages - 1, (Number(ui.page) || 0) + step));
    if (page === ui.page) return;
    // The artifact moves the selection to the top of the new page (:577) so the
    // third pane always describes a row that is actually on screen.
    _setPitchUi(ctx, { page, sel: page * PITCH_PAGE });
  },
};

// U-42: the pitching mode's render-only UI container. Seeded lazily so a
// pristine state object never has to know about it.
function _pitchUi(ctx) {
  const ui = (ctx.musicPitchUi && typeof ctx.musicPitchUi === 'object') ? ctx.musicPitchUi : null;
  return ui || { lane: 'all', page: 0, sel: 0 };
}

// ── F-34: the pager's page COUNT, read from the same builder that draws it ──
// The defect this replaces: `music-pitch-page` read `ctx.musicPitch.pages`,
// but the `ctx` a delegated handler receives IS the shared state object
// (app.js's dispatch passes `state` as ctx), and `musicPitch` is only ever
// assigned on the RENDER ctx (screens/music/index.js's render lambda) — there
// is no writer of `state.musicPitch` anywhere in the tree. So `pages` always
// fell back to 1, `Math.min(pages - 1, …)` always computed 0, the
// `if (page === ui.page) return;` guard always matched, and NEXT was a no-op
// on every page: the pager advertised "1 / 5" while rows 11+ stayed
// unreachable. The catalog Pitch Desk's own pager never had this bug because
// it reads `ctx.playlistingPage` — a real state field
// (screens/music/pitching/handlers.js's 'playlisting-page-nav').
//
// The count is RECOMPUTED here rather than mirrored onto state, and rebuilt
// through `buildMusicPitchVM` rather than re-derived by hand, because the page
// count depends on the ACTIVE LANE's filtered row count — the adapter is the
// one place that join (release scoping + lane filter + PITCH_PAGE) is
// expressed, and a second hand-rolled copy of it in this file would be free to
// drift out of agreement with the pager it is supposed to bound. The rebuild
// is pure and takes no round trip: it reshapes rows this screen already holds.
// A VM that cannot be built (no rows yet, no catalog to scope to) means there
// is exactly one page.
function _pitchPages(ctx, ui) {
  const vm = buildMusicPitchVM(ctx.playlisting, pickPitchRelease(ctx), ui);
  const pages = vm && Number.isFinite(vm.pages) ? vm.pages : 1;
  return Math.max(1, pages);
}

function _setPitchUi(ctx, patch) {
  ctx.musicPitchUi = { ..._pitchUi(ctx), ...patch };
  rerenderView(ctx);
}

// U-41: write one of the four port-panel UI flags and repaint. A missing value
// is a no-op (never a silent reset to a default the user did not choose).
function _setReleasePortUi(ctx, key, value) {
  if (!value) return;
  const ui = (ctx.releaseDetail && typeof ctx.releaseDetail === 'object') ? ctx.releaseDetail : {};
  ctx.releaseDetail = { ...ui, [key]: String(value) };
  rerenderView(ctx);
}

// W-INTERACT-FIX-2 (send-back Bug 2): 'compare-pin' moved OUT of the flat
// `actions` map above into a route-scoped map registered via
// registerRouteActions('music', routeActions) instead of the plain
// registerActions(actions). Root cause: Explore's and Timeline's screens
// ALSO register their own 'compare-pin' handler (screens/explore/handlers.js,
// screens/timeline/handlers.js) with a DIFFERENT dataset contract (Explore
// reads target.dataset.seriesRef; Timeline reads laneId/eventRef; Music
// reads releaseId) — core/events.js's registerActions() is a flat Map keyed
// only by action name, so whichever screen's index.js happened to import
// LAST at boot (screens/index.js's static import order — music/index.js is
// last) silently overwrote the other two globally. A click on Explore's or
// Timeline's own pin button was then dispatched through THIS Music handler
// instead, which reads a dataset key those buttons never set
// (target.dataset.releaseId is undefined) and no-ops at the very first
// guard — the bug looked like "COMPARE rejection has no user feedback" in
// live QA, but the real defect was Explore's/Timeline's handlers never
// running at all, so their canPin()-rejection ctx.notice branch was
// unreachable. See core/events.js's own header comment for the mechanism
// (getRegisteredAction now checks a (route, action) pair before falling
// back to the flat global map) and screens/music/index.js's registration
// call site for the other half of this fix. The handler body itself is
// UNCHANGED — zero logic delta, this is a registration-mechanism fix only.
export const routeActions = {
  // W-INT-4 (INTERACTION-SPEC.md §2 VERB 3 COMPARE): pin/unpin a Catalog
  // release from its own card's [data-pin] button (catalog-cards.js's
  // _pinButton). Toggling: a click on an ALREADY-pinned release's button
  // unpins it (the button's own aria-pressed already reflects this, so the
  // toggle reads correctly to a screen reader). canPin() is the SAME-BASE
  // honesty gate (releases are always 'streaming' — see
  // adapters/compare-ref.js — so two releases never conflict with each
  // other, but a release CAN be rejected if the tray already holds a
  // 'social'-base pin from Explore/Timeline); a rejection surfaces via the
  // single-shot state.notice, never a silent no-op the user can't explain.
  'compare-pin': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const releaseId = target && target.dataset && target.dataset.releaseId;
    if (!releaseId) return;
    const releases = (ctx.discography && Array.isArray(ctx.discography.releases)) ? ctx.discography.releases : [];
    const release = releases.find((r) => r && String(r.id) === String(releaseId));
    if (!release) return;
    const entityRef = `release:${releaseId}`;
    const alreadyPinned = (ctx.comparePins || []).some((p) => p.kind === 'release' && p.entityRef === entityRef);
    if (alreadyPinned) {
      ctx.comparePins = removePin(ctx.comparePins, 'release', entityRef);
      if (!ctx.comparePins.length) ctx.compareOpen = false;
      rerenderView(ctx);
      return;
    }
    const candidate = fromRelease(release);
    if (!candidate) return;
    const check = canPin(ctx.comparePins || [], candidate);
    if (!check.ok) {
      showToast('error', check.reason);
      rerenderView(ctx);
      return;
    }
    ctx.comparePins = addPin(ctx.comparePins, candidate);
    rerenderView(ctx);
  },

  // TASK 3-SHELL (overnight-shell unit 3): the pill rail's new home —
  // layout/shell.js's renderSubbar (topbar Zone 2) emits
  // `data-action="subbar-select" data-segment="catalog"|"pitching"|"release"`
  // per core/screens.js's subbar(ctx) contract (screens/music/index.js).
  // Route-scoped for the SAME reason 'compare-pin' above is: 'subbar-select'
  // is a shared action name every subbar-adopting screen emits, and a flat
  // registerActions() Map would let whichever screen's index.js imports last
  // at boot silently shadow every other screen's handler (see
  // core/events.js's header comment / timeline/handlers.js's own
  // 'subbar-select' entry for the exact failure mode this avoids). Delegates
  // to the SAME _setMusicSection() the retained 'music-section-set' action
  // uses — behavior is byte-identical, only the dataset field read differs
  // (data-segment, not data-value).
  'subbar-select': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const segment = target && target.dataset && target.dataset.segment;
    _setMusicSection(ctx, segment);
  },
};

// ── OSB1-FIX: the rail's cover warming is app.js's job, not this file's ────
// This file used to carry `_warmRailCovers` — a declared, verbatim second copy
// of app.js's `ensureCovers` body, with its own 80ms debounced repaint timer.
// It existed because app.js's `_currentRouteCoverUrls()` gated Music's catalog
// cover branch on `state.musicSection === 'catalog'`, and the rail draws in
// EVERY section, so once the first paint became the Release section that branch
// never ran on entry and every rail row drew a "no art" placeholder over art
// that exists.
//
// COLLAPSED (this unit): the fix is the one line the duplication's own note
// named — un-gate that branch from `musicSection` in app.js, which is where the
// media cache's protocol, its 200-entry eviction and its repaint debounce all
// already live. One cache protocol owner, one debounce, one warm per URL. The
// second copy is deleted rather than kept in step: its independent
// `_railCoverRepaintTimer` was also a mid-load repaint source, firing
// `state._render()` while the route loader was still deciding which surface to
// open — the legacy-catalog frame OSB-1 finding (b) measured.

// The release-detail fetch options this loader passes, read off the SHARED
// ctx.releaseDetail UI-state object (range/platform toggles). One reader, two
// call sites (the already-open release, and OSB-1's default selection below),
// so the two can never drift apart on a range default.
function _releaseDetailOpts(state) {
  return {
    rangeDays: (state.releaseDetail && state.releaseDetail.rangeDays) || 0,
    historyRangeDays: (state.releaseDetail && state.releaseDetail.historyRangeDays) || 0,
    hiddenPlatforms: (state.releaseDetail && state.releaseDetail.hiddenPlatforms) || new Set(),
  };
}

// ── F-04: the ONE place a release-detail read outcome is discriminated ──────
// `loadReleaseDetailVM`'s own contract is UNCHANGED and stays the two-valued
// thing it already was: a resolved `null` means "this catalog holds no such
// release" (a genuine absence), a THROW means "the read itself failed" (a
// channel down, a rejected IPC call, a malformed payload). What was broken is
// that the entry decision collapsed both into `null` with `.catch(() => null)`
// — so a refused read was indistinguishable from a release that does not
// exist, and produced the same outcome: clear the id, land on Catalog. A user
// whose channel blipped was silently told their release was gone.
//
// The discrimination happens HERE, in the handler layer, rather than by
// changing the adapter to return a typed union: the adapter is shared with the
// (relocated) release section's own callers, and its null-means-absent
// contract is depended on elsewhere. This helper never rethrows — it returns a
// typed outcome so the loader can keep the Release surface mounted with a
// retryable error instead of a false absence.
//
// Both release-detail read sites in this loader go through it (the
// already-open release fetched in the first Promise.all, and the entry
// decision's default pick): the retry path re-enters via the first one, so a
// second, untyped copy there would have turned every retry of a still-down
// channel into an unhandled route-loader rejection.
async function _readReleaseDetail(artistId, releaseId, state) {
  try {
    const vm = await loadReleaseDetailVM(artistId, releaseId, _releaseDetailOpts(state));
    return { vm: vm || null, error: null };
  } catch (err) {
    return {
      vm: null,
      error: {
        releaseId: String(releaseId),
        kind: 'read-rejected',
        message: (err && err.message) ? String(err.message) : 'the read was refused',
      },
    };
  }
}

// ── LIVE-QA BUG 8 (Wave 2) — THE STALE DETAIL ─────────────────────────────
// The catalog leg used to sit UNGUARDED in this loader's `Promise.all`, so a
// rejected `discography:load` (fault-injected: the DB table missing) rejected
// the whole route load. Everything after the await was skipped — including the
// commit of the release-detail read that ran in the SAME Promise.all.
//
// The rail click, though, had already moved `state.currentReleaseId` (it
// dispatches 'open-release' → drillTo → the rerender pump → this loader). So
// the selection pointed at release B while `state.releaseDetailPage` still
// held release A's numbers, and the pane printed A's figures under B's
// selection. A failed read presented as fact, with nothing on screen saying so
// — the only trace was a console "Route load failed".
//
// The catalog read is now TYPED, exactly like _readReleaseDetail above: it
// resolves an outcome instead of throwing, so (a) the release leg's outcome is
// always committed and selection and detail can no longer disagree, and (b)
// the catalog's own failure gets a typed, retryable surface instead of being
// silently indistinguishable from "this artist has no releases" — which is
// what a bare `state.discography = null` would have claimed.
async function _readCatalog(artistId) {
  try {
    const vm = await loadDiscographyVM(artistId);
    return { vm: vm || null, error: null };
  } catch (err) {
    return {
      vm: null,
      error: {
        kind: 'read-rejected',
        message: (err && err.message) ? String(err.message) : 'the read was refused',
      },
    };
  }
}

// Route loader. Composes Music's own section-gated VM set:
//   - Catalog (state.discography) loads on EVERY visit (D3: "always").
//   - Release (state.releaseDetailPage) loads too, whenever a release is
//     currently open (state.currentReleaseId set) — regardless of which pill
//     is active, so switching to the conditional Release pill never needs a
//     second round trip.
//   - Pitching (state.playlisting/pitchCallouts/pitchRoi) loads ONLY when the
//     Pitching pill is already the active section on this visit (e.g. a
//     future deep link seeding musicSection='pitching' directly) — the
//     ordinary in-app path is the lazy first-switch trigger above.
// ARTIST-LEVEL for Catalog/Release (discography/release-detail are never
// persona-scoped); Pitching is also account-scoped, not persona-scoped
// (pitch submissions aren't persona data either) — this loader never threads
// a personaId anywhere, matching all three source screens' own postures.
//
// ── FR-P6 (OWNER RULING, 2026-08-18) — THE ENTRY CONTRACT ──────────────────
// "EVERY entry to Music opens the release surface — last-viewed release if
// state carries one, else top-momentum via defaultRailReleaseId — and the
// catalog page is reachable ONLY via the back link within the current visit.
// No legacy frame may paint while the default release resolves."
// SUPERSEDED 2026-09-25 (optimize-16 w2a1i, DESIGN-1.6 §1.5 "Catalog
// landing"): the default top-momentum pick is retired. An entry opens a
// release only when one was seeded (deep link) or viewed earlier this
// session; otherwise it lands on the Catalog report.
//
// `load` is a THIN WRAPPER around `_load` for exactly one reason: the
// entry-pending flag it raises must be lowered on EVERY exit path (the
// no-artist early return, a mid-flight artist-switch bail, and a rejection),
// or the screen would sit on its skeleton forever. A `finally` around the one
// body is the only shape that cannot be defeated by adding a return later.
export async function load(state) {
  // W3 LIVE-QA (F-07 send-back): bind Pitching's sortable-header keyboard
  // contract HERE, on the shipping route's own loader. It used to be called
  // only from screens/music/pitching/handlers.js's own `load()` — a leftover
  // route loader that S5-M4 orphaned when Pitching became a Music SECTION
  // (music/index.js imports { actions } from that file and nothing else), so
  // the listener was never installed in the running app and Enter/Space on a
  // focused sort `<th>` did nothing.
  //
  // Not `_loadPitchingSection`: that runs only when the VM is missing, so a
  // return visit with a cached VM would skip the binding. `load()` runs on
  // every Music entry. The installer is idempotent and scopes itself to
  // `#pd-page`, so binding it before the section is on screen is inert.
  initPitchingKeyboard();
  try {
    await _load(state);
  } finally {
    state.musicEntryPending = false;
    // Snapshot the section this loader is LEAVING the screen on. The next
    // load() compares it against state.musicSection to tell a section value
    // this screen itself settled on (a stale leftover — musicSection is one of
    // the fields applyRouteAndClearState deliberately does NOT clear, so it
    // survives a route leave) from one an outside seed wrote between visits (a
    // 'playlisting'→music rehome deep link, a history Back/Forward restore).
    // Only the latter is an explicit request for a section on entry.
    //
    // OSB1-FIX2: this is no longer the ONLY writer of the snapshot —
    // _setMusicSection stamps it on every in-visit switch too, so a section this
    // screen changed mid-visit can never be mistaken for a seed on the next
    // entry (see that helper's own note for the leak this closes). Both writers
    // record the same fact: "the section value this screen itself put there."
    state.musicSectionLast = state.musicSection;
  }
}

async function _load(state) {
  // Boot the ⓘ engine for this screen, BEFORE the no-artist early return: the
  // rail's footer/head ⓘ are emitted on the populated surface and the popover
  // node must exist by the time one is clicked. Idempotent, guarded, and never
  // allowed to take the route down with it — a missing popover is a degraded
  // detail, not a dead screen.
  try { initPopover(); } catch (_) { /* non-fatal: ⓘ stay closed */ }
  // A192: the Streaming|Pitching tablist's arrow-key focus movement. Same
  // idempotent per-screen boot posture as initPopover above (preamble's
  // cross-screen-installer rule); scoped to `#music-xtabs` so no other screen's
  // `.xtabs` behaviour changes from here.
  try { initMusicXtabsKeys(); } catch (_) { /* non-fatal: tabs stay clickable */ }

  // ── FR-P6 PREAMBLE: is this an ENTRY, and does it need a decision? ────────
  // Runs SYNCHRONOUSLY, before the first `await` in this function, because the
  // flag it raises is what stops any repaint that lands mid-load (a media-cache
  // resolve, an activity tick, a notifications refresh) from painting the
  // pre-port Discography body while the entry decision is still open. The
  // decision itself is made below, still inside this loader — never in the view
  // and never in stateInit, because the release id it needs does not exist
  // until the rail VM is built.
  //
  // ENTRY vs IN-PLACE RELOAD. router/index.js's loadRouteData preamble nulls
  // state.discography on `state.route !== 'music'`, so a null catalog VM at the
  // top of this loader IS the route-leave signal — the one fact available in
  // this lane (the router is not this unit's to write). Every in-place reload
  // (a sort change, a rail click, a filter, an artist-scoped refresh) still has
  // the previous pass's VM in hand here, so it is never mistaken for an entry
  // and never re-decides the surface out from under the user. That distinction
  // is also what keeps S5-FIX-2's stale-while-revalidate posture intact: an
  // in-place reload raises no pending flag and therefore tears no control out
  // of the DOM.
  // All THREE of these are nulled by that same preamble on route-leave
  // (`state.discography`, `state.releaseDetailPage`, `state.playlisting`), so
  // the conjunction is exactly as reliable a route-leave signal as any one of
  // them — and strictly safer: if the catalog channel is down for an artist,
  // state.discography stays null on every pass, and reading THAT alone would
  // make every in-place reload look like an entry and skeleton the Pitch Desk
  // out from under a filter edit. A visit that holds any Music VM at all is a
  // visit already underway.
  const isFreshEntry = !state.discography && !state.releaseDetailPage && !state.playlisting;
  // `musicVisitArtistId == null` means this screen has not run yet in this
  // session — a FIRST load, not a switch. Reading it as a switch would clear a
  // currentReleaseId the boot path legitimately seeded (a release deep link
  // restored at startup), so the null case is excluded explicitly rather than
  // relying on `!==` against an unset field. isFreshEntry is true in that case
  // anyway, so the entry still decides; only the CLEARING below is scoped to a
  // genuine change of artist.
  const artistChanged = state.musicVisitArtistId != null
    && state.musicVisitArtistId !== state.activeArtistId;
  state.musicVisitArtistId = state.activeArtistId;
  // An outside seed (rehome deep link / history restore) wrote a section
  // between visits — see the snapshot comment on load()'s finally block.
  //
  // L17 (musicSectionSeed): `state.musicSectionSeed` is the explicit, one-shot
  // "this is a deliberate ask" marker the two legal outside writers (app.js's
  // 'route' action afterClear hook; state/index.js's boot-time rehome — see
  // that module's own doc comment on the field for the full contract) stamp
  // in the SAME statement that sets `state.musicSection`. It is consumed here
  // — read, folded into the decision, then cleared — on EVERY pass, seeded or
  // not, so it can never survive past the one load() it was written for.
  // OR'd with the pre-existing value-diff heuristic rather than replacing it:
  // the diff still covers a caller this unit did not touch (router/index.js's
  // history Back/Forward restore), and covering it structurally rather than
  // dropping it keeps every existing frozen assertion in
  // tests/music-entry-fr-p6.test.js passing unchanged (none of them ever set
  // musicSectionSeed, so `!!undefined` there is always false and the OR
  // reduces to exactly the old computation for all of them). What the marker
  // adds is the one case the diff structurally cannot see: a seed asking for
  // the SAME section the visit last switched to in-visit — e.g. leave Music
  // on Pitching, then click the notification bell's Pitching deep link again
  // later — which used to read as `'pitching' !== 'pitching'` (false) and
  // silently lose the ask to FR-P6's default Release-surface entry decision.
  // That was OSB1-FIX2's documented known limit; this closes it.
  const explicitSeed = !!state.musicSectionSeed;
  const seededSection = explicitSeed || (state.musicSection !== state.musicSectionLast);
  state.musicSectionSeed = false;
  // FR-P6 governs where an entry LANDS by default. A deep link that explicitly
  // asks for the Pitching mode is not a default and is honoured as asked; a
  // 'catalog' value is never honoured on entry, whatever wrote it, because the
  // catalog page is exactly what the ruling makes back-link-only.
  //
  // Rail Q (2026-09-24 optimize-16): the sidebar made Catalog, Pitching and
  // Playlists first-class destinations, each with its own row, and a reload
  // restores the row the user was on (state/index.js restoreState). A seed
  // naming any of the three is therefore a deliberate ask and is honoured
  // exactly like Pitching always was — clicking "Playlists" or "Catalog" in
  // the sidebar used to land on Release. The default Release entry (no
  // explicit ask) is unchanged: Catalog and Playlists need the explicit
  // marker (a leftover 'catalog' value is still never an ask), Pitching keeps
  // its older value-diff route too. The variable keeps its historical name so
  // the guard below reads as before.
  const entryAsksPitching = isFreshEntry && (
    (seededSection && state.musicSection === 'pitching')
    || (explicitSeed && (state.musicSection === 'playlists' || state.musicSection === 'catalog')));
  // OSB1-FIX2: the `musicSectionChoice` state field used to be cleared here (the
  // retired name is written here in prose only — nothing reads it). It was DEAD
  // STATE — written by _setMusicSection and cleared here, read nowhere. The
  // behavior it claimed to carry ("the catalog page is reachable only via the
  // back link within the current visit") is produced entirely by the
  // unconditional entry decision below plus the entry/in-place-reload split
  // above: an entry re-decides, an in-place reload never does, so an in-visit
  // catalog switch sticks for the visit and dies at the route leave without any
  // flag mediating it. The field is deleted rather than left as decoration —
  // tests/music-entry-fr-p6.test.js now pins that BEHAVIOR directly.
  if (artistChanged) {
    // A release id belongs to ONE artist's catalog. Carrying either field
    // across a switch would open the new artist's Music screen on a release
    // that is not theirs (or on a detail fetch that can only fail).
    state.musicLastReleaseId = null;
    state.currentReleaseId = null;
  } else if (state.currentReleaseId) {
    // Records the last-viewed release for every door that opens one WITHOUT
    // going through _setMusicSection — the rail rows and catalog cards, which
    // dispatch 'open-release' → drillTo(bypassNavigate) → the rerender pump →
    // this loader, with currentReleaseId already seeded.
    state.musicLastReleaseId = state.currentReleaseId;
  }
  // F-04: the one-shot "the user pressed Retry on the release read" marker,
  // consumed here in the same statement it is read (same discipline as
  // musicSectionSeed above). It forces ONE more entry decision on a visit that
  // is already underway — the only way the wanted release gets read again,
  // since a screen holding a catalog VM is not a fresh entry.
  const retryAsked = !!state.musicReleaseRetry;
  state.musicReleaseRetry = false;
  const needsEntryDecision = (isFreshEntry || artistChanged || retryAsked) && !entryAsksPitching;
  state.musicEntryPending = needsEntryDecision;

  // F-04: the release-detail read error is decided fresh by THIS pass's reads
  // and never inherited from the last one — a stale error surviving a
  // successful re-read would keep an honest surface behind an error card.
  state.releaseDetailError = null;
  // Live-QA bug 8: same one-pass rule for the catalog read's own failure.
  state.discographyError = null;

  // A182 (P0, DATA-HONESTY): the pitching VM is ACCOUNT-SCOPED (see this
  // loader's header), and until now it was invalidated ONLY on the no-artist
  // branch below. On an artist SWITCH the id is non-null, so state.playlisting
  // / pitchCallouts / pitchRoi survived, and the lazy reload at the bottom of
  // this function is guarded on `!state.playlisting` — which the PREVIOUS
  // artist's VM makes false. Result: the Pitch Desk kept showing the old
  // artist's totals, songs and log rows under the new artist's workspace, beside
  // a release-scoped panel that HAD rescoped. Invalidating on an artist change
  // re-arms that guard, exactly as discography/releaseDetail/musicRail are
  // re-fetched for `loadArtist` on every load.
  if (state.playlistingArtistId && state.playlistingArtistId !== state.activeArtistId) {
    state.playlisting = null;
    state.pitchCallouts = null;
    state.pitchRoi = null;
    state.playlistingArtistId = null;
    // The pitching mode's render-only UI state (lane / page / selected row) and
    // the pitch-log filter address the PREVIOUS artist's rows by index and by
    // canonical song key — carrying them into another artist's desk would
    // select an unrelated submission and could hide every row behind a song
    // filter no release in the new catalog matches.
    state.musicPitchUi = { lane: 'all', page: 0, sel: 0 };
    state.playlistingPage = 0;
    if (state.playlistingFilter) state.playlistingFilter = { status: '', platform: '', track: '', window: 'all', search: '' };
  }

  if (!state.activeArtistId) {
    state.discography = null;
    state.releaseDetailPage = null;
    state.playlisting = null;
    state.pitchCallouts = null;
    state.pitchRoi = null;
    state.playlistingArtistId = null;
    // U-40: the rail VM is derived from the catalog — with no artist there is
    // no catalog, and the rail renders its own typed-absent state rather than
    // an empty list that would read as "this artist has no releases".
    state.musicRail = null;
    return;
  }
  const loadArtist = state.activeArtistId;

  // Live-QA bug 8: typed, never throwing — see _readCatalog above.
  const tasks = [_readCatalog(loadArtist)];
  const wantsRelease = !!state.currentReleaseId;
  if (wantsRelease) {
    // F-04: typed, never `.catch(() => null)`. A refused read here used to
    // reject the whole route loader (there was no catch at all on this leg),
    // which is what made a Retry against a still-down channel surface as a
    // generic app-level failure toast instead of the same honest, retryable
    // section error the entry decision now renders.
    tasks.push(_readReleaseDetail(loadArtist, state.currentReleaseId, state));
  }

  const [catalogRead, releaseRead] = await Promise.all(tasks);
  // DEEP-015: bail entirely if the artist changed mid-flight — a stale VM for
  // the OLD artist must never overwrite the newly-switched-to artist's state.
  if (state.activeArtistId !== loadArtist) return;
  const discographyVm = catalogRead.vm;
  state.discography = discographyVm;
  // Live-QA bug 8: a REFUSED catalog read is recorded as a refusal. A resolved
  // null (no artist, no channel, an empty catalog) leaves the error null and
  // keeps discography's own honest empty state.
  state.discographyError = catalogRead.error;
  if (wantsRelease) {
    state.releaseDetailPage = releaseRead.vm || null;
    // F-04: a rejected read is recorded as a rejection. A resolved `null` (a
    // release this catalog genuinely does not hold) leaves the error null and
    // falls through to the same absence handling as before.
    state.releaseDetailError = releaseRead.error;
  } else {
    state.releaseDetailPage = null;
  }

  // U-40: the catalog rail. Built from the discography VM just assigned above
  // (no second catalog round trip) plus one sync read for real per-platform
  // capture dates — which is also what seeds the dataset clock, so "today" on
  // this screen is a captured date and never the machine's wall clock.
  state.musicRail = await loadMusicRailVM(loadArtist, discographyVm).catch(() => null);
  if (state.activeArtistId !== loadArtist) return;
  // OSB1-FIX: the rail's covers are warmed by app.js's own ensureCovers, from
  // a `_currentRouteCoverUrls()` music branch that is no longer gated on
  // musicSection (the rail draws in every section) — one cache protocol owner,
  // one repaint debounce. See the collapse note above _releaseDetailOpts.

  // ── FR-P6 (OWNER RULING, 2026-08-18) — THE ENTRY DECISION ────────────────
  // Supersedes OSB-1's original default-selection block, which only fired when
  // NOTHING was open AND the section happened to read 'catalog'. Both halves of
  // that guard failed on re-entry: applyRouteAndClearState clears
  // currentReleaseId on every navigation while musicSection persists, so a
  // visit that had opened a release came back with section 'release' and no id
  // — the guard did not fire, the Release branch could not render without an
  // id, and the view fell through to the pre-port Discography body and STAYED
  // there (verifier finding (a), the decisive one).
  //
  // The rule now has no state-shaped preconditions at all: an ENTRY decides,
  // an in-place reload does not. The pick, in order:
  //   1. the release the entry itself seeded (a 'release-detail' deep link's
  //      afterClear seed in app.js — an explicit request, honoured first);
  //   2. state.musicLastReleaseId — the release this session last looked at
  //      (in-memory only; persistState writes sa_route + sa_artist and nothing
  //      else, so a relaunch legitimately starts from the default pick);
  //   3. (RETIRED 2026-09-25 optimize-16 w2a1i, DESIGN-1.6 §1.5 "Catalog
  //      landing": landing-on-release retired.) There is no default pick any
  //      more: an entry with no seeded or last-viewed release lands on the
  //      Catalog report, whose "Streams this week" rows are the navigation.
  // A release the detail read model cannot answer for is never silently
  // opened: the surface falls back to the catalog, where discography's own
  // typed empty state is the honest answer for an artist with no releases.
  if (state.musicEntryPending) {
    const wanted = state.currentReleaseId
      || state.musicLastReleaseId
      || null;
    // Reuse the VM the first Promise.all already fetched when the entry seeded
    // the very release we want — never a second round trip for the same id.
    // The already-fetched leg's OUTCOME — vm and error both — is reused when
    // the entry seeded the very release we want, so a read that was already
    // refused above is not re-run (and not re-reported as an absence) here.
    const reusable = !!(wanted && wantsRelease && state.currentReleaseId === wanted);
    let vm = reusable ? state.releaseDetailPage : null;
    let readError = reusable ? state.releaseDetailError : null;
    if (wanted && !vm && !readError) {
      const read = await _readReleaseDetail(loadArtist, wanted, state);
      // DEEP-015 again: the artist can change while this second fetch is in
      // flight. Nothing is committed unless it is still the same artist.
      if (state.activeArtistId !== loadArtist) return;
      vm = read.vm || null;
      readError = read.error;
    }
    if (vm) {
      state.currentReleaseId = wanted;
      state.musicLastReleaseId = wanted;
      state.musicSection = 'release';
      state.releaseDetailPage = vm;
      state.releaseDetailError = null;
    } else if (readError) {
      // ── F-04 (audit): a REFUSED read is not an absent release ────────────
      // The old `.catch(() => null)` landed here in the branch below, cleared
      // both release ids and dropped the user on Catalog — telling them, in
      // effect, that the release they were looking at does not exist. It does;
      // the read failed. So the Release surface STAYS selected, the ids the
      // user is pointing at are left exactly as they were (nothing here is
      // authorised to forget them on the strength of a failed read), and the
      // view renders a typed, retryable section error inside the Music chassis
      // instead of a body it has no data for.
      state.musicSection = 'release';
      state.releaseDetailPage = null;
      state.releaseDetailError = readError;
    } else {
      // No release this catalog can open — land on the catalog honestly rather
      // than on an empty Release pane, and do not keep pointing at an id the
      // read model just refused. UNCHANGED: this is now the genuine-absence
      // branch only (a resolved `null`, or no candidate id at all).
      state.currentReleaseId = null;
      state.musicLastReleaseId = null;
      state.musicSection = 'catalog';
      state.releaseDetailPage = null;
      state.releaseDetailError = null;
    }
  }

  // Journal notes as chart markers: prime the release's whole history once,
  // AFTER the entry decision (which is where a default-opened release lands).
  if (state.releaseDetailPage) primeReleaseJournalMarkers(state, loadArtist, state.currentReleaseId);
  // Task 9: the release gain chart opens on the release's whole life, and its
  // calendar events are primed once for the widest window it can show (the
  // release's life and the scope's days together).
  if (state.releaseDetailPage && state.currentReleaseId) {
    const span = releaseChartSpan(state.releaseDetailPage, (state.discography && state.discography.today) || scopeToday());
    seedReleaseChartWindow(state, state.currentReleaseId, span.releaseDay, span.today);
    const sd = scopeDays(state.globalScope || null);
    const froms = [span.releaseDay, span.first, sd && sd.from].filter(Boolean).sort();
    const tos = [span.today, sd && sd.to].filter(Boolean).sort();
    if (froms.length && tos.length) primeReleaseCalendarMarkers(state, loadArtist, froms[0], tos[tos.length - 1]);
  }
  // 2026-09-27 optimize-16 w2c (unit 2.3): start the release window read here,
  // with the handler-time state (it carries the repaint hook), so the release
  // page only ever reads the component's cache and never starts a read from a
  // render.
  if (state.releaseDetailPage && state.currentReleaseId) primeReleaseWindow(state, state.currentReleaseId);

  // Pitching: only pre-load here if a deep link already seeded the section to
  // 'pitching' before this load ran (the ordinary path is the lazy
  // first-switch trigger in the 'music-section-set' action above).
  if (state.musicSection === 'pitching' && !state.playlisting) {
    await _loadPitchingSection(state);
  }
  // U11: a reload (artist switch, _rerenderWithLoad) while on Playlists.
  if (state.musicSection === 'playlists' && !_playlistsReady(state)) {
    await _loadPlaylistsSection(state);
  }
}
