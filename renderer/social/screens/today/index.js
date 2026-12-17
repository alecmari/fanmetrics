// screens/today/index.js — V5 Today: THE CUSTOMIZABLE WIDGET BOARD.
//
// Today is the boot default/landing route (profile.js MODE_CONFIGS.artist
// .landingRoute) and the first tab pill in the island chrome (layout/shell.js
// NAV_ITEMS) — both already wired; this module registers the route's
// render/load and its route-scoped verb set.
//
// ═══════════════════════════════════════════════════════════════════════════
// U-90 (W4) · THE TODAY SWAP — executed per U20-SWAP-RECIPE.md §5
// ═══════════════════════════════════════════════════════════════════════════
//
// U-20 built the board COMPLETE and parked it at a temporary route,
// 'today-board', because the briefing Today it replaces was pinned by eleven
// test files and `tests/**` was not U-20's lane (stop condition S7). This unit
// executes the recipe U-20 wrote: the board's registrations are renamed onto
// 'today', and the briefing Today is DELETED — its registerScreen('today')
// block and subbar() hook here, its SECTIONS/DEFAULT_SECTION/_setTodaySection/
// routeActions/load in handlers.js, renderTodayView in view.js, the three
// section bodies (goals.js · signals.js · briefing.js) and loadTodayVM in
// adapters/today-adapter.js. U-91 transcribes the eleven pinning test files in
// the same commit. This is the same strangler shape the codebase already used
// for S4-U2 (dashboard→today), S5-M4 (three routes→music) and S6-C5
// (posts→content): build and register the new surface first, retire the old one
// in the commit that also moves its gates.
//
// WHAT SURVIVES THE DELETION, AND WHY. handlers.js's `actions` map is KEPT
// whole — the goal write-flow (goal-create-open/-cancel/-form-field/-form-submit/
// -archive), the two Explore descend-drills (today-open-mover/today-open-pin,
// which adapters/drill.js, core/nav-index.js and components/command-palette.js
// all still reference by name) and today-refresh (still emitted by _ui.js,
// view.js and components/section-grammar.js). Deleting handlers whose only
// former emitters were the three retired section bodies would have thrown away
// the flow the goals WIDGET needs when its template lands (SD-U20-2).
//
// ── THE BOARD ROUTE ────────────────────────────────────────────────────────
import { registerActions, registerRouteActions } from '../../core/events.js';
import { registerScreen } from '../../core/screens.js';
import { registerIslandType } from '../../core/islands.js';
import { loadTodayBoardVM } from '../../adapters/today-adapter.js';
import { loadTodayBriefVM } from '../../adapters/today-brief-adapter.js';
import { createMemo, bridgeKey } from '../../core/vm-cache.js';
import { claimDatasetClockForPage, scopeDatasetClockToArtist } from '../../adapters/_shared/dataset-clock.js';
import { renderTodayBoardPage } from './view.js';
import { centralToday } from '../../adapters/event-calendar-adapter.js';
import { setDeskContext } from './desk-context.js';
import { primeDeskMarkers } from './desk-markers.js';
import { activeWorkspaceId, workspaces } from './workspace.js';
import './room-view.js';
// T11: the Unusual moves review sheet and its Today route actions.
import './unusual-review.js';
import {
  actions, boardActions, boardSnapshot, initBoard, mountBoard, beginWidgetData, repaintWidgetsByTemplate,
  closeGoalSheet, wireGoalSheetKeys,
} from './handlers.js';

// The GLOBAL action set (the goal write-flow, the two Explore descend-drills,
// today-refresh). Registered flat because every one of those names is
// dispatched from more than this route — see the header note on what survived.
registerActions(actions);
// Live look 2: Escape closes the goal sheet (handlers.js goalSheetKeys).
wireGoalSheetKeys();

// THE ONE POST-RENDER SEAM A SCREEN GETS WITHOUT EDITING app.js.
// `adoptIslands()` runs immediately after the `#app.innerHTML` swap and calls
// `onAdopt` for every `[data-island]` in the fresh DOM. The board carries NO
// freshness hash, so the freshly-rendered node always wins (R1) and the hook
// fires every pass — which is exactly what is needed: the pointer gesture must
// be re-bound to the new node, and the tray previews must be re-measured,
// after every render that puts a board on the page.
let _boardVm = null;
// 1.9 Plan D Task 13: the Central day for the page head (brief-view.js reads
// no clock). T11: read on every load and render, and on window focus.
let _today = null;
let _dayState = null;
let _dayWatched = false;

// One focus listener for the life of the window: when the Central day has
// moved since the head was drawn and Today is the page showing, redraw once.
function _watchDay(state) {
  _dayState = state || null;
  if (_dayWatched) return;
  const w = typeof window !== 'undefined' ? window : null;
  if (!w || typeof w.addEventListener !== 'function') return;
  _dayWatched = true;
  w.addEventListener('focus', () => {
    const day = centralToday();
    if (day === _today) return;
    _today = day;
    const s = _dayState;
    if (!s || (s.route != null && s.route !== 'today')) return;
    if (typeof s._render === 'function') s._render();
  });
}

// perf U2 — Today's two route reads, memoized (core/vm-cache.js createMemo:
// single-flight, then the last good result while the data epoch has not moved
// and it is younger than the TTL). Per artist for the board VM; the brief
// covers the whole roster, so it has one key. The widget lane is already
// retained per workspace by the board runtime (handlers.js syncWidgetData).
const _boardMemo = createMemo({ accept: (vm) => !!(vm && Array.isArray(vm.artists)) });
const _briefMemo = createMemo({ accept: (b) => !!(b && b.ok === true && !b.error) });

// A memo hit must leave the dataset clock exactly where loadTodayBoardVM's
// own run leaves it: claimed for this page, scoped to the resolved artist
// (today-adapter.js). Without this, another page's scope would survive a
// warm return to Today and its stamps would read the wrong artist's date.
function _api() { return typeof window !== 'undefined' ? window.api : null; }

function _loadBoardVM(asked) {
  // Keyed per bridge object too (critic U2-C5): a test's fresh fake, or a
  // reloaded preload, never gets another bridge's board.
  const key = `${bridgeKey(_api())}:${asked == null ? '' : String(asked)}`;
  let ran = false;
  return _boardMemo.get(key, () => { ran = true; return loadTodayBoardVM(asked); }).then((vm) => {
    if (!ran) {
      const ticket = claimDatasetClockForPage(asked != null ? String(asked) : null);
      scopeDatasetClockToArtist(vm && vm.activeArtistId != null ? String(vm.activeArtistId) : null, { owner: 'page', ticket });
    }
    return vm;
  });
}

registerIslandType('today-board', {
  onAdopt: () => { mountBoard(_boardVm); },
});

registerScreen('today', {
  // D4 — `ctx` is now threaded through (it used to be hardcoded `{}`, since
  // the briefing-era board read nothing off it). The one thing the page reads
  // from it today is the GLOBAL `coachMarksSeen` Set (ctx/build-ctx.js),
  // consumed by `firstRunTeammateCardHTML`'s dismiss check — already declared
  // global, so `ctxKeys` below needs no new entry for it.
  render: (state, ctx) => {
    _boardVm = state.todayBoard || null;
    // T11: the head's day is re-read on every render (a page left open past
    // midnight says the new day), and once more when the window regains focus.
    _today = centralToday();
    _watchDay(state);
    return renderTodayBoardPage(_boardVm, ctx || {}, { ...boardSnapshot(), today: _today });
  },
  load: async (state) => {
    // Live look 2: the goal sheet closes on leaving Today. A load that finds
    // the sheet open but not on the page came from another page (a load on
    // Today itself, with the sheet drawn, keeps it).
    if (state && state.goalFormOpen === true && typeof document !== 'undefined' && !document.querySelector('.goal-sheet')) {
      closeGoalSheet(state, { refocus: false, render: false });
    }
    // A101 — THE APP'S ACTIVE ARTIST IS THREADED IN. `state.activeArtistId` is
    // what the chrome workspace capsule writes (app.js's `select-artist`), and
    // it is the only truth about which artist the shell is showing. Today used
    // to call this with no arguments and resolve its workspace from the board's
    // own persisted key, so the capsule could read "Delia Marsh" while the
    // kicker and all fourteen widget bodies answered for Elias Thorne.
    _today = centralToday();
    const vm = await _loadBoardVM(state.activeArtistId);
    // The board resolves AFTER the roster is known: `initBoard` needs the
    // artist list to decide which workspace's board to open, and W8's boot rule
    // (restore the saved id if it still names an existing artist, else the
    // first in declared order) cannot run without it.
    initBoard(vm);
    // 1.9 Plan D Task 4: the desk tiles' reads run before the first render,
    // so the shell's chosen artist (null: All artists) and the scope are
    // handed to them here too (view.js sets the same keys on every render).
    setDeskContext({
      activeArtistId: state.activeArtistId == null ? null : state.activeArtistId,
      collectRole: state.collectRole,
      scope: state.globalScope || null,
      chartWindows: state.chartWindows || null,
    });
    // ── FR-7 · THE WIDGET DATA SEAM, SETTLED PROGRESSIVELY ────────────────
    //
    // THIS ROUTE NO LONGER AWAITS ITS WIDGETS, and that is the whole point of
    // the change. It used to: `await loadWidgetData()` ran the placed widgets'
    // `load()` in parallel and blocked on `Promise.allSettled` over all of
    // them. app.js's boot in turn sits behind `await loadRouteData()` before
    // its first `render()`, so THE APP'S FIRST PAINT — chrome included, none of
    // which depends on any widget — inherited the latency of the single slowest
    // card on a fourteen-card board.
    //
    // `beginWidgetData()` opens a typed `loading` envelope for every placed
    // instance SYNCHRONOUSLY, kicks the reads off, and returns the map. The
    // render that follows this load therefore paints the real board geometry
    // immediately, every data-bearing card drawing the shared typed loading
    // state in its own slot, and each read then patches ITS OWN card as it
    // lands (handlers.js's PROGRESSIVE SETTLEMENT block — an in-place leaf
    // patch, no route-level commit, no full-app render).
    //
    // SCOPED TO TODAY. `loadRouteData()`'s own await-before-first-render is
    // untouched and every other screen's `load()` still resolves with its data
    // in hand; only this route returns early, because only this route owns a
    // per-card seam that can settle independently.
    //
    // It still runs after `initBoard` and not before, for the unchanged reason:
    // until the workspace is resolved there is no board to ask ("which
    // instances are placed?") and no account id to scope a read to.
    //
    // Nothing can reject here — `syncWidgetData` runs the batch through
    // `Promise.allSettled` and stores a widget's rejection as that widget's own
    // typed error envelope, so a failing card can never blank the board.
    // 1.9 Plan D Task 4b: calendar markers, primed ONCE for the screen over
    // the widest window a desk chart can show (desk-markers.js), for the
    // artist the hero draws (null: All artists). The prime is guarded by
    // scopesEqual: a load that re-passes the same scope and artist reads
    // nothing. When it does read, the hero card is rerendered in place so
    // its bars carry the markers; nothing waits on it.
    const markerArtist = state.activeArtistId != null && state.activeArtistId !== ''
      ? String(state.activeArtistId)
      : (workspaces().length > 1 ? null : activeWorkspaceId());
    primeDeskMarkers({ accountId: markerArtist, scope: state.globalScope || null, chartWindows: state.chartWindows || null })
      .then((read) => { if (read) repaintWidgetsByTemplate(['desk-streams']); })
      .catch(() => {});
    const widgetData = beginWidgetData();
    // Published on the VM BY REFERENCE — it is the same map `boardSnapshot()`
    // hands `view.js` and `rerenderBoard()` reads, so the VM cannot go stale
    // against the board. Spread, not mutated, because the adapter's VM is
    // shared with `_boardVm` and the rail.
    // perf U2 r1 (critic U2-C2): a brief the memo already holds is folded in
    // HERE, so the route's own settle paint draws it. Answering it through the
    // .then() below ran a second full synchronous render (state._render) inside
    // the same click task — the artist switch's 41 → 90 ms regression.
    const briefKey = `${bridgeKey(_api())}:brief`;
    const heldBrief = _briefMemo.peekFresh(briefKey);
    if (heldBrief !== undefined) {
      const withHeld = { ...vm, widgetData, brief: heldBrief };
      state.todayBoard = withHeld;
      _boardVm = withHeld;
      return;
    }
    const withData = { ...vm, widgetData };
    state.todayBoard = withData;
    _boardVm = withData;
    // 2026-09-27 optimize-16 today — THE BRIEF (part A). Composed and
    // published the same progressive way as the widgets: the board's own
    // geometry paints first (nothing here blocks it), and the brief's
    // sections settle in as their own re-render once the roster + per-artist
    // weekly-brief reads land. A failure here never blanks the board — the
    // adapter is failure-total (loadTodayBriefVM never throws/rejects).
    _briefMemo.get(briefKey, () => loadTodayBriefVM({})).then((brief) => {
      if (state.todayBoard !== withData) return; // a newer load already landed
      const withBrief = { ...withData, brief };
      state.todayBoard = withBrief;
      _boardVm = withBrief;
      if (typeof state._render === 'function') state._render();
    }).catch((err) => {
      // 2026-09-27 optimize-16 today — item 7: don't swallow brief-load
      // failures. Log so a broken brief read/adapter is visible, and let the
      // existing per-section error/Retry state (brief-view.js) render instead
      // of silently leaving the brief absent from the VM.
      console.warn('[today-brief] loadTodayBriefVM failed', err);
      if (state.todayBoard !== withData) return; // a newer load already landed
      const withBrief = { ...withData, brief: { error: true } };
      state.todayBoard = withBrief;
      _boardVm = withBrief;
      if (typeof state._render === 'function') state._render();
    });
  },
  stateInit: { todayBoard: null },
  // The page renders from `state.todayBoard` plus the board runtime's own
  // snapshot (module state by design — see handlers.js). optimize-16 · item 12:
  // the new-goal sheet (goal-form.js) reads the goal write-flow's five fields,
  // which ctx/build-ctx.js already threads; declaring them here is what lets
  // the render read them under the ctx contract.
  ctxKeys: ['goalFormOpen', 'goalFormType', 'goalFormDraft', 'goalFormBusy', 'goalFormError'],
});

// The artifact's verbatim 18-verb vocabulary, ROUTE-SCOPED. `edit`/`add`/
// `size`/`remove`/`reset`/`undo` are precisely the generic names core/events.js
// documents as the flat-Map shadowing hazard; scoping them to this route keeps
// the artifact's names without touching any other screen's handlers.
registerRouteActions('today', boardActions);
