// screens/explore/handlers.js — Explore delegated actions + route loader
// (S2-X1, DESIGN-SPEC §4.3; promoted to replace Trends+Compare at S2-X4).
//
// Explore is the PRIMARY nav route (layout/shell.js's NAV_ITEMS). Handlers
// mutate the ONE shared `state` object (passed as `ctx` by the central
// dispatch) and re-render via `ctx._rerenderWithLoad`/`ctx._render` — the same
// shared pump every other screen uses (never a second render loop).
//
// S9 · U1 (excision), docs/v5-redesign/S9-EXPLORE-REDESIGN.md §2.3/§2.4: the
// SERIES BUILDER is gone from this file — its 20 `explore-*` actions (metric
// picker, platform chips, range/group/normalization, presets, saved views,
// pins, the mode switcher, the overlay-budget override, the ranked-metric
// pick, the two correlation-cell lag actions), the localStorage saved-view /
// pin store, `ensureExploreState`'s whole `exploreConfig` slice, and the three
// wasted route-load I/O calls (the trendsHub VM build whose overlay VM nothing
// rendered, the correlation-shelf leadLag fan-out, and the compare-mode load
// branch) are all DELETED. Every one of them fed a canvas that no longer
// exists: screens/explore/view.js draws the two segments plus the five family
// bodies, and has drawn only those since FR-14. I/O whose VM is thrown away is
// an E-6 violation in the load path, not spare capacity.
//
// What this file still owns: the chassis state machine (the ten route-scoped
// question verbs), the per-family payload reads, the audience/evidence reads,
// the scope + song option feeds, and saved investigations (migration 047).
// U1.1 (audit F-00 / D15): the `drillTo` import is removed — the orphaned
// 'explore-view-in-data' action it served is deleted (see the note beside the
// routeActions block below).

import { showToast } from '../../core/toast.js';
// U-50 — the ported chassis: the question-grammar registry + its scope read.
import { loadExploreScopeVM, loadExploreSongsVM, loadExploreReleasesVM } from '../../adapters/explore-adapter.js';
import {
  ASKWHY, CHIPS, DEFAULT_FAMILY, DEFAULT_SEGMENT,
  defaultParams, familyById, isFamily, isSegment, isSegmentEnabled, paramLabel, paramOptions,
} from './families.js';
// W1c stack FIX (finding 2) — the family/audience/evidence route reads. These
// are the call sites SD-U51-1 / SD-U53-1 parked verbatim for integration: the
// family units' `R:` sets contained no handlers.js, so nothing ever fed
// `state.explore.families` / `.audience` / `.evidence` and every body rendered
// its typed-absent block permanently. At STACK scope this file is writable.
//
// PERSONA SCOPING (stated in both ledger entries, restated here so a future
// edit cannot get it wrong): growth and geo are STREAMING questions —
// artist-level per CLAUDE.md — and take NO personaId. Outliers, crossplat and
// timing are social and take it. loadExploreAudienceVM takes none either: the
// persona chips filter follower ACCOUNTS already in the payload, so scoping
// the read would drop the accounts a chip must be able to switch back to.
import { FAMILY_LOADERS } from './rerun.js';
import { AUD_TAB_IDS } from './audience-tabs.js';
import { investigationSeed } from './answer.js';
import { loadExploreAudienceVM, loadExploreEvidenceVM } from '../../adapters/explore-audience-adapter.js';
// Saved investigations (migration 047). §4 D-02 is closed: the rail's SAVE
// button and its list are live against `investigations:*` through this adapter.
import {
  loadSavedInvestigationsVM, saveInvestigation as apiSaveInvestigation,
  deleteInvestigation as apiDeleteInvestigation,
} from '../../adapters/investigations-adapter.js';
import { questionSources, ensureAllQuestions } from './questions/loaders.js';
// Live-QA send-back: Today's two saved-question cards went stale until the app
// was restarted, because the board's envelope lane only opens a reading for a
// card that has none — and nothing outside the board could say "that question
// has a different answer now". A save/delete here invalidates exactly those
// two templates' envelopes; Today's next load() re-reads them.
//
// Edge direction is explore → today ONLY. today/handlers.js already imports
// three explore modules (hub, series-model, answer) and none of them reaches
// back here, so this adds no cycle.
import {
  invalidateWidgetsByTemplate, SAVED_INVESTIGATION_WIDGETS,
} from '../today/handlers.js';
// W1c stack FIX (finding 1) — U-10's ⓘ engine installer. `initPopover()` binds
// ALL of popover.js's delegated listeners INSIDE itself, and app.js never
// calls it: every screen that emits `data-action="pop"` must boot it from its
// own mount (the preamble's cross-screen-installer rule; root cause of the
// U-40 S6 park). Explore emits `pop` from six modules (question-bar, evidence,
// audience, families/{growth,timing,geo}), and was the ONE such screen missing
// the call — Music, Today and Content each already make it. Idempotent by its
// own contract, so calling it on every route load is free.
import { initPopover } from '../../components/popover.js';
// S9 · U5 — the Compare segment (§2.6). Its eleven `x-cmp-*` verbs join the ten
// chassis verbs in `routeActions`; its payload orchestrator is fired from
// load() and from `a-seg` for the same reason `pick` fires
// ensureFamilyPayload: a segment switch REPAINTS rather than re-entering
// load(), so the segment's own reads have to be kicked off where the switch
// happens. Edge direction is handlers → compare/**; nothing under compare/
// imports this file back.
import { compareActions, ensureComparePayload, closeComparePicker } from './compare/actions.js';
// S9 · U10 — the Report segment's verbs and its payload orchestration. Same
// shape as Compare's: a route-scoped prefixed action set plus one re-entrant
// `ensure*Payload` that fires only when Report is the segment on screen.
import { reportActions, ensureReportPayload, closeReportCatalog } from './report/actions.js';
import { ensureCompareState, MAX_SUBJECTS } from './compare/derive.js';
import { ensureReportState } from './report/derive.js';
// 2026-09-24 optimize-16 (U17) — ASK: the question-first landing, the local
// free-text matcher, the answer frame, and Compare-as-an-action.
import { askSlice } from './ask-view.js';
import { matchIntent, legalParams } from './ask.js';
import { toggleSel, emptySel, ensureSel, ASK_SEL_MIN } from './ask-select.js';
import { loadFindingsVM } from '../../adapters/findings-adapter.js';
import { RETIRED_FAMILY_REDIRECTS } from './families.js';
import { layerAbove } from '../../core/focus-layers.js';


// ── Saved investigations (migration 047) ────────────────────────────────────
//
// THE SLICE IS THREE-STATE and the three are never merged (evidence.js's
// savedBlock prints three different sentences for them):
//   { loading: true }             the read has not landed
//   { read: false }               the read ran and FAILED
//   { read: true, list: [...] }   the read ran — the list may honestly be empty
//
// `formOpen` / `draft` / `busy` / `error` are the inline name-and-save form's
// own state, kept here rather than in the DOM so a re-render cannot lose a
// half-typed name.
function ensureSavedInvState(ctx) {
  if (!ctx.exploreSavedInv || typeof ctx.exploreSavedInv !== 'object') {
    ctx.exploreSavedInv = {
      loading: true, read: false, list: [], formOpen: false, draft: '', busy: false, error: null,
    };
  }
  if (!Array.isArray(ctx.exploreSavedInv.list)) ctx.exploreSavedInv.list = [];
  return ctx.exploreSavedInv;
}

/** Re-read the saved list for the active artist. Never throws; never blocks. */
async function refreshSavedInvestigations(ctx) {
  const st = ensureSavedInvState(ctx);
  const artist = ctx.activeArtistId;
  if (!artist) {
    // No artist is not a failed read — it is "there is nothing to read for".
    st.loading = false;
    st.read = true;
    st.list = [];
    return;
  }
  st.loading = true;
  const vm = await loadSavedInvestigationsVM(artist);
  // Artist guard: a workspace switch mid-flight must drop the result rather
  // than write one artist's saved questions onto another's screen.
  if (ctx.activeArtistId !== artist) return;
  st.loading = false;
  st.read = vm.read;
  st.list = vm.investigations;
}

// What a SUCCESSFUL save/delete owes the rest of the app lives INLINE in the
// two mutation verbs (x-inv-save-confirm / x-inv-delete), not in a shared
// wrapper: the artist-switch guard needs to invalidate Today's two
// saved-investigation envelopes unconditionally (the board re-reads for
// whichever artist is active next) while gating the rail refresh, draft clear
// and toast on the INITIATING workspace still being active. Deliberately NOT
// folded into `refreshSavedInvestigations` — that also runs on plain route
// load, where nothing changed and dropping Today's readings would be churn.

/**
 * The persona display name for the CURRENT scope, or '' for "all personas".
 * Stored with a saved question as provenance so a persona that is later deleted
 * can still be NAMED on the row instead of the question quietly widening to the
 * whole artist.
 */
function currentPersonaName(ctx) {
  const id = ctx.selectedPersonaId;
  if (!id) return '';
  const opts = Array.isArray(ctx.personaOptions) ? ctx.personaOptions : [];
  const hit = opts.find((o) => o && o.value === id);
  return (hit && hit.label) ? String(hit.label) : '';
}

/**
 * The payload a save writes. EVERY input the answer depends on is in here —
 * that is the whole contract, and the reason the list is spelled out rather
 * than spread from a config object:
 *   family + params        the question itself
 *   personaId              the scope the family READ ran under (social families)
 *   hiddenPlatforms        the series muted on the canvas
 *   segment                which Explore canvas it was asked on
 * The old app's saved views kept the first and dropped the rest, so reopening
 * one answered a different question under the same name.
 */
function buildInvestigationPayload(ctx, name) {
  const family = isFamily(ctx.exploreFamily) ? ctx.exploreFamily : DEFAULT_FAMILY;
  const all = ctx.exploreParams || defaultParams();
  const slice = (all && all[family]) ? { ...all[family] } : {};
  return {
    name,
    family,
    params: slice,
    segment: isSegment(ctx.exploreSeg) ? ctx.exploreSeg : DEFAULT_SEGMENT,
    personaId: ctx.selectedPersonaId || null,
    personaName: currentPersonaName(ctx),
    hiddenPlatforms: Array.isArray(ctx.exploreHiddenPlatforms) ? ctx.exploreHiddenPlatforms.slice() : [],
    // The sentence as it read when saved — provenance for the row's tooltip and
    // the pinned card's kicker. Never used to RE-DERIVE anything.
    question: questionSentenceText(ctx, family, all),
  };
}

/** The question sentence as plain text (the chip labels, no markup). */
function questionSentenceText(ctx, family, params) {
  const inv = familyById(family);
  if (!inv) return '';
  const values = (params && params[family]) || {};
  const songs = Array.isArray(ctx.exploreSongs) ? ctx.exploreSongs : [];
  const releases = Array.isArray(ctx.exploreReleases) ? ctx.exploreReleases : [];
  return inv.tpl.map((part) => {
    if (typeof part === 'string') return part;
    const label = paramLabel(family, part.p, values[part.p], { songs, releases });
    return label === null ? '—' : label;
  }).join('');
}

/**
 * applySavedInvestigation(ctx, rec) — put the screen back into the state the
 * question was saved in, then reload.
 *
 * RESTORES THE SCOPE, NOT JUST THE CHIPS. The persona and the muted-platform
 * set are applied before the reload, because they change the READ that produces
 * the payload the answer is derived from — restoring only the chips would print
 * a different answer under the saved question's name, which is precisely the
 * old saved-views defect.
 *
 * A record whose persona has been deleted is NOT silently widened to the whole
 * artist: it is applied at artist scope with the fact stated in a toast, so the
 * reader knows the answer they are looking at is not the one that was saved.
 */
function applySavedInvestigation(ctx, rec) {
  if (!rec) return;
  const seed = investigationSeed(rec);
  if (!seed) {
    showToast('error', `“${rec.name}” asks a question this build no longer has.`);
    return;
  }
  for (const [k, v] of Object.entries(seed)) ctx[k] = v;
  // U17 — a saved question naming a CUT family opens its replacement; say so.
  if (RETIRED_FAMILY_REDIRECTS[rec.family]) {
    showToast('info', `“${rec.name}”: ${RETIRED_FAMILY_REDIRECTS[rec.family].why}`);
  }
  if (rec.personaMissing) {
    showToast('warn', `“${rec.name}” was scoped to the persona “${rec.personaName}”, which no `
      + 'longer exists. It is answered for the whole artist instead.');
  }
  // A full route reload, not a repaint: the persona scope feeds the family READ,
  // and load() is what re-reads it. A repaint would redraw the saved chips over
  // the previous scope's payload.
  rerender(ctx);
}

function rerender(ctx) {
  if (typeof ctx._rerenderWithLoad === 'function') ctx._rerenderWithLoad();
}
function repaint(ctx) {
  if (typeof ctx._render === 'function') ctx._render();
}


// ── The family payload reads (W1c stack FIX, finding 2) ─────────────────────
//
// One entry per family, each calling the ONE `window.api` channel that family's
// data-source line names for it. PERSONA SCOPING, stated so a future edit
// cannot get it wrong: growth and geo are STREAMING questions — artist-level
// per CLAUDE.md — and are never given a personaId; outliers, crossplat and
// timing are social and take it.
// The map itself moved to ./rerun.js when the saved-investigation re-run landed
// — Today's Explore-pin card re-runs a saved question through the SAME map, and
// two copies of "which loader answers which family, and which of them take a
// persona" is how a card ends up printing a persona-scoped number under an
// artist-scoped label. Imported, never re-declared.

/**
 * ensureFamilyPayload(state, familyId) → Promise<void>
 *
 * Fetches ONE family's payload onto `state.explore.families[familyId]`, unless
 * it is already there (a re-entry — a second `pick` back to a family already
 * read this route load must not re-fetch it). Every loader is null-honest at
 * its own source (returns its documented `unread` shape rather than throwing);
 * the catch below hands the body that SAME shape, so a failed read renders
 * "could not be read", never an empty list that would read as "nothing
 * happened". The two artist guards make a route/artist switch mid-flight drop
 * the result instead of writing it onto the next artist's VM.
 */
async function ensureFamilyPayload(state, familyId) {
  const id = isFamily(familyId) ? familyId : DEFAULT_FAMILY;
  const fn = FAMILY_LOADERS[id];
  const accountId = state.activeArtistId;
  if (!fn || !accountId || !state.explore) return;
  if (state.explore.families && Object.prototype.hasOwnProperty.call(state.explore.families, id)) return;
  const raw = await Promise.resolve(fn(accountId, state.selectedPersonaId || null))
    .catch(() => ({ unread: true }));
  if (state.activeArtistId !== accountId || !state.explore) return;
  state.explore.families = { ...(state.explore.families || {}), [id]: raw };
}

// ── Artist switch ────────────────────────────────────────────────────────────
//
// 2026-09-24 optimize-16 fix D. app.js's `select-artist` nulls `state.explore`
// and then reloads the route, but every OTHER Explore slice survived the switch:
// Report kept the previous artist's composed document (Delia Marsh's screen
// showed "Elias Thorne · last 90 days", 303,422 …), Compare kept the previous
// artist's picked posts/releases/hashtags, Ask kept a release focus and a
// Compare selection naming the previous artist's catalog, the question chips
// kept a `lift.release` / `geo.song` id from the previous catalog, and the
// scope row, song/release option feeds and saved-question list painted the
// previous artist until their re-reads landed. `state.exploreLoadedFor`
// records the artist the slices were built for; the first load for a
// DIFFERENT artist resets every artist-scoped field (UI choices that are not
// data — segment, family, windows, metrics, Audience tab — are kept).
// Payloads additionally carry their own `accountId` stamp (report/actions.js,
// compare/actions.js) so a late read is discarded rather than painted.
const _ARTIST_ID_PARAMS = Object.freeze(['release', 'song']);

export function resetExploreForArtist(state) {
  if (!state) return false;
  const artist = state.activeArtistId || null;
  const prev = state.exploreLoadedFor === undefined ? null : state.exploreLoadedFor;
  state.exploreLoadedFor = artist;
  // The first load of the session is not a switch: a boot deep link may have
  // seeded a family/params that must survive it.
  if (prev === null || prev === artist) return false;

  state.exploreReport = null;
  state.exploreCompare = null;
  if (state.exploreRpt && typeof state.exploreRpt === 'object') {
    // The PERIOD is a reading choice, not artist data — it is kept. Everything
    // else (picks whose params may name a release, the saved composition id,
    // drafts) belongs to the previous artist's catalog.
    state.exploreRpt = ensureReportState({ windowDays: state.exploreRpt.windowDays });
  }
  if (state.exploreCmp && typeof state.exploreCmp === 'object') {
    const c = ensureCompareState(state.exploreCmp);
    state.exploreCmp = {
      ...c,
      subjects: { posts: [], releases: [], hashtags: [] },
      pickerOpen: false, query: '', modePop: false, expanded: [],
    };
  }
  if (state.exploreAsk && typeof state.exploreAsk === 'object') {
    const a = askSlice(state.exploreAsk);
    state.exploreAsk = { ...a, interp: null, focus: null, sel: emptySel(), redirectedFrom: null };
  }
  if (state.exploreParams && typeof state.exploreParams === 'object') {
    const next = {};
    for (const fam of Object.keys(state.exploreParams)) {
      const p = state.exploreParams[fam];
      if (!p || typeof p !== 'object') { next[fam] = p; continue; }
      const clean = { ...p };
      for (const k of _ARTIST_ID_PARAMS) if (Object.prototype.hasOwnProperty.call(clean, k)) clean[k] = null;
      next[fam] = clean;
    }
    state.exploreParams = next;
  }
  state.exploreScope = null;
  state.exploreSongs = [];
  state.exploreReleases = [];
  state.exploreSavedInv = null;
  state.exploreDotPin = null;
  state.exploreEvSel = 0;
  state.exploreChipParam = null;
  state.exploreMenuOpen = false;
  // Personas and platforms are per-artist (app.js resets selectedPersonaId).
  state.exploreAudPersona = 'all';
  state.exploreAudGeoPlat = null;
  return true;
}

// ── Route loader ─────────────────────────────────────────────────────────────
// S9 · U1: the trendsHub read + buildExploreOverlayVM composition that used to
// open this function are DELETED. Nothing rendered the VM they produced — the
// canvas is the family bodies — so every one of those round trips was I/O
// thrown away on every route load (§2.4). What remains is exactly the reads
// the rendered surfaces consume: the scope row, the geo `song` options, saved
// investigations, one family payload, and the audience + evidence pair.
export async function load(state) {
  // optimize-16 fix D — drop every slice built for a previous artist FIRST, so
  // nothing below (and no paint) can read one.
  resetExploreForArtist(state);
  // U-50 — the chassis. Seeded first, and its scope read runs whether or not
  // there is an active artist: with none, the scope row states the absence
  // rather than rendering an empty strip that reads like "no scope needed".
  ensureChassisState(state);
  // U17 — the Ask slice, and the outside-writer check: when something other
  // than Ask chose the question (the router's legacy rehome, a drill frame, a
  // boot hash), open it as an ANSWER instead of the landing.
  syncAskWithFamily(state);
  // W1c stack FIX (finding 1): boot U-10's ⓘ engine from THIS screen's mount.
  // Idempotent; wrapped because a missing document must never take the route
  // load down (the ⓘ simply stay closed) — same posture as Content's call.
  try { initPopover(); } catch (_) { /* non-fatal: ⓘ stay closed */ }
  // The keydown listener has no ctx of its own; the ONE shared state object is
  // captured here (the same object the dispatcher hands every action).
  _chassisState = state;
  const scopeArtist = state.activeArtistId;
  // perf-17 · CRITICAL READS FIRST. The main process answers one read at a
  // time, so whatever is asked first is answered first. The canvas waits on
  // the family / audience / evidence reads (awaited below); the chip feeds
  // and saved questions just under this block are popover and rail options
  // that repaint when they land. They used to be asked first and held the
  // canvas back by every millisecond they took. Same reads, same results —
  // only the order they are queued in changed.
  let criticalReads = null;
  if (scopeArtist) {
    // The container is seeded here (it has no other producer since the hub
    // read left) so `ensureFamilyPayload`'s own `!state.explore` bail is
    // satisfied and the three legs — family / audience / evidence — each
    // degrade on their own terms.
    // A NEW object every load, never an in-place edit: the router's retained-VM
    // cache records only the state fields whose identity a load changed, so a
    // second load that mutated the old object was cached WITHOUT `explore`, and
    // the next visit restored Audience with no record at all (owner,
    // 2026-10-12: "audience is not loading").
    // U17 — the landing's suggestion sources re-read with the families.
    state.explore = { ...(state.explore || {}), families: {}, askSources: null };
    criticalReads = Promise.all([
      ensureFamilyPayload(state, state.exploreFamily),
      loadExploreAudienceVM(scopeArtist).catch(() => null),
      loadExploreEvidenceVM(scopeArtist).catch(() => ({ unread: true, platforms: [] })),
    ]).then((r) => [r[1], r[2]]);
  }
  loadExploreScopeVM(scopeArtist).then((scope) => {
    if (state.activeArtistId !== scopeArtist) return;
    state.exploreScope = scope;
    repaint(state);
  }).catch(() => { /* stays null — the row renders its typed-absent form */ });
  // The `geo.song` option feed. Separate from the scope read on purpose: it is
  // the ONE chip param whose options are not a closed literal set (families.js
  // `dynamic: 'songs'`), and §4 D-07's verdict — "every cfg option disabled
  // carrying its own reason" — cannot render at all from an empty list. Real
  // release titles, every one of them disabled because no collector captures
  // per-song geography; see loadExploreSongsVM's header. `null` (unread) is
  // left as the empty array the popover states its own absence from, so an
  // unreadable catalog and an empty catalog never print the same sentence.
  loadExploreSongsVM(scopeArtist).then((songs) => {
    if (state.activeArtistId !== scopeArtist) return;
    state.exploreSongs = Array.isArray(songs) ? songs : [];
    repaint(state);
  }).catch(() => { /* stays [] — the popover renders its typed-absent block */ });
  // S9 · U3 — the `lift.release` chip's option feed. A SECOND dynamic chip
  // source alongside `songs`, and deliberately a separate read shape rather
  // than a reuse of it: geography asks about a SONG (an album contributes its
  // member tracks), release lift asks about a RELEASE (an EP is exactly the
  // kind of thing that moves streams, so it contributes itself). One list
  // cannot honestly be both. `null` (unread) leaves the array empty, which the
  // popover states as its own absence.
  loadExploreReleasesVM(scopeArtist).then((releases) => {
    if (state.activeArtistId !== scopeArtist) return;
    state.exploreReleases = Array.isArray(releases) ? releases : [];
    repaint(state);
  }).catch(() => { /* stays [] — the popover renders its typed-absent block */ });
  // Saved investigations (migration 047). Fired without awaiting, like the two
  // reads above: the rail's block 5 renders its own "not read yet" line until it
  // lands, and a slow saved-question read must never hold the canvas back.
  // ensureSavedInvState is called synchronously FIRST so the very first paint
  // has a slice to read rather than the "unread" null branch flickering.
  ensureSavedInvState(state);
  refreshSavedInvestigations(state)
    .then(() => repaint(state))
    .catch(() => { /* the slice keeps read:false — the block says so */ });
  if (!state.activeArtistId) {
    state.explore = null;
    return;
  }
  const loadArtist = state.activeArtistId;
  // ── W1c stack FIX (finding 2): feed the five family bodies, the evidence
  // rail and the Audience segment ───────────────────────────────────────────
  //
  // The call site SD-U51-1 and SD-U53-1 both parked "for integration". Every
  // read is null-honest at its own source (each loader returns its documented
  // `unread` shape rather than throwing), and the `.catch` fallbacks below
  // hand the bodies that SAME shape — so a failed read renders "could not be
  // read", never an empty list that would read as "nothing happened".
  //
  // The SELECTED family's read is awaited (the family body IS the canvas —
  // rendering the route before it lands would flash a typed-absent panel on
  // every navigation); the other four are fetched on demand by `pick`, which
  // is the only control that can change which body is on screen. That is one
  // family read per route load instead of five, and it also keeps every
  // question's payload a SINGLE round trip: `chipset` calls repaint(), never
  // _rerenderWithLoad, and each loader fetches the whole space its chips derive
  // over in one pass — so no chip costs a fetch and no chip can print a stale
  // number under a new label. The audience + evidence reads are unconditional:
  // Audience is the DEFAULT segment, and the evidence rail is one read shared
  // by all five families rather than one per family.
  //
  // W1c stack FIX pass 2 (finding 1): this block is guarded on the ARTIST
  // only. It used to also require `state.explore`, which made the whole feed —
  // including the boot segment — conditional on an unrelated read (see the
  // `!hub` branch above). The seed keeps `ensureFamilyPayload`'s own
  // `!state.explore` bail satisfied without re-coupling the legs.
  if (criticalReads && state.activeArtistId === loadArtist) {
    // perf-17: started at the top of load() (see "CRITICAL READS FIRST").
    const [audience, evidence] = await criticalReads;
    if (state.activeArtistId === loadArtist && state.explore) {
      state.explore.audience = audience;
      state.explore.evidence = evidence;
    }
  }

  // S9 · U5 — the Compare segment's payload, fired ONLY when Compare is the
  // segment on screen. A route load that lands on Investigations pays nothing
  // for it (E-6: no I/O whose VM is thrown away), and a later switch to Compare
  // fires it from `a-seg` instead. Not awaited, for the same reason the scope
  // and saved-investigation reads are not: the rail states "has not landed"
  // for the frame it is in flight and repaints when it arrives.
  // U17 — the Ask landing's suggestion reads, fired only when the landing is
  // what is on screen (E-6), never awaited: the landing paints its own
  // "reading…" line and repaints once when they land.
  if (state.exploreSeg === 'investigations' && askSlice(state.exploreAsk).view === 'home') {
    ensureAskSources(state)
      .then(() => { if (state.activeArtistId === loadArtist) repaint(state); })
      .catch(() => { /* every source is null-honest; the landing says so */ });
  }

  if (state.exploreSeg === 'compare') {
    // U17 — the "Start from a suggestion" state's own reads (compare/view.js).
    ensureCompareStarters(state)
      .then(() => { if (state.activeArtistId === loadArtist) repaint(state); })
      .catch(() => { /* the starter cards state their own absence */ });
    ensureComparePayload(state)
      .then(() => { if (state.activeArtistId === loadArtist) repaint(state); })
      .catch(() => { /* every loader is null-honest; the panels say so */ });
  }

  // S9 · U10 — the Report segment's payload, on the same terms: fired ONLY when
  // Report is on screen, never awaited. Composing a document runs every picked
  // section's read model, so a route load that lands on Investigations must not
  // pay for it (E-6), and the document pane states "has not been composed yet"
  // for the frame it is in flight.
  if (state.exploreSeg === 'report') {
    ensureReportPayload(state)
      .then(() => { if (state.activeArtistId === loadArtist) repaint(state); })
      .catch(() => { /* composeDocument is null-honest; the pane says so */ });
  }

  // S7-A3: the TEMP audience-trends panel's own fetch (adapters/trends-
  // audience-trends.js's loadAudienceTrendsModule) is retired — the module's
  // rank-shift/delta-chip content had no direct Audience equivalent
  // (loadPooled is a single-snapshot pool, not a capture-window trend
  // engine); the retiring panel is replaced with a static link-card
  // (view.js's renderAudienceMovedCard) that needs no data of its own.
}

// ═══════════════════════════════════════════════════════════════════════════
// U-50 · THE CHASSIS STATE MACHINE
//
// Contract: EXPLORE-REFINED.html:1387-1405 (the delegated click branches for
// `chip` `toggle-menu` `chipset` `pick` `ev` `dot`), :1864-1878 (`a-seg`
// `a-persona` `a-geo` `a-askwhy`), `setSeg()` :1852.
//
// All ten are registered ROUTE-SCOPED (`registerRouteActions('explore', …)`,
// index.js) rather than globally. `chip` `pick` `dot` `ev` `chipset`
// `toggle-menu` are single generic words: registered flat they would be a
// standing collision hazard for every screen that later wants the same verb,
// which is precisely the class of bug core/events.js's route scoping exists
// for (see its header comment on `compare-pin`).
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Seed the chassis slice of the ONE shared state object. Idempotent, and
 * tolerant of a partially-seeded state (index.js's `stateInit` supplies the
 * flat defaults at boot; this is what keeps a hand-built ctx in a test, or a
 * state that predates this unit, from throwing).
 */
export function ensureChassisState(state) {
  if (!state) return null;
  // S9 · U2 — a disabled seat (Compare/Report, families.js's `SEGMENTS`) is a
  // valid segment id (`isSegment` is true for it) but has no renderer, so a
  // stored/seeded value that names one falls back exactly like an unknown id.
  if (!isSegment(state.exploreSeg) || !isSegmentEnabled(state.exploreSeg)) {
    state.exploreSeg = DEFAULT_SEGMENT;
  }
  if (!isFamily(state.exploreFamily)) state.exploreFamily = DEFAULT_FAMILY;
  if (!state.exploreParams || typeof state.exploreParams !== 'object') {
    state.exploreParams = defaultParams();
  } else {
    // Backfill any family the stored object predates, without discarding a
    // selection the owner already made.
    const fresh = defaultParams();
    for (const id of Object.keys(fresh)) {
      if (!state.exploreParams[id] || typeof state.exploreParams[id] !== 'object') {
        state.exploreParams[id] = fresh[id];
      }
    }
  }
  if (typeof state.exploreMenuOpen !== 'boolean') state.exploreMenuOpen = false;
  if (state.exploreChipParam === undefined) state.exploreChipParam = null;
  if (state.exploreScope === undefined) state.exploreScope = null;
  if (!Array.isArray(state.exploreSongs)) state.exploreSongs = [];
  if (!Array.isArray(state.exploreReleases)) state.exploreReleases = [];
  if (state.exploreDotPin === undefined) state.exploreDotPin = null;
  if (!Number.isFinite(Number(state.exploreEvSel))) state.exploreEvSel = 0;
  if (!state.exploreAudPersona) state.exploreAudPersona = 'all';
  if (state.exploreAudGeoPlat === undefined) state.exploreAudGeoPlat = null;
  if (state.exploreAudGeoMode !== 'movement') state.exploreAudGeoMode = 'latest';
  // 2026-09-24 optimize-16 (U5 item 34b) — the Audience section tab.
  if (AUD_TAB_IDS.indexOf(state.exploreAudTab) < 0) state.exploreAudTab = 'growth';
  // S9 · U5 — the Compare slice. `ensureCompareState` is idempotent and never
  // discards a selection already made, so seeding it on every route load is
  // free and a stored/partial slice from an older shape self-repairs.
  state.exploreCmp = ensureCompareState(state.exploreCmp);
  return state;
}

/** Close both anchored popovers. Returns true when something actually closed. */
function closeQuestionPopovers(state) {
  const was = !!state.exploreMenuOpen || state.exploreChipParam != null;
  state.exploreMenuOpen = false;
  state.exploreChipParam = null;
  return was;
}

// EXPLORE-REFINED.html:1875 — `document.getElementById('canvas').scrollTop = 0`
// after an "ask why →" jump. Same posture as _scrollToTopAfterModeSwitch: the
// shell's own scroll restore runs during the render this follows, so the reset
// is deferred past it.
function _scrollCanvasToTop() {
  if (typeof document === 'undefined') return;
  const apply = () => {
    // Scroll K (2026-09-24): the canvas flows into `main.content` now, so the
    // plane is what returns to the top (the canvas reset stays for Compare).
    const el = document.querySelector('.xcanvas');
    if (el) el.scrollTop = 0;
    const plane = document.querySelector('.content');
    if (plane) plane.scrollTop = 0;
  };
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => requestAnimationFrame(apply));
  else apply();
}

// ── Escape, and the focus return ────────────────────────────────────────────
//
// app.js owns the global Escape cascade and is NOT in this unit's writable
// list, so the two anchored popovers bind their own keydown listener here —
// the same idempotent, document-level, no-op-without-a-DOM pattern
// initMarkerLink() and components/popover.js's initPopover() already use.
//
// The listener is bound in the CAPTURE phase and consumes the event only when
// one of the two is actually open, so it can never swallow an Escape meant for
// a drawer, the Lens, or Meeting Mode. Focus returns to the trigger that
// opened the popover, per this unit's acceptance (d).
let _escapeBound = false;
let _chassisState = null;

export function initQuestionBarKeys() {
  if (_escapeBound) return;
  if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') return;
  _escapeBound = true;
  document.addEventListener('keydown', (event) => {
    if (!event || event.key !== 'Escape') return;
    const state = _chassisState;
    if (!state) return;
    // A layer on the focus stack that is not inside this screen (a confirm,
    // an open list from the question bar) owns this Escape (ruling R71).
    if (layerAbove(document.querySelector('.expl-chassis'))) return;
    const wasParam = state.exploreChipParam;
    const wasMenu = !!state.exploreMenuOpen;
    // W6 fix (A3-3): EXPLORE-REFINED.html:1417-1424 gives Escape THREE jobs —
    // close the question bar, close the chip popover, and
    // `if(dotPin!==null){ dotPin=null; clearDot(); }`. The port carried only the
    // first two, so a pinned outlier dot was only releasable by re-clicking it
    // and Escape was a dead key on the pinned state. The pin is the LAST rung of
    // this handler's cascade (the artifact clears all three at once; the port's
    // whatever-is-on-top-consumes-Escape posture is D-U50-4's recorded shape and
    // is kept) — with no popover open, Escape releases the pin.
    const wasPin = state.exploreDotPin;
    // S9 · U5 — the Compare picker is the TOPMOST thing this screen can have
    // open (an overlay slide-over above the canvas), so it consumes Escape
    // before the question bar's own cascade, per the whatever-is-on-top rule
    // this handler already follows. Focus return is the tray's own "Choose…"
    // button, which is the control that opened it.
    // S9 final-QA P1-1 — the Report Edit-sections catalog is the OTHER
    // route-overlay this screen can have open, and like the picker below it is
    // the topmost thing on its segment. The two are mutually exclusive (one
    // segment renders at a time), so the order between them is arbitrary; both
    // sit ABOVE the question bar's cascade, which is what matters. Focus
    // returns to "Edit sections", the control that opened it.
    if (closeReportCatalog(state)) {
      event.preventDefault();
      event.stopPropagation();
      if (typeof state._render === 'function') state._render();
      const backToEdit = () => {
        const el = document.querySelector('.expl-chassis [data-action="x-rpt-edit-open"]');
        if (el && typeof el.focus === 'function') el.focus();
      };
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(backToEdit);
      else backToEdit();
      return;
    }
    // 10.6a item 1 — the compare SENTENCE's word popover is the second thing
    // `closeComparePicker` can close (the picker still wins when both are
    // open), so which control focus returns to is decided BEFORE the close:
    // sending focus to the tray after dismissing the sentence's own menu would
    // strand the keyboard reader two controls away from where they were.
    const cmpWasModePop = !!(state.exploreCmp && state.exploreCmp.pickerOpen !== true
      && state.exploreCmp.modePop === true);
    if (closeComparePicker(state)) {
      event.preventDefault();
      event.stopPropagation();
      if (typeof state._render === 'function') state._render();
      const backToTray = () => {
        const el = document.querySelector('.expl-chassis [data-action="'
          + (cmpWasModePop ? 'x-cmp-modepop' : 'x-cmp-picker-open') + '"]');
        if (el && typeof el.focus === 'function') el.focus();
      };
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(backToTray);
      else backToTray();
      return;
    }
    if (!wasMenu && wasParam == null && wasPin == null) return;
    // The chip popover sits INSIDE the open question bar; whatever is on top
    // consumes Escape first, exactly as the shell's own cascade does.
    if (wasParam != null) state.exploreChipParam = null;
    else if (wasMenu) state.exploreMenuOpen = false;
    else state.exploreDotPin = null;
    event.preventDefault();
    event.stopPropagation();
    if (typeof state._render === 'function') state._render();
    // The menu's trigger is the CARET BUTTON, not the field div: the field
    // carries the same `data-action` (EXPLORE-REFINED.html:412 draws the whole
    // field as the pointer target) but has no `tabindex` (D-U50-4), so a bare
    // `[data-action="toggle-menu"]` selector matches the div first in document
    // order and `.focus()` on it is a silent no-op — focus would be lost to
    // <body> after the re-render. `.xq-caret` is the real button.
    // The released dot is its own trigger (outliers.js:268 emits
    // `[data-action="dot"][data-idx]`), so focus returns to the dot the user
    // just unpinned rather than to <body> after the repaint.
    const sel = wasParam != null
      ? '.expl-chassis [data-action="chip"][data-param="' + String(wasParam).replace(/["\\]/g, '') + '"]'
      : wasMenu
        ? '.expl-chassis [data-action="toggle-menu"].xq-caret'
        : '[data-action="dot"][data-idx="' + String(wasPin).replace(/["\\]/g, '') + '"]';
    const back = () => {
      const el = document.querySelector(sel);
      if (el && typeof el.focus === 'function') el.focus();
    };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(back);
    else back();
  }, true);
}

initQuestionBarKeys();

// ── A220 — outside click closes the question bar / chip popover ────────────
//
// The Escape handler above (initQuestionBarKeys) was the only dismissal path:
// a click on the page background left both `#qmenu` and `#chippop` open over
// the content. Bound in the CAPTURE phase, same as the keydown listener,
// so it runs before the delegated `[data-action]` dispatcher and never fights
// an internal click that's about to toggle the same state itself (a click
// WITH a `[data-action]` ancestor — including the very chip that opened the
// popover, or a `chipset` row that already closes it on selection — is left
// alone here; only a click with NO `[data-action]` ancestor at all closes).
let _outsideClickBound = false;

export function initQuestionBarOutsideClick() {
  if (_outsideClickBound) return;
  if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') return;
  _outsideClickBound = true;
  document.addEventListener('click', (event) => {
    const state = _chassisState;
    if (!state) return;
    if (!state.exploreMenuOpen && state.exploreChipParam == null) return;
    const target = event && event.target;
    if (target && typeof target.closest === 'function' && target.closest('[data-action]')) return;
    if (!closeQuestionPopovers(state)) return;
    if (typeof state._render === 'function') state._render();
  }, true);
}

initQuestionBarOutsideClick();

// ── A221 — anchor the chip popover to the CHIP that opened it ──────────────
//
// D-U50-1 (recorded): `renderChipPop` is a pure string render and cannot
// measure the DOM, so `.xq-chippop`'s CSS anchors it under the FIELD's left
// edge (20-explore.css) rather than under the clicked chip — which put the
// popover up to ~160px from the word it edits and let it cover the scope row
// beneath. The renderer still cannot measure at render time, but a HANDLER
// can, once the fresh markup has painted: this measures the open chip
// against `.xq-bar` and writes the popover's `left` as an inline style. Same
// double-rAF deferral `_scrollCanvasToTop` uses (this file, above) and for
// the same reason — the shell's own post-render passes run during this
// repaint too, so a synchronous read here could race them.
function _positionChipPop() {
  if (typeof document === 'undefined' || typeof requestAnimationFrame !== 'function') return;
  const apply = () => {
    // `.xq-bar.open` is tied to the FAMILY MENU only (renderQuestionBar's
    // `menuOpen`), not to a chip popover being open — `chip` and
    // `toggle-menu` are mutually exclusive (each closes the other), so a
    // chip popover is frequently open while `.xq-bar` carries no `.open`
    // class at all. Anchor off `.xq-chippop` itself, which exists exactly
    // when a chip popover is rendered, regardless of that class.
    const pop = document.querySelector('.expl-chassis .xq-chippop');
    const bar = pop && pop.closest('.xq-bar');
    const chip = bar && bar.querySelector('.xq-field [data-action="chip"][aria-expanded="true"]');
    if (!bar || !pop || !chip) return;
    const barRect = bar.getBoundingClientRect();
    const chipRect = chip.getBoundingClientRect();
    const maxLeft = Math.max(0, barRect.width - pop.offsetWidth);
    const left = Math.max(0, Math.min(chipRect.left - barRect.left, maxLeft));
    pop.style.left = `${left}px`;
    // ── B256 (POLISH ITER-1 FIX PASS) · THE GAP AND THE AIM ────────────────
    //
    // The CSS default `top: calc(100% + 6px)` is measured from the FIELD's
    // bottom, which is 13px of field padding + 1px of border below the chip:
    // measured 20px from the chip's bottom edge to the popover's top at 1920,
    // exactly the number B256 cites. The 6px system gap is a gap from the
    // TRIGGER, and since this handler is already holding the chip's rect it
    // can state it honestly instead of inheriting the field's padding.
    //
    // `--beak-pos` is the same contract the `[data-beak]` recipe uses
    // everywhere else (96-glass.css, popover.js): the trigger's centre
    // expressed in the surface's own coordinate space. Without it the beak
    // took the fixed 24px default and aimed 17px off the centre of "90 days"
    // and 53px off the centre of "streams gained" — inside the chip by luck,
    // not by construction.
    pop.style.top = `${Math.round(chipRect.bottom - barRect.top + 6)}px`;
    pop.style.setProperty(
      '--beak-pos',
      `${Math.round(chipRect.left + chipRect.width / 2 - (barRect.left + left))}px`,
    );
  };
  requestAnimationFrame(() => requestAnimationFrame(apply));
}

// ═══════════════════════════════════════════════════════════════════════════
// U17 (optimize-16, 2026-09-24) · ASK — the question-first seat.
//
// `state.exploreAsk` (ask-view.js `askSlice` documents the shape):
//   view    'home' (the landing) | 'answer' (a question's answer frame)
//   family  the family Ask last SHOWED — compared with `exploreFamily` on load
//           to spot an outside writer (router rehome, drill frame, boot hash)
//   text    the free-text draft · interp  its read-back (ask.js matchIntent)
//   focus   a release the question named · sel  the Compare selection
// ═══════════════════════════════════════════════════════════════════════════

/** Seed/repair the Ask slice. Idempotent. */
export function ensureAskState(state) {
  if (!state) return null;
  const a = askSlice(state.exploreAsk);
  if (!a.family) a.family = state.exploreFamily || DEFAULT_FAMILY;
  state.exploreAsk = a;
  return a;
}

function setAsk(ctx, patch) {
  ctx.exploreAsk = { ...ensureAskState(ctx), ...patch };
  return ctx.exploreAsk;
}

/**
 * The outside-writer check (see the slice note above). A family chosen by
 * something other than Ask is a question already asked, so it opens as an
 * answer; Ask's own writers always keep `ask.family` in step, so this never
 * fires on their account.
 */
export function syncAskWithFamily(state) {
  const a = ensureAskState(state);
  if (!a || !isFamily(state.exploreFamily)) return a;
  if (state.exploreFamily !== a.family) {
    state.exploreAsk = {
      ...a, view: 'answer', family: state.exploreFamily, interp: null, focus: null, redirectedFrom: null,
    };
  }
  return state.exploreAsk;
}

/** The families whose answers feed the landing's suggestion teasers. */
const ASK_SOURCE_FAMILIES = Object.freeze(['growth', 'timing', 'outliers', 'pitching', 'geo']);

/**
 * ensureAskSources(state) — the landing's reads: five family payloads (each
 * cached on `state.explore.families`, so opening a suggestion afterwards costs
 * no read at all) and the findings roster (Today's own cached single-flight).
 * `state.explore.askSources` goes null → 'loading' → 'ready'.
 */
export async function ensureAskSources(state) {
  const accountId = state && state.activeArtistId;
  if (!accountId || !state.explore) return;
  if (state.explore.askSources === 'loading' || state.explore.askSources === 'ready') return;
  state.explore.askSources = 'loading';
  const jobs = ASK_SOURCE_FAMILIES.map((f) => ensureFamilyPayload(state, f).catch(() => {}));
  jobs.push(loadFindingsVM(accountId).then((vm) => {
    if (state.activeArtistId === accountId && state.explore) state.explore.findings = vm;
  }).catch(() => {}));
  // The Questions library's stored-data rows (questions/loaders.js), read
  // through the shared ask cache so the answer sheet reuses them.
  state.explore.questions = questionSources(state);
  jobs.push(ensureAllQuestions(state).catch(() => {}));
  await Promise.all(jobs);
  if (state.activeArtistId !== accountId || !state.explore) return;
  state.explore.questions = questionSources(state);
  state.explore.askSources = 'ready';
}

/** The reads Compare's "Start from a suggestion" cards are built from. */
export async function ensureCompareStarters(state) {
  if (!state || !state.activeArtistId || !state.explore) return;
  await Promise.all(['growth', 'outliers', 'crossplat'].map((f) => ensureFamilyPayload(state, f).catch(() => {})));
}

// 2026-09-24 optimize-16 Scroll K: the Ask seat no longer scrolls on its own
// — it flows into `main.content`, the one scroll plane — so "to the top" is
// the plane's top.
function _scrollAskToTop() {
  if (typeof document === 'undefined') return;
  const apply = () => {
    const el = document.querySelector('.content');
    if (el) el.scrollTop = 0;
  };
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => requestAnimationFrame(apply));
  else apply();
}

function _lists(ctx) {
  return {
    songs: Array.isArray(ctx.exploreSongs) ? ctx.exploreSongs : [],
    releases: Array.isArray(ctx.exploreReleases) ? ctx.exploreReleases : [],
  };
}

/** Put a question's chips in place (defaults + the legal part of `params`). */
function _applyQuestion(ctx, family, params) {
  ensureChassisState(ctx);
  const clean = legalParams(family, params, _lists(ctx));
  ctx.exploreFamily = family;
  ctx.exploreParams = { ...ctx.exploreParams, [family]: { ...defaultParams()[family], ...clean } };
  ctx.exploreEvSel = 0;
  ctx.exploreDotPin = null;
  closeQuestionPopovers(ctx);
}

function _fetchThenRepaint(ctx, family) {
  ensureFamilyPayload(ctx, family)
    .then(() => { if (ctx.exploreFamily === family) repaint(ctx); })
    .catch(() => { /* the body renders its own typed-absent block */ });
}

/** Open a question as an ANSWER. `focus` is a release the question named. */
export function openQuestion(ctx, { family, params, focus = null }) {
  if (!isFamily(family)) return false;
  _applyQuestion(ctx, family, params);
  setAsk(ctx, { view: 'answer', family, focus, interp: null, redirectedFrom: null });
  repaint(ctx);
  _fetchThenRepaint(ctx, family);
  // The focus panel reads the growth ranking for the named release.
  if (focus && family !== 'growth') _fetchThenRepaint(ctx, 'growth');
  _scrollAskToTop();
  return true;
}

/** Send a selection to Compare, prefilled, and switch to it. */
export function goCompare(ctx, mode, ids) {
  if (mode !== 'posts' && mode !== 'releases') return false;
  const list = (Array.isArray(ids) ? ids : []).map(String).slice(0, MAX_SUBJECTS);
  if (list.length < ASK_SEL_MIN) return false;
  const c = ensureCompareState(ctx.exploreCmp);
  ctx.exploreCmp = {
    ...c, mode, subjects: { ...c.subjects, [mode]: list },
    pickerOpen: false, modePop: false, query: '', expanded: [],
  };
  ctx.exploreSeg = 'compare';
  closeQuestionPopovers(ctx);
  repaint(ctx);
  ensureComparePayload(ctx)
    .then(() => { if (ctx.exploreSeg === 'compare') repaint(ctx); })
    .catch(() => { /* every loader is null-honest; the panels say so */ });
  return true;
}

function _parseParams(raw) {
  if (typeof raw !== 'string' || !raw) return {};
  try {
    const v = JSON.parse(raw);
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch (_) {
    return {};
  }
}

/** Read the free-text box: the stored draft, or the live field as a fallback. */
function _askText(target, ctx) {
  const a = ensureAskState(ctx);
  let text = a.text;
  if (!text && target && typeof target.closest === 'function') {
    const field = target.closest('.xask-field');
    const input = field && field.querySelector ? field.querySelector('.xask-input') : null;
    if (input && typeof input.value === 'string') text = input.value;
  }
  return String(text || '').trim();
}

/** Match the typed question and show its read-back (never answers directly). */
export function submitAsk(ctx, text) {
  const t = String(text || '').trim();
  if (!t) return;
  const res = matchIntent(t, _lists(ctx));
  if (res.ok && res.family) {
    _applyQuestion(ctx, res.family, res.params);
    setAsk(ctx, { text: t, interp: res, focus: res.focus || null, family: res.family });
    // Read ahead so "Answer this" is instant.
    ensureFamilyPayload(ctx, res.family).catch(() => {});
    if (res.focus && res.family !== 'growth') ensureFamilyPayload(ctx, 'growth').catch(() => {});
  } else {
    setAsk(ctx, { text: t, interp: res, focus: null });
  }
  repaint(ctx);
}

export const askActions = {
  'x-ask-open': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const ds = (target && target.dataset) || {};
    const family = ds.family;
    if (!isFamily(family)) return;
    openQuestion(ctx, {
      family,
      params: _parseParams(ds.params),
      focus: ds.focus ? { kind: 'release', title: String(ds.focus) } : null,
    });
  },

  'x-ask-home': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    setAsk(ctx, {
      view: 'home', interp: null, focus: null, sel: emptySel(), redirectedFrom: null,
      family: ctx.exploreFamily,
    });
    closeQuestionPopovers(ctx);
    repaint(ctx);
    ensureAskSources(ctx)
      .then(() => { if (askSlice(ctx.exploreAsk).view === 'home') repaint(ctx); })
      .catch(() => { /* the landing states its own absence */ });
    _scrollAskToTop();
  },

  // Persists SILENTLY (no repaint) so the field never loses focus mid-type —
  // the same posture x-inv-save-name takes.
  'x-ask-text': (target, ctx, eventType) => {
    if (eventType && eventType !== 'input' && eventType !== 'change') return;
    const a = ensureAskState(ctx);
    a.text = target && target.value != null ? String(target.value).slice(0, 200) : '';
  },

  'x-ask-submit': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    submitAsk(ctx, _askText(target, ctx));
  },

  'x-ask-answer': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const a = ensureAskState(ctx);
    const it = a.interp;
    if (!it || !it.ok) return;
    if (it.seg === 'compare' && it.compare) {
      setAsk(ctx, { interp: null });
      goCompare(ctx, it.compare.mode, it.compare.ids);
      return;
    }
    const family = isFamily(ctx.exploreFamily) ? ctx.exploreFamily : DEFAULT_FAMILY;
    setAsk(ctx, { view: 'answer', family, interp: null });
    closeQuestionPopovers(ctx);
    repaint(ctx);
    _fetchThenRepaint(ctx, family);
    _scrollAskToTop();
  },

  'x-ask-interp-clear': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    setAsk(ctx, { interp: null, focus: null });
    closeQuestionPopovers(ctx);
    repaint(ctx);
  },

  'x-ask-focus-clear': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    setAsk(ctx, { focus: null });
    repaint(ctx);
  },

  'x-ask-sel': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    if (target && target.getAttribute && target.getAttribute('aria-disabled') === 'true') return;
    const ds = (target && target.dataset) || {};
    if (!ds.id) return;
    const a = ensureAskState(ctx);
    setAsk(ctx, { sel: toggleSel(a.sel, ds.kind, ds.id, ds.label) });
    repaint(ctx);
  },

  'x-ask-sel-clear': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    setAsk(ctx, { sel: emptySel() });
    repaint(ctx);
  },

  'x-ask-compare': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const s = ensureSel(ensureAskState(ctx).sel);
    if (s.ids.length < ASK_SEL_MIN) return;
    goCompare(ctx, s.kind, s.ids);
  },
};

// Enter in the Ask field submits (the delegated dispatcher carries click,
// input and change only). Document-level, idempotent, no-op without a DOM —
// the same posture as initQuestionBarKeys above.
let _askKeysBound = false;
export function initAskKeys() {
  if (_askKeysBound) return;
  if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') return;
  _askKeysBound = true;
  document.addEventListener('keydown', (event) => {
    if (!event || event.key !== 'Enter' || event.isComposing) return;
    const t = event.target;
    if (!t || typeof t.matches !== 'function' || !t.matches('.xask-input')) return;
    const state = _chassisState;
    if (!state) return;
    event.preventDefault();
    const a = ensureAskState(state);
    a.text = String(t.value || '').slice(0, 200);
    submitAsk(state, a.text);
  });
}

initAskKeys();

/** The ten chassis actions. Registered route-scoped by index.js. */
export const chassisActions = {
  // 1 · a-seg — EXPLORE-REFINED.html:1867 `setSeg(a.dataset.v)`.
  'a-seg': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const v = target && target.dataset ? target.dataset.v : null;
    // A disabled seat (Compare/Report) never carries `data-action="a-seg"`
    // (question-bar.js's `renderSegments`), so this branch is unreachable
    // from the rendered DOM today — kept as the second, independent check
    // (isSegmentEnabled, not just isSegment) so a future caller of this
    // action cannot silently navigate onto an unbuilt segment.
    if (!isSegment(v) || !isSegmentEnabled(v)) return;
    ensureChassisState(ctx);
    if (ctx.exploreSeg === v) return;
    ctx.exploreSeg = v;
    closeQuestionPopovers(ctx);
    repaint(ctx);
    // S9 · U5: `a-seg` repaints WITHOUT re-entering load(), so the Compare
    // segment's own reads are fired here — the same posture `pick` takes for a
    // family body. Not awaited: the panels paint their own "has not landed"
    // block for the frame the reads are in flight, then this repaints.
    if (v === 'compare') {
      ensureCompareStarters(ctx)
        .then(() => { if (ctx.exploreSeg === 'compare') repaint(ctx); })
        .catch(() => { /* the starter cards state their own absence */ });
      ensureComparePayload(ctx)
        .then(() => { if (ctx.exploreSeg === 'compare') repaint(ctx); })
        .catch(() => { /* every loader is null-honest; the rail says so */ });
    }
    if (v === 'investigations' && askSlice(ctx.exploreAsk).view === 'home') {
      ensureAskSources(ctx)
        .then(() => { if (ctx.exploreSeg === 'investigations') repaint(ctx); })
        .catch(() => { /* the landing states its own absence */ });
    }
    // S9 · U10 — the Report segment's own read, on the same terms.
    if (v === 'report') {
      ensureReportPayload(ctx)
        .then(() => { if (ctx.exploreSeg === 'report') repaint(ctx); })
        .catch(() => { /* composeDocument is null-honest; the pane says so */ });
    }
  },

  // 2 · toggle-menu — :1397. Opening the family menu closes the chip popover.
  'toggle-menu': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    ensureChassisState(ctx);
    ctx.exploreChipParam = null;
    ctx.exploreMenuOpen = !ctx.exploreMenuOpen;
    repaint(ctx);
  },

  // 3 · pick — :1399. `cur=…; evSel=0; qbar.classList.remove('open'); render()`.
  pick: (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const id = target && target.dataset ? target.dataset.id : null;
    if (!isFamily(id)) return;
    ensureChassisState(ctx);
    ctx.exploreFamily = id;
    ctx.exploreEvSel = 0;
    ctx.exploreDotPin = null;
    closeQuestionPopovers(ctx);
    // U17 — Ask follows the pick. On the answer page it answers the new
    // question; inside the landing's read-back card it stays a PROPOSAL until
    // "Answer this" (the card renders whichever family is current).
    {
      const ask = askSlice(ctx.exploreAsk);
      ctx.exploreAsk = { ...ask, family: id, focus: null };
    }
    repaint(ctx);
    // W1c stack FIX (finding 2): `pick` is the ONLY control that changes which
    // family body is on screen, and it repaints WITHOUT re-entering load()
    // (the artifact's own `render()`), so the newly selected family's read is
    // fired here. Not awaited — the body paints its "has not been read yet"
    // block for the one frame the read is in flight, then this repaints with
    // the real payload. A second pick back to an already-read family is a
    // no-op inside ensureFamilyPayload, so toggling between two families never
    // re-fetches either.
    ensureFamilyPayload(ctx, id)
      .then(() => { if (ctx.exploreFamily === id) repaint(ctx); })
      .catch(() => { /* the body renders its own typed-absent block */ });
  },

  // 4 · chip — :1396. Opening a chip popover closes the family menu.
  chip: (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const param = target && target.dataset ? target.dataset.param : null;
    if (!param) return;
    ensureChassisState(ctx);
    ctx.exploreMenuOpen = false;
    ctx.exploreChipParam = ctx.exploreChipParam === param ? null : param;
    repaint(ctx);
    // A221 — only when OPENING: a close needs no position write.
    if (ctx.exploreChipParam != null) _positionChipPop();
  },

  // 5 · chipset — :1398. `if(a.dataset.dis) return;` — a disabled option is
  // rendered, reachable and inert; it never moves the selection. chips.js
  // emits a disabled row as an `aria-disabled` <span> carrying its reason, so
  // this guard is belt-and-braces on top of a control that is already not a
  // button.
  chipset: (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const ds = (target && target.dataset) || {};
    if (ds.dis || (target && target.getAttribute && target.getAttribute('aria-disabled') === 'true')) return;
    const param = ds.param;
    const v = ds.v;
    if (!param || v == null) return;
    ensureChassisState(ctx);
    const cur = ctx.exploreFamily;
    const fam = CHIPS[cur];
    if (!fam || !fam[param]) return;
    const legal = paramOptions(cur, param, {
      songs: ctx.exploreSongs || [], releases: ctx.exploreReleases || [],
    })
      .filter((o) => !o.disabled)
      .map((o) => String(o.v));
    if (legal.indexOf(String(v)) < 0) return;
    ctx.exploreParams = {
      ...ctx.exploreParams,
      [cur]: { ...ctx.exploreParams[cur], [param]: v },
    };
    ctx.exploreChipParam = null;
    ctx.exploreMenuOpen = false;
    repaint(ctx);
  },

  // 6 · dot — :1401-1405. Pin/unpin an outlier dot. The dots themselves are
  // U-51's `cOutliers` body; the PIN is chassis state so it survives the
  // re-render the family body triggers (that unit's acceptance (b)).
  dot: (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const raw = target && target.dataset ? target.dataset.idx : null;
    const i = Number(raw);
    if (!Number.isFinite(i)) return;
    ensureChassisState(ctx);
    ctx.exploreDotPin = ctx.exploreDotPin === i ? null : i;
    closeQuestionPopovers(ctx);
    repaint(ctx);
  },

  // 7 · ev — :1400. Select a timing event pin.
  //
  // CURRENTLY UNEMITTED (2026-08-27): the timing family was rebuilt around the
  // potential-drivers read and no longer draws a listener line with selectable
  // event pins, so nothing on any surface renders `data-action="ev"`. The verb
  // and its `exploreEvSel` chassis slot are left in place rather than removed in
  // the same wave that rebuilt the family — deleting chassis state is a separate,
  // sweepable change, and a handler with no emitter is inert, not wrong.
  ev: (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const i = Number(target && target.dataset ? target.dataset.i : null);
    if (!Number.isFinite(i)) return;
    ensureChassisState(ctx);
    ctx.exploreEvSel = i;
    repaint(ctx);
  },

  // ── Saved investigations (migration 047) — the evidence rail's block 5 ────
  //
  // Route-scoped like the rest of the chassis verbs. Six verbs and no more: open
  // the name form, type, confirm, cancel, open a saved question, remove one.
  // There is deliberately NO "save silently under a generated name" path — a
  // saved question the reader did not name is one they cannot find again.

  'x-inv-save-open': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const st = ensureSavedInvState(ctx);
    st.formOpen = true;
    st.error = null;
    // Seeded with the question sentence so the default name describes the
    // question rather than being blank — still fully editable, and still
    // required (confirm stays disabled on an empty field).
    if (!st.draft) {
      const family = isFamily(ctx.exploreFamily) ? ctx.exploreFamily : DEFAULT_FAMILY;
      st.draft = questionSentenceText(ctx, family, ctx.exploreParams || defaultParams()).slice(0, 120);
    }
    repaint(ctx);
  },

  'x-inv-save-cancel': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const st = ensureSavedInvState(ctx);
    st.formOpen = false;
    st.draft = '';
    st.error = null;
    repaint(ctx);
  },

  // Persists SILENTLY into state (no repaint) so the field never loses focus
  // mid-edit — the same posture Today's goal form uses for its text inputs.
  'x-inv-save-name': (target, ctx, eventType) => {
    if (eventType && eventType !== 'input' && eventType !== 'change') return;
    const st = ensureSavedInvState(ctx);
    const next = target && target.value != null ? String(target.value) : '';
    const wasEmpty = !st.draft.trim();
    st.draft = next;
    st.error = null;
    // The confirm button's disabled state flips on the empty↔non-empty edge and
    // only there, so the repaint cost is one per edge rather than one per keystroke.
    if (wasEmpty !== !next.trim()) repaint(ctx);
  },

  'x-inv-save-confirm': async (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const st = ensureSavedInvState(ctx);
    if (st.busy) return; // guard double-submit
    const name = st.draft.trim();
    if (!name) return;
    if (!ctx.activeArtistId) {
      st.error = 'No artist is selected, so there is nowhere to save this question.';
      repaint(ctx);
      return;
    }
    st.busy = true;
    st.error = null;
    repaint(ctx);
    // Snapshot the initiating artist: the await below can outlive an artist
    // switch, and a completion for artist A must never clear B's draft, refresh
    // B's list, or toast A's success into B's context.
    const initiatingArtistId = ctx.activeArtistId;
    const res = await apiSaveInvestigation(initiatingArtistId, buildInvestigationPayload(ctx, name));
    st.busy = false;
    const stillHere = ctx.activeArtistId === initiatingArtistId;
    if (!res.ok) {
      // The duplicate-name case lands here with the store's own sentence. The
      // form stays OPEN with the draft intact so the name can be edited rather
      // than retyped. After a switch, leave the new artist's UI untouched.
      if (stillHere) {
        st.error = res.error;
        repaint(ctx);
      }
      return;
    }
    // Envelope invalidation is artist-safe either way: the board re-reads for
    // whichever artist is active next, so dropping the two saved-investigation
    // envelopes serves both the initiating workspace and the current one.
    invalidateWidgetsByTemplate(SAVED_INVESTIGATION_WIDGETS);
    if (!stillHere) return;
    st.formOpen = false;
    st.draft = '';
    await refreshSavedInvestigations(ctx);
    showToast('success', `Saved “${name}”. Pin it on Today to see the answer it returns.`);
    repaint(ctx);
  },

  'x-inv-open': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const id = target && target.dataset ? target.dataset.id : null;
    const st = ensureSavedInvState(ctx);
    const rec = id ? st.list.find((s) => s.id === id) : null;
    if (!rec) return;
    applySavedInvestigation(ctx, rec);
  },

  'x-inv-delete': async (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const id = target && target.dataset ? target.dataset.id : null;
    const st = ensureSavedInvState(ctx);
    const rec = id ? st.list.find((s) => s.id === id) : null;
    if (!rec || !ctx.activeArtistId) return;
    // Same artist-switch guard as the save path: the completion may land in a
    // different workspace than the one that initiated the delete.
    const initiatingArtistId = ctx.activeArtistId;
    const res = await apiDeleteInvestigation(initiatingArtistId, id);
    const stillHere = ctx.activeArtistId === initiatingArtistId;
    if (!res.ok) {
      if (stillHere) {
        st.error = res.error;
        repaint(ctx);
      }
      return;
    }
    invalidateWidgetsByTemplate(SAVED_INVESTIGATION_WIDGETS);
    if (!stillHere) return;
    await refreshSavedInvestigations(ctx);
    showToast('info', `Removed “${rec.name}”.`);
    repaint(ctx);
  },

  // 8 · a-persona — :1869. The Audience persona filter (U-53's chips).
  'a-persona': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const v = target && target.dataset ? target.dataset.v : null;
    if (!v) return;
    ensureChassisState(ctx);
    ctx.exploreAudPersona = v;
    repaint(ctx);
  },

  // 9 · a-geo — :1870. The Audience geo platform selector (U-53).
  'a-geo': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const v = target && target.dataset ? target.dataset.v : null;
    if (!v) return;
    ensureChassisState(ctx);
    ctx.exploreAudGeoPlat = v;
    repaint(ctx);
  },



  // 10 · a-askwhy — :1871-1877. The Audience → Investigations deep link:
  // set the family, APPLY THE PARAM PATCH, reset the event selection, switch
  // segment, put the canvas back at the top.
  'a-askwhy': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const k = target && target.dataset ? target.dataset.k : null;
    const m = k ? ASKWHY[k] : null;
    if (!m) return;
    ensureChassisState(ctx);
    ctx.exploreFamily = m.inv;
    ctx.exploreParams = {
      ...ctx.exploreParams,
      [m.inv]: { ...ctx.exploreParams[m.inv], ...m.patch },
    };
    ctx.exploreEvSel = 0;
    ctx.exploreDotPin = null;
    ctx.exploreSeg = 'investigations';
    // U17 — an "ask why" link is a question already asked: open its answer.
    ctx.exploreAsk = { ...askSlice(ctx.exploreAsk), view: 'answer', family: m.inv, interp: null, focus: null };
    closeQuestionPopovers(ctx);
    repaint(ctx);
    // W1c stack FIX (finding 2): the ask-why deep link lands on a family the
    // route load may never have read (it changes the family without re-entering
    // load(), exactly like `pick`), so it fires the same idempotent read.
    ensureFamilyPayload(ctx, m.inv)
      .then(() => { if (ctx.exploreFamily === m.inv) repaint(ctx); })
      .catch(() => { /* the body renders its own typed-absent block */ });
    _scrollCanvasToTop();
  },
};

/**
 * The flat (globally-registered) action map — now EMPTY, deliberately.
 *
 * S9 · U1 (excision), §2.4: all 20 `explore-*` actions that lived here are
 * DELETED. They drove the series builder — the metric picker
 * (`explore-toggle-metric`, `explore-series-picker-toggle`,
 * `explore-series-remove`), the platform chips
 * (`explore-toggle-platform`), the period + normalization rail
 * (`explore-set-range`, `explore-set-group`, `explore-set-normalization`),
 * the starter presets (`explore-preset-apply`), the localStorage saved views
 * and their pins (`explore-save-open`/`-cancel`/`-name`/`-confirm`,
 * `explore-saved-apply`/`-delete`/`-pin-toggle`), the canvas mode switcher
 * (`explore-set-mode`), the overlay-budget override
 * (`explore-overlay-force`), the ranked-metric pick
 * (`explore-set-ranked-metric`), and the correlation heat-matrix lag pair
 * (`explore-corr-cell-apply`/`-reset`).
 *
 * Every one of them was UNREACHABLE: FR-14 deleted the builder body from
 * view.js, so no rendered element has emitted any of these `data-action`
 * names since. The dispositions are §2.3's — the mode switcher dissolves into
 * subjects (E-1), the heat matrix and lag shift are superseded by the timing
 * family's spoken `lag` chip, and saved views/pins are superseded by SQLite
 * investigations (migration 047), whose live actions are the `x-inv-*` set in
 * `routeActions` below.
 *
 * The export itself stays so index.js's `registerActions(actions)` call site
 * is unchanged and this screen keeps a place to register a genuinely global
 * verb should it ever need one.
 */
export const actions = {};

// S9 · U1: `routeActions['compare-pin']` is DELETED with the builder. It read
// `ctx.explore.chartSeries` — the array the retired legend row rendered from —
// to snapshot the exact series the user was looking at; that array has no
// producer since the trendsHub load left, and no Explore surface emits
// `data-action="compare-pin"` any more (grep: zero hits under screens/explore).
// A handler that can only resolve `undefined` is a dead control, so it goes
// rather than staying as an inert route-scoped shadow. Music and Timeline keep
// their own `compare-pin` registrations, unaffected — see core/events.js's
// header for why that verb is route-scoped in the first place.
export const routeActions = {
  // S9 · U5: the Compare segment's eleven `x-cmp-*` verbs. Route-scoped alongside
  // the chassis verbs, and PREFIXED — the shell already owns a global
  // `compare-toggle`/`-unpin`/`-clear` set (the W-INT-4 compare tray) that a
  // bare name here would have collided with. See compare/actions.js's header.
  ...compareActions,
  // S9 · U10: the Report segment's `x-rpt-*` verbs. Prefixed for the same
  // reason Compare's are — `save`, `remove`, `toggle` and `export-download` are
  // names other screens already own in the flat global map.
  ...reportActions,
  // U17: the Ask verbs (`x-ask-*`), prefixed like Compare's and Report's.
  ...askActions,
  // U-50: the ten chassis verbs, route-scoped rather than flat because `chip`
  // `pick` `dot` `ev` `chipset` `toggle-menu` are generic single words and must
  // never sit in the global map, where the last screen to import at boot would
  // silently win (core/events.js's header comment).
  ...chassisActions,
};
